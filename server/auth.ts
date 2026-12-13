import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getApps, initializeApp, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import fs from 'node:fs';
import path from 'node:path';

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTime?: number;
}

export type TokenVerifier = (idToken: string) => Promise<VerifiedUser>;

let customVerifierForTest: TokenVerifier | null = null;

export function setTokenVerifierForTest(verifier: TokenVerifier | null): void {
  customVerifierForTest = verifier;
}

function getFirebaseProjectId(): string | null {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
    if (!raw.projectId || raw.projectId === 'remixed-project-id') return null;
    return raw.projectId;
  } catch {
    return null;
  }
}

function getAdminAuthInstance() {
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('FIREBASE_NOT_CONFIGURED: Missing valid firebase-applet-config.json');
  }
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app);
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
    authTime: decoded.auth_time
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

export function getAdminRole(db: Database.Database, uid: string): string | null {
  const row = db
    .prepare('SELECT role FROM admin_roles WHERE uid = ? AND revoked_at IS NULL')
    .get(uid) as { role: string } | undefined;
  return row?.role ?? null;
}

export function requireAdmin(db: Database.Database, allowedRoles: string[] = ['super_admin', 'billing_admin', 'support_admin']) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Authentication required.' });
      return;
    }
    const role = getAdminRole(db, user.uid);
    if (!role || !allowedRoles.includes(role)) {
      res.status(403).json({ error: 'FORBIDDEN', message: 'Administrator role required.' });
      return;
    }
    req.adminRole = role;
    next();
  };
}

export function writeAuditLog(
  db: Database.Database,
  params: {
    actorUid: string;
    actorEmail: string;
    action: string;
    targetUid?: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
  }
): void {
  const ipHash = params.ip ? crypto.createHash('sha256').update(params.ip).digest('hex').slice(0, 16) : '';
  db.prepare(
    `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.actorUid,
    params.actorEmail,
    params.action,
    params.targetUid ?? '',
    JSON.stringify(params.before ?? {}),
    JSON.stringify(params.after ?? {}),
    ipHash,
    new Date().toISOString()
  );
}
