import crypto from 'node:crypto';
import net from 'node:net';
import type { Request } from 'express';
import type { FetchLike } from './openai.ts';

export interface DemoSecurityConfig {
  demoEnabled: boolean;
  dailyRequestLimit: number;
  dailyUsdLimit: number;
  maxOutputTokens: number;
  perIpPerMinuteLimit: number;
  turnstileSecretKey: string;
  turnstileSiteKey: string;
  turnstileExpectedHostnames: string[];
  turnstileExpectedAction: string;
  turnstileTimeoutMs: number;
  trustCloudflareProxy: boolean;
  cloudflareOriginVerifySecret: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1, max = 100_000): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function parsePositiveFloat(raw: string | undefined, fallback: number, min = 0.0001, max = 10_000): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getDemoSecurityConfig(env: NodeJS.ProcessEnv = process.env): DemoSecurityConfig {
  const rawEnabled = (env.OPENAI_DEMO_ENABLED ?? 'true').trim().toLowerCase();
  const demoEnabled = rawEnabled !== 'false' && rawEnabled !== '0';
  const rawTrustCf = (env.TRUST_CLOUDFLARE_PROXY ?? 'false').trim().toLowerCase();
  const trustCloudflareProxy = rawTrustCf === 'true' || rawTrustCf === '1';

  const expectedHostnames = (env.TURNSTILE_EXPECTED_HOSTNAMES ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  return {
    demoEnabled,
    dailyRequestLimit: parsePositiveInt(env.OPENAI_DEMO_DAILY_REQUEST_LIMIT, 200, 1, 100_000),
    dailyUsdLimit: parsePositiveFloat(env.OPENAI_DEMO_DAILY_USD_LIMIT, 1.0, 0.0001, 1_000),
    maxOutputTokens: parsePositiveInt(env.OPENAI_DEMO_MAX_OUTPUT_TOKENS, 320, 32, 1024),
    perIpPerMinuteLimit: parsePositiveInt(env.OPENAI_DEMO_IP_PER_MINUTE_LIMIT, 10, 1, 120),
    turnstileSecretKey: (env.TURNSTILE_SECRET_KEY ?? '').trim(),
    turnstileSiteKey: (env.TURNSTILE_SITE_KEY ?? env.VITE_TURNSTILE_SITE_KEY ?? '').trim(),
    turnstileExpectedHostnames: expectedHostnames,
    turnstileExpectedAction: (env.TURNSTILE_EXPECTED_ACTION ?? 'support_demo').trim(),
    turnstileTimeoutMs: parsePositiveInt(env.TURNSTILE_TIMEOUT_MS, 5_000, 500, 15_000),
    trustCloudflareProxy,
    cloudflareOriginVerifySecret: (env.CLOUDFLARE_ORIGIN_VERIFY_SECRET ?? '').trim()
  };
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeIp(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate) return null;
  if (candidate.startsWith('::ffff:')) {
    candidate = candidate.slice(7);
  }
  return net.isIP(candidate) !== 0 ? candidate : null;
}

export interface VerifiedClientIpResult {
  ok: boolean;
  ip?: string;
  source?: 'cloudflare' | 'socket';
  reason?: string;
}

/**
 * Amendment C: Verified client IP extraction.
 * - Never trusts X-Forwarded-For or CF-Connecting-IP merely because the header exists.
 * - When TRUST_CLOUDFLARE_PROXY=true:
 *   1. Requires CLOUDFLARE_ORIGIN_VERIFY_SECRET to be configured (fails closed if empty) and
 *      requires a matching X-Origin-Verify header (constant-time compare) to prove the request
 *      traversed the approved Cloudflare edge.
 *   2. Requires cf-ray header and a syntactically valid IP in CF-Connecting-IP.
 *   3. Rejects spoofed or unverified direct-origin requests rather than falling back to X-Forwarded-For.
 * - When TRUST_CLOUDFLARE_PROXY=false (local dev / direct tests):
 *   Uses req.socket.remoteAddress directly, ignoring spoofable proxy headers.
 */
export function extractVerifiedClientIp(
  req: Pick<Request, 'headers' | 'socket'>,
  config: Pick<DemoSecurityConfig, 'trustCloudflareProxy' | 'cloudflareOriginVerifySecret'>
): VerifiedClientIpResult {
  if (config.trustCloudflareProxy) {
    const expectedOriginSecret = config.cloudflareOriginVerifySecret.trim();
    if (!expectedOriginSecret) {
      return {
        ok: false,
        reason: 'Cloudflare origin verification secret is not configured; refusing unverified proxy headers (fail closed).'
      };
    }

    const originHeader = req.headers['x-origin-verify'];
    const suppliedSecret = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (!suppliedSecret || !timingSafeStringEqual(suppliedSecret.trim(), expectedOriginSecret)) {
      return {
        ok: false,
        reason: 'Request did not arrive through the verified Cloudflare ingress path.'
      };
    }

    const cfRayHeader = req.headers['cf-ray'];
    const cfRay = Array.isArray(cfRayHeader) ? cfRayHeader[0] : cfRayHeader;
    if (!cfRay || !cfRay.trim()) {
      return {
        ok: false,
        reason: 'Missing Cloudflare edge metadata (cf-ray).'
      };
    }

    const cfIpHeader = req.headers['cf-connecting-ip'];
    const cfIpRaw = Array.isArray(cfIpHeader) ? cfIpHeader[0] : cfIpHeader;
    const ip = normalizeIp(cfIpRaw);
    if (!ip) {
      return {
        ok: false,
        reason: 'Missing or invalid CF-Connecting-IP header.'
      };
    }

    return { ok: true, ip, source: 'cloudflare' };
  }

  const socketIp = normalizeIp(req.socket?.remoteAddress);
  if (!socketIp) {
    return {
      ok: false,
      reason: 'Unable to determine verified client IP address.'
    };
  }
  return { ok: true, ip: socketIp, source: 'socket' };
}

/**
 * Bounded Turnstile token replay cache (SHA-256 hash -> expiryMs).
 * Prevents a verified Turnstile token from being replayed within its validity window.
 */
export class TurnstileReplayCache {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = Math.max(10_000, options.ttlMs ?? 5 * 60_000);
    this.maxEntries = Math.max(10, options.maxEntries ?? 10_000);
  }

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  prune(nowMs = Date.now()): void {
    for (const [k, exp] of this.seen.entries()) {
      if (exp <= nowMs) {
        this.seen.delete(k);
      }
    }
  }

  has(token: string, nowMs = Date.now()): boolean {
    const hash = this.hashToken(token);
    const exp = this.seen.get(hash);
    if (exp === undefined) return false;
    if (exp <= nowMs) {
      this.seen.delete(hash);
      return false;
    }
    return true;
  }

  record(token: string, nowMs = Date.now()): void {
    if (this.seen.size >= this.maxEntries) {
      this.prune(nowMs);
      while (this.seen.size >= this.maxEntries) {
        const oldestKey = this.seen.keys().next().value;
        if (oldestKey === undefined) break;
        this.seen.delete(oldestKey);
      }
    }
    this.seen.set(this.hashToken(token), nowMs + this.ttlMs);
  }

  size(): number {
    return this.seen.size;
  }
}

export interface TurnstileVerificationResult {
  ok: boolean;
  httpStatus?: number;
  reason?: string;
  hostname?: string;
  action?: string;
  errorCodes?: string[];
}

export type TurnstileVerifier = (params: {
  token: string;
  remoteIp: string;
  expectedHostnames: string[];
  expectedAction: string;
}) => Promise<TurnstileVerificationResult>;

/**
 * Amendment C: Server-side Cloudflare Turnstile verification.
 * - Rejects missing, invalid, and reused tokens.
 * - Validates expected hostname and action when configured.
 * - Enforces verification timeout and FAILS CLOSED when secret or upstream verification is unavailable.
 */
export async function verifyTurnstileToken(params: {
  token: string;
  remoteIp: string;
  secretKey: string;
  expectedHostnames?: string[];
  expectedAction?: string;
  timeoutMs?: number;
  maxTokenAgeMs?: number;
  fetchImpl?: FetchLike;
  replayCache: TurnstileReplayCache;
  nowMs?: number;
}): Promise<TurnstileVerificationResult> {
  const token = (params.token ?? '').trim();
  const nowMs = params.nowMs ?? Date.now();

  if (!token) {
    return {
      ok: false,
      httpStatus: 403,
      reason: 'Human verification token (Cloudflare Turnstile) is required for unauthenticated demo requests.'
    };
  }

  if (params.replayCache.has(token, nowMs)) {
    return {
      ok: false,
      httpStatus: 403,
      reason: 'Turnstile verification token has already been used. Please complete a fresh challenge.'
    };
  }

  // Fail closed when Turnstile secret is not configured
  if (!params.secretKey || !params.secretKey.trim()) {
    return {
      ok: false,
      httpStatus: 503,
      reason: 'Turnstile verification is not configured on this server. Sign in or retry later.'
    };
  }

  const fetchImpl = params.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = params.timeoutMs ?? 5_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TURNSTILE_TIMEOUT')), timeoutMs);

  try {
    const form = new URLSearchParams();
    form.set('secret', params.secretKey.trim());
    form.set('response', token);
    if (params.remoteIp) {
      form.set('remoteip', params.remoteIp);
    }

    const resp = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal
    });

    if (!resp.ok) {
      return {
        ok: false,
        httpStatus: 503,
        reason: 'Turnstile verification service returned an unexpected status. Failing closed.'
      };
    }

    const data = (await resp.json()) as {
      success?: boolean;
      hostname?: string;
      action?: string;
      challenge_ts?: string;
      'error-codes'?: string[];
    };

    if (!data.success) {
      const errorCodes = Array.isArray(data['error-codes']) ? data['error-codes'] : [];
      const isExpired = errorCodes.includes('timeout-or-duplicate');
      return {
        ok: false,
        httpStatus: 403,
        reason: isExpired
          ? 'Turnstile token has expired or was already used. Please complete a fresh challenge.'
          : 'Turnstile verification failed.',
        errorCodes
      };
    }

    const maxTokenAgeMs = Math.max(1_000, params.maxTokenAgeMs ?? 5 * 60_000);
    if (typeof data.challenge_ts === 'string' && data.challenge_ts.trim()) {
      const challengeMs = Date.parse(data.challenge_ts);
      if (Number.isNaN(challengeMs) || nowMs - challengeMs > maxTokenAgeMs) {
        return {
          ok: false,
          httpStatus: 403,
          reason: 'Turnstile token has expired. Please complete a fresh challenge.'
        };
      }
    }

    const expectedHostnames = (params.expectedHostnames ?? []).map((h) => h.toLowerCase()).filter(Boolean);
    if (expectedHostnames.length > 0) {
      const actualHost = (data.hostname ?? '').trim().toLowerCase();
      if (!actualHost || !expectedHostnames.includes(actualHost)) {
        return {
          ok: false,
          httpStatus: 403,
          reason: 'Turnstile token hostname does not match this service.',
          hostname: data.hostname
        };
      }
    }

    const expectedAction = (params.expectedAction ?? '').trim();
    if (expectedAction) {
      const actualAction = (data.action ?? '').trim();
      if (!actualAction || actualAction !== expectedAction) {
        return {
          ok: false,
          httpStatus: 403,
          reason: 'Turnstile token action mismatch.',
          action: data.action
        };
      }
    }

    // Record token in replay cache so it cannot be reused
    params.replayCache.record(token, nowMs);

    return {
      ok: true,
      hostname: data.hostname,
      action: data.action
    };
  } catch {
    // Fail closed on timeout or network failure
    return {
      ok: false,
      httpStatus: 503,
      reason: 'Turnstile verification unavailable or timed out. Failing closed.'
    };
  } finally {
    clearTimeout(timer);
  }
}
