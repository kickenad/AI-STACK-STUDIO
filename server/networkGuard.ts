import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { PROVIDER_ALLOWLIST, type ProviderEntry } from '../src/shared/catalog.ts';

export interface ProbeOutcome {
  providerId: string;
  providerName: string;
  host: string;
  path: string;
  httpStatus: number | null;
  latencyMs: number;
  reachabilityStatus: 'reachable' | 'auth_required' | 'rate_limited' | 'redirect_blocked' | 'unreachable';
  modelAvailability: string;
  errorCode: string;
  checkedAt: string;
}

export interface FailoverHopInput {
  providerId: string;
  modelId: string;
  apiKey?: string;
}

export interface FailoverHopOutcome {
  hopIndex: number;
  providerId: string;
  providerName: string;
  modelId: string;
  usedTestKey: boolean;
  httpStatus: number | null;
  latencyMs: number;
  status: 'passed' | 'gateway_reachable_no_key' | 'rate_limited' | 'failed';
  detail: string;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local / IMDS
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first >= 224) return true; // Multicast & reserved
  return false;
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().split('%')[0];
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    return isBlockedIpv4(ip);
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:127.0.0.1 or ::ffff:7f00:1
    if (ip.startsWith('::ffff:')) {
      const tail = ip.slice(7);
      if (net.isIPv4(tail)) {
        return isBlockedIpv4(tail);
      }
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isBlockedIpv4(v4);
        }
      }
      return true;
    }
    // Link-local fe80::/10, Unique local fc00::/7, Multicast ff00::/8
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

export function createSafeHttpsAgent(
  customLookup?: typeof dns.lookup
): https.Agent {
  const baseLookup = customLookup ?? dns.lookup;
  return new https.Agent({
    keepAlive: false,
    lookup: ((hostname: string, options: dns.LookupAllOptions | dns.LookupOneOptions, callback: unknown) => {
      const cb = callback as (
        err: NodeJS.ErrnoException | null,
        address: string | dns.LookupAddress[],
        family?: number
      ) => void;

      baseLookup(hostname, options as dns.LookupOneOptions, (err, address, family) => {
        if (err) {
          cb(err, address as string, family);
          return;
        }
        if (Array.isArray(address)) {
          for (const entry of address) {
            if (isBlockedIp(entry.address)) {
              const blockedErr = new Error(`SSRF_BLOCKED_IP: Resolved address ${entry.address} is restricted.`) as NodeJS.ErrnoException;
              blockedErr.code = 'ERR_SSRF_BLOCKED_IP';
              cb(blockedErr, '', 4);
              return;
            }
          }
          cb(null, address);
          return;
        }
        if (typeof address === 'string' && isBlockedIp(address)) {
          const blockedErr = new Error(`SSRF_BLOCKED_IP: Resolved address ${address} is restricted.`) as NodeJS.ErrnoException;
          blockedErr.code = 'ERR_SSRF_BLOCKED_IP';
          cb(blockedErr, '', 4);
          return;
        }
        cb(null, address, family);
      });
    }) as typeof dns.lookup
  });
}

function executeGuardedHttpsRequest(options: {
  host: string;
  path: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  agent: https.Agent;
}): Promise<{ statusCode: number; bodyText: string; latencyMs: number }> {
  const startedAt = Date.now();
  const MAX_BYTES = 64 * 1024;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: options.host,
        port: 443,
        path: options.path,
        method: options.method,
        agent: options.agent,
        rejectUnauthorized: true,
        headers: {
          'User-Agent': 'AI-Stack-Studio-Prober/1.0',
          Accept: 'application/json',
          ...(options.headers ?? {})
        }
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        // Block automatic redirect following
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          resolve({
            statusCode,
            bodyText: '',
            latencyMs: Date.now() - startedAt
          });
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_BYTES) {
            chunks.push(chunk);
          } else {
            res.destroy();
          }
        });

        res.on('end', () => {
          resolve({
            statusCode,
            bodyText: Buffer.concat(chunks).toString('utf-8'),
            latencyMs: Date.now() - startedAt
          });
        });

        res.on('error', (err) => reject(err));
      }
    );

    req.setTimeout(options.timeoutMs, () => {
      req.destroy(new Error('REQUEST_TIMEOUT'));
    });

    req.on('error', (err) => reject(err));

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

export function getAllowlistedProvider(providerId: string): ProviderEntry | null {
  return PROVIDER_ALLOWLIST.get(providerId) ?? null;
}

export async function probeAllowlistedProvider(
  providerId: string,
  agent: https.Agent = createSafeHttpsAgent()
): Promise<ProbeOutcome> {
  const provider = getAllowlistedProvider(providerId);
  if (!provider) {
    throw new Error(`ALLOWLIST_REJECTED: Unknown or deprecated provider "${providerId}".`);
  }

  const checkedAt = new Date().toISOString();
  try {
    const res = await executeGuardedHttpsRequest({
      host: provider.probeHost,
      path: provider.probePath,
      method: 'GET',
      timeoutMs: 5000,
      agent
    });

    if (res.statusCode >= 300 && res.statusCode < 400) {
      return {
        providerId: provider.id,
        providerName: provider.name,
        host: provider.probeHost,
        path: provider.probePath,
        httpStatus: res.statusCode,
        latencyMs: res.latencyMs,
        reachabilityStatus: 'redirect_blocked',
        modelAvailability: 'Redirect blocked by security policy; unverified',
        errorCode: 'REDIRECT_BLOCKED',
        checkedAt
      };
    }

    if (res.statusCode === 200) {
      let modelInfo = 'Gateway reachable · HTTP 200';
      try {
        const parsed = JSON.parse(res.bodyText);
        if (Array.isArray(parsed?.data)) {
          modelInfo = `${parsed.data.length} models listed by endpoint`;
        }
      } catch {
        // Non-JSON 200 response
      }
      return {
        providerId: provider.id,
        providerName: provider.name,
        host: provider.probeHost,
        path: provider.probePath,
        httpStatus: res.statusCode,
        latencyMs: res.latencyMs,
        reachabilityStatus: 'reachable',
        modelAvailability: modelInfo,
        errorCode: '',
        checkedAt
      };
    }

    if (res.statusCode === 401 || res.statusCode === 403) {
      return {
        providerId: provider.id,
        providerName: provider.name,
        host: provider.probeHost,
        path: provider.probePath,
        httpStatus: res.statusCode,
        latencyMs: res.latencyMs,
        reachabilityStatus: 'auth_required',
        modelAvailability: 'Gateway alive · Inference requires API key to verify models',
        errorCode: '',
        checkedAt
      };
    }

    if (res.statusCode === 429) {
      return {
        providerId: provider.id,
        providerName: provider.name,
        host: provider.probeHost,
        path: provider.probePath,
        httpStatus: res.statusCode,
        latencyMs: res.latencyMs,
        reachabilityStatus: 'rate_limited',
        modelAvailability: 'Gateway rate-limited (HTTP 429)',
        errorCode: 'HTTP_429',
        checkedAt
      };
    }

    return {
      providerId: provider.id,
      providerName: provider.name,
      host: provider.probeHost,
      path: provider.probePath,
      httpStatus: res.statusCode,
      latencyMs: res.latencyMs,
      reachabilityStatus: 'unreachable',
      modelAvailability: `Unexpected HTTP ${res.statusCode}`,
      errorCode: `HTTP_${res.statusCode}`,
      checkedAt
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code || (err as Error)?.message || 'NETWORK_ERROR';
    return {
      providerId: provider.id,
      providerName: provider.name,
      host: provider.probeHost,
      path: provider.probePath,
      httpStatus: null,
      latencyMs: 5000,
      reachabilityStatus: 'unreachable',
      modelAvailability: 'Endpoint unreachable or timed out',
      errorCode: code.slice(0, 64),
      checkedAt
    };
  }
}

export async function runFailoverSequence(
  hops: FailoverHopInput[],
  agent: https.Agent = createSafeHttpsAgent()
): Promise<FailoverHopOutcome[]> {
  const results: FailoverHopOutcome[] = [];

  for (let i = 0; i < hops.length; i++) {
    const hop = hops[i];
    const provider = getAllowlistedProvider(hop.providerId);
    if (!provider) {
      results.push({
        hopIndex: i + 1,
        providerId: hop.providerId,
        providerName: hop.providerId,
        modelId: hop.modelId,
        usedTestKey: false,
        httpStatus: null,
        latencyMs: 0,
        status: 'failed',
        detail: 'Rejected: provider is deprecated or outside curated allowlist.'
      });
      continue;
    }

    const trimmedKey = hop.apiKey?.trim() || '';
    if (!trimmedKey || provider.chatPath.includes('{ACCOUNT_ID}')) {
      const probe = await probeAllowlistedProvider(provider.id, agent);
      results.push({
        hopIndex: i + 1,
        providerId: provider.id,
        providerName: provider.name,
        modelId: hop.modelId,
        usedTestKey: false,
        httpStatus: probe.httpStatus,
        latencyMs: probe.latencyMs,
        status:
          probe.reachabilityStatus === 'reachable' || probe.reachabilityStatus === 'auth_required'
            ? 'gateway_reachable_no_key'
            : probe.reachabilityStatus === 'rate_limited'
              ? 'rate_limited'
              : 'failed',
        detail:
          probe.reachabilityStatus === 'auth_required'
            ? 'Gateway online (HTTP 401/403). Provide a temporary test key to validate live model completion.'
            : probe.modelAvailability
      });
      continue;
    }

    try {
      const payload = JSON.stringify({
        model: hop.modelId,
        messages: [{ role: 'user', content: 'Respond with OK.' }],
        max_tokens: 8
      });
      const res = await executeGuardedHttpsRequest({
        host: provider.probeHost,
        path: provider.chatPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${trimmedKey}`
        },
        body: payload,
        timeoutMs: 12000,
        agent
      });

      if (res.statusCode >= 200 && res.statusCode < 300) {
        results.push({
          hopIndex: i + 1,
          providerId: provider.id,
          providerName: provider.name,
          modelId: hop.modelId,
          usedTestKey: true,
          httpStatus: res.statusCode,
          latencyMs: res.latencyMs,
          status: 'passed',
          detail: `Live model completion verified (${res.latencyMs}ms). Key discarded from memory.`
        });
        break; // Stop failover chain on first passing hop
      } else if (res.statusCode === 429) {
        results.push({
          hopIndex: i + 1,
          providerId: provider.id,
          providerName: provider.name,
          modelId: hop.modelId,
          usedTestKey: true,
          httpStatus: res.statusCode,
          latencyMs: res.latencyMs,
          status: 'rate_limited',
          detail: 'Rate limited (429) — rotating to next fallback provider.'
        });
      } else {
        results.push({
          hopIndex: i + 1,
          providerId: provider.id,
          providerName: provider.name,
          modelId: hop.modelId,
          usedTestKey: true,
          httpStatus: res.statusCode,
          latencyMs: res.latencyMs,
          status: 'failed',
          detail: `Returned HTTP ${res.statusCode} — failing over to next hop.`
        });
      }
    } catch (err) {
      results.push({
        hopIndex: i + 1,
        providerId: provider.id,
        providerName: provider.name,
        modelId: hop.modelId,
        usedTestKey: true,
        httpStatus: null,
        latencyMs: 12000,
        status: 'failed',
        detail: `Transport error (${(err as Error).message.slice(0, 48)}) — failing over.`
      });
    }
  }

  return results;
}
