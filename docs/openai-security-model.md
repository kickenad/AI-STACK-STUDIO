# AI Stack Studio — OpenAI Security Model

**Last Verified:** 2026-12-20
**Code References:** `server/providers/kms.ts`, `server/providers/credentials.ts`, `server/providers/redaction.ts`, `server/providers/routes.ts`, `server/providers/supportDemo.ts`

---

## 1. Non-Negotiable Security Guarantees

1. **Zero Browser Exposure of OpenAI Keys:** Neither the platform-managed OpenAI key nor any customer BYOK key is ever returned by an API endpoint, embedded in frontend bundles, or included in SDK/`.env` exports.
2. **No Plaintext Customer Credentials at Rest:** Customer BYOK API keys are encrypted with AES-256-GCM envelope encryption before database persistence.
3. **Strict Tenant, User, and Project Ownership:** Every BYOK row is bound to `(tenant_id, user_id, project_id, provider)` both in PostgreSQL constraints and cryptographically via AES-GCM Additional Authenticated Data (AAD).
4. **No Silent Funding-Source Switch:** If a `CUSTOMER_BYOK` credential is missing, invalid, expired, or revoked, `resolveCredential()` throws a structured `ProviderError` (`CREDENTIAL_NOT_FOUND`, `INVALID_API_KEY`, or `EXPIRED_OR_REVOKED_KEY`) and **never** falls back to `PLATFORM_MANAGED`.
5. **Secret Redaction Everywhere:** `redactSecrets()` strips OpenAI key patterns (`sk-...`, `sk-proj-...`, `Bearer ...`) from upstream error messages, logs, and API responses.

---

## 2. Envelope Encryption Design (Cloud KMS)

`server/providers/kms.ts` implements two `KmsProvider` backends sharing the same AES-256-GCM envelope format:

- **Production (`GoogleCloudKmsProvider`):** Configured via `GCP_KMS_KEY_NAME` pointing to Google Cloud KMS key `byok-credentials-kek` in `asia-southeast1`. Cloud Run's dedicated service account authenticates via GCP metadata OAuth tokens and calls Cloud KMS `:encrypt` and `:decrypt` to wrap/unwrap per-record 256-bit Data Encryption Keys (DEKs).
- **Local / CI (`LocalEnvelopeKmsProvider`):** Uses an ephemeral/dev AES-256-GCM Key Encryption Key for isolated unit/integration testing; refuses to start in `NODE_ENV=production` unless `GCP_KMS_KEY_NAME` or `CREDENTIAL_MASTER_KEY` is explicitly configured.

### Per-Record Envelope Format
Each encrypted credential stored in `provider_connections.encrypted_secret` is a JSON envelope containing:
- `v`: schema version (`1`)
- `alg`: `aes-256-gcm`
- `keyVersion`: KMS key version URI returned by Cloud KMS
- `wrappedDek`: KMS-encrypted 32-byte random DEK (base64)
- `iv`: 12-byte random nonce (base64)
- `authTag`: 16-byte GCM authentication tag (base64)
- `ciphertext`: encrypted API key bytes (base64)

### Cryptographic Binding (AAD)
`buildCredentialAad(tenantId, userId, projectId, provider)` binds every ciphertext to its exact owner. Attempting to decrypt a ciphertext under a different tenant, user, or project fails GCM authentication even if database rows were tampered with.

### Non-Secret Metadata Stored Alongside Ciphertext
- `key_last4`: last 4 characters only (displayed as `sk-...****xxxx`)
- `key_fingerprint`: truncated SHA-256 hash for change/rotation tracking
- `encryption_key_version`: KMS version identifier
- `connection_status`, `last_error_code`, `last_validated_at`, `revoked_at`

---

## 3. Tenant Isolation & Authorization

- All authenticated routes verify Firebase ID tokens via `requireAuth`.
- `resolveCredential()`, `GET /api/projects/:projectId/providers`, `POST /api/projects/:projectId/providers/configurations`, and `DELETE /api/providers/openai/connection` check `findProviderConnectionByProject()` and return HTTP `403 UNAUTHORIZED_TENANT` if a `projectId` belongs to another tenant.
- Credential connects, rotations, and revocations/deletions write immutable audit entries via `store.writeAuditLog()`.

---

## 4. Database & Infrastructure Hardening

- **Cloud SQL PostgreSQL (`ai-stack-studio-pg`):** Connected exclusively over the private Cloud SQL Unix socket from Cloud Run; zero public authorized networks.
- **Secret Manager:** Platform OpenAI key is mounted into Cloud Run from GCP Secret Manager (`openai-api-key`) and never committed to Git.
- **Customer Support Demo Hardening (`server/providers/supportDemo.ts`):**
  - Strictly static `APPROVED_DEMO_KNOWLEDGE` array (zero access to customer tables).
  - Input length validation (5–1,000 characters), IP sliding-window rate limiter (10 req/min), and hard `maxOutputTokens: 320`.
  - XML-delimited prompt separation (`<approved_knowledge>` and `<visitor_question>`) plus regex prompt-injection risk detection (`detectPromptInjectionRisk`).
