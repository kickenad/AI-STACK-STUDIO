import { Background, GoogleGenAI, ImageTask, ThinkingLevel } from '@google/genai';

function getImageBetaClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING: Configure GEMINI_API_KEY in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: 'v1beta',
      timeout: 300_000,
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

export interface GeneratedSvgResult {
  svgMarkup: string;
  previewPngDataUrl: string | null;
  notes: string;
}

export interface GeneratedCutoutResult {
  imageDataUrl: string;
  mimeType: string;
}

export async function generateLayeredSvgDiagram(params: {
  prompt: string;
  thinkingDepth?: 'MEDIUM' | 'HIGH';
}): Promise<GeneratedSvgResult> {
  const imageBetaAi = getImageBetaClient();
  const thinkingLevel = params.thinkingDepth === 'MEDIUM' ? ThinkingLevel.MEDIUM : ThinkingLevel.HIGH;

  const response = await imageBetaAi.models.generateContent({
    model: 'gemini-nano-banana-3',
    contents: {
      parts: [{ text: params.prompt }]
    },
    config: {
      thinkingConfig: { thinkingLevel },
      imageConfig: {
        task: ImageTask.SVG_LAYERING
      }
    }
  });

  let svgMarkup = '';
  let previewPngDataUrl: string | null = null;
  let notes = '';

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part.thought) continue;
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType ?? '';
      if (mime === 'image/svg+xml') {
        svgMarkup = Buffer.from(part.inlineData.data, 'base64').toString('utf-8');
      } else if (mime.startsWith('image/')) {
        previewPngDataUrl = `data:${mime};base64,${part.inlineData.data}`;
      }
    } else if (part.text) {
      notes += part.text;
    }
  }

  if (!svgMarkup && notes.includes('<svg')) {
    const start = notes.indexOf('<svg');
    const end = notes.lastIndexOf('</svg>');
    if (start !== -1 && end !== -1) {
      svgMarkup = notes.slice(start, end + 6);
    }
  }

  if (!svgMarkup) {
    throw new Error('SVG_GENERATION_EMPTY: Nano Banana 3 did not return an image/svg+xml layer payload.');
  }

  return {
    svgMarkup,
    previewPngDataUrl,
    notes: notes.trim()
  };
}

export async function generateCutoutAsset(params: {
  prompt: string;
  aspectRatio?: '1:1' | '16:9' | '4:3' | '3:4';
  transparent?: boolean;
}): Promise<GeneratedCutoutResult> {
  const imageBetaAi = getImageBetaClient();
  const response = await imageBetaAi.models.generateContent({
    model: 'gemini-nano-banana-3',
    contents: {
      parts: [{ text: params.prompt }]
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
      imageConfig: {
        aspectRatio: params.aspectRatio ?? '16:9',
        imageSize: '1K',
        background: params.transparent ? Background.TRANSPARENT : Background.AUTO
      }
    }
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part.thought) continue;
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType ?? 'image/png';
      return {
        imageDataUrl: `data:${mime};base64,${part.inlineData.data}`,
        mimeType: mime
      };
    }
  }

  throw new Error('IMAGE_GENERATION_EMPTY: Nano Banana 3 did not return an image asset.');
}
