/**
 * Read-only / safe live AI readiness smoke test for AI Stack Studio.
 *
 * Usage:
 *   npx tsx scripts/smoke-live-ai.ts
 *   SMOKE_BASE_URL=https://stack.rajibsai.com SMOKE_TURNSTILE_TOKEN=<token> npx tsx scripts/smoke-live-ai.ts
 */

interface HealthPayload {
  ok: boolean;
  service?: string;
  geminiConfigured?: boolean;
  paddleConfigured?: boolean;
  billing?: {
    maintenanceMode: boolean;
    paddleEnv: string;
    paddleConfigured: boolean;
    checkoutConfigured?: boolean;
  };
  storage?: {
    persistenceMode?: string;
    integrityOk?: boolean;
    migrationCount?: number;
  };
  catalogCount?: number;
  verifiedEndpointsCount?: number;
}

interface DemoConfigPayload {
  demoEnabled: boolean;
  turnstileSiteKey?: string | null;
  turnstileAction?: string;
  primaryModel?: string;
  fallbackModel?: string;
  dailyRequestLimit?: number;
  dailyUsdLimit?: number;
  maxOutputTokens?: number;
}

async function run(): Promise<void> {
  const baseUrl = (process.env.SMOKE_BASE_URL || 'https://stack.rajibsai.com').replace(/\/+$/, '');
  const turnstileToken = (process.env.SMOKE_TURNSTILE_TOKEN || '').trim();
  const failures: string[] = [];

  console.log(`[smoke-live-ai] Target: ${baseUrl}`);

  // 1. GET /api/health
  const healthRes = await fetch(`${baseUrl}/api/health`);
  if (!healthRes.ok) {
    failures.push(`/api/health returned HTTP ${healthRes.status}`);
  } else {
    const health = (await healthRes.json()) as HealthPayload;
    console.log('[1/4] /api/health:', JSON.stringify({
      ok: health.ok,
      persistenceMode: health.storage?.persistenceMode ?? 'unknown',
      integrityOk: health.storage?.integrityOk ?? false,
      geminiConfigured: Boolean(health.geminiConfigured),
      billing: health.billing ?? { paddleConfigured: Boolean(health.paddleConfigured) },
      verifiedCatalog: `${health.verifiedEndpointsCount ?? 0}/${health.catalogCount ?? 0}`
    }));
    if (!health.ok) failures.push('/api/health reported ok=false');

    // 4. Layer Studio Gemini readiness summary
    console.log(`[2/4] Layer Studio (Nano Banana 3) Gemini readiness: ${health.geminiConfigured ? 'READY (geminiConfigured=true)' : 'PENDING_SECRET (geminiConfigured=false)'}`);
  }

  // 2. GET /api/demo/config
  let demoEnabled = false;
  const configRes = await fetch(`${baseUrl}/api/demo/config`);
  if (!configRes.ok) {
    failures.push(`/api/demo/config returned HTTP ${configRes.status}`);
  } else {
    const cfg = (await configRes.json()) as DemoConfigPayload;
    demoEnabled = Boolean(cfg.demoEnabled);
    console.log('[3/4] /api/demo/config:', JSON.stringify({
      demoEnabled: cfg.demoEnabled,
      turnstileSiteKeySet: Boolean(cfg.turnstileSiteKey),
      turnstileAction: cfg.turnstileAction,
      primaryModel: cfg.primaryModel,
      fallbackModel: cfg.fallbackModel,
      dailyRequestLimit: cfg.dailyRequestLimit,
      dailyUsdLimit: cfg.dailyUsdLimit,
      maxOutputTokens: cfg.maxOutputTokens
    }));
  }

  // 3. POST /api/demo/support
  const supportRes = await fetch(`${baseUrl}/api/demo/support`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Summarize AI Stack Studio failover routing in one sentence.',
      ...(turnstileToken ? { turnstileToken } : {})
    })
  });
  const supportBody = (await supportRes.json().catch(() => ({}))) as Record<string, unknown>;

  if (!demoEnabled) {
    const pass = supportRes.status === 503 && supportBody.error === 'DEMO_DISABLED';
    console.log(`[4/4] /api/demo/support (demoEnabled=false): HTTP ${supportRes.status} ${String(supportBody.error ?? '')} -> ${pass ? 'PASS (fail-closed)' : 'FAIL'}`);
    if (!pass) failures.push(`Expected 503 DEMO_DISABLED when demoEnabled=false, got ${supportRes.status}`);
  } else if (turnstileToken) {
    const pass = supportRes.status === 200 && Boolean(supportBody.requestId);
    console.log(`[4/4] /api/demo/support (live token): HTTP ${supportRes.status} requestId=${String(supportBody.requestId ?? 'none')} -> ${pass ? 'PASS' : 'FAIL'}`);
    if (!pass) failures.push(`Expected 200 with requestId, got ${supportRes.status} (${String(supportBody.error ?? '')})`);
  } else {
    const pass = supportRes.status === 403 && (supportBody.error === 'TURNSTILE_FAILED' || supportBody.error === 'UNVERIFIED_CLIENT_IP');
    console.log(`[4/4] /api/demo/support (no token): HTTP ${supportRes.status} ${String(supportBody.error ?? '')} -> ${pass ? 'PASS (fail-closed)' : 'FAIL'}`);
    if (!pass) failures.push(`Expected 403 Turnstile/Origin fail-closed without token, got ${supportRes.status}`);
  }

  if (failures.length > 0) {
    console.error('[smoke-live-ai] FAILED:', failures.join(' | '));
    process.exit(1);
  }
  console.log('[smoke-live-ai] PASS');
}

run().catch((err) => {
  console.error('[smoke-live-ai] ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
