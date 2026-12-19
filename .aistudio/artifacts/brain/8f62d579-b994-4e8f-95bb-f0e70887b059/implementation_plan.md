# Phase 5 Preparation & Deployment Readiness Gate — AI Stack Studio

Final preparation specification incorporating all Phase 5 review amendments: immutable audit logging for synthetic tests, safe read-merge-verify Firebase Custom Claims management, separate isolated test vs. dry-run live IAM verification workflows, AST-level Cloud Run manifest validation, non-application PostgreSQL reserve monitoring, forward-only rollback compatibility tests, and honest per-subsystem availability—strictly gated to preparation only with no production cutover actions.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Preparation Only — Production Cutover Prohibited.** Approving this plan authorizes **only** codebase preparation, automated tests, manifest/validator/guard implementation, and dry-run IAM inspection. It will **not** deploy Cloud Run, execute final delta migration, deploy Firestore rules, switch production traffic, remove billing maintenance safeguards, mutate real administrators, or route writes back to SQLite.

- **Immutable Audit Trail**: Synthetic IAM verification records grant/revoke events in `admin_audit_logs` tagged `testGenerated: true` and **never deletes audit rows** during cleanup. Cleanup removes only temporary Firebase Auth/Firestore test artifacts and mutable synthetic test state (preferring isolated test/mock projects for destructive cycles).
- **Safe Custom Claims Read-Merge-Verify**: Custom claim updates read existing `customClaims`, preserve all unrelated claims verbatim, verify resulting claims and Firestore `/admins/{uid}` after every grant/revoke, and enforce PostgreSQL `admin_roles` on every protected route even when a previously issued unexpired ID token retains stale `admin: true` claims after refresh-token revocation.
- **Separated IAM Workflows**:
  - `npm run test:iam-sync`: Deterministic automated tests in an isolated environment with zero production mutations.
  - `npm run verify:iam-sync`: Dedicated service-account verifier requiring explicit target confirmation, **read-only dry-run by default**, refusing real administrator accounts, and requiring separate explicit approval/flags before creating or deleting a synthetic test identity.
- **Structural Cloud Run Manifest Validation**: Real YAML parsing (ignoring comments and unused YAML blocks) enforcing `rajibs-mlb-system-svnio`, `asia-southeast1`, `minScale: 0`, `maxScale: 8`, `PG_POOL_MAX: 5`, `MAX_CLOUD_RUN_INSTANCES: 8`, `PG_APP_CONNECTION_BUDGET: 42`, Cloud SQL instance mount, zero duplicate/conflicting env entries, and strict rejection of missing or placeholder service accounts.

> [!WARNING]
> **Expected Unresolved Blockers Until Owner Action**
> 1. **Dedicated Runtime Service Account Email**: Until supplied by the owner, the deployment manifest holds an explicit non-deployable placeholder/unassigned SA, which the structural validator intentionally flags/rejects as a remaining readiness blocker.
> 2. **Live Firebase Auth Admin Permissions (`identitytoolkit.googleapis.com`)**: Preview probe confirmed Firestore Admin read works (`ai-studio-5b1571d9-bc52-45bf-afde-6d870b6b3ca8`), while Firebase Auth Admin (`listUsers`) failed against `identitytoolkit.googleapis.com` under preview host project `590689483758`. Live `verify:iam-sync` requires the dedicated SA in `rajibs-mlb-system-svnio` with `roles/firebaseauth.admin`, `roles/datastore.user`, and `roles/cloudsql.client`.

---

## 1. PostgreSQL Connection Budget & Reserve Monitoring

### Budget Allocation & Invariants

| Tier | Limit | Policy Enforcement |
| :--- | :---: | :--- |
| PostgreSQL `max_connections` | **50** | Verified live via `SHOW max_connections` |
| `superuser_reserved_connections` | **-3** | Verified live; reserved by PostgreSQL engine |
| **Maintenance & Operations Reserve** | **-5** | Accounts for `cloudsqlagent` (`2` client backends), admin/ops sessions (`AI_STUDIO`), and schema/migration runs |
| **Approved Application Budget** | **42** | Strict invariant (`50 - 3 - 5`); unapproved reductions below `42` are rejected |
| **Enforced Fleet Pool Ceiling** | **40** | `MAX_CLOUD_RUN_INSTANCES (8) × PG_POOL_MAX (5) = 40` (`2` headroom) |

### Client Connections vs. Background Workers & Reserve Alerting

- **Strict Client-Only Counting**: `pg_stat_activity` inspection excludes internal PostgreSQL background workers (`backend_type != 'client backend'`, e.g., `io worker`, `checkpointer`, `background writer`, `walwriter`, `autovacuum launcher`, `logical replication launcher`) from client connection totals.
- **Live Reserve Monitoring**: A dedicated connection-monitor helper classifies `client backend` connections by `application_name`, `usename`, `client_addr`, `state`, and `backend_start`, tracks active application (`ai_studio_app_user`) vs. non-application/operations connections (`cloudsqladmin`, `ai_studio_admin`, migrations), and **alerts whenever non-application client connections exceed the 5-connection maintenance reserve** without silently borrowing from the 42-connection application budget.

---

## 2. Fail-Closed Configuration & Structural Manifest Validation

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  Structural YAML Manifest & Env Validator (Real YAML Parser)               │
│  Rejects: comments/unused blocks, missing/placeholder SA, wrong project    │
│  or region, duplicate/conflicting env vars, missing Cloud SQL mount,       │
│  missing/malformed/non-positive scaling or pool vars, budget != 42,        │
│  manifest <-> env mismatches, fleet capacity > 40, or pool.max mismatch    │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  Server Boot Pool Guard (Zero Silent Defaults in Strict/Production Mode)   │
│  Validates MAX_CLOUD_RUN_INSTANCES, PG_POOL_MAX, PG_APP_CONNECTION_BUDGET  │
│  Verifies actual instantiated pg.Pool options.max === PG_POOL_MAX          │
└────────────────────────────────────────────────────────────────────────────┘
```

### Automated Validation Coverage

- `8 × 5 = 40` (budget `42`): **Pass**
- `9 × 5 = 45` and `8 × 6 = 48`: **Fail**
- Missing or malformed (`""`, `"0"`, `"-1"`, `"abc"`, unapproved budget `< 42`): **Fail**
- Manifest vs. runtime environment mismatch (`maxScale` vs `MAX_CLOUD_RUN_INSTANCES`, `PG_POOL_MAX` mismatch): **Fail**
- Actual `pg.Pool` `options.max` vs. environment `PG_POOL_MAX` mismatch: **Fail**
- Structural YAML rejection: placeholder/missing SA, comment-only or unused-section settings, duplicate/conflicting env vars, wrong project/region, missing Cloud SQL socket configuration: **Fail**

---

## 3. Safe Firebase Custom Claims, Outbox & Separated IAM Workflows

### Claims Merge, Verification & Stale-Token Security

- **Preserve Unrelated Claims**: Before any claim update, fetch existing `customClaims`. Grant merges `{ ...existingClaims, admin: true, adminRole }`; revoke removes administrative claims while preserving all unrelated existing claims (`{ ...unrelatedClaims, admin: false }`), then immediately reads back `getUser(uid).customClaims` and Firestore `/admins/{uid}` to confirm convergence.
- **Stale ID Token Reality**: Refresh-token revocation stops new token minting and fails `verifyIdToken(token, true)` checks, but previously minted unexpired ID tokens can remain cryptographically valid until `exp`. Protected backend routes therefore enforce canonical PostgreSQL `admin_roles (revoked_at IS NULL)` on every request, guaranteeing immediate `403 FORBIDDEN` even for unexpired tokens carrying stale `admin: true` claims.
- **Immutable Audit Preservation**: Synthetic verification tags audit entries `testGenerated: true` and leaves `admin_audit_logs` completely untouched during cleanup.

### Workflow Separation

- **`npm run test:iam-sync`**: Runs isolated automated Vitest coverage testing claim preservation, immutable audit history, out-of-order/latest-version outbox convergence, partial Firebase sync failures (Auth-only / Firestore-only), idempotent repeated grant/revoke, and stale/revoked-token `403` enforcement.
- **`npm run verify:iam-sync`**: Connects to live runtime config in **read-only `--dry-run` mode by default** (verifying SA identity, project config, outbox emptiness, and Auth/Firestore read readiness with zero mutations). Synthetic write/delete lifecycle execution requires explicit `--confirm-project=rajibs-mlb-system-svnio --execute-synthetic-write` approval and rejects any real administrator identity.

---

## 4. Database-Compatible Rollback & Honest Availability

- **Forward-Only Rollback Compatibility**: Schema migrations remain strictly additive and non-destructive; automated tests verify revision `N-1` database reads/writes against revision `N` PostgreSQL schema, preserving active subscriptions, `usage_meters`, `quota_reservations.usage_applied`, and `billing_ledger` integrity without ever routing writes back to stale SQLite.
- **Paddle Replay & Maintenance Availability**: With `BILLING_MAINTENANCE_MODE=true`, billing mutations and `/api/webhooks/paddle` are **intentionally suspended (`HTTP 503 Retry-After: 60`)** while UI, catalog reads, Firebase authentication, and non-billing operations remain available. Cutover recovery reconciles queued webhooks via `(provider, event_id)` idempotency and `reconcilePaddleCutoverWindow`.

---

## 5. Planned Execution Sequence (Upon Approval)

1. Add the declarative standalone Cloud Run service manifest, clean up duplicate lines in `.env.example`, and install `yaml` for strict AST manifest parsing.
2. Harden the PostgreSQL pool initializer (`validatePoolConfig` + effective `pool.options.max` assertion + `classifyPgConnections` reserve monitor) without touching startup lazy-connection behavior.
3. Upgrade custom-claims sync in the auth service to read-merge-verify unrelated claims, preserve immutable `testGenerated` audit records, and verify canonical PostgreSQL authorization under stale ID tokens.
4. Implement the pre-deployment validator CLI, dry-run-default `verify:iam-sync` script, and isolated `test:iam-sync` + budget/YAML/rollback compatibility test suites (`npm run test:iam-sync`, `npm run verify:iam-sync`, `npm run verify:deploy-readiness`, `npm test`, `npm run lint`, `npm run build`).
5. Document the database compatibility, availability matrix, and revision rollback runbook alongside the final Phase 5 blocker report, stopping strictly before any production cutover action.
