const SENSITIVE_KEY_PATTERN =
  /^(api[-_]?key|secret|encrypted[-_]?secret|authorization|password|token|dek|wrapped[-_]?dek|plaintext|private[-_]?key|openai[-_]?api[-_]?key)$/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /sk-(?:proj|svcacct|live|test|admin)?-?[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /AIza[0-9A-Za-z_-]{20,}/g
];

export function redactSecrets(input: string): string {
  if (!input) return input;
  let result = input;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, (match) => {
      if (match.toLowerCase().startsWith('bearer ')) {
        return 'Bearer [REDACTED]';
      }
      return '[REDACTED_SECRET]';
    });
  }
  return result;
}

export function redactObject<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

export function safeLog(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta?: Record<string, unknown>
): void {
  const payload = {
    level,
    event,
    timestamp: new Date().toISOString(),
    ...(meta ? redactObject(meta) : {})
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}
