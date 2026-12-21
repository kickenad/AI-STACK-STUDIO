import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X
} from 'lucide-react';
import type { ModalityType, ProviderEntry, TierCategory } from '../shared/catalog';
import type { CloudProviderAlert } from '../lib/firestoreStore';
import { apiRequest } from '../lib/api';
import { ProviderBrandTile } from './ProviderBrandTile';
import { ScrollTabs } from './ScrollTabs';

export interface ProviderWithLiveMeta extends ProviderEntry {
  latestProbe?: {
    reachability_status: string;
    model_availability: string;
    http_status: number | null;
    latency_ms: number | null;
    checked_at: string;
  } | null;
  catalogVerification?: {
    last_checked_at: string;
    http_status: number | null;
    latency_ms: number | null;
    reachability_state: string;
  } | null;
}

interface Props {
  providers: ProviderWithLiveMeta[];
  alerts: CloudProviderAlert[];
  selectedId: string;
  onSelectId: (id: string) => void;
  isSignedIn: boolean;
  onAddToStack: (provider: ProviderEntry, modelId: string) => void;
  onRefreshCatalog: () => Promise<void>;
  onEntitlementsUpdated: () => Promise<void>;
  onRequireSignIn: () => void;
}

const TIER_GROUPS: Array<{
  tier: TierCategory;
  heading: string;
  subtitle: string;
}> = [
  {
    tier: 'permanent',
    heading: 'Permanent Free Providers',
    subtitle: 'Ongoing free developer tiers with no credit card required'
  },
  {
    tier: 'renewable',
    heading: 'Renewable Credit Providers',
    subtitle: 'Monthly or prototyping credit allowances'
  },
  {
    tier: 'trial',
    heading: 'Starter Trial Providers',
    subtitle: 'Introductory credit windows with OpenAI/Anthropic compatibility'
  },
  {
    tier: 'graveyard',
    heading: 'Retired / Graveyard Endpoints',
    subtitle: 'Discontinued free endpoints tracked to prevent broken routes'
  }
];

export function ProviderDirectoryView({
  providers,
  alerts,
  selectedId,
  onSelectId,
  isSignedIn,
  onAddToStack,
  onRefreshCatalog,
  onEntitlementsUpdated,
  onRequireSignIn
}: Props) {
  const [searchQuery, setSearchQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<'all' | TierCategory>('all');
  const [modalityFilter, setModalityFilter] = useState<'all' | ModalityType>('all');
  const [protocolFilter, setProtocolFilter] = useState<'all' | 'openai' | 'anthropic'>('all');
  const [inspectorOpen, setInspectorOpen] = useState(false);

  useEffect(() => {
    if (!inspectorOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectorOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [inspectorOpen]);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return providers.filter((p) => {
      if (tierFilter !== 'all' && p.tierCategory !== tierFilter) return false;
      if (modalityFilter !== 'all' && !p.modalities.includes(modalityFilter)) return false;
      if (protocolFilter === 'openai' && !p.openaiCompatible) return false;
      if (protocolFilter === 'anthropic' && !p.anthropicCompatible) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.baseUrl.toLowerCase().includes(q) ||
        p.featuredModels.some((m) => m.toLowerCase().includes(q)) ||
        p.notes.toLowerCase().includes(q)
      );
    });
  }, [providers, searchQuery, tierFilter, modalityFilter, protocolFilter]);

  const selected = providers.find((p) => p.id === selectedId) ?? filtered[0] ?? providers[0];

  const handleCopy = async (label: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleRunProbe = async (providerId: string) => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setProbingId(providerId);
    setProbeError(null);
    setProbeMessage(null);
    try {
      const data = await apiRequest<{
        outcome: {
          providerName: string;
          httpStatus: number | null;
          latencyMs: number;
          reachabilityStatus: string;
          modelAvailability: string;
        };
      }>('/api/monitor/probe', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ providerId })
      });
      setProbeMessage(
        `${data.outcome.providerName}: ${data.outcome.reachabilityStatus.replace(/_/g, ' ')} · HTTP ${
          data.outcome.httpStatus ?? 'ERR'
        } · ${data.outcome.latencyMs}ms`
      );
      await Promise.all([onRefreshCatalog(), onEntitlementsUpdated()]);
    } catch (err) {
      setProbeError((err as Error).message);
    } finally {
      setProbingId(null);
    }
  };

  const formatCardStatus = (p: ProviderWithLiveMeta) => {
    if (p.tierCategory === 'graveyard') {
      return { dotClass: null, text: 'Retired endpoint', textClass: 'text-rose-600 dark:text-rose-400' };
    }
    const status = p.latestProbe?.reachability_status || p.catalogVerification?.reachability_state;
    const ms = p.latestProbe?.latency_ms ?? p.catalogVerification?.latency_ms;
    if (!status) {
      return {
        dotClass: null,
        text: `${p.rpmLimit} RPM · ${p.rpdLimit ? `${p.rpdLimit.toLocaleString()} RPD` : 'Daily Cap'}`,
        textClass: 'text-slate-500 dark:text-slate-400'
      };
    }
    if (status === 'reachable' || status === 'auth_required') {
      return {
        dotClass: 'bg-emerald-500',
        text: `Gateway Alive${ms ? ` · ${ms}ms` : ''}`,
        textClass: 'text-emerald-600 dark:text-emerald-400'
      };
    }
    if (status === 'rate_limited') {
      return {
        dotClass: 'bg-amber-500',
        text: 'Rate Limited (429)',
        textClass: 'text-amber-600 dark:text-amber-400'
      };
    }
    return {
      dotClass: 'bg-rose-500',
      text: 'Endpoint Unreachable',
      textClass: 'text-rose-600 dark:text-rose-400'
    };
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Providers
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Explore verified free AI gateways, compare rate limits, and probe live endpoint reachability. Click any card to inspect models and test availability.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
          <span>{providers.filter((p) => p.tierCategory !== 'graveyard').length} Active</span>
          <span aria-hidden="true">·</span>
          <span>{providers.filter((p) => p.tierCategory === 'graveyard').length} Retired</span>
          <span aria-hidden="true">·</span>
          <span>{alerts.length} Alerts</span>
        </div>
      </div>

      {alerts.length > 0 && (
        <div className="bg-amber-50/70 dark:bg-[#191B20] border border-amber-200 dark:border-amber-900/40 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white mb-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <span>Provider Change Intelligence</span>
          </div>
          <div className="grid gap-2.5 md:grid-cols-2">
            {alerts.slice(0, 4).map((alert) => (
              <div
                key={alert.id}
                className="bg-white dark:bg-[#14171D] border border-slate-200 dark:border-[#262B36] rounded-lg p-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-900 dark:text-slate-100">{alert.providerId}</span>
                  <span
                    className={
                      alert.severity === 'critical'
                        ? 'text-rose-600 dark:text-rose-400 font-medium'
                        : alert.severity === 'warning'
                          ? 'text-amber-600 dark:text-amber-400 font-medium'
                          : 'text-indigo-600 dark:text-indigo-400 font-medium'
                    }
                  >
                    {alert.severity.toUpperCase()}
                  </span>
                </div>
                <p className="mt-1 text-sm font-medium text-slate-900 dark:text-white">{alert.title}</p>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{alert.summary}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Search & Filter Controls */}
      <div className="flex flex-col xl:flex-row gap-3 items-stretch xl:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by provider, model ID, or endpoint..."
            className="w-full h-11 sm:h-9 pl-9 pr-3 text-base sm:text-xs bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-600/30 focus:border-indigo-600"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <ScrollTabs activeKey={tierFilter} ariaLabel="Provider tier filter" className="w-full sm:w-auto">
            {(
              [
                ['all', 'All Tiers'],
                ['permanent', 'Permanent Free'],
                ['renewable', 'Renewable'],
                ['trial', 'Trial'],
                ['graveyard', 'Graveyard']
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="tab"
                aria-selected={tierFilter === val}
                onClick={() => setTierFilter(val)}
                className={`min-h-[40px] sm:min-h-0 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 snap-start ${
                  tierFilter === val
                    ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </ScrollTabs>

          <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
            <select
              value={modalityFilter}
              onChange={(e) => setModalityFilter(e.target.value as 'all' | ModalityType)}
              aria-label="Filter by modality"
              className="w-full sm:w-auto min-w-0 h-11 sm:h-9 px-2.5 text-base sm:text-xs bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-700 dark:text-slate-200"
            >
              <option value="all">All Modalities</option>
              <option value="chat">Chat</option>
              <option value="reasoning">Reasoning</option>
              <option value="coding">Coding</option>
              <option value="vision">Vision</option>
              <option value="embeddings">Embeddings</option>
            </select>

            <select
              value={protocolFilter}
              onChange={(e) => setProtocolFilter(e.target.value as 'all' | 'openai' | 'anthropic')}
              aria-label="Filter by protocol"
              className="w-full sm:w-auto min-w-0 h-11 sm:h-9 px-2.5 text-base sm:text-xs bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-700 dark:text-slate-200"
            >
              <option value="all">All Protocols</option>
              <option value="openai">OpenAI Compatible</option>
              <option value="anthropic">Anthropic Compatible</option>
            </select>
          </div>
        </div>
      </div>

      {probeMessage && (
        <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 rounded-xl px-4 py-2.5 text-xs flex items-center gap-2">
          <Activity className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>{probeMessage}</span>
        </div>
      )}
      {probeError && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-xl px-4 py-2.5 text-xs">
          {probeError}
        </div>
      )}

      {/* Grouped 4-Column Provider Grids (Endpoint Proxy inspired) */}
      {filtered.length === 0 ? (
        <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No providers match your active search or filters.
        </div>
      ) : (
        <div className="space-y-8">
          {TIER_GROUPS.map((group) => {
            const items = filtered.filter((p) => p.tierCategory === group.tier);
            if (items.length === 0) return null;
            const firstActive = items[0];

            return (
              <section key={group.tier} className="space-y-3">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white break-words">{group.heading}</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{group.subtitle}</p>
                  </div>
                  {group.tier !== 'graveyard' && firstActive && (
                    <button
                      type="button"
                      disabled={probingId === firstActive.id}
                      onClick={() => {
                        const target =
                          items.some((p) => p.id === selected?.id) && selected ? selected : firstActive;
                        onSelectId(target.id);
                        handleRunProbe(target.id);
                      }}
                      className="min-h-[44px] sm:min-h-0 self-start sm:self-auto inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg hover:border-indigo-400 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Play className="w-3 h-3" />
                      {probingId === firstActive.id ? 'Probing...' : 'Probe Gateway'}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {items.map((p) => {
                    const isSelected = selected?.id === p.id;
                    const status = formatCardStatus(p);
                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          onSelectId(p.id);
                          setInspectorOpen(true);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectId(p.id);
                            setInspectorOpen(true);
                          }
                        }}
                        className={`group rounded-xl p-3.5 border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                          isSelected
                            ? 'bg-indigo-50/50 dark:bg-[#1D2230] border-indigo-500 dark:border-indigo-500'
                            : 'bg-white dark:bg-[#16191F] border-slate-200 dark:border-[#262B36] hover:border-slate-300 dark:hover:border-[#363D4E]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <ProviderBrandTile providerId={p.id} name={p.name} />
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {p.name}
                            </div>
                            <div className={`mt-0.5 text-[11px] flex items-center gap-1.5 truncate tabular-nums ${status.textClass}`}>
                              {status.dotClass && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${status.dotClass}`} />}
                              <span className="truncate">{status.text}</span>
                            </div>
                          </div>
                        </div>

                        {p.tierCategory !== 'graveyard' ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddToStack(p, p.featuredModels[0]);
                            }}
                            title={`Add ${p.name} to Stack Builder`}
                            className="size-11 sm:size-8 rounded-lg border border-slate-200 dark:border-[#2D3342] bg-slate-50 dark:bg-[#1E232D] text-slate-600 dark:text-slate-300 hover:text-white hover:bg-indigo-600 hover:border-indigo-600 flex items-center justify-center transition-colors shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400 shrink-0">Sunset</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Slide-Over / Mobile Bottom-Sheet Provider Spec & Live Probe Inspector Drawer */}
      {inspectorOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end">
          <div
            className="fixed inset-0 bg-slate-900/40 dark:bg-black/60 backdrop-blur-[1px]"
            onClick={() => setInspectorOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${selected.name} inspector`}
            className="relative z-10 w-full max-h-[92dvh] sm:max-h-none sm:max-w-lg sm:h-full rounded-t-2xl sm:rounded-none bg-white dark:bg-[#14171D] border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-[#262B36] overflow-y-auto overscroll-contain p-4 sm:p-6 pb-[calc(1rem+env(safe-area-inset-bottom))] space-y-5 shadow-2xl"
          >
            <div className="sticky -top-4 sm:-top-6 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-4 sm:pt-6 pb-4 bg-white dark:bg-[#14171D] z-10 flex items-start justify-between gap-3 border-b border-slate-200 dark:border-[#242934]">
              <div className="flex items-center gap-3 min-w-0">
                <ProviderBrandTile providerId={selected.id} name={selected.name} size="lg" />
                <div className="min-w-0">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white break-words">{selected.name}</h2>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 break-words">
                    <span>{selected.tierCategory}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{selected.openaiCompatible ? 'OpenAI Compatible' : 'Native SDK'}</span>
                    {selected.anthropicCompatible && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>Anthropic Compatible</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={selected.officialDocsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5"
                >
                  Docs
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setInspectorOpen(false)}
                  className="size-11 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
                  aria-label="Close inspector"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{selected.notes}</p>

            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 text-xs tabular-nums">
              <div className="min-w-0 bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg p-3">
                <div className="text-slate-500 dark:text-slate-400">Rate Limits</div>
                <div className="mt-1 font-mono font-medium text-slate-900 dark:text-white break-words">{selected.rateLimits}</div>
              </div>
              <div className="min-w-0 bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg p-3">
                <div className="text-slate-500 dark:text-slate-400">Context &amp; Signup</div>
                <div className="mt-1 font-mono font-medium text-slate-900 dark:text-white break-words">
                  {selected.contextWindow} · {selected.signupFriction}
                </div>
              </div>
            </div>

            {selected.graveyardReason && (
              <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-lg p-3 text-xs text-red-900 dark:text-red-200">
                <strong className="font-semibold">Retirement Notice: </strong>
                {selected.graveyardReason}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Base URL</span>
                <button
                  type="button"
                  onClick={() => handleCopy('baseUrl', selected.baseUrl)}
                  className="min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {copiedKey === 'baseUrl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === 'baseUrl' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="font-mono text-xs bg-slate-50 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg px-3 py-2.5 text-slate-800 dark:text-slate-200 break-all">
                {selected.baseUrl}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">Featured Free Model IDs</div>
              <div className="space-y-1.5">
                {selected.featuredModels.map((model) => (
                  <div
                    key={model}
                    className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg px-3 py-2"
                  >
                    <span className="font-mono text-xs text-slate-800 dark:text-slate-200 truncate">{model}</span>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopy(model, model)}
                        className="min-h-[40px] sm:min-h-0 px-1.5 inline-flex items-center text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                      >
                        {copiedKey === model ? 'Copied' : 'Copy'}
                      </button>
                      {selected.tierCategory !== 'graveyard' && (
                        <button
                          type="button"
                          onClick={() => {
                            setInspectorOpen(false);
                            onAddToStack(selected, model);
                          }}
                          className="min-h-[40px] sm:min-h-0 px-1.5 inline-flex items-center text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          Use Model
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-t border-slate-200 dark:border-[#242934] pt-4 space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    Live Gateway Probe
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Verifies HTTPS gateway reachability via DNS-hardened server check.
                  </p>
                </div>
                {selected.tierCategory !== 'graveyard' && (
                  <button
                    type="button"
                    disabled={probingId === selected.id}
                    onClick={() => handleRunProbe(selected.id)}
                    className="min-h-[44px] sm:min-h-0 self-start sm:self-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${probingId === selected.id ? 'animate-spin' : ''}`} />
                    {probingId === selected.id ? 'Probing...' : 'Probe Endpoint'}
                  </button>
                )}
              </div>

              {selected.latestProbe && (
                <div className="bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg p-3 text-xs space-y-1.5 tabular-nums">
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">HTTP Status</span>
                    <span className="font-mono text-right text-slate-900 dark:text-white min-w-0 break-words">
                      {selected.latestProbe.http_status ?? 'Timeout'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">Latency</span>
                    <span className="font-mono text-right text-slate-900 dark:text-white min-w-0 break-words">
                      {selected.latestProbe.latency_ms ?? '—'} ms
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">Status Detail</span>
                    <span className="text-right text-slate-800 dark:text-slate-200 min-w-0 break-words">
                      {selected.latestProbe.model_availability}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">Last Checked</span>
                    <span className="font-mono text-right text-slate-600 dark:text-slate-400 min-w-0 break-words">
                      {new Date(selected.latestProbe.checked_at).toLocaleTimeString()}
                    </span>
                  </div>
                </div>
              )}

              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                Source: {selected.sourceAttribution} · Method: {selected.verificationMethod}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
