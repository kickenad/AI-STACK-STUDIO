import { PROVIDER_BY_ID } from '../shared/catalog';

export type StackRole =
  | 'Primary Reasoning'
  | 'Fast Coding'
  | 'Long-Context Synthesis'
  | 'Embeddings & RAG'
  | 'Vision & Multimodal';

export type ExportPreset =
  | 'env-template'
  | 'openai-sdk'
  | 'python-rotator'
  | 'claude-code'
  | 'cursor';

export interface StackAssignment {
  id: string;
  role: StackRole;
  providerId: string;
  modelId: string;
  priority: number;
}

export function generateStackExport(
  stackName: string,
  assignments: StackAssignment[],
  preset: ExportPreset
): string {
  const sorted = [...assignments].sort((a, b) => a.priority - b.priority);

  if (preset === 'env-template') {
    const lines = [
      `# ${stackName} — Free AI Stack Environment Template`,
      `# Source catalog: RitOnchain/awesome-free-ai-apis`,
      ''
    ];
    sorted.forEach((a, idx) => {
      const p = PROVIDER_BY_ID.get(a.providerId);
      const envPrefix = a.providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      lines.push(`# Hop ${idx + 1}: ${a.role} (${p?.name ?? a.providerId})`);
      lines.push(`${envPrefix}_BASE_URL="${p?.baseUrl ?? ''}"`);
      lines.push(`${envPrefix}_MODEL="${a.modelId}"`);
      lines.push(`${envPrefix}_API_KEY="YOUR_${envPrefix}_KEY"`);
      lines.push('');
    });
    return lines.join('\n');
  }

  if (preset === 'openai-sdk') {
    const hopEntries = sorted
      .map((a) => {
        const p = PROVIDER_BY_ID.get(a.providerId);
        const envKey = `${a.providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
        return `  { role: "${a.role}", baseURL: "${p?.baseUrl ?? ''}", model: "${a.modelId}", apiKey: process.env.${envKey} }`;
      })
      .join(',\n');

    return `// ${stackName} — TypeScript Failover Client (OpenAI-Compatible)
import OpenAI from "openai";

const ROUTES = [
${hopEntries}
];

export async function runWithFailover(prompt: string) {
  for (const route of ROUTES) {
    if (!route.apiKey) continue;
    try {
      const client = new OpenAI({ apiKey: route.apiKey, baseURL: route.baseURL });
      const res = await client.chat.completions.create({
        model: route.model,
        messages: [{ role: "user", content: prompt }],
      });
      return { provider: route.baseURL, content: res.choices[0]?.message?.content };
    } catch (err: any) {
      if (err?.status === 429 || err?.status >= 500) continue;
      throw err;
    }
  }
  throw new Error("All free-tier routes exhausted.");
}`;
  }

  if (preset === 'python-rotator') {
    const hopEntries = sorted
      .map((a) => {
        const p = PROVIDER_BY_ID.get(a.providerId);
        const envKey = `${a.providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_API_KEY`;
        return `    {"role": "${a.role}", "base_url": "${p?.baseUrl ?? ''}", "model": "${a.modelId}", "env_key": "${envKey}"},`;
      })
      .join('\n');

    return `# ${stackName} — Python 429 Failover Rotator
import os
from openai import OpenAI, RateLimitError, APIStatusError

ROUTES = [
${hopEntries}
]

def complete_with_failover(prompt: str) -> str:
    for route in ROUTES:
        api_key = os.getenv(route["env_key"])
        if not api_key:
            continue
        client = OpenAI(api_key=api_key, base_url=route["base_url"])
        try:
            resp = client.chat.completions.create(
                model=route["model"],
                messages=[{"role": "user", "content": prompt}],
            )
            return resp.choices[0].message.content or ""
        except (RateLimitError, APIStatusError) as exc:
            if getattr(exc, "status_code", 500) in (429, 500, 502, 503):
                continue
            raise
    raise RuntimeError("No healthy free-tier provider succeeded.")`;
  }

  if (preset === 'claude-code') {
    const anthropicFirst =
      sorted.find((a) => PROVIDER_BY_ID.get(a.providerId)?.anthropicCompatible) ?? sorted[0];
    const p = anthropicFirst ? PROVIDER_BY_ID.get(anthropicFirst.providerId) : undefined;
    return `# ${stackName} — Claude Code Compatible Environment
# Note: Only Anthropic-compatible endpoints (e.g. OpenRouter, Fireworks) work natively with Claude Code.
export ANTHROPIC_BASE_URL="${p?.baseUrl ?? 'https://openrouter.ai/api'}"
export ANTHROPIC_AUTH_TOKEN="YOUR_PROVIDER_API_KEY"
export ANTHROPIC_MODEL="${anthropicFirst?.modelId ?? 'deepseek/deepseek-r1:free'}"
claude`;
  }

  // cursor
  const primary = sorted[0];
  const p = primary ? PROVIDER_BY_ID.get(primary.providerId) : undefined;
  return `{
  "stackName": "${stackName}",
  "cursor.openaiBaseUrl": "${p?.baseUrl ?? 'https://api.groq.com/openai/v1'}",
  "cursor.defaultModel": "${primary?.modelId ?? 'llama-3.3-70b-versatile'}",
  "fallbackModels": [
${sorted.map((a) => `    "${a.modelId}"`).join(',\n')}
  ]
}`;
}
