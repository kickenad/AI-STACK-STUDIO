import 'dotenv/config';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  getAdminAuthInstance,
  getAdminFirestoreInstance,
  getFirebaseProjectId,
  syncAdminClaimsForUser,
  type ClaimSyncOutcome
} from '../server/auth.ts';
import { PostgresStore, type AdminRoleRow } from '../server/store.ts';
import { createPool, isPostgresConfigured } from '../src/db/index.ts';

export const PROTECTED_REAL_ADMIN_EMAILS = new Set(['natalierajib@gmail.com']);
export const REQUIRED_WRITE_APPROVAL_TOKEN = 'YES_I_APPROVE_SYNTHETIC_IAM';

export interface VerifyIamSyncOptions {
  executeSyntheticWrite?: boolean;
  confirmProject?: string;
  confirmProductionMutationFlag?: boolean;
  approvalToken?: string;
  targetEmail?: string;
  targetUid?: string;
}

export interface VerifyIamSyncReport {
  mode: 'dry_run' | 'synthetic_write';
  projectId: string | null;
  runtimeServiceAccount: string;
  mutationsExecuted: number;
  outboxPendingOrFailedCount: number;
  firestoreAdminReadOk: boolean;
  firestoreAdminReadError?: string;
  firebaseAuthReadOk: boolean;
  firebaseAuthReadError?: string;
  syntheticLifecycle?: {
    uid: string;
    email: string;
    grantSync: ClaimSyncOutcome;
    revokeSync: ClaimSyncOutcome;
    claimsAfterGrant: Record<string, unknown>;
    claimsAfterRevoke: Record<string, unknown>;
    auditRecordsPreserved: number;
    cleanupCompleted: boolean;
  };
  ok: boolean;
  blockers: string[];
}

async function detectMetadataServiceAccount(): Promise<string> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const resp = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal
      }
    );
    clearTimeout(timer);
    if (!resp.ok) return 'unavailable';
    return (await resp.text()).trim();
  } catch {
    return 'local_or_unavailable';
  }
}

export async function assertSafeSyntheticIdentityTarget(params: {
  email: string;
  uid: string;
  activeAdmins: AdminRoleRow[];
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase();
  if (PROTECTED_REAL_ADMIN_EMAILS.has(normalizedEmail)) {
    throw new Error(`FORBIDDEN_REAL_ADMIN: Refusing to mutate protected administrator "${normalizedEmail}".`);
  }
  for (const row of params.activeAdmins) {
    if (row.uid === params.uid || row.email.trim().toLowerCase() === normalizedEmail) {
      throw new Error(`FORBIDDEN_EXISTING_ADMIN: Refusing to mutate existing admin "${row.uid}" (${row.email}).`);
    }
  }
  if (!params.uid.startsWith('iam-sync-test-') || !normalizedEmail.startsWith('iam-sync-test-')) {
    throw new Error(
      'INVALID_SYNTHETIC_IDENTITY: Synthetic IAM verification requires "iam-sync-test-" prefix on uid and email.'
    );
  }
}

export async function runVerifyIamSync(options: VerifyIamSyncOptions = {}): Promise<VerifyIamSyncReport> {
  const projectId = getFirebaseProjectId();
  const executeWrite = Boolean(options.executeSyntheticWrite);

  // Safeguard 6 (fail-fast): Check mutation confirmation gates before any GCP/Firebase network calls
  if (executeWrite) {
    if (!options.confirmProject || options.confirmProject !== projectId) {
      throw new Error(
        `GATE_REJECTED_PROJECT_CONFIRMATION: Pass --confirm-project=${projectId ?? '<projectId>'} to authorize synthetic write verification.`
      );
    }
    const hasExplicitApproval =
      options.confirmProductionMutationFlag === true ||
      options.approvalToken === REQUIRED_WRITE_APPROVAL_TOKEN;
    if (!hasExplicitApproval) {
      throw new Error(
        `GATE_REJECTED_MUTATION_APPROVAL: Synthetic IAM writes require --confirm-production-iam-mutation or CONFIRM_SYNTHETIC_IAM_WRITE=${REQUIRED_WRITE_APPROVAL_TOKEN}.`
      );
    }
  }

  const runtimeServiceAccount = await detectMetadataServiceAccount();
  const blockers: string[] = [];

  if (!projectId) {
    blockers.push('FIREBASE_PROJECT_MISSING: firebase-applet-config.json projectId is not configured.');
  }

  let outboxPendingOrFailedCount = 0;
  let activeAdmins: AdminRoleRow[] = [];
  const hasPg = isPostgresConfigured();
  const pool = hasPg ? createPool() : null;
  const store = pool ? new PostgresStore() : null;

  if (store) {
    const pending = await store.listPendingAdminClaimSyncs();
    outboxPendingOrFailedCount = pending.length;
    activeAdmins = await store.listActiveAdminRoles();
    if (outboxPendingOrFailedCount > 0) {
      blockers.push(`OUTBOX_NOT_EMPTY: ${outboxPendingOrFailedCount} pending/failed admin claim sync records exist.`);
    }
  } else {
    blockers.push('POSTGRES_NOT_CONFIGURED: Cannot inspect canonical admin_roles outbox.');
  }

  // Non-mutating read readiness probes
  let firestoreAdminReadOk = false;
  let firestoreAdminReadError: string | undefined;
  let firebaseAuthReadOk = false;
  let firebaseAuthReadError: string | undefined;

  if (projectId) {
    try {
      const fsDb = getAdminFirestoreInstance();
      await fsDb.collection('admins').limit(1).get();
      firestoreAdminReadOk = true;
    } catch (err) {
      firestoreAdminReadError = (err as Error).message;
      blockers.push(`FIRESTORE_ADMIN_READ_FAILED: ${firestoreAdminReadError}`);
    }

    try {
      const auth = getAdminAuthInstance();
      await auth.listUsers(1);
      firebaseAuthReadOk = true;
    } catch (err) {
      firebaseAuthReadError = (err as Error).message;
      blockers.push(`FIREBASE_AUTH_ADMIN_READ_FAILED: ${firebaseAuthReadError}`);
    }
  }

  if (!executeWrite) {
    if (runtimeServiceAccount.startsWith('ais-sandbox@')) {
      blockers.push(
        `PREVIEW_SA_DETECTED (${runtimeServiceAccount}): Live production IAM verification must run under the dedicated Cloud Run runtime SA in ${projectId}.`
      );
    }

    return {
      mode: 'dry_run',
      projectId,
      runtimeServiceAccount,
      mutationsExecuted: 0,
      outboxPendingOrFailedCount,
      firestoreAdminReadOk,
      firestoreAdminReadError,
      firebaseAuthReadOk,
      firebaseAuthReadError,
      ok: blockers.length === 0,
      blockers
    };
  }

  // Safeguard 6: All production IAM mutations remain strictly & separately gated
  if (!options.confirmProject || options.confirmProject !== projectId) {
    throw new Error(
      `GATE_REJECTED_PROJECT_CONFIRMATION: Pass --confirm-project=${projectId ?? '<projectId>'} to authorize synthetic write verification.`
    );
  }
  const hasExplicitApproval =
    options.confirmProductionMutationFlag === true ||
    options.approvalToken === REQUIRED_WRITE_APPROVAL_TOKEN;
  if (!hasExplicitApproval) {
    throw new Error(
      `GATE_REJECTED_MUTATION_APPROVAL: Synthetic IAM writes require --confirm-production-iam-mutation or CONFIRM_SYNTHETIC_IAM_WRITE=${REQUIRED_WRITE_APPROVAL_TOKEN}.`
    );
  }
  if (!store || !pool) {
    throw new Error('POSTGRES_REQUIRED: PostgreSQL is required for synthetic IAM lifecycle verification.');
  }
  if (!firestoreAdminReadOk || !firebaseAuthReadOk) {
    throw new Error(`IAM_READINESS_FAILED: ${blockers.join(' | ')}`);
  }

  const stamp = Date.now();
  const syntheticUid = options.targetUid ?? `iam-sync-test-${stamp}`;
  const syntheticEmail = options.targetEmail ?? `iam-sync-test-${stamp}@synthetic.invalid`;

  await assertSafeSyntheticIdentityTarget({
    email: syntheticEmail,
    uid: syntheticUid,
    activeAdmins
  });

  const auth = getAdminAuthInstance();
  const fsDb = getAdminFirestoreInstance();
  let cleanupCompleted = false;

  try {
    await auth.createUser({
      uid: syntheticUid,
      email: syntheticEmail,
      emailVerified: true,
      password: `SyncVerify_${crypto.randomBytes(12).toString('hex')}!`
    });
    await auth.setCustomUserClaims(syntheticUid, { unrelatedScope: 'synthetic-preserve-check' });

    const grantedRow = await store.upsertAdminRole({
      actorUid: 'system_iam_verifier',
      actorEmail: 'system-verifier@synthetic.invalid',
      targetUid: syntheticUid,
      targetEmail: syntheticEmail,
      role: 'support_admin',
      testGenerated: true
    });
    const grantSync = await syncAdminClaimsForUser(store, syntheticUid, {
      expectedRoleVersion: grantedRow.role_version ?? 1
    });
    const userAfterGrant = await auth.getUser(syntheticUid);
    const claimsAfterGrant = (userAfterGrant.customClaims ?? {}) as Record<string, unknown>;

    const revokedRow = await store.revokeAdminRole({
      actorUid: 'system_iam_verifier',
      actorEmail: 'system-verifier@synthetic.invalid',
      targetUid: syntheticUid,
      testGenerated: true
    });
    const revokeSync = await syncAdminClaimsForUser(store, syntheticUid, {
      expectedRoleVersion: revokedRow?.role_version ?? 2
    });
    const userAfterRevoke = await auth.getUser(syntheticUid);
    const claimsAfterRevoke = (userAfterRevoke.customClaims ?? {}) as Record<string, unknown>;

    // Cleanup ONLY temporary Firebase Auth user, Firestore doc, and mutable synthetic admin_roles row.
    // Immutable admin_audit_logs tagged testGenerated=true are intentionally NEVER deleted.
    await auth.deleteUser(syntheticUid).catch(() => undefined);
    await fsDb.collection('admins').doc(syntheticUid).delete().catch(() => undefined);
    await pool.query('DELETE FROM admin_roles WHERE uid = $1', [syntheticUid]);
    cleanupCompleted = true;

    const auditCountRes = await pool.query<{ c: string }>(
      "SELECT COUNT(*)::text AS c FROM admin_audit_logs WHERE target_uid = $1 AND after_json LIKE '%\"testGenerated\":true%'",
      [syntheticUid]
    );
    const auditRecordsPreserved = Number(auditCountRes.rows[0]?.c ?? 0);

    const ok =
      grantSync.synced &&
      revokeSync.synced &&
      claimsAfterGrant.admin === true &&
      claimsAfterGrant.adminRole === 'support_admin' &&
      claimsAfterGrant.unrelatedScope === 'synthetic-preserve-check' &&
      !('admin' in claimsAfterRevoke) &&
      !('adminRole' in claimsAfterRevoke) &&
      claimsAfterRevoke.unrelatedScope === 'synthetic-preserve-check' &&
      auditRecordsPreserved >= 2;

    return {
      mode: 'synthetic_write',
      projectId,
      runtimeServiceAccount,
      mutationsExecuted: 1,
      outboxPendingOrFailedCount,
      firestoreAdminReadOk,
      firebaseAuthReadOk,
      syntheticLifecycle: {
        uid: syntheticUid,
        email: syntheticEmail,
        grantSync,
        revokeSync,
        claimsAfterGrant,
        claimsAfterRevoke,
        auditRecordsPreserved,
        cleanupCompleted
      },
      ok,
      blockers
    };
  } finally {
    if (!cleanupCompleted) {
      await auth.deleteUser(syntheticUid).catch(() => undefined);
      await fsDb.collection('admins').doc(syntheticUid).delete().catch(() => undefined);
      await pool.query('DELETE FROM admin_roles WHERE uid = $1', [syntheticUid]).catch(() => undefined);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const executeSyntheticWrite = args.includes('--execute-synthetic-write');
  const confirmProjArg = args.find((a) => a.startsWith('--confirm-project='));
  const confirmProject = confirmProjArg ? confirmProjArg.split('=')[1] : undefined;
  const confirmProductionMutationFlag = args.includes('--confirm-production-iam-mutation');

  const pool = isPostgresConfigured() ? createPool() : null;
  try {
    const report = await runVerifyIamSync({
      executeSyntheticWrite,
      confirmProject,
      confirmProductionMutationFlag,
      approvalToken: process.env['CONFIRM_SYNTHETIC_IAM_WRITE']
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (pool) {
      await pool.end();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('IAM sync verification blocked:', (err as Error).message);
    process.exit(1);
  });
}
