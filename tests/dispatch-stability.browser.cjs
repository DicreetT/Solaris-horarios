// Run against local Vite with PLAYWRIGHT_MODULE pointing to playwright/test if needed.
// Every non-local HTTP/WebSocket request is intercepted; no real records are accessed.
const { chromium, expect } = require(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const constants = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/constants.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(constants);
const person = constants.USERS.find(user => user.name === 'Anabella');
const env = fs.readFileSync('.env', 'utf8');
const host = new URL(env.match(/VITE_SUPABASE_URL\s*=\s*["']?([^\s"']+)/)[1]).hostname;
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:5173';
const ordersKey = 'facturacion_orders_v1', archiveKey = 'facturacion_archive_v1';
const order = {
  id: 'fixture-order', createdAt: '2026-01-05T10:00:00Z', lastChangedAt: '2026-01-05T10:00:00Z',
  createdBy: person.id, documentType: 'FACTURA', movementType: 'venta', sourceWarehouse: 'CANET', inventoryTarget: 'canet',
  invoiceNumber: 'PRUEBA-001', invoiceDate: '2026-01-05', customerName: 'Cliente de prueba', customerNif: '', sourceFileName: '',
  requiredPackages: 1, labels: [], status: 'DESPACHADO', extractedTextSnippet: '', lines: [],
};
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const scenario of ['completed', 'read-failure', 'pending']) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
      const records = new Map([[ordersKey, [scenario === 'pending' ? { ...order, status: 'PENDIENTE_BULTOS' } : order]], [archiveKey, []], ['facturacion_labels_v1', []]]);
      let failed = scenario === 'read-failure', archiveWrites = 0;
      const issues = [];
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: person.id, email: person.email, role: 'authenticated', aud: 'authenticated', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString() };
      const token = [{ alg: 'HS256', typ: 'JWT' }, { sub: user.id, exp, role: 'authenticated' }, 'fixture'].map(x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')).join('.');
      await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${host.split('.')[0]}-auth-token`, session: { access_token: token, refresh_token: 'fixture', expires_at: exp, expires_in: 3600, token_type: 'bearer', user } });
      await context.routeWebSocket('**/*', ws => ws.close());
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === origin) return route.continue();
        if (url.hostname !== host) return route.abort();
        const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (url.pathname === '/auth/v1/user') return send(user);
        if (url.pathname !== '/rest/v1/shared_json_state') return send([]);
        const body = request.method() === 'GET' ? null : request.postDataJSON();
        const key = url.searchParams.get('key')?.replace(/^eq\./, '') || body?.key;
        if (key === ordersKey && failed) return send({ message: 'Fixture: unavailable' }, 503);
        if (request.method() === 'GET') return send(records.has(key) ? { key, payload: records.get(key), updated_at: '2026-01-05T10:00:00Z' } : null);
        records.set(key, body.payload);
        if (key === archiveKey) archiveWrites++;
        return send([{ key }]);
      });
      const page = await context.newPage();
      page.on('pageerror', error => issues.push(error.message));
      await page.clock.install();
      await page.goto(origin + '/despachos');
      await expect(page.getByRole('heading', { name: 'Despachos', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Despachos', exact: true })).toHaveCount(1);
      if (scenario === 'read-failure') {
        await expect(page.getByText('No se pudieron cargar o actualizar los pedidos.', { exact: false })).toBeVisible();
        await expect(page.getByText('No hay pedidos pendientes.', { exact: false })).toHaveCount(0);
        failed = false;
        await page.getByRole('button', { name: 'Actualizar ahora', exact: true }).click();
        await expect(page.getByText('No hay pedidos pendientes.', { exact: false })).toBeVisible();
      } else if (scenario === 'completed') {
        await expect(page.getByText('No hay pedidos pendientes.', { exact: false })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Ver archivo de despachos en Carpetas' })).toHaveAttribute('href', '/folders');
        assert.equal(records.get(ordersKey).length, 1);
      } else {
        await expect.poll(() => records.get(archiveKey).length).toBe(1);
        await page.clock.fastForward(61000);
        const settledWrites = archiveWrites;
        await page.clock.fastForward(61000);
        await expect(page.getByRole('button', { name: 'Despachos', exact: true })).toHaveCount(1);
        assert.equal(archiveWrites, settledWrites, 'Unchanged daily archive must not write again each minute');
        assert.equal(records.get(ordersKey).length, 1);
      }
      assert.deepEqual(issues, []);
      console.log(`PASS: Anabella dispatch ${scenario}`);
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
