import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

export type PgDb = NodePgDatabase<typeof schema>;

export const APPROVED_PG_MAX_CONNECTIONS = 50;
export const APPROVED_PG_SUPERUSER_RESERVED = 3;
export const APPROVED_PG_MAINTENANCE_RESERVE = 5;
export const APPROVED_PG_APP_BUDGET = 42;
export const APPROVED_FLEET_POOL_CEILING = 40;

export interface ValidatedPoolBudget {
  strict: boolean;
  pgPoolMax: number;
  maxCloudRunInstances: number;
  appConnectionBudget: number;
  fleetMaxConnections: number;
  headroomConnections: number;
}

declare global {
  var _postgresPool: Pool | undefined;
  var _postgresDb: PgDb | undefined;
}

function parseStrictPositiveInt(raw: string | undefined, varName: string): number {
  if (raw === undefined || raw === null) {
    throw new Error(`PG_CONFIG_MISSING: ${varName} is required.`);
  }
  const trimmed = String(raw).trim();
  if (!trimmed) {
    throw new Error(`PG_CONFIG_EMPTY: ${varName} cannot be empty.`);
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`PG_CONFIG_MALFORMED: ${varName} must be a positive integer (received "${raw}").`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`PG_CONFIG_INVALID_RANGE: ${varName} must be > 0 (received ${parsed}).`);
  }
  return parsed;
}

export function isStrictPoolGuardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env['NODE_ENV'] === 'production' ||
    env['BILLING_ENV'] === 'production' ||
    env['STRICT_PG_POOL_GUARD'] === 'true'
  );
}

export function validatePoolBudgetConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { strict?: boolean } = {}
): ValidatedPoolBudget {
  const strict = options.strict ?? isStrictPoolGuardEnabled(env);

  const rawPoolMax = env['PG_POOL_MAX'];
  const rawMaxInstances = env['MAX_CLOUD_RUN_INSTANCES'];
  const rawAppBudget = env['PG_APP_CONNECTION_BUDGET'];

  if (strict) {
    const pgPoolMax = parseStrictPositiveInt(rawPoolMax, 'PG_POOL_MAX');
    const maxCloudRunInstances = parseStrictPositiveInt(rawMaxInstances, 'MAX_CLOUD_RUN_INSTANCES');
    const appConnectionBudget = parseStrictPositiveInt(rawAppBudget, 'PG_APP_CONNECTION_BUDGET');

    if (appConnectionBudget !== APPROVED_PG_APP_BUDGET) {
      throw new Error(
        `PG_APP_CONNECTION_BUDGET_UNAPPROVED: Expected ${APPROVED_PG_APP_BUDGET} (50 max - 3 superuser - 5 maintenance), received ${appConnectionBudget}.`
      );
    }

    const fleetMaxConnections = maxCloudRunInstances * pgPoolMax;
    if (fleetMaxConnections > APPROVED_FLEET_POOL_CEILING) {
      throw new Error(
        `PG_FLEET_POOL_EXCEEDS_CEILING: ${maxCloudRunInstances} instances x PG_POOL_MAX=${pgPoolMax} = ${fleetMaxConnections} exceeds approved fleet ceiling of ${APPROVED_FLEET_POOL_CEILING}.`
      );
    }
    if (fleetMaxConnections > appConnectionBudget) {
      throw new Error(
        `PG_FLEET_POOL_EXCEEDS_BUDGET: ${fleetMaxConnections} exceeds PG_APP_CONNECTION_BUDGET=${appConnectionBudget}.`
      );
    }

    return {
      strict: true,
      pgPoolMax,
      maxCloudRunInstances,
      appConnectionBudget,
      fleetMaxConnections,
      headroomConnections: appConnectionBudget - fleetMaxConnections
    };
  }

  // Non-strict local dev/test mode: validate any explicitly supplied value (no silent clamping),
  // while permitting unset scaling vars in local single-instance preview containers.
  const pgPoolMax = rawPoolMax !== undefined ? parseStrictPositiveInt(rawPoolMax, 'PG_POOL_MAX') : 5;
  const maxCloudRunInstances =
    rawMaxInstances !== undefined ? parseStrictPositiveInt(rawMaxInstances, 'MAX_CLOUD_RUN_INSTANCES') : 1;
  const appConnectionBudget =
    rawAppBudget !== undefined
      ? parseStrictPositiveInt(rawAppBudget, 'PG_APP_CONNECTION_BUDGET')
      : APPROVED_PG_APP_BUDGET;

  if (appConnectionBudget !== APPROVED_PG_APP_BUDGET) {
    throw new Error(
      `PG_APP_CONNECTION_BUDGET_UNAPPROVED: Expected ${APPROVED_PG_APP_BUDGET}, received ${appConnectionBudget}.`
    );
  }

  const fleetMaxConnections = maxCloudRunInstances * pgPoolMax;
  if (fleetMaxConnections > APPROVED_FLEET_POOL_CEILING) {
    throw new Error(
      `PG_FLEET_POOL_EXCEEDS_CEILING: ${maxCloudRunInstances} instances x PG_POOL_MAX=${pgPoolMax} = ${fleetMaxConnections} exceeds approved fleet ceiling of ${APPROVED_FLEET_POOL_CEILING}.`
    );
  }

  return {
    strict: false,
    pgPoolMax,
    maxCloudRunInstances,
    appConnectionBudget,
    fleetMaxConnections,
    headroomConnections: appConnectionBudget - fleetMaxConnections
  };
}

export function assertPoolMatchesBudget(pool: Pool, budget: ValidatedPoolBudget): void {
  const effectiveMax = (pool as unknown as { options?: { max?: unknown } }).options?.max;
  if (effectiveMax !== budget.pgPoolMax) {
    throw new Error(
      `PG_POOL_ACTUAL_MAX_MISMATCH: Instantiated pg.Pool options.max (${String(effectiveMax)}) does not match validated PG_POOL_MAX (${budget.pgPoolMax}).`
    );
  }
}

export function assertRuntimePostgresPoolGuard(
  env: NodeJS.ProcessEnv = process.env,
  pool?: Pool
): ValidatedPoolBudget {
  const budget = validatePoolBudgetConfig(env);
  if (pool) {
    assertPoolMatchesBudget(pool, budget);
  } else if (global._postgresPool) {
    assertPoolMatchesBudget(global._postgresPool, budget);
  }
  return budget;
}

export function isPostgresConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME']
  );
}

export function createPool(): Pool {
  if (!global._postgresPool) {
    const budget = validatePoolBudgetConfig(process.env);
    const pool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      ssl: false,
      max: budget.pgPoolMax,
      min: 0,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000
    });

    assertPoolMatchesBudget(pool, budget);

    pool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
    global._postgresPool = pool;
  } else {
    const budget = validatePoolBudgetConfig(process.env);
    assertPoolMatchesBudget(global._postgresPool, budget);
  }
  return global._postgresPool;
}

export function getPgDb(): PgDb {
  if (!global._postgresDb) {
    global._postgresDb = drizzle(createPool(), { schema });
  }
  return global._postgresDb;
}

const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', '57P01', '57P02', '57P03', '08006', '08003', '08000', '40001']);

export function isTransientPgError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: { code?: string }; message?: string };
  const code = e.code || e.cause?.code || '';
  if (TRANSIENT_CODES.has(code)) return true;
  const msg = (e.message || '').toLowerCase();
  return msg.includes('connection terminated') || msg.includes('timeout exceeded when trying to connect');
}

export async function withTransientPgRetry<T>(
  operation: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const maxAttempts = Math.min(3, Math.max(1, options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(500, options.baseDelayMs ?? 500);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isTransientPgError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 150);
      const delay = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

export { schema };
