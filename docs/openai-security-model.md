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

---

## 5. P0 Cut Hardening — Credential Classification, Ingress Trust Boundary, Turnstile & Atomic Demo Budget

### Credential Validity vs. Provider Availability (P0-3 + Amendment D)
- `OpenAIProviderAdapter.validateKey()` strictly separates credential authentication failures from transient availability or permission errors:
  - Confirmed HTTP `401` (or explicit `invalid_api_key` / `api_key_revoked`) sets `status: 'invalid'` or `'revoked'`.
  - HTTP `403` permission/model-access restrictions (`PERMISSION_DENIED`), HTTP `429` (`RATE_LIMITED`), HTTP `5xx` (`PROVIDER_UNAVAILABLE`), timeouts (`TIMEOUT`), and network errors return `status: 'inconclusive'`.
  - On `inconclusive` results, `validateStoredOpenAIConnection()` preserves the existing `connection_status` while recording `last_error_code` and `last_validated_at`.
- Re-validation of an `invalid` stored BYOK key uses a dedicated internal validation decrypt path (still enforcing tenant/project AAD ownership) while normal generation (`resolveCredential()`) continues to refuse `invalid` and `revoked` keys.

### Cloudflare-to-Cloud-Run Ingress Topology & Express `trust proxy` (P0-1 + Amendment C)
- **Topology:** `Client -> Cloudflare Edge Proxy (stack.rajibsai.com) -> Google Cloud Run (ai-stack-studio)`.
- **Express `trust proxy`:** Defaults to `false` (never an arbitrary hop count such as `1`). Explicit verified load-balancer CIDRs may be configured via `TRUST_PROXY_CIDRS` if needed.
- **Verified Client IP (`extractVerifiedClientIp`):**
  - Never trusts `X-Forwarded-For` or `CF-Connecting-IP` merely because the header is present.
  - When `TRUST_CLOUDFLARE_PROXY=true`: requires `CLOUDFLARE_ORIGIN_VERIFY_SECRET` (configured via Secret Manager `secretKeyRef`, failing closed if empty), a constant-time verified `X-Origin-Verify` header proving the request traversed the approved Cloudflare ingress path, `cf-ray`, and a syntactically valid `CF-Connecting-IP`. Direct-origin spoofed requests or unconfigured origin secrets are rejected fail-closed with HTTP `403 UNVERIFIED_CLIENT_IP`.
  - When `TRUST_CLOUDFLARE_PROXY=false` (local dev/tests): uses `req.socket.remoteAddress` directly.
- **Bounded Per-Instance Rate Limiter (`SlidingWindowLimiter`):** Enforces a hard `maxKeys` cap (default `10,000`) and evicts expired entries. Documented as **per-instance burst protection only**; global cross-instance limits are enforced atomically in the database.

### Cloudflare Turnstile Verification (Amendment C)
- Unauthenticated visitors on `POST /api/demo/support` must supply a valid Turnstile token (`turnstileToken` body field or `cf-turnstile-response` header); signed-in Firebase users are still subject to rate limits and the global demo budget.
- `verifyTurnstileToken()` verifies server-side against `https://challenges.cloudflare.com/turnstile/v0/siteverify` with a bounded timeout (`TURNSTILE_TIMEOUT_MS`, default 5s), validates `TURNSTILE_EXPECTED_HOSTNAMES` (`stack.rajibsai.com`), strictly requires non-empty matching `TURNSTILE_EXPECTED_ACTION` (`support_demo`), enforces token expiry via `challenge_ts` age and `timeout-or-duplicate` checks, rejects reused tokens via a bounded SHA-256 `TurnstileReplayCache`, and **fails closed** (HTTP `503`) if `TURNSTILE_SECRET_KEY` is missing or Cloudflare verification is unreachable.
- `TURNSTILE_SECRET_KEY` is stored exclusively in server-side secret management (GCP Secret Manager in production).

### Atomic Global UTC Daily Demo Budget & Cost-Estimation Assumptions (Amendment B)
- `POST /api/demo/support` ignores caller `model`, `fallbackModel`, and `fallbackEnabled` overrides and pins active models from server env (`OPENAI_DEMO_PRIMARY_MODEL=gpt-6-luna`, `OPENAI_DEMO_FALLBACK_MODEL=gpt-6.1-terra`, `OPENAI_DEMO_MAX_OUTPUT_TOKENS=320`).
- Every demo request (both signed-out visitors and signed-in users) atomically reserves capacity in `platform_ai_reservations` (`uid = '__platform_support_demo__'`) under **UTC daily boundaries** (`OPENAI_DEMO_DAILY_REQUEST_LIMIT=200`, `OPENAI_DEMO_DAILY_USD_LIMIT=1.00`):
  - PostgreSQL serializes concurrent reservations across Cloud Run instances via `pg_advisory_xact_lock(hashtext('platform_demo_budget'))`; SQLite uses `transaction.immediate()`.
  - Pre-call reservation uses a conservative upper-bound estimate (`estimateMaxOpenAICostUsd`: estimated prompt tokens + worst-case `maxOutputTokens` at official standard token rates, taking the higher of primary and fallback model rates).
  - Reconciles actual provider usage on completion; releases unused reservations only on deterministic non-billing failures.
  - **Bounded Execution Time vs. Reservation TTL (Rule 5):** Demo upstream execution is strictly bounded (`DEMO_MAX_EXECUTION_MS = 25s` total deadline, `DEMO_ATTEMPT_TIMEOUT_MS = 12s` per attempt, `DEMO_MAX_RETRIES = 1`) and strictly shorter than the reservation TTL (`DEMO_RESERVATION_TTL_MS = 90s`), ensuring reservation expiry cannot occur before request completion and reconciliation.
  - **Conservative Timeout Handling:** On upstream `TIMEOUT`, the reservation is NOT released (remains committed at the conservative estimate) because OpenAI billing outcome is ambiguous.
  - **Fail Closed:** If database budget state cannot be verified, the endpoint rejects with HTTP `503` and makes zero upstream OpenAI calls.
- **Pricing Assumptions & Limitations:** Cost estimates use published standard short-context token rates refreshed on `2026-12-20` (`gpt-6-luna`: $0.10/$0.50 per 1M; `gpt-6.1-terra`: $1.00/$5.00 per 1M). Cached-input discounts, regional processing premiums, and future OpenAI price changes are not dynamically fetched; refresh `OPENAI_MODEL_REGISTRY` whenever OpenAI updates pricing.

### Billing Maintenance Preservation (Amendment E)
- `deploy/cloud-run.service.yaml` keeps `BILLING_MAINTENANCE_MODE: "true"` intact during preparation so billing mutations and Paddle webhooks remain protected.
- `POST /api/demo/support` is decoupled from `BILLING_MAINTENANCE_MODE` and governed independently by `OPENAI_DEMO_ENABLED`, Turnstile, and the atomic demo budget.
- `scripts/validate-cloud-run-manifest.ts` rejects any manifest that sets `BILLING_MAINTENANCE_MODE: "false"` without explicit owner cutover authorization (`--allow-billing-cutover` / `ALLOW_BILLING_CUTOVER_DEPLOY=true`), and rejects deprecated or shut-down demo models in CI.
