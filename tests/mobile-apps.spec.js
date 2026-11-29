import { test, expect } from '@playwright/test';
import { openStore } from '../backend/store.js';
import { memoryBackend } from '../backend/storage.js';
import { createApp } from '../backend/app.js';

// The owner's phone app (/mobile, and the Android app): signed in, four tabs at the bottom. Home shows the
// latest runs and their results, Run runs any workflow, Nemo chats, Files opens files; it's installable.
test('Phone app: sign in, run a workflow, see its result on Home, Nemo, files, notifications; installable', async ({ browser }) => {
  test.setTimeout(150_000);
  const { spawn } = await import('node:child_process');
  // A stand-in for NVIDIA's API, for the AI chat.
  const { createServer } = await import('node:http');
  const nv = createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Namaste! Main madad karunga.' } }] })}\n\n`); res.end('data: [DONE]\n\n'); }); }).listen(0);
  const srv = createApp(await openStore(memoryBackend()), { requireVerified: false, nvidiaKey: 'nvapi-test', nvidiaBase: `http://localhost:${nv.address().port}/v1` }).listen(0);
  const port = 5216;
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { cwd: 'frontend', env: { ...process.env, LINEWORK_API: 'http://localhost:' + srv.address().port }, stdio: 'ignore', detached: true });
  try {
    const url = 'http://localhost:' + port;
    for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) break; } catch (e) {} await new Promise(r => setTimeout(r, 500)); }
    const ctx = await browser.newContext({ baseURL: url, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto('/mobile');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.getByLabel('Email').fill('maya@example.com');
    await page.getByLabel('Password').fill('a long password');
    await page.getByRole('button', { name: 'Create account' }).click();
    const tabs = page.getByRole('navigation', { name: 'WorkLine' });
    await expect(tabs.getByRole('button')).toHaveText(['Home', 'Run', 'Nemo', 'Files']);
    await expect(page.getByText('Nothing has run yet.')).toBeVisible();

    // A workflow and a doc, made on the account (on the computer).
    const flow = {
      active: false,
      nodes: [
        { id: 't', type: 'trigger.manual', name: 'Run by hand', x: 0, y: 0, params: {} },
        { id: 'u', type: 'text.upper', name: 'Shout', x: 200, y: 0, params: { value: 'hello maya', output: 'text' } },
      ],
      edges: [{ id: 'e1', from: 't', fromPort: 'main', to: 'u', toPort: 'main' }],
    };
    const base = { diagrams: [{ id: 'd1', type: 'architecture', name: 'D', code: '', manual: {}, dir: 'LR', style: 'color' }], active: 0, doc: '', updated: Date.now() };
    await page.request.put('/api/files/f_greet', { data: { ...base, id: 'f_greet', title: 'Greeter', view: 'flow', flow } });
    await page.request.put('/api/files/f_notes', { data: { ...base, id: 'f_notes', title: 'Trip notes', view: 'doc', doc: '# Trip notes\n\nPack the charger.' } });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('.mo-stats button b')).toHaveText('1');
    await page.screenshot({ path: 'test-results/mobile-home-empty.png' });

    // Run: every workflow, run here.
    await tabs.getByRole('button', { name: 'Run' }).click();
    await expect(page.locator('.mo-runhub')).toBeVisible();
    await page.getByRole('button', { name: 'Run Greeter' }).click();
    await page.getByRole('button', { name: 'See the result' }).click();
    await expect(page.getByText('HELLO MAYA').first()).toBeVisible({ timeout: 20_000 });
    await page.screenshot({ path: 'test-results/mobile-run.png' });

    // Home: the run, and its result when tapped.
    await tabs.getByRole('button', { name: 'Home' }).click();
    await page.getByRole('button', { name: /Greeter: success/ }).click();
    await expect(page.getByText('It worked')).toBeVisible();
    await expect(page.locator('.mo-sheet')).toContainText('HELLO MAYA');
    await page.screenshot({ path: 'test-results/mobile-run-result.png' });
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('button', { name: /Greeter: success/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/mobile-home.png' });

    // Notifications: the feed has the run.
    const feed = await (await page.request.get('/api/notifications')).json();
    expect(feed.items[0]).toMatchObject({ kind: 'run', ok: true, title: 'Greeter finished', fileId: 'f_greet' });

    // Files: opened in their tool.
    await tabs.getByRole('button', { name: 'Files' }).click();
    await page.getByRole('button', { name: 'Open Trip notes' }).click();
    await expect(page.locator('.mo-file')).toContainText('Pack the charger.');
    await page.screenshot({ path: 'test-results/mobile-file.png' });

    // Nemo.
    await tabs.getByRole('button', { name: 'Nemo' }).click();
    await page.getByLabel('Message').fill('Hello');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.as-msg.ai')).toContainText('Namaste! Main madad karunga.');
    await page.screenshot({ path: 'test-results/mobile-apps-chat.png' });

    // Installable: its manifest, icons and service worker.
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/mobile.webmanifest');
    const manifest = await (await page.request.get('/mobile.webmanifest')).json();
    expect(manifest).toMatchObject({ name: 'WorkLine Apps', start_url: '/mobile', display: 'standalone' });
    for (const icon of manifest.icons) expect((await page.request.get(icon.src)).headers()['content-type']).toContain('image/png');
    expect(await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => !!r))).toBe(true);
    expect(errors).toEqual([]);
    await ctx.close();
  } finally { try { process.kill(-vite.pid); } catch (e) {} srv.close(); nv.close(); }
});
