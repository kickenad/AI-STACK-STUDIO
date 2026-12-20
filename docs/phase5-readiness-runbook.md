# AI Stack Studio — Phase 5 Deployment Readiness Runbook

> **Boundary Notice:** Phase 5 Preparation Only. No Cloud Run deployment, final delta migration, production `firestore.rules` deployment, traffic cutover, billing safeguard removal, or real administrator mutation has been executed.

## 1. Confirmed Target Architecture & Unresolved Blockers

- **Target GCP Project:** `rajibs-mlb-system-svnio`
- **Target Region:** `asia-southeast1`
- **Cloud SQL Instance:** `rajibs-mlb-system-svnio:asia-southeast1:ai-stack-studio-pg` (POSTGRES_18, ENTERPRISE, `db-g1-small`, zonal, public IP with zero authorized networks, `ssl-mode=ENCRYPTED_ONLY`, flag `max_connections=50`, daily backup 20:00 UTC). Database `ai_stack_studio`, user `ai_stack_app`, password in Secret Manager `ai-stack-studio-db-password` (mounted as `SQL_PASSWORD`). Replaces the stopped Developer-edition `ai-studio-5b1571d9`.
- **Firestore Database:** `ai-studio-5b1571d9-bc52-45bf-afde-6d870b6b3ca8`
- **Declarative Manifest:** `deploy/cloud-run.service.yaml` (`minScale: "0"`, `maxScale: "8"`, `PG_POOL_MAX: "5"`, `MAX_CLOUD_RUN_INSTANCES: "8"`, `PG_APP_CONNECTION_BUDGET: "42"`)

### Remaining Owner Blockers Prior to Cutover
1. **Dedicated Cloud Run Service Account Email:** `deploy/cloud-run.service.yaml` retains `PENDING_DEDICATED_CLOUD_RUN_SA@rajibs-mlb-system-svnio.iam.gserviceaccount.com`. Supply the real dedicated runtime SA email and re-run `npm run verify:deploy-readiness`.
2. **Runtime SA Permissions & Firebase Auth API Attribution:** Grant the dedicated Cloud Run SA `roles/firebaseauth.admin`, `roles/datastore.user`, and `roles/cloudsql.client` in `rajibs-mlb-system-svnio`, ensure `identitytoolkit.googleapis.com` is enabled/billed in `rajibs-mlb-system-svnio`, and run `npm run verify:iam-sync` under that runtime identity.

---

## 2. PostgreSQL Connection Budget & Out-of-Band Reserve Monitoring

| Tier | Connections | Notes |
| --- | :---: | --- |
| PostgreSQL `max_connections` | **50** | Verified live via `SHOW max_connections` |
| `superuser_reserved_connections` | **-3** | Engine superuser reserve |
| Maintenance & Operations Reserve | **-5** | Reserved for `cloudsqlagent` (`2` client backends), admin/ops (`AI_STUDIO`), and schema migrations |
| Approved Application Budget | **42** | Strict invariant (`50 - 3 - 5`); unapproved reductions fail closed |
| Enforced Fleet Pool Maximum | **40** | `MAX_CLOUD_RUN_INSTANCES (8) × PG_POOL_MAX (5) = 40` (`2` headroom) |

- **Background Workers Excluded:** `pg_stat_activity` classification filters on `backend_type = 'client backend'`, excluding internal background workers (`io worker`, `checkpointer`, `background writer`, `walwriter`, `autovacuum launcher`, `logical replication launcher`).
- **Out-of-Band Check:** Run `npm run verify:pg-reserve` outside HTTP request paths. It executes a bounded `BEGIN READ ONLY` + `SET LOCAL statement_timeout = '3000ms'` query with `LIMIT 200` and alerts (`NON_APP_RESERVE_EXCEEDED`) if non-application client connections exceed `5`.

---

## 3. Pre-Deploy Validation & Separated IAM Workflows

- **Isolated IAM & Claims Sync Tests (No Production Mutations):**
  ```bash
  npm run test:iam-sync
  ```
  Verifies unrelated custom-claim preservation, complete `admin` + `adminRole` removal on revocation, per-user FIFO RMW serialization, version-aware outbox rejection of stale events, `testGenerated: true` audit immutability, partial Firebase sync recovery, and immediate `403` enforcement under stale unexpired ID tokens.
- **Live IAM Dry-Run Verifier (Read-Only Default):**
  ```bash
  npm run verify:iam-sync
  ```
  Live synthetic write lifecycle (`--execute-synthetic-write`) is strictly gated behind `--confirm-project=rajibs-mlb-system-svnio` AND (`--confirm-production-iam-mutation` or `CONFIRM_SYNTHETIC_IAM_WRITE=YES_I_APPROVE_SYNTHETIC_IAM`), and refuses `natalierajib@gmail.com` or any active production administrator.
- **Structural Cloud Run Manifest & Pool Budget Gate:**
  ```bash
  npm run verify:deploy-readiness
  ```

---

## 4. Per-Subsystem Deployment Availability Matrix

| Subsystem | Status During `BILLING_MAINTENANCE_MODE=true` | Behavior |
| --- | --- | --- |
| UI Shell & Provider Catalog (`/`, `/api/catalog/providers`) | **Available (`200 OK`)** | Full catalog & config exports remain accessible |
| Health Diagnostics (`/api/health`) | **Available (`200 OK`)** | Reports live PostgreSQL storage integrity |
| Firebase Auth & Canonical RBAC | **Available (`200 / 403`)** | Enforces PostgreSQL `admin_roles` state |
| Billing Mutations (`/api/billing/checkout`, `/cancel`, `/reconcile`) | **Intentionally Suspended (`503`)** | Returns `Retry-After: 60` (`BILLING_MAINTENANCE_MODE`) |
| Paddle Webhook Ingestion (`/api/webhooks/paddle`) | **Intentionally Suspended (`503`)** | Returns `Retry-After: 60` so Paddle safely queues & retries |

---

## 5. Forward-Only Database Compatibility & Rollback Procedure

1. Schema changes remain strictly additive with safe SQL defaults (`admin_roles.role_version DEFAULT 1`, `admin_roles.claim_synced_role_version DEFAULT 0`) so revision `N-1` queries/writes continue functioning cleanly against revision `N` Cloud SQL schema.
2. Application traffic rollback uses Cloud Run traffic shifting (`gcloud run services update-traffic <service> --to-revisions <N-1>=100 --region=asia-southeast1 --project=rajibs-mlb-system-svnio`).
3. **Never route writes back to SQLite** after Cloud SQL activation; SQLite remains frozen as the read-only pre-cutover archive.
4. Once traffic stabilizes, replay any webhooks queued during `BILLING_MAINTENANCE_MODE=true` using `reconcilePaddleCutoverWindow`, relying on `(provider, event_id)` and ledger `(reference_id, event_type)` uniqueness to guarantee zero double-crediting.
