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
const dossier = 'traceability_dossier_v1';
const master = 'inventory_canet_lotes_v1';
const records = new Map([
  [dossier, { suppliers: [], lots: [] }],
  [master, []],
  ['inventory_canet_productos_v1', [{ producto: 'AV', modo_stock: 'DIRECTO' }]],
]);
let version = 1, conflict = true, failedKey;
const issues = [];
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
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
      if (request.method() === 'GET') return send(records.has(key) ? { key, payload: records.get(key), updated_at: String(version) } : null);
      if (key === failedKey) return send({ message: 'Simulated outage' }, 403);
      if (key === dossier && conflict) {
        // A colleague adds a lot between Anabella's read and write.
        records.get(dossier).lots.push({ id: 'remote', productName: 'AV', lotNumber: 'OTHER' });
        version++;
        conflict = false;
      }
      if (request.method() === 'PATCH' && url.searchParams.get('updated_at') !== 'eq.' + version) return send([]);
      if (key === master || key === dossier) assert.equal(body.updated_by, person.id);
      records.set(key, body.payload);
      version++;
      return send([{ key }]);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => issues.push(error.message));
    await page.addInitScript(() => {
      window.successes = [];
      window.addEventListener('lunaris:success', e => window.successes.push(e.detail.message));
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const open = async () => {
      await button('Dar de alta lote').click();
      await expect(button('Crear lote')).toBeEnabled();
    };
    await page.goto(origin + '/despachos');
    await button('Trazabilidad').click();
    await expect(page).toHaveURL(origin + '/dossier-trazabilidad');
    await open();
    await page.getByPlaceholder('Nº lote', { exact: true }).fill('TEST-A22');
    await page.getByPlaceholder('Notas del lote').fill('Recepción inicial');
    await button('Crear lote').click();
    const lot = () => records.get(dossier).lots.find(row => row.lotNumber === 'TEST-A22');
    const canet = () => records.get(master).find(row => row.lote === 'TEST-A22');
    await expect.poll(() => page.evaluate(() => window.successes)).toContain('Lote final creado.');
    assert.equal(lot().processNotes, 'Recepción inicial');
    assert.equal(canet().notas, 'Recepción inicial');
    assert.ok(records.get(dossier).lots.some(row => row.id === 'remote'));
    await page.reload();
    await open();
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    await button('Editar lote').click();
    await page.getByPlaceholder('Notas del lote').last().fill('Revisado');
    failedKey = dossier;
    await button('Guardar lote').click();
    await expect(page.getByText(/Tus cambios se conservan en este dispositivo/)).toBeVisible();
    assert.equal(lot().processNotes, 'Recepción inicial');
    assert.ok(!(await page.evaluate(() => window.successes)).some(message => message.includes('Lote editado')));
    await page.reload();
    await expect(page.getByText(/Tus cambios se conservan en este dispositivo/)).toBeVisible();
    failedKey = undefined;
    await button('Reintentar guardado').click();
    await expect.poll(() => lot()?.processNotes).toBe('Revisado');
    assert.equal(canet().notas, 'Revisado');
    assert.equal(records.get(dossier).lots.length, 2);
    assert.equal(records.get(master).filter(row => row.lote === 'TEST-A22').length, 1);
    assert.deepEqual(issues, []);
    console.log('PASS: Anabella sidebar, simultaneous lot creation, Canet, reload, failed save and draft recovery');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
