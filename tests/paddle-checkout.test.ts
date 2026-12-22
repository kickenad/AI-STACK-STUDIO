import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { setTokenVerifierForTest, type VerifiedUser } from '../server/auth.ts';
import { openDatabase } from '../server/db.ts';

const TEST_USER: VerifiedUser = {
  uid: 'paddle_test_user_1',
  email: 'paddle-tester@example.com',
  emailVerified: true
};

function signPaddlePayload(rawBody: string, secret: string, tsSeconds = Math.floor(Date.now() / 1000)): string {
  const h1 = crypto.createHmac('sha256', secret).update(`${tsSeconds}:${rawBody}`).digest('hex');
  return `ts=${tsSeconds};h1=${h1}`;
}

describe('Paddle Billing API v2 Checkout & Webhook Suite', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'PADDLE_ENV',
    'PADDLE_API_KEY',
    'PADDLE_CLIENT_TOKEN',
    'PADDLE_WEBHOOK_SECRET',
    'PADDLE_PRICE_ID_PRO',
    'PADDLE_PRICE_ID_TEAM',
    'BILLING_MAINTENANCE_MODE',
    'APP_URL'
  ];

  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let lastFetchUrl = '';
  let lastFetchHeaders: Record<string, string> = {};
  let lastFetchBody: Record<string, unknown> = {};

  beforeAll(async () => {
    for (const k of envKeys) savedEnv[k] = process.env[k];

    setTokenVerifierForTest(async (token) => {
      if (token === 'token-paddle-user') return TEST_USER;
      throw new Error('Unknown token');
    });

    const db = openDatabase(':memory:');
    const { app } = createApp({
      db,
      billingEnv: 'sandbox',
      paddleFetch: (async (input: string | URL | Request, init?: RequestInit) => {
        lastFetchUrl = String(input);
        lastFetchHeaders = (init?.headers as Record<string, string>) ?? {};
        lastFetchBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        return new Response(
          JSON.stringify({
            data: {
              id: 'txn_sandbox_01j9test123',
              status: 'ready',
              checkout: {
                url: 'https://sandbox-checkout.paddle.com/checkout/txn_sandbox_01j9test123'
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    lastFetchUrl = '';
    lastFetchHeaders = {};
    lastFetchBody = {};
  });

  afterAll(async () => {
    setTokenVerifierForTest(null);
    await closeServer();
  });

  it('1. POST /api/billing/checkout creates a real Paddle Sandbox API v2 transaction without fake sandbox_evt_* grants', async () => {
    process.env.PADDLE_ENV = 'sandbox';
    process.env.PADDLE_API_KEY = 'pdl_sdbx_apikey_test_only';
    process.env.PADDLE_CLIENT_TOKEN = 'test_client_token_sandbox_123';
    process.env.PADDLE_PRICE_ID_PRO = 'pri_01sandbox_pro_monthly';
    process.env.BILLING_MAINTENANCE_MODE = 'false';
    process.env.APP_URL = 'https://stack.rajibsai.com';

    const res = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-paddle-user'
      },
      body: JSON.stringify({ plan: 'pro', billingCycle: 'monthly', workspaceId: 'ws_123' })
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      mode: string;
      transactionId: string;
      checkoutUrl: string;
      clientToken: string;
      priceId: string;
    };

    expect(body.ok).toBe(true);
    expect(body.mode).toBe('sandbox');
    expect(body.transactionId).toBe('txn_sandbox_01j9test123');
    expect(body.checkoutUrl).toBe('https://sandbox-checkout.paddle.com/checkout/txn_sandbox_01j9test123');
    expect(body.clientToken).toBe('test_client_token_sandbox_123');
    expect(body.priceId).toBe('pri_01sandbox_pro_monthly');

    expect(lastFetchUrl).toBe('https://sandbox-api.paddle.com/transactions');
    expect(lastFetchHeaders.Authorization).toBe('Bearer pdl_sdbx_apikey_test_only');
    expect(lastFetchBody.items).toEqual([{ price_id: 'pri_01sandbox_pro_monthly', quantity: 1 }]);
    expect(lastFetchBody.custom_data).toEqual({
      uid: TEST_USER.uid,
      email: TEST_USER.email,
      plan: 'pro',
      billingCycle: 'monthly',
      workspaceId: 'ws_123'
    });

    // Entitlements must NOT be silently granted before webhook confirmation
    const entRes = await fetch(`${baseUrl}/api/me/entitlements`, {
      headers: { Authorization: 'Bearer token-paddle-user' }
    });
    const entJson = (await entRes.json()) as { entitlements: { plan: string } };
    expect(entJson.entitlements.plan).toBe('free');
  });

  it('2. Fails closed with 503 PADDLE_NOT_CONFIGURED when PADDLE_API_KEY or price ID is missing', async () => {
    process.env.PADDLE_ENV = 'sandbox';
    process.env.BILLING_MAINTENANCE_MODE = 'false';
    delete process.env.PADDLE_API_KEY;
    delete process.env.PADDLE_PRICE_ID_PRO;

    const missingBoth = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-paddle-user' },
      body: JSON.stringify({ plan: 'pro', billingCycle: 'monthly' })
    });
    expect(missingBoth.status).toBe(503);
    const body1 = (await missingBoth.json()) as { error: string; missing: string[] };
    expect(body1.error).toBe('PADDLE_NOT_CONFIGURED');
    expect(body1.missing).toContain('PADDLE_API_KEY');
    expect(body1.missing).toContain('PADDLE_PRICE_ID_PRO');

    process.env.PADDLE_API_KEY = 'pdl_sdbx_apikey_test_only';
    delete process.env.PADDLE_PRICE_ID_TEAM;

    const missingPrice = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-paddle-user' },
      body: JSON.stringify({ plan: 'team', billingCycle: 'annual' })
    });
    expect(missingPrice.status).toBe(503);
    const body2 = (await missingPrice.json()) as { error: string; missing: string[] };
    expect(body2.error).toBe('PADDLE_NOT_CONFIGURED');
    expect(body2.missing).toEqual(['PADDLE_PRICE_ID_TEAM']);
    expect(lastFetchUrl).toBe('');
  });

  it('3. Returns 503 BILLING_MAINTENANCE_MODE with Retry-After: 60 when maintenance mode is enabled', async () => {
    process.env.BILLING_MAINTENANCE_MODE = 'true';
    process.env.PADDLE_API_KEY = 'pdl_sdbx_apikey_test_only';
    process.env.PADDLE_PRICE_ID_PRO = 'pri_01sandbox_pro_monthly';

    const res = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-paddle-user' },
      body: JSON.stringify({ plan: 'pro', billingCycle: 'monthly' })
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('60');
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('BILLING_MAINTENANCE_MODE');
    expect(lastFetchUrl).toBe('');
  });

  it('4. Paddle webhook verifies HMAC-SHA256 and idempotently grants entitlements', async () => {
    process.env.BILLING_MAINTENANCE_MODE = 'false';
    process.env.PADDLE_ENV = 'sandbox';
    process.env.PADDLE_WEBHOOK_SECRET = 'whsec_paddle_v2_checkout_test';

    const payload = JSON.stringify({
      event_id: 'evt_paddle_v2_sandbox_001',
      event_type: 'subscription.activated',
      data: {
        id: 'sub_sdbx_01test',
        customer_id: 'ctm_sdbx_01test',
        status: 'active',
        custom_data: {
          uid: TEST_USER.uid,
          email: TEST_USER.email,
          plan: 'pro',
          billingCycle: 'monthly'
        }
      }
    });

    const badSig = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': 'ts=1;h1=0000' },
      body: payload
    });
    expect(badSig.status).toBe(401);

    const validSig = signPaddlePayload(payload, process.env.PADDLE_WEBHOOK_SECRET);
    const first = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': validSig },
      body: payload
    });
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { duplicate: boolean; applied: boolean };
    expect(firstJson.duplicate).toBe(false);
    expect(firstJson.applied).toBe(true);

    const replay = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': validSig },
      body: payload
    });
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as { duplicate: boolean };
    expect(replayJson.duplicate).toBe(true);

    const entRes = await fetch(`${baseUrl}/api/me/entitlements`, {
      headers: { Authorization: 'Bearer token-paddle-user' }
    });
    const entJson = (await entRes.json()) as { entitlements: { plan: string; status: string } };
    expect(entJson.entitlements.plan).toBe('pro');
    expect(entJson.entitlements.status).toBe('active');
  });
});
