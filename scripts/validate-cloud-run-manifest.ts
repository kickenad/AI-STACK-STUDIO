import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { parseDocument } from 'yaml';
import {
  APPROVED_FLEET_POOL_CEILING,
  APPROVED_PG_APP_BUDGET,
  assertPoolMatchesBudget,
  validatePoolBudgetConfig,
  type ValidatedPoolBudget
} from '../src/db/index.ts';
import { ALLOWED_PG_APP_USERNAMES } from '../server/pgReserveMonitor.ts';
import { evaluateModelLifecycle } from '../server/providers/openaiModels.ts';

export const EXPECTED_GCP_PROJECT = 'rajibs-mlb-system-svnio';
export const EXPECTED_GCP_REGION = 'asia-southeast1';
export const EXPECTED_CLOUDSQL_CONNECTION = 'rajibs-mlb-system-svnio:asia-southeast1:ai-stack-studio-pg';

export interface ManifestValidationOptions {
  manifestPath?: string;
  yamlContent?: string;
  expectedProject?: string;
  expectedRegion?: string;
  expectedCloudSqlInstance?: string;
  runtimeEnv?: NodeJS.ProcessEnv;
  pool?: Pool;
  envExampleContent?: string;
  /**
   * Amendment E: Distinguish preparation deploys (BILLING_MAINTENANCE_MODE="true", default safe state)
   * from authorized post-cutover deploys (BILLING_MAINTENANCE_MODE="false", requires explicit owner authorization).
   */
  deploymentPhase?: 'preparation' | 'post_cutover';
  allowBillingCutover?: boolean;
}

export interface ManifestValidationResult {
  ok: boolean;
  serviceName: string;
  project: string;
  region: string;
  serviceAccountName: string;
  minScale: number;
  maxScale: number;
  env: Record<string, string>;
  budget: ValidatedPoolBudget;
  errors: string[];
}

function parseStrictNonNegativeInt(raw: unknown, fieldName: string): number {
  if (raw === undefined || raw === null) {
    throw new Error(`MANIFEST_MISSING_FIELD: ${fieldName} is required.`);
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`MANIFEST_MALFORMED_INT: ${fieldName} must be a non-negative integer string (received "${str}").`);
  }
  return Number.parseInt(str, 10);
}

export function findDuplicateEnvKeysInDotenv(content: string): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (seen.has(key)) {
      duplicates.add(key);
    }
    seen.add(key);
  }
  return Array.from(duplicates);
}

export function validateCloudRunManifest(options: ManifestValidationOptions = {}): ManifestValidationResult {
  const expectedProject = options.expectedProject ?? EXPECTED_GCP_PROJECT;
  const expectedRegion = options.expectedRegion ?? EXPECTED_GCP_REGION;
  const expectedCloudSqlInstance = options.expectedCloudSqlInstance ?? EXPECTED_CLOUDSQL_CONNECTION;
  const manifestPath = options.manifestPath ?? path.resolve(process.cwd(), 'deploy/cloud-run.service.yaml');

  const rawYaml = options.yamlContent ?? fs.readFileSync(manifestPath, 'utf-8');
  const doc = parseDocument(rawYaml, { uniqueKeys: true });
  if (doc.errors.length > 0) {
    throw new Error(`YAML_PARSE_ERROR: ${doc.errors.map((e) => e.message).join('; ')}`);
  }

  const manifest = doc.toJS() as Record<string, unknown> | null;
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('MANIFEST_EMPTY: Cloud Run YAML parsed to empty object.');
  }

  const errors: string[] = [];
  if (manifest.apiVersion !== 'serving.knative.dev/v1') {
    errors.push(`INVALID_API_VERSION: Expected "serving.knative.dev/v1", got "${String(manifest.apiVersion)}".`);
  }
  if (manifest.kind !== 'Service') {
    errors.push(`INVALID_KIND: Expected "Service", got "${String(manifest.kind)}".`);
  }

  const metadata = (manifest.metadata ?? {}) as Record<string, unknown>;
  const serviceName = typeof metadata.name === 'string' ? metadata.name.trim() : '';
  if (!serviceName) {
    errors.push('MISSING_SERVICE_NAME: metadata.name is required.');
  }

  const labels = (metadata.labels ?? {}) as Record<string, unknown>;
  const project = typeof labels['gcp-project'] === 'string' ? labels['gcp-project'].trim() : '';
  const region = typeof labels['cloud.googleapis.com/location'] === 'string'
    ? labels['cloud.googleapis.com/location'].trim()
    : '';

  if (project !== expectedProject) {
    errors.push(
      `PROJECT_MISMATCH: Expected metadata.labels["gcp-project"]="${expectedProject}", got "${project || '(missing)'}".`
    );
  }
  if (region !== expectedRegion) {
    errors.push(
      `REGION_MISMATCH: Expected metadata.labels["cloud.googleapis.com/location"]="${expectedRegion}", got "${region || '(missing)'}".`
    );
  }

  const spec = (manifest.spec ?? {}) as Record<string, unknown>;
  const template = (spec.template ?? {}) as Record<string, unknown>;
  const templateMeta = (template.metadata ?? {}) as Record<string, unknown>;
  const annotations = (templateMeta.annotations ?? {}) as Record<string, unknown>;
  const templateSpec = (template.spec ?? {}) as Record<string, unknown>;

  const serviceAccountName =
    typeof templateSpec.serviceAccountName === 'string' ? templateSpec.serviceAccountName.trim() : '';

  if (!serviceAccountName) {
    errors.push('MISSING_SERVICE_ACCOUNT: spec.template.spec.serviceAccountName is required.');
  } else {
    const upperSa = serviceAccountName.toUpperCase();
    if (
      upperSa.includes('PENDING') ||
      upperSa.includes('PLACEHOLDER') ||
      upperSa.includes('REPLACE') ||
      upperSa.includes('TODO') ||
      upperSa.includes('EXAMPLE')
    ) {
      errors.push(
        `PLACEHOLDER_SERVICE_ACCOUNT: Replace placeholder serviceAccountName "${serviceAccountName}" with dedicated runtime SA.`
      );
    } else if (serviceAccountName.startsWith('ais-sandbox@')) {
      errors.push(
        `FORBIDDEN_PREVIEW_SA: Preview sandbox SA "${serviceAccountName}" cannot be used for standalone production Cloud Run.`
      );
    } else if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(serviceAccountName)) {
      errors.push(`INVALID_SERVICE_ACCOUNT_FORMAT: "${serviceAccountName}" is not a valid IAM service account email.`);
    } else if (!serviceAccountName.endsWith(`@${expectedProject}.iam.gserviceaccount.com`)) {
      errors.push(
        `CROSS_PROJECT_SERVICE_ACCOUNT: Service account "${serviceAccountName}" does not belong to "${expectedProject}".`
      );
    }
  }

  let minScale = -1;
  let maxScale = -1;
  try {
    minScale = parseStrictNonNegativeInt(annotations['autoscaling.knative.dev/minScale'], 'autoscaling.knative.dev/minScale');
    if (minScale !== 0) {
      errors.push(`MIN_SCALE_MISMATCH: Expected minScale=0, got ${minScale}.`);
    }
  } catch (err) {
    errors.push((err as Error).message);
  }

  try {
    maxScale = parseStrictNonNegativeInt(annotations['autoscaling.knative.dev/maxScale'], 'autoscaling.knative.dev/maxScale');
    if (maxScale <= 0) {
      errors.push(`MAX_SCALE_INVALID: Expected maxScale > 0, got ${maxScale}.`);
    }
  } catch (err) {
    errors.push((err as Error).message);
  }

  const cloudSqlAnn = String(annotations['run.googleapis.com/cloudsql-instances'] ?? '');
  const cloudSqlInstances = cloudSqlAnn
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!cloudSqlInstances.includes(expectedCloudSqlInstance)) {
    errors.push(
      `MISSING_CLOUDSQL_ANNOTATION: run.googleapis.com/cloudsql-instances must include "${expectedCloudSqlInstance}".`
    );
  }

  const volumes = Array.isArray(templateSpec.volumes) ? (templateSpec.volumes as Array<Record<string, unknown>>) : [];
  const hasCloudSqlVolume = volumes.some((v) => {
    const csi = v.cloudSqlInstance as { instances?: unknown[] } | undefined;
    return Array.isArray(csi?.instances) && csi.instances.map(String).includes(expectedCloudSqlInstance);
  });
  if (!hasCloudSqlVolume) {
    errors.push(
      `MISSING_CLOUDSQL_VOLUME: spec.template.spec.volumes must mount cloudSqlInstance "${expectedCloudSqlInstance}".`
    );
  }

  const containers = Array.isArray(templateSpec.containers)
    ? (templateSpec.containers as Array<Record<string, unknown>>)
    : [];
  const primaryContainer = containers[0];
  if (!primaryContainer) {
    errors.push('MISSING_CONTAINER: spec.template.spec.containers[0] is required.');
  }

  const containerImage = typeof primaryContainer?.image === 'string' ? primaryContainer.image : '';
  if (containerImage && !containerImage.includes(`/${expectedProject}/`)) {
    errors.push(`IMAGE_PROJECT_MISMATCH: Container image "${containerImage}" does not target project "${expectedProject}".`);
  }

  const envMap: Record<string, string> = {};
  const secretKeyRefMap: Record<string, { name: string; key: string }> = {};
  const rawEnvList = Array.isArray(primaryContainer?.env)
    ? (primaryContainer.env as Array<Record<string, unknown>>)
    : [];
  const duplicateEnvKeys: string[] = [];

  for (const item of rawEnvList) {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !item.name.trim()) {
      errors.push(`MALFORMED_ENV_ENTRY: Every container.env item must declare a valid "name" (found ${JSON.stringify(item)}).`);
      continue;
    }
    const name = item.name.trim();
    if (Object.prototype.hasOwnProperty.call(envMap, name)) {
      duplicateEnvKeys.push(name);
    }
    envMap[name] = item.value === undefined || item.value === null ? '' : String(item.value);
    const valueFrom = item.valueFrom as Record<string, unknown> | undefined;
    const secretKeyRef = valueFrom?.secretKeyRef as Record<string, unknown> | undefined;
    if (
      secretKeyRef &&
      typeof secretKeyRef.name === 'string' &&
      secretKeyRef.name.trim() &&
      typeof secretKeyRef.key === 'string' &&
      secretKeyRef.key.trim()
    ) {
      secretKeyRefMap[name] = {
        name: secretKeyRef.name.trim(),
        key: secretKeyRef.key.trim()
      };
    }
  }
  if (duplicateEnvKeys.length > 0) {
    errors.push(`DUPLICATE_ENV_VARS: Duplicate container env entries: ${duplicateEnvKeys.join(', ')}.`);
  }

  if (envMap['BILLING_ENV'] !== 'production') {
    errors.push(`BILLING_ENV_INVALID: Manifest must set BILLING_ENV="production" (got "${envMap['BILLING_ENV'] ?? ''}").`);
  }
  if (envMap['PADDLE_ENV'] !== 'production') {
    errors.push(`PADDLE_ENV_INVALID: Manifest must set PADDLE_ENV="production" (got "${envMap['PADDLE_ENV'] ?? ''}").`);
  }
  if (envMap['NODE_ENV'] !== 'production') {
    errors.push(`NODE_ENV_INVALID: Manifest must set NODE_ENV="production" (got "${envMap['NODE_ENV'] ?? ''}").`);
  }

  // Amendment E: Protect billing maintenance setting against unapproved changes.
  // Default deployment phase is 'preparation' (BILLING_MAINTENANCE_MODE="true").
  // Changing BILLING_MAINTENANCE_MODE to "false" requires explicit owner cutover authorization
  // (allowBillingCutover: true / --allow-billing-cutover / ALLOW_BILLING_CUTOVER_DEPLOY=true).
  const billingMaint = (envMap['BILLING_MAINTENANCE_MODE'] ?? '').trim().toLowerCase();
  const phase = options.deploymentPhase ?? 'preparation';
  const allowCutover =
    options.allowBillingCutover ?? (process.env.ALLOW_BILLING_CUTOVER_DEPLOY === 'true');

  if (billingMaint !== 'true' && billingMaint !== 'false') {
    errors.push(
      `BILLING_MAINTENANCE_MODE_INVALID: Manifest must explicitly set BILLING_MAINTENANCE_MODE to "true" or "false" (got "${envMap['BILLING_MAINTENANCE_MODE'] ?? ''}").`,
    );
  } else if (phase === 'preparation' && billingMaint === 'false' && !allowCutover) {
    errors.push(
      'UNAPPROVED_BILLING_MAINTENANCE_DISABLE: Production preparation manifest must keep BILLING_MAINTENANCE_MODE="true". Pass --allow-billing-cutover (or ALLOW_BILLING_CUTOVER_DEPLOY=true) only for an owner-authorized billing cutover.'
    );
  } else if (phase === 'post_cutover' && billingMaint === 'true') {
    errors.push(
      'POST_CUTOVER_MAINTENANCE_STILL_ENABLED: Authorized post-cutover deployment must set BILLING_MAINTENANCE_MODE="false".'
    );
  }

  // Amendment A: Reject shut-down or deprecated demo models in production manifests
  for (const modelKey of ['OPENAI_DEMO_PRIMARY_MODEL', 'OPENAI_DEMO_FALLBACK_MODEL'] as const) {
    const modelId = (envMap[modelKey] ?? '').trim();
    if (modelId) {
      const lifecycle = evaluateModelLifecycle(modelId, { allowDeprecatedException: false });
      if (!lifecycle.ok) {
        errors.push(`INVALID_DEMO_MODEL_${modelKey}: ${lifecycle.reason ?? `Model "${modelId}" is not active.`}`);
      }
    }
  }

  // Rule 6 / Amendment C: TRUST_CLOUDFLARE_PROXY="true" requires CLOUDFLARE_ORIGIN_VERIFY_SECRET via Secret Manager secretKeyRef
  const trustCfProxy = (envMap['TRUST_CLOUDFLARE_PROXY'] ?? '').trim().toLowerCase();
  if (trustCfProxy === 'true' || trustCfProxy === '1') {
    if (!secretKeyRefMap['CLOUDFLARE_ORIGIN_VERIFY_SECRET']) {
      errors.push(
        'MISSING_CLOUDFLARE_ORIGIN_VERIFY_SECRET: Manifest sets TRUST_CLOUDFLARE_PROXY="true" without configuring CLOUDFLARE_ORIGIN_VERIFY_SECRET via Secret Manager secretKeyRef.'
      );
    }
  }

  // Secret Manager hygiene for GEMINI_API_KEY & TURNSTILE_SECRET_KEY
  if (Object.prototype.hasOwnProperty.call(envMap, 'GEMINI_API_KEY') && !secretKeyRefMap['GEMINI_API_KEY']) {
    errors.push(
      'PLAINTEXT_GEMINI_API_KEY: GEMINI_API_KEY must be injected via Secret Manager secretKeyRef, never as a plaintext env value.'
    );
  }
  const turnstileSiteKey = (envMap['TURNSTILE_SITE_KEY'] ?? '').trim();
  if (turnstileSiteKey && !secretKeyRefMap['TURNSTILE_SECRET_KEY']) {
    errors.push(
      'MISSING_TURNSTILE_SECRET_KEY: Manifest declares TURNSTILE_SITE_KEY without configuring TURNSTILE_SECRET_KEY via Secret Manager secretKeyRef.'
    );
  }
  if (Object.prototype.hasOwnProperty.call(envMap, 'TURNSTILE_SECRET_KEY') && !secretKeyRefMap['TURNSTILE_SECRET_KEY']) {
    errors.push(
      'PLAINTEXT_TURNSTILE_SECRET_KEY: TURNSTILE_SECRET_KEY must be injected via Secret Manager secretKeyRef, never as a plaintext env value.'
    );
  }
  const openaiDemoEnabled = (envMap['OPENAI_DEMO_ENABLED'] ?? '').trim().toLowerCase();
  if (openaiDemoEnabled && openaiDemoEnabled !== 'true' && openaiDemoEnabled !== 'false') {
    errors.push(
      `OPENAI_DEMO_ENABLED_INVALID: OPENAI_DEMO_ENABLED must be "true" or "false" (got "${envMap['OPENAI_DEMO_ENABLED']}").`
    );
  }

  const expectedSocketHost = `/cloudsql/${expectedCloudSqlInstance}`;
  if (envMap['SQL_HOST'] !== expectedSocketHost) {
    errors.push(`SQL_HOST_MISMATCH: Expected SQL_HOST="${expectedSocketHost}", got "${envMap['SQL_HOST'] ?? ''}".`);
  }

  const sqlUser = (envMap['SQL_USER'] ?? '').trim();
  if (!sqlUser) {
    errors.push('MISSING_SQL_USER: Manifest must declare SQL_USER matching server/pgReserveMonitor.ts ALLOWED_PG_APP_USERNAMES.');
  } else if (!ALLOWED_PG_APP_USERNAMES.has(sqlUser)) {
    errors.push(
      `SQL_USER_MONITOR_MISMATCH: Manifest SQL_USER "${sqlUser}" is not in server/pgReserveMonitor.ts ALLOWED_PG_APP_USERNAMES (${Array.from(ALLOWED_PG_APP_USERNAMES).join(', ')}).`
    );
  }

  let budget: ValidatedPoolBudget = {
    strict: true,
    pgPoolMax: 0,
    maxCloudRunInstances: 0,
    appConnectionBudget: APPROVED_PG_APP_BUDGET,
    fleetMaxConnections: 0,
    headroomConnections: 0
  };

  try {
    budget = validatePoolBudgetConfig(envMap, { strict: true });
    if (maxScale >= 0 && maxScale !== budget.maxCloudRunInstances) {
      errors.push(
        `MANIFEST_SCALING_ENV_MISMATCH: maxScale annotation (${maxScale}) !== container env MAX_CLOUD_RUN_INSTANCES (${budget.maxCloudRunInstances}).`
      );
    }
    if (maxScale >= 0 && maxScale * budget.pgPoolMax > APPROVED_FLEET_POOL_CEILING) {
      errors.push(
        `FLEET_CAPACITY_EXCEEDED: maxScale (${maxScale}) x PG_POOL_MAX (${budget.pgPoolMax}) > ${APPROVED_FLEET_POOL_CEILING}.`
      );
    }
  } catch (err) {
    errors.push((err as Error).message);
  }

  // Runtime environment cross-check (manifest vs actual process env)
  if (options.runtimeEnv) {
    try {
      const runtimeBudget = validatePoolBudgetConfig(options.runtimeEnv, { strict: true });
      if (runtimeBudget.maxCloudRunInstances !== budget.maxCloudRunInstances) {
        errors.push(
          `RUNTIME_ENV_INSTANCES_MISMATCH: runtime MAX_CLOUD_RUN_INSTANCES (${runtimeBudget.maxCloudRunInstances}) !== manifest (${budget.maxCloudRunInstances}).`
        );
      }
      if (runtimeBudget.pgPoolMax !== budget.pgPoolMax) {
        errors.push(
          `RUNTIME_ENV_POOL_MAX_MISMATCH: runtime PG_POOL_MAX (${runtimeBudget.pgPoolMax}) !== manifest (${budget.pgPoolMax}).`
        );
      }
      if (runtimeBudget.appConnectionBudget !== budget.appConnectionBudget) {
        errors.push(
          `RUNTIME_ENV_BUDGET_MISMATCH: runtime PG_APP_CONNECTION_BUDGET (${runtimeBudget.appConnectionBudget}) !== manifest (${budget.appConnectionBudget}).`
        );
      }
    } catch (err) {
      errors.push(`RUNTIME_ENV_INVALID: ${(err as Error).message}`);
    }
  }

  if (options.pool) {
    try {
      assertPoolMatchesBudget(options.pool, budget);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }

  if (options.envExampleContent !== undefined) {
    const dupDotenv = findDuplicateEnvKeysInDotenv(options.envExampleContent);
    if (dupDotenv.length > 0) {
      errors.push(`DUPLICATE_ENV_EXAMPLE_KEYS: Duplicate keys in .env.example: ${dupDotenv.join(', ')}.`);
    }
  } else {
    const defaultEnvExample = path.resolve(process.cwd(), '.env.example');
    if (fs.existsSync(defaultEnvExample)) {
      const dupDotenv = findDuplicateEnvKeysInDotenv(fs.readFileSync(defaultEnvExample, 'utf-8'));
      if (dupDotenv.length > 0) {
        errors.push(`DUPLICATE_ENV_EXAMPLE_KEYS: Duplicate keys in .env.example: ${dupDotenv.join(', ')}.`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    serviceName,
    project,
    region,
    serviceAccountName,
    minScale,
    maxScale,
    env: envMap,
    budget,
    errors
  };
}

async function main() {
  const args = process.argv.slice(2);
  const manifestFlagIdx = args.indexOf('--manifest');
  const manifestPath = manifestFlagIdx >= 0 ? args[manifestFlagIdx + 1] : undefined;
  const allowPendingSa = args.includes('--allow-pending-sa-blocker');
  const allowBillingCutover =
    args.includes('--allow-billing-cutover') || process.env.ALLOW_BILLING_CUTOVER_DEPLOY === 'true';
  const deploymentPhase = args.includes('--post-cutover') ? 'post_cutover' : 'preparation';

  let yamlContent: string | undefined;
  const targetPath = manifestPath ?? path.resolve(process.cwd(), 'deploy/cloud-run.service.yaml');
  yamlContent = fs.readFileSync(targetPath, 'utf-8');

  const saOverrideFlagIdx = args.indexOf('--service-account');
  if (saOverrideFlagIdx >= 0 && args[saOverrideFlagIdx + 1]) {
    const overrideSa = args[saOverrideFlagIdx + 1];
    yamlContent = yamlContent.replace(
      /serviceAccountName:\s*.+/,
      `serviceAccountName: ${overrideSa}`
    );
  }

  const result = validateCloudRunManifest({
    manifestPath: targetPath,
    yamlContent,
    deploymentPhase,
    allowBillingCutover
  });
  console.log(JSON.stringify(result, null, 2));

  if (!result.ok) {
    const onlyPendingSa =
      allowPendingSa &&
      result.errors.length === 1 &&
      result.errors[0].startsWith('PLACEHOLDER_SERVICE_ACCOUNT:');
    if (!onlyPendingSa) {
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Manifest validation error:', err);
    process.exit(1);
  });
}
