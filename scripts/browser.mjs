// Shared by check and render: serve dist, open pages in headless Chromium, collect every error.
import { chromium } from 'playwright';
import { preview } from 'vite';

export async function open({ query = '?render=1', viewport = { width: 1080, height: 1920 }, pages = 1, context = {} } = {}) {
  const server = await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/${query}`;
  const browser = await chromium.launch({
    args: ['--use-gl=angle', process.platform === 'win32' ? '--use-angle=d3d11' : '--use-angle=default',
      '--enable-gpu', '--force_high_performance_gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--force-color-profile=srgb'],
  });
  const errors = [];
  const list = await Promise.all(Array.from({ length: pages }, async () => {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, ...context });
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`${m.type()}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()}`));
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()}: ${r.url()}`); });
    await page.goto(url);
    {
      await page.waitForFunction(() => window.film || window.app || document.getElementById('subtitle').textContent.includes('could not'), null, { timeout: 90000 });
      if (!(await page.evaluate(() => !!(window.film || window.app)))) throw new Error(`scene failed to load:\n${errors.join('\n')}`);
    }
    return page;
  }));
  return { pages: list, errors, close: async () => { await browser.close(); await server.close(); } };
}
