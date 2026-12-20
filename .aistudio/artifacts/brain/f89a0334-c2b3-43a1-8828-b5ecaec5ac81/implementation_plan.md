# AI Stack Studio — Repository Audit, Technical Gap Report & Final Implementation Specification

**Discover. Configure. Test. Monitor. Export.**
This document serves as the complete pre-build audit, gap analysis, and architectural blueprint for AI Stack Studio. No source files have been modified; implementation begins only after your approval.

---

## 1. Repository Audit & Implementation Inventory

Inspection of the current workspace reveals a clean Vite + React 19 + Tailwind CSS v4 starter scaffold with Express and TypeScript dependencies pre-installed, but no application logic, backend server, database, or Firebase configuration yet.

### Current Stack Inspection
- **Frontend**: Blank React 19 entry (`src/App.tsx` renders an empty `<div></div>`), Tailwind CSS v4 (`src/index.css` with `@import "tailwindcss";`), default placeholder `index.html`, `lucide-react` and `motion` installed.
- **Backend**: No `server.ts` or API routes exist yet (`express` and `tsx` are installed in `package.json`, while `"dev"` currently launches bare `vite --port=3000 --host=0.0.0.0`).
- **Database & Firebase**: No SQLite database, no `firebase-applet-config.json`, no `firebase-blueprint.json`, and no `firestore.rules`.
- **Runtime**: Node.js `v22.23.5`, npm `10.9.9`.

### Feature & Architecture Inventory

| Category | Item | Status | Notes & Action |
| :--- | :--- | :--- | :--- |
| **Build & Bundling** | Vite 8 + React 19 + Tailwind v4 + `copy-unbundled-src-assets` plugin | **Implemented** | **Preserve** `vite.config.ts` (`DISABLE_HMR` guard, `@/` alias, asset copy plugin) and `tsconfig.json`. |
| **SDK Foundation** | `@google/genai` (`^2.4.0`), `express`, `dotenv`, `tsx` | **Partial** | **Upgrade** `@google/genai` to `>= 3.8.0` (required for `v1beta` `ImageTask.SVG_LAYERING`); add `better-sqlite3`, `firebase`, `firebase-admin`, `dompurify`, `vitest`. |
| **Server & Commercial API** | Express full-stack server (`tsx server.ts`), auth, billing, probes | **Missing** | Build full Express backend mounting `vite.middlewares` in dev and serving `dist/` in production; add `"start"` script. |
| **Database & Sync** | SQLite commercial store + Firebase Auth & Firestore | **Missing** | Provision Firebase; create SQLite WAL store with forward-only migrations and Eight Pillars `firestore.rules`. |
| **Application Identity** | `metadata.json` (`name`/`description`) & `index.html` SEO meta | **Conflict / Stub** | Set `"name": "AI Stack Studio"` and matching `<title>` / OpenGraph tags on first build turn. |
| **Product Surfaces** | Storefront, Provider Intelligence, Stack Builder, Cost Lab, Layer Studio, Team, Billing, Admin | **Missing** | Implement across the dependency-aware sequence below. |

---

## 2. Resolution of the Five Remaining Technical Concerns

### 1. SQLite Persistent Storage & Deployment Compatibility
- **Persistence Strategy**: Express stores commercial data (subscriptions, webhook events, billing ledger, atomic quota reservations, usage meters, RBAC admin roles, audit logs, probe history, support tickets) in SQLite (`better-sqlite3` with `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA foreign_keys = ON`) at `process.env.DATABASE_PATH` (default `./data/studio.db`).
- **Container & Cloud Run Compatibility**: In containerized deployments, local container disk is ephemeral across revision restarts unless backed by a persistent volume mount (e.g., GCS FUSE / NFS mount or single-instance persistent disk). On startup, `/api/health` and the Admin Console detect whether `DATABASE_PATH` resides on a mounted persistent path (or `ALLOW_EPHEMERAL_SQLITE=true` in preview/dev) and surface an explicit `storageMode` warning if `BILLING_ENV=production` is ever booted without persistent volume configuration.
- **Non-Destructive Migrations**: Forward-only numbered SQL migrations tracked in `schema_migrations` run inside `db.transaction()` at boot. Destructive `DROP TABLE` / `TRUNCATE` statements are strictly prohibited.

### 2. Atomic Usage Metering & Quota Reservations
- **Two-Phase Reserve -> Commit / Release Protocol** (eliminates TOCTOU race conditions under concurrent requests):
  1. **Reserve (`BEGIN IMMEDIATE`)**: Inside a single immediate SQLite transaction, compute current plan limit + `used` + active unexpired `reserved` units and check `active_jobs < max_concurrent`. If eligible, insert a `quota_reservations` row (`id`, `uid`, `meter_key`, `units`, `status='reserved'`, `expires_at`) and increment `active_jobs`. Otherwise roll back and return `402 Payment Required` or `429 Too Many Requests` with `Retry-After`.
  2. **Execute**: Perform the Nano Banana 3 call or outbound provider probe.
  3. **Commit or Release**: On upstream success, atomically flip `status='committed'` and increment `usage_meters.used` while decrementing `active_jobs`. On upstream error/timeout, flip `status='released'` and decrement `active_jobs` so users never lose credits on failed requests. Expired reservations (`expires_at < now`) are reclaimed automatically inside every reserve transaction.

### 3. DNS Rebinding Protection at the Actual Outbound Connection
- Pre-flight DNS checks alone are vulnerable to TTL=0 DNS rebinding between lookup and socket connect.
- **Socket-Level Guard (`https.Agent` `lookup` hook)**:
  - Outbound probes **only** accept `providerId` keys resolved server-side against the curated HTTPS provider allowlist (never arbitrary user URLs).
  - A custom `https.Agent` wraps `dns.lookup(hostname, options, callback)` directly inside `https.request` so the **exact IP address handed to `net.Socket.connect()`** is validated immediately before TCP connection:
    - Reject IPv4 loopback (`127.0.0.0/8`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local / cloud metadata (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`), and multicast/reserved ranges.
    - Reject IPv6 loopback (`::1`), link-local (`fe80::/10`), unique local (`fc00::/7`), and IPv4-mapped IPv6 (`::ffff:...`) resolving to any blocked IPv4 range.
  - Enforce HTTPS-only (`port: 443`, `rejectUnauthorized: true`), disable redirects (`3xx` treated as blocked/non-200—never auto-followed), enforce `5,000ms` (`probe`) / `12,000ms` (`failover`) timeouts, and destroy responses exceeding `64KB`. Optional user test API keys remain strictly in request memory and are never persisted or logged.

### 4. Complete Account Deletion & Subscription Lifecycle
- **Subscription Lifecycle State Machine**:
  - `free` -> `trialing` / `active` -> `past_due` (3-day grace period via `gracePeriodEndsAt`) -> `canceled` (retains paid access until `currentPeriodEnd` when `cancelAtPeriodEnd = true`, then transitions automatically to `expired` -> `free`) or `revoked` (immediate downgrade on chargeback).
  - Read-time and scheduled expiry checks automatically downgrade lapsed `cancelAtPeriodEnd` or expired `past_due` accounts even if a webhook is delayed.
- **Account Deletion Choreography (`DELETE /api/account`)**:
  1. Require verified Firebase ID Token (`auth_time` within 15 minutes + explicit confirmation string).
  2. If an active **live** Paddle subscription exists (`mode = 'live'` and `status IN ('active','trialing','past_due')`), cancel it immediately via Paddle API **before** deleting local account rows; abort with an actionable error if live remote cancellation fails so users are never billed after deletion.
  3. Anonymize financial ledger rows (`uid = 'deleted_' + sha256(uid)`) if accounting retention applies, and delete `subscriptions`, `usage_meters`, `quota_reservations`, `support_tickets`, and `admin_roles` rows in a single SQLite transaction.
  4. Client deletes owned Firestore collections (`users/{uid}/stacks/*`, `versions/*`, `diagrams/*`, `users/{uid}`, and `workspaces/{id}/members/{uid}`), then signs out.

### 5. Provider Data Verification & Source Attribution
- Every catalog record includes explicit attribution and honest health semantics:
  - `sourceAttribution`: `"RitOnchain/awesome-free-ai-apis"` + link to the provider's official documentation.
  - `verificationMethod`: `"http_models_endpoint"` (probed `/models` or health route), `"http_gateway_ping"` (HTTPS endpoint reachability only), or `"catalog_curated"` (manual/docs-verified metadata without unauthenticated endpoint).
  - **Honest Status Distinction**: UI strictly separates **Gateway Reachability** (`200 OK` / `401 Auth Required` / `429 Rate Limited` / `Timeout`) from **Model Execution Availability** (`Verified via Test Key` vs. `Endpoint Only — Requires API Key to Test Inference`). Never claim live monitoring for unprobed catalog entries.

---

## 3. Dependency-Aware Implementation Sequence

```
[Phase A: Provisioning & Packages]
  • Firebase Setup (Auth + Firestore) & Paid Gemini Key UI
  • Upgrade @google/genai >= 3.8.0; install better-sqlite3, firebase, firebase-admin, dompurify, vitest
        │
        ▼
[Phase B: Data Schema, Migrations & Rules]
  • SQLite WAL connection + numbered migrations (schema_migrations)
  • firebase-blueprint.json + Eight Pillars firestore.rules + ESLint zero-error validation + DeployRules
        │
        ▼
[Phase C: Server Auth, Entitlements, Billing & Security Core]
  • verifyIdToken() middleware + server-controlled RBAC (BOOTSTRAP_ADMIN_EMAIL + admin_audit_logs)
  • Atomic two-phase quota reservation engine + sliding-window concurrency limiter
  • Paddle webhook handler (HMAC-SHA256 + idempotency + chargebacks/refunds) + strict Sandbox mode isolation
  • DNS-rebinding-safe https.Agent probe runner + Nano Banana 3 v1beta SVG/Image endpoints + /api/health
        │
        ▼
[Phase D: Domain Services & Workspace Frontend]
  • Attributed awesome-free-ai-apis catalog + automated catalog verifier
  • Public Storefront (Landing, Pricing Mo/Yr, Docs, Changelog, Status, Legal/Support)
  • Workspace Console (Provider Intelligence & Health, Stack Builder & Failover Lab, Cost Calculator,
    Stack Version Control, DOMPurify SVG Layer Studio, Team Workspaces, Billing & GDPR Export/Delete, Admin)
        │
        ▼
[Phase E: Automated Acceptance Suite & Build Verification]
  • Vitest integration/security tests (all workflows) + TypeScript lint + production Vite build check
```

---

## 4. Automated Acceptance Tests

| Domain | Automated Acceptance Test Cases |
| :--- | :--- |
| **SQLite & Migrations** | Boot migrations run idempotently twice with zero errors; inserting subscriptions/meters survives closing and reopening the SQLite connection. |
| **Atomic Quota & Concurrency** | Firing 10 parallel requests against a quota with 2 remaining credits commits exactly 2 reservations and rejects 8 with `402`/`429`; failed upstream calls release reservations back to `0` net burn. |
| **Billing & Webhook Reliability** | Valid signed `subscription.activated` upgrades tier; replaying identical `event_id` returns `200 (idempotent)` with 1 ledger row; bad signature returns `401`; `past_due` preserves grace access; `adjustment.created` (chargeback) revokes access immediately; `mode='sandbox'` records are denied when `BILLING_ENV=production`. |
| **Admin RBAC & Audit Logs** | Non-admin token on `/api/admin/*` returns `403`; bootstrap fails if `admin_roles` already has an active `super_admin`; plan overrides and support updates emit immutable `admin_audit_logs` rows with before/after JSON. |
| **SSRF & DNS Rebinding** | Custom `https.Agent` lookup validator rejects `127.0.0.1`, `10.0.0.5`, `169.254.169.254`, `::1`, and `::ffff:127.0.0.1` before socket connection; non-allowlisted `providerId` returns `400`; `3xx` redirects are not followed; test API keys never appear in logs or DB. |
| **SVG Sanitization & Rules** | `DOMPurify` strips `<script>`, `<foreignObject>`, and `onload` payloads from synthetic SVG inputs; Firestore rules reject unauthenticated writes, cross-user reads, and shadow-field injection. |
| **Account Lifecycle** | `GET /api/account/export` returns complete JSON archive; `DELETE /api/account` cancels active sandbox/test subscription state and removes user rows cleanly; `GET /api/health` verifies SQLite + runtime checks. |

---

## 5. Environment Variables & External Provisioning

### Required External Provisioning (Triggered Before Coding)
1. **Firebase Project**: Provisioned via AI Studio Firebase Setup (Google Sign-In + Firestore Enterprise Database + deployed `firestore.rules`).
2. **Billing-Enabled Gemini API Key**: Selected via AI Studio Paid Model Flow (`GEMINI_API_KEY`) for Nano Banana 3 `v1beta` layered SVG and transparent cutout generation.
3. **Paddle Billing Account** *(Optional for Sandbox Preview; Required for Live Payments)*: Merchant approval, Webhook endpoint pointing to `${APP_URL}/api/webhooks/paddle`, and price IDs for Pro/Team Monthly & Annual plans.

### Environment Variables (`.env.example` / Server Secrets)
- `GEMINI_API_KEY` *(Required)*: Server-only Gemini SDK key.
- `APP_URL` *(Required)*: Public base URL for links and billing return URLs.
- `DATABASE_PATH` *(Optional, default `./data/studio.db`)*: SQLite file path (point to mounted volume in production).
- `BILLING_ENV` *(Optional, default `sandbox`)*: `"sandbox"` or `"production"`—strictly isolates sandbox checkout records from live production entitlements.
- `ALLOW_EPHEMERAL_SQLITE` *(Optional, default `true` in dev)*: Explicit safety flag when running without a mounted disk.
- `BOOTSTRAP_ADMIN_EMAIL` *(Optional)*: Verified email permitted to execute the one-time `super_admin` bootstrap when `admin_roles` is empty.
- `PADDLE_API_KEY` *(Required for live billing)*: Server-only Paddle Billing API key.
- `PADDLE_WEBHOOK_SECRET` *(Required for live webhooks)*: HMAC-SHA256 webhook verification secret.
- `PADDLE_ENV` *(Optional, default `sandbox`)*: `"sandbox"` or `"production"`.

---

## 6. Deployment Architecture & Backup Restoration Procedure

- **Deployment Architecture**: Single unified Node.js full-stack service (`npm run build` compiles the Vite React SPA into `dist/`, and `"start": "tsx server.ts"` or compiled server serves static assets + Express `/api/*` routes on port `3000`). In production with live billing, attach a persistent volume to `DATABASE_PATH` and run a single writer replica (or migrate to managed Cloud SQL PostgreSQL before scaling horizontally beyond 1 Express instance).
- **Backup & Restoration Procedure**:
  1. **Hot Online Backup**: Admin Console (`POST /api/admin/backup`) executes SQLite's native online `db.backup()` API to create a transactionally consistent snapshot (`studio-backup-YYYYMMDD-HHMMSS.db`) without locking active readers, streaming it for off-host archival.
  2. **Restoration Drill**: Stop Express writes, copy the verified backup snapshot over `DATABASE_PATH` (removing stale `-wal` and `-shm` sidecar files from the replaced DB), restart Express (which runs idempotent `schema_migrations` verification), confirm `PRAGMA integrity_check` returns `ok`, and validate `/api/health`.
