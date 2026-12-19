import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { ExportPreset, StackAssignment } from './exporters';

export interface CloudStack {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  exportPreset: ExportPreset;
  assignments: StackAssignment[];
  currentVersion: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CloudStackVersion {
  id: string;
  stackId: string;
  ownerId: string;
  versionNumber: number;
  commitMessage: string;
  assignmentsSnapshot: StackAssignment[];
  createdAt?: unknown;
}

export interface CloudDiagram {
  id: string;
  ownerId: string;
  title: string;
  prompt: string;
  linkedStackId?: string;
  svgMarkup: string;
  layerCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CloudWorkspace {
  id: string;
  ownerId: string;
  name: string;
  description: string;
}

export interface CloudWorkspaceMember {
  uid: string;
  workspaceId: string;
  displayName: string;
  role: 'owner' | 'editor' | 'viewer';
}

export interface CloudTeamStack {
  id: string;
  workspaceId: string;
  authorId: string;
  name: string;
  description: string;
  exportPreset: ExportPreset;
  assignments: StackAssignment[];
}

export interface CloudProviderAlert {
  id: string;
  providerId: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  summary: string;
  authorId: string;
}

export async function ensureUserProfileDoc(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const path = `users/${user.uid}`;
  try {
    const ref = doc(db, 'users', user.uid);
    const snap = await getDocs(query(collection(db, 'users'), where('uid', '==', user.uid), limit(1))).catch(
      () => null
    );
    const exists = snap && !snap.empty;
    if (!exists) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || user.email?.split('@')[0] || 'Developer').slice(0, 100),
        email: (user.email || '').slice(0, 254),
        photoURL: (user.photoURL || '').slice(0, 512),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(ref, {
        displayName: (user.displayName || user.email?.split('@')[0] || 'Developer').slice(0, 100),
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    // Non-fatal if user doc already exists or permission check triggers
    console.warn('Profile sync note:', path, error);
  }
}

export async function listUserStacks(uid: string): Promise<CloudStack[]> {
  const path = `users/${uid}/stacks`;
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudStack);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserStack(params: {
  uid: string;
  stackId: string;
  name: string;
  description: string;
  exportPreset: ExportPreset;
  assignments: StackAssignment[];
  commitMessage: string;
  isNew: boolean;
  nextVersion: number;
  saveVersionSnapshot: boolean;
}): Promise<void> {
  const stackPath = `users/${params.uid}/stacks/${params.stackId}`;
  const cleanName = params.name.trim().slice(0, 80) || 'Untitled AI Stack';
  const cleanDesc = params.description.trim().slice(0, 400);
  const cleanAssignments = params.assignments.slice(0, 12);

  try {
    const stackRef = doc(db, 'users', params.uid, 'stacks', params.stackId);
    if (params.isNew) {
      await setDoc(stackRef, {
        id: params.stackId,
        ownerId: params.uid,
        name: cleanName,
        description: cleanDesc,
        exportPreset: params.exportPreset,
        assignments: cleanAssignments,
        currentVersion: params.nextVersion,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(stackRef, {
        name: cleanName,
        description: cleanDesc,
        exportPreset: params.exportPreset,
        assignments: cleanAssignments,
        currentVersion: params.nextVersion,
        updatedAt: serverTimestamp()
      });
    }

    if (params.saveVersionSnapshot) {
      const versionId = `v${params.nextVersion}_${Date.now()}`;
      const verRef = doc(db, 'users', params.uid, 'stacks', params.stackId, 'versions', versionId);
      await setDoc(verRef, {
        id: versionId,
        stackId: params.stackId,
        ownerId: params.uid,
        versionNumber: params.nextVersion,
        commitMessage: (params.commitMessage.trim() || `Revision ${params.nextVersion}`).slice(0, 160),
        assignmentsSnapshot: cleanAssignments,
        createdAt: serverTimestamp()
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, stackPath);
  }
}

export async function listStackVersions(uid: string, stackId: string): Promise<CloudStackVersion[]> {
  const path = `users/${uid}/stacks/${stackId}/versions`;
  try {
    const q = query(collection(db, path), orderBy('versionNumber', 'desc'), limit(30));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudStackVersion);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteUserStack(uid: string, stackId: string): Promise<void> {
  const path = `users/${uid}/stacks/${stackId}`;
  try {
    const verSnap = await getDocs(collection(db, `users/${uid}/stacks/${stackId}/versions`));
    const batch = writeBatch(db);
    verSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'users', uid, 'stacks', stackId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function listUserDiagrams(uid: string): Promise<CloudDiagram[]> {
  const path = `users/${uid}/diagrams`;
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(30));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudDiagram);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveUserDiagram(params: {
  uid: string;
  diagramId: string;
  title: string;
  prompt: string;
  linkedStackId?: string;
  svgMarkup: string;
  layerCount: number;
  isNew: boolean;
}): Promise<void> {
  const path = `users/${params.uid}/diagrams/${params.diagramId}`;
  if (params.svgMarkup.length > 250000) {
    throw new Error('SVG markup exceeds 250KB cloud storage limit. Simplify layers or export locally.');
  }
  try {
    const ref = doc(db, 'users', params.uid, 'diagrams', params.diagramId);
    if (params.isNew) {
      await setDoc(ref, {
        id: params.diagramId,
        ownerId: params.uid,
        title: params.title.trim().slice(0, 100) || 'Architecture Diagram',
        prompt: params.prompt.trim().slice(0, 600) || 'Stack schematic',
        ...(params.linkedStackId ? { linkedStackId: params.linkedStackId.slice(0, 128) } : {}),
        svgMarkup: params.svgMarkup,
        layerCount: Math.max(0, Math.min(200, params.layerCount)),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      await updateDoc(ref, {
        title: params.title.trim().slice(0, 100) || 'Architecture Diagram',
        prompt: params.prompt.trim().slice(0, 600) || 'Stack schematic',
        ...(params.linkedStackId ? { linkedStackId: params.linkedStackId.slice(0, 128) } : {}),
        svgMarkup: params.svgMarkup,
        layerCount: Math.max(0, Math.min(200, params.layerCount)),
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listOwnedWorkspaces(uid: string): Promise<CloudWorkspace[]> {
  const path = 'workspaces';
  try {
    const q = query(collection(db, path), where('ownerId', '==', uid), limit(20));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudWorkspace);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createTeamWorkspace(params: {
  uid: string;
  displayName: string;
  name: string;
  description: string;
}): Promise<string> {
  const workspaceId = `ws_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `workspaces/${workspaceId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'workspaces', workspaceId), {
      id: workspaceId,
      ownerId: params.uid,
      name: params.name.trim().slice(0, 80) || 'Team Workspace',
      description: params.description.trim().slice(0, 300),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    batch.set(doc(db, 'workspaces', workspaceId, 'members', params.uid), {
      uid: params.uid,
      workspaceId,
      displayName: params.displayName.slice(0, 100) || 'Owner',
      role: 'owner',
      addedAt: serverTimestamp()
    });
    await batch.commit();
    return workspaceId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listWorkspaceStacks(workspaceId: string): Promise<CloudTeamStack[]> {
  const path = `workspaces/${workspaceId}/stacks`;
  try {
    const snap = await getDocs(query(collection(db, path), limit(50)));
    return snap.docs.map((d) => d.data() as CloudTeamStack);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function publishStackToWorkspace(params: {
  workspaceId: string;
  authorId: string;
  name: string;
  description: string;
  exportPreset: ExportPreset;
  assignments: StackAssignment[];
}): Promise<void> {
  const stackId = `tst_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `workspaces/${params.workspaceId}/stacks/${stackId}`;
  try {
    await setDoc(doc(db, 'workspaces', params.workspaceId, 'stacks', stackId), {
      id: stackId,
      workspaceId: params.workspaceId,
      authorId: params.authorId,
      name: params.name.trim().slice(0, 80) || 'Shared Stack',
      description: params.description.trim().slice(0, 400),
      exportPreset: params.exportPreset,
      assignments: params.assignments.slice(0, 12),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listProviderAlerts(): Promise<CloudProviderAlert[]> {
  const path = 'providerAlerts';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(25));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as CloudProviderAlert);
  } catch {
    return [];
  }
}

export async function publishProviderAlert(params: {
  providerId: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  summary: string;
  authorId: string;
}): Promise<void> {
  const alertId = `alert_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const path = `providerAlerts/${alertId}`;
  try {
    await setDoc(doc(db, 'providerAlerts', alertId), {
      id: alertId,
      providerId: params.providerId,
      severity: params.severity,
      title: params.title.trim().slice(0, 120),
      summary: params.summary.trim().slice(0, 500),
      authorId: params.authorId,
      createdAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function purgeUserFirestoreData(uid: string): Promise<void> {
  const stacksSnap = await getDocs(collection(db, `users/${uid}/stacks`));
  for (const stackDoc of stacksSnap.docs) {
    const verSnap = await getDocs(collection(db, `users/${uid}/stacks/${stackDoc.id}/versions`));
    const batch = writeBatch(db);
    verSnap.docs.forEach((v) => batch.delete(v.ref));
    batch.delete(stackDoc.ref);
    await batch.commit();
  }
  const diagramsSnap = await getDocs(collection(db, `users/${uid}/diagrams`));
  if (!diagramsSnap.empty) {
    const batch = writeBatch(db);
    diagramsSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await deleteDoc(doc(db, 'users', uid)).catch(() => undefined);
}
