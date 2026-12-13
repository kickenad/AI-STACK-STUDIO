import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  Cpu,
  DollarSign,
  FileText,
  Globe,
  Shield,
  Zap
} from 'lucide-react';
import { PROVIDER_BY_ID } from '../shared/catalog';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from '../shared/plans';
import type { StackAssignment } from '../lib/exporters';
import { apiRequest } from '../lib/api';
import { ProviderBrandTile } from './ProviderBrandTile';
import type { ProviderWithLiveMeta } from './ProviderDirectoryView';

export interface HealthSnapshot {
  ok: boolean;
  service: string;
  uptimeSeconds: number;
  timestamp: string;
  geminiConfigured: boolean;
  paddleConfigured: boolean;
  catalogCount: number;
  verifiedEndpointsCount: number;
  storage?: {
    persistenceMode: string;
    integrityOk: boolean;
    migrationCount: number;
    storageWarning: string | null;
  };
}

interface StorefrontProps {
  page: 'overview' | 'pricing' | 'docs' | 'status' | 'legal';
  health: HealthSnapshot | null;
  providers: ProviderWithLiveMeta[];
  assignments: StackAssignment[];
  isSignedIn: boolean;
  onEnterWorkspace: (tab?: 'directory' | 'builder' | 'studio') => void;
  onSelectProvider: (providerId: string) => void;
  onStartPlan: (plan: PlanId, cycle: BillingCycle) => void;
  onRequireSignIn: () => void;
}

const CHANGELOG_ENTRIES = [
  {
    date: '2026-12-12',
    title: 'SQLite WAL Persistence, Atomic Quota Reservations & DNS-Hardened Probing',
    summary:
      'Commercial billing, two-phase credit reservation, Paddle HMAC webhook idempotency, and socket-level IP filtering for allowlisted provider probes.'
  },
  {
    date: '2026-12-10',
    title: 'Nano Banana 3 Layered SVG Studio & Stack Version Control',
    summary:
      'Generate multi-layer <g> vector architecture schematics from active AI stacks, edit text copy inline, and snapshot stack revisions.'
  },
  {
    date: '2026-12-06',
    title: 'Curated RitOnchain/awesome-free-ai-apis Intelligence Catalog',
    summary:
      'Added permanent free tiers, renewable credits, trial limits, and Graveyard retirement tracking across 15+ major LLM gateways.'
  }
];

const BAR_COLORS = [
  'bg-emerald-500',
  'bg-indigo-500',
  'bg-amber-500',
  'bg-rose-500',
  'bg-sky-500'
];

export function StorefrontViews({
  page,
  health,
  providers,
  assignments,
  isSignedIn,
  onEnterWorkspace,
  onSelectProvider,
  onStartPlan,
  onRequireSignIn
}: StorefrontProps) {
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [legalTab, setLegalTab] = useState<'terms' | 'privacy' | 'refund' | 'support'>('support');
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportFeedback, setSupportFeedback] = useState<string | null>(null);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [submittingSupport, setSubmittingSupport] = useState(false);
  const [metricView, setMetricView] = useState<'rpm' | 'rpd'>('rpm');

  const overviewStats = useMemo(() => {
    const active = providers.filter((p) => p.tierCategory !== 'graveyard');
    const graveyardCount = providers.length - active.length;
    const totalRpd = active.reduce((sum, p) => sum + (p.rpdLimit ?? 0), 0);

    const probedLatencies = active
      .map((p) => p.latestProbe?.latency_ms ?? p.catalogVerification?.latency_ms)
      .filter((ms): ms is number => typeof ms === 'number' && ms > 0);
    const avgLatency =
      probedLatencies.length > 0
        ? Math.round(probedLatencies.reduce((a, b) => a + b, 0) / probedLatencies.length)
        : null;

    // Modeled monthly savings for default 2,500 daily requests vs frontier baseline
    const monthlyReqs = 2500 * 30;
    const inputM = (monthlyReqs * 1400) / 1_000_000;
    const outputM = (monthlyReqs * 450) / 1_000_000;
    const frontierCost = inputM * 2.5 + outputM * 10.0;

    const stackDailyCapacity = assignments.reduce((sum, a) => {
      const p = PROVIDER_BY_ID.get(a.providerId);
      return sum + (p?.rpdLimit ?? 500);
    }, 0);

    return {
      active,
      activeCount: active.length,
      graveyardCount,
      totalRpd,
      probedCount: probedLatencies.length,
      avgLatency,
      frontierCost,
      stackDailyCapacity
    };
  }, [providers, assignments]);

  const chartProviders = useMemo(() => {
    return [...overviewStats.active]
      .sort((a, b) => (metricView === 'rpm' ? b.rpmLimit - a.rpmLimit : (b.rpdLimit ?? 0) - (a.rpdLimit ?? 0)))
      .slice(0, 10);
  }, [overviewStats.active, metricView]);

  const chartMax = useMemo(() => {
    const vals = chartProviders.map((p) => (metricView === 'rpm' ? p.rpmLimit : p.rpdLimit ?? 0));
    return Math.max(1, ...vals);
  }, [chartProviders, metricView]);

  const handleSubmitSupport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setSubmittingSupport(true);
    setSupportError(null);
    setSupportFeedback(null);
    try {
      await apiRequest('/api/support/tickets', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ subject: supportSubject, message: supportMessage })
      });
      setSupportSubject('');
      setSupportMessage('');
      setSupportFeedback('Support ticket created. Track responses in Billing & Quotas.');
    } catch (err) {
      setSupportError((err as Error).message);
    } finally {
      setSubmittingSupport(false);
    }
  };

  if (page === 'overview') {
    return (
      <div className="space-y-6">
        {/* Top Overview Header (Orchestly-inspired) */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              AI Infrastructure Overview
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Discover. Configure. Test. Monitor. Export multi-provider free AI stacks from{' '}
              <span className="font-mono text-xs text-slate-800 dark:text-slate-200">
                RitOnchain/awesome-free-ai-apis
              </span>
              .
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onEnterWorkspace('directory')}
              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 transition-colors whitespace-nowrap"
            >
              Browse Providers
            </button>
            <button
              type="button"
              onClick={() => onEnterWorkspace('builder')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors whitespace-nowrap"
            >
              Open Stack Builder
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 4-Up KPI Summary Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 tabular-nums">
          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <Activity className="w-4 h-4" />
              </div>
              <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                Cataloged
              </span>
            </div>
            <div className="mt-4 text-3xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              {overviewStats.activeCount}
            </div>
            <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
              Active Free Gateways
            </div>
            <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
              {overviewStats.graveyardCount} retired tracked in Graveyard
            </div>
          </div>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <CheckCircle2 className="w-4 h-4" />
              </div>
              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                No Card Required
              </span>
            </div>
            <div className="mt-4 text-3xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              {overviewStats.totalRpd.toLocaleString()}
            </div>
            <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
              Combined Daily Capacity
            </div>
            <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
              Requests / day across active tiers
            </div>
          </div>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                <DollarSign className="w-4 h-4" />
              </div>
              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                vs Frontier API
              </span>
            </div>
            <div className="mt-4 text-3xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              ${overviewStats.frontierCost.toFixed(0)}
              <span className="text-base font-medium text-slate-400">/mo</span>
            </div>
            <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
              Modeled Savings (2.5k req/day)
            </div>
            <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
              {overviewStats.stackDailyCapacity.toLocaleString()} RPD in active chain
            </div>
          </div>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="flex items-center justify-between">
              <div className="w-9 h-9 rounded-lg bg-violet-50 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                <Zap className="w-4 h-4" />
              </div>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Allowlisted HTTPS
              </span>
            </div>
            <div className="mt-4 text-3xl font-bold tracking-tight text-slate-900 dark:text-white font-display">
              {overviewStats.avgLatency !== null ? `${overviewStats.avgLatency}ms` : 'Ready'}
            </div>
            <div className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
              Avg Gateway Latency
            </div>
            <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
              {overviewStats.probedCount} of {overviewStats.activeCount} endpoints probed
            </div>
          </div>
        </div>

        {/* 2-Column Visual Telemetry Row (Orchestly Layout) */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Provider Capacity Chart */}
          <div className="xl:col-span-7 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5 flex flex-col justify-between">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Provider Free-Tier Rate Allowance
                </h2>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg">
                <button
                  type="button"
                  onClick={() => setMetricView('rpm')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    metricView === 'rpm'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  RPM Limit
                </button>
                <button
                  type="button"
                  onClick={() => setMetricView('rpd')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    metricView === 'rpd'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Daily RPD
                </button>
              </div>
            </div>

            {/* Clean Column Bar Chart */}
            <div className="h-56 flex items-end gap-2 sm:gap-3 pt-4 pb-2 border-b border-slate-100 dark:border-[#242934] tabular-nums">
              {chartProviders.map((p) => {
                const value = metricView === 'rpm' ? p.rpmLimit : p.rpdLimit ?? 0;
                const pct = Math.max(8, Math.round((value / chartMax) * 100));
                const isPermanent = p.tierCategory === 'permanent';
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelectProvider(p.id)}
                    title={`${p.name}: ${value.toLocaleString()} ${metricView.toUpperCase()} — click to inspect`}
                    className="flex-1 h-full flex flex-col justify-end items-center group focus:outline-none"
                  >
                    <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 mb-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {value >= 1000 ? `${(value / 1000).toFixed(1)}k` : value}
                    </span>
                    <div
                      style={{ height: `${pct}%` }}
                      className={`w-full max-w-[38px] rounded-t-md transition-opacity group-hover:opacity-85 ${
                        isPermanent
                          ? 'bg-emerald-500/85 dark:bg-emerald-500/80'
                          : p.tierCategory === 'renewable'
                            ? 'bg-indigo-500/85 dark:bg-indigo-500/80'
                            : 'bg-amber-500/85 dark:bg-amber-500/80'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-10 gap-1 pt-2 text-center">
              {chartProviders.map((p) => (
                <div
                  key={p.id}
                  className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate"
                  title={p.name}
                >
                  {p.name.split(' ')[0]}
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-5 text-xs text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                Permanent Free
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                Renewable Credits
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                Starter Trial
              </span>
            </div>
          </div>

          {/* Right: Active Stack Allocation (Orchestly Provider Usage Card) */}
          <div className="xl:col-span-5 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Active Stack Chain Allocation
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('builder')}
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Edit Chain
                </button>
              </div>

              {assignments.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                  No provider hops configured yet. Add providers from the Directory or Stack Builder.
                </div>
              ) : (
                <div className="space-y-4 tabular-nums">
                  {[...assignments]
                    .sort((a, b) => a.priority - b.priority)
                    .slice(0, 5)
                    .map((hop, idx) => {
                      const p = PROVIDER_BY_ID.get(hop.providerId);
                      const rpd = p?.rpdLimit ?? 500;
                      const sharePct =
                        overviewStats.stackDailyCapacity > 0
                          ? Math.round((rpd / overviewStats.stackDailyCapacity) * 100)
                          : 0;
                      const barColor = BAR_COLORS[idx % BAR_COLORS.length];
                      return (
                        <div key={hop.id} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <ProviderBrandTile providerId={hop.providerId} name={p?.name ?? hop.providerId} size="sm" />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {p?.name ?? hop.providerId}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                                  {hop.modelId}
                                </div>
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-xs font-semibold font-mono text-slate-900 dark:text-white">
                                {rpd.toLocaleString()} RPD
                              </div>
                              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                                Priority #{idx + 1} ({sharePct}%)
                              </div>
                            </div>
                          </div>

                          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-[#232834] overflow-hidden">
                            <div
                              style={{ width: `${Math.max(6, sharePct)}%` }}
                              className={`h-full rounded-full ${barColor}`}
                            />
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-[#242934] flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Export .env, Python 429 rotator, or SVG diagram</span>
              <button
                type="button"
                onClick={() => onEnterWorkspace('studio')}
                className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
              >
                Layer Studio →
              </button>
            </div>
          </div>
        </div>

        {/* 3 Core Product Pillars */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">01. Provider Intelligence</div>
            <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">
              Verified Limits &amp; Gateway Health
            </h3>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Filter permanent free tiers, renewable credits, and retired Graveyard APIs. Run allowlisted HTTPS probes with strict DNS validation.
            </p>
          </div>
          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">02. Stack Builder &amp; Cost Lab</div>
            <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">
              Failover Testing &amp; Version Control
            </h3>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Assemble multi-provider priority chains, test endpoints with ephemeral keys, model monthly savings, commit versions, and export SDK configs.
            </p>
          </div>
          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5">
            <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">03. Architecture Layer Studio</div>
            <h3 className="mt-1.5 text-base font-semibold text-slate-900 dark:text-white">
              Editable SVG Vector Schematics
            </h3>
            <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Generate layered vector diagrams with Nano Banana 3, sanitize safely in-browser, toggle &lt;g&gt; layers, edit text inline, and export .svg.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (page === 'pricing') {
    const plans: PlanId[] = ['free', 'pro', 'team'];
    return (
      <div className="space-y-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#262B36] pb-5">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Transparent Developer Pricing
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Metered fair-use quotas protect endpoint reliability and cover real Nano Banana 3 vector generation costs.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg self-start">
            <button
              type="button"
              onClick={() => setBillingCycle('monthly')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                billingCycle === 'monthly'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setBillingCycle('annual')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                billingCycle === 'annual'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Annual · 2 Months Free
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {plans.map((id) => {
            const p = PLAN_MATRIX[id];
            const price = billingCycle === 'annual' ? p.annualPriceUsd : p.monthlyPriceUsd;
            const isPro = id === 'pro';
            return (
              <div
                key={id}
                className={`rounded-xl p-6 flex flex-col justify-between bg-white dark:bg-[#16191F] ${
                  isPro
                    ? 'border-2 border-indigo-600 dark:border-indigo-500'
                    : 'border border-slate-200 dark:border-[#262B36]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{p.name}</h2>
                    {isPro && (
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">Recommended</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{p.tagline}</p>

                  <div className="mt-5 pb-5 border-b border-slate-200 dark:border-[#262B36]">
                    <span className="text-3xl font-bold font-mono text-slate-900 dark:text-white tabular-nums">
                      ${price}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {price === 0 ? ' / forever' : billingCycle === 'annual' ? ' / year' : ' / month'}
                    </span>
                  </div>

                  <ul className="mt-5 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
                    {p.highlights.map((item) => (
                      <li key={item} className="flex items-start gap-2">
                        <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => (id === 'free' ? onEnterWorkspace('directory') : onStartPlan(id, billingCycle))}
                  className={`mt-6 w-full py-2.5 px-4 text-xs font-semibold rounded-lg transition-colors ${
                    isPro
                      ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                      : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200'
                  }`}
                >
                  {id === 'free' ? 'Start Free in Workspace' : `Choose ${p.name}`}
                </button>
              </div>
            );
          })}
        </div>

        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-slate-600 dark:text-slate-300">
                <th className="py-3 px-4 font-semibold">Quota / Capability</th>
                <th className="py-3 px-4 font-semibold">Free</th>
                <th className="py-3 px-4 font-semibold">Pro</th>
                <th className="py-3 px-4 font-semibold">Team</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#242934] tabular-nums font-mono text-slate-800 dark:text-slate-200">
              <tr>
                <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">Cloud-Saved Stacks</td>
                <td className="py-2.5 px-4">1 stack</td>
                <td className="py-2.5 px-4">Unlimited</td>
                <td className="py-2.5 px-4">Unlimited + Team</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">Endpoint Health Probes</td>
                <td className="py-2.5 px-4">10 / day</td>
                <td className="py-2.5 px-4">250 / day</td>
                <td className="py-2.5 px-4">1,000 / day</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">Live Failover Test Runs</td>
                <td className="py-2.5 px-4">5 / day (2 hops)</td>
                <td className="py-2.5 px-4">100 / day (5 hops)</td>
                <td className="py-2.5 px-4">500 / day (10 hops)</td>
              </tr>
              <tr>
                <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">Nano Banana 3 Diagrams</td>
                <td className="py-2.5 px-4">2 / month</td>
                <td className="py-2.5 px-4">10 / month</td>
                <td className="py-2.5 px-4">40 / month</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (page === 'docs') {
    return (
      <div className="max-w-4xl space-y-6">
        <div className="border-b border-slate-200 dark:border-[#262B36] pb-5">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Documentation &amp; Onboarding Guide</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Quickstart instructions for connecting multi-provider free AI stacks safely.
          </p>
        </div>

        <section className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            01. Quickstart Tutorial (3 Minutes)
          </h2>
          <ol className="list-decimal list-inside space-y-2 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            <li>Open the <strong>Providers</strong> catalog and review permanent free tiers (Groq, Cerebras, Google AI Studio, OpenRouter).</li>
            <li>Click <strong>+</strong> on 2–3 providers (or click <strong>Load Sample Stack</strong> inside Stack Builder).</li>
            <li>Run a <strong>Gateway Probe</strong> or test your failover sequence with temporary in-memory API keys.</li>
            <li>Export your `.env` template, Python 429 rotator, or Cursor/Claude Code configuration, then generate an editable SVG diagram in the <strong>Layer Studio</strong>.</li>
          </ol>
        </section>

        <section className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-6 space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            02. Failover &amp; Security Architecture
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            All endpoint probes execute server-side against a strict curated allowlist of HTTPS provider hosts with socket-level DNS validation rejecting private, loopback, or metadata IP ranges. Optional user API keys submitted in the Failover Lab stay strictly in request memory and are never stored in SQLite or Firestore.
          </p>
        </section>
      </div>
    );
  }

  if (page === 'status') {
    return (
      <div className="space-y-6">
        <div className="border-b border-slate-200 dark:border-[#262B36] pb-5">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Service Status &amp; Changelog</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Live infrastructure diagnostics from the AI Stack Studio backend and recent platform updates.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 tabular-nums">
          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-white dark:bg-[#16191F]">
            <div className="text-xs text-slate-500 dark:text-slate-400">API &amp; SQLite Store</div>
            <div className={`mt-1 text-base font-semibold ${health?.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
              {health?.ok ? 'Operational' : 'Checking...'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">
              Uptime: {health?.uptimeSeconds ?? 0}s
            </div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-white dark:bg-[#16191F]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Nano Banana 3 Engine</div>
            <div className={`mt-1 text-base font-semibold ${health?.geminiConfigured ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
              {health?.geminiConfigured ? 'Configured' : 'Key Required'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">v1beta SVG Layering</div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-white dark:bg-[#16191F]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Billing Gateway</div>
            <div className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
              {health?.paddleConfigured ? 'Paddle Live' : 'Paddle Sandbox Mode'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">HMAC-SHA256 Verified</div>
          </div>

          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-white dark:bg-[#16191F]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Catalog Verification</div>
            <div className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
              {health?.verifiedEndpointsCount ?? 0} / {health?.catalogCount ?? 15}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">Recently Probed</div>
          </div>
        </div>

        {health?.storage?.storageWarning && (
          <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-xl p-4 text-xs text-amber-900 dark:text-amber-200">
            <strong>Storage Notice: </strong>
            {health.storage.storageWarning}
          </div>
        )}

        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] divide-y divide-slate-200 dark:divide-[#242934] overflow-hidden">
          <div className="px-5 py-3 bg-slate-50 dark:bg-[#1A1E26] text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Globe className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Product Changelog
          </div>
          {CHANGELOG_ENTRIES.map((entry) => (
            <div key={entry.date + entry.title} className="p-5">
              <div className="text-xs font-mono text-slate-500 dark:text-slate-400">{entry.date}</div>
              <h3 className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{entry.title}</h3>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{entry.summary}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="border-b border-slate-200 dark:border-[#262B36] pb-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Trust, Policies &amp; Support</h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Service terms, privacy commitments, refund policy, and customer support tickets.
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg">
          {(
            [
              ['support', 'Contact Support'],
              ['terms', 'Terms'],
              ['privacy', 'Privacy'],
              ['refund', 'Refund Policy']
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLegalTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                legalTab === id
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {legalTab === 'support' && (
        <form
          onSubmit={handleSubmitSupport}
          className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Open a Support Ticket</h2>
          {supportFeedback && (
            <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 rounded-lg p-3 text-xs">
              {supportFeedback}
            </div>
          )}
          {supportError && (
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-lg p-3 text-xs">
              {supportError}
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Subject</label>
            <input
              type="text"
              required
              minLength={3}
              maxLength={140}
              value={supportSubject}
              onChange={(e) => setSupportSubject(e.target.value)}
              placeholder="e.g. Paddle invoice inquiry or provider limit update"
              className="w-full px-3 py-2 text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Details</label>
            <textarea
              required
              minLength={10}
              maxLength={2000}
              rows={4}
              value={supportMessage}
              onChange={(e) => setSupportMessage(e.target.value)}
              placeholder="Describe the endpoint, stack configuration, or billing question..."
              className="w-full px-3 py-2 text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={submittingSupport}
            className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            {submittingSupport ? 'Submitting...' : isSignedIn ? 'Submit Ticket' : 'Sign In to Submit'}
          </button>
        </form>
      )}

      {legalTab === 'terms' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 text-sm text-slate-700 dark:text-slate-300 space-y-3 leading-relaxed">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Terms of Service</h2>
          <p>
            AI Stack Studio provides developer tooling, fair-use endpoint health verification, configuration exporters, and vector architecture generation. Users are responsible for complying with each third-party AI provider&apos;s terms of service and rate limits.
          </p>
          <p>
            Automated abuse, credential stuffing, or attempts to circumvent metered fair-use quotas may result in account suspension.
          </p>
        </div>
      )}

      {legalTab === 'privacy' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 text-sm text-slate-700 dark:text-slate-300 space-y-3 leading-relaxed">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Privacy Policy</h2>
          <p>
            We store only your verified Google account profile, saved stack configurations, vector diagrams, subscription ledger, and support tickets. Temporary API keys entered in the Failover Tester remain strictly in memory for the single request and are never written to disk or databases.
          </p>
          <p>
            You may export all personal records as JSON or permanently delete your account and cloud stacks at any time from Billing &amp; Quotas.
          </p>
        </div>
      )}

      {legalTab === 'refund' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 text-sm text-slate-700 dark:text-slate-300 space-y-3 leading-relaxed">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Refund Policy</h2>
          <p>
            Subscriptions may be canceled at any time from the Billing portal to prevent renewal at the end of the current billing period. Full refunds for unused first-time Pro or Team subscriptions may be requested within 7 days of initial purchase via Support.
          </p>
        </div>
      )}
    </div>
  );
}
