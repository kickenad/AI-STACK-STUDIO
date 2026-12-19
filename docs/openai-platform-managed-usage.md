# AI Stack Studio — Platform-Managed OpenAI Usage & Controls

**Code References:** `src/shared/plans.ts`, `server/providers/credentials.ts`, `server/providers/gateway.ts`, `server/providers/routes.ts`, `server/providers/supportDemo.ts`

---

## 1. Purpose of Platform-Managed Mode

**Platform-Managed (`PLATFORM_MANAGED`)** mode allows AI Stack Studio to fund controlled product demonstrations (such as the public Customer Support Demonstration) and metered in-app OpenAI requests without requiring a customer to bring an API key first.

- The platform OpenAI API key is injected exclusively from **Google Cloud Secret Manager** (`openai-api-key`) into the Cloud Run runtime environment.
- The key is never exposed to clients, never persisted in PostgreSQL, and never included in exports.

---

## 2. Commercial Quotas & Budget Caps

Enforced server-side via `PLAN_MATRIX` in `src/shared/plans.ts` and atomic reservation rows in PostgreSQL `platform_ai_reservations`:

| Plan | Daily Platform Requests | Monthly Platform USD Cap | Burst Limit (req/min) |
| --- | --- | --- | --- |
| **Free** | 5 / day | $0.25 / month | 12 / min |
| **Pro** | 100 / day | $5.00 / month | 30 / min |
| **Team** | 500 / day | $25.00 / month | 60 / min |

### Atomic Concurrent Reservation Lifecycle
Before calling OpenAI in `PLATFORM_MANAGED` mode for an authenticated user:
1. `store.reservePlatformAIQuota()` atomically checks both the user's daily request count and monthly USD spend (including active in-flight reservations) and inserts a `reserved` row with a 120-second TTL.
2. Concurrent requests exceeding the remaining quota are rejected with HTTP `429 PLATFORM_QUOTA_EXCEEDED`.
3. On completion, the reservation is committed with the actual estimated USD cost; on error, it is released so failed upstream calls do not permanently burn user quota.

---

## 3. Strict Separation from Customer BYOK

- `provider_usage_events` records `credential_mode` (`'PLATFORM_MANAGED'` or `'CUSTOMER_BYOK'`) on every request.
- `GET /api/providers/openai/usage` and `GET /api/projects/:projectId/providers` aggregate `platformManaged` and `customerByok` buckets independently.
- `CUSTOMER_BYOK` traffic bypasses `platform_ai_reservations` completely and never deducts from platform quotas.

---

## 4. Billing Maintenance Mode

When `BILLING_MAINTENANCE_MODE="true"`:
- `POST /api/providers/openai/test` with `credentialMode: "PLATFORM_MANAGED"` returns HTTP `503 BILLING_MAINTENANCE` with `Retry-After: 60`.
- `POST /api/demo/support` returns HTTP `503 BILLING_MAINTENANCE` with `Retry-After: 60`.
- `CUSTOMER_BYOK` requests continue to function normally because they do not consume platform-funded billing.

---

## 5. Public Customer Support Demo Safeguards

`POST /api/demo/support` is publicly accessible without sign-in to demonstrate live OpenAI integration safely:
- Protected by per-IP sliding-window rate limiting (10 requests/minute).
- Hard-capped at `maxOutputTokens: 320` and input length `5..1000` characters.
- Retrieves only static public articles from `APPROVED_DEMO_KNOWLEDGE` (zero access to user or customer records).
- Returns an explicit `aiGeneratedDisclosure` banner and full `executionRecord` (`provider`, `requestedModel`, `actualModel`, `credentialMode`, `fallbackUsed`, `requestId`, `latencyMs`, `usage`, `estimatedCostUsd`).
