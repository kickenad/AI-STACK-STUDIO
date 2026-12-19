import crypto from 'node:crypto';

export interface WrappedKeyResult {
  wrappedDek: string;
  keyVersion: string;
}

export interface KmsProvider {
  readonly mode: 'gcp_kms' | 'local_envelope';
  getActiveKeyVersion(): string;
  wrapKey(dek: Buffer): Promise<WrappedKeyResult>;
  unwrapKey(wrappedDek: string, keyVersion: string): Promise<Buffer>;
}

interface EnvelopePayload {
  v: 1;
  alg: 'aes-256-gcm';
  keyVersion: string;
  wrappedDek: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

/**
 * Local AES-256-GCM key-wrapping provider for development, CI, and isolated tests.
 * In production, configure GCP_KMS_KEY_NAME to use Google Cloud KMS.
 */
export class LocalEnvelopeKmsProvider implements KmsProvider {
  readonly mode = 'local_envelope' as const;
  private readonly kek: Buffer;
  private readonly keyVersion: string;

  constructor(masterKeySecret?: string, keyVersion = 'local-kek-v1') {
    const raw =
      masterKeySecret ??
      process.env.CREDENTIAL_MASTER_KEY ??
      (process.env.NODE_ENV === 'production'
        ? ''
        : 'ai-stack-studio-dev-envelope-kek-do-not-use-in-prod');

    if (!raw) {
      throw new Error(
        'KMS_NOT_CONFIGURED: Set GCP_KMS_KEY_NAME or CREDENTIAL_MASTER_KEY in production.'
      );
    }

    this.kek = crypto.createHash('sha256').update(raw, 'utf8').digest();
    this.keyVersion = keyVersion;
  }

  getActiveKeyVersion(): string {
    return this.keyVersion;
  }

  async wrapKey(dek: Buffer): Promise<WrappedKeyResult> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.kek, iv);
    const encrypted = Buffer.concat([cipher.update(dek), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const packed = Buffer.concat([iv, authTag, encrypted]).toString('base64');
    return { wrappedDek: packed, keyVersion: this.keyVersion };
  }

  async unwrapKey(wrappedDek: string, _keyVersion: string): Promise<Buffer> {
    const raw = Buffer.from(wrappedDek, 'base64');
    if (raw.length < 29) {
      throw new Error('CORRUPT_WRAPPED_DEK');
    }
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.kek, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

/**
 * Google Cloud KMS envelope key-wrapping provider.
 * Uses the Cloud KMS REST API with an injected or metadata-server OAuth access token.
 */
export class GoogleCloudKmsProvider implements KmsProvider {
  readonly mode = 'gcp_kms' as const;
  private readonly keyName: string;
  private readonly getAccessToken: () => Promise<string>;

  constructor(keyName: string, getAccessToken?: () => Promise<string>) {
    this.keyName = keyName.trim();
    this.getAccessToken =
      getAccessToken ??
      (async () => {
        const resp = await fetch(
          'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
          { headers: { 'Metadata-Flavor': 'Google' } }
        );
        if (!resp.ok) {
          throw new Error(`GCP_KMS_TOKEN_ERROR: HTTP ${resp.status}`);
        }
        const data = (await resp.json()) as { access_token?: string };
        if (!data.access_token) throw new Error('GCP_KMS_TOKEN_MISSING');
        return data.access_token;
      });
  }

  getActiveKeyVersion(): string {
    return this.keyName;
  }

  async wrapKey(dek: Buffer): Promise<WrappedKeyResult> {
    const token = await this.getAccessToken();
    const resp = await fetch(`https://cloudkms.googleapis.com/v1/${this.keyName}:encrypt`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ plaintext: dek.toString('base64') })
    });
    if (!resp.ok) {
      throw new Error(`GCP_KMS_ENCRYPT_FAILED: HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { ciphertext: string; name?: string };
    return {
      wrappedDek: data.ciphertext,
      keyVersion: data.name ?? this.keyName
    };
  }

  async unwrapKey(wrappedDek: string, _keyVersion: string): Promise<Buffer> {
    const token = await this.getAccessToken();
    const resp = await fetch(`https://cloudkms.googleapis.com/v1/${this.keyName}:decrypt`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ciphertext: wrappedDek })
    });
    if (!resp.ok) {
      throw new Error(`GCP_KMS_DECRYPT_FAILED: HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { plaintext: string };
    return Buffer.from(data.plaintext, 'base64');
  }
}

export function createDefaultKmsProvider(): KmsProvider {
  const gcpKmsKey = process.env.GCP_KMS_KEY_NAME?.trim();
  if (gcpKmsKey) {
    return new GoogleCloudKmsProvider(gcpKmsKey);
  }
  return new LocalEnvelopeKmsProvider();
}

export async function encryptSecretEnvelope(
  plaintextSecret: string,
  aad: string,
  kms: KmsProvider
): Promise<{ encryptedSecret: string; keyVersion: string }> {
  const dek = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintextSecret, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const { wrappedDek, keyVersion } = await kms.wrapKey(dek);
  dek.fill(0);

  const envelope: EnvelopePayload = {
    v: 1,
    alg: 'aes-256-gcm',
    keyVersion,
    wrappedDek,
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };

  return {
    encryptedSecret: JSON.stringify(envelope),
    keyVersion
  };
}

export async function decryptSecretEnvelope(
  encryptedSecret: string,
  expectedAad: string,
  kms: KmsProvider
): Promise<string> {
  const envelope = JSON.parse(encryptedSecret) as EnvelopePayload;
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'aes-256-gcm') {
    throw new Error('UNSUPPORTED_ENVELOPE_FORMAT');
  }
  const dek = await kms.unwrapKey(envelope.wrappedDek, envelope.keyVersion);
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      dek,
      Buffer.from(envelope.iv, 'base64')
    );
    decipher.setAAD(Buffer.from(expectedAad, 'utf8'));
    decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]);
    return plain.toString('utf8');
  } finally {
    dek.fill(0);
  }
}

export function extractKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length >= 4 ? trimmed.slice(-4) : '****';
}

export function computeKeyFingerprint(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim(), 'utf8').digest('hex').slice(0, 16);
}

export function buildCredentialAad(tenantId: string, projectId: string, provider: string): string {
  return `ai-stack-studio:v1:${tenantId}:${projectId}:${provider}`;
}
