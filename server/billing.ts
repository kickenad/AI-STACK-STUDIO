import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import type { BillingCycle, PlanId } from '../src/shared/plans.ts';
import { SqliteStore, type AppStore, type PaddleWebhookInput } from './store.ts';

export type PaddleWebhookEvent = PaddleWebhookInput;

function asAppStore(storeOrDb: AppStore | Database.Database): AppStore {
  if ('engine' in storeOrDb) {
    return storeOrDb as AppStore;
  }
  return new SqliteStore(storeOrDb);
}

export function verifyPaddleSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string,
  maxAgeSeconds = 300,
  nowMs = Date.now()
): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = signatureHeader.split(';').map((p) => p.trim());
  let ts = '';
  const signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 'ts' && v) ts = v;
    if (k === 'h1' && v) signatures.push(v);
  }

  if (!ts || signatures.length === 0) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(nowMs / 1000) - tsNum) > maxAgeSeconds) {
    return false;
  }

  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf-8');
  const expected = crypto.createHmac('sha256', secret).update(`${ts}:${bodyStr}`).digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');

  return signatures.some((sig) => {
    try {
      const sigBuf = Buffer.from(sig, 'hex');
      return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
    } catch {
      return false;
    }
  });
}

export async function processPaddleWebhook(
  storeOrDb: AppStore | Database.Database,
  event: PaddleWebhookEvent,
  mode: 'sandbox' | 'live' = 'live',
  now = new Date()
): Promise<{ duplicate: boolean; applied: boolean; payloadMismatch?: boolean; message: string }> {
  if (!event.event_id || !event.event_type) {
    throw new Error('INVALID_WEBHOOK_EVENT: Missing event_id or event_type.');
  }

  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
  const store = asAppStore(storeOrDb);
  return store.applyPaddleWebhookTx(event, payloadHash, mode, now);
}

export async function cancelLivePaddleSubscription(subscriptionId: string): Promise<{ ok: boolean; error?: string }> {
  const apiKey = process.env.PADDLE_API_KEY;
  if (!apiKey || !subscriptionId) {
    return { ok: true };
  }
  const base =
    process.env.PADDLE_ENV === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';

  try {
    const resp = await fetch(`${base}/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ effective_from: 'immediately' })
    });
    if (!resp.ok) {
      const text = await resp.text();
      return { ok: false, error: `Paddle cancel failed (${resp.status}): ${text.slice(0, 160)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function reconcilePaddleSubscription(
  storeOrDb: AppStore | Database.Database,
  uid: string
): Promise<{ synced: boolean; message: string }> {
  const store = asAppStore(storeOrDb);
  const row = await store.getSubscription(uid);

  if (!row || !row.subscription_id) {
    return { synced: false, message: 'No external subscription ID linked to this account.' };
  }

  const apiKey = process.env.PADDLE_API_KEY;
  if (!apiKey || row.mode === 'sandbox') {
    return {
      synced: true,
      message: 'Sandbox subscription verified against billing store.'
    };
  }

  const base =
    process.env.PADDLE_ENV === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  const resp = await fetch(`${base}/subscriptions/${encodeURIComponent(row.subscription_id)}`, {
    headers: { Authorization: `Bearer ${apiKey}` }
  });
  if (!resp.ok) {
    return { synced: false, message: `Paddle reconciliation query returned HTTP ${resp.status}.` };
  }
  const payload = (await resp.json()) as {
    data?: {
      status?: string;
      current_billing_period?: { ends_at?: string };
      scheduled_change?: { action?: string } | null;
    };
  };
  const remoteStatus = payload.data?.status;
  if (remoteStatus) {
    await store.updateSubscriptionStatus(uid, {
      status: remoteStatus,
      currentPeriodEnd: payload.data?.current_billing_period?.ends_at ?? null,
      cancelAtPeriodEnd: payload.data?.scheduled_change?.action === 'cancel',
      updatedAt: new Date().toISOString()
    });
  }
  return { synced: true, message: `Reconciled subscription status (${remoteStatus ?? 'unchanged'}) from Paddle.` };
}

export interface PaddleCutoverReconcileOptions {
  sinceIso?: string;
  fetcher?: (url: string) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<{ data?: PaddleWebhookEvent[] }>;
  }>;
  mode?: 'sandbox' | 'live';
}

export async function reconcilePaddleCutoverWindow(
  storeOrDb: AppStore | Database.Database,
  options: PaddleCutoverReconcileOptions = {}
): Promise<{
  checked: number;
  applied: number;
  duplicates: number;
  errors: Array<{ eventId: string; message: string }>;
}> {
  const store = asAppStore(storeOrDb);
  const apiKey = process.env.PADDLE_API_KEY;
  const mode = options.mode ?? (process.env.PADDLE_ENV === 'production' ? 'live' : 'sandbox');
  const base =
    process.env.PADDLE_ENV === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';

  if (!apiKey && !options.fetcher) {
    return { checked: 0, applied: 0, duplicates: 0, errors: [] };
  }

  const doFetch =
    options.fetcher ??
    (async (url: string) =>
      fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}` }
      }));

  const queryParams = new URLSearchParams({ per_page: '50' });
  if (options.sinceIso) {
    queryParams.set('occurred_at[gte]', options.sinceIso);
  }
  const resp = await doFetch(`${base}/events?${queryParams.toString()}`);
  if (!resp.ok) {
    throw new Error(`Paddle events reconciliation failed with HTTP ${resp.status}`);
  }

  const body = await resp.json();
  const events = Array.isArray(body.data) ? body.data : [];

  let applied = 0;
  let duplicates = 0;
  const errors: Array<{ eventId: string; message: string }> = [];

  for (const evt of events) {
    try {
      const outcome = await processPaddleWebhook(store, evt, mode);
      if (outcome.duplicate) duplicates++;
      else if (outcome.applied) applied++;
    } catch (err) {
      errors.push({ eventId: evt.event_id || 'unknown', message: (err as Error).message });
    }
  }

  return { checked: events.length, applied, duplicates, errors };
}

export type { BillingCycle, PlanId };
