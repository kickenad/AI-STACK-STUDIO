import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { mountSeoAndStatic, prerenderIndexHtml, PRERENDER_MARKER } from '../server/seo.ts';
import { openDatabase } from '../server/db.ts';

describe('SEO / indexing routes (stack.rajibsai.com)', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  let base = '';
  let server: ReturnType<express.Express['listen']>;
  const db = openDatabase(':memory:');

  beforeAll(async () => {
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      throw new Error('dist/index.html missing: run "npm run build" before the SEO tests');
    }
    const { app } = createApp({ db, billingEnv: 'sandbox' });
    mountSeoAndStatic(app, distDir);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  const get = (p: string, method = 'GET') => fetch(base + p, { method, redirect: 'manual' });

  it('serves a text/plain robots.txt with a Sitemap line', async () => {
    const res = await get('/robots.txt');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Sitemap: https://stack.rajibsai.com/sitemap.xml');
  });

  it('serves an application/xml sitemap listing the canonical homepage', async () => {
    const res = await get('/sitemap.xml');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/xml');
    const body = await res.text();
    expect(body).toContain('<loc>https://stack.rajibsai.com/</loc>');
  });

  it('serves prerendered homepage content, canonical and OG tags without JavaScript', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toContain('s-maxage=300');
    const html = await res.text();
    expect(html).toContain(PRERENDER_MARKER);
    expect(html).toContain('<link rel="canonical" href="https://stack.rajibsai.com/" />');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('<meta name="description"');
    expect(html).toMatch(/<h1>[^<]+<\/h1>/);
    const bodyText = html
      .replace(/[\s\S]*<body[^>]*>/, '')
      .replace(/<\/body>[\s\S]*/, '')
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/<style[\s\S]*?<\/style>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    expect(bodyText.length).toBeGreaterThan(800);
  });

  it('301s /index.html and trailing-slash URLs to the no-slash form, keeping the query', async () => {
    for (const [from, to] of [
      ['/index.html', '/'],
      ['/pricing/', '/pricing'],
      ['/pricing/?a=1', '/pricing?a=1'],
      ['/robots.txt/', '/robots.txt'],
      ['//', '/']
    ]) {
      const res = await get(from);
      expect(res.status, from).toBe(301);
      expect(res.headers.get('location'), from).toBe(to);
    }
  });

  it('returns a real 404 for unknown paths', async () => {
    for (const p of ['/pricing', '/does-not-exist-xyz', '/wp-login.php']) {
      const res = await get(p);
      expect(res.status, p).toBe(404);
      const html = await res.text();
      expect(html).toContain('noindex');
      expect(html).not.toContain('rel="canonical"');
    }
  });

  it('still serves built assets and keeps unknown /api routes as JSON 404', async () => {
    const fav = await get('/favicon.ico');
    expect(fav.status).toBe(200);
    const api = await get('/api/health');
    expect(api.status).toBe(200);
    const missing = await get('/api/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/json');
  });

  it('prerender injection is idempotent', () => {
    const once = prerenderIndexHtml('<html><body><div id="root"></div></body></html>');
    expect(once).toContain(PRERENDER_MARKER);
    expect(prerenderIndexHtml(once)).toBe(once);
  });
});
