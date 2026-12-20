export interface OpenAIExportConfig {
  projectId: string;
  credentialMode: 'PLATFORM_MANAGED' | 'CUSTOMER_BYOK';
  primaryModel: string;
  fallbackEnabled: boolean;
  fallbackModel: string;
  maxOutputTokens: number;
  temperature: number;
}

export function generateOpenAIEnvTemplate(cfg: OpenAIExportConfig): string {
  const lines = [
    '# AI Stack Studio — OpenAI Integration Configuration',
    `# Project: ${cfg.projectId}`,
    `# Credential Mode: ${cfg.credentialMode}`,
    '# NEVER commit real API keys to source control. Inject via Secret Manager / CI.',
    '',
    'OPENAI_API_KEY="sk-proj-REPLACE_WITH_YOUR_PROJECT_KEY"',
    `OPENAI_PRIMARY_MODEL="${cfg.primaryModel}"`,
    `OPENAI_FALLBACK_ENABLED="${cfg.fallbackEnabled ? 'true' : 'false'}"`,
    `OPENAI_FALLBACK_MODEL="${cfg.fallbackEnabled && cfg.fallbackModel ? cfg.fallbackModel : ''}"`,
    `OPENAI_MAX_OUTPUT_TOKENS="${cfg.maxOutputTokens}"`,
    `OPENAI_TEMPERATURE="${cfg.temperature}"`,
    `AI_STACK_CREDENTIAL_MODE="${cfg.credentialMode}"`,
    `AI_STACK_PROJECT_ID="${cfg.projectId}"`
  ];
  return lines.join('\n') + '\n';
}

export function generateOpenAITypeScriptSdk(cfg: OpenAIExportConfig): string {
  const fallbackLine =
    cfg.fallbackEnabled && cfg.fallbackModel
      ? `const FALLBACK_MODEL = process.env.OPENAI_FALLBACK_MODEL || '${cfg.fallbackModel}';`
      : `const FALLBACK_MODEL = '';`;

  return `import OpenAI from 'openai';

// AI Stack Studio — Server-Side OpenAI Responses API Integration
// Project: ${cfg.projectId} | Credential Mode: ${cfg.credentialMode}
// Keep OPENAI_API_KEY strictly on the server (never expose to browser clients).

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  timeout: 25_000,
  maxRetries: 2,
});

const PRIMARY_MODEL = process.env.OPENAI_PRIMARY_MODEL || '${cfg.primaryModel}';
${fallbackLine}

export async function generateWithResilience(prompt: string, systemPrompt?: string) {
  const input = [
    ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
    { role: 'user' as const, content: prompt },
  ];

  try {
    const response = await client.responses.create({
      model: PRIMARY_MODEL,
      input,
      max_output_tokens: ${cfg.maxOutputTokens},
      temperature: ${cfg.temperature},
    });
    return {
      provider: 'openai',
      model: response.model,
      fallbackUsed: false,
      outputText: response.output_text,
      usage: response.usage,
    };
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    const isTransient = status === 429 || (typeof status === 'number' && status >= 500);
    if (!isTransient || !FALLBACK_MODEL) {
      throw err; // Never retry invalid API keys or invalid requests
    }
    const fallbackResponse = await client.responses.create({
      model: FALLBACK_MODEL,
      input,
      max_output_tokens: ${cfg.maxOutputTokens},
      temperature: ${cfg.temperature},
    });
    return {
      provider: 'openai',
      model: fallbackResponse.model,
      fallbackUsed: true,
      outputText: fallbackResponse.output_text,
      usage: fallbackResponse.usage,
    };
  }
}
`;
}

export function generateOpenAIPythonSdk(cfg: OpenAIExportConfig): string {
  const fallbackVal = cfg.fallbackEnabled && cfg.fallbackModel ? cfg.fallbackModel : '';
  return `import os
from openai import OpenAI, APIStatusError, APITimeoutError

# AI Stack Studio — Server-Side OpenAI Python Integration
# Project: ${cfg.projectId} | Credential Mode: ${cfg.credentialMode}
# Store OPENAI_API_KEY in Secret Manager or server environment variables only.

client = OpenAI(
    api_key=os.environ["OPENAI_API_KEY"],
    timeout=25.0,
    max_retries=2,
)

PRIMARY_MODEL = os.getenv("OPENAI_PRIMARY_MODEL", "${cfg.primaryModel}")
FALLBACK_MODEL = os.getenv("OPENAI_FALLBACK_MODEL", "${fallbackVal}")


def generate_with_resilience(prompt: str, system_prompt: str | None = None) -> dict:
    messages = []
    if system_prompt:
        messages.append({"role": "system", "content": system_prompt})
    messages.append({"role": "user", "content": prompt})

    try:
        response = client.responses.create(
            model=PRIMARY_MODEL,
            input=messages,
            max_output_tokens=${cfg.maxOutputTokens},
            temperature=${cfg.temperature},
        )
        return {
            "provider": "openai",
            "model": response.model,
            "fallback_used": False,
            "output_text": response.output_text,
            "usage": response.usage.model_dump() if response.usage else None,
        }
    except (APITimeoutError, APIStatusError) as exc:
        status = getattr(exc, "status_code", None)
        is_transient = isinstance(exc, APITimeoutError) or status == 429 or (status is not None and status >= 500)
        if not is_transient or not FALLBACK_MODEL:
            raise
        fallback_response = client.responses.create(
            model=FALLBACK_MODEL,
            input=messages,
            max_output_tokens=${cfg.maxOutputTokens},
            temperature=${cfg.temperature},
        )
        return {
            "provider": "openai",
            "model": fallback_response.model,
            "fallback_used": True,
            "output_text": fallback_response.output_text,
            "usage": fallback_response.usage.model_dump() if fallback_response.usage else None,
        }
`;
}
