import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Code2,
  Copy,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  generateOpenAIEnvTemplate,
  generateOpenAIPythonSdk,
  generateOpenAITypeScriptSdk
} from '../lib/openaiExporters';

type CredentialMode = 'PLATFORM_MANAGED' | 'CUSTOMER_BYOK';
type WorkspaceSubTab = 'connect' | 'playground' | 'usage' | 'exports' | 'demo';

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

export interface OpenAIWorkspaceViewProps {
  isSignedIn: boolean;
  onRequireSignIn: () => void;
}

export function OpenAIWorkspaceView({ isSignedIn, onRequireSignIn }: OpenAIWorkspaceViewProps) {
  const [subTab, setSubTab] = useState<WorkspaceSubTab>('connect');
  const [projectId, setProjectId] = useState('default-project');
  const [credentialMode, setCredentialMode] = useState<CredentialMode>('CUSTOMER_BYOK');
  const [models, setModels] = useState<ModelMeta[]>([]);
  const [projectState, setProjectState] = useState<ProjectProvidersResponse | null>(null);
  const [usageEvents, setUsageEvents] = useState<UsageEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Connect / Rotate BYOK key state (never retained after submission)
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationNotice, setValidationNotice] = useState<{
    valid: boolean;
    checkedAt: string;
    latencyMs: number;
    message: string;
  } | null>(null);

  // Model & fallback configuration state
  const [configName, setConfigName] = useState('Resilient Support OpenAI Stack');
  const [primaryModel, setPrimaryModel] = useState('gpt-4.1-mini');
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [fallbackModel, setFallbackModel] = useState('gpt-4o-mini');
  const [maxOutputTokens, setMaxOutputTokens] = useState(512);
  const [temperature, setTemperature] = useState(0.2);

  // Playground state
  const [playgroundPrompt, setPlaygroundPrompt] = useState(
    'Draft a concise 3-bullet onboarding checklist for a SaaS customer support team adopting OpenAI with fallback routing.'
  );
  const [runningPlayground, setRunningPlayground] = useState(false);
  const [playgroundResult, setPlaygroundResult] = useState<PlaygroundResult | null>(null);

  // Export state
  const [exportKind, setExportKind] = useState<'typescript' | 'python' | 'env'>('typescript');
  const [copiedExport, setCopiedExport] = useState(false);

  // Customer Support Demo state
  const [demoQuestion, setDemoQuestion] = useState(
    'How does AI Stack Studio keep BYOK OpenAI keys encrypted and separated from platform quota?'
  );
  const [runningDemo, setRunningDemo] = useState(false);
  const [demoResult, setDemoResult] = useState<SupportDemoResult | null>(null);
  const [demoError, setDemoError] = useState<string | null>(null);

  const textModels = useMemo(() => models.filter((m) => m.supportsTextGeneration), [models]);

  const loadWorkspace = useCallback(async () => {
    if (!isSignedIn) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const [modelsRes, projRes, usageRes] = await Promise.all([
        apiRequest<{ models: ModelMeta[] }>('/api/providers/openai/models', { requireAuth: true }),
        apiRequest<ProjectProvidersResponse>(`/api/projects/${encodeURIComponent(projectId)}/providers`, {
          requireAuth: true
        }),
        apiRequest<{ events: UsageEvent[] }>(
          `/api/providers/openai/usage?projectId=${encodeURIComponent(projectId)}`,
          { requireAuth: true }
        )
      ]);
      setModels(modelsRes.models || []);
      setProjectState(projRes);
      setUsageEvents(usageRes.events || []);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load OpenAI workspace.');
    } finally {
      setLoading(false);
    }
  }, [isSignedIn, projectId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleConnectKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setConnecting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{
        rotated: boolean;
        connection: SafeConnection;
        validation: { valid: boolean; checkedAt: string; latencyMs: number };
      }>('/api/providers/openai/connect', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ projectId, apiKey: apiKeyInput.trim() })
      });
      // Immediately clear plaintext key from React memory
      setApiKeyInput('');
      setStatusMessage(
        res.rotated
          ? `Rotated OpenAI BYOK key (${res.connection.maskedKey}) and encrypted with KMS envelope (${res.connection.encryptionKeyVersion}).`
          : `Connected OpenAI BYOK key (${res.connection.maskedKey}) and encrypted with KMS envelope (${res.connection.encryptionKeyVersion}).`
      );
      setValidationNotice({
        valid: true,
        checkedAt: res.validation.checkedAt,
        latencyMs: res.validation.latencyMs,
        message: 'Key verified against OpenAI /v1/models and stored encrypted.'
      });
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to connect OpenAI key.');
    } finally {
      setConnecting(false);
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    setErrorMessage(null);
    setValidationNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        validation: { valid: boolean; checkedAt: string; latencyMs: number; errorMessage?: string; availableModelCount?: number };
      }>('/api/providers/openai/validate', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({ projectId, credentialMode })
      });
      setValidationNotice({
        valid: res.validation.valid,
        checkedAt: res.validation.checkedAt,
        latencyMs: res.validation.latencyMs,
        message: res.validation.valid
          ? `Connection verified (${res.validation.availableModelCount ?? 0} models visible, ${res.validation.latencyMs}ms).`
          : res.validation.errorMessage || 'Validation failed.'
      });
      await loadWorkspace();
    } catch (err) {
      setValidationNotice({
        valid: false,
        checkedAt: new Date().toISOString(),
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Validation request failed.'
      });
    } finally {
      setValidating(false);
    }
  };

  const handleDeleteConnection = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/providers/openai/connection?projectId=${encodeURIComponent(projectId)}`, {
        method: 'DELETE',
        requireAuth: true
      });
      setStatusMessage('Revoked and deleted encrypted OpenAI BYOK credential for this project.');
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete connection.');
    }
  };

  const handleSaveConfig = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiRequest(`/api/projects/${encodeURIComponent(projectId)}/providers/configurations`, {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          name: configName,
          credentialMode,
          primaryModel,
          fallbackEnabled,
          fallbackModel,
          maxOutputTokens,
          temperature
        })
      });
      setStatusMessage(`Saved configuration "${configName}" for project ${projectId}.`);
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save configuration.');
    }
  };

  const handleDeleteConfig = async (configId: string) => {
    setErrorMessage(null);
    try {
      await apiRequest(
        `/api/projects/${encodeURIComponent(projectId)}/providers/configurations/${encodeURIComponent(configId)}`,
        { method: 'DELETE', requireAuth: true }
      );
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to delete configuration.');
    }
  };

  const handleRunPlayground = async () => {
    setRunningPlayground(true);
    setErrorMessage(null);
    setPlaygroundResult(null);
    try {
      const res = await apiRequest<{ result: PlaygroundResult }>('/api/providers/openai/test', {
        method: 'POST',
        requireAuth: true,
        body: JSON.stringify({
          projectId,
          credentialMode,
          model: primaryModel,
          fallbackEnabled,
          fallbackModel,
          prompt: playgroundPrompt,
          maxOutputTokens,
          temperature
        })
      });
      setPlaygroundResult(res.result);
      await loadWorkspace();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Playground execution failed.');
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
        body: JSON.stringify({
          question: demoQuestion,
          model: primaryModel,
          fallbackEnabled,
          fallbackModel
        })
      });
      setDemoResult(res);
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Support demonstration request failed.');
    } finally {
      setRunningDemo(false);
    }
  };

  const exportCode = useMemo(() => {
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
  }, [projectId, credentialMode, primaryModel, fallbackEnabled, fallbackModel, maxOutputTokens, temperature, exportKind]);

  const handleCopyExport = async () => {
    await navigator.clipboard.writeText(exportCode);
    setCopiedExport(true);
    setTimeout(() => setCopiedExport(false), 1800);
  };

  const byokConn = projectState?.providers.openai.customerByok ?? null;
  const platformStatus = projectState?.providers.openai.platformManaged;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-4 border-b border-slate-200 dark:border-[#242934]">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 mb-2">
            <ShieldCheck className="w-3.5 h-3.5" />
            OpenAI Integration Workspace · Platform + Customer BYOK
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            OpenAI Provider Gateway &amp; Workspace
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Configure KMS-encrypted BYOK credentials, primary/fallback routing, separated usage accounting, SDK exports, and the live Customer Support Demo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#2A303C] bg-white dark:bg-[#191D25]">
            <span className="text-[11px] text-slate-500">Project:</span>
            <input
              type="text"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}
              className="text-xs font-mono font-semibold text-slate-900 dark:text-white bg-transparent w-32 focus:outline-none"
              aria-label="Project ID"
            />
          </div>
          {isSignedIn && (
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border border-slate-200 dark:border-[#2A303C] bg-white dark:bg-[#191D25] hover:bg-slate-50 dark:hover:bg-[#232833] text-slate-700 dark:text-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'connect', label: 'Connections & Models', icon: KeyRound },
            { id: 'playground', label: 'API Playground', icon: Play },
            { id: 'usage', label: 'Usage & Quotas', icon: BarChart3 },
            { id: 'exports', label: 'SDK & .env Exports', icon: Code2 },
            { id: 'demo', label: 'Customer Support Demo', icon: Bot }
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors border ${
                active
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-white dark:bg-[#191D25] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#262B36] hover:border-indigo-400'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Status & Error Banners */}
      {statusMessage && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Auth Gate for Workspace tabs (Support Demo remains accessible to visitors) */}
      {!isSignedIn && subTab !== 'demo' ? (
        <div className="p-8 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] text-center space-y-3">
          <KeyRound className="w-8 h-8 text-indigo-500 mx-auto" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">
            Sign in to manage OpenAI credentials &amp; configurations
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            All BYOK credentials are bound to your verified Firebase tenant and encrypted server-side before storage. You can also try the public Customer Support Demo tab without signing in.
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onRequireSignIn}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Sign in with Google
            </button>
            <button
              type="button"
              onClick={() => setSubTab('demo')}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#2F3748] text-slate-700 dark:text-slate-200"
            >
              Open Support Demo
            </button>
          </div>
        </div>
      ) : null}

      {/* TAB 1: Connections, Credential Mode Selector, Model & Fallback Config, Saved Configs */}
      {isSignedIn && subTab === 'connect' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Credential Mode Selector + Connect OpenAI */}
          <div className="space-y-4">
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">1. Credential Mode</h2>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-[#232833] text-slate-600 dark:text-slate-300">
                  {credentialMode === 'CUSTOMER_BYOK' ? 'Customer-Owned BYOK' : 'Platform-Managed'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setCredentialMode('CUSTOMER_BYOK')}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    credentialMode === 'CUSTOMER_BYOK'
                      ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/30'
                      : 'border-slate-200 dark:border-[#2A303C]'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900 dark:text-white">Customer-Owned BYOK</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Your OpenAI project key. Encrypted with KMS. Billed directly by OpenAI.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setCredentialMode('PLATFORM_MANAGED')}
                  className={`p-3 rounded-xl border text-left transition-colors ${
                    credentialMode === 'PLATFORM_MANAGED'
                      ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/30'
                      : 'border-slate-200 dark:border-[#2A303C]'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900 dark:text-white">Platform-Managed</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Metered platform key for demos. Subject to plan daily quota &amp; budget cap.
                  </div>
                </button>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between pt-1">
                <span>
                  Platform Key Status:{' '}
                  <strong className={platformStatus?.available ? 'text-emerald-600' : 'text-amber-600'}>
                    {platformStatus?.available ? 'Configured on Server' : 'Not Configured'}
                  </strong>
                </span>
                {platformStatus?.billingMaintenancePaused && (
                  <span className="text-amber-600 font-semibold">Billing Maintenance Active</span>
                )}
              </div>
            </div>

            {/* Connect / Rotate BYOK Form */}
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  2. OpenAI BYOK Connection ({projectId})
                </h2>
                {byokConn && (
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      byokConn.connectionStatus === 'connected'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                    }`}
                  >
                    {byokConn.connectionStatus}
                  </span>
                )}
              </div>

              {byokConn ? (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#14171D] border border-slate-200 dark:border-[#262B36] text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Stored Key (masked):</span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">{byokConn.maskedKey}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Envelope Key Version:</span>
                    <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">{byokConn.encryptionKeyVersion}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Last Validated:</span>
                    <span className="text-slate-700 dark:text-slate-300">
                      {byokConn.lastValidatedAt ? new Date(byokConn.lastValidatedAt).toLocaleString() : 'Never'}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No BYOK key connected for <span className="font-mono">{projectId}</span>. Enter an OpenAI project key below to validate and store it encrypted.
                </p>
              )}

              <form onSubmit={handleConnectKey} className="space-y-3">
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="sk-proj-... (never displayed again after submission)"
                  autoComplete="off"
                  className="w-full h-10 px-3 text-xs font-mono rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={connecting || !apiKeyInput.trim()}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    {connecting ? 'Validating & Encrypting...' : byokConn ? 'Rotate BYOK Key' : 'Connect & Encrypt Key'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleValidate()}
                    disabled={validating}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#2F3748] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#232833]"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    {validating ? 'Validating...' : 'Validate Connection'}
                  </button>
                  {byokConn && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteConnection()}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-rose-600 border border-rose-200 dark:border-rose-900/60 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Revoke &amp; Delete
                    </button>
                  )}
                </div>
              </form>

              {validationNotice && (
                <div
                  className={`p-3 rounded-xl text-xs border ${
                    validationNotice.valid
                      ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200'
                      : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  <div className="font-semibold">{validationNotice.message}</div>
                  <div className="text-[11px] opacity-80 mt-0.5">
                    Checked at {new Date(validationNotice.checkedAt).toLocaleString()} · Latency {validationNotice.latencyMs}ms
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Model & Primary/Fallback Configuration + Saved Configurations */}
          <div className="space-y-4">
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                3. Model &amp; Primary/Fallback Routing
              </h2>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Configuration Name</label>
                  <input
                    type="text"
                    value={configName}
                    onChange={(e) => setConfigName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Primary Model</label>
                    <select
                      value={primaryModel}
                      onChange={(e) => setPrimaryModel(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white"
                    >
                      {(textModels.length > 0 ? textModels : [{ id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini' }]).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.displayName} ({m.id})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Compatible Fallback Model
                    </label>
                    <select
                      value={fallbackModel}
                      disabled={!fallbackEnabled}
                      onChange={(e) => setFallbackModel(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white disabled:opacity-50"
                    >
                      {(textModels.length > 0 ? textModels : [{ id: 'gpt-4o-mini', displayName: 'GPT-4o mini' }])
                        .filter((m) => m.id !== primaryModel)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.displayName} ({m.id})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fallbackEnabled}
                    onChange={(e) => setFallbackEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span className="text-slate-700 dark:text-slate-300">
                    Enable compatible fallback routing on transient 429/5xx/circuit-open errors (never switches funding source)
                  </span>
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Max Output Tokens</label>
                    <input
                      type="number"
                      min={16}
                      max={4096}
                      value={maxOutputTokens}
                      onChange={(e) => setMaxOutputTokens(Number(e.target.value))}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Temperature (0–2)</label>
                    <input
                      type="number"
                      min={0}
                      max={2}
                      step={0.1}
                      value={temperature}
                      onChange={(e) => setTemperature(Number(e.target.value))}
                      className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2F3748] bg-white dark:bg-[#14171D] text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveConfig()}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Configuration
                </button>
              </div>
            </div>

            {/* Saved Configurations */}
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">4. Saved Configurations</h2>
                <span className="text-[11px] text-slate-500">
                  {projectState?.configurations.length ?? 0} / {projectState?.entitlements.maxSavedOpenAIConfigs ?? 2}
                </span>
              </div>

              {!projectState?.configurations.length ? (
                <p className="text-xs text-slate-500">No saved OpenAI configurations for this project yet.</p>
              ) : (
                <div className="space-y-2">
                  {projectState.configurations.map((cfg) => (
                    <div
                      key={cfg.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-[#262B36] flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">{cfg.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {cfg.primary_model}
                          {cfg.fallback_enabled ? ` -> ${cfg.fallback_model}` : ''} · {cfg.credential_mode}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setConfigName(cfg.name);
                            setCredentialMode(cfg.credential_mode);
                            setPrimaryModel(cfg.primary_model);
                            setFallbackEnabled(Boolean(cfg.fallback_enabled));
                            if (cfg.fallback_model) setFallbackModel(cfg.fallback_model);
                            setMaxOutputTokens(cfg.max_output_tokens);
                            setTemperature(cfg.temperature);
                          }}
                          className="px-2.5 py-1 rounded-md text-[11px] font-semibold border border-slate-300 dark:border-[#2F3748] text-slate-700 dark:text-slate-200"
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteConfig(cfg.id)}
                          className="p-1.5 rounded-md text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                          aria-label="Delete configuration"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: API Playground */}
      {isSignedIn && subTab === 'playground' && (
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">OpenAI API Playground</h2>
              <p className="text-[11px] text-slate-500">
                Executes through the AI Provider Gateway using{' '}
                <strong className="font-mono">{credentialMode}</strong> · Primary{' '}
                <strong className="font-mono">{primaryModel}</strong>
                {fallbackEnabled ? ` -> Fallback ${fallbackModel}` : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={runningPlayground || !playgroundPrompt.trim()}
              onClick={() => void handleRunPlayground()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {runningPlayground ? 'Running...' : 'Send Request'}
            </button>
          </div>

          <textarea
            rows={4}
            value={playgroundPrompt}
            onChange={(e) => setPlaygroundPrompt(e.target.value)}
            className="w-full p-3 text-xs rounded-xl border border-slate-300 dark:border-[#2F3748] bg-slate-50 dark:bg-[#14171D] text-slate-900 dark:text-white"
            placeholder="Enter a prompt to test OpenAI via the server-side gateway..."
          />

          {playgroundResult && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                  Mode: {playgroundResult.credentialMode}
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#232833] text-slate-700 dark:text-slate-200">
                  Actual Model: {playgroundResult.actualModel}
                </span>
                {playgroundResult.fallbackUsed && (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800">Fallback Used</span>
                )}
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#232833] text-slate-700 dark:text-slate-200">
                  Tokens: {playgroundResult.usage.inputTokens} in / {playgroundResult.usage.outputTokens} out
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-[#232833] text-slate-700 dark:text-slate-200">
                  {playgroundResult.latencyMs}ms · ${playgroundResult.estimatedCostUsd.toFixed(6)}
                </span>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#14171D] border border-slate-200 dark:border-[#262B36] text-xs whitespace-pre-wrap text-slate-800 dark:text-slate-100">
                {playgroundResult.outputText}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Usage Dashboard (Separated Platform-Managed vs Customer BYOK) */}
      {isSignedIn && subTab === 'usage' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-2">
              <div className="text-xs font-bold text-indigo-600 dark:text-indigo-400">
                Platform-Managed Usage (Metered Quota)
              </div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white">
                {projectState?.usageSummary.platformDailyRequestsUsed ?? 0} /{' '}
                {projectState?.entitlements.platformOpenAIDailyRequests ?? 5} req today
              </div>
              <div className="text-xs text-slate-500">
                Monthly spend: ${(projectState?.usageSummary.platformMonthlyCostUsd ?? 0).toFixed(4)} / $
                {(projectState?.entitlements.platformOpenAIMonthlyBudgetUsd ?? 0.25).toFixed(2)} budget ·{' '}
                {projectState?.usageSummary.platformManaged.totalTokens ?? 0} total tokens
              </div>
            </div>

            <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-2">
              <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                Customer-Owned BYOK Usage (Separate Accounting)
              </div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white">
                {projectState?.usageSummary.customerByok.requests ?? 0} requests
              </div>
              <div className="text-xs text-slate-500">
                Est. OpenAI bill: ${(projectState?.usageSummary.customerByok.estimatedCostUsd ?? 0).toFixed(5)} ·{' '}
                {projectState?.usageSummary.customerByok.totalTokens ?? 0} tokens · Never consumes platform quota
              </div>
            </div>
          </div>

          <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25]">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white mb-3">Recent Execution Records</h2>
            {usageEvents.length === 0 ? (
              <p className="text-xs text-slate-500">No OpenAI usage events recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262B36] text-[11px] text-slate-500">
                      <th className="py-2 pr-3">Time</th>
                      <th className="py-2 pr-3">Mode</th>
                      <th className="py-2 pr-3">Model</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Tokens</th>
                      <th className="py-2 pr-3">Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageEvents.slice(0, 20).map((ev) => (
                      <tr key={ev.id} className="border-b border-slate-100 dark:border-[#202530]">
                        <td className="py-2 pr-3 text-slate-500">{new Date(ev.created_at).toLocaleTimeString()}</td>
                        <td className="py-2 pr-3 font-mono text-[11px]">{ev.credential_mode}</td>
                        <td className="py-2 pr-3 font-mono">
                          {ev.model}
                          {ev.fallback_used ? ' (fallback)' : ''}
                        </td>
                        <td className="py-2 pr-3">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              ev.request_status === 'success'
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {ev.request_status}
                            {ev.error_code ? ` (${ev.error_code})` : ''}
                          </span>
                        </td>
                        <td className="py-2 pr-3 font-mono">{ev.total_tokens}</td>
                        <td className="py-2 pr-3 font-mono">{ev.latency_ms}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: SDK & Environment Exports */}
      {isSignedIn && subTab === 'exports' && (
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {(
                [
                  { id: 'typescript', label: 'TypeScript SDK' },
                  { id: 'python', label: 'Python SDK' },
                  { id: 'env', label: '.env Template' }
                ] as const
              ).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setExportKind(k.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    exportKind === k.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'border-slate-200 dark:border-[#2A303C] text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void handleCopyExport()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 dark:border-[#2F3748] text-slate-700 dark:text-slate-200"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedExport ? 'Copied!' : 'Copy Snippet'}
            </button>
          </div>
          <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
            {exportCode}
          </pre>
        </div>
      )}

      {/* TAB 5: Customer Support Demonstration (Phase 7) */}
      {subTab === 'demo' && (
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-[#262B36] bg-white dark:bg-[#191D25] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 mb-1.5">
                <Sparkles className="w-3 h-3" />
                Live Demonstration Mode · Platform-Managed OpenAI
              </div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                OpenAI-Powered Customer Support Assistant Demo
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Answers questions strictly from approved public AI Stack Studio documentation with prompt-injection defenses and zero access to real customer records.
              </p>
            </div>
          </div>

          <form onSubmit={handleRunSupportDemo} className="space-y-3">
            <textarea
              rows={3}
              value={demoQuestion}
              onChange={(e) => setDemoQuestion(e.target.value)}
              placeholder="Ask a question about AI Stack Studio's OpenAI BYOK security, failover routing, plans, or SDK exports..."
              className="w-full p-3 text-xs rounded-xl border border-slate-300 dark:border-[#2F3748] bg-slate-50 dark:bg-[#14171D] text-slate-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={runningDemo || demoQuestion.trim().length < 5}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Bot className="w-3.5 h-3.5" />
              {runningDemo ? 'Generating via OpenAI...' : 'Ask Support Assistant'}
            </button>
          </form>

          {demoError && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Demonstration Unavailable</div>
                <div className="mt-0.5">{demoError}</div>
              </div>
            </div>
          )}

          {demoResult && (
            <div className="space-y-3 pt-2">
              <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 text-[11px] text-indigo-900 dark:text-indigo-200">
                {demoResult.aiGeneratedDisclosure}
              </div>

              <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#14171D] border border-slate-200 dark:border-[#262B36] text-xs whitespace-pre-wrap text-slate-800 dark:text-slate-100">
                {demoResult.answer}
              </div>

              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#262B36] text-[11px] space-y-1.5">
                <div className="font-bold text-slate-700 dark:text-slate-200">Actual Provider Execution Record</div>
                <div className="flex flex-wrap gap-2 font-mono text-slate-600 dark:text-slate-300">
                  <span>Provider: {demoResult.executionRecord.provider}</span>
                  <span>· Model: {demoResult.executionRecord.actualModel}</span>
                  <span>· Mode: {demoResult.executionRecord.credentialMode}</span>
                  <span>· Fallback: {demoResult.executionRecord.fallbackUsed ? 'Yes' : 'No'}</span>
                  <span>· Tokens: {demoResult.executionRecord.usage.totalTokens}</span>
                  <span>· Latency: {demoResult.executionRecord.latencyMs}ms</span>
                  <span>· ReqID: {demoResult.executionRecord.requestId}</span>
                </div>
                <div className="text-slate-500">
                  Knowledge Sources: {demoResult.knowledgeSources.map((k) => k.title).join(' · ')}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
