import fs from 'node:fs';
import express from 'express';
import path from 'node:path';
import type { Express, Request, Response, NextFunction } from 'express';

/**
 * SEO / indexing layer for stack.rajibsai.com.
 *
 * The app is a single-page workspace whose views are switched in React state
 * (plus ?view= / #hash on "/"), so the only public, indexable URL is "/".
 * Everything here runs before the static files and the old SPA catch-all:
 *  - /robots.txt and /sitemap.xml are real files, not the homepage HTML
 *  - "/" is served with crawlable content inside #root (React replaces it on mount)
 *  - /index.html and trailing-slash variants 301 to the canonical no-slash form
 *  - unknown paths return a real 404 instead of 200 + homepage (soft 404s)
 *  - public HTML and crawler files carry Cache-Control so Cloudflare can cache them
 */

export const SITE_ORIGIN = 'https://stack.rajibsai.com';

export const ROBOTS_TXT = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /api/',
  '',
  `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
  ''
].join('\n');

export const SITEMAP_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  '  <url>',
  `    <loc>${SITE_ORIGIN}/</loc>`,
  '  </url>',
  '</urlset>',
  ''
].join('\n');

// Public HTML: browsers revalidate, shared caches (Cloudflare) may keep it 5 minutes.
export const HTML_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400';
export const CRAWLER_FILE_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';
const NOT_FOUND_CACHE_CONTROL = 'no-store';

export const PRERENDER_MARKER = 'data-seo-prerender';

/** Crawlable homepage content placed inside <div id="root">. React's createRoot() replaces it when the app mounts. */
export const PRERENDER_HTML = `<div ${PRERENDER_MARKER} style="max-width:960px;margin:0 auto;padding:32px 20px;font-family:'DM Sans',system-ui,sans-serif;line-height:1.6;color:#0f172a">
  <header>
    <p style="font-weight:700;letter-spacing:.02em">RAJIB'S AI STACK</p>
    <h1>RAJIB'S AI STACK — Developer Infrastructure Workspace</h1>
    <p>Discover verified free AI APIs, test multi-provider failover stacks, model token costs, and generate editable layered architecture diagrams. RAJIB'S AI STACK is a workspace from <a href="https://rajibsai.com/">Rajibs</a> for developers who want to build reliable AI features on free and low-cost model providers.</p>
  </header>
  <main>
    <section>
      <h2>Provider Directory</h2>
      <p>Browse a curated directory of free-tier AI APIs, including Google AI Studio, GroqCloud, Cerebras Inference, OpenRouter, SambaNova Cloud, NVIDIA NIM, GitHub Models, Mistral, Cohere, Hugging Face Inference and Cloudflare Workers AI. Each provider lists its models, limits and the latest health-probe result.</p>
    </section>
    <section>
      <h2>Stack Builder &amp; Failover Lab</h2>
      <p>Chain several providers into a prioritized stack, run failover tests to see what happens when a provider is rate-limited or unavailable, and export the configuration as .env, cURL, Python or SDK snippets.</p>
    </section>
    <section>
      <h2>Token Cost Calculator</h2>
      <p>Estimate monthly token costs for your expected traffic and compare providers before you commit to one.</p>
    </section>
    <section>
      <h2>Layer Studio</h2>
      <p>Generate editable, layered SVG architecture diagrams of your AI stack.</p>
    </section>
    <section>
      <h2>OpenAI Workspace</h2>
      <p>Connect your own OpenAI API key (BYOK, encrypted at rest), validate models, try the playground and configure fallback models.</p>
    </section>
    <section>
      <h2>Pricing &amp; Plans</h2>
      <p>Start on the Free plan for individual discovery and first stack prototypes. Pro and Team plans add more saved stacks, higher daily probe and failover limits, version history and team workspaces. Plans, terms, privacy and the refund policy are available inside the workspace.</p>
    </section>
  </main>
  <footer>
    <p>RAJIB'S AI STACK · Multi-Provider Free AI Infrastructure Workspace · <a href="https://rajibsai.com/">rajibsai.com</a></p>
  </footer>
</div>`;

const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex" />
    <title>Page not found — RAJIB'S AI STACK</title>
    <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
    <style>body{font-family:system-ui,sans-serif;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#fff;color:#0f172a}main{text-align:center;padding:24px}a{color:#4f46e5}</style>
  </head>
  <body>
    <main>
      <h1>404 — Page not found</h1>
      <p>This page does not exist on stack.rajibsai.com.</p>
      <p><a href="/">Go to RAJIB'S AI STACK</a></p>
    </main>
  </body>
</html>
`;

/** Insert the prerendered content into the built index.html (idempotent). */
export function prerenderIndexHtml(html: string): string {
  if (html.includes(PRERENDER_MARKER)) return html;
  const empty = /<div id="root">\s*<\/div>/;
  if (empty.test(html)) return html.replace(empty, `<div id="root">${PRERENDER_HTML}</div>`);
  return html;
}

function query(req: Request): string {
  const i = req.originalUrl.indexOf('?');
  return i === -1 ? '' : req.originalUrl.slice(i);
}

function isRead(req: Request): boolean {
  return req.method === 'GET' || req.method === 'HEAD';
}

/**
 * Mounts the SEO routes and the production static/SPA handling.
 * Call after all /api routes are registered.
 */
export function mountSeoAndStatic(app: Express, distDir: string): void {
  const indexPath = path.join(distDir, 'index.html');
  let cachedIndex: { mtimeMs: number; html: string } | null = null;

  const readIndex = (): string => {
    const stat = fs.statSync(indexPath);
    if (!cachedIndex || cachedIndex.mtimeMs !== stat.mtimeMs) {
      cachedIndex = { mtimeMs: stat.mtimeMs, html: prerenderIndexHtml(fs.readFileSync(indexPath, 'utf8')) };
    }
    return cachedIndex.html;
  };

  // Canonical URL form: no trailing slash except "/", and "/" instead of "/index.html".
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isRead(req) || req.path.startsWith('/api/') || req.path === '/api') return next();
    const p = req.path;
    let target: string | null = null;
    if (p === '/index.html' || p === '/index.html/') {
      target = '/';
    } else if (p.length > 1 && p.endsWith('/')) {
      const stripped = p.replace(/\/+$/, '') || '/';
      target = stripped === '/index.html' ? '/' : stripped;
    }
    if (target === null) return next();
    res.set('Cache-Control', 'public, max-age=3600');
    res.redirect(301, target + query(req));
  });

  app.get('/robots.txt', (_req, res) => {
    res.set('Cache-Control', CRAWLER_FILE_CACHE_CONTROL);
    res.type('text/plain; charset=utf-8').send(ROBOTS_TXT);
  });

  app.get('/sitemap.xml', (_req, res) => {
    res.set('Cache-Control', CRAWLER_FILE_CACHE_CONTROL);
    res.type('application/xml; charset=utf-8').send(SITEMAP_XML);
  });

  app.use(
    express.static(distDir, {
      index: false,
      redirect: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      }
    })
  );

  app.get('/', (_req, res) => {
    res.set('Cache-Control', HTML_CACHE_CONTROL);
    res.type('text/html; charset=utf-8').send(readIndex());
  });

  // Unknown paths: real 404. Non-GET methods keep the previous 404 behaviour of Express.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isRead(req)) return next();
    res.set('Cache-Control', NOT_FOUND_CACHE_CONTROL);
    res.status(404).type('text/html; charset=utf-8').send(NOT_FOUND_HTML);
  });
}
