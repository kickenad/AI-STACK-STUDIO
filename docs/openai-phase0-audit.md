# Phase 0 — Repository Audit: OpenAI Integration Plan

Date: 2026-12-20
Repository: AI Stack Studio (`/workspace/ai-stack-studio-aistudio`, baseline commit `f8a626a`)

## 1. Current Architecture Report

AI Stack Studio is a full-stack TypeScript application running an Express backend (`server.ts`) with a Vite + React 19 frontend (`src/`), designed for Cloud Run (gen2, `asia-southeast1`) + Cloud SQL PostgreSQL with a local SQLite fallback.

- **HTTP API & App Composition (`server.ts`)**: Single Express app exported via `createApp(deps)` for clean dependency injection in tests. Handles raw-body Paddle webhooks before `express.json({ limit: '1mb' })`, health checks, catalog probes, failover tests, SVG layer generation, billing/entitlements, GDPR export/deletion, support tickets, and admin RBAC endpoints.
- **Authentication & Authorization (`server/auth.ts`)**: Firebase Admin ID token verification (`requireAuth`) with canonical DB-backed admin RBAC (`requireAdmin`) and a durable claim-sync outbox. No tenant/project ownership layer exists yet for provider credentials.
- **Dual-Database Persistence (`server/store.ts`, `server/db.ts`, `src/db/schema.ts`, `src/db/index.ts`)**:
  - `AppStore` interface implemented by both `SqliteStore` (local/test/dev via `better-sqlite3`, versioned SQL migrations in `server/db.ts`) and `PostgresStore` (Cloud SQL via `pg` pool with `assertRuntimePostgresPoolGuard` and Drizzle schema in `src/db/schema.ts`).
  - Existing tables: `subscriptions`, `webhook_events`, `billing_ledger`, `usage_meters`, `quota_reservations`, `admin_roles`, `admin_audit_logs`, `probe_history`, `catalog_verifications`, `support_tickets`, `migration_runs`.
- **Commercial Controls (`src/shared/plans.ts`, `server/quota.ts`, `server/billing.ts`)**:
  - Three plans: `free`, `pro`, `team`.
  - Atomic quota reservation lifecycle (`reserveQuota` -> `commitReservation` / `releaseReservation` / `renewReservation`) for `diagram`, `probe`, and `failover` meters, plus in-memory `SlidingWindowLimiter`.
  - `BILLING_MAINTENANCE_MODE` gate returns HTTP 503 with `Retry-After: 60`.
- **Provider & Network Layer (`src/shared/catalog.ts`, `server/networkGuard.ts`, `server/geminiLayers.ts`)**:
  - `PROVIDER_CATALOG` lists free-tier providers (Groq, Cerebras, OpenRouter, Gemini, etc.) for directory discovery and SSRF-safe HTTP probing.
  - `server/geminiLayers.ts` calls `@google/genai` directly for SVG diagrams.
- **Frontend (`src/App.tsx`, `src/components/*`, `src/lib/api.ts`, `src/lib/exporters.ts`)**:
  - Sidebar navigation with `AppRoute` views (`overview`, `directory`, `builder`, `studio`, `account`, `team`, `billing`, `admin`, `pricing`, `docs`, `status`, `legal`).
  - `apiRequest()` attaches Firebase ID token automatically.

## 2. Reusable Components

- `createApp(deps)` dependency-injection pattern in `server.ts` (ideal for injecting mockable OpenAI transport/KMS in tests without faking production behavior).
- `requireAuth`, `requireAdmin`, `AuthenticatedRequest` in `server/auth.ts`.
- `SlidingWindowLimiter`, `reserveQuota`, `commitReservation`, `releaseReservation`, `getEffectiveEntitlements` in `server/quota.ts`.
- `AppStore` dual-engine pattern (`SqliteStore` + `PostgresStore`) and `schema_migrations` in `server/db.ts` + Drizzle schema in `src/db/schema.ts`.
- `PLAN_MATRIX` in `src/shared/plans.ts` and `rejectIfBillingMaintenance` in `server.ts`.
- `apiRequest` in `src/lib/api.ts` and existing Tailwind UI design tokens in `src/App.tsx`.

## 3. Missing Functionality

1. **No OpenAI Provider Adapter**: No server-side OpenAI Responses / Chat Completions integration, maintained model registry, token usage extraction, timeout/cancellation, or structured error/rate-limit classification.
2. **No Credential Management (Platform vs. BYOK)**: No KMS-backed envelope encryption, no `PLATFORM_MANAGED` vs `CUSTOMER_BYOK` credential resolution, no key rotation/revocation/deletion lifecycle, and no tenant/project ownership binding.
3. **No Provider Persistence Tables or Authenticated OpenAI API**: Missing `provider_connections`, `provider_usage_events`, and `provider_configurations` tables and all `/api/providers/openai/*` + `/api/projects/:projectId/providers` endpoints.
4. **No Common AI Provider Gateway**: No provider-independent request contract, circuit breaker, bounded transient retries, compatible-model fallback routing, or strict funding-source isolation.
5. **No OpenAI Commercial Metering Separation**: `PLAN_MATRIX` and `usage_meters` do not yet distinguish platform-funded OpenAI usage quotas from customer-funded BYOK usage or OpenAI project/connection limits.
6. **No Frontend OpenAI Integration Workspace**: No UI for connecting OpenAI, selecting credential mode, configuring models/fallbacks, running playground requests, inspecting separated usage, or exporting OpenAI SDK/env configs.
7. **No OpenAI Customer Support Demonstration**: No public/controlled support demo endpoint (`POST /api/demo/support`) with approved knowledge base, prompt-injection defenses, disclosure, and honest execution metadata.

## 4. Security Gaps to Close

- **Secret Persistence**: Must enforce envelope encryption (AES-256-GCM DEK wrapped by pluggable Cloud KMS / key-versioned KEK) so zero plaintext API keys ever touch SQLite or PostgreSQL.
- **Secret Redaction**: Must add centralized secret redaction for `sk-*` / `Authorization` / `encrypted_secret` in logs and API error responses.
- **Tenant & Project Isolation**: Every BYOK credential and provider configuration must be bound to `(tenant_id, user_id, project_id)` and verified on every read, test, validate, rotate, and delete.
- **Funding-Source Isolation**: `resolveCredential` and the AI Provider Gateway must never silently fall back from `CUSTOMER_BYOK` to `PLATFORM_MANAGED` when a customer key fails, and BYOK traffic must never decrement platform-funded quotas (or vice versa).
- **Prompt Injection & Demo Safety**: Customer support demo must isolate retrieved knowledge and user input with explicit delimiters, enforce strict input/output bounds and rate limits, never access real customer records, and return an honest `503` when `OPENAI_API_KEY` is unconfigured rather than fabricating responses.

## 5. Proposed Additive Database Migrations

Both SQLite (`server/db.ts` migration `002_openai_provider_integration`) and PostgreSQL (`src/db/schema.ts` + `src/db/migrations/002_openai_provider_integration.sql`):

1. `provider_connections`:
   - `id`, `tenant_id`, `user_id`, `project_id`, `provider`, `credential_mode`, `encrypted_secret`, `encryption_key_version`, `key_last4`, `key_fingerprint`, `connection_status`, `last_error_code`, `created_at`, `updated_at`, `last_validated_at`, `revoked_at`.
   - Unique index on active `(tenant_id, project_id, provider, credential_mode)` or upsert per project/provider.
2. `provider_usage_events`:
   - `id`, `tenant_id`, `user_id`, `project_id`, `provider`, `credential_mode`, `model`, `input_tokens`, `output_tokens`, `total_tokens`, `request_status`, `error_code`, `estimated_cost_usd`, `latency_ms`, `request_id`, `fallback_used`, `created_at`.
   - Indexes on `(tenant_id, credential_mode, created_at DESC)` and `(tenant_id, project_id, created_at DESC)`.
3. `provider_configurations`:
   - `id`, `tenant_id`, `user_id`, `project_id`, `name`, `credential_mode`, `primary_provider`, `primary_model`, `fallback_provider`, `fallback_model`, `fallback_enabled`, `max_output_tokens`, `temperature`, `created_at`, `updated_at`.
   - Index on `(tenant_id, project_id)`.
4. Additive quota support: extend `quota_reservations` meter types / `usage_meters` (or dedicated `platform_ai_daily_used` / `platform_ai_monthly_used` tracking) so platform-funded OpenAI requests use atomic reservations completely separate from BYOK accounting.

## 6. Implementation Sequence

1. **Phase 1**: `server/providers/types.ts`, `server/providers/redaction.ts`, `server/providers/openaiModels.ts`, `server/providers/openai.ts`.
2. **Phase 2**: `server/providers/kms.ts` (pluggable GCP Cloud KMS + AES-256-GCM envelope encryption), `server/providers/credentials.ts` (`resolveCredential`, connect/validate/rotate/revoke/delete).
3. **Phase 3**: Additive SQLite + PostgreSQL schemas/migrations + `AppStore` methods + authenticated Express endpoints in `server/providers/routes.ts` mounted in `server.ts`.
4. **Phase 4**: `server/providers/gateway.ts` (common provider interface, circuit breaker, bounded transient retries, compatible-model fallback routing, strict funding-source isolation, usage recording).
5. **Phase 5**: Extend `src/shared/plans.ts` and `server/quota.ts` with OpenAI platform-funded quotas, BYOK permissions, project limits, billing maintenance enforcement, and admin audit logs.
6. **Phase 6**: Frontend `src/components/OpenAIWorkspaceView.tsx` wired into `src/App.tsx` + `src/lib/openaiExporters.ts` covering all 10 required workspace screens/capabilities.
7. **Phase 7**: `server/providers/supportDemo.ts` + `POST /api/demo/support` + Customer Support Demo UI inside the workspace with approved knowledge base, prompt-injection defenses, disclosure, and honest execution record.
8. **Phase 8**: Comprehensive automated test suite (`tests/openai-integration.test.ts`) covering all 18 required security/functional scenarios + support demo tests; full `tsc --noEmit`, `eslint`, `vite build`, and `vitest run` verification.

## 7. Baseline Verification Notes

- `npm run lint` (`tsc --noEmit`): **PASS**
- `npx eslint .`: **PASS**
- `npm run build` (`vite build`): **PASS**
- `npm test` (`vitest run`): 4 test files (28 tests total: 11 PostgreSQL live tests skipped when `SQL_HOST` is unset; `deploy-readiness.test.ts` 6/6 pass; `acceptance.test.ts` 6/6 pass when GCP metadata lookup is disabled via `GCE_METADATA_HOST=127.0.0.1:1`; `iam-sync.test.ts` 4/5 pass locally, with test 5 timing out in non-GCP sandbox without `FIRESTORE_EMULATOR_HOST` because `runVerifyIamSync` probes live Firestore/Auth before checking confirmation flags).
- Existing deployment blockers in `deploy/cloud-run.service.yaml` (left untouched): `PENDING_DEDICATED_CLOUD_RUN_SA@rajibs-mlb-system-svnio.iam.gserviceaccount.com` placeholder and `BILLING_MAINTENANCE_MODE="true"`.
