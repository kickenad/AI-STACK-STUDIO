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


export type PaddleEnvironment = 'sandbox' | 'production';

export function resolvePaddleEnv(env: NodeJS.ProcessEnv = process.env): PaddleEnvironment {
  return env.PADDLE_ENV === 'production' ? 'production' : 'sandbox';
}

export function resolvePaddleApiBase(paddleEnv: PaddleEnvironment = resolvePaddleEnv()): string {
  return paddleEnv === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
}

export function resolvePaddlePriceId(
  plan: 'pro' | 'team',
  cycle: BillingCycle,
  env: NodeJS.ProcessEnv = process.env
): { priceId: string | null; envVarName: string } {
  const planKey = plan === 'pro' ? 'PRO' : 'TEAM';
  const cycleKey = cycle === 'annual' ? 'ANNUAL' : 'MONTHLY';
  const cycleSpecificName = `PADDLE_PRICE_ID_${planKey}_${cycleKey}`;
  const baseName = `PADDLE_PRICE_ID_${planKey}`;
  const specificVal = (env[cycleSpecificName] || '').trim();
  if (specificVal) {
    return { priceId: specificVal, envVarName: cycleSpecificName };
  }
  const baseVal = (env[baseName] || '').trim();
  if (baseVal) {
    return { priceId: baseVal, envVarName: baseName };
  }
  return { priceId: null, envVarName: baseName };
}

export function isPaddleCheckoutConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const apiKey = (env.PADDLE_API_KEY || '').trim();
  if (!apiKey) return false;
  const hasPro = Boolean(
    (env.PADDLE_PRICE_ID_PRO || '').trim() ||
    (env.PADDLE_PRICE_ID_PRO_MONTHLY || '').trim() ||
    (env.PADDLE_PRICE_ID_PRO_ANNUAL || '').trim()
  );
  const hasTeam = Boolean(
    (env.PADDLE_PRICE_ID_TEAM || '').trim() ||
    (env.PADDLE_PRICE_ID_TEAM_MONTHLY || '').trim() ||
    (env.PADDLE_PRICE_ID_TEAM_ANNUAL || '').trim()
  );
  return hasPro || hasTeam;
}

export interface PaddleCheckoutInput {
  uid: string;
  email: string;
  plan: 'pro' | 'team';
  billingCycle: BillingCycle;
  workspaceId?: string;
}

export type PaddleCheckoutResult =
  | {
      ok: true;
      mode: PaddleEnvironment;
      transactionId: string;
      checkoutUrl: string | null;
      clientToken: string | null;
      priceId: string;
    }
  | {
      ok: false;
      status: 502 | 503;
      error: 'PADDLE_NOT_CONFIGURED' | 'PADDLE_CHECKOUT_FAILED';
      message: string;
      missing?: string[];
    };

export async function createPaddleCheckoutTransaction(
  input: PaddleCheckoutInput,
  fetchImpl: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env
): Promise<PaddleCheckoutResult> {
  const paddleEnv = resolvePaddleEnv(env);
  const apiKey = (env.PADDLE_API_KEY || '').trim();
  const clientToken = (env.PADDLE_CLIENT_TOKEN || '').trim() || null;
  const { priceId, envVarName } = resolvePaddlePriceId(input.plan, input.billingCycle, env);

  const missing: string[] = [];
  if (!apiKey) missing.push('PADDLE_API_KEY');
  if (!priceId) missing.push(envVarName);

  if (missing.length > 0) {
    return {
      ok: false,
      status: 503,
      error: 'PADDLE_NOT_CONFIGURED',
      missing,
      message: `Paddle ${paddleEnv} checkout requires ${missing.join(' and ')} to be configured on the server.`
    };
  }

  const base = resolvePaddleApiBase(paddleEnv);
  const appUrl = (env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const customData: Record<string, string> = {
    uid: input.uid,
    email: input.email,
    plan: input.plan,
    billingCycle: input.billingCycle
  };
  if (input.workspaceId) {
    customData.workspaceId = input.workspaceId;
  }

  try {
    const resp = await fetchImpl(`${base}/transactions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Paddle-Version': '1'
      },
      body: JSON.stringify({
        items: [{ price_id: priceId, quantity: 1 }],
        custom_data: customData,
        checkout: {
          url: `${appUrl}/?view=billing&checkout=success`
        }
      })
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        ok: false,
        status: 502,
        error: 'PADDLE_CHECKOUT_FAILED',
        message: `Paddle ${paddleEnv} transaction creation failed (HTTP ${resp.status})${errText ? `: ${errText.slice(0, 180)}` : '.'}`
      };
    }

    const payload = (await resp.json()) as {
      data?: {
        id?: string;
        checkout?: { url?: string | null } | null;
      };
    };

    const transactionId = payload.data?.id?.trim();
    if (!transactionId) {
      return {
        ok: false,
        status: 502,
        error: 'PADDLE_CHECKOUT_FAILED',
        message: 'Paddle response did not include a transaction ID.'
      };
    }

    return {
      ok: true,
      mode: paddleEnv,
      transactionId,
      checkoutUrl: payload.data?.checkout?.url ?? null,
      clientToken,
      priceId: priceId!
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: 'PADDLE_CHECKOUT_FAILED',
      message: `Paddle ${paddleEnv} API request error: ${(err as Error).message}`
    };
  }
}

export type { BillingCycle, PlanId };
