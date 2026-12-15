import 'dotenv/config';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import express, { type Express } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROVIDER_ALLOWLIST, PROVIDER_CATALOG } from './src/shared/catalog.ts';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from './src/shared/plans.ts';
import {
  getAdminRole,
  requireAdmin,
  requireAuth,
  writeAuditLog,
  type AuthenticatedRequest
} from './server/auth.ts';
import {
  cancelLivePaddleSubscription,
  processPaddleWebhook,
  reconcilePaddleSubscription,
  verifyPaddleSignature,
  type PaddleWebhookEvent
} from './server/billing.ts';
import { getStorageDiagnostics, openDatabase } from './server/db.ts';
import { generateCutoutAsset, generateLayeredSvgDiagram } from './server/geminiLayers.ts';
import {
  createSafeHttpsAgent,
  probeAllowlistedProvider,
  runFailoverSequence,
  type FailoverHopInput
} from './server/networkGuard.ts';
import {
  commitReservation,
  getEffectiveEntitlements,
  releaseReservation,
  reserveQuota,
  SlidingWindowLimiter
} from './server/quota.ts';

export interface AppDependencies {
  db?: Database.Database;
  billingEnv?: 'sandbox' | 'production';
  geminiSvgGenerator?: typeof generateLayeredSvgDiagram;
  geminiCutoutGenerator?: typeof generateCutoutAsset;
  probeRunner?: typeof probeAllowlistedProvider;
  failoverRunner?: typeof runFailoverSequence;
}

export function createApp(deps: AppDependencies = {}): { app: Express; db: Database.Database } {
  const app = express();
  const db = deps.db ?? openDatabase();
  const billingEnv = deps.billingEnv ?? (process.env.BILLING_ENV === 'production' ? 'production' : 'sandbox');
  const burstLimiter = new SlidingWindowLimiter();
  const safeAgent = createSafeHttpsAgent();

  const runSvg = deps.geminiSvgGenerator ?? generateLayeredSvgDiagram;
  const runCutout = deps.geminiCutoutGenerator ?? generateCutoutAsset;
  const runProbe = deps.probeRunner ?? ((id: string) => probeAllowlistedProvider(id, safeAgent));
  const runFailover = deps.failoverRunner ?? ((hops: FailoverHopInput[]) => runFailoverSequence(hops, safeAgent));

  app.set('trust proxy', 1);

  // Raw body route for Paddle Webhook HMAC verification MUST precede express.json()
  app.post('/api/webhooks/paddle', express.raw({ type: 'application/json', limit: '512kb' }), (req, res) => {
    const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
    const sigHeader = req.headers['paddle-signature'] as string | undefined;
    const secret = process.env.PADDLE_WEBHOOK_SECRET || '';

    if (!secret) {
      res.status(503).json({
        error: 'WEBHOOK_SECRET_NOT_CONFIGURED',
        message: 'PADDLE_WEBHOOK_SECRET is not configured on this server.'
      });
      return;
    }

    if (!verifyPaddleSignature(rawBuf, sigHeader, secret)) {
      res.status(401).json({ error: 'INVALID_SIGNATURE', message: 'Paddle webhook signature verification failed.' });
      return;
    }

    let event: PaddleWebhookEvent;
    try {
      event = JSON.parse(rawBuf.toString('utf-8')) as PaddleWebhookEvent;
    } catch {
      res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed webhook JSON payload.' });
      return;
    }

    try {
      const mode = process.env.PADDLE_ENV === 'production' ? 'live' : 'sandbox';
      const outcome = processPaddleWebhook(db, event, mode);
      res.status(200).json({ ok: true, ...outcome });
    } catch (err) {
      res.status(400).json({ error: 'WEBHOOK_PROCESSING_FAILED', message: (err as Error).message });
    }
  });

  app.use(express.json({ limit: '1mb' }));

  // 1. Public Health & Infrastructure Status
  app.get('/api/health', (_req, res) => {
    const storage = getStorageDiagnostics(db);
    const verifications = db
      .prepare('SELECT provider_id, last_checked_at, http_status, latency_ms, reachability_state FROM catalog_verifications')
      .all();

    res.json({
      ok: storage.integrityOk,
      service: "RAJIB'S AI STACK API",
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      paddleConfigured: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET),
      storage,
      catalogCount: PROVIDER_CATALOG.length,
      verifiedEndpointsCount: verifications.length
    });
  });

  // 2. Public Catalog, Plans & Recent Probe History
  app.get('/api/catalog/providers', (_req, res) => {
    const verifications = db
      .prepare('SELECT provider_id, last_checked_at, http_status, latency_ms, reachability_state FROM catalog_verifications')
      .all() as Array<{
      provider_id: string;
      last_checked_at: string;
      http_status: number | null;
      latency_ms: number | null;
      reachability_state: string;
    }>;

    const latestProbes = db
      .prepare(
        `SELECT ph.* FROM probe_history ph
         INNER JOIN (
           SELECT provider_id, MAX(checked_at) AS max_checked
           FROM probe_history
           GROUP BY provider_id
         ) latest ON ph.provider_id = latest.provider_id AND ph.checked_at = latest.max_checked`
      )
      .all() as Array<{
      provider_id: string;
      reachability_status: string;
      model_availability: string;
      http_status: number | null;
      latency_ms: number | null;
      checked_at: string;
    }>;

    const verificationMap = new Map(verifications.map((v) => [v.provider_id, v]));
    const probeMap = new Map(latestProbes.map((p) => [p.provider_id, p]));

    res.json({
      providers: PROVIDER_CATALOG.map((p) => ({
        ...p,
        latestProbe: probeMap.get(p.id) ?? null,
        catalogVerification: verificationMap.get(p.id) ?? null
      })),
      plans: PLAN_MATRIX
    });
  });

  // 3. Authenticated User Entitlements, Ledger & Admin Bootstrap Check
  app.get('/api/me/entitlements', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const mode = billingEnv === 'production' ? 'live' : 'sandbox';
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, updated_at)
       VALUES (?, ?, 'free', 'monthly', 'free', ?, 'none', ?)
       ON CONFLICT(uid) DO UPDATE SET
         email = CASE WHEN excluded.email != '' THEN excluded.email ELSE subscriptions.email END`
    ).run(user.uid, user.email, mode, nowIso);

    const entitlements = getEffectiveEntitlements(db, user.uid, billingEnv);
    const adminRole = getAdminRole(db, user.uid);
    const adminCount = (
      db.prepare('SELECT COUNT(*) as c FROM admin_roles WHERE revoked_at IS NULL').get() as { c: number }
    ).c;

    const bootstrapEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
    const canBootstrapAdmin =
      adminCount === 0 && (!bootstrapEmail || bootstrapEmail === user.email.toLowerCase());

    const ledger = db
      .prepare('SELECT * FROM billing_ledger WHERE uid = ? ORDER BY created_at DESC LIMIT 20')
      .all(user.uid);

    res.json({
      entitlements,
      adminRole,
      canBootstrapAdmin,
      billingEnv,
      paddleConfigured: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET),
      ledger
    });
  });

  // 4. One-Time RBAC Super Admin Bootstrap
  app.post('/api/admin/bootstrap', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const bootstrapEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();

    const tx = db.transaction(() => {
      const existingAdmins = db
        .prepare('SELECT COUNT(*) as c FROM admin_roles WHERE revoked_at IS NULL')
        .get() as { c: number };
      if (existingAdmins.c > 0) {
        return { ok: false, status: 409, message: 'Admin RBAC has already been bootstrapped.' };
      }
      if (bootstrapEmail && user.email.toLowerCase() !== bootstrapEmail) {
        return { ok: false, status: 403, message: 'Verified email does not match BOOTSTRAP_ADMIN_EMAIL.' };
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        'INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)'
      ).run(user.uid, user.email, 'super_admin', 'bootstrap', nowIso);

      writeAuditLog(db, {
        actorUid: user.uid,
        actorEmail: user.email,
        action: 'admin.bootstrap',
        targetUid: user.uid,
        after: { role: 'super_admin' },
        ip: req.ip
      });
      return { ok: true, status: 201, role: 'super_admin' };
    });

    const outcome = tx.immediate();
    if (!outcome.ok) {
      res.status(outcome.status).json({ error: 'BOOTSTRAP_REJECTED', message: outcome.message });
      return;
    }
    res.status(201).json({ ok: true, role: outcome.role });
  });

  // 5. Metered Live Provider Health Probe (Allowlist + DNS Rebinding Safe)
  app.post('/api/monitor/probe', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { providerId } = (req.body ?? {}) as { providerId?: string };

    if (!providerId || typeof providerId !== 'string') {
      res.status(400).json({ error: 'INVALID_PROVIDER_ID', message: 'providerId is required.' });
      return;
    }
    if (!PROVIDER_ALLOWLIST.has(providerId)) {
      res.status(400).json({
        error: 'PROVIDER_NOT_ALLOWLISTED',
        message: 'Only active providers in the curated allowlist can be probed.'
      });
      return;
    }

    const entitlements = getEffectiveEntitlements(db, user.uid, billingEnv);
    const burst = burstLimiter.check(`probe:${user.uid}`, entitlements.limits.burstPerMinute);
    if (!burst.allowed) {
      res.setHeader('Retry-After', String(burst.retryAfterSeconds));
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many probe requests per minute.' });
      return;
    }

    const reservation = reserveQuota(db, user.uid, 'probe', 1, billingEnv, 20_000);
    if (!reservation.ok || !reservation.reservationId) {
      if (reservation.retryAfterSeconds) {
        res.setHeader('Retry-After', String(reservation.retryAfterSeconds));
      }
      res.status(reservation.httpStatus ?? 402).json({
        error: reservation.errorCode,
        message: reservation.message
      });
      return;
    }

    try {
      const outcome = await runProbe(providerId);
      commitReservation(db, reservation.reservationId);

      db.prepare(
        `INSERT INTO probe_history (id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        outcome.providerId,
        user.uid,
        outcome.reachabilityStatus,
        outcome.modelAvailability,
        outcome.httpStatus,
        outcome.latencyMs,
        outcome.errorCode,
        outcome.checkedAt
      );

      db.prepare(
        `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           last_checked_at = excluded.last_checked_at,
           http_status = excluded.http_status,
           latency_ms = excluded.latency_ms,
           reachability_state = excluded.reachability_state,
           verified_by_uid = excluded.verified_by_uid`
      ).run(
        outcome.providerId,
        outcome.checkedAt,
        outcome.httpStatus,
        outcome.latencyMs,
        outcome.reachabilityStatus,
        user.uid
      );

      res.json({
        outcome,
        entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
      });
    } catch (err) {
      releaseReservation(db, reservation.reservationId);
      res.status(500).json({ error: 'PROBE_FAILED', message: (err as Error).message });
    }
  });

  // 6. Metered Fair-Use Failover Testing (In-Memory Keys Never Saved)
  app.post('/api/monitor/failover-test', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { hops } = (req.body ?? {}) as { hops?: FailoverHopInput[] };

    if (!Array.isArray(hops) || hops.length === 0) {
      res.status(400).json({ error: 'INVALID_HOPS', message: 'Provide at least 1 failover hop to test.' });
      return;
    }

    const entitlements = getEffectiveEntitlements(db, user.uid, billingEnv);
    if (hops.length > entitlements.limits.maxFailoverHops) {
      res.status(402).json({
        error: 'HOP_LIMIT_EXCEEDED',
        message: `${entitlements.limits.name} plan allows up to ${entitlements.limits.maxFailoverHops} failover hops per test.`
      });
      return;
    }

    const burst = burstLimiter.check(`failover:${user.uid}`, entitlements.limits.burstPerMinute);
    if (!burst.allowed) {
      res.setHeader('Retry-After', String(burst.retryAfterSeconds));
      res.status(429).json({ error: 'RATE_LIMITED', message: 'Burst rate limit exceeded for failover testing.' });
      return;
    }

    const reservation = reserveQuota(db, user.uid, 'failover', 1, billingEnv, 45_000);
    if (!reservation.ok || !reservation.reservationId) {
      if (reservation.retryAfterSeconds) {
        res.setHeader('Retry-After', String(reservation.retryAfterSeconds));
      }
      res.status(reservation.httpStatus ?? 402).json({
        error: reservation.errorCode,
        message: reservation.message
      });
      return;
    }

    try {
      const sanitizedHops: FailoverHopInput[] = hops.map((h) => ({
        providerId: String(h.providerId || ''),
        modelId: String(h.modelId || '').slice(0, 120),
        apiKey: typeof h.apiKey === 'string' ? h.apiKey.slice(0, 256) : undefined
      }));
      const results = await runFailover(sanitizedHops);
      commitReservation(db, reservation.reservationId);
      res.json({
        results,
        testedAt: new Date().toISOString(),
        entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
      });
    } catch (err) {
      releaseReservation(db, reservation.reservationId);
      res.status(500).json({ error: 'FAILOVER_TEST_FAILED', message: (err as Error).message });
    }
  });

  // 7. Metered Nano Banana 3 Layered SVG Generation
  app.post('/api/layers/generate-svg', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { prompt, thinkingDepth } = (req.body ?? {}) as {
      prompt?: string;
      thinkingDepth?: 'MEDIUM' | 'HIGH';
    };

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 4 || prompt.length > 1000) {
      res.status(400).json({
        error: 'INVALID_PROMPT',
        message: 'Provide a diagram prompt between 4 and 1000 characters.'
      });
      return;
    }

    const reservation = reserveQuota(db, user.uid, 'diagram', 1, billingEnv, 300_000);
    if (!reservation.ok || !reservation.reservationId) {
      if (reservation.retryAfterSeconds) {
        res.setHeader('Retry-After', String(reservation.retryAfterSeconds));
      }
      res.status(reservation.httpStatus ?? 402).json({
        error: reservation.errorCode,
        message: reservation.message
      });
      return;
    }

    try {
      const generated = await runSvg({
        prompt: prompt.trim(),
        thinkingDepth: thinkingDepth === 'MEDIUM' ? 'MEDIUM' : 'HIGH'
      });
      commitReservation(db, reservation.reservationId);
      res.json({
        ...generated,
        entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
      });
    } catch (err) {
      releaseReservation(db, reservation.reservationId);
      const msg = (err as Error).message;
      const status = msg.includes('GEMINI_API_KEY_MISSING') ? 503 : 500;
      res.status(status).json({ error: 'SVG_GENERATION_FAILED', message: msg });
    }
  });

  // 8. Metered Nano Banana 3 Cutout / Raster Image Generation
  app.post('/api/layers/generate-image', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { prompt, aspectRatio, transparent } = (req.body ?? {}) as {
      prompt?: string;
      aspectRatio?: '1:1' | '16:9' | '4:3' | '3:4';
      transparent?: boolean;
    };

    if (!prompt || typeof prompt !== 'string' || prompt.trim().length < 4 || prompt.length > 1000) {
      res.status(400).json({
        error: 'INVALID_PROMPT',
        message: 'Provide an image prompt between 4 and 1000 characters.'
      });
      return;
    }

    const reservation = reserveQuota(db, user.uid, 'diagram', 1, billingEnv, 300_000);
    if (!reservation.ok || !reservation.reservationId) {
      res.status(reservation.httpStatus ?? 402).json({
        error: reservation.errorCode,
        message: reservation.message
      });
      return;
    }

    try {
      const generated = await runCutout({
        prompt: prompt.trim(),
        aspectRatio: aspectRatio ?? '16:9',
        transparent: Boolean(transparent)
      });
      commitReservation(db, reservation.reservationId);
      res.json({
        ...generated,
        entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
      });
    } catch (err) {
      releaseReservation(db, reservation.reservationId);
      res.status(500).json({ error: 'IMAGE_GENERATION_FAILED', message: (err as Error).message });
    }
  });

  // 9. Billing Checkout & Sandbox Billing Simulator (Strictly Blocked in Production)
  app.post('/api/billing/checkout', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { plan, billingCycle } = (req.body ?? {}) as { plan?: PlanId; billingCycle?: BillingCycle };

    if (plan !== 'pro' && plan !== 'team') {
      res.status(400).json({ error: 'INVALID_PLAN', message: 'Select pro or team plan.' });
      return;
    }
    const cycle: BillingCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
    const paddleConfigured = Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET);

    if (billingEnv === 'production' && !paddleConfigured) {
      res.status(503).json({
        error: 'BILLING_UNAVAILABLE',
        message: 'Live Paddle merchant credentials are not configured yet.'
      });
      return;
    }

    if (paddleConfigured && billingEnv === 'production') {
      const appUrl = process.env.APP_URL || 'http://localhost:3000';
      res.json({
        mode: 'live',
        checkoutReady: true,
        provider: 'paddle',
        plan,
        billingCycle: cycle,
        returnUrl: `${appUrl}/?view=billing&checkout=success`,
        customData: { uid: user.uid, email: user.email, plan, billingCycle: cycle }
      });
      return;
    }

    // Explicit Sandbox Billing fallback when BILLING_ENV !== 'production'
    const syntheticEvent: PaddleWebhookEvent = {
      event_id: `sandbox_evt_${crypto.randomUUID()}`,
      event_type: 'subscription.activated',
      data: {
        id: `sub_sandbox_${user.uid.slice(0, 12)}`,
        customer_id: `ctm_sandbox_${user.uid.slice(0, 12)}`,
        status: 'active',
        custom_data: {
          uid: user.uid,
          email: user.email,
          plan,
          billingCycle: cycle
        }
      }
    };

    processPaddleWebhook(db, syntheticEvent, 'sandbox');
    res.json({
      mode: 'sandbox',
      appliedImmediately: true,
      message: `Sandbox subscription activated for ${PLAN_MATRIX[plan].name} (${cycle}). Sandbox records are isolated from production.`,
      entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
    });
  });

  app.post('/api/billing/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const sub = db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(user.uid) as
      | { subscription_id: string; mode: 'sandbox' | 'live'; status: string }
      | undefined;

    if (!sub || sub.status === 'free' || sub.status === 'expired') {
      res.status(400).json({ error: 'NO_ACTIVE_SUBSCRIPTION', message: 'No active paid subscription to cancel.' });
      return;
    }

    if (sub.mode === 'live' && sub.subscription_id) {
      const remote = await cancelLivePaddleSubscription(sub.subscription_id);
      if (!remote.ok) {
        res.status(502).json({ error: 'REMOTE_CANCEL_FAILED', message: remote.error });
        return;
      }
    }

    db.prepare("UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = 1, updated_at = ? WHERE uid = ?").run(
      new Date().toISOString(),
      user.uid
    );

    res.json({
      ok: true,
      message: 'Subscription scheduled to cancel at end of current billing period.',
      entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
    });
  });

  app.post('/api/billing/reconcile', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const outcome = await reconcilePaddleSubscription(db, user.uid);
    res.json({
      ...outcome,
      entitlements: getEffectiveEntitlements(db, user.uid, billingEnv)
    });
  });

  // 10. Support Tickets
  app.get('/api/support/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
    const tickets = db
      .prepare('SELECT * FROM support_tickets WHERE uid = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.user!.uid);
    res.json({ tickets });
  });

  app.post('/api/support/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { subject, message } = (req.body ?? {}) as { subject?: string; message?: string };
    if (!subject || subject.trim().length < 3 || subject.length > 140) {
      res.status(400).json({ error: 'INVALID_SUBJECT', message: 'Subject must be 3-140 characters.' });
      return;
    }
    if (!message || message.trim().length < 10 || message.length > 2000) {
      res.status(400).json({ error: 'INVALID_MESSAGE', message: 'Message must be 10-2000 characters.' });
      return;
    }

    const entitlements = getEffectiveEntitlements(db, user.uid, billingEnv);
    const priority = entitlements.plan === 'team' ? 'priority' : 'normal';
    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();

    db.prepare(
      `INSERT INTO support_tickets (id, uid, email, subject, message, priority, status, admin_notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'open', '', ?, ?)`
    ).run(id, user.uid, user.email, subject.trim(), message.trim(), priority, nowIso, nowIso);

    res.status(201).json({
      ticket: db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id)
    });
  });

  // 11. Self-Serve GDPR Data Export & Account Deletion
  app.get('/api/account/export', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const subscription = db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(user.uid) ?? null;
    const usage = db.prepare('SELECT * FROM usage_meters WHERE uid = ?').get(user.uid) ?? null;
    const ledger = db.prepare('SELECT * FROM billing_ledger WHERE uid = ? ORDER BY created_at DESC').all(user.uid);
    const tickets = db.prepare('SELECT * FROM support_tickets WHERE uid = ? ORDER BY created_at DESC').all(user.uid);
    const probes = db
      .prepare('SELECT provider_id, reachability_status, http_status, latency_ms, checked_at FROM probe_history WHERE uid = ? ORDER BY checked_at DESC LIMIT 200')
      .all(user.uid);

    res.json({
      exportedAt: new Date().toISOString(),
      account: { uid: user.uid, email: user.email },
      subscription,
      usage,
      billingLedger: ledger,
      supportTickets: tickets,
      probeHistory: probes
    });
  });

  app.delete('/api/account', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    const { confirm } = (req.body ?? {}) as { confirm?: string };
    if (confirm !== 'DELETE_MY_ACCOUNT') {
      res.status(400).json({
        error: 'CONFIRMATION_REQUIRED',
        message: 'Confirm account deletion with confirm: "DELETE_MY_ACCOUNT".'
      });
      return;
    }

    const sub = db.prepare('SELECT subscription_id, mode, status FROM subscriptions WHERE uid = ?').get(user.uid) as
      | { subscription_id: string; mode: 'sandbox' | 'live'; status: string }
      | undefined;

    if (sub && sub.mode === 'live' && sub.subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status)) {
      const remoteCancel = await cancelLivePaddleSubscription(sub.subscription_id);
      if (!remoteCancel.ok) {
        res.status(502).json({
          error: 'REMOTE_BILLING_CANCEL_FAILED',
          message: `Cannot delete account until active live subscription cancellation succeeds: ${remoteCancel.error}`
        });
        return;
      }
    }

    const anonymizedUid = `deleted_${crypto.createHash('sha256').update(user.uid).digest('hex').slice(0, 16)}`;
    const tx = db.transaction(() => {
      db.prepare('UPDATE billing_ledger SET uid = ? WHERE uid = ?').run(anonymizedUid, user.uid);
      db.prepare('DELETE FROM quota_reservations WHERE uid = ?').run(user.uid);
      db.prepare('DELETE FROM usage_meters WHERE uid = ?').run(user.uid);
      db.prepare('DELETE FROM support_tickets WHERE uid = ?').run(user.uid);
      db.prepare('DELETE FROM admin_roles WHERE uid = ?').run(user.uid);
      db.prepare('DELETE FROM subscriptions WHERE uid = ?').run(user.uid);
      db.prepare("UPDATE probe_history SET uid = 'deleted' WHERE uid = ?").run(user.uid);
    });
    tx.immediate();

    res.json({ ok: true, message: 'Server billing, usage, and support records purged.' });
  });

  // 12. Admin Console Routes (RBAC + Immutable Audit Logs)
  app.get('/api/admin/overview', requireAuth, requireAdmin(db), (_req, res) => {
    const subscriptions = db.prepare('SELECT * FROM subscriptions ORDER BY updated_at DESC LIMIT 100').all() as Array<{
      uid: string;
      email: string;
      plan: PlanId;
      billing_cycle: BillingCycle;
      status: string;
      mode: string;
      updated_at: string;
    }>;

    let estimatedMrrUsd = 0;
    const counts = { free: 0, pro: 0, team: 0, past_due: 0, canceled: 0 };
    for (const s of subscriptions) {
      counts[s.plan] = (counts[s.plan] ?? 0) + 1;
      if (s.status === 'past_due') counts.past_due++;
      if (s.status === 'canceled') counts.canceled++;
      if (['active', 'trialing', 'past_due'].includes(s.status)) {
        const def = PLAN_MATRIX[s.plan];
        estimatedMrrUsd += s.billing_cycle === 'annual' ? Math.round(def.annualPriceUsd / 12) : def.monthlyPriceUsd;
      }
    }

    const auditLogs = db.prepare('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 50').all();
    const tickets = db.prepare('SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT 50').all();
    const roles = db.prepare('SELECT * FROM admin_roles WHERE revoked_at IS NULL ORDER BY granted_at DESC').all();
    const ledger = db.prepare('SELECT * FROM billing_ledger ORDER BY created_at DESC LIMIT 50').all();
    const storage = getStorageDiagnostics(db);

    res.json({
      analytics: { estimatedMrrUsd, counts, totalUsers: subscriptions.length },
      subscriptions,
      auditLogs,
      tickets,
      roles,
      ledger,
      storage
    });
  });

  app.post(
    '/api/admin/subscriptions/override',
    requireAuth,
    requireAdmin(db, ['super_admin', 'billing_admin']),
    (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const { targetUid, targetEmail, plan, status, mode } = (req.body ?? {}) as {
        targetUid?: string;
        targetEmail?: string;
        plan?: PlanId;
        status?: string;
        mode?: 'sandbox' | 'live';
      };

      if (!targetUid || (plan !== 'free' && plan !== 'pro' && plan !== 'team')) {
        res.status(400).json({ error: 'INVALID_PARAMS', message: 'targetUid and valid plan required.' });
        return;
      }

      const before = db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(targetUid) ?? null;
      const nowIso = new Date().toISOString();
      const nextStatus = status || (plan === 'free' ? 'free' : 'active');
      const nextMode = mode === 'live' ? 'live' : 'sandbox';
      const periodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();

      db.prepare(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, cancel_at_period_end, updated_at)
         VALUES (?, ?, ?, 'monthly', ?, ?, 'admin_override', '', '', ?, ?, 0, ?)
         ON CONFLICT(uid) DO UPDATE SET
           plan = excluded.plan,
           status = excluded.status,
           mode = excluded.mode,
           provider = 'admin_override',
           current_period_end = excluded.current_period_end,
           updated_at = excluded.updated_at`
      ).run(targetUid, targetEmail ?? '', plan, nextStatus, nextMode, nowIso, periodEnd, nowIso);

      const after = db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(targetUid);
      writeAuditLog(db, {
        actorUid: actor.uid,
        actorEmail: actor.email,
        action: 'admin.subscription.override',
        targetUid,
        before,
        after,
        ip: req.ip
      });

      res.json({ ok: true, subscription: after });
    }
  );

  app.patch(
    '/api/admin/tickets/:ticketId',
    requireAuth,
    requireAdmin(db, ['super_admin', 'support_admin']),
    (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const { ticketId } = req.params;
      const { status, adminNotes } = (req.body ?? {}) as { status?: string; adminNotes?: string };
      if (!['open', 'in_progress', 'resolved'].includes(String(status))) {
        res.status(400).json({ error: 'INVALID_STATUS', message: 'Status must be open, in_progress, or resolved.' });
        return;
      }

      const before = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId);
      if (!before) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Support ticket not found.' });
        return;
      }

      db.prepare('UPDATE support_tickets SET status = ?, admin_notes = ?, updated_at = ? WHERE id = ?').run(
        status,
        String(adminNotes ?? '').slice(0, 1000),
        new Date().toISOString(),
        ticketId
      );
      const after = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(ticketId);
      writeAuditLog(db, {
        actorUid: actor.uid,
        actorEmail: actor.email,
        action: 'admin.ticket.update',
        targetUid: (before as { uid: string }).uid,
        before,
        after,
        ip: req.ip
      });
      res.json({ ok: true, ticket: after });
    }
  );

  app.post('/api/admin/catalog/verify-all', requireAuth, requireAdmin(db), async (req: AuthenticatedRequest, res) => {
    const actor = req.user!;
    const activeIds = Array.from(PROVIDER_ALLOWLIST.keys());
    const results = [];
    for (const id of activeIds) {
      const outcome = await runProbe(id);
      db.prepare(
        `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           last_checked_at = excluded.last_checked_at,
           http_status = excluded.http_status,
           latency_ms = excluded.latency_ms,
           reachability_state = excluded.reachability_state,
           verified_by_uid = excluded.verified_by_uid`
      ).run(
        outcome.providerId,
        outcome.checkedAt,
        outcome.httpStatus,
        outcome.latencyMs,
        outcome.reachabilityStatus,
        actor.uid
      );
      results.push(outcome);
    }

    writeAuditLog(db, {
      actorUid: actor.uid,
      actorEmail: actor.email,
      action: 'admin.catalog.verify_all',
      after: { checkedCount: results.length },
      ip: req.ip
    });

    res.json({ ok: true, results });
  });

  app.post(
    '/api/admin/backup',
    requireAuth,
    requireAdmin(db, ['super_admin']),
    async (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const tmpDir = os.tmpdir();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFile = path.join(tmpDir, `ai-stack-studio-${stamp}.db`);
      try {
        await db.backup(backupFile);
        const bytes = fs.readFileSync(backupFile);
        writeAuditLog(db, {
          actorUid: actor.uid,
          actorEmail: actor.email,
          action: 'admin.database.backup',
          after: { sizeBytes: bytes.length },
          ip: req.ip
        });
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="ai-stack-studio-${stamp}.db"`);
        res.send(bytes);
      } finally {
        if (fs.existsSync(backupFile)) {
          fs.unlinkSync(backupFile);
        }
      }
    }
  );

  return { app, db };
}

async function startServer() {
  const { app } = createApp();
  const port = Number(process.env.PORT || 3000);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`RAJIB'S AI STACK server listening on port ${port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((err) => {
    console.error("Failed to start RAJIB'S AI STACK server:", err);
    process.exit(1);
  });
}
