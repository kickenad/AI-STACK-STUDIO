import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Layers,
  Save,
  Sparkles
} from 'lucide-react';
import { PROVIDER_BY_ID } from '../shared/catalog';
import type { StackAssignment } from '../lib/exporters';
import { apiRequest } from '../lib/api';
import { saveUserDiagram, type CloudDiagram } from '../lib/firestoreStore';
import { applyLayerEdits, parseSvgLayers, type ParsedSvgState } from '../lib/svgUtils';
import type { EffectiveEntitlements } from '../../server/quota';

const STARTER_STACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
  <g id="layer_canvas" data-layer-name="Canvas Grid">
    <rect x="0" y="0" width="960" height="540" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="2" rx="12" />
  </g>
  <g id="layer_gateway" data-layer-name="Client Router">
    <rect x="64" y="195" width="210" height="150" fill="#FFFFFF" stroke="#4F46E5" stroke-width="2" rx="10" />
    <text x="88" y="242" fill="#0F172A" font-family="sans-serif" font-size="18" font-weight="700">OpenAI SDK Client</text>
    <text x="88" y="274" fill="#475569" font-family="monospace" font-size="13">Retry on HTTP 429 / 503</text>
    <text x="88" y="302" fill="#4F46E5" font-family="monospace" font-size="12">Primary -> Fallback</text>
  </g>
  <g id="layer_connectors" data-layer-name="Failover Connectors">
    <path d="M 274 235 L 395 140" stroke="#4F46E5" stroke-width="2.5" fill="none" />
    <path d="M 274 270 L 395 270" stroke="#64748B" stroke-width="2" stroke-dasharray="6 4" fill="none" />
    <path d="M 274 305 L 395 400" stroke="#64748B" stroke-width="2" stroke-dasharray="6 4" fill="none" />
  </g>
  <g id="layer_primary" data-layer-name="Primary Provider">
    <rect x="395" y="85" width="260" height="105" fill="#EEF2FF" stroke="#4F46E5" stroke-width="2" rx="10" />
    <text x="420" y="128" fill="#0F172A" font-family="sans-serif" font-size="17" font-weight="700">GroqCloud LPU</text>
    <text x="420" y="156" fill="#3730A3" font-family="monospace" font-size="13">llama-3.3-70b-versatile</text>
  </g>
  <g id="layer_fallback_1" data-layer-name="Fallback Hop 2">
    <rect x="395" y="218" width="260" height="105" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="10" />
    <text x="420" y="260" fill="#0F172A" font-family="sans-serif" font-size="17" font-weight="700">Cerebras Inference</text>
    <text x="420" y="288" fill="#475569" font-family="monospace" font-size="13">llama-3.3-70b · 1M tok/day</text>
  </g>
  <g id="layer_fallback_2" data-layer-name="Fallback Hop 3">
    <rect x="395" y="350" width="260" height="105" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="2" rx="10" />
    <text x="420" y="392" fill="#0F172A" font-family="sans-serif" font-size="17" font-weight="700">OpenRouter (:free)</text>
    <text x="420" y="420" fill="#475569" font-family="monospace" font-size="13">deepseek/deepseek-r1:free</text>
  </g>
  <g id="layer_telemetry" data-layer-name="Health &amp; Quota Monitor">
    <rect x="705" y="150" width="195" height="240" fill="#FFFFFF" stroke="#0F172A" stroke-width="1.5" rx="10" />
    <text x="726" y="192" fill="#0F172A" font-family="sans-serif" font-size="16" font-weight="700">Health &amp; Metering</text>
    <text x="726" y="228" fill="#16A34A" font-family="monospace" font-size="12">HTTPS Probe: Alive</text>
    <text x="726" y="256" fill="#475569" font-family="monospace" font-size="12">Quota: Reserved</text>
    <text x="726" y="284" fill="#475569" font-family="monospace" font-size="12">Cost Savings: $142/mo</text>
  </g>
</svg>`;

interface Props {
  uid: string | null;
  entitlements: EffectiveEntitlements | null;
  activeStackName: string;
  activeStackId: string;
  assignments: StackAssignment[];
  savedDiagrams: CloudDiagram[];
  onRefreshDiagrams: () => Promise<void>;
  onRefreshEntitlements: () => Promise<void>;
  onRequireSignIn: () => void;
}

export function LayerStudioView({
  uid,
  entitlements,
  activeStackName,
  activeStackId,
  assignments,
  savedDiagrams,
  onRefreshDiagrams,
  onRefreshEntitlements,
  onRequireSignIn
}: Props) {
  const [diagramId, setDiagramId] = useState<string>(`diag_${Date.now()}`);
  const [title, setTitle] = useState<string>(`${activeStackName || 'AI Stack'} Architecture`);
  const [prompt, setPrompt] = useState<string>(
    'Clean technical vector architecture diagram of a multi-provider AI failover stack with client router, primary LPU node, fallback nodes, and health monitor in crisp indigo and slate tones.'
  );
  const [mode, setMode] = useState<'svg' | 'cutout'>('svg');
  const [thinkingDepth, setThinkingDepth] = useState<'MEDIUM' | 'HIGH'>('HIGH');
  const [transparentCutout, setTransparentCutout] = useState(true);
  const [svgState, setSvgState] = useState<ParsedSvgState>(() => parseSvgLayers(STARTER_STACK_SVG));
  const [cutoutImageUrl, setCutoutImageUrl] = useState<string | null>(null);
  const [selectedLayerKey, setSelectedLayerKey] = useState<string>('layer_primary');
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!svgState.layers.some((l) => l.layerKey === selectedLayerKey) && svgState.layers[0]) {
      setSelectedLayerKey(svgState.layers[0].layerKey);
    }
  }, [svgState.layers, selectedLayerKey]);

  const selectedLayer = svgState.layers.find((l) => l.layerKey === selectedLayerKey) ?? svgState.layers[0];

  const handleBuildPromptFromStack = () => {
    const hopsSummary =
      assignments.length > 0
        ? [...assignments]
            .sort((a, b) => a.priority - b.priority)
            .map((a, i) => `Hop ${i + 1}: ${PROVIDER_BY_ID.get(a.providerId)?.name ?? a.providerId} (${a.modelId})`)
            .join(', ')
        : 'Groq primary, Cerebras secondary, OpenRouter fallback';
    setTitle(`${activeStackName || 'AI Stack'} Topology`);
    setPrompt(
      `Clean technical vector architecture diagram for "${activeStackName || 'AI Stack'}". Show an API Client Gateway routing with automatic 429 failover across ${hopsSummary}, plus a Health & Cost Monitor box. Use crisp light technical styling, clean labeled boxes, and distinct SVG <g> layers.`
    );
  };

  const handleGenerate = async () => {
    if (!uid) {
      onRequireSignIn();
      return;
    }
    setGenerating(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      if (mode === 'svg') {
        const res = await apiRequest<{ svgMarkup: string; previewPngDataUrl: string | null }>(
          '/api/layers/generate-svg',
          {
            method: 'POST',
            requireAuth: true,
            body: JSON.stringify({ prompt, thinkingDepth })
          }
        );
        const parsed = parseSvgLayers(res.svgMarkup);
        setSvgState(parsed);
        setCutoutImageUrl(null);
        setDiagramId(`diag_${Date.now()}`);
        setStatusMessage(`Generated ${parsed.layers.length} sanitized editable SVG layers via Nano Banana 3.`);
      } else {
        const res = await apiRequest<{ imageDataUrl: string }>('/api/layers/generate-image', {
          method: 'POST',
          requireAuth: true,
          body: JSON.stringify({
            prompt,
            aspectRatio: '16:9',
            transparent: transparentCutout
          })
        });
        setCutoutImageUrl(res.imageDataUrl);
        setStatusMessage('Generated transparent PNG asset via Nano Banana 3.');
      }
      await onRefreshEntitlements();
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveCloud = async () => {
    if (!uid) {
      onRequireSignIn();
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const exists = savedDiagrams.some((d) => d.id === diagramId);
      await saveUserDiagram({
        uid,
        diagramId,
        title,
        prompt,
        linkedStackId: activeStackId,
        svgMarkup: svgState.sanitizedSvg,
        layerCount: svgState.layers.length,
        isNew: !exists
      });
      await onRefreshDiagrams();
      setStatusMessage('Saved layered SVG diagram to cloud library.');
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadSvg = () => {
    const blob = new Blob([svgState.sanitizedSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'architecture'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const remainingCredits = entitlements
    ? Math.max(0, entitlements.limits.monthlyDiagrams - entitlements.usage.diagramGenerationsUsed)
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-[#242934] pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Editable Architecture Layer Studio
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Generate layered SVG diagrams with Nano Banana 3, toggle and reorder &lt;g&gt; layers, edit &lt;text&gt; copy live, restyle colors, and export production .svg files.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums shrink-0">
          <span>
            Monthly Diagram Credits:{' '}
            <strong className="font-mono text-slate-900 dark:text-white">
              {entitlements
                ? `${remainingCredits} / ${entitlements.limits.monthlyDiagrams} remaining`
                : 'Sign in to check'}
            </strong>
          </span>
        </div>
      </div>

      {/* Prompt & Generator Controls */}
      <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg max-w-full overflow-x-auto">
            <button
              type="button"
              onClick={() => setMode('svg')}
              className={`min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                mode === 'svg'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">SVG layers</span>
              <span className="hidden sm:inline">Layered SVG (&lt;g&gt; Editor)</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('cutout')}
              className={`min-h-[40px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                mode === 'cutout'
                  ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">PNG cutout</span>
              <span className="hidden sm:inline">Transparent PNG Cutout</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleBuildPromptFromStack}
              className="min-h-[44px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#1A1E26] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 whitespace-nowrap"
            >
              Auto-Fill from Active Stack
            </button>
            {savedDiagrams.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const found = savedDiagrams.find((d) => d.id === e.target.value);
                  if (found) {
                    setDiagramId(found.id);
                    setTitle(found.title);
                    setPrompt(found.prompt);
                    setSvgState(parseSvgLayers(found.svgMarkup));
                    setCutoutImageUrl(null);
                  }
                }}
                className="h-11 sm:h-9 px-2.5 text-base sm:text-xs bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-700 dark:text-slate-200 min-w-0 max-w-full"
              >
                <option value="" disabled>
                  Load saved diagram ({savedDiagrams.length})
                </option>
                {savedDiagrams.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.layerCount} layers)
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-3">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Diagram Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={100}
              className="w-full h-11 sm:h-9 px-3 py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="lg:col-span-7">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Architecture / Vector Prompt
            </label>
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={600}
              className="w-full h-11 sm:h-9 px-3 py-2 text-base sm:text-sm bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="lg:col-span-2 flex items-end">
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerate}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {generating ? 'Generating...' : 'Generate'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          {mode === 'svg' ? (
            <label className="inline-flex items-center gap-2">
              <span>Thinking Depth:</span>
              <select
                value={thinkingDepth}
                onChange={(e) => setThinkingDepth(e.target.value as 'MEDIUM' | 'HIGH')}
                className="px-2 py-1 border border-slate-200 dark:border-[#262B36] rounded-md bg-white dark:bg-[#101318] text-slate-800 dark:text-slate-200"
              >
                <option value="HIGH">High (Best Layer Separation)</option>
                <option value="MEDIUM">Medium (Faster)</option>
              </select>
            </label>
          ) : (
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={transparentCutout}
                onChange={(e) => setTransparentCutout(e.target.checked)}
                className="accent-indigo-600"
              />
              <span>Transparent RGBA background</span>
            </label>
          )}
        </div>
      </div>

      {statusMessage && (
        <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200 rounded-xl px-4 py-2.5 text-xs">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-900 dark:text-red-200 rounded-xl px-4 py-2.5 text-xs">
          {errorMessage}
        </div>
      )}

      {cutoutImageUrl ? (
        <div className="border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] p-6 space-y-4">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-sm font-semibold text-slate-900 dark:text-white min-w-0">Transparent Cutout Preview</span>
            <a
              href={cutoutImageUrl}
              download={`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'cutout'}.png`}
              className="min-h-[44px] sm:min-h-0 self-start sm:self-auto inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Export PNG
            </a>
          </div>
          <div className="border border-slate-200 dark:border-[#262B36] rounded-lg p-6 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:16px_16px] flex justify-center">
            <img src={cutoutImageUrl} alt={title} className="max-h-[480px] object-contain" />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Sanitized SVG Viewport */}
          <div className="xl:col-span-8 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262B36] bg-slate-50 dark:bg-[#1A1E26] flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 min-w-0">
                Sanitized Vector Canvas · {svgState.layers.length} &lt;g&gt; layers
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveCloud}
                  className="min-h-[44px] sm:min-h-0 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#16191F] border border-slate-200 dark:border-[#262B36] rounded-lg hover:bg-slate-50 dark:hover:bg-white/5 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5 shrink-0" />
                  {saving ? 'Saving...' : 'Save to Cloud'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="min-h-[44px] sm:min-h-0 flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 sm:py-1.5 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  Export .svg
                </button>
              </div>
            </div>
            <div className="relative after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-8 after:bg-gradient-to-l after:from-slate-50 dark:after:from-[#101318] after:to-transparent sm:after:hidden">
              <div
                tabIndex={0}
                role="region"
                aria-label="Vector diagram canvas, scrollable"
                className="p-4 bg-slate-50 dark:bg-[#101318] flex items-center justify-start sm:justify-center overflow-auto touch-pan-x touch-pan-y min-h-[260px] sm:min-h-[420px] [&>svg]:max-w-none [&>svg]:w-[720px] sm:[&>svg]:w-full [&>svg]:h-auto [&>svg]:shrink-0"
                dangerouslySetInnerHTML={{ __html: svgState.sanitizedSvg }}
              />
            </div>
            <div className="md:hidden px-4 py-2 text-[11px] text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-[#242934] bg-slate-50 dark:bg-[#101318]">
              Pan to explore · pinch to zoom
            </div>
          </div>

          {/* Layer Inspector */}
          <div className="xl:col-span-4 border border-slate-200 dark:border-[#262B36] rounded-xl bg-white dark:bg-[#16191F] divide-y divide-slate-200 dark:divide-[#242934] overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-[#1A1E26]">
              <h2 className="text-xs font-semibold text-slate-900 dark:text-white">Layer Stack &amp; Properties</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Toggle visibility, reorder depth, or edit text and colors.
              </p>
            </div>

            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-[#242934]">
              {svgState.layers.map((layer, idx) => (
                <div
                  key={layer.layerKey}
                  onClick={() => setSelectedLayerKey(layer.layerKey)}
                  className={`px-4 py-2.5 flex items-center justify-between gap-2 cursor-pointer text-xs ${
                    selectedLayer?.layerKey === layer.layerKey
                      ? 'bg-indigo-50/70 dark:bg-indigo-500/15'
                      : 'hover:bg-slate-50 dark:hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSvgState((prev) =>
                          applyLayerEdits(prev.sanitizedSvg, { type: 'toggle', layerKey: layer.layerKey })
                        );
                      }}
                      className="size-10 sm:size-7 -ml-2 sm:ml-0 inline-flex items-center justify-center rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
                      title={layer.visible ? 'Hide layer' : 'Show layer'}
                    >
                      {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
                    </button>
                    <span
                      className={`truncate font-medium ${
                        layer.visible
                          ? 'text-slate-900 dark:text-slate-100'
                          : 'text-slate-400 dark:text-slate-500 line-through'
                      }`}
                    >
                      {layer.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSvgState((prev) =>
                          applyLayerEdits(prev.sanitizedSvg, {
                            type: 'move',
                            layerKey: layer.layerKey,
                            direction: 'up'
                          })
                        );
                      }}
                      className="size-10 sm:size-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                      title="Send backward"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === svgState.layers.length - 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSvgState((prev) =>
                          applyLayerEdits(prev.sanitizedSvg, {
                            type: 'move',
                            layerKey: layer.layerKey,
                            direction: 'down'
                          })
                        );
                      }}
                      className="size-10 sm:size-7 inline-flex items-center justify-center rounded-md text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                      title="Bring forward"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {selectedLayer && (
              <div className="p-4 space-y-4">
                <div className="text-xs font-semibold text-slate-900 dark:text-white">
                  Editing: {selectedLayer.label}
                </div>

                <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                  <label className="text-xs text-slate-600 dark:text-slate-400 block min-w-0">
                    <span className="block mb-1">Fill Color</span>
                    <input
                      type="color"
                      value={selectedLayer.fill}
                      onChange={(e) =>
                        setSvgState((prev) =>
                          applyLayerEdits(prev.sanitizedSvg, {
                            type: 'recolor',
                            layerKey: selectedLayer.layerKey,
                            fill: e.target.value
                          })
                        )
                      }
                      className="w-full min-w-0 h-11 sm:h-8 border border-slate-200 dark:border-[#262B36] rounded-md cursor-pointer bg-transparent"
                    />
                  </label>
                  <label className="text-xs text-slate-600 dark:text-slate-400 block min-w-0">
                    <span className="block mb-1">Stroke Color</span>
                    <input
                      type="color"
                      value={selectedLayer.stroke}
                      onChange={(e) =>
                        setSvgState((prev) =>
                          applyLayerEdits(prev.sanitizedSvg, {
                            type: 'recolor',
                            layerKey: selectedLayer.layerKey,
                            stroke: e.target.value
                          })
                        )
                      }
                      className="w-full min-w-0 h-11 sm:h-8 border border-slate-200 dark:border-[#262B36] rounded-md cursor-pointer bg-transparent"
                    />
                  </label>
                </div>

                <div className="space-y-2">
                  <div className="text-xs text-slate-600 dark:text-slate-400">
                    Live &lt;text&gt; Copy ({selectedLayer.textNodes.length})
                  </div>
                  {selectedLayer.textNodes.length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500">No text elements inside this layer.</p>
                  ) : (
                    selectedLayer.textNodes.map((node) => (
                      <input
                        key={node.index}
                        type="text"
                        value={node.text}
                        onChange={(e) =>
                          setSvgState((prev) =>
                            applyLayerEdits(prev.sanitizedSvg, {
                              type: 'editText',
                              layerKey: selectedLayer.layerKey,
                              textIndex: node.index,
                              value: e.target.value
                            })
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#101318] border border-slate-200 dark:border-[#262B36] rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
