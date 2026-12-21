import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calculator,
  Check,
  Copy,
  GitBranch,
  History,
  Layers,
  Play,
  RotateCcw,
  Save,
  Trash2
} from 'lucide-react';
import { PROVIDER_BY_ID, PROVIDER_CATALOG } from '../shared/catalog';
import {
  generateStackExport,
  type ExportPreset,
  type StackAssignment,
  type StackRole
} from '../lib/exporters';
import { apiRequest } from '../lib/api';
import {
  listStackVersions,
  saveUserStack,
  type CloudStack,
  type CloudStackVersion
} from '../lib/firestoreStore';
import type { EffectiveEntitlements } from '../../server/quota';
import { ProviderBrandTile } from './ProviderBrandTile';
import { ScrollTabs } from './ScrollTabs';

const STACK_ROLES: StackRole[] = [
  'Primary Reasoning',
  'Fast Coding',
  'Long-Context Synthesis',
  'Embeddings & RAG',
  'Vision & Multimodal'
];

interface FailoverResult {
  hopIndex: number;
  providerId: string;
  providerName: string;
  modelId: string;
  usedTestKey: boolean;
  httpStatus: number | null;
  latencyMs: number;
  status: 'passed' | 'gateway_reachable_no_key' | 'rate_limited' | 'failed';
  detail: string;
}

interface Props {
  uid: string | null;
  entitlements: EffectiveEntitlements | null;
  savedStacks: CloudStack[];
  activeStackId: string;
  stackName: string;
  stackDescription: string;
  exportPreset: ExportPreset;
  assignments: StackAssignment[];
  onChangeMeta: (patch: { name?: string; description?: string; exportPreset?: ExportPreset }) => void;
  onChangeAssignments: (next: StackAssignment[]) => void;
  onSelectSavedStack: (stack: CloudStack) => void;
  onNewDraft: () => void;
  onRefreshStacks: () => Promise<void>;
  onRefreshEntitlements: () => Promise<void>;
  onSendToLayerStudio: () => void;
  onRequireSignIn: () => void;
  onLoadSampleStack: () => void;
}

export function StackBuilderView({
  uid,
  entitlements,
  savedStacks,
  activeStackId,
  stackName,
  stackDescription,
  exportPreset,
  assignments,
  onChangeMeta,
  onChangeAssignments,
  onSelectSavedStack,
  onNewDraft,
  onRefreshStacks,
  onRefreshEntitlements,
  onSendToLayerStudio,
  onRequireSignIn,
  onLoadSampleStack
}: Props) {
  const [subTab, setSubTab] = useState<'builder' | 'failover' | 'cost' | 'versions'>('builder');
  const [commitMessage, setCommitMessage] = useState('Updated fallback routing');
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const [testKeys, setTestKeys] = useState<Record<string, string>>({});
  const [testingFailover, setTestingFailover] = useState(false);
  const [failoverResults, setFailoverResults] = useState<FailoverResult[] | null>(null);
  const [failoverError, setFailoverError] = useState<string | null>(null);

  const [dailyRequests, setDailyRequests] = useState(2500);
  const [avgInputTokens, setAvgInputTokens] = useState(1400);
  const [avgOutputTokens, setAvgOutputTokens] = useState(450);

  const [versions, setVersions] = useState<CloudStackVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);

  const activeProviders = PROVIDER_CATALOG.filter((p) => p.tierCategory !== 'graveyard');
  const sortedAssignments = useMemo(
    () => [...assignments].sort((a, b) => a.priority - b.priority),
    [assignments]
  );

  const generatedCode = useMemo(
    () => generateStackExport(stackName || 'My AI Stack', sortedAssignments, exportPreset),
    [stackName, sortedAssignments, exportPreset]
  );

  const costComparison = useMemo(() => {
    const monthlyReqs = dailyRequests * 30;
    const inputM = (monthlyReqs * avgInputTokens) / 1_000_000;
    const outputM = (monthlyReqs * avgOutputTokens) / 1_000_000;

    const baselineFrontierUsd = inputM * 2.5 + outputM * 10.0;
    const primaryProvider = PROVIDER_BY_ID.get(sortedAssignments[0]?.providerId || 'groq');
    const paidEquivalentUsd =
      inputM * (primaryProvider?.paidComparisonInputPer1M ?? 0.6) +
      outputM * (primaryProvider?.paidComparisonOutputPer1M ?? 0.8);

    const totalDailyFreeCapacity = sortedAssignments.reduce((acc, a) => {
      const p = PROVIDER_BY_ID.get(a.providerId);
      return acc + (p?.rpdLimit ?? 500);
    }, 0);

    const coveredByFreeTier = dailyRequests <= totalDailyFreeCapacity;
    return {
      monthlyReqs,
      baselineFrontierUsd,
      paidEquivalentUsd,
      totalDailyFreeCapacity,
      coveredByFreeTier,
      estimatedMonthlySavings: coveredByFreeTier
        ? baselineFrontierUsd
        : Math.max(0, baselineFrontierUsd - paidEquivalentUsd * 0.35)
    };
  }, [dailyRequests, avgInputTokens, avgOutputTokens, sortedAssignments]);

  const handleMove = (id: string, dir: 'up' | 'down') => {
    const idx = sortedAssignments.findIndex((a) => a.id === id);
    if (idx === -1) return;
    const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= sortedAssignments.length) return;
    const copy = [...sortedAssignments];
    const tmp = copy[idx];
    copy[idx] = copy[swapIdx];
    copy[swapIdx] = tmp;
    onChangeAssignments(copy.map((item, i) => ({ ...item, priority: i + 1 })));
  };

  const handleRemove = (id: string) => {
    onChangeAssignments(
      sortedAssignments.filter((a) => a.id !== id).map((item, i) => ({ ...item, priority: i + 1 }))
    );
  };

  const handleAddBlankHop = () => {
    if (sortedAssignments.length >= 12) return;
    const fallbackProvider = activeProviders[sortedAssignments.length % activeProviders.length];
    onChangeAssignments([
      ...sortedAssignments,
      {
        id: `hop_${Date.now()}`,
        role: STACK_ROLES[sortedAssignments.length % STACK_ROLES.length],
        providerId: fallbackProvider.id,
        modelId: fallbackProvider.featuredModels[0],
        priority: sortedAssignments.length + 1
      }
    ]);
  };

  const handleSaveStack = async () => {
    if (!uid) {
      onRequireSignIn();
      return;
    }
    setSaveError(null);
    setSaveFeedback(null);

    const existing = savedStacks.find((s) => s.id === activeStackId);
    const maxStacks = entitlements?.limits.maxSavedStacks ?? 1;
    if (!existing && savedStacks.length >= maxStacks) {
      setSaveError(
        `Free plan allows ${maxStacks} saved cloud stack. Upgrade to Pro for unlimited stacks and version history.`
      );
      return;
    }

    setSaving(true);
    try {
      const nextVersion = existing ? existing.currentVersion + 1 : 1;
      const canSnapshot = Boolean(entitlements?.limits.versionControl);
      await saveUserStack({
        uid,
        stackId: activeStackId,
        name: stackName,
        description: stackDescription,
        exportPreset,
        assignments: sortedAssignments,
        commitMessage,
        isNew: !existing,
        nextVersion,
        saveVersionSnapshot: canSnapshot
      });
      await onRefreshStacks();
      setSaveFeedback(
        canSnapshot
          ? `Saved stack & recorded version v${nextVersion} in cloud.`
          : 'Saved stack to cloud.'
      );
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleLoadVersions = async () => {
    if (!uid) return;
    setLoadingVersions(true);
    try {
      const list = await listStackVersions(uid, activeStackId);
      setVersions(list);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleRunFailoverTest = async () => {
    if (!uid) {
      onRequireSignIn();
      return;
    }
    setTestingFailover(true);
    setFailoverError(null);
    setFailoverResults(null);
    try {
      const data = await apiRequest<{ results: FailoverResult[] }>('/api/monitor/failover-test', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          hops: sortedAssignments.map((a) => ({
            providerId: a.providerId,
            modelId: a.modelId,
            apiKey: testKeys[a.id] || undefined
          }))
        })
      });
      setFailoverResults(data.results);
      await onRefreshEntitlements();
    } catch (err) {
      setFailoverError((err as Error).message);
    } finally {
      setTestingFailover(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Stack Builder, Failover Lab &amp; Cost Modeling
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Configure multi-provider fallback order, run fair-use endpoint validation, estimate monthly savings, and export production configs.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onLoadSampleStack}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5"
          >
            Load Sample Stack
          </button>
          <button
            type="button"
            onClick={onSendToLayerStudio}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5"
          >
            <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            Diagram Stack
          </button>
          <button
            type="button"
            disabled={saving || sortedAssignments.length === 0}
            onClick={handleSaveStack}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save to Cloud'}
          </button>
        </div>
      </div>

      {saveFeedback && (
        <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 rounded-xl px-4 py-2.5 text-xs">
          {saveFeedback}
        </div>
      )}
      {saveError && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-xl px-4 py-2.5 text-xs">
          {saveError}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <ScrollTabs activeKey={subTab} ariaLabel="Stack Builder sections" className="w-full sm:w-auto">
          {(
            [
              ['builder', 'Routing & Configs', GitBranch],
              ['failover', 'Failover Tester', Play],
              ['cost', 'Cost Calculator', Calculator],
              ['versions', 'Version History', History]
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={subTab === id}
              onClick={() => {
                setSubTab(id);
                if (id === 'versions') handleLoadVersions();
              }}
              className={`min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 snap-start ${
                subTab === id
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              {label}
            </button>
          ))}
        </ScrollTabs>

        {savedStacks.length > 0 && (
          <div className="flex items-center gap-2">
            <select
              value={savedStacks.some((s) => s.id === activeStackId) ? activeStackId : ''}
              onChange={(e) => {
                const match = savedStacks.find((s) => s.id === e.target.value);
                if (match) onSelectSavedStack(match);
              }}
              className="h-11 sm:h-9 px-2.5 text-base sm:text-xs bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-700 dark:text-slate-200 min-w-0"
            >
              <option value="" disabled>
                Switch saved stack ({savedStacks.length})
              </option>
              {savedStacks.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} (v{s.currentVersion})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onNewDraft}
              className="min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#16191F] whitespace-nowrap shrink-0"
            >
              New Draft
            </button>
          </div>
        )}
      </div>

      {subTab === 'builder' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Stack Metadata & Failover Priority Chain */}
          <div className="xl:col-span-7 space-y-4">
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Stack Name
                  </label>
                  <input
                    type="text"
                    value={stackName}
                    onChange={(e) => onChangeMeta({ name: e.target.value })}
                    maxLength={80}
                    className="w-full h-11 sm:h-9 px-3 py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Version Note {entitlements?.limits.versionControl ? '' : '(Pro)'}
                  </label>
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    maxLength={160}
                    className="w-full h-11 sm:h-9 px-3 py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600/30"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Architecture Summary
                </label>
                <input
                  type="text"
                  value={stackDescription}
                  onChange={(e) => onChangeMeta({ description: e.target.value })}
                  maxLength={400}
                  placeholder="e.g. Groq primary LPU route failing over to Cerebras and OpenRouter :free"
                  className="w-full h-11 sm:h-9 px-3 py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600/30"
                />
              </div>
            </div>

            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
              <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-[#262B36] bg-slate-50 dark:bg-[#1A1E26] flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 dark:text-white min-w-0">
                  Fallback Priority Chain ({sortedAssignments.length} / 12 hops)
                </span>
                <button
                  type="button"
                  onClick={handleAddBlankHop}
                  className="min-h-[44px] sm:min-h-0 inline-flex items-center text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
                >
                  + Add Provider Hop
                </button>
              </div>

              {sortedAssignments.length === 0 ? (
                <div className="p-8 text-center space-y-3">
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Your stack chain has no providers yet. Add providers from the Directory or load a working sample stack.
                  </p>
                  <button
                    type="button"
                    onClick={onLoadSampleStack}
                    className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
                  >
                    Load 3-Provider Sample Stack
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-[#242934]">
                  {sortedAssignments.map((hop, idx) => {
                    const provider = PROVIDER_BY_ID.get(hop.providerId);
                    const models = provider?.featuredModels ?? [hop.modelId];
                    return (
                      <div key={hop.id} className="p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-mono text-xs font-semibold text-slate-400 w-6 tabular-nums">
                            #{idx + 1}
                          </span>
                          <ProviderBrandTile providerId={hop.providerId} name={provider?.name ?? hop.providerId} size="sm" />
                        </div>

                        <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-2">
                          <select
                            value={hop.role}
                            onChange={(e) =>
                              onChangeAssignments(
                                sortedAssignments.map((a) =>
                                  a.id === hop.id ? { ...a, role: e.target.value as StackRole } : a
                                )
                              )
                            }
                            className="w-full min-w-0 h-11 sm:h-9 px-2.5 text-base sm:text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                          >
                            {STACK_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>

                          <select
                            value={hop.providerId}
                            onChange={(e) => {
                              const nextProv = PROVIDER_BY_ID.get(e.target.value);
                              onChangeAssignments(
                                sortedAssignments.map((a) =>
                                  a.id === hop.id
                                    ? {
                                        ...a,
                                        providerId: e.target.value,
                                        modelId: nextProv?.featuredModels[0] ?? a.modelId
                                      }
                                    : a
                                )
                              );
                            }}
                            className="w-full min-w-0 h-11 sm:h-9 px-2.5 text-base sm:text-xs border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                          >
                            {activeProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>

                          <select
                            value={hop.modelId}
                            onChange={(e) =>
                              onChangeAssignments(
                                sortedAssignments.map((a) =>
                                  a.id === hop.id ? { ...a, modelId: e.target.value } : a
                                )
                              )
                            }
                            className="w-full min-w-0 h-11 sm:h-9 px-2.5 text-base sm:text-xs font-mono border border-slate-200 dark:border-[#262B36] rounded-lg bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
                          >
                            {models.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleMove(hop.id, 'up')}
                            disabled={idx === 0}
                            aria-label="Move hop up"
                            className="size-11 sm:size-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 disabled:opacity-30"
                            title="Move up"
                          >
                            <ArrowUp className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleMove(hop.id, 'down')}
                            disabled={idx === sortedAssignments.length - 1}
                            aria-label="Move hop down"
                            className="size-11 sm:size-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 disabled:opacity-30"
                            title="Move down"
                          >
                            <ArrowDown className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemove(hop.id)}
                            aria-label="Remove hop"
                            className="size-11 sm:size-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                            title="Remove"
                          >
                            <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Live Config Exporter */}
          <div className="xl:col-span-5 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#262B36] bg-slate-50 dark:bg-[#1A1E26] flex items-center justify-between gap-2 min-w-0">
              <ScrollTabs
                activeKey={exportPreset}
                ariaLabel="Export format"
                bleed={false}
                pillTrack={false}
                fadeFromClass="after:from-slate-50 dark:after:from-[#1A1E26]"
                className="flex-1 min-w-0"
              >
                {(
                  [
                    ['env-template', '.env'],
                    ['openai-sdk', 'TypeScript', true],
                    ['python-rotator', 'Python', true],
                    ['claude-code', 'Claude Code', true],
                    ['cursor', 'Cursor', true]
                  ] as Array<[ExportPreset, string, boolean?]>
                ).map(([preset, label, proOnly]) => {
                  const locked = proOnly && !entitlements?.limits.proExports;
                  return (
                    <button
                      key={preset}
                      type="button"
                      role="tab"
                      aria-selected={exportPreset === preset}
                      onClick={() => onChangeMeta({ exportPreset: preset })}
                      className={`min-h-[40px] sm:min-h-0 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 snap-start ${
                        exportPreset === preset
                          ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white border border-slate-200 dark:border-[#343B4D]'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {label}
                      {locked ? ' (Pro)' : ''}
                    </button>
                  );
                })}
              </ScrollTabs>
              <button
                type="button"
                disabled={exportPreset !== 'env-template' && !entitlements?.limits.proExports}
                onClick={async () => {
                  await navigator.clipboard.writeText(generatedCode);
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 1600);
                }}
                className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCode ? 'Copied' : 'Copy'}
              </button>
            </div>

            {exportPreset !== 'env-template' && !entitlements?.limits.proExports ? (
              <div className="p-6 space-y-2 text-sm text-slate-600 dark:text-slate-400">
                <p className="font-semibold text-slate-900 dark:text-white">Pro / Team Export Preset</p>
                <p className="text-xs leading-relaxed">
                  Python 429 rotators, TypeScript failover clients, Cursor, and Claude Code exports require a Pro or Team subscription. Switch to `.env` for Free-tier exports or upgrade in Billing &amp; Quotas.
                </p>
              </div>
            ) : (
              <pre className="p-4 text-xs font-mono text-slate-100 bg-[#0F131A] overflow-x-auto leading-relaxed max-h-[460px]">
                {generatedCode}
              </pre>
            )}
          </div>
        </div>
      )}

      {subTab === 'failover' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Fair-Use Failover Validation Runner
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                Tests gateway reachability across your priority chain (max {entitlements?.limits.maxFailoverHops ?? 2} hops on current plan). Optional API keys stay strictly in request memory and are never logged or saved.
              </p>
            </div>
            <button
              type="button"
              disabled={testingFailover || sortedAssignments.length === 0}
              onClick={handleRunFailoverTest}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {testingFailover ? 'Testing Hops...' : 'Run Failover Sequence'}
            </button>
          </div>

          {failoverError && (
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-lg px-4 py-2.5 text-xs">
              {failoverError}
            </div>
          )}

          <div className="space-y-3">
            {sortedAssignments.map((hop, idx) => {
              const p = PROVIDER_BY_ID.get(hop.providerId);
              return (
                <div
                  key={hop.id}
                  className="flex flex-col md:flex-row md:items-center justify-between gap-3 border border-slate-200 dark:border-[#262B36] rounded-xl p-3.5 bg-slate-50 dark:bg-[#1A1E26]"
                >
                  <div className="flex items-center gap-3 text-xs">
                    <span className="font-mono font-semibold text-slate-400">#{idx + 1}</span>
                    <ProviderBrandTile providerId={hop.providerId} name={p?.name ?? hop.providerId} size="sm" />
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-white">{p?.name ?? hop.providerId}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-mono text-slate-600 dark:text-slate-300">{hop.modelId}</span>
                    </div>
                  </div>
                  <input
                    type="password"
                    value={testKeys[hop.id] ?? ''}
                    onChange={(e) => setTestKeys((prev) => ({ ...prev, [hop.id]: e.target.value }))}
                    placeholder="Optional ephemeral key (never stored)"
                    className="w-full md:w-72 px-3 py-1.5 text-xs font-mono bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              );
            })}
          </div>

          {failoverResults && (
            <div className="border-t border-slate-200 dark:border-[#242934] pt-4 space-y-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-white">Sequence Execution Results</div>
              <div className="divide-y divide-slate-200 dark:divide-[#242934] border border-slate-200 dark:border-[#262B36] rounded-xl overflow-hidden">
                {failoverResults.map((res) => (
                  <div key={res.hopIndex} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold mr-2 text-slate-400">#{res.hopIndex}</span>
                      <span className="font-semibold text-slate-900 dark:text-white">{res.providerName}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-mono text-slate-600 dark:text-slate-300">{res.modelId}</span>
                      <p className="mt-1 text-slate-600 dark:text-slate-400">{res.detail}</p>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums shrink-0 text-slate-700 dark:text-slate-300">
                      <span>HTTP {res.httpStatus ?? 'ERR'}</span>
                      <span>{res.latencyMs}ms</span>
                      <span
                        className={
                          res.status === 'passed' || res.status === 'gateway_reachable_no_key'
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : res.status === 'rate_limited'
                              ? 'text-amber-600 dark:text-amber-400 font-semibold'
                              : 'text-rose-600 dark:text-rose-400 font-semibold'
                        }
                      >
                        {res.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'cost' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">AI Cost &amp; Capacity Estimator</h2>
            <div>
              <div className="flex justify-between gap-3 text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-400 min-w-0">Daily Requests</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums shrink-0">
                  {dailyRequests.toLocaleString()} / day
                </span>
              </div>
              <input
                type="range"
                min={100}
                max={25000}
                step={100}
                value={dailyRequests}
                onChange={(e) => setDailyRequests(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>

            <div>
              <div className="flex justify-between gap-3 text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-400 min-w-0">Avg Input Tokens / Request</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums shrink-0">
                  {avgInputTokens.toLocaleString()}
                </span>
              </div>
              <input
                type="range"
                min={200}
                max={16000}
                step={200}
                value={avgInputTokens}
                onChange={(e) => setAvgInputTokens(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>

            <div>
              <div className="flex justify-between gap-3 text-xs mb-1.5">
                <span className="text-slate-600 dark:text-slate-400 min-w-0">Avg Output Tokens / Request</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums shrink-0">
                  {avgOutputTokens.toLocaleString()}
                </span>
              </div>
              <input
                type="range"
                min={100}
                max={4000}
                step={50}
                value={avgOutputTokens}
                onChange={(e) => setAvgOutputTokens(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>
          </div>

          <div className="lg:col-span-7 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-slate-50 dark:bg-[#1A1E26]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Frontier Paid API Baseline</div>
              <div className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white tabular-nums">
                ${costComparison.baselineFrontierUsd.toFixed(2)}
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400"> / mo</span>
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                {costComparison.monthlyReqs.toLocaleString()} monthly requests at frontier rates
              </p>
            </div>

            <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-slate-50 dark:bg-[#1A1E26]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Projected Monthly Savings</div>
              <div className="mt-1 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
                ${costComparison.estimatedMonthlySavings.toFixed(2)}
                <span className="text-xs font-normal text-slate-500 dark:text-slate-400"> / mo</span>
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {costComparison.coveredByFreeTier
                  ? 'Workload fits inside combined free-tier RPD capacity.'
                  : 'Exceeds free RPD; hybrid paid fallback recommended.'}
              </p>
            </div>

            <div className="sm:col-span-2 border-t border-slate-200 dark:border-[#242934] pt-4 flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              <span className="min-w-0">Combined Daily Free RPD Capacity ({sortedAssignments.length} hops)</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white shrink-0 whitespace-nowrap">
                {costComparison.totalDailyFreeCapacity.toLocaleString()} req / day
              </span>
            </div>
          </div>
        </div>
      )}

      {subTab === 'versions' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 dark:border-[#242934] pb-3">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">Stack Version History</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Immutable configuration snapshots saved in Firestore. Restore any revision to your active draft.
              </p>
            </div>
            <button
              type="button"
              onClick={handleLoadVersions}
              className="min-h-[44px] sm:min-h-0 self-start sm:self-auto px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0"
            >
              Refresh History
            </button>
          </div>

          {!entitlements?.limits.versionControl ? (
            <p className="text-sm text-slate-600 dark:text-slate-400 py-4">
              Stack version snapshots and rollback are available on Pro and Team plans.
            </p>
          ) : loadingVersions ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">Loading version snapshots...</p>
          ) : versions.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
              No version snapshots saved for this stack yet. Click &quot;Save to Cloud&quot; to commit v1.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-[#242934] border border-slate-200 dark:border-[#262B36] rounded-xl overflow-hidden">
              {versions.map((v) => (
                <div key={v.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      <span className="font-mono text-xs text-indigo-600 dark:text-indigo-400 mr-2">
                        v{v.versionNumber}
                      </span>
                      {v.commitMessage}
                    </div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {v.assignmentsSnapshot.map((a) => `${a.providerId}:${a.modelId}`).join(' -> ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeAssignments(v.assignmentsSnapshot);
                      setSubTab('builder');
                      setSaveFeedback(`Restored v${v.versionNumber} into editor draft.`);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
