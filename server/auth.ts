import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { SqliteStore, type AdminRoleRow, type AppStore } from './store.ts';

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTime?: number;
  claims?: Record<string, unknown>;
}

export type TokenVerifier = (idToken: string) => Promise<VerifiedUser>;

export interface FirebaseAdminSyncClient {
  getCustomUserClaims?: (uid: string) => Promise<Record<string, unknown>>;
  setCustomUserClaims: (uid: string, claims: Record<string, unknown>) => Promise<void>;
  revokeRefreshTokens: (uid: string) => Promise<void>;
  upsertFirestoreAdminDoc: (uid: string, record: { uid: string; role: string; grantedAt: Date }) => Promise<void>;
  deleteFirestoreAdminDoc: (uid: string) => Promise<void>;
  getFirestoreAdminDoc?: (uid: string) => Promise<{ uid: string; role: string; grantedAt: unknown } | null>;
}

let customVerifierForTest: TokenVerifier | null = null;
let customAdminSyncClientForTest: FirebaseAdminSyncClient | null = null;

// Per-user FIFO serialization queue for Firebase Auth read-merge-write-verify cycles
const perUserClaimQueues = new Map<string, Promise<void>>();

export async function withUserClaimLock<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const prev = perUserClaimQueues.get(uid) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  perUserClaimQueues.set(uid, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (perUserClaimQueues.get(uid) === tail) {
      perUserClaimQueues.delete(uid);
    }
  }
}

export function setTokenVerifierForTest(verifier: TokenVerifier | null): void {
  customVerifierForTest = verifier;
}

export function setFirebaseAdminSyncClientForTest(client: FirebaseAdminSyncClient | null): void {
  customAdminSyncClientForTest = client;
}

function asAppStore(storeOrDb: AppStore | Database.Database): AppStore {
  if ('engine' in storeOrDb) {
    return storeOrDb as AppStore;
  }
  return new SqliteStore(storeOrDb);
}

export function getFirebaseProjectId(): string | null {
  const projectId = firebaseConfig?.projectId;
  if (!projectId || projectId === 'remixed-project-id') return null;
  return projectId;
}

export function getFirebaseApp() {
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('FIREBASE_NOT_CONFIGURED: Missing valid firebase-applet-config.json');
  }
  return getApps().length ? getApp() : initializeApp({ projectId });
}

export function getAdminAuthInstance() {
  return getAuth(getFirebaseApp());
}

export function getAdminFirestoreInstance() {
  const dbId = firebaseConfig?.firestoreDatabaseId;
  return dbId ? getFirestore(getFirebaseApp(), dbId) : getFirestore(getFirebaseApp());
}

function getSyncClient(): FirebaseAdminSyncClient | null {
  if (customAdminSyncClientForTest) {
    return customAdminSyncClientForTest;
  }
  const projectId = getFirebaseProjectId();
  if (!projectId) return null;

  return {
    getCustomUserClaims: async (uid) => {
      const userRecord = await getAdminAuthInstance().getUser(uid);
      return (userRecord.customClaims ?? {}) as Record<string, unknown>;
    },
    setCustomUserClaims: async (uid, claims) => {
      await getAdminAuthInstance().setCustomUserClaims(uid, claims);
    },
    revokeRefreshTokens: async (uid) => {
      await getAdminAuthInstance().revokeRefreshTokens(uid);
    },
    upsertFirestoreAdminDoc: async (uid, record) => {
      const fsDb = getAdminFirestoreInstance();
      await fsDb.collection('admins').doc(uid).set(record);
    },
    deleteFirestoreAdminDoc: async (uid) => {
      const fsDb = getAdminFirestoreInstance();
      await fsDb.collection('admins').doc(uid).delete();
    },
    getFirestoreAdminDoc: async (uid) => {
      const fsDb = getAdminFirestoreInstance();
      const snap = await fsDb.collection('admins').doc(uid).get();
      if (!snap.exists) return null;
      return snap.data() as { uid: string; role: string; grantedAt: unknown };
    }
  };
}

export async function verifyBearerToken(idToken: string): Promise<VerifiedUser> {
  if (customVerifierForTest) {
    return customVerifierForTest(idToken);
  }
  const auth = getAdminAuthInstance();
  const decoded = await auth.verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: decoded.email ?? '',
    emailVerified: Boolean(decoded.email_verified),
    authTime: decoded.auth_time,
    claims: decoded as unknown as Record<string, unknown>
  };
}

export interface AuthenticatedRequest extends Request {
  user?: VerifiedUser;
  adminRole?: string;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Missing Bearer authentication token.' });
    return;
  }
  const token = header.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Empty authentication token.' });
    return;
  }

  verifyBearerToken(token)
    .then((user) => {
      if (!user.emailVerified) {
        res.status(403).json({ error: 'EMAIL_NOT_VERIFIED', message: 'Verified email required.' });
        return;
      }
      req.user = user;
      next();
    })
    .catch(() => {
      res.status(401).json({ error: 'INVALID_TOKEN', message: 'Invalid or expired authentication token.' });
    });
}

export async function getAdminRole(storeOrDb: AppStore | Database.Database, uid: string): Promise<string | null> {
  return asAppStore(storeOrDb).getAdminRole(uid);
}

export function requireAdmin(
  storeOrDb: AppStore | Database.Database,
  allowedRoles: string[] = ['super_admin', 'billing_admin', 'support_admin']
) {
  const store = asAppStore(storeOrDb);
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Authentication required.' });
      return;
    }
    try {
      // Canonical authorization MUST strictly enforce database state (never trust Firebase claims alone,
      // including unexpired tokens retaining stale admin claims after refresh-token revocation)
      const role = await store.getAdminRole(user.uid);
      if (!role || !allowedRoles.includes(role)) {
        res.status(403).json({ error: 'FORBIDDEN', message: 'Administrator role required.' });
        return;
      }
      req.adminRole = role;
      next();
    } catch {
      res.status(503).json({
        error: 'AUTHZ_BACKEND_UNAVAILABLE',
        message: 'Unable to verify administrator privileges against canonical database.'
      });
    }
  };
}

export async function writeAuditLog(
  storeOrDb: AppStore | Database.Database,
  params: {
    actorUid: string;
    actorEmail: string;
    action: string;
    targetUid?: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
  }
): Promise<void> {
  await asAppStore(storeOrDb).writeAuditLog(params);
}

export interface ClaimSyncOutcome {
  uid: string;
  synced: boolean;
  status: 'synced' | 'failed' | 'skipped_stale';
  roleVersion?: number;
  latestRoleVersion?: number;
  error?: string;
}

function buildMergedClaimsForGrant(existing: Record<string, unknown>, role: string): Record<string, unknown> {
  return {
    ...existing,
    admin: true,
    adminRole: role
  };
}

function buildMergedClaimsForRevoke(existing: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (key !== 'admin' && key !== 'adminRole') {
      next[key] = value;
    }
  }
  return next;
}

function verifyUnrelatedClaimsPreserved(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): void {
  for (const [key, value] of Object.entries(before)) {
    if (key === 'admin' || key === 'adminRole') continue;
    if (after[key] !== value) {
      throw new Error(`CLAIM_PRESERVATION_FAILED: Unrelated custom claim "${key}" was overwritten or altered.`);
    }
  }
}

export async function syncAdminClaimsForUser(
  storeOrDb: AppStore | Database.Database,
  uid: string,
  options: { maxAttempts?: number; baseDelayMs?: number; expectedRoleVersion?: number } = {}
): Promise<ClaimSyncOutcome> {
  return withUserClaimLock(uid, async () => {
    const store = asAppStore(storeOrDb);
    const record: AdminRoleRow | null = await store.getAdminRoleRecord(uid);
    if (!record) {
      return { uid, synced: true, status: 'synced' };
    }

    const currentVersion = record.role_version ?? 1;

    // Safeguard 3: Version-aware outbox — older events MUST NEVER overwrite newer role state
    if (options.expectedRoleVersion !== undefined && options.expectedRoleVersion < currentVersion) {
      return {
        uid,
        synced: false,
        status: 'skipped_stale',
        roleVersion: options.expectedRoleVersion,
        latestRoleVersion: currentVersion,
        error: `STALE_OUTBOX_EVENT_IGNORED: event version ${options.expectedRoleVersion} < latest PostgreSQL version ${currentVersion}.`
      };
    }

    const client = getSyncClient();
    if (!client) {
      const msg = 'Firebase Admin SDK client unavailable for claim sync.';
      await store.updateAdminClaimSync(uid, {
        status: 'failed',
        incrementAttempts: true,
        lastError: msg,
        expectedRoleVersion: currentVersion
      });
      return {
        uid,
        synced: false,
        status: 'failed',
        roleVersion: currentVersion,
        latestRoleVersion: currentVersion,
        error: msg
      };
    }

    const maxAttempts = Math.min(3, Math.max(1, options.maxAttempts ?? 3));
    const baseDelayMs = Math.max(0, options.baseDelayMs ?? 150);
    const isRevoked = Boolean(record.revoked_at);
    let lastError = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Safeguard 4: Before applying Firebase changes, confirm PostgreSQL has not moved to a newer version
      const preAttemptRecord = await store.getAdminRoleRecord(uid);
      if (!preAttemptRecord || (preAttemptRecord.role_version ?? 1) !== currentVersion) {
        return {
          uid,
          synced: false,
          status: 'skipped_stale',
          roleVersion: currentVersion,
          latestRoleVersion: preAttemptRecord?.role_version ?? currentVersion,
          error: 'ROLE_VERSION_SUPERSEDED_BEFORE_SYNC'
        };
      }

      const stepErrors: string[] = [];

      if (isRevoked) {
        try {
          const existingClaims = client.getCustomUserClaims ? await client.getCustomUserClaims(uid) : {};
          const revokedClaims = buildMergedClaimsForRevoke(existingClaims);
          await client.setCustomUserClaims(uid, revokedClaims);

          if (client.getCustomUserClaims) {
            const verified = await client.getCustomUserClaims(uid);
            if (Object.prototype.hasOwnProperty.call(verified, 'admin') && verified.admin !== undefined) {
              throw new Error('CLAIM_VERIFY_FAILED: admin claim still present after revocation.');
            }
            if (Object.prototype.hasOwnProperty.call(verified, 'adminRole') && verified.adminRole !== undefined) {
              throw new Error('CLAIM_VERIFY_FAILED: adminRole claim still present after revocation.');
            }
            verifyUnrelatedClaimsPreserved(existingClaims, verified);
          }

          await client.revokeRefreshTokens(uid);
        } catch (err) {
          stepErrors.push(`auth:${(err as Error).message}`);
        }
        try {
          await client.deleteFirestoreAdminDoc(uid);
          if (client.getFirestoreAdminDoc) {
            const fsDoc = await client.getFirestoreAdminDoc(uid);
            if (fsDoc !== null) {
              throw new Error('FIRESTORE_VERIFY_FAILED: /admins doc still exists after revocation.');
            }
          }
        } catch (err) {
          stepErrors.push(`firestore:${(err as Error).message}`);
        }
      } else {
        try {
          const existingClaims = client.getCustomUserClaims ? await client.getCustomUserClaims(uid) : {};
          const grantedClaims = buildMergedClaimsForGrant(existingClaims, record.role);
          await client.setCustomUserClaims(uid, grantedClaims);

          if (client.getCustomUserClaims) {
            const verified = await client.getCustomUserClaims(uid);
            if (verified.admin !== true || verified.adminRole !== record.role) {
              throw new Error(
                `CLAIM_VERIFY_FAILED: expected admin=true, adminRole=${record.role}; received ${JSON.stringify(verified)}`
              );
            }
            verifyUnrelatedClaimsPreserved(existingClaims, verified);
          }
        } catch (err) {
          stepErrors.push(`auth:${(err as Error).message}`);
        }
        try {
          await client.upsertFirestoreAdminDoc(uid, {
            uid: record.uid,
            role: record.role,
            grantedAt: new Date(record.granted_at)
          });
          if (client.getFirestoreAdminDoc) {
            const fsDoc = await client.getFirestoreAdminDoc(uid);
            if (!fsDoc || fsDoc.uid !== record.uid || fsDoc.role !== record.role) {
              throw new Error('FIRESTORE_VERIFY_FAILED: /admins doc missing or role mismatch after grant.');
            }
          }
        } catch (err) {
          stepErrors.push(`firestore:${(err as Error).message}`);
        }
      }

      if (stepErrors.length === 0) {
        // Safeguard 4: Verify that the synchronized event STILL corresponds to the latest PostgreSQL role version
        const postSyncRecord = await store.getAdminRoleRecord(uid);
        const postVersion = postSyncRecord?.role_version ?? 1;
        if (!postSyncRecord || postVersion !== currentVersion) {
          return {
            uid,
            synced: false,
            status: 'skipped_stale',
            roleVersion: currentVersion,
            latestRoleVersion: postVersion,
            error: 'ROLE_VERSION_SUPERSEDED_DURING_SYNC'
          };
        }

        const nowIso = new Date().toISOString();
        const updated = await store.updateAdminClaimSync(uid, {
          status: 'synced',
          incrementAttempts: true,
          lastError: '',
          syncedAt: nowIso,
          expectedRoleVersion: currentVersion,
          syncedRoleVersion: currentVersion
        });

        if (!updated) {
          const latestRecord = await store.getAdminRoleRecord(uid);
          return {
            uid,
            synced: false,
            status: 'skipped_stale',
            roleVersion: currentVersion,
            latestRoleVersion: latestRecord?.role_version ?? currentVersion,
            error: 'ROLE_VERSION_SUPERSEDED_ON_COMMIT'
          };
        }

        return {
          uid,
          synced: true,
          status: 'synced',
          roleVersion: currentVersion,
          latestRoleVersion: currentVersion
        };
      }

      lastError = stepErrors.join(' | ').slice(0, 500);
      if (attempt < maxAttempts && baseDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
      }
    }

    await store.updateAdminClaimSync(uid, {
      status: 'failed',
      incrementAttempts: true,
      lastError,
      expectedRoleVersion: currentVersion
    });

    if (isRevoked) {
      console.error(
        JSON.stringify({
          severity: 'CRITICAL',
          event: 'CRITICAL_ADMIN_REVOKE_DESYNC',
          uid,
          roleVersion: currentVersion,
          error: lastError,
          canonicalAuthorityStatus: 'revoked_in_postgresql'
        })
      );
    }

    return {
      uid,
      synced: false,
      status: 'failed',
      roleVersion: currentVersion,
      latestRoleVersion: currentVersion,
      error: lastError
    };
  });
}

export async function reconcilePendingAdminClaims(
  storeOrDb: AppStore | Database.Database,
  options: { maxAttempts?: number; baseDelayMs?: number } = {}
): Promise<ClaimSyncOutcome[]> {
  const store = asAppStore(storeOrDb);
  const pending = await store.listPendingAdminClaimSyncs();
  const results: ClaimSyncOutcome[] = [];
  for (const row of pending) {
    results.push(
      await syncAdminClaimsForUser(store, row.uid, {
        ...options,
        expectedRoleVersion: row.role_version ?? 1
      })
    );
  }
  return results;
}

export function hashIpForAudit(ip?: string): string {
  return ip ? crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16) : '';
}
