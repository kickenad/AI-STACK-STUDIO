import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { PLAN_MATRIX } from '../../src/shared/plans.ts';
import { requireAuth, verifyBearerToken, type AuthenticatedRequest, type VerifiedUser } from '../auth.ts';
import { getEffectiveEntitlements, SlidingWindowLimiter } from '../quota.ts';
import type { AppStore } from '../store.ts';
import {
  connectOrRotateCustomerOpenAI,
  revokeOrDeleteCustomerOpenAI,
  toSafeConnection,
  validateStoredOpenAIConnection,
  type CredentialServiceDeps
} from './credentials.ts';
import type { AIProviderGateway } from './gateway.ts';
import {
  DEFAULT_OPENAI_FALLBACK_MODEL,
  DEFAULT_OPENAI_MODEL,
  evaluateModelLifecycle,
  getDemoModelConfig,
  getOpenAIModel,
  OPENAI_MODEL_REGISTRY_LAST_REFRESHED,
  validateFallbackCompatibility
} from './openaiModels.ts';
import {
  extractVerifiedClientIp,
  getDemoSecurityConfig,
  TurnstileReplayCache,
  verifyTurnstileToken,
  type TurnstileVerifier
} from './demoSecurity.ts';
import { redactSecrets } from './redaction.ts';
import { runCustomerSupportDemo } from './supportDemo.ts';
import {
  ProviderError,
  type CredentialMode,
  type ProviderConfigurationRow
} from './types.ts';

export interface MountOpenAIRoutesOptions {
  app: Express;
  store: AppStore;
  gateway: AIProviderGateway;
  credentialDeps: CredentialServiceDeps;
  billingEnv: 'sandbox' | 'production';
  burstLimiter: SlidingWindowLimiter;
  isBillingMaintenanceMode: () => boolean;
  turnstileVerifier?: TurnstileVerifier;
  turnstileReplayCache?: TurnstileReplayCache;
}

function asyncProviderRoute(
  handler: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req as AuthenticatedRequest, res, next)).catch((err) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err instanceof ProviderError) {
        if (err.retryAfterSeconds) {
          res.setHeader('Retry-After', String(err.retryAfterSeconds));
        }
        res.status(err.httpStatus).json(err.toSafeJSON(redactSecrets));
        return;
      }
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: redactSecrets(err instanceof Error ? err.message : 'Unexpected error.')
      });
    });
  };
}

function sanitizeProjectId(raw: unknown): string {
  const val = String(raw ?? 'default-project').trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(val)) {
    throw new ProviderError({
      code: 'INVALID_REQUEST',
      message: 'projectId must be 2-64 alphanumeric, dash, or underscore characters.',
      httpStatus: 400,
      retryable: false,
      provider: 'openai'
    });
  }
  return val;
}

function parseCredentialMode(raw: unknown, fallback: CredentialMode = 'CUSTOMER_BYOK'): CredentialMode {
  if (raw === 'PLATFORM_MANAGED' || raw === 'CUSTOMER_BYOK') return raw;
  if (raw === undefined || raw === null || raw === '') return fallback;
  throw new ProviderError({
    code: 'INVALID_REQUEST',
    message: 'credentialMode must be "PLATFORM_MANAGED" or "CUSTOMER_BYOK".',
    httpStatus: 400,
    retryable: false,
    provider: 'openai'
  });
}

function resolveTenantId(req: AuthenticatedRequest): string {
  const requestedTenant =
    (typeof req.body?.tenantId === 'string' && req.body.tenantId.trim()) ||
    (typeof req.query?.tenantId === 'string' && req.query.tenantId.trim()) ||
    req.user!.uid;

  // Strict tenant isolation: a user may only operate within their own tenant scope
  if (requestedTenant !== req.user!.uid) {
    throw new ProviderError({
      code: 'UNAUTHORIZED_TENANT',
      message: 'Access denied: cannot access another tenant scope.',
      httpStatus: 403,
      retryable: false,
      provider: 'openai'
    });
  }
  return req.user!.uid;
}

export function mountOpenAIRoutes(options: MountOpenAIRoutesOptions): void {
  const {
    app,
    store,
    gateway,
    credentialDeps,
    billingEnv,
    burstLimiter,
    isBillingMaintenanceMode,
    turnstileVerifier,
    turnstileReplayCache = new TurnstileReplayCache()
  } = options;
  // Bounded per-instance limiter (Amendment C: global daily limits are enforced atomically in DB)
  const demoLimiter = new SlidingWindowLimiter({ windowMs: 60_000, maxKeys: 10_000 });

  const enforceUserRateLimit = async (req: AuthenticatedRequest, res: Response, bucket: string) => {
    const ent = await getEffectiveEntitlements(store, req.user!.uid, billingEnv);
    const burst = burstLimiter.check(`${bucket}:${req.user!.uid}`, ent.limits.burstPerMinute);
    if (!burst.allowed) {
      res.setHeader('Retry-After', String(burst.retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down and retry shortly.',
        retryAfterSeconds: burst.retryAfterSeconds
      });
      return null;
    }
    return ent;
  };

  // 1. GET /api/providers/openai/models
  app.get(
    '/api/providers/openai/models',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-models');
      if (!ent) return;

      const platformConfigured = Boolean(
        (credentialDeps.getPlatformOpenAIKey
          ? credentialDeps.getPlatformOpenAIKey()
          : process.env.OPENAI_API_KEY
        )?.trim()
      );

      res.json({
        provider: 'openai',
        defaultModel: DEFAULT_OPENAI_MODEL,
        defaultFallbackModel: DEFAULT_OPENAI_FALLBACK_MODEL,
        modelRegistryLastRefreshed: OPENAI_MODEL_REGISTRY_LAST_REFRESHED,
        platformManagedAvailable: platformConfigured,
        models: credentialDeps.openaiAdapter.listModels()
      });
    })
  );

  // 2. POST /api/providers/openai/connect (connect or rotate BYOK credential)
  app.post(
    '/api/providers/openai/connect',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-connect');
      if (!ent) return;

      if (!ent.limits.byokEnabled) {
        res.status(403).json({
          error: 'ENTITLEMENT_DENIED',
          message: 'OpenAI BYOK is not enabled on your current plan.'
        });
        return;
      }

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.body?.projectId);
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';

      // Enforce project limit for new connections (rotation of an existing project is always allowed)
      const existingConns = await store.listProviderConnectionsByTenant(tenantId);
      const alreadyHasProject = existingConns.some(
        (c) => c.project_id === projectId && c.provider === 'openai' && c.credential_mode === 'CUSTOMER_BYOK'
      );
      if (!alreadyHasProject) {
        const distinctProjects = new Set(existingConns.map((c) => c.project_id));
        if (distinctProjects.size >= ent.limits.maxOpenAIProjects) {
          res.status(402).json({
            error: 'PROJECT_LIMIT_REACHED',
            message: `${ent.limits.name} plan supports up to ${ent.limits.maxOpenAIProjects} OpenAI project(s). Upgrade to connect more projects.`
          });
          return;
        }
      }

      const requestId = `req_${crypto.randomUUID()}`;
      const outcome = await connectOrRotateCustomerOpenAI({
        tenantId,
        userId: req.user!.uid,
        projectId,
        apiKey,
        deps: credentialDeps,
        requestId
      });

      await store.writeAuditLog({
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
        action: outcome.rotated ? 'provider.openai.byok_rotate' : 'provider.openai.byok_connect',
        targetUid: req.user!.uid,
        after: {
          projectId,
          connectionId: outcome.connection.id,
          maskedKey: outcome.connection.maskedKey,
          encryptionKeyVersion: outcome.connection.encryptionKeyVersion
        },
        ip: req.ip
      });

      res.status(outcome.rotated ? 200 : 201).json({
        ok: true,
        rotated: outcome.rotated,
        connection: outcome.connection,
        validation: outcome.validation
      });
    })
  );

  // 3. POST /api/providers/openai/validate
  app.post(
    '/api/providers/openai/validate',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-validate');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.body?.projectId);
      const credentialMode = parseCredentialMode(req.body?.credentialMode, 'CUSTOMER_BYOK');
      const apiKeyOverride = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()
        ? req.body.apiKey.trim()
        : undefined;

      const result = await validateStoredOpenAIConnection({
        tenantId,
        projectId,
        credentialMode,
        apiKeyOverride,
        deps: credentialDeps,
        requestId: `req_${crypto.randomUUID()}`
      });

      res.status(result.validation.valid ? 200 : 400).json({
        ok: result.validation.valid,
        credentialMode,
        projectId,
        validation: result.validation,
        ...(result.connection ? { connection: result.connection } : {})
      });
    })
  );

  // 4. DELETE /api/providers/openai/connection
  app.delete(
    '/api/providers/openai/connection',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-delete');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.body?.projectId ?? req.query?.projectId);
      const hardDelete = req.query?.revokeOnly !== 'true' && req.body?.revokeOnly !== true;

      const outcome = await revokeOrDeleteCustomerOpenAI({
        tenantId,
        projectId,
        hardDelete,
        deps: credentialDeps,
        requestId: `req_${crypto.randomUUID()}`
      });

      await store.writeAuditLog({
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
        action: hardDelete ? 'provider.openai.byok_delete' : 'provider.openai.byok_revoke',
        targetUid: req.user!.uid,
        after: { projectId, ...outcome },
        ip: req.ip
      });

      res.json({ ok: true, projectId, ...outcome });
    })
  );

  // 5. POST /api/providers/openai/test (Playground / Gateway execution)
  app.post(
    '/api/providers/openai/test',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-test');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.body?.projectId);
      const credentialMode = parseCredentialMode(req.body?.credentialMode, 'CUSTOMER_BYOK');

      // Enforce billing maintenance mode on platform-funded metered AI requests
      if (credentialMode === 'PLATFORM_MANAGED' && isBillingMaintenanceMode()) {
        res.setHeader('Retry-After', '60');
        res.status(503).json({
          error: 'BILLING_MAINTENANCE',
          message: 'Platform-funded OpenAI requests are temporarily paused during billing maintenance. Use your own BYOK key or retry shortly.'
        });
        return;
      }

      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt || prompt.length > 4000) {
        res.status(400).json({
          error: 'INVALID_REQUEST',
          message: 'Prompt must be between 1 and 4000 characters.'
        });
        return;
      }

      const model = typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim()
        : DEFAULT_OPENAI_MODEL;
      const fallbackEnabled = Boolean(req.body?.fallbackEnabled);
      const fallbackModel = typeof req.body?.fallbackModel === 'string' ? req.body.fallbackModel.trim() : '';
      const maxOutputTokens = Math.min(2048, Math.max(16, Number(req.body?.maxOutputTokens ?? 512)));
      const temperature =
        typeof req.body?.temperature === 'number'
          ? Math.min(2, Math.max(0, req.body.temperature))
          : 0.2;
      const systemPrompt = typeof req.body?.systemPrompt === 'string' ? req.body.systemPrompt.slice(0, 2000) : undefined;
      const apiStyle = req.body?.apiStyle === 'chat_completions' ? 'chat_completions' : 'responses';

      const result = await gateway.generate({
        tenantId,
        userId: req.user!.uid,
        projectId,
        provider: 'openai',
        credentialMode,
        model,
        fallbackEnabled,
        fallbackModel,
        prompt,
        systemPrompt,
        maxOutputTokens,
        temperature,
        apiStyle,
        billingEnv
      });

      res.json({
        ok: true,
        result
      });
    })
  );

  // 6. GET /api/providers/openai/usage
  app.get(
    '/api/providers/openai/usage',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'openai-usage');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId =
        typeof req.query?.projectId === 'string' && req.query.projectId.trim()
          ? sanitizeProjectId(req.query.projectId)
          : undefined;
      const modeFilter =
        req.query?.credentialMode === 'PLATFORM_MANAGED' || req.query?.credentialMode === 'CUSTOMER_BYOK'
          ? (req.query.credentialMode as CredentialMode)
          : undefined;

      const [summary, events] = await Promise.all([
        store.getProviderUsageSummary(tenantId, { projectId }),
        store.listProviderUsageEvents(tenantId, {
          projectId,
          credentialMode: modeFilter,
          limit: 50
        })
      ]);

      res.json({
        tenantId,
        projectId: projectId ?? null,
        plan: ent.plan,
        limits: {
          platformOpenAIDailyRequests: ent.limits.platformOpenAIDailyRequests,
          platformOpenAIMonthlyBudgetUsd: ent.limits.platformOpenAIMonthlyBudgetUsd,
          maxOpenAIProjects: ent.limits.maxOpenAIProjects,
          maxSavedOpenAIConfigs: ent.limits.maxSavedOpenAIConfigs,
          byokEnabled: ent.limits.byokEnabled,
          openaiSdkExports: ent.limits.openaiSdkExports
        },
        summary,
        events
      });
    })
  );

  // 7. GET /api/projects/:projectId/providers
  app.get(
    '/api/projects/:projectId/providers',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'project-providers');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.params.projectId);

      // Cross-tenant project guard
      const foreign = await store.findProviderConnectionByProject(projectId, 'openai', 'CUSTOMER_BYOK');
      if (foreign && foreign.tenant_id !== tenantId) {
        res.status(403).json({
          error: 'UNAUTHORIZED_TENANT',
          message: 'Access denied: project belongs to a different tenant.'
        });
        return;
      }

      const [byokConn, configs, usageSummary] = await Promise.all([
        store.getProviderConnection(tenantId, projectId, 'openai', 'CUSTOMER_BYOK'),
        store.listProviderConfigurations(tenantId, projectId),
        store.getProviderUsageSummary(tenantId, { projectId })
      ]);

      const platformConfigured = Boolean(
        (credentialDeps.getPlatformOpenAIKey
          ? credentialDeps.getPlatformOpenAIKey()
          : process.env.OPENAI_API_KEY
        )?.trim()
      );

      res.json({
        projectId,
        tenantId,
        plan: ent.plan,
        entitlements: {
          byokEnabled: ent.limits.byokEnabled,
          maxOpenAIProjects: ent.limits.maxOpenAIProjects,
          maxSavedOpenAIConfigs: ent.limits.maxSavedOpenAIConfigs,
          platformOpenAIDailyRequests: ent.limits.platformOpenAIDailyRequests,
          platformOpenAIMonthlyBudgetUsd: ent.limits.platformOpenAIMonthlyBudgetUsd,
          openaiSdkExports: ent.limits.openaiSdkExports
        },
        providers: {
          openai: {
            platformManaged: {
              available: platformConfigured,
              billingMaintenancePaused: isBillingMaintenanceMode()
            },
            customerByok: byokConn ? toSafeConnection(byokConn) : null
          }
        },
        configurations: configs,
        usageSummary
      });
    })
  );

  // 8. POST /api/projects/:projectId/providers/configurations (save/update model & fallback config)
  app.post(
    '/api/projects/:projectId/providers/configurations',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'project-configs');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const projectId = sanitizeProjectId(req.params.projectId);

      const foreign = await store.findProviderConnectionByProject(projectId, 'openai', 'CUSTOMER_BYOK');
      if (foreign && foreign.tenant_id !== tenantId) {
        res.status(403).json({
          error: 'UNAUTHORIZED_TENANT',
          message: 'Access denied: project belongs to a different tenant.'
        });
        return;
      }

      const name = String(req.body?.name ?? 'Default OpenAI Configuration').trim().slice(0, 80);
      const credentialMode = parseCredentialMode(req.body?.credentialMode, 'CUSTOMER_BYOK');
      const primaryModel = String(req.body?.primaryModel ?? DEFAULT_OPENAI_MODEL).trim();
      const fallbackEnabled = Boolean(req.body?.fallbackEnabled);
      const fallbackModel = String(req.body?.fallbackModel ?? '').trim();
      const maxOutputTokens = Math.min(4096, Math.max(16, Number(req.body?.maxOutputTokens ?? 512)));
      const temperature = Math.min(2, Math.max(0, Number(req.body?.temperature ?? 0.2)));

      const allowDeprecatedException =
        Boolean(req.body?.allowDeprecatedException) ||
        (billingEnv !== 'production' && req.body?.strictLifecycle !== true);
      const apiStyle = req.body?.apiStyle === 'chat_completions' ? 'chat_completions' : 'responses';

      const primaryMeta = getOpenAIModel(primaryModel);
      if (!primaryMeta || !primaryMeta.supportsTextGeneration) {
        res.status(400).json({
          error: 'MODEL_INCOMPATIBLE',
          message: `Primary model "${primaryModel}" is not a compatible OpenAI text-generation model.`
        });
        return;
      }

      const primaryLifecycle = evaluateModelLifecycle(primaryModel, {
        allowDeprecatedException,
        requiredEndpoint: apiStyle
      });
      if (!primaryLifecycle.ok) {
        res.status(400).json({
          error: primaryLifecycle.errorCode ?? 'MODEL_INCOMPATIBLE',
          message: primaryLifecycle.reason ?? `Primary model "${primaryModel}" failed lifecycle verification.`,
          recommendedReplacement: primaryLifecycle.recommendedReplacement
        });
        return;
      }

      if (fallbackEnabled) {
        const compat = validateFallbackCompatibility(primaryModel, fallbackModel, {
          allowDeprecatedException,
          requiredEndpoint: apiStyle
        });
        if (!compat.compatible) {
          const fbLifecycle = evaluateModelLifecycle(fallbackModel, {
            allowDeprecatedException,
            requiredEndpoint: apiStyle
          });
          res.status(400).json({
            error: fbLifecycle.errorCode ?? 'MODEL_INCOMPATIBLE',
            message: compat.reason ?? 'Fallback model is incompatible.',
            ...(fbLifecycle.recommendedReplacement ? { recommendedReplacement: fbLifecycle.recommendedReplacement } : {})
          });
          return;
        }
      }

      const existingAll = await store.listProviderConfigurations(tenantId);
      const existingId = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : null;
      const isUpdate = Boolean(existingId && existingAll.some((c) => c.id === existingId));

      if (!isUpdate && existingAll.length >= ent.limits.maxSavedOpenAIConfigs) {
        res.status(402).json({
          error: 'CONFIG_LIMIT_REACHED',
          message: `${ent.limits.name} plan supports up to ${ent.limits.maxSavedOpenAIConfigs} saved OpenAI configurations.`
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const row: ProviderConfigurationRow = {
        id: isUpdate ? existingId! : `cfg_${crypto.randomUUID()}`,
        tenant_id: tenantId,
        user_id: req.user!.uid,
        project_id: projectId,
        name: name || 'OpenAI Configuration',
        credential_mode: credentialMode,
        primary_provider: 'openai',
        primary_model: primaryModel,
        fallback_provider: 'openai',
        fallback_model: fallbackEnabled ? fallbackModel : '',
        fallback_enabled: fallbackEnabled ? 1 : 0,
        max_output_tokens: maxOutputTokens,
        temperature,
        created_at: nowIso,
        updated_at: nowIso
      };

      await store.upsertProviderConfiguration(row);
      res.status(isUpdate ? 200 : 201).json({ ok: true, configuration: row });
    })
  );

  // 9. DELETE /api/projects/:projectId/providers/configurations/:configId
  app.delete(
    '/api/projects/:projectId/providers/configurations/:configId',
    requireAuth,
    asyncProviderRoute(async (req, res) => {
      const ent = await enforceUserRateLimit(req, res, 'project-configs-del');
      if (!ent) return;

      const tenantId = resolveTenantId(req);
      const configId = String(req.params.configId ?? '').trim();
      const deleted = await store.deleteProviderConfiguration(tenantId, configId);
      if (!deleted) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Configuration not found.' });
        return;
      }
      res.json({ ok: true, deleted: true, configId });
    })
  );

  // 10a. GET /api/demo/config — Public non-secret demonstration configuration
  app.get('/api/demo/config', (_req, res) => {
    const demoConfig = getDemoSecurityConfig();
    const pinnedModels = getDemoModelConfig();
    res.json({
      demoEnabled: demoConfig.demoEnabled,
      turnstileSiteKey: demoConfig.turnstileSiteKey || null,
      turnstileRequiredForVisitors: true,
      turnstileAction: demoConfig.turnstileExpectedAction,
      primaryModel: pinnedModels.primaryModel,
      fallbackModel: pinnedModels.fallbackModel,
      fallbackEnabled: pinnedModels.fallbackEnabled,
      dailyRequestLimit: demoConfig.dailyRequestLimit,
      dailyUsdLimit: demoConfig.dailyUsdLimit,
      maxOutputTokens: demoConfig.maxOutputTokens,
      modelRegistryLastRefreshed: OPENAI_MODEL_REGISTRY_LAST_REFRESHED
    });
  });

  // 10b. POST /api/demo/support — Hardened OpenAI Customer Support Demonstration
  // Decoupled from BILLING_MAINTENANCE_MODE (Amendment E); guarded by OPENAI_DEMO_ENABLED,
  // verified client IP (Amendment C), Turnstile or Firebase auth, per-instance limiter,
  // server-pinned active models (Amendment A), and atomic UTC daily DB budget (Amendment B).
  app.post(
    '/api/demo/support',
    asyncProviderRoute(async (req, res) => {
      const demoConfig = getDemoSecurityConfig();

      if (!demoConfig.demoEnabled) {
        res.setHeader('Retry-After', '60');
        res.status(503).json({
          error: 'DEMO_DISABLED',
          message: 'The public OpenAI support demonstration is currently disabled.'
        });
        return;
      }

      // Amendment C: Verified client IP (never blindly trusting X-Forwarded-For or unverified CF-Connecting-IP)
      const clientIpRes = extractVerifiedClientIp(req, demoConfig);
      if (!clientIpRes.ok || !clientIpRes.ip) {
        res.status(403).json({
          error: 'UNVERIFIED_CLIENT_IP',
          message: clientIpRes.reason ?? 'Unable to verify client IP address.'
        });
        return;
      }
      const clientIp = clientIpRes.ip;

      // Optional Firebase authentication: signed-in users bypass Turnstile, but STILL face rate limits + global demo budget
      let authenticatedUser: VerifiedUser | null = null;
      const authHeader = req.headers.authorization;
      if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        const bearerToken = authHeader.slice(7).trim();
        if (bearerToken) {
          try {
            authenticatedUser = await verifyBearerToken(bearerToken);
          } catch {
            res.status(401).json({
              error: 'UNAUTHORIZED',
              message: 'Invalid or expired authentication token.'
            });
            return;
          }
        }
      }

      // Per-instance IP (and user) burst limiter applies to ALL demo callers (Amendment C)
      const ipLimitCheck = demoLimiter.check(`support-demo:ip:${clientIp}`, demoConfig.perIpPerMinuteLimit);
      if (!ipLimitCheck.allowed) {
        res.setHeader('Retry-After', String(ipLimitCheck.retryAfterSeconds));
        res.status(429).json({
          error: 'RATE_LIMITED',
          message: 'Support demonstration rate limit reached. Please retry in a moment.',
          retryAfterSeconds: ipLimitCheck.retryAfterSeconds
        });
        return;
      }

      if (authenticatedUser) {
        const userLimitCheck = demoLimiter.check(
          `support-demo:uid:${authenticatedUser.uid}`,
          demoConfig.perIpPerMinuteLimit
        );
        if (!userLimitCheck.allowed) {
          res.setHeader('Retry-After', String(userLimitCheck.retryAfterSeconds));
          res.status(429).json({
            error: 'RATE_LIMITED',
            message: 'Support demonstration user rate limit reached. Please retry in a moment.',
            retryAfterSeconds: userLimitCheck.retryAfterSeconds
          });
          return;
        }
      } else {
        // Unauthenticated visitor: require verified Cloudflare Turnstile token (fail-closed)
        const headerToken = req.headers['cf-turnstile-response'];
        const rawTurnstileToken =
          typeof req.body?.turnstileToken === 'string'
            ? req.body.turnstileToken
            : typeof headerToken === 'string'
              ? headerToken
              : '';

        const verification = turnstileVerifier
          ? await turnstileVerifier({
              token: rawTurnstileToken,
              remoteIp: clientIp,
              expectedHostnames: demoConfig.turnstileExpectedHostnames,
              expectedAction: demoConfig.turnstileExpectedAction
            })
          : await verifyTurnstileToken({
              token: rawTurnstileToken,
              remoteIp: clientIp,
              secretKey: demoConfig.turnstileSecretKey,
              expectedHostnames: demoConfig.turnstileExpectedHostnames,
              expectedAction: demoConfig.turnstileExpectedAction,
              timeoutMs: demoConfig.turnstileTimeoutMs,
              replayCache: turnstileReplayCache
            });

        if (!verification.ok) {
          res.status(verification.httpStatus ?? 403).json({
            error: 'TURNSTILE_FAILED',
            message: verification.reason ?? 'Turnstile human verification failed.'
          });
          return;
        }
      }

      // P0-1: Caller-supplied model / fallbackModel / fallbackEnabled are strictly ignored.
      const question = typeof req.body?.question === 'string' ? req.body.question : '';

      const response = await runCustomerSupportDemo(gateway, {
        question,
        tenantId: 'platform-demo',
        userId: authenticatedUser ? authenticatedUser.uid : 'public-demo-visitor',
        projectId: 'support-demo',
        credentialMode: 'PLATFORM_MANAGED',
        maxOutputTokens: demoConfig.maxOutputTokens,
        dailyRequestLimit: demoConfig.dailyRequestLimit,
        dailyUsdLimit: demoConfig.dailyUsdLimit,
        billingEnv
      });

      res.json({ ok: true, ...response });
    })
  );

  // Keep PLAN_MATRIX referenced cleanly
  void PLAN_MATRIX;
}
