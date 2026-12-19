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
