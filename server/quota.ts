import type Database from 'better-sqlite3';
import type {
  BillingCycle,
  BillingMode,
  PlanDefinition,
  PlanId,
  SubscriptionStatus
} from '../src/shared/plans.ts';
import {
  SqliteStore,
  type AppStore,
  type EffectivePlanState,
  type MeterType as StoreMeterType,
  type ReservationResult as StoreReservationResult
} from './store.ts';

export type MeterType = StoreMeterType;
export type ReservationResult = StoreReservationResult;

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

function asAppStore(storeOrDb: AppStore | Database.Database): AppStore {
  if ('engine' in storeOrDb) {
    return storeOrDb as AppStore;
  }
  return new SqliteStore(storeOrDb);
}

/**
 * Bounded per-instance sliding window rate limiter.
 * Note (Amendment C): This limiter provides per-instance burst protection only.
 * Global cross-instance demo limits are enforced atomically in the database
 * via AppStore.reserveDemoOpenAIUsage().
 */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private checksSincePrune = 0;

  constructor(options: { windowMs?: number; maxKeys?: number } = {}) {
    this.windowMs = Math.max(1_000, options.windowMs ?? 60_000);
    this.maxKeys = Math.max(1, options.maxKeys ?? 10_000);
  }

  prune(nowMs = Date.now()): number {
    const windowStart = nowMs - this.windowMs;
    let removed = 0;
    for (const [k, timestamps] of this.hits.entries()) {
      const recent = timestamps.filter((t) => t > windowStart);
      if (recent.length === 0) {
        this.hits.delete(k);
        removed += 1;
      } else if (recent.length !== timestamps.length) {
        this.hits.set(k, recent);
      }
    }
    return removed;
  }

  getTrackedKeyCount(nowMs?: number): number {
    if (nowMs !== undefined) {
      this.prune(nowMs);
    }
    return this.hits.size;
  }

  check(key: string, maxPerWindow: number, nowMs = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    this.checksSincePrune += 1;
    if (this.checksSincePrune >= 256 || this.hits.size >= this.maxKeys) {
      this.prune(nowMs);
      this.checksSincePrune = 0;
    }

    const windowStart = nowMs - this.windowMs;
    const existing = this.hits.get(key);
    const recent = existing ? existing.filter((t) => t > windowStart) : [];

    // Enforce hard maxKeys cap for unseen keys by evicting oldest tracked entries
    if (!existing && this.hits.size >= this.maxKeys) {
      this.prune(nowMs);
      while (this.hits.size >= this.maxKeys) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey === undefined) break;
        this.hits.delete(oldestKey);
      }
    }

    if (recent.length >= maxPerWindow) {
      const oldest = recent[0];
      const retryAfter = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      // Refresh LRU insertion order
      this.hits.delete(key);
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: retryAfter };
    }

    recent.push(nowMs);
    this.hits.delete(key);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export async function resolveEffectivePlan(
  storeOrDb: AppStore | Database.Database,
  uid: string,
  billingEnv: 'sandbox' | 'production',
  now = new Date()
): Promise<EffectivePlanState> {
  return asAppStore(storeOrDb).resolveEffectivePlan(uid, billingEnv, now);
}

export async function getEffectiveEntitlements(
  storeOrDb: AppStore | Database.Database,
  uid: string,
  billingEnv: 'sandbox' | 'production',
  now = new Date()
): Promise<EffectiveEntitlements> {
  return asAppStore(storeOrDb).getEffectiveEntitlements(uid, billingEnv, now);
}

export async function reserveQuota(
  storeOrDb: AppStore | Database.Database,
  uid: string,
  meterType: MeterType,
  units: number,
  billingEnv: 'sandbox' | 'production',
  ttlMs = 60_000,
  now = new Date()
): Promise<ReservationResult> {
  return asAppStore(storeOrDb).reserveQuota(uid, meterType, units, billingEnv, ttlMs, now);
}

export async function renewReservation(
  storeOrDb: AppStore | Database.Database,
  reservationId: string,
  ttlMs = 60_000,
  now = new Date()
): Promise<{ renewed: boolean; expiresAt?: string }> {
  return asAppStore(storeOrDb).renewReservation(reservationId, ttlMs, now);
}

export async function commitReservation(
  storeOrDb: AppStore | Database.Database,
  reservationId: string,
  now = new Date()
): Promise<{ committed: boolean; alreadyApplied: boolean; expiredBeforeCommit: boolean }> {
  return asAppStore(storeOrDb).commitReservation(reservationId, now);
}

export async function releaseReservation(
  storeOrDb: AppStore | Database.Database,
  reservationId: string,
  now = new Date()
): Promise<{ released: boolean }> {
  return asAppStore(storeOrDb).releaseReservation(reservationId, now);
}
