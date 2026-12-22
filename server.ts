import 'dotenv/config';
import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROVIDER_ALLOWLIST, PROVIDER_CATALOG } from './src/shared/catalog.ts';
import { assertRuntimePostgresPoolGuard, isPostgresConfigured } from './src/db/index.ts';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from './src/shared/plans.ts';
import {
  getAdminRole,
  reconcilePendingAdminClaims,
  requireAdmin,
  requireAuth,
  syncAdminClaimsForUser,
  type AuthenticatedRequest
} from './server/auth.ts';
import {
  cancelLivePaddleSubscription,
  createPaddleCheckoutTransaction,
  isPaddleCheckoutConfigured,
  processPaddleWebhook,
  reconcilePaddleSubscription,
  resolvePaddleEnv,
  verifyPaddleSignature,
  type PaddleWebhookEvent
} from './server/billing.ts';
import { openDatabase } from './server/db.ts';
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
  renewReservation,
  reserveQuota,
  SlidingWindowLimiter
} from './server/quota.ts';
import { PostgresStore, SqliteStore, type AppStore } from './server/store.ts';
import { createDefaultKmsProvider, type KmsProvider } from './server/providers/kms.ts';
import { OpenAIProviderAdapter } from './server/providers/openai.ts';
import { AIProviderGateway, ProviderCircuitBreaker } from './server/providers/gateway.ts';
import { mountOpenAIRoutes } from './server/providers/routes.ts';
import type { ProviderAdapter } from './server/providers/types.ts';
import type { TurnstileReplayCache, TurnstileVerifier } from './server/providers/demoSecurity.ts';

export interface AppDependencies {
  db?: Database.Database;
  store?: AppStore;
  billingEnv?: 'sandbox' | 'production';
  geminiSvgGenerator?: typeof generateLayeredSvgDiagram;
  geminiCutoutGenerator?: typeof generateCutoutAsset;
  probeRunner?: typeof probeAllowlistedProvider;
  failoverRunner?: typeof runFailoverSequence;
  openaiAdapter?: ProviderAdapter;
  kmsProvider?: KmsProvider;
  getPlatformOpenAIKey?: () => string | undefined;
  gatewayMaxRetries?: number;
  gatewayBackoffMs?: number;
  turnstileVerifier?: TurnstileVerifier;
  turnstileReplayCache?: TurnstileReplayCache;
  gatewayCircuitBreaker?: ProviderCircuitBreaker;
  paddleFetch?: typeof fetch;
}

function asyncRoute(
  handler: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req as AuthenticatedRequest, res, next)).catch((err) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        message: message.includes('timeout') || message.includes('connect')
          ? 'Database temporarily unavailable. Please retry shortly.'
          : 'Request could not be completed.'
      });
    });
  };
}

function isBillingMaintenanceMode(): boolean {
  return process.env.BILLING_MAINTENANCE_MODE === 'true';
}

function rejectIfBillingMaintenance(res: Response): boolean {
  if (!isBillingMaintenanceMode()) return false;
  res.setHeader('Retry-After', '60');
  res.status(503).json({
    error: 'BILLING_MAINTENANCE_MODE',
    message: 'Billing operations are temporarily paused for database maintenance. Please retry shortly.'
  });
  return true;
}

export function createApp(deps: AppDependencies = {}): {
  app: Express;
  store: AppStore;
  db: Database.Database | null;
} {
  const app = express();
  const rawDb = deps.db ?? (!deps.store && !isPostgresConfigured() ? openDatabase() : null);
  if (!deps.store && !rawDb && isPostgresConfigured()) {
    assertRuntimePostgresPoolGuard(process.env);
  }
  const store: AppStore = deps.store ?? (rawDb ? new SqliteStore(rawDb) : new PostgresStore());

  const billingEnv = deps.billingEnv ?? (process.env.BILLING_ENV === 'production' ? 'production' : 'sandbox');
  const burstLimiter = new SlidingWindowLimiter();
  const safeAgent = createSafeHttpsAgent();

  const runSvg = deps.geminiSvgGenerator ?? generateLayeredSvgDiagram;
  const runCutout = deps.geminiCutoutGenerator ?? generateCutoutAsset;
  const runProbe = deps.probeRunner ?? ((id: string) => probeAllowlistedProvider(id, safeAgent));
  const runFailover = deps.failoverRunner ?? ((hops: FailoverHopInput[]) => runFailoverSequence(hops, safeAgent));

  // Amendment C: Do not configure an arbitrary hop count for trust proxy.
  // Default to false (only trust explicit verified LB CIDRs if TRUST_PROXY_CIDRS is set);
  // Cloudflare edge IP extraction is verified separately via X-Origin-Verify + CF-Connecting-IP.
  const trustProxyCidrs = (process.env.TRUST_PROXY_CIDRS ?? '').trim();
  app.set(
    'trust proxy',
    trustProxyCidrs
      ? trustProxyCidrs.split(',').map((c) => c.trim()).filter(Boolean)
      : false
  );

  // Raw body route for Paddle Webhook HMAC verification MUST precede express.json()
  app.post(
    '/api/webhooks/paddle',
    express.raw({ type: 'application/json', limit: '512kb' }),
    asyncRoute(async (req, res) => {
      if (rejectIfBillingMaintenance(res)) return;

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
        const outcome = await processPaddleWebhook(store, event, mode);
        res.status(200).json({ ok: true, ...outcome });
      } catch (err) {
        res.status(400).json({ error: 'WEBHOOK_PROCESSING_FAILED', message: (err as Error).message });
      }
    })
  );

  app.use(express.json({ limit: '1mb' }));

  // 1. Public Health & Infrastructure Status
  app.get(
    '/api/health',
    asyncRoute(async (_req, res) => {
      const [storage, verifications] = await Promise.all([
        store.getStorageDiagnostics(billingEnv),
        store.getCatalogVerifications().catch(() => [])
      ]);

      const paddleEnv = resolvePaddleEnv();
      const paddleConfigured = Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET);
      const checkoutConfigured = isPaddleCheckoutConfigured();
      const maintenanceMode = isBillingMaintenanceMode();

      res.json({
        ok: storage.integrityOk,
        service: "RAJIB'S AI STACK API",
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
        paddleConfigured,
        billing: {
          maintenanceMode,
          paddleEnv,
          paddleConfigured,
          checkoutConfigured
        },
        storage,
        catalogCount: PROVIDER_CATALOG.length,
        verifiedEndpointsCount: verifications.length
      });
    })
  );

  // 2. Public Catalog, Plans & Recent Probe History
  app.get(
    '/api/catalog/providers',
    asyncRoute(async (_req, res) => {
      const [verifications, latestProbes] = await Promise.all([
        store.getCatalogVerifications(),
        store.getLatestProbes()
      ]);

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
    })
  );

  // 3. Authenticated User Entitlements, Ledger & Admin Bootstrap Check
  app.get(
    '/api/me/entitlements',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const mode = billingEnv === 'production' ? 'live' : 'sandbox';
      const nowIso = new Date().toISOString();

      await store.ensureUserSubscriptionRow(user.uid, user.email, mode, nowIso);

      const [entitlements, adminRole, adminCount, ledger] = await Promise.all([
        getEffectiveEntitlements(store, user.uid, billingEnv),
        getAdminRole(store, user.uid),
        store.countActiveAdmins(),
        store.getUserBillingLedger(user.uid, 20)
      ]);

      const bootstrapEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
      const canBootstrapAdmin =
        adminCount === 0 && (!bootstrapEmail || bootstrapEmail === user.email.toLowerCase());

      res.json({
        entitlements,
        adminRole,
        canBootstrapAdmin,
        billingEnv,
        paddleConfigured: Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_WEBHOOK_SECRET),
        ledger
      });
    })
  );

  // 4. One-Time RBAC Super Admin Bootstrap
  app.post(
    '/api/admin/bootstrap',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const bootstrapEmail = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
      const outcome = await store.bootstrapSuperAdmin({
        uid: user.uid,
        email: user.email,
        bootstrapEmail,
        ip: req.ip
      });

      if (!outcome.ok) {
        res.status(outcome.status).json({ error: 'BOOTSTRAP_REJECTED', message: outcome.message });
        return;
      }

      const bootRecord = await store.getAdminRoleRecord(user.uid);
      const claimSync = await syncAdminClaimsForUser(store, user.uid, {
        expectedRoleVersion: bootRecord?.role_version ?? 1,
        maxAttempts: 2,
        baseDelayMs: 50
      }).catch((err) => ({ uid: user.uid, synced: false, status: 'failed' as const, error: (err as Error).message }));

      res.status(201).json({ ok: true, role: outcome.role, claimSync });
    })
  );

  // 5. Metered Live Provider Health Probe (Allowlist + DNS Rebinding Safe)
  app.post(
    '/api/monitor/probe',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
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

      const entitlements = await getEffectiveEntitlements(store, user.uid, billingEnv);
      const burst = burstLimiter.check(`probe:${user.uid}`, entitlements.limits.burstPerMinute);
      if (!burst.allowed) {
        res.setHeader('Retry-After', String(burst.retryAfterSeconds));
        res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many probe requests per minute.' });
        return;
      }

      const reservation = await reserveQuota(store, user.uid, 'probe', 1, billingEnv, 20_000);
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
        await commitReservation(store, reservation.reservationId);

        await store.insertProbeHistory({
          id: crypto.randomUUID(),
          provider_id: outcome.providerId,
          uid: user.uid,
          reachability_status: outcome.reachabilityStatus,
          model_availability: outcome.modelAvailability,
          http_status: outcome.httpStatus,
          latency_ms: outcome.latencyMs,
          error_code: outcome.errorCode,
          checked_at: outcome.checkedAt
        });

        await store.upsertCatalogVerification({
          provider_id: outcome.providerId,
          last_checked_at: outcome.checkedAt,
          http_status: outcome.httpStatus,
          latency_ms: outcome.latencyMs,
          reachability_state: outcome.reachabilityStatus,
          verified_by_uid: user.uid
        });

        res.json({
          outcome,
          entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
        });
      } catch (err) {
        await releaseReservation(store, reservation.reservationId).catch(() => undefined);
        res.status(500).json({ error: 'PROBE_FAILED', message: (err as Error).message });
      }
    })
  );

  // 6. Metered Fair-Use Failover Testing (In-Memory Keys Never Saved)
  app.post(
    '/api/monitor/failover-test',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const { hops } = (req.body ?? {}) as { hops?: FailoverHopInput[] };

      if (!Array.isArray(hops) || hops.length === 0) {
        res.status(400).json({ error: 'INVALID_HOPS', message: 'Provide at least 1 failover hop to test.' });
        return;
      }

      const entitlements = await getEffectiveEntitlements(store, user.uid, billingEnv);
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

      const reservation = await reserveQuota(store, user.uid, 'failover', 1, billingEnv, 45_000);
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
        await commitReservation(store, reservation.reservationId);
        res.json({
          results,
          testedAt: new Date().toISOString(),
          entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
        });
      } catch (err) {
        await releaseReservation(store, reservation.reservationId).catch(() => undefined);
        res.status(500).json({ error: 'FAILOVER_TEST_FAILED', message: (err as Error).message });
      }
    })
  );

  // 7. Metered Nano Banana 3 Layered SVG Generation (60s initial lease + 20s heartbeat renewal)
  app.post(
    '/api/layers/generate-svg',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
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

      const reservation = await reserveQuota(store, user.uid, 'diagram', 1, billingEnv, 60_000);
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

      const heartbeat = setInterval(() => {
        void renewReservation(store, reservation.reservationId!, 60_000).catch(() => undefined);
      }, 20_000);
      heartbeat.unref?.();

      try {
        const generated = await runSvg({
          prompt: prompt.trim(),
          thinkingDepth: thinkingDepth === 'MEDIUM' ? 'MEDIUM' : 'HIGH'
        });
        await commitReservation(store, reservation.reservationId);
        res.json({
          ...generated,
          entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
        });
      } catch (err) {
        await releaseReservation(store, reservation.reservationId).catch(() => undefined);
        const msg = (err as Error).message;
        const status = msg.includes('GEMINI_API_KEY_MISSING') ? 503 : 500;
        res.status(status).json({ error: 'SVG_GENERATION_FAILED', message: msg });
      } finally {
        clearInterval(heartbeat);
      }
    })
  );

  // 8. Metered Nano Banana 3 Cutout / Raster Image Generation (60s initial lease + 20s heartbeat renewal)
  app.post(
    '/api/layers/generate-image',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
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

      const reservation = await reserveQuota(store, user.uid, 'diagram', 1, billingEnv, 60_000);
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

      const heartbeat = setInterval(() => {
        void renewReservation(store, reservation.reservationId!, 60_000).catch(() => undefined);
      }, 20_000);
      heartbeat.unref?.();

      try {
        const generated = await runCutout({
          prompt: prompt.trim(),
          aspectRatio: aspectRatio ?? '16:9',
          transparent: Boolean(transparent)
        });
        await commitReservation(store, reservation.reservationId);
        res.json({
          ...generated,
          entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
        });
      } catch (err) {
        await releaseReservation(store, reservation.reservationId).catch(() => undefined);
        res.status(500).json({ error: 'IMAGE_GENERATION_FAILED', message: (err as Error).message });
      } finally {
        clearInterval(heartbeat);
      }
    })
  );

  // 9. Real Paddle Billing API v2 Checkout (Sandbox or Production)
  app.post(
    '/api/billing/checkout',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      if (rejectIfBillingMaintenance(res)) return;

      const user = req.user!;
      const { plan, billingCycle, workspaceId } = (req.body ?? {}) as {
        plan?: PlanId;
        billingCycle?: BillingCycle;
        workspaceId?: string;
      };

      if (plan !== 'pro' && plan !== 'team') {
        res.status(400).json({ error: 'INVALID_PLAN', message: 'Select pro or team plan.' });
        return;
      }
      const cycle: BillingCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
      const trimmedWorkspaceId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : undefined;

      const checkout = await createPaddleCheckoutTransaction(
        {
          uid: user.uid,
          email: user.email,
          plan,
          billingCycle: cycle,
          workspaceId: trimmedWorkspaceId
        },
        deps.paddleFetch ?? fetch
      );

      if (!checkout.ok) {
        res.status(checkout.status).json({
          error: checkout.error,
          message: checkout.message,
          ...(checkout.missing ? { missing: checkout.missing } : {})
        });
        return;
      }

      res.json({
        ok: true,
        mode: checkout.mode,
        transactionId: checkout.transactionId,
        checkoutUrl: checkout.checkoutUrl,
        clientToken: checkout.clientToken,
        priceId: checkout.priceId,
        message: `Paddle ${checkout.mode} checkout transaction created for ${PLAN_MATRIX[plan].name} (${cycle}).`
      });
    })
  );

  app.post(
    '/api/billing/cancel',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      if (rejectIfBillingMaintenance(res)) return;

      const user = req.user!;
      const sub = await store.getSubscription(user.uid);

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

      await store.updateSubscriptionStatus(user.uid, {
        status: 'canceled',
        cancelAtPeriodEnd: true,
        updatedAt: new Date().toISOString()
      });

      res.json({
        ok: true,
        message: 'Subscription scheduled to cancel at end of current billing period.',
        entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
      });
    })
  );

  app.post(
    '/api/billing/reconcile',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      if (rejectIfBillingMaintenance(res)) return;

      const user = req.user!;
      const outcome = await reconcilePaddleSubscription(store, user.uid);
      res.json({
        ...outcome,
        entitlements: await getEffectiveEntitlements(store, user.uid, billingEnv)
      });
    })
  );

  // 10. Support Tickets
  app.get(
    '/api/support/tickets',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const tickets = await store.listUserTickets(req.user!.uid, 50);
      res.json({ tickets });
    })
  );

  app.post(
    '/api/support/tickets',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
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

      const entitlements = await getEffectiveEntitlements(store, user.uid, billingEnv);
      const priority = entitlements.plan === 'team' ? 'priority' : 'normal';
      const nowIso = new Date().toISOString();
      const id = crypto.randomUUID();

      const ticket = await store.createTicket({
        id,
        uid: user.uid,
        email: user.email,
        subject: subject.trim(),
        message: message.trim(),
        priority,
        nowIso
      });

      res.status(201).json({ ticket });
    })
  );

  // 11. Self-Serve GDPR Data Export & Account Deletion
  app.get(
    '/api/account/export',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const exported = await store.exportUserAccount(user.uid);
      res.json({
        exportedAt: new Date().toISOString(),
        account: { uid: user.uid, email: user.email },
        subscription: exported.subscription,
        usage: exported.usage,
        billingLedger: exported.ledger,
        supportTickets: exported.tickets,
        probeHistory: exported.probes
      });
    })
  );

  app.delete(
    '/api/account',
    requireAuth,
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const user = req.user!;
      const { confirm } = (req.body ?? {}) as { confirm?: string };
      if (confirm !== 'DELETE_MY_ACCOUNT') {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: 'Confirm account deletion with confirm: "DELETE_MY_ACCOUNT".'
        });
        return;
      }

      const sub = await store.getSubscription(user.uid);
      if (
        sub &&
        sub.mode === 'live' &&
        sub.subscription_id &&
        ['active', 'trialing', 'past_due'].includes(sub.status)
      ) {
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
      await store.deleteUserAccountData(user.uid, anonymizedUid);
      res.json({ ok: true, message: 'Server billing, usage, and support records purged.' });
    })
  );

  // 12. Admin Console Routes (Canonical PostgreSQL RBAC + Immutable Audit Logs + Claims Outbox)
  app.get(
    '/api/admin/overview',
    requireAuth,
    requireAdmin(store),
    asyncRoute(async (_req, res) => {
      const [subscriptions, auditLogs, tickets, roles, ledger, storage] = await Promise.all([
        store.listSubscriptions(100),
        store.listAuditLogs(50),
        store.listAllTickets(50),
        store.listActiveAdminRoles(),
        store.listBillingLedger(50),
        store.getStorageDiagnostics(billingEnv)
      ]);

      let estimatedMrrUsd = 0;
      const counts = { free: 0, pro: 0, team: 0, past_due: 0, canceled: 0 };
      for (const s of subscriptions) {
        counts[s.plan] = (counts[s.plan] ?? 0) + 1;
        if (s.status === 'past_due') counts.past_due++;
        if (s.status === 'canceled') counts.canceled++;
        if (['active', 'trialing', 'past_due'].includes(s.status)) {
          const def = PLAN_MATRIX[s.plan];
          estimatedMrrUsd +=
            s.billing_cycle === 'annual' ? Math.round(def.annualPriceUsd / 12) : def.monthlyPriceUsd;
        }
      }

      res.json({
        analytics: { estimatedMrrUsd, counts, totalUsers: subscriptions.length },
        subscriptions,
        auditLogs,
        tickets,
        roles,
        ledger,
        storage
      });
    })
  );

  app.post(
    '/api/admin/roles',
    requireAuth,
    requireAdmin(store, ['super_admin']),
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const { targetUid, targetEmail, role, action } = (req.body ?? {}) as {
        targetUid?: string;
        targetEmail?: string;
        role?: 'super_admin' | 'billing_admin' | 'support_admin';
        action?: 'grant' | 'revoke';
      };

      if (!targetUid || typeof targetUid !== 'string') {
        res.status(400).json({ error: 'INVALID_TARGET_UID', message: 'targetUid is required.' });
        return;
      }

      if (action === 'revoke') {
        const revoked = await store.revokeAdminRole({
          actorUid: actor.uid,
          actorEmail: actor.email,
          targetUid,
          ip: req.ip
        });
        if (!revoked) {
          res.status(404).json({ error: 'ROLE_NOT_FOUND', message: 'Administrator role record not found.' });
          return;
        }
        const claimSync = await syncAdminClaimsForUser(store, targetUid, {
          expectedRoleVersion: revoked.role_version ?? 1,
          maxAttempts: 2,
          baseDelayMs: 25
        });
        const latestRecord = await store.getAdminRoleRecord(targetUid);
        res.json({ ok: true, roleRecord: latestRecord, claimSync });
        return;
      }

      if (!role || !['super_admin', 'billing_admin', 'support_admin'].includes(role)) {
        res.status(400).json({ error: 'INVALID_ROLE', message: 'role must be super_admin, billing_admin, or support_admin.' });
        return;
      }

      const granted = await store.upsertAdminRole({
        actorUid: actor.uid,
        actorEmail: actor.email,
        targetUid,
        targetEmail: targetEmail ?? '',
        role,
        ip: req.ip
      });
      const claimSync = await syncAdminClaimsForUser(store, targetUid, {
        expectedRoleVersion: granted.role_version ?? 1,
        maxAttempts: 2,
        baseDelayMs: 25
      });
      const latestRecord = await store.getAdminRoleRecord(targetUid);
      res.json({ ok: true, roleRecord: latestRecord, claimSync });
    })
  );

  app.post(
    '/api/admin/claims/reconcile',
    requireAuth,
    requireAdmin(store, ['super_admin']),
    asyncRoute(async (_req, res) => {
      const results = await reconcilePendingAdminClaims(store, { maxAttempts: 2, baseDelayMs: 25 });
      res.json({ ok: true, reconciledCount: results.length, results });
    })
  );

  app.post(
    '/api/admin/subscriptions/override',
    requireAuth,
    requireAdmin(store, ['super_admin', 'billing_admin']),
    asyncRoute(async (req: AuthenticatedRequest, res) => {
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

      const nextStatus = status || (plan === 'free' ? 'free' : 'active');
      const nextMode = mode === 'live' ? 'live' : 'sandbox';

      const subscription = await store.adminOverrideSubscription({
        actorUid: actor.uid,
        actorEmail: actor.email,
        targetUid,
        targetEmail: targetEmail ?? '',
        plan,
        status: nextStatus,
        mode: nextMode,
        ip: req.ip
      });

      res.json({ ok: true, subscription });
    })
  );

  app.patch(
    '/api/admin/tickets/:ticketId',
    requireAuth,
    requireAdmin(store, ['super_admin', 'support_admin']),
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const { ticketId } = req.params;
      const { status, adminNotes } = (req.body ?? {}) as { status?: string; adminNotes?: string };
      if (!['open', 'in_progress', 'resolved'].includes(String(status))) {
        res.status(400).json({ error: 'INVALID_STATUS', message: 'Status must be open, in_progress, or resolved.' });
        return;
      }

      const ticket = await store.updateTicket({
        ticketId,
        status: String(status),
        adminNotes: String(adminNotes ?? '').slice(0, 1000),
        actorUid: actor.uid,
        actorEmail: actor.email,
        ip: req.ip
      });

      if (!ticket) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Support ticket not found.' });
        return;
      }

      res.json({ ok: true, ticket });
    })
  );

  app.post(
    '/api/admin/catalog/verify-all',
    requireAuth,
    requireAdmin(store),
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const activeIds = Array.from(PROVIDER_ALLOWLIST.keys());
      const results = [];
      for (const id of activeIds) {
        const outcome = await runProbe(id);
        await store.upsertCatalogVerification({
          provider_id: outcome.providerId,
          last_checked_at: outcome.checkedAt,
          http_status: outcome.httpStatus,
          latency_ms: outcome.latencyMs,
          reachability_state: outcome.reachabilityStatus,
          verified_by_uid: actor.uid
        });
        results.push(outcome);
      }

      await store.writeAuditLog({
        actorUid: actor.uid,
        actorEmail: actor.email,
        action: 'admin.catalog.verify_all',
        after: { checkedCount: results.length },
        ip: req.ip
      });

      res.json({ ok: true, results });
    })
  );

  app.post(
    '/api/admin/backup',
    requireAuth,
    requireAdmin(store, ['super_admin']),
    asyncRoute(async (req: AuthenticatedRequest, res) => {
      const actor = req.user!;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const bytes = await store.exportBackupSqliteBytes();
      await store.writeAuditLog({
        actorUid: actor.uid,
        actorEmail: actor.email,
        action: 'admin.database.backup',
        after: { sizeBytes: bytes.length, engine: store.engine },
        ip: req.ip
      });
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="ai-stack-studio-${stamp}.db"`);
      res.send(bytes);
    })
  );

  // OpenAI Provider Adapter, KMS Envelope Credentials, AI Provider Gateway & Support Demo
  const openaiAdapter = deps.openaiAdapter ?? new OpenAIProviderAdapter();
  const kmsProvider = deps.kmsProvider ?? createDefaultKmsProvider();
  const credentialDeps = {
    store,
    kms: kmsProvider,
    openaiAdapter,
    getPlatformOpenAIKey: deps.getPlatformOpenAIKey
  };
  const aiGateway = new AIProviderGateway({
    store,
    credentialDeps,
    adapters: { openai: openaiAdapter },
    circuitBreaker: deps.gatewayCircuitBreaker ?? new ProviderCircuitBreaker(),
    maxRetries: deps.gatewayMaxRetries,
    baseBackoffMs: deps.gatewayBackoffMs
  });

  mountOpenAIRoutes({
    app,
    store,
    gateway: aiGateway,
    credentialDeps,
    billingEnv,
    burstLimiter,
    isBillingMaintenanceMode,
    turnstileVerifier: deps.turnstileVerifier,
    turnstileReplayCache: deps.turnstileReplayCache
  });

  // Unknown /api/* routes must return JSON 404 rather than falling through to SPA index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  return { app, store, db: rawDb };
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
