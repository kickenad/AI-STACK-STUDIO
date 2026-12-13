import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Database,
  GitBranch,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Search,
  Shield,
  Sparkles,
  Sun,
  Users,
  X
} from 'lucide-react';
import { PROVIDER_CATALOG, type ProviderEntry } from './shared/catalog';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from './shared/plans';
import { auth, signInWithGoogle, signOutAccount, testFirestoreConnection } from './lib/firebase';
import { apiRequest } from './lib/api';
import type { ExportPreset, StackAssignment } from './lib/exporters';
import {
  ensureUserProfileDoc,
  listProviderAlerts,
  listUserDiagrams,
  listUserStacks,
  type CloudDiagram,
  type CloudProviderAlert,
  type CloudStack
} from './lib/firestoreStore';
import { ProviderDirectoryView, type ProviderWithLiveMeta } from './components/ProviderDirectoryView';
import { ProviderBrandTile } from './components/ProviderBrandTile';
import { StackBuilderView } from './components/StackBuilderView';
import { LayerStudioView } from './components/LayerStudioView';
import { StorefrontViews, type HealthSnapshot } from './components/StorefrontViews';
import {
  AdminConsoleView,
  BillingAndAccountView,
  TeamWorkspaceView
} from './components/TeamAndBillingViews';
import type { EffectiveEntitlements } from '../server/quota';

export type AppRoute =
  | 'overview'
  | 'directory'
  | 'builder'
  | 'studio'
  | 'team'
  | 'billing'
  | 'pricing'
  | 'docs'
  | 'status'
  | 'legal'
  | 'admin';

const SAMPLE_ASSIGNMENTS: StackAssignment[] = [
  {
    id: 'hop_sample_1',
    role: 'Primary Reasoning',
    providerId: 'groq',
    modelId: 'llama-3.3-70b-versatile',
    priority: 1
  },
  {
    id: 'hop_sample_2',
    role: 'Fast Coding',
    providerId: 'cerebras',
    modelId: 'llama-3.3-70b',
    priority: 2
  },
  {
    id: 'hop_sample_3',
    role: 'Long-Context Synthesis',
    providerId: 'openrouter-free',
    modelId: 'deepseek/deepseek-r1:free',
    priority: 3
  }
];

const ROUTE_LABELS: Array<{ id: AppRoute; label: string; keywords: string }> = [
  { id: 'overview', label: 'Dashboard Overview', keywords: 'home metrics telemetry dashboard' },
  { id: 'directory', label: 'Provider Directory', keywords: 'apis free groq cerebras gemini openrouter' },
  { id: 'builder', label: 'Stack Builder & Failover Lab', keywords: 'config router python env cost calculator' },
  { id: 'studio', label: 'Layer Studio (SVG)', keywords: 'diagram vector nano banana layers' },
  { id: 'team', label: 'Team Workspaces', keywords: 'shared library org team' },
  { id: 'billing', label: 'Billing & Usage', keywords: 'plan quota paddle upgrade export delete' },
  { id: 'pricing', label: 'Pricing & Plans', keywords: 'pro team free monthly annual' },
  { id: 'docs', label: 'Documentation', keywords: 'quickstart security guide' },
  { id: 'status', label: 'System Status & Changelog', keywords: 'health uptime sqlite changelog' },
  { id: 'legal', label: 'Support & Policies', keywords: 'ticket terms privacy refund' }
];

export default function App() {
  const [route, setRoute] = useState<AppRoute>('overview');
  const [selectedProviderId, setSelectedProviderId] = useState<string>(PROVIDER_CATALOG[0].id);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('ai-stack-theme') === 'dark' ? 'dark' : 'light';
    }
    return 'light';
  });

  // Global search
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Auth
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Server data
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [providers, setProviders] = useState<ProviderWithLiveMeta[]>(PROVIDER_CATALOG);
  const [alerts, setAlerts] = useState<CloudProviderAlert[]>([]);
  const [entitlements, setEntitlements] = useState<EffectiveEntitlements | null>(null);
  const [adminRole, setAdminRole] = useState<string | null>(null);
  const [canBootstrapAdmin, setCanBootstrapAdmin] = useState(false);
  const [billingEnv, setBillingEnv] = useState<'sandbox' | 'production'>('sandbox');
  const [paddleConfigured, setPaddleConfigured] = useState(false);
  const [ledger, setLedger] = useState<
    Array<{
      id: string;
      event_type: string;
      plan: string;
      billing_cycle: string;
      amount_cents: number;
      mode: string;
      created_at: string;
    }>
  >([]);

  // Firestore user assets
  const [savedStacks, setSavedStacks] = useState<CloudStack[]>([]);
  const [savedDiagrams, setSavedDiagrams] = useState<CloudDiagram[]>([]);

  // Active Stack Builder Draft
  const [activeStackId, setActiveStackId] = useState<string>(() => `stk_${Date.now()}`);
  const [stackName, setStackName] = useState<string>('Resilient Free AI Stack');
  const [stackDescription, setStackDescription] = useState<string>(
    'Groq LPU primary failing over to Cerebras and OpenRouter :free'
  );
  const [exportPreset, setExportPreset] = useState<ExportPreset>('env-template');
  const [assignments, setAssignments] = useState<StackAssignment[]>(SAMPLE_ASSIGNMENTS);

  // Sync theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('ai-stack-theme', theme);
  }, [theme]);

  // Global Cmd/Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setSearchFocused(false);
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadPublicData = useCallback(async () => {
    try {
      const [h, cat, alertList] = await Promise.all([
        apiRequest<HealthSnapshot>('/api/health'),
        apiRequest<{ providers: ProviderWithLiveMeta[] }>('/api/catalog/providers'),
        listProviderAlerts()
      ]);
      setHealth(h);
      setProviders(cat.providers);
      setAlerts(alertList);
    } catch (err) {
      console.warn('Public data refresh warning:', err);
    }
  }, []);

  const loadAccountData = useCallback(async (currentUser: User | null) => {
    if (!currentUser) {
      setEntitlements(null);
      setAdminRole(null);
      setCanBootstrapAdmin(false);
      setLedger([]);
      setSavedStacks([]);
      setSavedDiagrams([]);
      return;
    }

    try {
      const entRes = await apiRequest<{
        entitlements: EffectiveEntitlements;
        adminRole: string | null;
        canBootstrapAdmin: boolean;
        billingEnv: 'sandbox' | 'production';
        paddleConfigured: boolean;
        ledger: typeof ledger;
      }>('/api/me/entitlements', { requireAuth: true });

      setEntitlements(entRes.entitlements);
      setAdminRole(entRes.adminRole);
      setCanBootstrapAdmin(entRes.canBootstrapAdmin);
      setBillingEnv(entRes.billingEnv);
      setPaddleConfigured(entRes.paddleConfigured);
      setLedger(entRes.ledger);
    } catch (err) {
      console.warn('Entitlements fetch warning:', err);
    }

    try {
      await ensureUserProfileDoc();
      const [stacks, diagrams] = await Promise.all([
        listUserStacks(currentUser.uid),
        listUserDiagrams(currentUser.uid)
      ]);
      setSavedStacks(stacks);
      setSavedDiagrams(diagrams);
    } catch (err) {
      console.warn('Firestore cloud load warning:', err);
    }
  }, []);

  useEffect(() => {
    testFirestoreConnection();
    loadPublicData();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      loadAccountData(nextUser);
    });
    return unsubscribe;
  }, [loadPublicData, loadAccountData]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handleAddToStack = (provider: ProviderEntry, modelId: string) => {
    setAssignments((prev) => {
      if (prev.length >= 12) return prev;
      return [
        ...prev,
        {
          id: `hop_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'Primary Reasoning',
          providerId: provider.id,
          modelId,
          priority: prev.length + 1
        }
      ];
    });
    setRoute('builder');
  };

  const handleStartPlan = async (plan: PlanId, cycle: BillingCycle) => {
    if (!user) {
      await handleSignIn();
      setRoute('billing');
      return;
    }
    if (plan === 'pro' || plan === 'team') {
      await apiRequest('/api/billing/checkout', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ plan, billingCycle: cycle })
      });
      await loadAccountData(user);
      setRoute('billing');
    }
  };

  const searchResults = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (!q) return { providers: providers.slice(0, 4), routes: ROUTE_LABELS.slice(0, 4) };
    return {
      providers: providers
        .filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.featuredModels.some((m) => m.toLowerCase().includes(q)) ||
            p.tierCategory.toLowerCase().includes(q)
        )
        .slice(0, 5),
      routes: ROUTE_LABELS.filter(
        (r) => r.label.toLowerCase().includes(q) || r.keywords.toLowerCase().includes(q)
      ).slice(0, 4)
    };
  }, [globalQuery, providers]);

  const navigate = (nextRoute: AppRoute) => {
    setRoute(nextRoute);
    setMobileNavOpen(false);
    setSearchFocused(false);
  };

  const userInitials = useMemo(() => {
    if (!user) return 'AS';
    const source = user.displayName || user.email || 'User';
    const parts = source.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return source.slice(0, 2).toUpperCase();
  }, [user]);

  const operateNav: Array<{ id: AppRoute; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'directory', label: 'Providers', icon: Database },
    { id: 'builder', label: 'Stack Builder', icon: GitBranch },
    { id: 'studio', label: 'Layer Studio', icon: Layers }
  ];

  const workspaceNav: Array<{ id: AppRoute; label: string; icon: typeof Users }> = [
    { id: 'team', label: 'Team Workspaces', icon: Users },
    { id: 'billing', label: 'Billing & Quotas', icon: CreditCard }
  ];

  const resourceNav: Array<{ id: AppRoute; label: string; icon: typeof Sparkles }> = [
    { id: 'pricing', label: 'Pricing', icon: Sparkles },
    { id: 'docs', label: 'Docs & Security', icon: BookOpen },
    { id: 'status', label: 'System Status', icon: Activity },
    { id: 'legal', label: 'Support & Terms', icon: Shield }
  ];

  const renderNavSection = (
    title: string,
    items: Array<{ id: AppRoute; label: string; icon: typeof LayoutDashboard }>
  ) => (
    <div className="space-y-1">
      {!sidebarCollapsed && (
        <div className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500">
          {title}
        </div>
      )}
      {items.map((item) => {
        const Icon = item.icon;
        const active = route === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => navigate(item.id)}
            title={sidebarCollapsed ? item.label : undefined}
            className={`relative w-full flex items-center gap-3 px-3 py-2 text-[13px] font-medium rounded-lg transition-colors whitespace-nowrap ${
              active
                ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/80 dark:hover:bg-white/5'
            } ${sidebarCollapsed ? 'justify-center px-2' : ''}`}
          >
            {active && !sidebarCollapsed && (
              <span
                className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-indigo-600 dark:bg-indigo-400"
                aria-hidden="true"
              />
            )}
            <Icon
              className={`w-4 h-4 shrink-0 ${
                active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400 dark:text-slate-500'
              }`}
            />
            {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#0F1115] text-slate-900 dark:text-slate-100 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 z-40 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Persistent Left Sidebar (Orchestly + Endpoint Proxy Fusion) */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen shrink-0 bg-white dark:bg-[#14171D] border-r border-slate-200 dark:border-[#242934] flex flex-col justify-between transition-[width,transform] duration-200 ${
          sidebarCollapsed ? 'lg:w-[72px]' : 'lg:w-[252px]'
        } w-[252px] ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        {/* Top Brand + Collapse Control */}
        <div className="flex flex-col flex-1 overflow-y-auto">
          <div className="h-14 px-4 border-b border-slate-200/80 dark:border-[#242934] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('overview')}
              className="flex items-center gap-2.5 min-w-0 text-left"
            >
              <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <Layers className="w-4 h-4" />
              </div>
              {!sidebarCollapsed && (
                <span className="font-display text-[15px] font-bold tracking-tight text-slate-900 dark:text-white truncate">
                  AI Stack Studio
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="hidden lg:inline-flex items-center justify-center w-7 h-7 rounded-md border border-slate-200 dark:border-[#2A303C] text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-white/5 shrink-0"
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {sidebarCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Nav Groups */}
          <nav className="p-3 space-y-5 flex-1">
            {renderNavSection('Platform', operateNav)}
            {renderNavSection('Workspace', workspaceNav)}
            {renderNavSection('Resources', resourceNav)}
            {(adminRole || canBootstrapAdmin) &&
              renderNavSection('Operations', [{ id: 'admin', label: 'Admin Console', icon: Shield }])}
          </nav>
        </div>

        {/* Sidebar Footer Account Switcher Card */}
        <div className="p-3 border-t border-slate-200/80 dark:border-[#242934] shrink-0">
          {user ? (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => navigate('billing')}
                className={`w-full flex items-center gap-2.5 p-2 rounded-xl border border-slate-200 dark:border-[#262B36] bg-slate-50/70 dark:bg-[#191D25] hover:border-indigo-300 dark:hover:border-indigo-500/40 transition-colors text-left ${
                  sidebarCollapsed ? 'justify-center' : ''
                }`}
              >
                <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {userInitials}
                </div>
                {!sidebarCollapsed && (
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {user.displayName || user.email?.split('@')[0]}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {PLAN_MATRIX[entitlements?.plan ?? 'free'].name} Plan · {entitlements?.mode ?? 'sandbox'}
                    </div>
                  </div>
                )}
              </button>
              {!sidebarCollapsed && (
                <button
                  type="button"
                  onClick={() => signOutAccount()}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={handleSignIn}
              className={`w-full py-2 px-3 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors flex items-center justify-center gap-2 ${
                sidebarCollapsed ? 'px-0' : ''
              }`}
            >
              {sidebarCollapsed ? 'In' : 'Sign In with Google'}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Utility Header */}
        <header className="h-14 sticky top-0 z-30 bg-white/95 dark:bg-[#14171D]/95 backdrop-blur-xs border-b border-slate-200 dark:border-[#242934] px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-600 dark:text-slate-300"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            {/* Functional Global Command Search */}
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={globalQuery}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setTimeout(() => setSearchFocused(false), 160)}
                onChange={(e) => {
                  setGlobalQuery(e.target.value);
                  setSearchFocused(true);
                }}
                placeholder="Search providers, models, stack tools..."
                className="w-full h-9 pl-9 pr-12 text-xs bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600/30 focus:border-indigo-600"
              />
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono text-slate-400 border border-slate-200 dark:border-[#2C3340] rounded bg-white dark:bg-[#14171D] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                ⌘K
              </kbd>

              {searchFocused && (
                <div className="absolute left-0 right-0 top-11 bg-white dark:bg-[#191D25] border border-slate-200 dark:border-[#282E3A] rounded-xl shadow-lg overflow-hidden z-50">
                  <div className="p-2 space-y-1">
                    <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">Providers</div>
                    {searchResults.providers.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-slate-500">No matching providers</div>
                    ) : (
                      searchResults.providers.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setSelectedProviderId(p.id);
                            setGlobalQuery('');
                            navigate('directory');
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 text-left"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ProviderBrandTile providerId={p.id} name={p.name} size="sm" />
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                {p.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 truncate">
                                {p.featuredModels[0]}
                              </div>
                            </div>
                          </div>
                          <span className="text-[11px] text-slate-400 shrink-0">{p.tierCategory}</span>
                        </button>
                      ))
                    )}

                    <div className="px-2 pt-2 pb-1 text-[11px] font-semibold text-slate-400 border-t border-slate-100 dark:border-[#242934]">
                      Jump to View
                    </div>
                    {searchResults.routes.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setGlobalQuery('');
                          navigate(r.id);
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 text-xs text-slate-700 dark:text-slate-300 text-left"
                      >
                        <span>{r.label}</span>
                        <span className="text-[11px] text-indigo-600 dark:text-indigo-400">Open</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Header Controls */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 transition-colors whitespace-nowrap"
              title="Switch appearance theme"
            >
              {theme === 'light' ? <Sun className="w-3.5 h-3.5 text-amber-500" /> : <Moon className="w-3.5 h-3.5 text-indigo-400" />}
              <span className="hidden sm:inline">{theme === 'light' ? 'Light' : 'Dark'}</span>
            </button>

            {!authReady ? (
              <span className="text-xs text-slate-400 whitespace-nowrap">Loading...</span>
            ) : user ? (
              <button
                type="button"
                onClick={() => navigate('billing')}
                className="inline-flex items-center gap-2 h-9 px-3 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg hover:border-indigo-400 transition-colors whitespace-nowrap"
              >
                <span className="w-5 h-5 rounded bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {userInitials}
                </span>
                <span className="hidden sm:inline max-w-[130px] truncate">
                  {user.displayName || user.email?.split('@')[0]}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="h-9 px-3.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors whitespace-nowrap"
              >
                Sign In
              </button>
            )}
          </div>
        </header>

        {authError && (
          <div className="bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900/60 px-6 py-2 text-xs text-red-900 dark:text-red-200 flex items-center justify-between">
            <span>Sign-in notice: {authError}</span>
            <button type="button" onClick={() => setAuthError(null)} className="underline">
              Dismiss
            </button>
          </div>
        )}

        {/* Active View Viewport */}
        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {(['overview', 'pricing', 'docs', 'status', 'legal'] as const).includes(
            route as 'overview' | 'pricing' | 'docs' | 'status' | 'legal'
          ) && (
            <StorefrontViews
              page={route as 'overview' | 'pricing' | 'docs' | 'status' | 'legal'}
              health={health}
              providers={providers}
              assignments={assignments}
              isSignedIn={Boolean(user)}
              onEnterWorkspace={(tab) => navigate(tab ?? 'directory')}
              onSelectProvider={(id) => {
                setSelectedProviderId(id);
                navigate('directory');
              }}
              onStartPlan={handleStartPlan}
              onRequireSignIn={handleSignIn}
            />
          )}

          {route === 'directory' && (
            <ProviderDirectoryView
              providers={providers}
              alerts={alerts}
              selectedId={selectedProviderId}
              onSelectId={setSelectedProviderId}
              isSignedIn={Boolean(user)}
              onAddToStack={handleAddToStack}
              onRefreshCatalog={loadPublicData}
              onEntitlementsUpdated={() => loadAccountData(user)}
              onRequireSignIn={handleSignIn}
            />
          )}

          {route === 'builder' && (
            <StackBuilderView
              uid={user?.uid ?? null}
              entitlements={entitlements}
              savedStacks={savedStacks}
              activeStackId={activeStackId}
              stackName={stackName}
              stackDescription={stackDescription}
              exportPreset={exportPreset}
              assignments={assignments}
              onChangeMeta={(patch) => {
                if (patch.name !== undefined) setStackName(patch.name);
                if (patch.description !== undefined) setStackDescription(patch.description);
                if (patch.exportPreset !== undefined) setExportPreset(patch.exportPreset);
              }}
              onChangeAssignments={setAssignments}
              onSelectSavedStack={(st) => {
                setActiveStackId(st.id);
                setStackName(st.name);
                setStackDescription(st.description);
                setExportPreset(st.exportPreset);
                setAssignments(st.assignments);
              }}
              onNewDraft={() => {
                setActiveStackId(`stk_${Date.now()}`);
                setStackName('New Free AI Stack');
                setStackDescription('');
                setAssignments([]);
              }}
              onRefreshStacks={() => loadAccountData(user)}
              onRefreshEntitlements={() => loadAccountData(user)}
              onSendToLayerStudio={() => navigate('studio')}
              onRequireSignIn={handleSignIn}
              onLoadSampleStack={() => {
                setStackName('Resilient 3-Hop Free Stack');
                setStackDescription('Groq LPU primary -> Cerebras -> OpenRouter :free');
                setAssignments(SAMPLE_ASSIGNMENTS);
              }}
            />
          )}

          {route === 'studio' && (
            <LayerStudioView
              uid={user?.uid ?? null}
              entitlements={entitlements}
              activeStackName={stackName}
              activeStackId={activeStackId}
              assignments={assignments}
              savedDiagrams={savedDiagrams}
              onRefreshDiagrams={() => loadAccountData(user)}
              onRefreshEntitlements={() => loadAccountData(user)}
              onRequireSignIn={handleSignIn}
            />
          )}

          {route === 'team' && (
            <TeamWorkspaceView
              uid={user?.uid ?? null}
              displayName={user?.displayName || user?.email?.split('@')[0] || 'Owner'}
              entitlements={entitlements}
              activeStackName={stackName}
              activeStackDesc={stackDescription}
              activePreset={exportPreset}
              assignments={assignments}
              onLoadTeamStack={(st) => {
                setActiveStackId(`stk_${Date.now()}`);
                setStackName(`${st.name} (Copy)`);
                setStackDescription(st.description);
                setExportPreset(st.exportPreset);
                setAssignments(st.assignments);
                navigate('builder');
              }}
            />
          )}

          {route === 'billing' && (
            <BillingAndAccountView
              uid={user?.uid ?? null}
              email={user?.email ?? 'Not signed in'}
              entitlements={entitlements}
              billingEnv={billingEnv}
              paddleConfigured={paddleConfigured}
              ledger={ledger}
              onRefreshEntitlements={() => loadAccountData(user)}
            />
          )}

          {route === 'admin' && (
            <AdminConsoleView
              uid={user?.uid ?? null}
              adminRole={adminRole}
              canBootstrapAdmin={canBootstrapAdmin}
              onBootstrapped={() => loadAccountData(user)}
              onRefreshCatalog={loadPublicData}
            />
          )}
        </main>

        {/* Quiet Workspace Footer */}
        <footer className="border-t border-slate-200 dark:border-[#242934] bg-white dark:bg-[#14171D] px-6 lg:px-8 py-4 text-xs text-slate-500 dark:text-slate-400 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div>
            AI Stack Studio · Free AI provider catalog attributed to{' '}
            <a
              href="https://github.com/RitOnchain/awesome-free-ai-apis"
              target="_blank"
              rel="noreferrer"
              className="text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              RitOnchain/awesome-free-ai-apis
            </a>
          </div>
          <div className="flex items-center gap-5">
            <button type="button" onClick={() => navigate('pricing')} className="hover:text-slate-900 dark:hover:text-white">
              Pricing
            </button>
            <button type="button" onClick={() => navigate('legal')} className="hover:text-slate-900 dark:hover:text-white">
              Terms, Privacy &amp; Refunds
            </button>
            <button type="button" onClick={() => navigate('status')} className="hover:text-slate-900 dark:hover:text-white">
              System Status
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
