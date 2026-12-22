import type { Pool } from 'pg';
import {
  APPROVED_PG_APP_BUDGET,
  APPROVED_PG_MAINTENANCE_RESERVE,
  APPROVED_PG_MAX_CONNECTIONS,
  APPROVED_PG_SUPERUSER_RESERVED
} from '../src/db/index.ts';

export type PgActivityRow = {
  pid: number;
  application_name: string | null;
  usename: string | null;
  client_addr: string | null;
  state: string | null;
  backend_type: string | null;
  backend_start: string | null;
};

export type ConnectionCategory = 'application' | 'maintenance_agent' | 'admin_or_migration' | 'background_worker';

export interface ClassifiedConnection {
  pid: number;
  category: ConnectionCategory;
  applicationName: string;
  usename: string;
  clientAddr: string;
  state: string;
  backendType: string;
  backendStart: string;
}

export interface PgReserveReport {
  checkedAt: string;
  maxConnections: number;
  superuserReserved: number;
  maintenanceAllowance: number;
  appBudget: number;
  totalClientBackends: number;
  excludedBackgroundWorkers: number;
  applicationConnections: number;
  nonApplicationConnections: number;
  remainingMaintenanceHeadroom: number;
  alerts: string[];
  ok: boolean;
  connections: ClassifiedConnection[];
}

export interface ReserveMonitorClient {
  query: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  release: () => void;
}

export interface ReserveMonitorPool {
  connect: () => Promise<ReserveMonitorClient>;
}

export const ALLOWED_PG_APP_USERNAMES = new Set(['ai_stack_app', 'ai_studio_app_user']);
const APP_USERNAMES = ALLOWED_PG_APP_USERNAMES;
const AGENT_APPS = new Set(['cloudsqlagent', 'cloudsqlproxy']);

export function classifyPgConnections(rows: PgActivityRow[]): PgReserveReport {
  const checkedAt = new Date().toISOString();
  let excludedBackgroundWorkers = 0;
  let applicationConnections = 0;
  let nonApplicationConnections = 0;
  const connections: ClassifiedConnection[] = [];

  for (const row of rows) {
    const backendType = (row.backend_type ?? '').trim();
    if (backendType !== 'client backend') {
      excludedBackgroundWorkers++;
      continue;
    }

    const appName = (row.application_name ?? '').trim();
    const usename = (row.usename ?? '').trim();
    const clientAddr = (row.client_addr ?? 'local_socket').trim();
    const state = (row.state ?? 'unknown').trim();
    const backendStart = row.backend_start ?? '';

    let category: ConnectionCategory;
    if (APP_USERNAMES.has(usename)) {
      category = 'application';
      applicationConnections++;
    } else if (usename === 'cloudsqladmin' || AGENT_APPS.has(appName)) {
      category = 'maintenance_agent';
      nonApplicationConnections++;
    } else {
      category = 'admin_or_migration';
      nonApplicationConnections++;
    }

    connections.push({
      pid: Number(row.pid),
      category,
      applicationName: appName || '(unset)',
      usename: usename || '(unset)',
      clientAddr,
      state,
      backendType,
      backendStart
    });
  }

  const totalClientBackends = applicationConnections + nonApplicationConnections;
  const nonSuperuserCapacity = APPROVED_PG_MAX_CONNECTIONS - APPROVED_PG_SUPERUSER_RESERVED;
  const alerts: string[] = [];

  if (nonApplicationConnections > APPROVED_PG_MAINTENANCE_RESERVE) {
    alerts.push(
      `NON_APP_RESERVE_EXCEEDED: ${nonApplicationConnections} non-application client connections exceed the ${APPROVED_PG_MAINTENANCE_RESERVE}-connection maintenance allowance.`
    );
  }
  if (applicationConnections > APPROVED_PG_APP_BUDGET) {
    alerts.push(
      `APP_BUDGET_EXCEEDED: ${applicationConnections} application client connections exceed the ${APPROVED_PG_APP_BUDGET}-connection app budget.`
    );
  }
  if (totalClientBackends > nonSuperuserCapacity) {
    alerts.push(
      `CLIENT_CAPACITY_EXCEEDED: ${totalClientBackends} total client connections exceed non-superuser ceiling (${nonSuperuserCapacity}).`
    );
  }

  return {
    checkedAt,
    maxConnections: APPROVED_PG_MAX_CONNECTIONS,
    superuserReserved: APPROVED_PG_SUPERUSER_RESERVED,
    maintenanceAllowance: APPROVED_PG_MAINTENANCE_RESERVE,
    appBudget: APPROVED_PG_APP_BUDGET,
    totalClientBackends,
    excludedBackgroundWorkers,
    applicationConnections,
    nonApplicationConnections,
    remainingMaintenanceHeadroom: Math.max(0, APPROVED_PG_MAINTENANCE_RESERVE - nonApplicationConnections),
    alerts,
    ok: alerts.length === 0,
    connections
  };
}

/**
 * Executes a strictly bounded, read-only check of pg_stat_activity outside normal HTTP request paths.
 * Never invoked inside Express request handlers.
 */
export async function inspectPgConnectionReserve(
  pool: Pool | ReserveMonitorPool,
  options: { statementTimeoutMs?: number; rowLimit?: number } = {}
): Promise<PgReserveReport> {
  const statementTimeoutMs = Math.min(5_000, Math.max(500, options.statementTimeoutMs ?? 3_000));
  const rowLimit = Math.min(250, Math.max(10, options.rowLimit ?? 200));

  const rawClient = await pool.connect();
  const client = rawClient as unknown as ReserveMonitorClient;
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);
    // Inspect all active backends up to rowLimit so classifier explicitly counts & excludes background workers
    const res = await client.query<PgActivityRow>(
      `SELECT pid,
              COALESCE(application_name, '') AS application_name,
              COALESCE(usename, '') AS usename,
              COALESCE(client_addr::text, 'local_socket') AS client_addr,
              COALESCE(state, '') AS state,
              COALESCE(backend_type, '') AS backend_type,
              COALESCE(backend_start::text, '') AS backend_start
       FROM pg_stat_activity
       ORDER BY backend_start ASC
       LIMIT $1`,
      [rowLimit]
    );
    await client.query('COMMIT');
    return classifyPgConnections(res.rows);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
