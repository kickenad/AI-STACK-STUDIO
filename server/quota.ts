import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import {
  PLAN_MATRIX,
  type BillingCycle,
  type BillingMode,
  type PlanDefinition,
  type PlanId,
  type SubscriptionStatus
} from '../src/shared/plans.ts';

export type MeterType = 'diagram' | 'probe' | 'failover';

export interface EffectiveEntitlements {
  uid: string;
  plan: PlanId;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  mode: BillingMode;
  limits: PlanDefinition;
  currentPeriodEnd: string | null;
  gracePeriodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  usage: {
    periodKey: string;
    dayKey: string;
    diagramGenerationsUsed: number;
    healthProbesToday: number;
    failoverTestsToday: number;
    activeJobs: number;
  };
}

export interface ReservationResult {
  ok: boolean;
  reservationId?: string;
  httpStatus?: number;
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
}

function getKeys(now = new Date()) {
  const iso = now.toISOString();
  return {
    nowIso: iso,
    periodKey: iso.slice(0, 7),
    dayKey: iso.slice(0, 10)
  };
}

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  check(key: string, maxPerMinute: number, nowMs = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const windowStart = nowMs - 60_000;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (recent.length >= maxPerMinute) {
      const oldest = recent[0];
      const retryAfter = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: retryAfter };
    }
    recent.push(nowMs);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function resolveEffectivePlan(
  db: Database.Database,
  uid: string,
  billingEnv: 'sandbox' | 'production',
  now = new Date()
): {
  plan: PlanId;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  mode: BillingMode;
  currentPeriodEnd: string | null;
  gracePeriodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
} {
  const row = db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(uid) as
    | {
        uid: string;
        plan: PlanId;
        billing_cycle: BillingCycle;
        status: SubscriptionStatus;
        mode: BillingMode;
        current_period_end: string | null;
        grace_period_ends_at: string | null;
        cancel_at_period_end: number;
      }
    | undefined;

  if (!row) {
    return {
      plan: 'free',
      billingCycle: 'monthly',
      status: 'free',
      mode: 'sandbox',
      currentPeriodEnd: null,
      gracePeriodEndsAt: null,
      cancelAtPeriodEnd: false
    };
  }

  // Strictly isolate sandbox records from production entitlements
  if (billingEnv === 'production' && row.mode === 'sandbox') {
    return {
      plan: 'free',
      billingCycle: 'monthly',
      status: 'free',
      mode: 'live',
      currentPeriodEnd: null,
      gracePeriodEndsAt: null,
      cancelAtPeriodEnd: false
    };
  }

  const nowMs = now.getTime();
  let effectiveStatus = row.status;
  let effectivePlan: PlanId = row.plan;

  if (effectiveStatus === 'revoked' || effectiveStatus === 'expired') {
    effectivePlan = 'free';
  } else if (effectiveStatus === 'past_due') {
    const graceMs = row.grace_period_ends_at ? Date.parse(row.grace_period_ends_at) : 0;
    if (!graceMs || nowMs > graceMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      db.prepare("UPDATE subscriptions SET status = 'expired', plan = 'free', updated_at = ? WHERE uid = ?").run(
        now.toISOString(),
        uid
      );
    }
  } else if (effectiveStatus === 'canceled') {
    const endMs = row.current_period_end ? Date.parse(row.current_period_end) : 0;
    if (!endMs || nowMs > endMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      db.prepare("UPDATE subscriptions SET status = 'expired', plan = 'free', updated_at = ? WHERE uid = ?").run(
        now.toISOString(),
        uid
      );
    }
  } else if ((effectiveStatus === 'active' || effectiveStatus === 'trialing') && row.current_period_end) {
    const endMs = Date.parse(row.current_period_end);
    if (row.cancel_at_period_end && endMs && nowMs > endMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      db.prepare("UPDATE subscriptions SET status = 'expired', plan = 'free', updated_at = ? WHERE uid = ?").run(
        now.toISOString(),
        uid
      );
    }
  }

  return {
    plan: effectivePlan,
    billingCycle: row.billing_cycle,
    status: effectiveStatus,
    mode: row.mode,
    currentPeriodEnd: row.current_period_end,
    gracePeriodEndsAt: row.grace_period_ends_at,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end)
  };
}

function ensureAndRollUsageRow(db: Database.Database, uid: string, now = new Date()) {
  const { nowIso, periodKey, dayKey } = getKeys(now);
  const existing = db.prepare('SELECT * FROM usage_meters WHERE uid = ?').get(uid) as
    | {
        uid: string;
        period_key: string;
        day_key: string;
        diagram_generations_used: number;
        health_probes_today: number;
        failover_tests_today: number;
        active_jobs: number;
      }
    | undefined;

  if (!existing) {
    db.prepare(
      `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
       VALUES (?, ?, ?, 0, 0, 0, 0, ?)`
    ).run(uid, periodKey, dayKey, nowIso);
    return {
      periodKey,
      dayKey,
      diagramGenerationsUsed: 0,
      healthProbesToday: 0,
      failoverTestsToday: 0,
      activeJobs: 0
    };
  }

  let diagrams = existing.diagram_generations_used;
  let probes = existing.health_probes_today;
  let failovers = existing.failover_tests_today;
  let changed = false;

  if (existing.period_key !== periodKey) {
    diagrams = 0;
    changed = true;
  }
  if (existing.day_key !== dayKey) {
    probes = 0;
    failovers = 0;
    changed = true;
  }

  if (changed) {
    db.prepare(
      `UPDATE usage_meters
       SET period_key = ?, day_key = ?, diagram_generations_used = ?, health_probes_today = ?, failover_tests_today = ?, updated_at = ?
       WHERE uid = ?`
    ).run(periodKey, dayKey, diagrams, probes, failovers, nowIso, uid);
  }

  return {
    periodKey,
    dayKey,
    diagramGenerationsUsed: diagrams,
    healthProbesToday: probes,
    failoverTestsToday: failovers,
    activeJobs: existing.active_jobs
  };
}

export function getEffectiveEntitlements(
  db: Database.Database,
  uid: string,
  billingEnv: 'sandbox' | 'production',
  now = new Date()
): EffectiveEntitlements {
  const sub = resolveEffectivePlan(db, uid, billingEnv, now);
  const usage = ensureAndRollUsageRow(db, uid, now);
  return {
    uid,
    plan: sub.plan,
    billingCycle: sub.billingCycle,
    status: sub.status,
    mode: sub.mode,
    limits: PLAN_MATRIX[sub.plan],
    currentPeriodEnd: sub.currentPeriodEnd,
    gracePeriodEndsAt: sub.gracePeriodEndsAt,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    usage
  };
}

export function reserveQuota(
  db: Database.Database,
  uid: string,
  meterType: MeterType,
  units: number,
  billingEnv: 'sandbox' | 'production',
  ttlMs = 60_000,
  now = new Date()
): ReservationResult {
  const runTx = db.transaction((): ReservationResult => {
    const { nowIso } = getKeys(now);
    const sub = resolveEffectivePlan(db, uid, billingEnv, now);
    const limits = PLAN_MATRIX[sub.plan];
    const usage = ensureAndRollUsageRow(db, uid, now);

    // Sweep expired reservations and recompute active_jobs safely
    const expired = db
      .prepare("SELECT COUNT(*) as c FROM quota_reservations WHERE uid = ? AND status = 'reserved' AND expires_at <= ?")
      .get(uid, nowIso) as { c: number };
    if (expired.c > 0) {
      db.prepare("UPDATE quota_reservations SET status = 'released' WHERE uid = ? AND status = 'reserved' AND expires_at <= ?").run(
        uid,
        nowIso
      );
    }

    const activeResRow = db
      .prepare("SELECT COUNT(*) as activeCount, COALESCE(SUM(CASE WHEN meter_type = ? THEN units ELSE 0 END), 0) as reservedUnits FROM quota_reservations WHERE uid = ? AND status = 'reserved'")
      .get(meterType, uid) as { activeCount: number; reservedUnits: number };

    if (activeResRow.activeCount >= limits.maxConcurrentJobs) {
      return {
        ok: false,
        httpStatus: 429,
        errorCode: 'CONCURRENCY_LIMIT_REACHED',
        message: `Concurrency limit (${limits.maxConcurrentJobs}) reached for ${limits.name} plan.`,
        retryAfterSeconds: 3
      };
    }

    const used =
      meterType === 'diagram'
        ? usage.diagramGenerationsUsed
        : meterType === 'probe'
          ? usage.healthProbesToday
          : usage.failoverTestsToday;

    const maxAllowed =
      meterType === 'diagram'
        ? limits.monthlyDiagrams
        : meterType === 'probe'
          ? limits.dailyProbes
          : limits.dailyFailoverTests;

    if (used + activeResRow.reservedUnits + units > maxAllowed) {
      return {
        ok: false,
        httpStatus: 402,
        errorCode: 'QUOTA_EXCEEDED',
        message: `${limits.name} plan ${meterType} quota (${maxAllowed}) exhausted. Upgrade your plan for higher limits.`
      };
    }

    const reservationId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

    db.prepare(
      `INSERT INTO quota_reservations (id, uid, meter_type, units, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, 'reserved', ?, ?)`
    ).run(reservationId, uid, meterType, units, expiresAt, nowIso);

    db.prepare('UPDATE usage_meters SET active_jobs = ?, updated_at = ? WHERE uid = ?').run(
      activeResRow.activeCount + 1,
      nowIso,
      uid
    );

    return { ok: true, reservationId };
  });

  return runTx.immediate();
}

export function commitReservation(db: Database.Database, reservationId: string, now = new Date()): void {
  const tx = db.transaction(() => {
    const row = db.prepare('SELECT * FROM quota_reservations WHERE id = ?').get(reservationId) as
      | { id: string; uid: string; meter_type: MeterType; units: number; status: string }
      | undefined;
    if (!row || row.status !== 'reserved') return;

    const { nowIso } = getKeys(now);
    db.prepare("UPDATE quota_reservations SET status = 'committed' WHERE id = ?").run(reservationId);

    const col =
      row.meter_type === 'diagram'
        ? 'diagram_generations_used'
        : row.meter_type === 'probe'
          ? 'health_probes_today'
          : 'failover_tests_today';

    db.prepare(
      `UPDATE usage_meters
       SET ${col} = ${col} + ?,
           active_jobs = MAX(0, active_jobs - 1),
           updated_at = ?
       WHERE uid = ?`
    ).run(row.units, nowIso, row.uid);
  });
  tx.immediate();
}

export function releaseReservation(db: Database.Database, reservationId: string, now = new Date()): void {
  const tx = db.transaction(() => {
    const row = db.prepare('SELECT * FROM quota_reservations WHERE id = ?').get(reservationId) as
      | { id: string; uid: string; status: string }
      | undefined;
    if (!row || row.status !== 'reserved') return;

    const { nowIso } = getKeys(now);
    db.prepare("UPDATE quota_reservations SET status = 'released' WHERE id = ?").run(reservationId);
    db.prepare('UPDATE usage_meters SET active_jobs = MAX(0, active_jobs - 1), updated_at = ? WHERE uid = ?').run(
      nowIso,
      row.uid
    );
  });
  tx.immediate();
}
