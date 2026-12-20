# AI Stack Studio — OpenAI Partner Network Technical Evidence

**Product:** AI Stack Studio (by Rajibs)
**Live Production URL:** https://stack.rajibsai.com
**Cloud Run Service:** `ai-stack-studio` (region `asia-southeast1`, revision `ai-stack-studio-00003-cjf`)
**Repository Branch:** `feat/openai-integration` (`kickenad/AI-STACK-STUDIO`, `main` untouched)
**Evidence Date:** 2026-12-20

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

All checks executed on branch `feat/openai-integration` (2026-12-20):

| Check / Suite | Command | Result |
| --- | --- | --- |
| TypeScript Type Check | `npx tsc --noEmit` | **PASS** (0 errors) |
| Production Frontend Build | `npm run build` (`vite build`) | **PASS** (1,697 modules bundled) |
| OpenAI Integration, Security & Gateway Suite (Phases 1–8) | `npx vitest run tests/openai-integration.test.ts` | **PASS** (9/9 test groups covering all 18 security/functional scenarios + Phase 7) |
| Commercial Acceptance Suite | `GOOGLE_APPLICATION_CREDENTIALS=/dev/null npx vitest run tests/acceptance.test.ts` | **PASS** (6/6 tests) |
| Cloud Run Deploy Readiness Suite | `npx vitest run tests/deploy-readiness.test.ts` | **PASS** (6/6 passed, 2 skipped) |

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

## 6. Known Limitations (Honest Disclosure)

1. **Platform-Managed OpenAI API Key Credits:** `POST /api/demo/support` reaches OpenAI's live API on `gpt-4.1-mini`, but the currently configured Secret Manager key (`openai-api-key`) returns HTTP `429 RATE_LIMITED` due to exhausted OpenAI billing credits. Funding that OpenAI account or rotating `openai-api-key` in Secret Manager to a funded key immediately enables live `200` completions with zero code changes.
2. **Live Signed-In BYOK Smoke Test:** Automated integration tests verify the full BYOK connect/validate/test/rotate/revoke lifecycle against the Express app and envelope encryption layer; an interactive signed-in browser smoke test on `https://stack.rajibsai.com` with a funded OpenAI BYOK key should be performed once credits are available.
3. **Branch Status:** All changes remain on `feat/openai-integration` pending explicit owner approval to merge into `main`.

---

## 7. Completion Requirements Report

1. **Implemented:** Phases 0–9 fully implemented across backend (`server/providers/*`, additive migrations `001` & `002`), frontend (all 10 Phase 6 screens + Phase 7 Customer Support Demo in `src/components/OpenAIWorkspaceView.tsx`, `src/App.tsx`, `src/components/StorefrontViews.tsx`), tests, and all 6 Phase 9 documentation files + real screenshots.
2. **Unit Tested:** Passed (`tests/openai-integration.test.ts` adapter, model registry, KMS envelope encryption, redaction, prompt-injection guard, SDK exporters; `tests/deploy-readiness.test.ts`).
3. **Integration Tested:** Passed (`tests/openai-integration.test.ts` full Express + SQLite/AppStore HTTP lifecycle; `tests/acceptance.test.ts` 6/6 commercial acceptance tests).
4. **Security Tested:** Passed (all 18 Phase 8 security & functional scenarios verified in `tests/openai-integration.test.ts`, including cross-tenant 403, AAD tampering rejection, secret redaction, no funding-source switch, concurrent reservations, and prompt-injection defenses).
5. **Production Deployed:** Deployed to Cloud Run service `ai-stack-studio` (`ai-stack-studio-00003-cjf`, `asia-southeast1`) behind https://stack.rajibsai.com with Cloud SQL `ai-stack-studio-pg`, Cloud KMS `byok-credentials-kek`, Secret Manager, and Firebase Auth domain authorization.
6. **Independently Verified:** Verified live over HTTPS (`GET /` 200, `GET /api/health` 200 on Cloud SQL PostgreSQL with 2 migrations, unauthenticated `/api/providers/openai/models` 401), visually verified via 6 headless Chrome screenshots of live https://stack.rajibsai.com on desktop (1440×900) and mobile (390×844). Live `200` completion from OpenAI awaits funded credits on `openai-api-key`.
