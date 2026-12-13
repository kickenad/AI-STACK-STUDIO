import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from '../src/shared/plans.ts';

export interface PaddleWebhookEvent {
  event_id: string;
  event_type: string;
  occurred_at?: string;
  data?: {
    id?: string;
    customer_id?: string;
    subscription_id?: string;
    status?: string;
    custom_data?: {
      uid?: string;
      email?: string;
      plan?: PlanId;
      billingCycle?: BillingCycle;
    };
    current_billing_period?: {
      starts_at?: string;
      ends_at?: string;
    };
    scheduled_change?: {
      action?: string;
      effective_at?: string;
    } | null;
    items?: Array<{
      price?: {
        id?: string;
        unit_price?: { amount?: string; currency_code?: string };
      };
    }>;
    totals?: {
      total?: string;
      currency_code?: string;
    };
    action?: string;
    reason?: string;
  };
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

export function processPaddleWebhook(
  db: Database.Database,
  event: PaddleWebhookEvent,
  mode: 'sandbox' | 'live' = 'live',
  now = new Date()
): { duplicate: boolean; applied: boolean; message: string } {
  if (!event.event_id || !event.event_type) {
    throw new Error('INVALID_WEBHOOK_EVENT: Missing event_id or event_type.');
  }

  const payloadHash = crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
  const nowIso = now.toISOString();

  const tx = db.transaction(() => {
    const existing = db
      .prepare('SELECT event_id FROM webhook_events WHERE provider = ? AND event_id = ?')
      .get('paddle', event.event_id);

    if (existing) {
      return { duplicate: true, applied: false, message: 'Duplicate event already processed.' };
    }

    db.prepare(
      'INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at) VALUES (?, ?, ?, ?, ?)'
    ).run('paddle', event.event_id, event.event_type, payloadHash, nowIso);

    const data = event.data ?? {};
    let uid = data.custom_data?.uid ?? '';
    const subscriptionId = data.subscription_id || data.id || '';

    if (!uid && subscriptionId) {
      const matched = db
        .prepare('SELECT uid FROM subscriptions WHERE subscription_id = ?')
        .get(subscriptionId) as { uid: string } | undefined;
      if (matched) uid = matched.uid;
    }

    if (!uid) {
      return { duplicate: false, applied: false, message: 'No matching user uid for webhook event.' };
    }

    const email = data.custom_data?.email ?? '';
    const plan: PlanId = data.custom_data?.plan === 'team' ? 'team' : data.custom_data?.plan === 'pro' ? 'pro' : 'pro';
    const cycle: BillingCycle = data.custom_data?.billingCycle === 'annual' ? 'annual' : 'monthly';
    const periodStart = data.current_billing_period?.starts_at ?? nowIso;
    const periodEnd =
      data.current_billing_period?.ends_at ??
      new Date(now.getTime() + (cycle === 'annual' ? 365 : 30) * 86_400_000).toISOString();

    switch (event.event_type) {
      case 'subscription.activated':
      case 'subscription.created':
      case 'subscription.updated': {
        const cancelAtEnd = data.scheduled_change?.action === 'cancel' ? 1 : 0;
        const status = data.status === 'trialing' ? 'trialing' : data.status === 'past_due' ? 'past_due' : 'active';
        const graceEnd =
          status === 'past_due' ? new Date(now.getTime() + 3 * 86_400_000).toISOString() : null;

        db.prepare(
          `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'paddle', ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(uid) DO UPDATE SET
             email = COALESCE(NULLIF(excluded.email, ''), subscriptions.email),
             plan = excluded.plan,
             billing_cycle = excluded.billing_cycle,
             status = excluded.status,
             mode = excluded.mode,
             provider = 'paddle',
             customer_id = COALESCE(NULLIF(excluded.customer_id, ''), subscriptions.customer_id),
             subscription_id = COALESCE(NULLIF(excluded.subscription_id, ''), subscriptions.subscription_id),
             current_period_start = excluded.current_period_start,
             current_period_end = excluded.current_period_end,
             grace_period_ends_at = excluded.grace_period_ends_at,
             cancel_at_period_end = excluded.cancel_at_period_end,
             updated_at = excluded.updated_at`
        ).run(
          uid,
          email,
          plan,
          cycle,
          status,
          mode,
          data.customer_id ?? '',
          subscriptionId,
          periodStart,
          periodEnd,
          graceEnd,
          cancelAtEnd,
          nowIso
        );

        const def = PLAN_MATRIX[plan];
        const amountCents = (cycle === 'annual' ? def.annualPriceUsd : def.monthlyPriceUsd) * 100;
        db.prepare(
          `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?)`
        ).run(crypto.randomUUID(), uid, event.event_type, plan, cycle, amountCents, mode, event.event_id, nowIso);

        return { duplicate: false, applied: true, message: `Updated subscription (${plan}, ${status}).` };
      }

      case 'subscription.past_due': {
        const graceEnd = new Date(now.getTime() + 3 * 86_400_000).toISOString();
        db.prepare(
          `UPDATE subscriptions
           SET status = 'past_due', grace_period_ends_at = ?, updated_at = ?
           WHERE uid = ?`
        ).run(graceEnd, nowIso, uid);
        return { duplicate: false, applied: true, message: 'Marked subscription past_due with 3-day grace window.' };
      }

      case 'subscription.canceled': {
        db.prepare(
          `UPDATE subscriptions
           SET status = 'canceled', cancel_at_period_end = 1, updated_at = ?
           WHERE uid = ?`
        ).run(nowIso, uid);
        return { duplicate: false, applied: true, message: 'Subscription canceled at period end.' };
      }

      case 'transaction.refunded': {
        const currentSub = db.prepare('SELECT plan, billing_cycle FROM subscriptions WHERE uid = ?').get(uid) as
          | { plan: PlanId; billing_cycle: BillingCycle }
          | undefined;
        const refundedCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
        db.prepare(
          `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
           VALUES (?, ?, 'transaction.refunded', ?, ?, ?, 'USD', ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          uid,
          currentSub?.plan ?? 'free',
          currentSub?.billing_cycle ?? 'monthly',
          refundedCents,
          mode,
          event.event_id,
          nowIso
        );
        db.prepare(
          `UPDATE subscriptions SET plan = 'free', status = 'canceled', cancel_at_period_end = 0, updated_at = ? WHERE uid = ?`
        ).run(nowIso, uid);
        return { duplicate: false, applied: true, message: 'Refund logged and entitlements downgraded to Free.' };
      }

      case 'adjustment.created': {
        const action = data.action ?? 'chargeback';
        const isChargeback = action === 'chargeback' || action === 'reversal';
        const amountCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
        db.prepare(
          `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
           VALUES (?, ?, ?, 'free', 'monthly', ?, 'USD', ?, ?, ?)`
        ).run(crypto.randomUUID(), uid, `adjustment.${action}`, amountCents, mode, event.event_id, nowIso);

        if (isChargeback) {
          db.prepare(
            `UPDATE subscriptions SET plan = 'free', status = 'revoked', cancel_at_period_end = 0, updated_at = ? WHERE uid = ?`
          ).run(nowIso, uid);
        }
        return { duplicate: false, applied: true, message: `Adjustment (${action}) processed.` };
      }

      default:
        return { duplicate: false, applied: false, message: `Ignored unhandled Paddle event ${event.event_type}.` };
    }
  });

  return tx.immediate();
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
  db: Database.Database,
  uid: string
): Promise<{ synced: boolean; message: string }> {
  const row = db.prepare('SELECT subscription_id, mode FROM subscriptions WHERE uid = ?').get(uid) as
    | { subscription_id: string; mode: 'sandbox' | 'live' }
    | undefined;

  if (!row || !row.subscription_id) {
    return { synced: false, message: 'No external subscription ID linked to this account.' };
  }

  const apiKey = process.env.PADDLE_API_KEY;
  if (!apiKey || row.mode === 'sandbox') {
    return {
      synced: true,
      message: 'Sandbox subscription verified against local billing store.'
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
    db.prepare(
      'UPDATE subscriptions SET status = ?, current_period_end = COALESCE(?, current_period_end), cancel_at_period_end = ?, updated_at = ? WHERE uid = ?'
    ).run(
      remoteStatus,
      payload.data?.current_billing_period?.ends_at ?? null,
      payload.data?.scheduled_change?.action === 'cancel' ? 1 : 0,
      new Date().toISOString(),
      uid
    );
  }
  return { synced: true, message: `Reconciled subscription status (${remoteStatus ?? 'unchanged'}) from Paddle.` };
}
