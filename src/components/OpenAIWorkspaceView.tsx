import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  FolderOpen,
  GitBranch,
  KeyRound,
  Layers,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { ScrollTabs } from './ScrollTabs';
import {
  generateOpenAIEnvTemplate,
  generateOpenAIPythonSdk,
  generateOpenAITypeScriptSdk
} from '../lib/openaiExporters';

export type CredentialMode = 'PLATFORM_MANAGED' | 'CUSTOMER_BYOK';

export type OpenAIScreenId =
  | 'connections'
  | 'connect'
  | 'credential-mode'
  | 'models'
  | 'validation'
  | 'playground'
  | 'fallback'
  | 'usage'
  | 'saved-configs'
  | 'exports'
  | 'demo';

interface ModelMeta {
  id: string;
  displayName: string;
  family: string;
  availability: string;
  supportsTextGeneration: boolean;
  supportsResponsesApi: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  inputCostPer1MUsd: number;
  outputCostPer1MUsd: number;
  recommendedFor: string[];
  compatibleFallbacks: string[];
}

interface SafeConnection {
  id: string;
  projectId: string;
  provider: string;
  credentialMode: CredentialMode;
  maskedKey: string;
  keyLast4: string;
  keyFingerprint: string;
  encryptionKeyVersion: string;
  connectionStatus: string;
  lastErrorCode: string;
  createdAt: string;
  updatedAt: string;
  lastValidatedAt: string | null;
  revokedAt: string | null;
}

interface SavedConfig {
  id: string;
  project_id: string;
  name: string;
  credential_mode: CredentialMode;
  primary_model: string;
  fallback_model: string;
  fallback_enabled: number;
  max_output_tokens: number;
  temperature: number;
  updated_at: string;
}

interface UsageBucket {
  requests: number;
  successCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

interface UsageEvent {
  id: string;
  project_id: string;
  credential_mode: CredentialMode;
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  request_status: string;
  error_code: string;
  estimated_cost_usd: number;
  latency_ms: number;
  request_id: string;
  fallback_used: number;
  created_at: string;
}

interface ProjectProvidersResponse {
  projectId: string;
  plan: string;
  entitlements: {
    byokEnabled: boolean;
    maxOpenAIProjects: number;
    maxSavedOpenAIConfigs: number;
    platformOpenAIDailyRequests: number;
    platformOpenAIMonthlyBudgetUsd: number;
    openaiSdkExports: 'basic' | 'advanced';
  };
  providers: {
    openai: {
      platformManaged: {
        available: boolean;
        billingMaintenancePaused: boolean;
      };
      customerByok: SafeConnection | null;
    };
  };
  configurations: SavedConfig[];
  usageSummary: {
    platformManaged: UsageBucket;
    customerByok: UsageBucket;
    platformDailyRequestsUsed: number;
    platformMonthlyCostUsd: number;
  };
}

export type ValidationStatus = 'connected' | 'invalid' | 'revoked' | 'expired' | 'unconfigured' | 'inconclusive';

interface DemoConfigResponse {
  demoEnabled: boolean;
  turnstileSiteKey: string | null;
  turnstileRequiredForVisitors: boolean;
  turnstileAction: string;
  primaryModel: string;
  fallbackModel: string;
  fallbackEnabled: boolean;
  dailyRequestLimit: number;
  dailyUsdLimit: number;
  maxOutputTokens: number;
  modelRegistryLastRefreshed: string;
}

interface ValidationResultView {
  valid: boolean;
  status: ValidationStatus;
  checkedAt: string;
  latencyMs: number;
  requestId: string;
  errorCode?: string;
  errorMessage?: string;
  modelsCount?: number;
}

interface PlaygroundResult {
  provider: string;
  requestedModel: string;
  actualModel: string;
  credentialMode: CredentialMode;
  fallbackUsed: boolean;
  attempts: number;
  outputText: string;
  latencyMs: number;
  requestId: string;
  estimatedCostUsd: number;
  executedAt: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
}

interface SupportDemoResult {
  demonstrationMode: true;
  aiGeneratedDisclosure: string;
  answer: string;
  promptInjectionGuardTriggered: boolean;
  knowledgeSources: Array<{ id: string; title: string; category: string }>;
  executionRecord: {
    provider: string;
    requestedModel: string;
    actualModel: string;
    credentialMode: CredentialMode;
    fallbackUsed: boolean;
    requestId: string;
    latencyMs: number;
    usage: { inputTokens: number; outputTokens: number; totalTokens: number };
    estimatedCostUsd: number;
    executedAt: string;
  };
}

const REFERENCE_OPENAI_MODELS: ModelMeta[] = [
  {
    id: 'gpt-6-luna',
    displayName: 'GPT-6 Luna',
    family: 'gpt-6',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 0.1,
    outputCostPer1MUsd: 0.5,
    recommendedFor: ['production', 'customer-support', 'high-volume'],
    compatibleFallbacks: ['gpt-6.1-terra', 'gpt-6.2-sol']
  },
  {
    id: 'gpt-6.1-terra',
    displayName: 'GPT-6.1 Terra',
    family: 'gpt-6',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 1.0,
    outputCostPer1MUsd: 5.0,
    recommendedFor: ['customer-support', 'fallback', 'general-chat'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-6.2-sol']
  },
  {
    id: 'gpt-6.2-sol',
    displayName: 'GPT-6.2 Sol',
    family: 'gpt-6',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 2.0,
    outputCostPer1MUsd: 10.0,
    recommendedFor: ['coding', 'agents', 'enterprise-support'],
    compatibleFallbacks: ['gpt-6.1-terra', 'gpt-6-luna']
  },
  {
    id: 'gpt-6.3-astra',
    displayName: 'GPT-6.3 Astra',
    family: 'gpt-6',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 8.0,
    outputCostPer1MUsd: 40.0,
    recommendedFor: ['complex-reasoning', 'coding'],
    compatibleFallbacks: ['gpt-6.2-sol', 'gpt-6.1-terra']
  }
];

const WORKSPACE_SCREENS: Array<{
  id: OpenAIScreenId;
  num: string;
  label: string;
  icon: typeof KeyRound;
}> = [
  { id: 'connections', num: '1', label: 'Provider Connections', icon: Layers },
  { id: 'connect', num: '2', label: 'Connect OpenAI', icon: KeyRound },
  { id: 'credential-mode', num: '3', label: 'Credential Mode', icon: Sliders },
  { id: 'models', num: '4', label: 'Model Config', icon: Cpu },
  { id: 'validation', num: '5', label: 'Validation', icon: ShieldCheck },
  { id: 'playground', num: '6', label: 'API Playground', icon: Play },
  { id: 'fallback', num: '7', label: 'Primary / Fallback', icon: GitBranch },
  { id: 'usage', num: '8', label: 'Usage Dashboard', icon: BarChart3 },
  { id: 'saved-configs', num: '9', label: 'Saved Configs', icon: FolderOpen },
  { id: 'exports', num: '10', label: 'SDK & .env Exports', icon: Code2 },
  { id: 'demo', num: 'Demo', label: 'Support Demo', icon: Bot }
];

export interface OpenAIWorkspaceViewProps {
  isSignedIn: boolean;
  onRequireSignIn: () => void;
  activeScreen?: OpenAIScreenId;
  onSelectScreen?: (screen: OpenAIScreenId) => void;
}

export function OpenAIWorkspaceView({
  isSignedIn,
  onRequireSignIn,
  activeScreen,
  onSelectScreen
}: OpenAIWorkspaceViewProps) {
  const [internalScreen, setInternalScreen] = useState<OpenAIScreenId>(activeScreen ?? 'connections');
  const currentScreen = activeScreen ?? internalScreen;

  const setScreen = (next: OpenAIScreenId) => {
    setInternalScreen(next);
    onSelectScreen?.(next);
  };

  const [projectId, setProjectId] = useState('default-project');
  const [credentialMode, setCredentialMode] = useState<CredentialMode>('CUSTOMER_BYOK');
  const [models, setModels] = useState<ModelMeta[]>([]);
  const [projectState, setProjectState] = useState<ProjectProvidersResponse | null>(null);
  const [usageEvents, setUsageEvents] = useState<UsageEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Screen 2: Connect OpenAI (BYOK) — key cleared immediately after submit
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [validating, setValidating] = useState(false);
  const [lastValidation, setLastValidation] = useState<ValidationResultView | null>(null);

  // Screen 4 & 7: Model & Primary/Fallback configuration
  const [configName, setConfigName] = useState('Production OpenAI Stack');
  const [primaryModel, setPrimaryModel] = useState('gpt-6-luna');
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [fallbackModel, setFallbackModel] = useState('gpt-6.1-terra');
  const [maxOutputTokens, setMaxOutputTokens] = useState(512);
  const [temperature, setTemperature] = useState(0.2);
  const [savingConfig, setSavingConfig] = useState(false);

  // Screen 6: API Playground
  const [systemPrompt, setSystemPrompt] = useState(
    'You are a concise, accurate AI engineering assistant.'
  );
  const [playgroundPrompt, setPlaygroundPrompt] = useState(
    'Summarize the benefits of envelope-encrypted BYOK OpenAI credentials in 3 bullet points.'
  );
  const [runningPlayground, setRunningPlayground] = useState(false);
  const [playgroundResult, setPlaygroundResult] = useState<PlaygroundResult | null>(null);

  // Screen 10: Exports
  const [exportKind, setExportKind] = useState<'typescript' | 'python' | 'env'>('typescript');
  const [copiedExport, setCopiedExport] = useState(false);

  // Phase 7: Customer Support Demo
  const [demoQuestion, setDemoQuestion] = useState(
    'How does AI Stack Studio protect customer BYOK OpenAI API keys and keep billing separate?'
  );
  const [runningDemo, setRunningDemo] = useState(false);
  const [demoResult, setDemoResult] = useState<SupportDemoResult | null>(null);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [demoConfig, setDemoConfig] = useState<DemoConfigResponse | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string>('');
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiRequest<DemoConfigResponse>('/api/demo/config', { requireAuth: false })
      .then((cfg) => {
        if (!cancelled) setDemoConfig(cfg);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveTurnstileSiteKey =
    demoConfig?.turnstileSiteKey || (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) || '';

  useEffect(() => {
    if (currentScreen !== 'demo' || isSignedIn || !effectiveTurnstileSiteKey) return;
    let cancelled = false;

    const renderWidget = () => {
      if (cancelled || !turnstileContainerRef.current) return;
      const ts = (window as unknown as {
        turnstile?: {
          render: (el: HTMLElement, opts: Record<string, unknown>) => string;
          remove: (id: string) => void;
          reset: (id: string) => void;
        };
      }).turnstile;
      if (!ts) return;
      if (turnstileWidgetIdRef.current) {
        try {
          ts.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = ts.render(turnstileContainerRef.current, {
        sitekey: effectiveTurnstileSiteKey,
        action: demoConfig?.turnstileAction || 'support_demo',
        callback: (token: string) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(''),
        'error-callback': () => setTurnstileToken('')
      });
    };

    if ((window as unknown as { turnstile?: unknown }).turnstile) {
      renderWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src*="challenges.cloudflare.com/turnstile"]'
      );
      if (existingScript) {
        existingScript.addEventListener('load', renderWidget, { once: true });
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.addEventListener('load', renderWidget, { once: true });
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      const ts = (window as unknown as { turnstile?: { remove: (id: string) => void } }).turnstile;
      if (ts && turnstileWidgetIdRef.current) {
        try {
          ts.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [currentScreen, isSignedIn, effectiveTurnstileSiteKey, demoConfig?.turnstileAction]);

  const loadWorkspace = useCallback(async () => {
    if (!isSignedIn) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const [modelsRes, projRes, usageRes] = await Promise.all([
        apiRequest<{ models: ModelMeta[] }>('/api/providers/openai/models', { requireAuth: true }),
        apiRequest<ProjectProvidersResponse>(
          `/api/projects/${encodeURIComponent(projectId)}/providers`,
          { requireAuth: true }
        ),
        apiRequest<{ events: UsageEvent[] }>(
          `/api/providers/openai/usage?projectId=${encodeURIComponent(projectId)}`,
          { requireAuth: true }
        )
      ]);
      setModels(modelsRes.models ?? []);
      setProjectState(projRes);
      setUsageEvents(usageRes.events ?? []);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load OpenAI workspace.');
    } finally {
      setLoading(false);
    }
  }, [isSignedIn, projectId]);

  useEffect(() => {
    if (isSignedIn) {
      void loadWorkspace();
    }
  }, [isSignedIn, loadWorkspace]);

  const effectiveModels = models.length > 0 ? models : REFERENCE_OPENAI_MODELS;

  const textModels = useMemo(
    () => effectiveModels.filter((m) => m.supportsTextGeneration),
    [effectiveModels]
  );

  const selectedModelMeta = useMemo(
    () => effectiveModels.find((m) => m.id === primaryModel) ?? effectiveModels[0],
    [effectiveModels, primaryModel]
  );

  const handleConnectByok = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    if (!apiKeyInput.trim()) {
      setErrorMessage('Enter an OpenAI project API key (starts with sk-).');
      return;
    }
    setConnecting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{
        connection: SafeConnection;
        validation: ValidationResultView;
      }>('/api/providers/openai/connect', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          projectId,
          apiKey: apiKeyInput.trim()
        })
      });
      // Never retain or display the complete API key after initial submission
      setApiKeyInput('');
      setLastValidation(res.validation);
      setStatusMessage(
        `Connected OpenAI BYOK key (${res.connection.maskedKey}) with KMS envelope encryption (${res.connection.encryptionKeyVersion}).`
      );
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to connect OpenAI key.');
    } finally {
      setConnecting(false);
    }
  };

  const handleValidate = async () => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setValidating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{
        validation: ValidationResultView;
        connection?: SafeConnection;
      }>('/api/providers/openai/validate', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ projectId, credentialMode })
      });
      setLastValidation(res.validation);
      if (res.validation.valid) {
        setStatusMessage(
          `Connection validated at ${res.validation.checkedAt} (${res.validation.latencyMs}ms, request ${res.validation.requestId}).`
        );
      } else {
        setErrorMessage(
          `Validation failed (${res.validation.errorCode ?? 'ERROR'}): ${res.validation.errorMessage ?? 'Rejected by OpenAI.'}`
        );
      }
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Validation request failed.');
    } finally {
      setValidating(false);
    }
  };

  const handleRevokeConnection = async () => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiRequest('/api/providers/openai/connection', {
        method: 'DELETE',
        requireAuth: true,
        body: JSON.stringify({ projectId, hardDelete: true })
      });
      setStatusMessage(`Removed encrypted BYOK OpenAI credential for project "${projectId}".`);
      setLastValidation(null);
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete connection.');
    }
  };

  const handleSaveConfiguration = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setSavingConfig(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectId)}/providers/configurations`,
        {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            name: configName,
            credentialMode,
            primaryModel,
            fallbackModel: fallbackEnabled ? fallbackModel : '',
            fallbackEnabled,
            maxOutputTokens,
            temperature
          })
        }
      );
      setStatusMessage(`Saved configuration "${configName}" for project "${projectId}".`);
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteConfiguration = async (configId: string) => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectId)}/providers/configurations/${encodeURIComponent(configId)}`,
        { method: 'DELETE', requireAuth: true }
      );
      setStatusMessage('Deleted saved OpenAI configuration.');
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete configuration.');
    }
  };

  const handleLoadSavedConfig = (cfg: SavedConfig) => {
    setConfigName(cfg.name);
    setCredentialMode(cfg.credential_mode);
    setPrimaryModel(cfg.primary_model);
    setFallbackEnabled(Boolean(cfg.fallback_enabled));
    if (cfg.fallback_model) setFallbackModel(cfg.fallback_model);
    setMaxOutputTokens(cfg.max_output_tokens);
    setTemperature(cfg.temperature);
    setStatusMessage(`Loaded configuration "${cfg.name}" into active workspace state.`);
  };

  const handleRunPlayground = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    setRunningPlayground(true);
    setErrorMessage(null);
    setPlaygroundResult(null);
    try {
      const res = await apiRequest<PlaygroundResult>('/api/providers/openai/test', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          projectId,
          credentialMode,
          model: primaryModel,
          fallbackEnabled,
          fallbackModel,
          systemPrompt,
          prompt: playgroundPrompt,
          maxOutputTokens,
          temperature
        })
      });
      setPlaygroundResult(res);
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'OpenAI test request failed.');
    } finally {
      setRunningPlayground(false);
    }
  };

  const handleRunSupportDemo = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunningDemo(true);
    setDemoError(null);
    setDemoResult(null);
    try {
      const res = await apiRequest<SupportDemoResult>('/api/demo/support', {
        method: 'POST',
        requireAuth: isSignedIn,
        body: JSON.stringify({
          question: demoQuestion,
          ...(!isSignedIn && turnstileToken ? { turnstileToken } : {})
        })
      });
      setDemoResult(res);
      // Turnstile tokens are single-use; reset widget after submission
      if (!isSignedIn) {
        setTurnstileToken('');
        const ts = (window as unknown as { turnstile?: { reset: (id: string) => void } }).turnstile;
        if (ts && turnstileWidgetIdRef.current) {
          try {
            ts.reset(turnstileWidgetIdRef.current);
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Support demonstration request failed.');
    } finally {
      setRunningDemo(false);
    }
  };

  const exportSnippet = useMemo(() => {
    const cfg = {
      projectId,
      credentialMode,
      primaryModel,
      fallbackEnabled,
      fallbackModel,
      maxOutputTokens,
      temperature
    };
    if (exportKind === 'typescript') return generateOpenAITypeScriptSdk(cfg);
    if (exportKind === 'python') return generateOpenAIPythonSdk(cfg);
    return generateOpenAIEnvTemplate(cfg);
  }, [
    exportKind,
    projectId,
    credentialMode,
    primaryModel,
    fallbackEnabled,
    fallbackModel,
    maxOutputTokens,
    temperature
  ]);

  const byokConn = projectState?.providers.openai.customerByok ?? null;
  const platformStatus = projectState?.providers.openai.platformManaged ?? null;

  return (
    <div className="space-y-6 pb-10">
      {/* Header + Project selector */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
            <Sparkles className="w-3.5 h-3.5" />
            <span>OpenAI Integration Workspace · Phases 1–7</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            OpenAI Provider &amp; BYOK Control Plane
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-2xl">
            Manage Platform-Managed and Customer-Owned BYOK OpenAI credentials, model configurations,
            server-side validation, API playground, primary/fallback routing, separated usage
            accounting, SDK/.env exports, and the public Customer Support Demonstration.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg px-2.5 py-1.5">
            <span className="text-[11px] font-medium text-slate-500">Project:</span>
            <input
              type="text"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
              className="text-xs font-mono w-32 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
              placeholder="default-project"
              aria-label="Project ID"
            />
          </div>
          {isSignedIn && (
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#16191F] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
        </div>
      </div>

      {/* Always-visible Credential Mode Status Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-[#262B36] bg-slate-50 dark:bg-[#14171D]">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-slate-600 dark:text-slate-300">
            Active Credential Mode:
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
              credentialMode === 'CUSTOMER_BYOK'
                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
            }`}
          >
            {credentialMode === 'CUSTOMER_BYOK'
              ? 'Customer-Owned BYOK (Your OpenAI Billing)'
              : 'Platform-Managed (Metered AI Stack Studio Quota)'}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            · No silent funding-source switch on failure
          </span>
        </div>
        <button
          type="button"
          onClick={() => setScreen('credential-mode')}
          className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline self-start sm:self-auto"
        >
          Switch Mode →
        </button>
      </div>

      {/* 11-Screen Navigation Bar (All 10 Phase 6 Screens + Phase 7 Demo) */}
      <ScrollTabs
        activeKey={currentScreen}
        ariaLabel="OpenAI Workspace Screens"
        pillTrack={false}
        trackClassName="pb-1 border-b border-slate-200 dark:border-[#242934]"
      >
        {WORKSPACE_SCREENS.map((s) => {
          const Icon = s.icon;
          const active = currentScreen === s.id;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setScreen(s.id)}
              className={`min-h-[44px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition-colors whitespace-nowrap shrink-0 snap-start ${
                active
                  ? s.id === 'demo'
                    ? 'border-emerald-600 text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30'
                    : 'border-indigo-600 text-indigo-600 dark:text-indigo-400 bg-indigo-50/60 dark:bg-indigo-950/30'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <span className="text-[11px] font-mono opacity-70">{s.num}</span>
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{s.label}</span>
            </button>
          );
        })}
      </ScrollTabs>

      {/* Honest Auth Notice for signed-out visitors (never hides screen structure) */}
      {!isSignedIn && currentScreen !== 'demo' && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50">
          <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div>
              <span className="font-semibold">Sign in required for authenticated project actions.</span>{' '}
              You can inspect all 10 OpenAI workspace screens, model specs, and SDK/.env templates
              now, or try the public Customer Support Demo without signing in. Sign in with Google
              to connect KMS-encrypted BYOK keys, validate credentials, run the API Playground, or
              view live project usage.
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRequireSignIn}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap"
            >
              Sign in with Google
            </button>
            <button
              type="button"
              onClick={() => setScreen('demo')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100/60 dark:hover:bg-amber-900/30 whitespace-nowrap"
            >
              Support Demo
            </button>
          </div>
        </div>
      )}

      {/* Status & Error Banners */}
      {statusMessage && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="flex items-start gap-2 px-4 py-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-800 dark:text-rose-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* SCREEN 1: Provider Connections */}
      {currentScreen === 'connections' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Platform-Managed Connection Card */}
            <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    Platform-Managed
                  </span>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 break-words">
                    AI Stack Studio Platform OpenAI Credential
                  </h2>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-semibold shrink-0 whitespace-nowrap ${
                    !isSignedIn
                      ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      : platformStatus?.billingMaintenancePaused
                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                        : platformStatus?.available
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                  }`}
                >
                  {!isSignedIn
                    ? 'Sign in to check'
                    : platformStatus?.billingMaintenancePaused
                      ? 'Paused (Maintenance)'
                      : platformStatus?.available
                        ? 'Configured (Secret Manager)'
                        : 'Unconfigured'}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Stored exclusively in server-side Secret Manager. Metered against your plan&apos;s
                daily request quota and monthly USD budget cap. Never returned to browser clients.
              </p>
              <div className="text-xs font-mono bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] rounded-xl p-3 space-y-1 text-slate-700 dark:text-slate-300">
                <div>Secret Source: GCP Secret Manager (server-side only)</div>
                <div>
                  Plan Daily Cap:{' '}
                  {projectState
                    ? `${projectState.entitlements.platformOpenAIDailyRequests} requests/day`
                    : 'Free: 5 · Pro: 100 · Team: 500'}
                </div>
                <div>
                  Monthly Cap:{' '}
                  {projectState
                    ? `$${projectState.entitlements.platformOpenAIMonthlyBudgetUsd.toFixed(2)} USD`
                    : 'Free: $0.25 · Pro: $5.00 · Team: $25.00'}
                </div>
              </div>
            </div>

            {/* Customer-Owned BYOK Connection Card */}
            <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    Customer-Owned BYOK
                  </span>
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 break-words">
                    Project OpenAI Connection ({projectId})
                  </h2>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-semibold shrink-0 whitespace-nowrap ${
                    byokConn?.connectionStatus === 'connected'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {byokConn ? byokConn.connectionStatus : isSignedIn ? 'Not connected' : 'Sign in required'}
                </span>
              </div>

              {byokConn ? (
                <div className="text-xs font-mono bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] rounded-xl p-3 space-y-1 text-slate-700 dark:text-slate-300">
                  <div>Masked Key: {byokConn.maskedKey}</div>
                  <div>Fingerprint: {byokConn.keyFingerprint}</div>
                  <div>KMS Key Version: {byokConn.encryptionKeyVersion}</div>
                  <div>Last Validated: {byokConn.lastValidatedAt ?? 'Never'}</div>
                  {byokConn.lastErrorCode && (
                    <div className="text-rose-600 dark:text-rose-400">
                      Last Error: {byokConn.lastErrorCode}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  No customer-owned OpenAI API key is connected for project{' '}
                  <span className="font-mono">{projectId}</span>. Connect your key to encrypt it
                  with Cloud KMS envelope encryption and bind it strictly to your tenant &amp;
                  project.
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setScreen('connect')}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  {byokConn ? 'Rotate Key' : 'Connect OpenAI Key'}
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('validation')}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
                >
                  Validate
                </button>
                {byokConn && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeConnection()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Revoke &amp; Delete
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 2: Connect OpenAI (BYOK) */}
      {currentScreen === 'connect' && (
        <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 max-w-2xl space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Connect OpenAI (Customer-Owned BYOK)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Your OpenAI project API key is validated server-side against OpenAI, wrapped with
              AES-256-GCM + Google Cloud KMS envelope encryption bound to your tenant &amp; project
              AAD, and never displayed again after initial submission.
            </p>
          </div>

          <form onSubmit={handleConnectByok} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Project ID
              </label>
              <input
                type="text"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
                className="w-full h-9 px-3 text-xs font-mono rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                OpenAI Project API Key
              </label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="sk-proj-..."
                autoComplete="off"
                className="w-full h-10 px-3 text-xs font-mono rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                The input field is cleared immediately upon submission. Only the last 4 characters
                and SHA-256 fingerprint are stored as non-secret metadata.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={connecting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {connecting ? 'Validating & Encrypting...' : byokConn ? 'Rotate & Encrypt Key' : 'Validate & Encrypt Key'}
              </button>
              {byokConn && (
                <button
                  type="button"
                  onClick={() => void handleRevokeConnection()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Revoke Existing Key
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* SCREEN 3: Credential Mode Selector */}
      {currentScreen === 'credential-mode' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setCredentialMode('CUSTOMER_BYOK')}
              className={`text-left p-5 rounded-2xl border-2 transition-all ${
                credentialMode === 'CUSTOMER_BYOK'
                  ? 'border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#16191F] hover:border-emerald-400'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-white min-w-0 break-words">
                  Customer-Owned BYOK
                </span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300 shrink-0 whitespace-nowrap">
                  CUSTOMER_BYOK
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Uses your project&apos;s KMS-encrypted OpenAI API key. Billed directly to your
                OpenAI organization. Never consumes AI Stack Studio platform quota.
              </p>
              <ul className="mt-3 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <li>• Strict tenant + user + project AAD encryption binding</li>
                <li>• Separate BYOK usage ledger &amp; token accounting</li>
                <li>• Never silently falls back to platform-funded keys on error</li>
              </ul>
            </button>

            <button
              type="button"
              onClick={() => setCredentialMode('PLATFORM_MANAGED')}
              className={`text-left p-5 rounded-2xl border-2 transition-all ${
                credentialMode === 'PLATFORM_MANAGED'
                  ? 'border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/20'
                  : 'border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#16191F] hover:border-indigo-400'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm font-bold text-slate-900 dark:text-white min-w-0 break-words">
                  Platform-Managed
                </span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-300">
                  PLATFORM_MANAGED
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                Uses AI Stack Studio&apos;s server-side Secret Manager OpenAI credential for
                controlled demonstrations and metered features.
              </p>
              <ul className="mt-3 space-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                <li>• Enforces atomic daily request &amp; monthly USD budget reservations</li>
                <li>• Respects BILLING_MAINTENANCE_MODE (HTTP 503 when paused)</li>
                <li>• Platform key is never exposed to client browsers or exports</li>
              </ul>
            </button>
          </div>
        </div>
      )}

      {/* SCREEN 4: Model Configuration */}
      {currentScreen === 'models' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Maintained OpenAI Model Registry &amp; Generation Parameters
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Capability metadata is maintained server-side—no hardcoded availability assumptions.
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-500">
                {models.length > 0 ? 'Loaded live from /api/providers/openai/models' : 'Reference registry preview (sign in to query live endpoint)'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {textModels.map((m) => {
                const selected = m.id === primaryModel;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPrimaryModel(m.id)}
                    className={`text-left p-3.5 rounded-xl border transition-all ${
                      selected
                        ? 'border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/30'
                        : 'border-slate-200 dark:border-[#262B36] hover:border-indigo-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-white min-w-0 break-words">
                        {m.displayName}
                      </span>
                      <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0 whitespace-nowrap">
                        {m.family}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-slate-500 mt-1 break-all">{m.id}</div>
                    <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400 [&>div]:min-w-0 [&>div]:break-words">
                      <div>Context: {(m.contextWindow / 1000).toFixed(0)}K</div>
                      <div>Max Out: {(m.maxOutputTokens / 1000).toFixed(0)}K</div>
                      <div>In: ${m.inputCostPer1MUsd}/1M</div>
                      <div>Out: ${m.outputCostPer1MUsd}/1M</div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {m.supportsResponsesApi && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
                          Responses API
                        </span>
                      )}
                      {m.recommendedFor.slice(0, 2).map((tag) => (
                        <span
                          key={tag}
                          className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-200 dark:border-[#242934]">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Selected Primary Model
                </label>
                <input
                  type="text"
                  readOnly
                  value={primaryModel}
                  className="w-full h-9 px-3 text-xs font-mono rounded-lg bg-slate-100 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-800 dark:text-slate-200"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Max Output Tokens (16–{selectedModelMeta?.maxOutputTokens ?? 16384})
                </label>
                <input
                  type="number"
                  min={16}
                  max={4096}
                  value={maxOutputTokens}
                  onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 512)}
                  className="w-full h-9 px-3 text-xs font-mono rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Temperature (0.0–2.0)
                </label>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={2}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full h-9 px-3 text-xs font-mono rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SCREEN 5: Connection Validation */}
      {currentScreen === 'validation' && (
        <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 max-w-2xl space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Server-Side Connection Validation
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Calls <code className="font-mono">POST /api/providers/openai/validate</code> to test
              the active <span className="font-semibold">{credentialMode}</span> credential directly
              against OpenAI&apos;s <code className="font-mono">GET /v1/models</code> endpoint and
              updates stored validation timestamps and error codes honestly.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleValidate()}
              disabled={validating}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white"
            >
              <ShieldCheck className="w-4 h-4" />
              {validating ? 'Validating against OpenAI...' : `Run Live Validation (${credentialMode})`}
            </button>
            <button
              type="button"
              onClick={() => setScreen('credential-mode')}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-200"
            >
              Change Mode
            </button>
          </div>

          {lastValidation ? (
            <div
              className={`rounded-xl p-4 border text-xs space-y-1.5 ${
                lastValidation.valid
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                  : lastValidation.status === 'inconclusive'
                    ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                    : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-900 dark:text-rose-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {lastValidation.valid ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : lastValidation.status === 'inconclusive' ? (
                  <AlertTriangle className="w-4 h-4" />
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                <span>Status: {lastValidation.status.toUpperCase()}</span>
              </div>
              {lastValidation.status === 'inconclusive' && (
                <div className="text-xs leading-relaxed">
                  Validation was inconclusive due to a transient provider error, timeout, or permission
                  restriction. Your stored connection status was preserved — please retry in a moment.
                </div>
              )}
              <div className="font-mono text-[11px]">Checked At: {lastValidation.checkedAt}</div>
              <div className="font-mono text-[11px]">Latency: {lastValidation.latencyMs}ms</div>
              <div className="font-mono text-[11px]">Request ID: {lastValidation.requestId}</div>
              {lastValidation.errorCode && (
                <div className="font-mono text-[11px]">
                  Error: {lastValidation.errorCode} — {lastValidation.errorMessage}
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-slate-500 bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] rounded-xl p-4">
              {byokConn?.lastValidatedAt
                ? `Last persisted BYOK validation timestamp: ${byokConn.lastValidatedAt} (status: ${byokConn.connectionStatus}${byokConn.lastErrorCode ? `, error: ${byokConn.lastErrorCode}` : ''}).`
                : 'No validation run in this session yet. Click "Run Live Validation" to verify connectivity against OpenAI.'}
            </div>
          )}
        </div>
      )}

      {/* SCREEN 6: API Playground */}
      {currentScreen === 'playground' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handleRunPlayground}
            className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-4"
          >
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white min-w-0">
                OpenAI API Playground
              </h2>
              <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400 break-all">
                {credentialMode} · {primaryModel}
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Model
              </label>
              <select
                value={primaryModel}
                onChange={(e) => setPrimaryModel(e.target.value)}
                className="w-full h-11 sm:h-9 px-3 text-base sm:text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
              >
                {textModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                System Prompt
              </label>
              <textarea
                rows={2}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                className="w-full p-2.5 text-base sm:text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                User Prompt
              </label>
              <textarea
                rows={4}
                value={playgroundPrompt}
                onChange={(e) => setPlaygroundPrompt(e.target.value)}
                className="w-full p-2.5 text-base sm:text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
                required
              />
            </div>

            <button
              type="submit"
              disabled={runningPlayground}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white"
            >
              <Play className="w-3.5 h-3.5" />
              {runningPlayground ? 'Executing live OpenAI request...' : 'Run Request via Gateway'}
            </button>
          </form>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Execution Output &amp; Telemetry
            </h2>
            {playgroundResult ? (
              <>
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {playgroundResult.outputText}
                </div>
                <div className="grid grid-cols-1 gap-1.5 min-[420px]:grid-cols-2 [&>div]:min-w-0 [&>div]:break-all text-xs font-mono bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] rounded-xl p-3 text-slate-600 dark:text-slate-400">
                  <div>Provider: {playgroundResult.provider}</div>
                  <div>Actual Model: {playgroundResult.actualModel}</div>
                  <div>Mode: {playgroundResult.credentialMode}</div>
                  <div>Fallback Used: {playgroundResult.fallbackUsed ? 'Yes' : 'No'}</div>
                  <div>
                    Tokens: {playgroundResult.usage.inputTokens} in /{' '}
                    {playgroundResult.usage.outputTokens} out
                  </div>
                  <div>Est. Cost: ${playgroundResult.estimatedCostUsd.toFixed(6)}</div>
                  <div>Latency: {playgroundResult.latencyMs}ms</div>
                  <div className="truncate">Req ID: {playgroundResult.requestId}</div>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500">
                Execute a prompt to view real OpenAI output, actual provider/model used, token
                counts, latency, estimated cost, and correlation ID. No simulated responses are
                generated.
              </p>
            )}
          </div>
        </div>
      )}

      {/* SCREEN 7: Primary / Fallback Configuration */}
      {currentScreen === 'fallback' && (
        <form
          onSubmit={handleSaveConfiguration}
          className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-6 max-w-2xl space-y-4"
        >
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Primary &amp; Fallback Routing Configuration
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Configure compatible fallback routing for transient 429/5xx/timeout failures. Fallback
              strictly preserves the active credential funding source ({credentialMode}) and records
              the actual model used.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Configuration Name
            </label>
            <input
              type="text"
              value={configName}
              onChange={(e) => setConfigName(e.target.value)}
              className="w-full h-11 sm:h-9 px-3 text-base sm:text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Primary OpenAI Model
              </label>
              <select
                value={primaryModel}
                onChange={(e) => setPrimaryModel(e.target.value)}
                className="w-full h-11 sm:h-9 px-3 text-base sm:text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
              >
                {textModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Fallback OpenAI Model
              </label>
              <select
                value={fallbackModel}
                disabled={!fallbackEnabled}
                onChange={(e) => setFallbackModel(e.target.value)}
                className="w-full h-9 px-3 text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100 disabled:opacity-50"
              >
                {textModels
                  .filter((m) => m.id !== primaryModel)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.id})
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={fallbackEnabled}
              onChange={(e) => setFallbackEnabled(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>
              Enable automatic fallback to compatible model on transient 429/5xx/timeout errors
              (never switches credential mode)
            </span>
          </label>

          <button
            type="submit"
            disabled={savingConfig}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white"
          >
            <Save className="w-3.5 h-3.5" />
            {savingConfig ? 'Saving...' : 'Save Configuration to Project'}
          </button>
        </form>
      )}

      {/* SCREEN 8: Usage Dashboard */}
      {currentScreen === 'usage' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5">
              <div className="text-[11px] font-mono uppercase text-indigo-600 dark:text-indigo-400">
                Platform-Managed Usage (Metered Quota)
              </div>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 tabular-nums">
                <div className="min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    {projectState?.usageSummary.platformManaged.requests ?? 0}
                  </div>
                  <div className="text-xs text-slate-500">Total Requests</div>
                </div>
                <div className="min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    {(projectState?.usageSummary.platformManaged.totalTokens ?? 0).toLocaleString()}
                  </div>
                  <div className="text-xs text-slate-500">Total Tokens</div>
                </div>
                <div className="col-span-2 sm:col-span-1 min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    ${(projectState?.usageSummary.platformManaged.estimatedCostUsd ?? 0).toFixed(4)}
                  </div>
                  <div className="text-xs text-slate-500">Est. USD</div>
                </div>
              </div>
              {projectState && (
                <div className="mt-3 pt-3 border-t border-slate-200 dark:border-[#242934] text-[11px] text-slate-500">
                  Today: {projectState.usageSummary.platformDailyRequestsUsed} /{' '}
                  {projectState.entitlements.platformOpenAIDailyRequests} requests · Month: $
                  {projectState.usageSummary.platformMonthlyCostUsd.toFixed(4)} / $
                  {projectState.entitlements.platformOpenAIMonthlyBudgetUsd.toFixed(2)}
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5">
              <div className="text-[11px] font-mono uppercase text-emerald-600 dark:text-emerald-400">
                Customer-Owned BYOK Usage (Separate Ledger)
              </div>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 tabular-nums">
                <div className="min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    {projectState?.usageSummary.customerByok.requests ?? 0}
                  </div>
                  <div className="text-xs text-slate-500">Total Requests</div>
                </div>
                <div className="min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    {(projectState?.usageSummary.customerByok.totalTokens ?? 0).toLocaleString()}
                  </div>
                  <div className="text-xs text-slate-500">Total Tokens</div>
                </div>
                <div className="col-span-2 sm:col-span-1 min-w-0">
                  <div className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                    ${(projectState?.usageSummary.customerByok.estimatedCostUsd ?? 0).toFixed(4)}
                  </div>
                  <div className="text-xs text-slate-500">Est. USD</div>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-200 dark:border-[#242934] text-[11px] text-slate-500">
                Billed directly by OpenAI — never deducted from platform-funded quota.
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
              Recent Execution Records
            </h2>
            {usageEvents.length === 0 ? (
              <p className="text-xs text-slate-500">
                {isSignedIn
                  ? 'No OpenAI usage events recorded for this project yet.'
                  : 'Sign in to inspect your project execution records.'}
              </p>
            ) : (
              <div className="relative after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-8 after:bg-gradient-to-l after:from-white dark:after:from-[#16191F] after:to-transparent md:after:hidden">
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Recent execution records, scrollable"
                  className="overflow-x-auto"
                >
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#242934] text-xs text-slate-500">
                        <th className="py-2 pr-3 sticky left-0 bg-white dark:bg-[#16191F] z-10">Time</th>
                        <th className="py-2 pr-3">Mode</th>
                        <th className="py-2 pr-3">Model</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Tokens</th>
                        <th className="py-2 pr-3">Latency</th>
                        <th className="py-2">Fallback</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#20242E] font-mono text-xs">
                      {usageEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-2 pr-3 whitespace-nowrap sticky left-0 bg-white dark:bg-[#16191F] z-10">
                            {ev.created_at}
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">{ev.credential_mode}</td>
                          <td className="py-2 pr-3 break-all">{ev.model}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{ev.request_status}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{ev.total_tokens}</td>
                          <td className="py-2 pr-3 whitespace-nowrap">{ev.latency_ms}ms</td>
                          <td className="py-2 whitespace-nowrap">{ev.fallback_used ? 'Yes' : 'No'}</td>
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

      {/* SCREEN 9: Saved Configurations */}
      {currentScreen === 'saved-configs' && (
        <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white break-words">
                Saved Project Configurations ({projectId})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Persisted in PostgreSQL <code className="font-mono">provider_configurations</code>{' '}
                (no secrets stored in configuration rows).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setScreen('fallback')}
              className="min-h-[44px] sm:min-h-0 self-start sm:self-auto px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap shrink-0"
            >
              + New Configuration
            </button>
          </div>

          {!isSignedIn ? (
            <p className="text-xs text-slate-500">
              Sign in with Google to view, load, or delete saved configurations for your project.
            </p>
          ) : (projectState?.configurations ?? []).length === 0 ? (
            <p className="text-xs text-slate-500">
              No saved configurations for project <span className="font-mono">{projectId}</span>{' '}
              yet. Create one in Screen 7 (Primary / Fallback).
            </p>
          ) : (
            <div className="space-y-2.5">
              {(projectState?.configurations ?? []).map((cfg) => (
                <div
                  key={cfg.id}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 p-3.5 rounded-xl bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934]"
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      {cfg.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {cfg.credential_mode} · primary: {cfg.primary_model}
                      {cfg.fallback_enabled && cfg.fallback_model
                        ? ` → fallback: ${cfg.fallback_model}`
                        : ' · fallback off'}
                      {' · '}maxTokens: {cfg.max_output_tokens} · temp: {cfg.temperature}
                    </div>
                    <div className="text-[11px] text-slate-400">Updated: {cfg.updated_at}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleLoadSavedConfig(cfg)}
                      className="px-2.5 py-1 text-xs font-medium rounded-lg border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteConfiguration(cfg.id)}
                      className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                      aria-label="Delete saved configuration"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SCREEN 10: SDK and Environment Exports */}
      {currentScreen === 'exports' && (
        <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Reusable SDK &amp; Environment Exports
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Always uses environment variable placeholders—never embeds real or complete API keys.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'typescript', label: 'TypeScript SDK' },
                  { id: 'python', label: 'Python SDK' },
                  { id: 'env', label: '.env Template' }
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setExportKind(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                    exportKind === t.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {t.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(exportSnippet);
                  setCopiedExport(true);
                  setTimeout(() => setCopiedExport(false), 1800);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#262B36] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedExport ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
            <code>{exportSnippet}</code>
          </pre>
        </div>
      )}

      {/* PHASE 7: Public Customer Support Demonstration */}
      {currentScreen === 'demo' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handleRunSupportDemo}
            className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-full">
                  <Activity className="w-3 h-3" />
                  Visible Demonstration Mode · Platform-Managed OpenAI
                </span>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white mt-2">
                  OpenAI Customer Support Demonstration
                </h2>
              </div>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Retrieves ONLY approved public AI Stack Studio documentation, applies XML-delimited
              prompt-injection protections, enforces output limits (320 tokens) &amp; IP rate
              limiting, and returns a real OpenAI execution record. Zero access to real customer
              records.
            </p>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Visitor Support Question
              </label>
              <textarea
                rows={4}
                value={demoQuestion}
                onChange={(e) => setDemoQuestion(e.target.value)}
                placeholder="Ask a question about AI Stack Studio's OpenAI BYOK security, failover routing, plans, or SDK exports..."
                className="w-full p-3 text-xs rounded-lg bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#262B36] text-slate-900 dark:text-slate-100"
                required
              />
            </div>

            {!isSignedIn && (
              <div className="space-y-2">
                {effectiveTurnstileSiteKey ? (
                  <div ref={turnstileContainerRef} className="min-h-[65px]" />
                ) : (
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-[11px] text-amber-800 dark:text-amber-200">
                    Human verification (Cloudflare Turnstile) is required for signed-out visitors. Sign in with Google to run the support demo now.
                  </div>
                )}
              </div>
            )}

            {demoConfig && (
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Server-pinned model: {demoConfig.primaryModel} · Max output: {demoConfig.maxOutputTokens} tokens · Global UTC daily cap: {demoConfig.dailyRequestLimit} reqs / ${demoConfig.dailyUsdLimit.toFixed(2)}
              </div>
            )}

            <button
              type="submit"
              disabled={runningDemo}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white"
            >
              <Bot className="w-4 h-4" />
              {runningDemo ? 'Querying OpenAI...' : 'Ask Support Assistant'}
            </button>

            {demoError && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-800 dark:text-rose-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{demoError}</span>
              </div>
            )}
          </form>

          <div className="bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              AI Response &amp; Execution Record
            </h2>
            {demoResult ? (
              <>
                <div className="p-2.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/50 text-[11px] text-indigo-800 dark:text-indigo-200">
                  {demoResult.aiGeneratedDisclosure}
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                  {demoResult.answer}
                </div>
                <div className="text-[11px] text-slate-500">
                  <span className="font-semibold">Approved Knowledge Sources:</span>{' '}
                  {demoResult.knowledgeSources.map((s) => s.title).join(' · ')}
                </div>
                <div className="grid grid-cols-1 gap-1.5 min-[420px]:grid-cols-2 [&>div]:min-w-0 [&>div]:break-all text-xs font-mono bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-[#242934] rounded-xl p-3 text-slate-600 dark:text-slate-400">
                  <div>Provider: {demoResult.executionRecord.provider}</div>
                  <div>Actual Model: {demoResult.executionRecord.actualModel}</div>
                  <div>Mode: {demoResult.executionRecord.credentialMode}</div>
                  <div>
                    Fallback: {demoResult.executionRecord.fallbackUsed ? 'Yes' : 'No'}
                  </div>
                  <div>
                    Tokens: {demoResult.executionRecord.usage.inputTokens} in /{' '}
                    {demoResult.executionRecord.usage.outputTokens} out
                  </div>
                  <div>Latency: {demoResult.executionRecord.latencyMs}ms</div>
                  <div className="col-span-1 min-[420px]:col-span-2 break-all">
                    Request ID: {demoResult.executionRecord.requestId}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500">
                Submit a support question to execute a live Platform-Managed OpenAI request via{' '}
                <code className="font-mono">POST /api/demo/support</code> and inspect the returned
                disclosure, approved knowledge sources, and execution metadata.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
