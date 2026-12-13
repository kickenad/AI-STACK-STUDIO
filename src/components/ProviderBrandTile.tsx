interface ProviderTileMeta {
  code: string;
  bgClass: string;
  textClass: string;
}

const PROVIDER_TILE_MAP: Record<string, ProviderTileMeta> = {
  'google-ai-studio': {
    code: 'GA',
    bgClass: 'bg-blue-500/15 border-blue-500/30',
    textClass: 'text-blue-600 dark:text-blue-400'
  },
  groq: {
    code: 'GQ',
    bgClass: 'bg-rose-500/15 border-rose-500/30',
    textClass: 'text-rose-600 dark:text-rose-400'
  },
  cerebras: {
    code: 'CB',
    bgClass: 'bg-amber-500/15 border-amber-500/30',
    textClass: 'text-amber-600 dark:text-amber-400'
  },
  'openrouter-free': {
    code: 'OR',
    bgClass: 'bg-indigo-500/15 border-indigo-500/30',
    textClass: 'text-indigo-600 dark:text-indigo-400'
  },
  sambanova: {
    code: 'SN',
    bgClass: 'bg-orange-500/15 border-orange-500/30',
    textClass: 'text-orange-600 dark:text-orange-400'
  },
  'nvidia-nim': {
    code: 'NV',
    bgClass: 'bg-lime-500/15 border-lime-500/30',
    textClass: 'text-lime-700 dark:text-lime-400'
  },
  'github-models': {
    code: 'GH',
    bgClass: 'bg-slate-500/15 border-slate-500/30',
    textClass: 'text-slate-700 dark:text-slate-300'
  },
  mistral: {
    code: 'MS',
    bgClass: 'bg-orange-600/15 border-orange-600/30',
    textClass: 'text-orange-700 dark:text-orange-400'
  },
  cohere: {
    code: 'CO',
    bgClass: 'bg-emerald-500/15 border-emerald-500/30',
    textClass: 'text-emerald-700 dark:text-emerald-400'
  },
  huggingface: {
    code: 'HF',
    bgClass: 'bg-yellow-500/15 border-yellow-500/30',
    textClass: 'text-yellow-700 dark:text-yellow-400'
  },
  'cloudflare-workers-ai': {
    code: 'CF',
    bgClass: 'bg-amber-600/15 border-amber-600/30',
    textClass: 'text-amber-700 dark:text-amber-400'
  },
  'together-ai': {
    code: 'TG',
    bgClass: 'bg-sky-500/15 border-sky-500/30',
    textClass: 'text-sky-600 dark:text-sky-400'
  },
  'fireworks-ai': {
    code: 'FW',
    bgClass: 'bg-violet-500/15 border-violet-500/30',
    textClass: 'text-violet-600 dark:text-violet-400'
  },
  'lepton-graveyard': {
    code: 'LP',
    bgClass: 'bg-slate-400/10 border-slate-400/20',
    textClass: 'text-slate-500 dark:text-slate-400'
  },
  'anyscale-graveyard': {
    code: 'AS',
    bgClass: 'bg-slate-400/10 border-slate-400/20',
    textClass: 'text-slate-500 dark:text-slate-400'
  }
};

export function ProviderBrandTile({
  providerId,
  name,
  size = 'md'
}: {
  providerId: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const meta = PROVIDER_TILE_MAP[providerId] ?? {
    code: name.slice(0, 2).toUpperCase(),
    bgClass: 'bg-indigo-500/15 border-indigo-500/30',
    textClass: 'text-indigo-600 dark:text-indigo-400'
  };

  const dims =
    size === 'sm'
      ? 'w-7 h-7 text-[11px] rounded-md'
      : size === 'lg'
        ? 'w-10 h-10 text-sm rounded-xl'
        : 'w-9 h-9 text-xs rounded-lg';

  return (
    <div
      className={`${dims} ${meta.bgClass} ${meta.textClass} border font-mono font-bold tracking-tight flex items-center justify-center shrink-0 select-none`}
      aria-hidden="true"
    >
      {meta.code}
    </div>
  );
}
