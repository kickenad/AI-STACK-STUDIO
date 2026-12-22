import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  BookOpen,
  ChevronDown,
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
  User as UserIcon,
  Users,
  X
} from 'lucide-react';
import { PROVIDER_CATALOG, type ProviderEntry } from './shared/catalog';
import { PLAN_MATRIX, type BillingCycle, type PlanId } from './shared/plans';
import {
  auth,
  completeRedirectSignIn,
  signInWithGoogle,
  signOutAccount,
  testFirestoreConnection
} from './lib/firebase';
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
import { OpenAIWorkspaceView, type OpenAIScreenId } from './components/OpenAIWorkspaceView';
import { LayerStudioView } from './components/LayerStudioView';
import { StorefrontViews, type HealthSnapshot } from './components/StorefrontViews';
import {
  AdminConsoleView,
  BillingAndAccountView,
  GoogleMark,
  TeamWorkspaceView,
  UserAccountView
} from './components/TeamAndBillingViews';
import type { EffectiveEntitlements } from '../server/quota';

export type AppRoute =
  | 'overview'
  | 'directory'
  | 'builder'
  | 'openai'
  | 'studio'
  | 'account'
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
  { id: 'openai', label: 'OpenAI Workspace & Demo', keywords: 'openai byok kms playground support demo fallback responses api' },
  { id: 'studio', label: 'Layer Studio (SVG)', keywords: 'diagram vector nano banana layers' },
  { id: 'account', label: 'My Account & Profile', keywords: 'profile user sign in sign out stacks' },
  { id: 'team', label: 'Team Workspaces', keywords: 'shared library org team' },
  { id: 'billing', label: 'Billing & Quotas', keywords: 'plan quota paddle upgrade export delete' },
  { id: 'admin', label: 'Admin Dashboard', keywords: 'admin users tickets audit backup' },
  { id: 'pricing', label: 'Pricing & Plans', keywords: 'pro team free monthly annual' },
  { id: 'docs', label: 'Documentation', keywords: 'quickstart security guide' },
  { id: 'status', label: 'System Status & Changelog', keywords: 'health uptime sqlite changelog' },
  { id: 'legal', label: 'Support & Policies', keywords: 'ticket terms privacy refund' }
];

function readInitialRoute(): { route: AppRoute; screen?: OpenAIScreenId } {
  if (typeof window === 'undefined') return { route: 'overview' };
  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  const viewParam = (params.get('view') || '').toLowerCase();
  const screenParam = (params.get('screen') || '').toLowerCase() as OpenAIScreenId;
  const validScreens: OpenAIScreenId[] = [
    'connections',
    'connect',
    'credential-mode',
    'models',
    'validation',
    'playground',
    'fallback',
    'usage',
    'saved-configs',
    'exports',
    'demo'
  ];
  if (viewParam === 'openai' || hash.startsWith('openai')) {
    const hashSub = hash.split('/')[1] as OpenAIScreenId | undefined;
    const chosen = validScreens.includes(screenParam)
      ? screenParam
      : hashSub && validScreens.includes(hashSub)
        ? hashSub
        : 'connections';
    return { route: 'openai', screen: chosen };
  }
  return { route: 'overview' };
}

export default function App() {
  const initialLocation = useMemo(() => readInitialRoute(), []);
  const [route, setRoute] = useState<AppRoute>(initialLocation.route);
  const [openaiScreen, setOpenaiScreen] = useState<OpenAIScreenId>(initialLocation.screen ?? 'connections');
  const [selectedProviderId, setSelectedProviderId] = useState<string>(PROVIDER_CATALOG[0].id);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('ai-stack-theme') === 'dark' ? 'dark' : 'light';
    }
    return 'light';
  });

  // Global search
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const mobileCloseBtnRef = useRef<HTMLButtonElement>(null);

  // Auth
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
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

  // Global Cmd/Ctrl+K shortcut and Escape handling
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (window.innerWidth < 640) {
          setMobileSearchOpen(true);
          setSearchFocused(true);
          requestAnimationFrame(() => mobileSearchInputRef.current?.focus());
        } else {
          searchInputRef.current?.focus();
        }
      } else if (e.key === 'Escape') {
        setSearchFocused(false);
        setMobileSearchOpen(false);
        setMobileNavOpen(false);
        setAccountMenuOpen(false);
        searchInputRef.current?.blur();
        mobileSearchInputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Lock body scroll and move focus when mobile drawer opens
  useEffect(() => {
    if (!mobileNavOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => mobileCloseBtnRef.current?.focus());
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [mobileNavOpen]);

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
    completeRedirectSignIn();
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
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAccountMenuOpen(false);
    await signOutAccount();
    if (route === 'admin') setRoute('overview');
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
    setMobileSearchOpen(false);
    setSearchFocused(false);
    setAccountMenuOpen(false);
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
    { id: 'openai', label: 'OpenAI Workspace', icon: Sparkles },
    { id: 'directory', label: 'Providers', icon: Database },
    { id: 'builder', label: 'Stack Builder', icon: GitBranch },
    { id: 'studio', label: 'Layer Studio', icon: Layers }
  ];

  const workspaceNav: Array<{ id: AppRoute; label: string; icon: typeof Users }> = [
    { id: 'account', label: 'My Account', icon: UserIcon },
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
            className={`relative w-full flex items-center gap-3 px-3 py-2.5 lg:py-2 min-h-[44px] lg:min-h-0 text-[13px] font-medium rounded-lg transition-colors whitespace-nowrap ${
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

      {/* Persistent Left Sidebar */}
      <aside
        aria-label="Primary navigation"
        className={`fixed lg:sticky top-0 left-0 z-50 h-dvh shrink-0 bg-white dark:bg-[#14171D] border-r border-slate-200 dark:border-[#242934] flex flex-col justify-between transition-[width,transform] duration-200 ${
          sidebarCollapsed ? 'lg:w-[72px]' : 'lg:w-[252px]'
        } w-[252px] ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        <div className="flex flex-col flex-1 overflow-y-auto overscroll-contain">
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
                  RAJIB&apos;S AI STACK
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
              ref={mobileCloseBtnRef}
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden size-11 -mr-1.5 inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 shrink-0"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav className="p-3 space-y-5 flex-1">
            {renderNavSection('Platform', operateNav)}
            {renderNavSection('Account & Team', workspaceNav)}
            {renderNavSection('Resources', resourceNav)}
            {renderNavSection('Operations', [{ id: 'admin', label: 'Admin Dashboard', icon: Shield }])}
          </nav>
        </div>

        {/* Sidebar Footer Account / Auth */}
        <div className="p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-slate-200/80 dark:border-[#242934] shrink-0">
          {user ? (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => navigate('account')}
                className={`w-full flex items-center gap-2.5 p-2 rounded-xl border border-slate-200 dark:border-[#262B36] bg-slate-50/70 dark:bg-[#191D25] hover:border-indigo-300 dark:hover:border-indigo-500/40 transition-colors text-left ${
                  sidebarCollapsed ? 'justify-center' : ''
                }`}
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User'}
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-lg object-cover shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                    {userInitials}
                  </div>
                )}
                {!sidebarCollapsed && (
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {user.displayName || user.email?.split('@')[0]}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {PLAN_MATRIX[entitlements?.plan ?? 'free'].name} Plan
                    </div>
                  </div>
                )}
              </button>

              <button
                type="button"
                onClick={handleSignOut}
                title="Sign Out"
                className="w-full flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                {!sidebarCollapsed && <span>Sign Out</span>}
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={handleSignIn}
              className="w-full py-2 px-3 text-xs font-semibold text-slate-800 dark:text-white bg-white dark:bg-[#1D222C] border border-slate-300 dark:border-[#2F3748] hover:bg-slate-50 dark:hover:bg-[#252B37] rounded-xl transition-colors flex items-center justify-center gap-2 shadow-xs"
              title="Sign in with Google"
            >
              <GoogleMark className="w-3.5 h-3.5 shrink-0" />
              {!sidebarCollapsed && <span>{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="min-h-14 pt-[env(safe-area-inset-top)] sticky top-0 z-30 bg-white/95 dark:bg-[#14171D]/95 backdrop-blur-xs border-b border-slate-200 dark:border-[#242934] px-3 sm:px-4 lg:px-8 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden size-11 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-600 dark:text-slate-300 shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setMobileSearchOpen((open) => {
                  const next = !open;
                  if (next) {
                    setSearchFocused(true);
                    requestAnimationFrame(() => mobileSearchInputRef.current?.focus());
                  } else {
                    setSearchFocused(false);
                  }
                  return next;
                });
              }}
              className="sm:hidden size-11 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-600 dark:text-slate-300 shrink-0"
              aria-label="Search providers, models, and views"
              aria-expanded={mobileSearchOpen}
            >
              <Search className="w-4 h-4" />
            </button>

            <div className="hidden sm:block relative flex-1 max-w-md min-w-0">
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
                placeholder="Search providers, models, views..."
                className="w-full h-9 pl-9 pr-12 text-xs bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600/30 focus:border-indigo-600"
              />
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-mono text-slate-400 border border-slate-200 dark:border-[#2C3340] rounded bg-white dark:bg-[#14171D] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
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
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOpenaiScreen('connections');
                navigate('openai');
              }}
              aria-label="OpenAI Workspace"
              className={`inline-flex items-center justify-center gap-1.5 size-11 sm:size-auto sm:h-9 sm:px-3 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                route === 'openai' && openaiScreen !== 'demo'
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/50'
              }`}
            >
              <Sparkles className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden sm:inline">OpenAI</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOpenaiScreen('demo');
                navigate('openai');
              }}
              className={`hidden sm:inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                route === 'openai' && openaiScreen === 'demo'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/40'
              }`}
            >
              <span>Support Demo</span>
            </button>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
              className="inline-flex items-center justify-center gap-1.5 size-11 sm:size-auto sm:h-9 sm:px-3 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 transition-colors whitespace-nowrap"
              title="Switch appearance theme"
            >
              {theme === 'light' ? (
                <Sun className="w-3.5 h-3.5 text-amber-500" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
              )}
              <span className="hidden sm:inline">{theme === 'light' ? 'Light' : 'Dark'}</span>
            </button>

            {!authReady ? (
              <span className="text-xs text-slate-400 whitespace-nowrap">Loading...</span>
            ) : user ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setAccountMenuOpen((o) => !o)}
                  aria-label="Account menu"
                  className="inline-flex items-center justify-center gap-2 size-11 sm:size-auto sm:h-9 sm:px-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg hover:border-indigo-400 transition-colors whitespace-nowrap"
                >
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Account'}
                      referrerPolicy="no-referrer"
                      className="w-6 h-6 sm:w-5 sm:h-5 rounded object-cover"
                    />
                  ) : (
                    <span className="w-6 h-6 sm:w-5 sm:h-5 rounded bg-indigo-600 text-white text-xs sm:text-[11px] font-bold flex items-center justify-center">
                      {userInitials}
                    </span>
                  )}
                  <span className="hidden sm:inline max-w-[130px] truncate">
                    {user.displayName || user.email?.split('@')[0]}
                  </span>
                  <ChevronDown className="hidden sm:block w-3.5 h-3.5 text-slate-400" />
                </button>

                {accountMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setAccountMenuOpen(false)} />
                    <div className="absolute right-0 top-11 w-64 bg-white dark:bg-[#191D25] border border-slate-200 dark:border-[#282E3A] rounded-xl shadow-xl overflow-hidden z-50">
                      <div className="px-4 py-3 border-b border-slate-100 dark:border-[#242934]">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {user.displayName || 'Google Account'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{user.email}</div>
                        <div className="mt-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                          {PLAN_MATRIX[entitlements?.plan ?? 'free'].name} Plan
                        </div>
                      </div>

                      <div className="p-1.5 space-y-0.5 text-xs">
                        <button
                          type="button"
                          onClick={() => navigate('account')}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 text-left"
                        >
                          <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                          My Account &amp; Profile
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate('billing')}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 text-left"
                        >
                          <CreditCard className="w-3.5 h-3.5 text-slate-400" />
                          Billing &amp; Quotas
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate('admin')}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 text-left"
                        >
                          <Shield className="w-3.5 h-3.5 text-slate-400" />
                          Admin Dashboard
                        </button>
                      </div>

                      <div className="p-1.5 border-t border-slate-100 dark:border-[#242934]">
                        <button
                          type="button"
                          onClick={handleSignOut}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-left"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          Sign Out
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={handleSignIn}
                aria-label="Sign in with Google"
                className="inline-flex items-center justify-center gap-2 size-11 sm:size-auto sm:h-9 sm:px-3.5 text-xs font-semibold text-slate-800 dark:text-white bg-white dark:bg-[#1A1E26] border border-slate-300 dark:border-[#2F3748] hover:bg-slate-50 dark:hover:bg-[#252B37] rounded-lg transition-colors whitespace-nowrap shadow-xs"
              >
                <GoogleMark className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                <span className="hidden sm:inline">{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>
            )}
          </div>
        </header>

        {/* Mobile Expandable Search Overlay (<sm) */}
        {mobileSearchOpen && (
          <div className="sm:hidden fixed inset-x-0 top-14 z-40 bg-white dark:bg-[#14171D] border-b border-slate-200 dark:border-[#242934] p-3 shadow-lg">
            <div className="relative flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={mobileSearchInputRef}
                  type="text"
                  value={globalQuery}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => {
                    setGlobalQuery(e.target.value);
                    setSearchFocused(true);
                  }}
                  placeholder="Search providers, models, views..."
                  aria-label="Search providers, models, views"
                  className="w-full h-11 pl-9 pr-3 text-base bg-slate-50 dark:bg-[#1A1E26] border border-slate-200 dark:border-[#282E3A] rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-600/30 focus:border-indigo-600"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen(false);
                  setSearchFocused(false);
                }}
                aria-label="Close search"
                className="size-11 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#282E3A] text-slate-600 dark:text-slate-300 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-2 max-h-[60dvh] overflow-y-auto overscroll-contain bg-white dark:bg-[#191D25] border border-slate-200 dark:border-[#282E3A] rounded-xl">
              <div className="p-2 space-y-1">
                <div className="px-2 py-1 text-xs font-semibold text-slate-500">Providers</div>
                {searchResults.providers.length === 0 ? (
                  <div className="px-2 py-2 text-xs text-slate-500">No matching providers</div>
                ) : (
                  searchResults.providers.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSelectedProviderId(p.id);
                        setGlobalQuery('');
                        navigate('directory');
                      }}
                      className="w-full min-h-[44px] flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ProviderBrandTile providerId={p.id} name={p.name} size="sm" />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {p.name}
                          </div>
                          <div className="text-xs font-mono text-slate-500 truncate">{p.featuredModels[0]}</div>
                        </div>
                      </div>
                      <span className="text-xs text-slate-500 shrink-0">{p.tierCategory}</span>
                    </button>
                  ))
                )}

                <div className="px-2 pt-2 pb-1 text-xs font-semibold text-slate-500 border-t border-slate-100 dark:border-[#242934]">
                  Jump to View
                </div>
                {searchResults.routes.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setGlobalQuery('');
                      navigate(r.id);
                    }}
                    className="w-full min-h-[44px] flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 text-xs text-slate-700 dark:text-slate-300 text-left"
                  >
                    <span className="min-w-0 truncate">{r.label}</span>
                    <span className="text-xs text-indigo-600 dark:text-indigo-400 shrink-0">Open</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {authError && (
          <div className="bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900/60 px-4 sm:px-6 py-2.5 text-xs text-red-900 dark:text-red-200 flex items-center justify-between gap-4">
            <span>Sign-in notice: {authError}</span>
            <button type="button" onClick={() => setAuthError(null)} className="underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* Active View Viewport */}
        <main className="flex-1 min-w-0 w-full max-w-[1440px] mx-auto px-4 py-5 sm:px-6 lg:px-8 lg:py-8 overflow-x-clip">
          {(['overview', 'pricing', 'docs', 'status', 'legal'] as const).includes(
            route as 'overview' | 'pricing' | 'docs' | 'status' | 'legal'
          ) && (
            <StorefrontViews
              page={route as 'overview' | 'pricing' | 'docs' | 'status' | 'legal'}
              health={health}
              providers={providers}
              assignments={assignments}
              isSignedIn={Boolean(user)}
              onEnterWorkspace={(tab) => {
                if (tab === 'openai-demo') {
                  setOpenaiScreen('demo');
                  navigate('openai');
                } else if (tab === 'openai') {
                  setOpenaiScreen('connections');
                  navigate('openai');
                } else {
                  navigate(tab ?? 'directory');
                }
              }}
              onSelectProvider={(id) => {
                setSelectedProviderId(id);
                navigate('directory');
              }}
              onStartPlan={handleStartPlan}
              onRequireSignIn={handleSignIn}
              onOpenPricing={() => navigate('pricing')}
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

          {route === 'openai' && (
            <OpenAIWorkspaceView
              isSignedIn={Boolean(user)}
              onRequireSignIn={() => void handleSignIn()}
              activeScreen={openaiScreen}
              onSelectScreen={setOpenaiScreen}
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

          {route === 'account' && (
            <UserAccountView
              user={user}
              entitlements={entitlements}
              savedStacks={savedStacks}
              savedDiagrams={savedDiagrams}
              adminRole={adminRole}
              canBootstrapAdmin={canBootstrapAdmin}
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onNavigate={(next) => navigate(next)}
              onOpenStack={(st) => {
                setActiveStackId(st.id);
                setStackName(st.name);
                setStackDescription(st.description);
                setExportPreset(st.exportPreset);
                setAssignments(st.assignments);
                navigate('builder');
              }}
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
              onSignIn={handleSignIn}
              onRefreshEntitlements={() => loadAccountData(user)}
            />
          )}

          {route === 'admin' && (
            <AdminConsoleView
              uid={user?.uid ?? null}
              userEmail={user?.email ?? null}
              adminRole={adminRole}
              canBootstrapAdmin={canBootstrapAdmin}
              onSignIn={handleSignIn}
              onBootstrapped={() => loadAccountData(user)}
              onRefreshCatalog={loadPublicData}
            />
          )}
        </main>

        {/* Quiet Workspace Footer */}
        <footer className="border-t border-slate-200 dark:border-[#242934] bg-white dark:bg-[#14171D] px-4 sm:px-6 lg:px-8 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-xs text-slate-500 dark:text-slate-400 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-center sm:text-left">
            RAJIB&apos;S AI STACK · Multi-Provider Free AI Infrastructure Workspace
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
            <button type="button" onClick={() => navigate('pricing')} className="min-h-[44px] sm:min-h-0 inline-flex items-center hover:text-slate-900 dark:hover:text-white">
              Pricing
            </button>
            <button type="button" onClick={() => navigate('legal')} className="min-h-[44px] sm:min-h-0 inline-flex items-center hover:text-slate-900 dark:hover:text-white">
              Terms, Privacy &amp; Refunds
            </button>
            <button type="button" onClick={() => navigate('status')} className="min-h-[44px] sm:min-h-0 inline-flex items-center hover:text-slate-900 dark:hover:text-white">
              System Status
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
