import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  Check,
  Cpu,
  FileText,
  Globe,
  Layers,
  Shield,
  Terminal,
  Zap
} from 'lucide-react';
import { PROVIDER_BY_ID } from '../shared/catalog';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from '../shared/plans';
import { generateStackExport, type StackAssignment } from '../lib/exporters';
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
  billing?: {
    maintenanceMode: boolean;
    paddleEnv: 'sandbox' | 'production';
    paddleConfigured: boolean;
    checkoutConfigured?: boolean;
  };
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
  onEnterWorkspace: (tab?: 'directory' | 'builder' | 'studio' | 'openai' | 'openai-demo') => void;
  onSelectProvider: (providerId: string) => void;
  onStartPlan: (plan: PlanId, cycle: BillingCycle) => void;
  onRequireSignIn: () => void;
  onOpenPricing?: () => void;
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
    title: 'Curated Free AI Gateway Intelligence Catalog',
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
  onRequireSignIn,
  onOpenPricing
}: StorefrontProps) {
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');
  const [legalTab, setLegalTab] = useState<'terms' | 'privacy' | 'refund' | 'support'>('support');
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportFeedback, setSupportFeedback] = useState<string | null>(null);
  const [supportError, setSupportError] = useState<string | null>(null);
  const [submittingSupport, setSubmittingSupport] = useState(false);
  const [metricView, setMetricView] = useState<'rpm' | 'rpd'>('rpm');

  // Landing interactive states
  const [routeScenario, setRouteScenario] = useState<'healthy' | 'failover' | 'reasoning'>('failover');
  const [snippetTab, setSnippetTab] = useState<'python-rotator' | 'env-template' | 'cursor'>('python-rotator');
  const [dailyReqsSlider, setDailyReqsSlider] = useState<number>(2500);
  const savingsSliderRef = useRef<HTMLInputElement>(null);
  const [activeLayerPreview, setActiveLayerPreview] = useState<'all' | 'routing' | 'providers'>('all');

  const overviewStats = useMemo(() => {
    const active = providers.filter((p) => p.tierCategory !== 'graveyard');
    const permanentCount = active.filter((p) => p.tierCategory === 'permanent').length;
    const renewableCount = active.filter((p) => p.tierCategory === 'renewable').length;
    const trialCount = active.filter((p) => p.tierCategory === 'trial').length;
    const graveyardCount = providers.length - active.length;
    const totalRpd = active.reduce((sum, p) => sum + (p.rpdLimit ?? 0), 0);

    const probedLatencies = active
      .map((p) => p.latestProbe?.latency_ms ?? p.catalogVerification?.latency_ms)
      .filter((ms): ms is number => typeof ms === 'number' && ms > 0);
    const avgLatency =
      probedLatencies.length > 0
        ? Math.round(probedLatencies.reduce((a, b) => a + b, 0) / probedLatencies.length)
        : null;

    // Modeled monthly savings for interactive daily request volume vs frontier baseline
    const monthlyReqs = dailyReqsSlider * 30;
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
      permanentCount,
      renewableCount,
      trialCount,
      graveyardCount,
      totalRpd,
      probedCount: probedLatencies.length,
      avgLatency,
      frontierCost,
      stackDailyCapacity
    };
  }, [providers, assignments, dailyReqsSlider]);

  const codePreview = useMemo(() => {
    const raw = generateStackExport("RAJIB'S AI STACK Chain", assignments, snippetTab);
    return raw.split('\n').slice(0, 11).join('\n');
  }, [assignments, snippetTab]);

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
    const activeHops = [...assignments].sort((a, b) => a.priority - b.priority);
    const hop1 = PROVIDER_BY_ID.get(activeHops[0]?.providerId ?? 'groq');
    const hop2 = PROVIDER_BY_ID.get(activeHops[1]?.providerId ?? 'cerebras');
    const hop3 = PROVIDER_BY_ID.get(activeHops[2]?.providerId ?? 'openrouter-free');

    return (
      <div className="space-y-12 pb-6">
        {/* 1. Hero Section: Narrative + Interactive Animated Routing Simulator */}
        <section className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-stretch">
          <div className="xl:col-span-6 flex flex-col justify-between py-2 animate-studio-enter">
            <div>
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                Multi-Provider Failover &amp; Vector Architecture
              </div>

              <h1 className="mt-4 text-3xl sm:text-4xl xl:text-[42px] font-bold tracking-tight leading-[1.12] text-slate-900 dark:text-white">
                Build resilient AI backends on free APIs without hitting 429 dead ends.
              </h1>

              <p className="mt-4 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400 max-w-2xl">
                Relying on a single free AI key stalls your product the moment rate limits spike, while paid frontier endpoints burn budget before launch. RAJIB&apos;S AI STACK turns {overviewStats.activeCount} verified free gateways into an automatic failover chain—complete with live endpoint probes, ready-to-paste SDK code, and editable architecture diagrams.
              </p>

              <div className="mt-6 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3">
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('builder')}
                  className="w-full sm:w-auto min-h-[48px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-transform duration-150 active:scale-[0.98] whitespace-nowrap"
                >
                  Build Your Free Stack
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('openai')}
                  className="w-full sm:w-auto min-h-[48px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors whitespace-nowrap"
                >
                  OpenAI Workspace (BYOK)
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('openai-demo')}
                  className="w-full sm:w-auto min-h-[48px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 rounded-xl hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-colors whitespace-nowrap"
                >
                  Live Support Demo
                </button>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('directory')}
                  className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 underline-offset-4 hover:underline transition-colors whitespace-nowrap"
                >
                  Explore {overviewStats.activeCount} Gateways →
                </button>
              </div>
            </div>

            {/* Adjacent Quantitative Proof Strip */}
            <div className="mt-8 pt-6 border-t border-slate-200 dark:border-[#242934] grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 tabular-nums">
              <div className="min-w-0">
                <div className="text-2xl font-bold font-display text-slate-900 dark:text-white">
                  {overviewStats.activeCount}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Active free gateways
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-2xl font-bold font-display text-slate-900 dark:text-white">
                  {overviewStats.totalRpd.toLocaleString()}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Daily free requests
                </div>
              </div>
              <div className="col-span-2 sm:col-span-1 min-w-0">
                <div className="text-2xl font-bold font-display text-emerald-600 dark:text-emerald-400">
                  ~${overviewStats.frontierCost.toLocaleString('en-US', { maximumFractionDigits: 0 })}/mo
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Est. frontier-API spend avoided at {dailyReqsSlider.toLocaleString()} req/day
                </div>
                <a
                  href="#savings-calculator"
                  onClick={(e) => {
                    e.preventDefault();
                    const el = document.getElementById('savings-calculator');
                    if (el) {
                      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
                      setTimeout(() => savingsSliderRef.current?.focus({ preventScroll: true }), reduce ? 0 : 350);
                    }
                  }}
                  className="mt-1 inline-flex min-h-[44px] sm:min-h-0 items-center text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Adjust volume ↓
                </a>
              </div>
            </div>
          </div>

          {/* Right: Interactive Animated Failover Flow Card */}
          <div className="xl:col-span-6 animate-studio-enter-delay-1">
            <div className="h-full bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 sm:p-6 flex flex-col justify-between">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white">
                    Live Failover Routing Simulator
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Click a traffic state to see how your stack handles rate limits
                  </div>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg">
                  {(
                    [
                      ['healthy', 'Healthy'],
                      ['failover', '429 Failover'],
                      ['reasoning', 'Deep Route']
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setRouteScenario(id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        routeScenario === id
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Animated Pipeline Visualization */}
              <div className="my-5 space-y-3">
                {/* Incoming Request Bar */}
                <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] text-xs">
                  <div className="flex items-center gap-2 font-mono text-slate-800 dark:text-slate-200">
                    <Zap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>POST /v1/chat/completions</span>
                  </div>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    {routeScenario === 'reasoning' ? 'Complex prompt · 12k ctx' : 'App traffic · 1.4k tokens'}
                  </span>
                </div>

                {/* Animated SVG Signal Connector */}
                <div className="flex justify-center" aria-hidden="true">
                  <svg width="240" height="28" viewBox="0 0 240 28" className="overflow-visible">
                    <path
                      d="M120 0 V14 M120 14 H36 V28 M120 14 V28 M120 14 H204 V28"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className="text-slate-200 dark:text-slate-800"
                    />
                    <path
                      d={
                        routeScenario === 'healthy'
                          ? 'M120 0 V14 H36 V28'
                          : routeScenario === 'failover'
                            ? 'M120 0 V28'
                            : 'M120 0 V14 H204 V28'
                      }
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      className="text-indigo-500 animate-flow-stream"
                    />
                  </svg>
                </div>

                {/* 3 Gateway Hop Nodes */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                  {/* Hop 1 */}
                  <div
                    className={`rounded-xl p-3.5 border transition-all duration-300 ${
                      routeScenario === 'healthy'
                        ? 'border-emerald-500/70 bg-emerald-50/50 dark:bg-emerald-950/20 -translate-y-0.5'
                        : routeScenario === 'failover'
                          ? 'border-amber-400/70 bg-amber-50/40 dark:bg-amber-950/20 opacity-85'
                          : 'border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#12151B] opacity-70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <ProviderBrandTile providerId={hop1?.id ?? 'groq'} name={hop1?.name ?? 'Groq'} size="sm" />
                      <span
                        className={`text-xs font-mono font-semibold shrink-0 ${
                          routeScenario === 'healthy'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : routeScenario === 'failover'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-400'
                        }`}
                      >
                        {routeScenario === 'healthy' ? '200 OK' : routeScenario === 'failover' ? '429 LIMIT' : 'STANDBY'}
                      </span>
                    </div>
                    <div className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-white truncate">
                      1. {hop1?.name ?? 'Groq LPU'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {activeHops[0]?.modelId ?? 'llama-3.3-70b'}
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {routeScenario === 'healthy'
                        ? '118ms · Primary served'
                        : routeScenario === 'failover'
                          ? 'Throttled · Rotating'
                          : `${hop1?.rpmLimit ?? 30} RPM cap`}
                    </div>
                  </div>

                  {/* Hop 2 */}
                  <div
                    className={`rounded-xl p-3.5 border transition-all duration-300 ${
                      routeScenario === 'failover'
                        ? 'border-emerald-500/70 bg-emerald-50/50 dark:bg-emerald-950/20 -translate-y-0.5'
                        : 'border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#12151B] opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <ProviderBrandTile providerId={hop2?.id ?? 'cerebras'} name={hop2?.name ?? 'Cerebras'} size="sm" />
                      <span
                        className={`text-xs font-mono font-semibold shrink-0 ${
                          routeScenario === 'failover'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {routeScenario === 'failover' ? '200 OK' : 'FALLBACK'}
                      </span>
                    </div>
                    <div className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-white truncate">
                      2. {hop2?.name ?? 'Cerebras'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {activeHops[1]?.modelId ?? 'llama-3.3-70b'}
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {routeScenario === 'failover'
                        ? '142ms · Zero retry errors'
                        : `${(hop2?.rpdLimit ?? 14400).toLocaleString()} RPD pool`}
                    </div>
                  </div>

                  {/* Hop 3 */}
                  <div
                    className={`rounded-xl p-3.5 border transition-all duration-300 ${
                      routeScenario === 'reasoning'
                        ? 'border-indigo-500/70 bg-indigo-50/50 dark:bg-indigo-950/25 -translate-y-0.5'
                        : 'border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#12151B] opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <ProviderBrandTile
                        providerId={hop3?.id ?? 'openrouter-free'}
                        name={hop3?.name ?? 'OpenRouter'}
                        size="sm"
                      />
                      <span
                        className={`text-xs font-mono font-semibold shrink-0 ${
                          routeScenario === 'reasoning'
                            ? 'text-indigo-600 dark:text-indigo-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {routeScenario === 'reasoning' ? '200 OK' : 'RESERVE'}
                      </span>
                    </div>
                    <div className="mt-2.5 text-xs font-semibold text-slate-900 dark:text-white truncate">
                      3. {hop3?.name ?? 'OpenRouter :free'}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {activeHops[2]?.modelId ?? 'deepseek-r1:free'}
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {routeScenario === 'reasoning'
                        ? '390ms · Reasoner matched'
                        : 'Long-context safety net'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Outcome Footer */}
              <div className="pt-4 border-t border-slate-100 dark:border-[#242934] flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
                <div className="text-slate-600 dark:text-slate-300">
                  Simulated cost:{' '}
                  <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">$0.0000</span>
                  <span className="mx-1.5 text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">Frontier equivalent: $0.0082/req</span>
                </div>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('builder')}
                  className="font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                >
                  Test live chain in Builder →
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Why Use AI Stack Studio: Asymmetric 12-Col Bento Narrative */}
        <section className="space-y-5 animate-studio-enter-delay-2">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                Why teams choose RAJIB&apos;S AI STACK
              </div>
              <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Built to eliminate rate-limit outages, stale docs, and wasted API spend.
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onEnterWorkspace('directory')}
              className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 whitespace-nowrap self-start sm:self-auto"
            >
              Inspect full catalog →
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Bento 01: Curated Gateway Intelligence */}
            <div className="lg:col-span-7 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5">
              <div>
                <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                  01. Verified Gateway Intelligence
                </div>
                <h3 className="mt-2 text-lg font-semibold text-slate-900 dark:text-white">
                  Stop wiring dead endpoints from outdated blog posts
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Free AI endpoints change RPM caps weekly or silently sunset. We maintain curated RPM, RPD, and context limits across permanent free tiers, renewable developer credits, and a dedicated Graveyard tracker—backed by allowlisted live HTTPS probes.
                </p>
              </div>

              <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
                {[
                  { label: 'Permanent Free', count: overviewStats.permanentCount, note: 'No card needed' },
                  { label: 'Renewable Credits', count: overviewStats.renewableCount, note: 'Monthly grant' },
                  { label: 'Starter Trials', count: overviewStats.trialCount, note: 'Initial free tier' },
                  { label: 'Retired Graveyard', count: overviewStats.graveyardCount, note: 'Blocked safely' }
                ].map((tier) => (
                  <button
                    key={tier.label}
                    type="button"
                    onClick={() => onEnterWorkspace('directory')}
                    className="text-left p-3 rounded-xl bg-slate-50 dark:bg-[#101318] border border-slate-200/80 dark:border-[#262B36] hover:border-indigo-400 transition-colors"
                  >
                    <div className="text-xl font-bold font-display text-slate-900 dark:text-white">
                      {tier.count}
                    </div>
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                      {tier.label}
                    </div>
                    <div className="text-[11px] text-slate-400 dark:text-slate-500">{tier.note}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Bento 02: Zero-Boilerplate Failover Exports */}
            <div className="lg:col-span-5 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                    02. Instant SDK &amp; Config Exports
                  </span>
                  <Terminal className="w-4 h-4 text-slate-400" />
                </div>
                <h3 className="mt-2 text-lg font-semibold text-slate-900 dark:text-white">
                  One click from visual chain to working code
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Skip writing custom 429 retry wrappers. Export production `.env` variables, Python key-rotating clients, or IDE MCP configurations directly from your stack.
                </p>
              </div>

              <div className="mt-4">
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg w-fit">
                  {(
                    [
                      ['python-rotator', 'Python 429'],
                      ['env-template', '.env'],
                      ['cursor', 'Cursor IDE']
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSnippetTab(id)}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                        snippetTab === id
                          ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative mt-2.5 rounded-xl overflow-hidden after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-8 after:bg-gradient-to-l after:from-slate-900 after:to-transparent">
                  <pre
                    tabIndex={0}
                    aria-label="Code preview, scrollable"
                    className="p-3 pr-8 rounded-xl bg-slate-900 text-slate-200 text-xs leading-relaxed font-mono overflow-x-auto max-h-36 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {codePreview}
                  </pre>
                </div>
                <div className="mt-2.5 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onEnterWorkspace('builder')}
                    className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                  >
                    Open full exporter →
                  </button>
                </div>
              </div>
            </div>

            {/* Bento 03: Interactive Monthly Savings Estimator */}
            <div
              id="savings-calculator"
              className="scroll-mt-20 lg:col-span-5 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 sm:p-6 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5"
            >
              <div>
                <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                  03. Interactive Cost Lab
                </div>
                <h3 className="mt-2 text-lg font-semibold text-slate-900 dark:text-white">
                  See how much budget you keep every month
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  Adjust your expected daily volume to compare paid frontier API billing against a rotated free-tier stack.
                </p>
              </div>

              <div className="mt-5 p-4 rounded-xl bg-slate-50 dark:bg-[#101318] border border-slate-200/80 dark:border-[#262B36] space-y-3 tabular-nums">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-slate-600 dark:text-slate-400 min-w-0">Daily request volume</span>
                  <span className="font-mono font-semibold text-slate-900 dark:text-white shrink-0">
                    {dailyReqsSlider.toLocaleString()} req / day
                  </span>
                </div>
                <div className="-my-2 py-4">
                  <input
                    ref={savingsSliderRef}
                    type="range"
                    min={500}
                    max={10000}
                    step={500}
                    value={dailyReqsSlider}
                    onChange={(e) => setDailyReqsSlider(Number(e.target.value))}
                    aria-label="Daily AI requests volume"
                    aria-valuetext={`${dailyReqsSlider.toLocaleString()} requests per day`}
                    className="w-full h-6 accent-indigo-600 cursor-pointer [&::-webkit-slider-thumb]:size-6 [&::-moz-range-thumb]:size-6"
                  />
                </div>
                <div className="pt-2 border-t border-slate-200 dark:border-[#242934] flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Est. monthly frontier spend avoided
                    </div>
                    <div className="text-2xl font-bold font-display text-emerald-600 dark:text-emerald-400">
                      ~${overviewStats.frontierCost.toLocaleString('en-US', { maximumFractionDigits: 0 })} / mo
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onEnterWorkspace('builder')}
                    className="min-h-[44px] sm:min-h-0 inline-flex items-center text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
                  >
                    Model full stack →
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  Modeled: 1,400 input + 450 output tokens per request at $2.50 / $10 per 1M tokens. Estimate, not a guarantee; free-tier limits apply.
                </p>
              </div>
            </div>

            {/* Bento 04: Editable Vector Schematics (Layer Studio) */}
            <div className="lg:col-span-7 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div>
                  <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">
                    04. Nano Banana 3 Layer Studio
                  </div>
                  <h3 className="mt-2 text-lg font-semibold text-slate-900 dark:text-white">
                    Turn any AI stack into an editable vector diagram
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                    Generate sanitized multi-layer &lt;g&gt; SVG schematics directly from your configured providers. Toggle individual architecture layers, edit labels inline, and export clean .svg files for technical specs.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onEnterWorkspace('studio')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 rounded-lg hover:bg-indigo-100 dark:hover:bg-indigo-500/20 transition-colors whitespace-nowrap shrink-0 self-start"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Open Layer Studio
                </button>
              </div>

              {/* Interactive Layered Stack Diagram Preview */}
              <div className="@container mt-5 p-3 sm:p-4 rounded-xl bg-slate-50 dark:bg-[#101318] border border-slate-200/80 dark:border-[#262B36] flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2 w-full">
                  <div className="w-full text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Interactive SVG Layers
                  </div>
                  {(
                    [
                      ['all', 'All Vector Layers (3)'],
                      ['routing', 'Failover Router <g>'],
                      ['providers', 'Gateway Nodes <g>']
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveLayerPreview(id)}
                      className={`min-h-[44px] sm:min-h-0 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                        activeLayerPreview === id
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-300 hover:border-indigo-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="min-w-0 w-full grid grid-cols-1 @md:grid-cols-3 gap-2.5 items-stretch motion-safe:@md:animate-float-gentle">
                  <div
                    className={`min-w-0 p-3 rounded-xl border transition-all duration-300 ${
                      activeLayerPreview === 'providers'
                        ? 'opacity-35 scale-95'
                        : 'bg-white dark:bg-[#16191F] border-slate-200 dark:border-[#262B36]'
                    }`}
                  >
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all @md:break-normal @md:truncate">
                      &lt;g id=&quot;edge&quot;&gt;
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white">Client SDK</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Retry &amp; Auth</div>
                  </div>
                  <div
                    className={`min-w-0 p-3 rounded-xl border transition-all duration-300 ${
                      activeLayerPreview === 'providers'
                        ? 'opacity-35 scale-95'
                        : 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-300 dark:border-indigo-700/60'
                    }`}
                  >
                    <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400 break-all @md:break-normal @md:truncate">
                      &lt;g id=&quot;router&quot;&gt;
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white">429 Rotator</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Priority Chain</div>
                  </div>
                  <div
                    className={`min-w-0 p-3 rounded-xl border transition-all duration-300 ${
                      activeLayerPreview === 'routing'
                        ? 'opacity-35 scale-95'
                        : 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-700/60'
                    }`}
                  >
                    <div className="text-xs font-mono text-emerald-600 dark:text-emerald-400 break-all @md:break-normal @md:truncate">
                      &lt;g id=&quot;nodes&quot;&gt;
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-900 dark:text-white">Free Gateways</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{assignments.length} Active Hops</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3. How It Works (3-Step Clean Editorial Flow) */}
        <section className="border-y border-slate-200 dark:border-[#242934] py-8 grid grid-cols-1 md:grid-cols-3 gap-6">
          {[
            {
              num: '01. Select Verified Gateways',
              desc: 'Filter Groq, Cerebras, Google AI Studio, and OpenRouter by RPM, context window, and live endpoint reachability.',
              action: 'Open Directory',
              tab: 'directory' as const
            },
            {
              num: '02. Chain & Probe Failover',
              desc: 'Order priority hops, test live failover with ephemeral in-memory keys, and commit versioned stack snapshots.',
              action: 'Open Stack Builder',
              tab: 'builder' as const
            },
            {
              num: '03. Export Code & Vector Docs',
              desc: 'Download Python 429 rotators, .env secrets templates, IDE MCP files, and editable Nano Banana 3 SVG schematics.',
              action: 'Open Layer Studio',
              tab: 'studio' as const
            }
          ].map((step) => (
            <div key={step.num} className="flex flex-col justify-between space-y-3">
              <div>
                <div className="text-xs font-mono text-indigo-600 dark:text-indigo-400">{step.num}</div>
                <p className="mt-1.5 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">{step.desc}</p>
              </div>
              <button
                type="button"
                onClick={() => onEnterWorkspace(step.tab)}
                className="text-xs font-semibold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 inline-flex items-center gap-1 w-fit"
              >
                {step.action}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </section>

        {/* 4. Live Provider Telemetry & Active Stack Proof */}
        <section className="space-y-4">
          <div>
            <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
              Live catalog telemetry
            </div>
            <h2 className="mt-1 text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              Real-time free-tier rate allowances &amp; your active chain
            </h2>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Left: Provider Capacity Chart */}
            <div className="xl:col-span-7 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5 flex flex-col justify-between">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Provider Free-Tier Rate Allowance
                  </h3>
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
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mb-1 opacity-0 group-hover:opacity-100 transition-opacity">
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
                    className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate"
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

            {/* Right: Active Stack Allocation */}
            <div className="xl:col-span-5 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-xl p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Active Stack Chain Allocation
                    </h3>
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
                    {activeHops.slice(0, 5).map((hop, idx) => {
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

              <div className="mt-5 pt-4 border-t border-slate-100 dark:border-[#242934] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="min-w-0">Export .env, Python 429 rotator, or SVG diagram</span>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('studio')}
                  className="min-h-[44px] sm:min-h-0 inline-flex items-center font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap shrink-0"
                >
                  Layer Studio →
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 5. Closing Conversion Callout */}
        <section className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="max-w-2xl">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Ready to ship on resilient free AI capacity?
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              Start building immediately with no credit card required, or sign in with Google to save cloud stacks, run live probes, and sync Nano Banana 3 diagrams.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {onOpenPricing && (
              <button
                type="button"
                onClick={onOpenPricing}
                className="px-4 py-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-xl hover:bg-slate-50 dark:hover:bg-white/5 transition-colors whitespace-nowrap"
              >
                Compare Plans &amp; Quotas
              </button>
            )}
            {!isSignedIn && (
              <button
                type="button"
                onClick={onRequireSignIn}
                className="px-4 py-2.5 text-xs font-semibold text-slate-800 dark:text-white bg-slate-100 dark:bg-[#232834] rounded-xl hover:bg-slate-200 dark:hover:bg-[#2B3140] transition-colors whitespace-nowrap"
              >
                Sign in with Google
              </button>
            )}
            <button
              type="button"
              onClick={() => onEnterWorkspace('builder')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition-colors whitespace-nowrap"
            >
              Open Stack Builder
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </section>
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
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold text-slate-900 dark:text-white min-w-0 truncate">{p.name}</h2>
                    {isPro && (
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 whitespace-nowrap">Recommended</span>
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

        {/* Mobile Stacked Capability Cards (<md) */}
        <div className="md:hidden space-y-3">
          {[
            { label: 'Cloud-Saved Stacks', free: '1 stack', pro: 'Unlimited', team: 'Unlimited + Team' },
            { label: 'Endpoint Health Probes', free: '10 / day', pro: '250 / day', team: '1,000 / day' },
            { label: 'Live Failover Test Runs', free: '5 / day (2 hops)', pro: '100 / day (5 hops)', team: '500 / day (10 hops)' },
            { label: 'Nano Banana 3 Diagrams', free: '2 / month', pro: '10 / month', team: '40 / month' }
          ].map((row) => (
            <div
              key={row.label}
              className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-4"
            >
              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-2.5">{row.label}</div>
              <dl className="space-y-1.5 text-xs tabular-nums">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500 dark:text-slate-400 shrink-0">Free</dt>
                  <dd className="font-mono text-right text-slate-800 dark:text-slate-200 min-w-0 break-words">{row.free}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">Pro</dt>
                  <dd className="font-mono font-semibold text-right text-indigo-600 dark:text-indigo-400 min-w-0 break-words">
                    {row.pro}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500 dark:text-slate-400 shrink-0">Team</dt>
                  <dd className="font-mono text-right text-slate-800 dark:text-slate-200 min-w-0 break-words">{row.team}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>

        {/* Desktop Comparison Table (md+) */}
        <div className="hidden md:block border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-x-auto">
          <table className="w-full min-w-[560px] text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-[#1A1E26] border-b border-slate-200 dark:border-[#262B36] text-slate-600 dark:text-slate-300">
                <th className="py-3 px-4 font-semibold">Quota / Capability</th>
                <th className="py-3 px-4 font-semibold">Free</th>
                <th className="py-3 px-4 font-semibold">Pro</th>
                <th className="py-3 px-4 font-semibold">Team</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#242934] tabular-nums font-mono text-slate-800 dark:text-slate-200">
              {[
                { label: 'Cloud-Saved Stacks', free: '1 stack', pro: 'Unlimited', team: 'Unlimited + Team' },
                { label: 'Endpoint Health Probes', free: '10 / day', pro: '250 / day', team: '1,000 / day' },
                { label: 'Live Failover Test Runs', free: '5 / day (2 hops)', pro: '100 / day (5 hops)', team: '500 / day (10 hops)' },
                { label: 'Nano Banana 3 Diagrams', free: '2 / month', pro: '10 / month', team: '40 / month' }
              ].map((row) => (
                <tr key={row.label}>
                  <td className="py-2.5 px-4 font-sans text-slate-700 dark:text-slate-300">{row.label}</td>
                  <td className="py-2.5 px-4">{row.free}</td>
                  <td className="py-2.5 px-4 font-semibold text-indigo-600 dark:text-indigo-400">{row.pro}</td>
                  <td className="py-2.5 px-4">{row.team}</td>
                </tr>
              ))}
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
            Live infrastructure diagnostics from the RAJIB&apos;S AI STACK backend and recent platform updates.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 tabular-nums">
          <div className="border border-slate-200 dark:border-[#262B36] rounded-xl p-4 bg-white dark:bg-[#16191F]">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {health?.storage?.persistenceMode === 'cloudsql_postgresql'
                ? 'API & Cloud SQL PostgreSQL'
                : health?.storage?.persistenceMode === 'postgresql'
                  ? 'API & PostgreSQL Store'
                  : health?.storage?.persistenceMode === 'sqlite' ||
                      health?.storage?.persistenceMode === 'configured_path' ||
                      health?.storage?.persistenceMode === 'local_or_ephemeral'
                    ? 'API & SQLite Store'
                    : 'API & Data Store'}
            </div>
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
              {health?.billing?.maintenanceMode
                ? 'Billing Maintenance Mode'
                : health?.billing?.paddleConfigured
                  ? health.billing.paddleEnv === 'production'
                    ? 'Paddle Production'
                    : 'Paddle Sandbox'
                  : health?.paddleConfigured
                    ? 'Paddle Live'
                    : 'Billing Not Configured'}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">
              {health?.billing?.maintenanceMode ? 'HTTP 503 Safeguard Active' : 'HMAC-SHA256 Verified'}
            </div>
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
              className="w-full px-3 py-2.5 sm:py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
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
              className="w-full px-3 py-2.5 sm:py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={submittingSupport}
            className="min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
          >
            {submittingSupport ? 'Submitting...' : isSignedIn ? 'Submit Ticket' : 'Sign In to Submit'}
          </button>
        </form>
      )}

      {legalTab === 'terms' && (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 text-sm text-slate-700 dark:text-slate-300 space-y-3 leading-relaxed">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Terms of Service</h2>
          <p>
            RAJIB&apos;S AI STACK provides developer tooling, fair-use endpoint health verification, configuration exporters, and vector architecture generation. Users are responsible for complying with each third-party AI provider&apos;s terms of service and rate limits.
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
