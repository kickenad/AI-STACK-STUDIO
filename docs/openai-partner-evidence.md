# AI Stack Studio — OpenAI Partner Network Technical Evidence

**Product:** AI Stack Studio (by Rajibs)
**Live Production URL:** https://stack.rajibsai.com
**Cloud Run Service:** `ai-stack-studio` (region `asia-southeast1`, revision `ai-stack-studio-00003-cjf`)
**Repository State:** `main` merged at `957bdb7` (`kickenad/AI-STACK-STUDIO`); P0 Cut + Amendments A–F hardening on branch `fix/openai-p0-cut` (not yet merged or deployed to Cloud Run)
**Evidence Date:** 2026-12-21

---

## 1. Executive Summary

AI Stack Studio is a live developer platform where teams can connect their own OpenAI API keys (BYOK) with Google Cloud KMS envelope encryption, configure maintained OpenAI models and primary/fallback routing, validate connections server-side, test prompts in an API Playground, track strictly separated Platform-Managed vs. Customer-Owned BYOK usage, export reusable TypeScript/Python/`.env` configurations, and test a public OpenAI-powered Customer Support Demonstration.

---

## 2. Working Production Screenshots (Captured from `https://stack.rajibsai.com`)

### Desktop — Overview with Direct OpenAI Workspace & Support Demo Entry Points
![Overview Desktop](screenshots/01-overview-desktop.png)

### Desktop — OpenAI Workspace (All 10 Phase 6 Screens + Active Credential Mode Strip)
![OpenAI Provider Connections Desktop](screenshots/02-openai-connections-desktop.png)

### Desktop — Screen 4: Maintained OpenAI Model Registry & Parameters
![OpenAI Model Configuration Desktop](screenshots/03-openai-models-desktop.png)

### Desktop — Screen 10: TypeScript / Python / .env Exports (Zero Embedded Keys)
![OpenAI SDK Exports Desktop](screenshots/04-openai-exports-desktop.png)

### Desktop — Phase 7: Public Customer Support Demonstration
![Customer Support Demo Desktop](screenshots/05-support-demo-desktop.png)

### Mobile (390×844) — OpenAI Workspace Responsive Layout
![OpenAI Workspace Mobile](screenshots/06-openai-mobile.png)

---

## 3. Demonstration Instructions

### A. Public Customer Support Demo (No Sign-In Required)
1. Visit https://stack.rajibsai.com/#openai/demo (or click **Support Demo** in the top header or Overview hero).
2. Enter a question about AI Stack Studio's OpenAI BYOK security, failover routing, plans, or SDK exports.
3. Click **Ask Support Assistant**.
4. Observe the AI-generated disclosure banner, approved knowledge sources, answer, and real execution metadata (`provider`, `actualModel`, `credentialMode`, `requestId`, `usage`, `latencyMs`)—or an honest structured upstream error if the platform OpenAI key is out of credits.

### B. Full BYOK Developer Workflow (Sign-In Required)
1. Visit https://stack.rajibsai.com/#openai/connections and click **Sign in with Google**.
2. Open **Screen 2 — Connect OpenAI**, enter a project ID and an OpenAI project API key (`sk-proj-...`), and click **Validate & Encrypt Key**.
3. Verify the key is cleared from the input and only masked metadata (`sk-...****xxxx`), fingerprint, and Cloud KMS key version appear on **Screen 1 — Provider Connections**.
4. Run **Screen 5 — Validation** and **Screen 6 — API Playground**, configure fallback on **Screen 7 — Primary / Fallback**, verify separated ledgers on **Screen 8 — Usage Dashboard**, and copy zero-secret code from **Screen 10 — SDK & .env Exports**.

---

## 4. Automated Verification & Test Results

All checks executed on branch `fix/openai-p0-cut` (2026-12-21, pre-merge blocker remediation commit off `0889856`; model registry last refreshed `2026-12-20` against OpenAI Models, Pricing & Deprecations docs):

| Check / Suite | Command | Result |
| --- | --- | --- |
| TypeScript Type Check | `npx tsc --noEmit` | **PASS** (0 errors) |
| Production Frontend Build | `npm run build` (`vite build`) | **PASS** (1,697 modules bundled) |
| OpenAI Integration, Security & Gateway Suite (Phases 1–8 + Final Gate Suites 1–9) | `npx vitest run tests/openai-integration.test.ts` | **PASS** (18/18 tests passed, 0 failed, 0 skipped) |
| Commercial Acceptance Suite | `GOOGLE_APPLICATION_CREDENTIALS=/dev/null npx vitest run tests/acceptance.test.ts` | **PASS** (6/6 tests passed; 2 background Firestore ADC unhandled-rejection warnings when running offline without GCP credentials) |
| Cloud Run Deploy Readiness & Evidence Accuracy Suite (Final Gate Suites 9–10) | `npx vitest run tests/deploy-readiness.test.ts` | **PASS** (8 passed, 2 live-Postgres skipped, 0 failed) |

### 18 Security & Functional Scenarios Covered in `tests/openai-integration.test.ts`
1. Valid OpenAI BYOK connection, model registry, validation & encrypted persistence
2. Invalid API key rejection without secret leakage
3. Expired / revoked API key rejection without secret leakage
4. BYOK tenant isolation (HTTP 403 cross-tenant rejection)
5. Cross-project authorization rejection
6. Encrypted credential persistence (ciphertext verified not to contain plaintext key; AAD tampering rejected)
7. Credential rotation & revocation/deletion
8. Secret redaction in errors and responses
9. Platform-key daily request & monthly USD budget enforcement
10. Strict BYOK vs. Platform-Managed usage separation
11. Model incompatibility rejection
12. HTTP 429 rate-limit handling with `Retry-After`
13. Provider timeout handling via `AbortController`
14. Fallback routing & circuit breaker activation
15. No unauthorized funding-source switch (`CUSTOMER_BYOK` never falls back to `PLATFORM_MANAGED`)
16. Billing maintenance mode (`503 BILLING_MAINTENANCE`)
17. Concurrent atomic platform quota reservations
18. Subscription entitlement enforcement (Free/Pro/Team project & config limits) + Phase 7 Customer Support Demo & SDK exports

---

## 5. Live Production Deployment Status

- **Domain:** https://stack.rajibsai.com (HTTPS via Google-managed Cloud Run TLS certificate behind Cloudflare proxy)
- **Cloud Run Service:** `ai-stack-studio` in `asia-southeast1` (revision `ai-stack-studio-00003-cjf`, `BILLING_MAINTENANCE_MODE="false"`)
- **Database:** Cloud SQL PostgreSQL 16 (`ai-stack-studio-pg`), private Unix socket, migrations `001_base_schema` & `002_openai_provider_integration` applied (16 tables, `integrityOk: true`)
- **KMS:** Google Cloud KMS `byok-credentials-kek` (`asia-southeast1`) configured via `GCP_KMS_KEY_NAME`
- **Firebase Auth:** `stack.rajibsai.com` authorized in Firebase Authentication
- **Live HTTP Verification:**
  - `GET https://stack.rajibsai.com/` → `200 OK`
  - `GET https://stack.rajibsai.com/api/health` → `200 OK` (`cloudsql_postgresql`, `migrationCount: 2`, `catalogCount: 15`, `production`)
  - `GET https://stack.rajibsai.com/api/providers/openai/models` (unauthenticated) → `401 UNAUTHENTICATED`

---

## 6. Known Limitations & Pending Owner-Gated Evidence

1. **Live Production `200` Support Demo Completion — PENDING:** The currently deployed Cloud Run revision (`ai-stack-studio-00003-cjf`) still runs pre-P0-cut code and Secret Manager `openai-api-key` returns HTTP `429 RATE_LIMITED` due to exhausted OpenAI billing credits.
   - **Live Support Demo Request ID:** _PENDING — fund `openai-api-key`, provision Cloudflare Turnstile widget (currently 0 widgets in Cloudflare account) and `cloudflare-origin-verify-secret` in Secret Manager + Cloudflare edge header rule, and deploy `fix/openai-p0-cut` to `ai-stack-studio`._
2. **Live Signed-In BYOK End-to-End Smoke Test — PENDING:** Automated tests verify the full BYOK connect/validate/test/rotate/revoke lifecycle and P0-3/Amendment D inconclusive error handling locally; interactive signed-in production verification on `https://stack.rajibsai.com` awaits owner-funded credits and deployment of `fix/openai-p0-cut`.
   - **Live Signed-In BYOK Request ID:** _PENDING — capture after owner-approved deployment of `fix/openai-p0-cut`._
3. **Model Registry Refresh:** Last verified refresh against official OpenAI Models, Pricing, and Deprecations docs was **2026-12-20** (`OPENAI_MODEL_REGISTRY_LAST_REFRESHED = '2026-12-20'`). Shut-down `gpt-4.1-nano` and `o4-mini` (Oct 23, 2026) and deprecated `gpt-4.1-mini`/`gpt-4o-mini` (Jan 14, 2027) are marked accordingly and excluded from active GA defaults/UI options; active defaults are `gpt-6-luna` and `gpt-6.1-terra`.
4. **Branch & Deployment Status:** `main` is at `957bdb7`. All P0 Cut + Amendments A–F fixes live on `fix/openai-p0-cut` awaiting owner review, Turnstile setup, OpenAI key funding, and explicit deployment/merge approval.

---

## 7. Completion Requirements Report (Updated for P0 Cut + Amendments A–F)

1. **Implemented:** Phases 0–9 plus P0 Cut + Amendments A–F on `fix/openai-p0-cut`:
   - **P0-3 + Amendment D:** `inconclusive` validation state for `429`/`5xx`/`TIMEOUT`/network errors and `403` permission restrictions (preserving stored `connection_status`), dedicated re-validation decrypt path for `invalid` keys while keeping generation gated, and UI retry banner.
   - **Amendment A:** Model lifecycle verification via `GET /v1/models` (`evaluateModelLifecycle` / `verifyProjectModelLifecycle`), active defaults (`gpt-6-luna` / `gpt-6.1-terra`), and CI rejection of deprecated/shut-down demo models.
   - **P0-1 + Amendments B & C + Final Gate Rules 2–7:** Server-pinned active demo models (`gpt-6-luna` / `gpt-6.1-terra`) with missing-deprecation-metadata guard and earlier-date precedence, atomic global UTC daily demo budget in PostgreSQL/SQLite (`OPENAI_DEMO_DAILY_REQUEST_LIMIT=200`, `OPENAI_DEMO_DAILY_USD_LIMIT=1.00`, `OPENAI_DEMO_MAX_OUTPUT_TOKENS=320`) with bounded demo execution (`DEMO_MAX_EXECUTION_MS=25s` strictly shorter than `DEMO_RESERVATION_TTL_MS=90s`), fail-closed verification & conservative timeout retention, fail-closed Cloudflare ingress verification (requiring `CLOUDFLARE_ORIGIN_VERIFY_SECRET` via Secret Manager `secretKeyRef` + `X-Origin-Verify` + `CF-Connecting-IP` + `trust proxy: false`), server-side Turnstile verification with hostname, strict action, `challenge_ts` expiry, replay cache & fail-closed behavior, and bounded `SlidingWindowLimiter`.
   - **P0-2 + Amendments E & F:** `BILLING_MAINTENANCE_MODE: "true"` preserved in `deploy/cloud-run.service.yaml`, demo endpoint decoupled via `OPENAI_DEMO_ENABLED`, CI manifest validator enforcing preparation vs. authorized post-cutover billing maintenance rules, and evidence docs synced with actual Git state.
2. **Unit & Integration Tested:** Passed on `fix/openai-p0-cut` — `npx tsc --noEmit` (0 errors), `npm run build` (pass), `npx tsx scripts/validate-cloud-run-manifest.ts` (pass), `tests/openai-integration.test.ts` (18/18 passed), `tests/deploy-readiness.test.ts` (8 passed, 2 live-Postgres skipped), `tests/acceptance.test.ts` (6/6 passed with `GOOGLE_APPLICATION_CREDENTIALS=/dev/null`).
3. **Security Tested:** Passed — all 18 original Phase 8 scenarios plus P0-3/Amendment D (`403` permission restriction, `429`/`503`/`TIMEOUT`/network), Amendment A (active/deprecated/shut-down/unavailable models), Amendment B (atomic daily request & USD caps, conservative timeout retention), Amendment C (Turnstile replay/hostname/fail-closed, spoofed Cloudflare IP rejection, bounded limiter), and Amendment E (manifest billing maintenance guard).
4. **Production Deployed:** Live `ai-stack-studio` (`rev ai-stack-studio-00003-cjf`) serves commit `a5dc1f2` at https://stack.rajibsai.com. `fix/openai-p0-cut` has NOT been deployed yet (awaiting owner approval).
5. **Independently Verified:** Live `GET /` (200), `GET /api/health` (200 on Cloud SQL PostgreSQL), unauthenticated `/api/providers/openai/models` (401), and 6 live screenshots verified on rev `00003-cjf`. Live `200` OpenAI demo and signed-in BYOK request IDs remain **pending** owner funding + approved deployment of `fix/openai-p0-cut`.
