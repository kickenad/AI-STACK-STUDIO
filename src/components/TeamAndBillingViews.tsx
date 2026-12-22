import { useEffect, useMemo, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CreditCard,
  Database as DatabaseIcon,
  Download,
  FileCode2,
  Layers,
  LogOut,
  MessageSquare,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  Users
} from 'lucide-react';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from '../shared/plans';
import { PROVIDER_CATALOG } from '../shared/catalog';
import { apiRequest } from '../lib/api';
import { ScrollTabs } from './ScrollTabs';
import type { StackAssignment, ExportPreset } from '../lib/exporters';
import {
  createTeamWorkspace,
  listOwnedWorkspaces,
  listWorkspaceStacks,
  publishProviderAlert,
  publishStackToWorkspace,
  purgeUserFirestoreData,
  type CloudDiagram,
  type CloudStack,
  type CloudTeamStack,
  type CloudWorkspace
} from '../lib/firestoreStore';
import { signOutAccount } from '../lib/firebase';
import type { EffectiveEntitlements } from '../../server/quota';

interface LedgerRow {
  id: string;
  event_type: string;
  plan: string;
  billing_cycle: string;
  amount_cents: number;
  mode: string;
  created_at: string;
}

interface SupportTicketRow {
  id: string;
  uid: string;
  email: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  admin_notes: string;
  created_at: string;
}

interface AdminOverview {
  analytics: {
    estimatedMrrUsd: number;
    counts: Record<string, number>;
    totalUsers: number;
  };
  subscriptions: Array<{
    uid: string;
    email: string;
    plan: PlanId;
    billing_cycle: BillingCycle;
    status: string;
    mode: string;
    updated_at: string;
  }>;
  auditLogs: Array<{
    id: string;
    actor_email: string;
    action: string;
    target_uid: string;
    created_at: string;
  }>;
  tickets: SupportTicketRow[];
  storage: {
    dbPath?: string;
    persistenceMode: string;
    integrityOk: boolean;
    migrationCount: number;
    storageWarning: string | null;
  };
}

export function GoogleMark({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function UserAccountView({
  user,
  entitlements,
  savedStacks,
  savedDiagrams,
  adminRole,
  canBootstrapAdmin,
  onSignIn,
  onSignOut,
  onNavigate,
  onOpenStack
}: {
  user: FirebaseUser | null;
  entitlements: EffectiveEntitlements | null;
  savedStacks: CloudStack[];
  savedDiagrams: CloudDiagram[];
  adminRole: string | null;
  canBootstrapAdmin: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onNavigate: (route: 'builder' | 'studio' | 'billing' | 'admin' | 'pricing') => void;
  onOpenStack: (stack: CloudStack) => void;
}) {
  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-8 border border-slate-200 dark:border-[#262B36] rounded-2xl bg-white dark:bg-[#16191F] p-8 text-center space-y-5">
        <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
          <UserIcon className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Sign in to Your Account</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Connect your Google account to save AI stacks in the cloud, run live endpoint probes, generate SVG diagrams, and manage your plan.
          </p>
        </div>
        <button
          type="button"
          onClick={onSignIn}
          className="inline-flex items-center justify-center gap-2.5 w-full py-2.5 px-4 text-sm font-semibold text-slate-800 dark:text-white bg-white dark:bg-[#1E232D] border border-slate-300 dark:border-[#323A4A] rounded-xl hover:bg-slate-50 dark:hover:bg-[#252B37] transition-colors shadow-xs"
        >
          <GoogleMark className="w-4 h-4" />
          Continue with Google
        </button>
      </div>
    );
  }

  const plan = entitlements?.plan ?? 'free';
  const planName = PLAN_MATRIX[plan].name;
  const initials = (user.displayName || user.email || 'U').slice(0, 2).toUpperCase();

  const quotaRows = entitlements
    ? [
        {
          label: 'Endpoint Health Probes Today',
          used: entitlements.usage.healthProbesToday,
          max: entitlements.limits.dailyProbes,
          color: 'bg-indigo-600'
        },
        {
          label: 'Failover Sequence Tests Today',
          used: entitlements.usage.failoverTestsToday,
          max: entitlements.limits.dailyFailoverTests,
          color: 'bg-emerald-500'
        },
        {
          label: 'Monthly SVG Diagrams',
          used: entitlements.usage.diagramGenerationsUsed,
          max: entitlements.limits.monthlyDiagrams,
          color: 'bg-amber-500'
        }
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Profile Hero Card */}
      <div className="border border-slate-200 dark:border-[#262B36] rounded-2xl bg-white dark:bg-[#16191F] p-6 flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div className="flex items-center gap-4 min-w-0">
          {user.photoURL ? (
            <img
              src={user.photoURL}
              alt={user.displayName || 'Account avatar'}
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-2xl object-cover border border-slate-200 dark:border-[#2E3545] shrink-0"
            />
          ) : (
            <div className="w-14 h-14 rounded-2xl bg-indigo-600 text-white text-lg font-bold flex items-center justify-center shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900 dark:text-white truncate">
                {user.displayName || user.email?.split('@')[0]}
              </h1>
              <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                {planName} Plan
              </span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 truncate">{user.email}</p>
            <div className="mt-1 flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Google Account Connected · Cloud Sync Active</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {(adminRole || canBootstrapAdmin) && (
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-500/25"
            >
              <Shield className="w-3.5 h-3.5" />
              {adminRole ? 'Open Admin Dashboard' : 'Setup Admin Dashboard'}
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('billing')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg"
          >
            <CreditCard className="w-3.5 h-3.5" />
            Manage Plan &amp; Billing
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#1E232D] border border-slate-200 dark:border-[#2E3545] rounded-lg hover:border-rose-300 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>

      {/* Visual Quota Progress Bars */}
      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white min-w-0">Your Usage &amp; Allowances</h2>
          <button
            type="button"
            onClick={() => onNavigate('pricing')}
            className="min-h-[44px] sm:min-h-0 inline-flex items-center text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
          >
            Compare Plans
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 tabular-nums">
          {quotaRows.map((row) => {
            const pct = row.max > 0 ? Math.min(100, Math.round((row.used / row.max) * 100)) : 0;
            return (
              <div
                key={row.label}
                className="p-4 rounded-xl bg-slate-50 dark:bg-[#1A1E26] border border-slate-200/80 dark:border-[#262B36] space-y-2"
              >
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-slate-600 dark:text-slate-400 min-w-0">{row.label}</span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-white shrink-0">
                    {row.used} / {row.max}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-[#262B36] overflow-hidden">
                  <div style={{ width: `${Math.max(4, pct)}%` }} className={`h-full rounded-full ${row.color}`} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Saved Cloud Stacks & Diagrams */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
          <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-[#242934] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white min-w-0">
              <FileCode2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="truncate">Saved Cloud Stacks ({savedStacks.length})</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('builder')}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
            >
              Open Builder
            </button>
          </div>

          {savedStacks.length === 0 ? (
            <div className="p-6 text-center space-y-2.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                You haven&apos;t saved any stacks to the cloud yet.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('builder')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Create Your First Stack <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-[#242934]">
              {savedStacks.slice(0, 5).map((st) => (
                <div key={st.id} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-white truncate">{st.name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      v{st.currentVersion} · {st.assignments.length} providers
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenStack(st)}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
          <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-[#242934] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white min-w-0">
              <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="truncate">Saved SVG Diagrams ({savedDiagrams.length})</span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className="min-h-[44px] sm:min-h-0 inline-flex items-center text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
            >
              Open Layer Studio
            </button>
          </div>

          {savedDiagrams.length === 0 ? (
            <div className="p-6 text-center space-y-2.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No cloud diagrams saved yet. Generate editable architecture schematics in Layer Studio.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Open Layer Studio <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-[#242934]">
              {savedDiagrams.slice(0, 5).map((d) => (
                <div key={d.id} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-white truncate">{d.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {d.layerCount} editable layers
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('studio')}
                    className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 shrink-0"
                  >
                    Edit
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function TeamWorkspaceView({
  uid,
  displayName,
  entitlements,
  activeStackName,
  activeStackDesc,
  activePreset,
  assignments,
  onLoadTeamStack
}: {
  uid: string | null;
  displayName: string;
  entitlements: EffectiveEntitlements | null;
  activeStackName: string;
  activeStackDesc: string;
  activePreset: ExportPreset;
  assignments: StackAssignment[];
  onLoadTeamStack: (stack: CloudTeamStack) => void;
}) {
  const [workspaces, setWorkspaces] = useState<CloudWorkspace[]>([]);
  const [selectedWsId, setSelectedWsId] = useState<string>('');
  const [wsStacks, setWsStacks] = useState<CloudTeamStack[]>([]);
  const [newWsName, setNewWsName] = useState('');
  const [newWsDesc, setNewWsDesc] = useState('');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canUseTeams = Boolean(entitlements?.limits.teamWorkspaces);

  const refreshWorkspaces = async () => {
    if (!uid || !canUseTeams) return;
    setLoading(true);
    try {
      const list = await listOwnedWorkspaces(uid);
      setWorkspaces(list);
      if (list[0] && !selectedWsId) {
        setSelectedWsId(list[0].id);
        const stacks = await listWorkspaceStacks(list[0].id);
        setWsStacks(stacks);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshWorkspaces();
  }, [uid, canUseTeams]);

  const handleSelectWs = async (id: string) => {
    setSelectedWsId(id);
    try {
      const stacks = await listWorkspaceStacks(id);
      setWsStacks(stacks);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uid || !newWsName.trim()) return;
    setError(null);
    try {
      const id = await createTeamWorkspace({
        uid,
        displayName,
        name: newWsName,
        description: newWsDesc
      });
      setNewWsName('');
      setNewWsDesc('');
      setSelectedWsId(id);
      await refreshWorkspaces();
      setFeedback('Created Team Workspace in Firestore.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handlePublishActiveStack = async () => {
    if (!uid || !selectedWsId) return;
    setError(null);
    try {
      await publishStackToWorkspace({
        workspaceId: selectedWsId,
        authorId: uid,
        name: activeStackName || 'Shared Team Stack',
        description: activeStackDesc,
        exportPreset: activePreset,
        assignments
      });
      const stacks = await listWorkspaceStacks(selectedWsId);
      setWsStacks(stacks);
      setFeedback('Published active stack to shared workspace library.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 dark:border-[#242934] pb-5">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Team Workspaces &amp; Shared Library</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Share standardized AI provider stacks and fallback configurations across your organization.
        </p>
      </div>

      {!canUseTeams ? (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Team Plan Required</span>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Shared workspaces, role-gated stack libraries, and priority support require the Team plan ($29/month). Upgrade in Billing &amp; Quotas to unlock Team Workspaces.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={handleCreateWorkspace}
              className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Create Shared Workspace</h2>
              <input
                type="text"
                required
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                placeholder="e.g. Platform AI Infrastructure"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <input
                type="text"
                value={newWsDesc}
                onChange={(e) => setNewWsDesc(e.target.value)}
                placeholder="Description (optional)"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
              >
                Create Workspace
              </button>
            </form>

            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] divide-y divide-slate-200 dark:divide-[#242934] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] text-xs font-semibold text-slate-900 dark:text-white">
                Your Team Workspaces ({workspaces.length})
              </div>
              {loading ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">Loading workspaces...</div>
              ) : workspaces.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">No workspaces created yet.</div>
              ) : (
                workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => handleSelectWs(ws.id)}
                    className={`w-full text-left px-4 py-3 text-sm transition-colors ${
                      selectedWsId === ws.id
                        ? 'bg-indigo-50/70 dark:bg-indigo-500/15 font-medium text-slate-900 dark:text-white'
                        : 'hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div>{ws.name}</div>
                    {ws.description && <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{ws.description}</div>}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 dark:border-[#242934] pb-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">Shared Workspace Stacks</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Publish your active draft to share it with workspace members.
                </p>
              </div>
              <button
                type="button"
                disabled={!selectedWsId}
                onClick={handlePublishActiveStack}
                className="min-h-[44px] sm:min-h-0 self-start sm:self-auto px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                Publish Current Stack
              </button>
            </div>

            {feedback && (
              <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 p-3 rounded-lg text-xs">
                {feedback}
              </div>
            )}
            {error && (
              <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 p-3 rounded-lg text-xs">
                {error}
              </div>
            )}

            {wsStacks.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-6 text-center">
                No shared stacks in this workspace yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-[#242934] border border-slate-200 dark:border-[#262B36] rounded-xl overflow-hidden">
                {wsStacks.map((st) => (
                  <div key={st.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-white truncate">{st.name}</div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {st.assignments.length} hops · {st.exportPreset}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onLoadTeamStack(st)}
                      className="min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
                    >
                      Load into Editor
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}


interface PaddleJsInstance {
  Environment?: { set: (env: 'sandbox' | 'production') => void };
  Initialize: (opts: { token: string }) => void;
  Checkout: { open: (opts: { transactionId: string }) => void };
}

declare global {
  interface Window {
    Paddle?: PaddleJsInstance;
  }
}

let paddleJsPromise: Promise<PaddleJsInstance> | null = null;

function loadPaddleJs(): Promise<PaddleJsInstance> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Paddle.js requires a browser environment.'));
  }
  if (window.Paddle) {
    return Promise.resolve(window.Paddle);
  }
  if (paddleJsPromise) {
    return paddleJsPromise;
  }
  paddleJsPromise = new Promise<PaddleJsInstance>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://cdn.paddle.com/paddle/v2/paddle.js"]');
    const script = existing ?? document.createElement('script');
    script.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    script.async = true;
    const timeout = window.setTimeout(() => {
      paddleJsPromise = null;
      reject(new Error('Timed out loading Paddle.js v2.'));
    }, 8000);
    script.addEventListener('load', () => {
      window.clearTimeout(timeout);
      if (window.Paddle) {
        resolve(window.Paddle);
      } else {
        paddleJsPromise = null;
        reject(new Error('Paddle.js loaded but window.Paddle is unavailable.'));
      }
    });
    script.addEventListener('error', () => {
      window.clearTimeout(timeout);
      paddleJsPromise = null;
      reject(new Error('Failed to load Paddle.js v2 script.'));
    });
    if (!existing) {
      document.head.appendChild(script);
    }
  });
  return paddleJsPromise;
}

export function BillingAndAccountView({
  uid,
  email,
  entitlements,
  billingEnv,
  paddleConfigured,
  ledger,
  onSignIn,
  onRefreshEntitlements
}: {
  uid: string | null;
  email: string;
  entitlements: EffectiveEntitlements | null;
  billingEnv: 'sandbox' | 'production';
  paddleConfigured: boolean;
  ledger: LedgerRow[];
  onSignIn: () => void;
  onRefreshEntitlements: () => Promise<void>;
}) {
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [showDangerZone, setShowDangerZone] = useState(false);

  if (!uid) {
    return (
      <div className="max-w-lg mx-auto my-8 border border-slate-200 dark:border-[#262B36] rounded-2xl bg-white dark:bg-[#16191F] p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
          <CreditCard className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Billing &amp; Subscription</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Sign in with your Google account to view usage meters, switch plans, download invoices, or export your data.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="inline-flex items-center justify-center gap-2.5 w-full py-2.5 px-4 text-sm font-semibold text-slate-800 dark:text-white bg-white dark:bg-[#1E232D] border border-slate-300 dark:border-[#323A4A] rounded-xl hover:bg-slate-50 dark:hover:bg-[#252B37]"
        >
          <GoogleMark className="w-4 h-4" />
          Sign in with Google
        </button>
      </div>
    );
  }

  const handleCheckout = async (plan: 'pro' | 'team') => {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        mode: 'sandbox' | 'production';
        transactionId: string;
        checkoutUrl?: string | null;
        clientToken?: string | null;
        priceId?: string;
        message?: string;
      }>('/api/billing/checkout', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ plan, billingCycle: cycle })
      });

      if (res.clientToken && res.transactionId) {
        try {
          const paddle = await loadPaddleJs();
          if (res.mode === 'sandbox') {
            paddle.Environment?.set('sandbox');
          }
          paddle.Initialize({ token: res.clientToken });
          paddle.Checkout.open({ transactionId: res.transactionId });
          setMessage(`Paddle ${res.mode} checkout opened (Transaction ${res.transactionId}). Complete payment to activate your plan.`);
          return;
        } catch {
          if (res.checkoutUrl) {
            const opened = window.open(res.checkoutUrl, '_blank', 'noopener,noreferrer');
            if (!opened) window.location.assign(res.checkoutUrl);
            setMessage(`Redirected to Paddle ${res.mode} checkout (Transaction ${res.transactionId}).`);
            return;
          }
        }
      }

      if (res.checkoutUrl) {
        const opened = window.open(res.checkoutUrl, '_blank', 'noopener,noreferrer');
        if (!opened) window.location.assign(res.checkoutUrl);
        setMessage(`Paddle ${res.mode} checkout opened (Transaction ${res.transactionId}).`);
        return;
      }

      setMessage(res.message || `Paddle ${res.mode} transaction ${res.transactionId} created.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/billing/cancel', {
        method: 'POST',
        requireAuth: true
      });
      setMessage(res.message);
      await onRefreshEntitlements();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async () => {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/billing/reconcile', {
        method: 'POST',
        requireAuth: true
      });
      setMessage(res.message);
      await onRefreshEntitlements();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleExportData = async () => {
    try {
      const data = await apiRequest<Record<string, unknown>>('/api/account/export', { requireAuth: true });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ai-stack-studio-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDeleteAccount = async () => {
    if (!uid || deleteConfirm !== 'DELETE_MY_ACCOUNT') return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/account', {
        method: 'DELETE',
        requireAuth: true,
        body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' })
      });
      await purgeUserFirestoreData(uid);
      await signOutAccount();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Billing &amp; Quotas</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Account: <span className="font-medium text-slate-900 dark:text-white">{email}</span> · Mode:{' '}
            <span className="font-mono font-medium">{billingEnv.toUpperCase()}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={handleReconcile}
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#16191F] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Sync Subscription
        </button>
      </div>

      {billingEnv !== 'production' && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 rounded-xl p-3.5 text-xs">
          <strong>Paddle Sandbox Mode: </strong>
          {paddleConfigured
            ? 'Paddle Sandbox API v2 is connected. Checkout opens real Paddle Sandbox transactions and grants entitlements via verified webhooks.'
            : 'Configure PADDLE_API_KEY and plan price IDs (PADDLE_PRICE_ID_PRO / PADDLE_PRICE_ID_TEAM) to open Paddle Sandbox checkout.'}
        </div>
      )}

      {message && (
        <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 rounded-xl p-3 text-xs">
          {message}
        </div>
      )}
      {error && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-xl p-3 text-xs">
          {error}
        </div>
      )}

      {entitlements && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 tabular-nums">
          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Current Plan</div>
            <div className="mt-1 text-xl font-semibold text-slate-900 dark:text-white">
              {PLAN_MATRIX[entitlements.plan].name}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-600 dark:text-slate-400">
              {entitlements.status} · {entitlements.mode}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Health Probes Today</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900 dark:text-white">
              {entitlements.usage.healthProbesToday} / {entitlements.limits.dailyProbes}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Failover Tests Today</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900 dark:text-white">
              {entitlements.usage.failoverTestsToday} / {entitlements.limits.dailyFailoverTests}
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Diagrams This Month</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900 dark:text-white">
              {entitlements.usage.diagramGenerationsUsed} / {entitlements.limits.monthlyDiagrams}
            </div>
          </div>
        </div>
      )}

      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <CreditCard className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Change or Upgrade Plan</span>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-xs">
            <button
              type="button"
              onClick={() => setCycle('monthly')}
              className={`px-2.5 py-1 rounded-md ${
                cycle === 'monthly'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white font-medium'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setCycle('annual')}
              className={`px-2.5 py-1 rounded-md ${
                cycle === 'annual'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white font-medium'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Annual (2 mo free)
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleCheckout('pro')}
            className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            {billingEnv === 'production' ? 'Upgrade to Pro' : 'Test Sandbox Pro'} (${cycle === 'annual' ? '120/yr' : '12/mo'})
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleCheckout('team')}
            className="px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
          >
            {billingEnv === 'production' ? 'Upgrade to Team' : 'Test Sandbox Team'} (${cycle === 'annual' ? '290/yr' : '29/mo'})
          </button>
          {entitlements && entitlements.plan !== 'free' && !entitlements.cancelAtPeriodEnd && (
            <button
              type="button"
              disabled={busy}
              onClick={handleCancel}
              className="px-4 py-2 text-xs font-medium text-rose-700 dark:text-rose-400 bg-white dark:bg-[#1A1E26] border border-rose-200 dark:border-rose-900/60 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              Cancel Subscription
            </button>
          )}
        </div>
      </div>

      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
          Billing History
        </div>
        {ledger.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400">No billing transactions recorded yet.</div>
        ) : (
          <>
            <ul className="divide-y divide-slate-200 dark:divide-[#242934] sm:hidden tabular-nums">
              {ledger.map((row) => (
                <li key={row.id} className="p-4 space-y-1">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="font-mono text-slate-900 dark:text-white">{row.created_at.slice(0, 10)}</span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white shrink-0">
                      ${(row.amount_cents / 100).toFixed(2)}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 break-words">
                    {row.event_type} · {row.plan} ({row.billing_cycle}) · {row.mode}
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-[#242934] text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-4">Date</th>
                    <th className="py-2 px-4">Event</th>
                    <th className="py-2 px-4">Plan</th>
                    <th className="py-2 px-4">Mode</th>
                    <th className="py-2 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#242934] font-mono text-slate-800 dark:text-slate-200">
                  {ledger.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 px-4 whitespace-nowrap">{row.created_at.slice(0, 10)}</td>
                      <td className="py-2 px-4">{row.event_type}</td>
                      <td className="py-2 px-4 whitespace-nowrap">
                        {row.plan} ({row.billing_cycle})
                      </td>
                      <td className="py-2 px-4 whitespace-nowrap">{row.mode}</td>
                      <td className="py-2 px-4 text-right whitespace-nowrap">${(row.amount_cents / 100).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Data Privacy & Account Deletion (Compact & User-Friendly) */}
      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Data Privacy &amp; Export</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Download your account data as JSON or permanently close your account.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportData}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200"
            >
              <Download className="w-3.5 h-3.5" />
              Export Data (JSON)
            </button>
            <button
              type="button"
              onClick={() => setShowDangerZone((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline"
            >
              {showDangerZone ? 'Hide Account Deletion' : 'Delete Account...'}
            </button>
          </div>
        </div>

        {showDangerZone && (
          <div className="border-t border-slate-200 dark:border-[#242934] pt-4 space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400">
              This cancels active subscriptions and permanently deletes your saved stacks, diagrams, and profile. Type{' '}
              <code className="font-mono text-rose-600 dark:text-rose-400">DELETE_MY_ACCOUNT</code> to confirm.
            </p>
            <div className="flex gap-2 max-w-md">
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="DELETE_MY_ACCOUNT"
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={busy || deleteConfirm !== 'DELETE_MY_ACCOUNT'}
                onClick={handleDeleteAccount}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 rounded-lg hover:bg-rose-700 disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Forever
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function AdminConsoleView({
  uid,
  userEmail,
  adminRole,
  canBootstrapAdmin,
  onSignIn,
  onBootstrapped,
  onRefreshCatalog
}: {
  uid: string | null;
  userEmail: string | null;
  adminRole: string | null;
  canBootstrapAdmin: boolean;
  onSignIn: () => void;
  onBootstrapped: () => Promise<void>;
  onRefreshCatalog: () => Promise<void>;
}) {
  const [adminTab, setAdminTab] = useState<'users' | 'tickets' | 'catalog' | 'audit'>('users');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showManualUid, setShowManualUid] = useState(false);

  const [overrideUid, setOverrideUid] = useState('');
  const [overridePlan, setOverridePlan] = useState<PlanId>('pro');
  const [alertProvider, setAlertProvider] = useState(PROVIDER_CATALOG[0].id);
  const [alertSeverity, setAlertSeverity] = useState<'info' | 'warning' | 'critical'>('warning');
  const [alertTitle, setAlertTitle] = useState('');
  const [alertSummary, setAlertSummary] = useState('');

  const loadOverview = async () => {
    if (!adminRole) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<AdminOverview>('/api/admin/overview', { requireAuth: true });
      setOverview(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, [adminRole]);

  const filteredUsers = useMemo(() => {
    if (!overview) return [];
    const q = userSearch.trim().toLowerCase();
    if (!q) return overview.subscriptions;
    return overview.subscriptions.filter(
      (s) =>
        s.email.toLowerCase().includes(q) ||
        s.uid.toLowerCase().includes(q) ||
        s.plan.toLowerCase().includes(q)
    );
  }, [overview, userSearch]);

  const handleBootstrap = async () => {
    setError(null);
    try {
      await apiRequest('/api/admin/bootstrap', { method: 'POST', requireAuth: true });
      await onBootstrapped();
      setMessage('Admin Dashboard activated for your account.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSetUserPlan = async (targetUid: string, targetEmail: string, plan: PlanId) => {
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/api/admin/subscriptions/override', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ targetUid, targetEmail, plan })
      });
      setMessage(`Updated ${targetEmail || targetUid} to ${PLAN_MATRIX[plan].name} plan.`);
      await loadOverview();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleManualOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideUid.trim()) return;
    await handleSetUserPlan(overrideUid.trim(), '', overridePlan);
    setOverrideUid('');
  };

  const handlePublishAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uid) return;
    setError(null);
    try {
      await publishProviderAlert({
        providerId: alertProvider,
        severity: alertSeverity,
        title: alertTitle,
        summary: alertSummary,
        authorId: uid
      });
      setAlertTitle('');
      setAlertSummary('');
      setMessage('Published provider change alert.');
      await onRefreshCatalog();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleVerifyCatalog = async () => {
    setError(null);
    setMessage('Checking reachability across all 13 active AI providers...');
    try {
      const res = await apiRequest<{ results: unknown[] }>('/api/admin/catalog/verify-all', {
        method: 'POST',
        requireAuth: true
      });
      setMessage(`Verified ${res.results.length} active provider endpoints.`);
      await Promise.all([loadOverview(), onRefreshCatalog()]);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDownloadBackup = async () => {
    if (!uid) return;
    setError(null);
    try {
      const { auth } = await import('../lib/firebase');
      const token = await auth.currentUser?.getIdToken();
      const resp = await fetch('/api/admin/backup', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!resp.ok) throw new Error(`Backup failed (${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ai-stack-studio-backup-${Date.now()}.db`;
      a.click();
      URL.revokeObjectURL(url);
      setMessage('Downloaded SQLite database backup.');
      await loadOverview();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!uid) {
    return (
      <div className="max-w-lg mx-auto my-8 border border-slate-200 dark:border-[#262B36] rounded-2xl bg-white dark:bg-[#16191F] p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
          <Shield className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Admin Dashboard</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Sign in with your Google administrator account to manage users, support tickets, provider alerts, and database backups.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="inline-flex items-center justify-center gap-2.5 w-full py-2.5 px-4 text-sm font-semibold text-slate-800 dark:text-white bg-white dark:bg-[#1E232D] border border-slate-300 dark:border-[#323A4A] rounded-xl hover:bg-slate-50 dark:hover:bg-[#252B37]"
        >
          <GoogleMark className="w-4 h-4" />
          Sign in with Google
        </button>
      </div>
    );
  }

  if (!adminRole) {
    return (
      <div className="max-w-xl mx-auto my-6 border border-slate-200 dark:border-[#262B36] rounded-2xl bg-white dark:bg-[#16191F] p-7 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-white">Admin Dashboard Setup</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Signed in as {userEmail}
            </p>
          </div>
        </div>

        {error && (
          <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 p-3 rounded-lg text-xs">
            {error}
          </div>
        )}

        {canBootstrapAdmin ? (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              No administrator has been set up yet for this workspace. Activate the Super Admin role on your Google account to manage user plans, reply to support tickets, verify provider endpoints, and download database backups.
            </p>
            <button
              type="button"
              onClick={handleBootstrap}
              className="w-full sm:w-auto px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 transition-colors"
            >
              Activate Admin Dashboard
            </button>
          </>
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Your account ({userEmail}) does not currently have administrator permissions. Ask an existing Super Admin to grant access or check `BOOTSTRAP_ADMIN_EMAIL`.
          </p>
        )}
      </div>
    );
  }

  const openTicketCount = overview?.tickets.filter((t) => t.status !== 'resolved').length ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Admin Dashboard</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Role: <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">{adminRole}</span> ·{' '}
            {userEmail}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleVerifyCatalog}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#16191F] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
          >
            <Activity className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Verify All Providers
          </button>
          {adminRole === 'super_admin' && (
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200"
            >
              <DatabaseIcon className="w-3.5 h-3.5" />
              Download DB Backup
            </button>
          )}
        </div>
      </div>

      {message && (
        <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 p-3 rounded-xl text-xs">
          {message}
        </div>
      )}
      {error && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 p-3 rounded-xl text-xs">
          {error}
        </div>
      )}

      {loading || !overview ? (
        <div className="text-sm text-slate-500 dark:text-slate-400 py-8">Loading admin metrics...</div>
      ) : (
        <>
          {/* 4-Up KPI Summary */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 tabular-nums">
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Estimated MRR</div>
              <div className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                ${overview.analytics.estimatedMrrUsd}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Registered Users</div>
              <div className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                {overview.analytics.totalUsers}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Paid Plans (Pro / Team)</div>
              <div className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                {(overview.analytics.counts.pro ?? 0) + (overview.analytics.counts.team ?? 0)}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Open Support Tickets</div>
              <div className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                {openTicketCount}
              </div>
            </div>
          </div>

          {/* Admin Section Tabs */}
          <ScrollTabs activeKey={adminTab} ariaLabel="Admin console sections" className="w-full sm:w-auto">
            {(
              [
                ['users', 'Users & Plans', Users],
                ['tickets', `Support Queue (${openTicketCount})`, MessageSquare],
                ['catalog', 'Provider Alerts', AlertTriangle],
                ['audit', 'Audit Log & System', Shield]
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={adminTab === id}
                onClick={() => setAdminTab(id)}
                className={`min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 snap-start ${
                  adminTab === id
                    ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                {label}
              </button>
            ))}
          </ScrollTabs>

          {/* Tab 1: Friendly Users & Plans Table */}
          {adminTab === 'users' && (
            <div className="space-y-4">
              <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
                <div className="p-4 border-b border-slate-200 dark:border-[#262B36] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder="Filter users by email or plan..."
                      className="w-full h-11 sm:h-9 pl-9 pr-3 text-base sm:text-xs bg-slate-50 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowManualUid((v) => !v)}
                    className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline self-start sm:self-auto"
                  >
                    {showManualUid ? 'Hide Manual UID Override' : 'Grant by UID...'}
                  </button>
                </div>

                {showManualUid && (
                  <form
                    onSubmit={handleManualOverride}
                    className="p-4 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="text"
                      required
                      value={overrideUid}
                      onChange={(e) => setOverrideUid(e.target.value)}
                      placeholder="Paste Firebase UID"
                      className="flex-1 min-w-[200px] h-11 sm:h-9 px-3 text-base sm:text-xs font-mono bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
                    />
                    <select
                      value={overridePlan}
                      onChange={(e) => setOverridePlan(e.target.value as PlanId)}
                      className="h-11 sm:h-9 px-3 text-base sm:text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                    >
                      <option value="free">Free</option>
                      <option value="pro">Pro</option>
                      <option value="team">Team</option>
                    </select>
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
                    >
                      Apply Plan
                    </button>
                  </form>
                )}

                {filteredUsers.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No users found yet. Users appear here automatically when they sign in with Google.
                  </div>
                ) : (
                  <div className="relative after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-8 after:bg-gradient-to-l after:from-white dark:after:from-[#16191F] after:to-transparent md:after:hidden">
                    <div
                      tabIndex={0}
                      role="region"
                      aria-label="Admin users table, scrollable"
                      className="overflow-x-auto"
                    >
                    <table className="w-full min-w-[640px] text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-4 font-semibold sticky left-0 bg-slate-50 dark:bg-[#1A1E26] z-10">User Email</th>
                          <th className="py-2.5 px-3 font-semibold">Plan</th>
                          <th className="py-2.5 px-3 font-semibold">Status &amp; Mode</th>
                          <th className="py-2.5 px-4 text-right font-semibold">Quick Plan Change</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#242934] tabular-nums">
                        {filteredUsers.map((sub) => (
                          <tr key={sub.uid} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                            <td className="py-3 px-4 sticky left-0 bg-white dark:bg-[#16191F] z-10">
                              <div className="font-medium text-slate-900 dark:text-white">
                                {sub.email || 'Email unavailable'}
                              </div>
                              <div className="text-[11px] font-mono text-slate-400 truncate max-w-[200px]">
                                {sub.uid}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                              {PLAN_MATRIX[sub.plan]?.name ?? sub.plan}
                            </td>
                            <td className="py-3 px-3 text-slate-600 dark:text-slate-400 font-mono whitespace-nowrap">
                              {sub.status} · {sub.mode}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {(['free', 'pro', 'team'] as const).map((planChoice) => (
                                  <button
                                    key={planChoice}
                                    type="button"
                                    disabled={sub.plan === planChoice}
                                    onClick={() => handleSetUserPlan(sub.uid, sub.email, planChoice)}
                                    className={`min-h-[40px] sm:min-h-0 px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                                      sub.plan === planChoice
                                        ? 'bg-indigo-600 text-white cursor-default'
                                        : 'border border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
                                    }`}
                                  >
                                    {PLAN_MATRIX[planChoice].name}
                                  </button>
                                ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 2: Support Tickets */}
          {adminTab === 'tickets' && (
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
                Customer Support Inbox ({overview.tickets.length})
              </div>
              <div className="divide-y divide-slate-200 dark:divide-[#242934]">
                {overview.tickets.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                    No support tickets in the queue.
                  </div>
                ) : (
                  overview.tickets.map((t) => (
                    <div key={t.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-slate-900 dark:text-white">{t.subject}</span>
                          <span className="font-mono text-slate-500 dark:text-slate-400">
                            {t.email} · {t.status} · {t.priority}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">{t.message}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {(['in_progress', 'resolved'] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            disabled={t.status === st}
                            onClick={async () => {
                              await apiRequest(`/api/admin/tickets/${t.id}`, {
                                method: 'PATCH',
                                requireAuth: true,
                                body: JSON.stringify({ status: st, adminNotes: 'Updated via Admin Dashboard' })
                              });
                              await loadOverview();
                            }}
                            className="px-3 py-1.5 border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 disabled:opacity-40"
                          >
                            {st === 'in_progress' ? 'In Progress' : 'Resolve'}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Tab 3: Provider Change Alerts */}
          {adminTab === 'catalog' && (
            <form
              onSubmit={handlePublishAlert}
              className="max-w-2xl border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Publish Provider Change Alert</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Notify users in the Providers directory about rate-limit changes, deprecations, or free-tier updates.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={alertProvider}
                  onChange={(e) => setAlertProvider(e.target.value)}
                  className="px-3 py-2 text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                >
                  {PROVIDER_CATALOG.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <select
                  value={alertSeverity}
                  onChange={(e) => setAlertSeverity(e.target.value as 'info' | 'warning' | 'critical')}
                  className="px-3 py-2 text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                >
                  <option value="info">Info Notice</option>
                  <option value="warning">Rate Limit Warning</option>
                  <option value="critical">Critical / Sunset</option>
                </select>
              </div>
              <input
                type="text"
                required
                value={alertTitle}
                onChange={(e) => setAlertTitle(e.target.value)}
                placeholder="Alert headline (e.g. Groq updated 70B TPM limit)"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <textarea
                rows={3}
                required
                value={alertSummary}
                onChange={(e) => setAlertSummary(e.target.value)}
                placeholder="Actionable migration or limit detail..."
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
              >
                Publish Alert to Directory
              </button>
            </form>
          )}

          {/* Tab 4: Audit Log & Storage */}
          {adminTab === 'audit' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-4 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3 text-xs">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Database Health</h2>
                <div className="space-y-2 tabular-nums">
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">SQLite Integrity</span>
                    <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400 text-right min-w-0 break-words">
                      {overview.storage.integrityOk ? 'Healthy' : 'Check Needed'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">Schema Migrations</span>
                    <span className="font-mono text-slate-900 dark:text-white text-right shrink-0">v{overview.storage.migrationCount}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">Storage Mode</span>
                    <span className="font-mono text-slate-900 dark:text-white text-right min-w-0 truncate">
                      {overview.storage.persistenceMode}
                    </span>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-8 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
                  Immutable Admin Audit Trail ({overview.auditLogs.length})
                </div>
                <div className="divide-y divide-slate-200 dark:divide-[#242934] max-h-80 overflow-y-auto font-mono text-xs">
                  {overview.auditLogs.length === 0 ? (
                    <div className="p-6 text-center text-slate-500 dark:text-slate-400 font-sans">
                      No administrative actions logged yet.
                    </div>
                  ) : (
                    overview.auditLogs.map((log) => (
                      <div key={log.id} className="p-3.5 flex justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-slate-900 dark:text-white font-medium break-words">{log.action}</div>
                          <div className="text-slate-500 dark:text-slate-400 truncate">by {log.actor_email}</div>
                        </div>
                        <div className="text-slate-400 dark:text-slate-500 shrink-0 whitespace-nowrap">{log.created_at.slice(0, 19)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
