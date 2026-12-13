import { useEffect, useState } from 'react';
import {
  CreditCard,
  Database as DatabaseIcon,
  Download,
  RefreshCw,
  Shield,
  Trash2,
  Users
} from 'lucide-react';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from '../shared/plans';
import { PROVIDER_CATALOG } from '../shared/catalog';
import { apiRequest } from '../lib/api';
import type { StackAssignment, ExportPreset } from '../lib/exporters';
import {
  createTeamWorkspace,
  listOwnedWorkspaces,
  listWorkspaceStacks,
  publishProviderAlert,
  publishStackToWorkspace,
  purgeUserFirestoreData,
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
    persistenceMode: string;
    integrityOk: boolean;
    migrationCount: number;
    storageWarning: string | null;
  };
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
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#242934] pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">Shared Workspace Stacks</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Publish your active draft to share it with workspace members.
                </p>
              </div>
              <button
                type="button"
                disabled={!selectedWsId}
                onClick={handlePublishActiveStack}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-40"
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
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">{st.name}</div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        {st.assignments.length} hops · {st.exportPreset}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onLoadTeamStack(st)}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200"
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

export function BillingAndAccountView({
  uid,
  email,
  entitlements,
  billingEnv,
  paddleConfigured,
  ledger,
  onRefreshEntitlements
}: {
  uid: string | null;
  email: string;
  entitlements: EffectiveEntitlements | null;
  billingEnv: 'sandbox' | 'production';
  paddleConfigured: boolean;
  ledger: LedgerRow[];
  onRefreshEntitlements: () => Promise<void>;
}) {
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');

  const handleCheckout = async (plan: 'pro' | 'team') => {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiRequest<{ message?: string; mode: string }>('/api/billing/checkout', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ plan, billingCycle: cycle })
      });
      setMessage(res.message || `Checkout ready (${res.mode} mode).`);
      await onRefreshEntitlements();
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
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Billing, Quotas &amp; Account Lifecycle</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Signed in as <span className="font-mono text-slate-900 dark:text-white">{email}</span> · Billing environment:{' '}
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
          Reconcile Subscription
        </button>
      </div>

      {billingEnv !== 'production' && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 rounded-xl p-3.5 text-xs">
          <strong>Sandbox Billing Mode Active: </strong>
          {paddleConfigured
            ? 'Paddle sandbox webhooks active.'
            : 'Merchant keys not yet configured—upgrades run through the isolated Sandbox Checkout Simulator and cannot grant live production access.'}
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
            <div className="text-xs text-slate-500 dark:text-slate-400">Active Plan</div>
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
            <span>Manage Subscription</span>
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
            {billingEnv === 'production' ? 'Subscribe Pro' : 'Activate Sandbox Pro'} (${cycle === 'annual' ? '120/yr' : '12/mo'})
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleCheckout('team')}
            className="px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50"
          >
            {billingEnv === 'production' ? 'Subscribe Team' : 'Activate Sandbox Team'} (${cycle === 'annual' ? '290/yr' : '29/mo'})
          </button>
          {entitlements && entitlements.plan !== 'free' && !entitlements.cancelAtPeriodEnd && (
            <button
              type="button"
              disabled={busy}
              onClick={handleCancel}
              className="px-4 py-2 text-xs font-medium text-rose-700 dark:text-rose-400 bg-white dark:bg-[#1A1E26] border border-rose-200 dark:border-rose-900/60 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              Cancel at Period End
            </button>
          )}
        </div>
      </div>

      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
          Billing Ledger
        </div>
        {ledger.length === 0 ? (
          <div className="p-4 text-xs text-slate-500 dark:text-slate-400">No billing transactions recorded yet.</div>
        ) : (
          <table className="w-full text-left text-xs border-collapse tabular-nums">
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
                  <td className="py-2 px-4">{row.created_at.slice(0, 10)}</td>
                  <td className="py-2 px-4">{row.event_type}</td>
                  <td className="py-2 px-4">
                    {row.plan} ({row.billing_cycle})
                  </td>
                  <td className="py-2 px-4">{row.mode}</td>
                  <td className="py-2 px-4 text-right">${(row.amount_cents / 100).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Export Personal Data</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Download a machine-readable JSON archive of your subscription, usage history, probes, and support tickets.
          </p>
          <button
            type="button"
            onClick={handleExportData}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200"
          >
            <Download className="w-3.5 h-3.5" />
            Export My Data (JSON)
          </button>
        </div>

        <div className="border border-rose-200 dark:border-rose-900/50 rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-rose-900 dark:text-rose-300 flex items-center gap-1.5">
            <Trash2 className="w-4 h-4" />
            Delete Account &amp; Purge Data
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Cancels active subscriptions, purges server usage/billing profiles, and deletes your cloud stacks and diagrams. Type{' '}
            <code className="font-mono text-rose-700 dark:text-rose-400">DELETE_MY_ACCOUNT</code> to confirm.
          </p>
          <div className="flex gap-2">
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
              className="px-3.5 py-1.5 text-xs font-semibold text-white bg-rose-600 rounded-lg hover:bg-rose-700 disabled:opacity-40"
            >
              Delete Account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdminConsoleView({
  uid,
  adminRole,
  canBootstrapAdmin,
  onBootstrapped,
  onRefreshCatalog
}: {
  uid: string | null;
  adminRole: string | null;
  canBootstrapAdmin: boolean;
  onBootstrapped: () => Promise<void>;
  onRefreshCatalog: () => Promise<void>;
}) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const handleBootstrap = async () => {
    setError(null);
    try {
      await apiRequest('/api/admin/bootstrap', { method: 'POST', requireAuth: true });
      await onBootstrapped();
      setMessage('Super Admin RBAC role bootstrapped and logged to audit trail.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/subscriptions/override', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ targetUid: overrideUid.trim(), plan: overridePlan })
      });
      setOverrideUid('');
      setMessage(`Updated subscription for ${overrideUid} to ${overridePlan}.`);
      await loadOverview();
    } catch (err) {
      setError((err as Error).message);
    }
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
      setMessage('Published provider intelligence alert to Firestore.');
      await onRefreshCatalog();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleVerifyCatalog = async () => {
    setError(null);
    setMessage('Running allowlisted endpoint verification across active catalog...');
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
      setMessage('Downloaded hot SQLite online backup snapshot.');
      await loadOverview();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!adminRole) {
    return (
      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 space-y-4 max-w-xl">
        <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
          <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <span>Admin RBAC Access Control</span>
        </div>
        {error && (
          <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 p-3 rounded-lg text-xs">
            {error}
          </div>
        )}
        {canBootstrapAdmin ? (
          <>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No administrator role is claimed in SQLite yet. Claim the one-time Super Admin role for your verified account.
            </p>
            <button
              type="button"
              onClick={handleBootstrap}
              className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
            >
              Bootstrap Super Admin Role
            </button>
          </>
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Your account does not hold an active admin role in `admin_roles`. Contact a Super Admin to grant access.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Admin Operations &amp; Audit Console</h1>
          <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">Active Role: {adminRole}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleVerifyCatalog}
            className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#16191F] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
          >
            Run Catalog Verification
          </button>
          {adminRole === 'super_admin' && (
            <button
              type="button"
              onClick={handleDownloadBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200"
            >
              <DatabaseIcon className="w-3.5 h-3.5" />
              Download Hot SQLite Backup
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
        <div className="text-sm text-slate-500 dark:text-slate-400">Loading admin metrics...</div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 tabular-nums">
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Estimated MRR</div>
              <div className="mt-1 text-2xl font-semibold font-mono text-slate-900 dark:text-white">
                ${overview.analytics.estimatedMrrUsd}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Tracked Accounts</div>
              <div className="mt-1 text-2xl font-semibold font-mono text-slate-900 dark:text-white">
                {overview.analytics.totalUsers}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Pro / Team Subs</div>
              <div className="mt-1 text-2xl font-semibold font-mono text-slate-900 dark:text-white">
                {(overview.analytics.counts.pro ?? 0) + (overview.analytics.counts.team ?? 0)}
              </div>
            </div>
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">SQLite Migrations</div>
              <div className="mt-1 text-2xl font-semibold font-mono text-slate-900 dark:text-white">
                v{overview.storage.migrationCount} · {overview.storage.integrityOk ? 'OK' : 'ERR'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleOverride}
              className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Subscription Entitlement Override
              </h2>
              <input
                type="text"
                required
                value={overrideUid}
                onChange={(e) => setOverrideUid(e.target.value)}
                placeholder="Target Firebase UID (e.g. from subscriptions table)"
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <div className="flex gap-2">
                <select
                  value={overridePlan}
                  onChange={(e) => setOverridePlan(e.target.value as PlanId)}
                  className="px-3 py-2 text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                >
                  <option value="free">Free</option>
                  <option value="pro">Pro</option>
                  <option value="team">Team</option>
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
                >
                  Apply &amp; Audit Log
                </button>
              </div>
            </form>

            <form
              onSubmit={handlePublishAlert}
              className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Publish Provider Change Alert</h2>
              <div className="grid grid-cols-2 gap-2">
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
                  <option value="info">Info</option>
                  <option value="warning">Warning</option>
                  <option value="critical">Critical</option>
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
              <input
                type="text"
                required
                value={alertSummary}
                onChange={(e) => setAlertSummary(e.target.value)}
                placeholder="Actionable migration or limit detail..."
                className="w-full px-3 py-2 text-xs bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white dark:text-slate-900 bg-slate-900 dark:bg-white rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200"
              >
                Publish Alert
              </button>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
                Support Tickets ({overview.tickets.length})
              </div>
              <div className="divide-y divide-slate-200 dark:divide-[#242934] max-h-72 overflow-y-auto">
                {overview.tickets.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 dark:text-slate-400">No tickets in queue.</div>
                ) : (
                  overview.tickets.map((t) => (
                    <div key={t.id} className="p-3.5 text-xs space-y-1.5">
                      <div className="flex justify-between">
                        <span className="font-semibold text-slate-900 dark:text-white">{t.subject}</span>
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          {t.status} · {t.priority}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400">{t.message}</p>
                      <div className="flex gap-2 pt-1">
                        {(['in_progress', 'resolved'] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/admin/tickets/${t.id}`, {
                                method: 'PATCH',
                                requireAuth: true,
                                body: JSON.stringify({ status: st, adminNotes: 'Updated via Admin Console' })
                              });
                              await loadOverview();
                            }}
                            className="px-2 py-1 border border-slate-200 dark:border-[#262B36] rounded-md hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200"
                          >
                            Mark {st}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-xs font-semibold text-slate-900 dark:text-white">
                Immutable Admin Audit Trail ({overview.auditLogs.length})
              </div>
              <div className="divide-y divide-slate-200 dark:divide-[#242934] max-h-72 overflow-y-auto font-mono text-xs">
                {overview.auditLogs.map((log) => (
                  <div key={log.id} className="p-3 flex justify-between gap-2">
                    <div>
                      <div className="text-slate-900 dark:text-white font-medium">{log.action}</div>
                      <div className="text-slate-500 dark:text-slate-400">by {log.actor_email}</div>
                    </div>
                    <div className="text-slate-400 dark:text-slate-500 shrink-0">{log.created_at.slice(0, 19)}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
