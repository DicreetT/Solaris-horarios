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
      if (url.pathname === '/rest/v1/inventory_movements' && url.searchParams.get('inventory_id') === 'eq.canet') {
        const base = { inventory_id: 'canet', producto: 'AV', lote: '260533', bodega: 'CANET', afecta_stock: 'SI', fecha: new Date().toISOString().slice(0, 10) };
        return send([
          { ...base, id: 2, tipo_movimiento: 'venta', cantidad: 15, signo: -1, cantidad_signed: -15 },
          { ...base, id: 1, tipo_movimiento: 'ensamblaje_esp', cantidad: 100, signo: 1, cantidad_signed: 100 },
        ]);
      }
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
      await button('Crear nuevo lote').click();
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
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    await button('Editar lote').click();
    await page.getByLabel('Cantidad según albarán').fill('1.800');
    await expect(page.getByLabel('Cajas calculadas')).toHaveValue('1800');
    await page.getByLabel('Nº albarán').fill('260459');
    // Simulate leaving immediately, without clicking Save or waiting out the debounce.
    await page.reload();
    await expect.poll(() => lot()?.albaranNumber).toBe('260459');
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    const metric = label => page.locator('dt').filter({ hasText: label }).locator('..').locator('dd');
    await expect(metric('Cajas teóricas según albarán')).toHaveText('1800 cajas');
    await expect(metric('Presentación')).toHaveText('1 vial por caja');
    const damages = () => records.get('albaranes_state_v1')?.products[0]?.tags[0]?.documents[0]?.damageHistory;
    for (const [kind, quantity, comment] of [['origen', '15', 'Viales vacíos'], ['envio', '2', 'Rotura de transporte']]) {
      await button(kind === 'origen' ? 'Registrar daño de producción' : 'Registrar daño de envío').click();
      await expect(page.getByRole('combobox', { name: /Origen/ })).toHaveValue(kind);
      await page.getByLabel('Viales dañados').fill(quantity);
      await expect(page.getByText('Equivalencia en cajas · ' + quantity + ' cajas', { exact: true })).toBeVisible();
      await page.getByLabel('Comentario', { exact: true }).fill(comment);
      await button('Guardar daño').click();
      await expect.poll(() => damages()?.some(d => d.kind === kind && d.quantity === +quantity && d.comment === comment)).toBe(true);
    }
    // A failed correction must remain recoverable after reload, without duplicating either incident.
    await page.getByText('Historial de dañados · 2').click();
    await expect(page.getByText('Producción · 15 viales = 15 cajas', { exact: true })).toBeVisible();
    await page.getByText('Viales vacíos', { exact: true }).locator('..').getByRole('button', { name: 'Editar daño' }).click();
    await page.locator('form textarea').filter({ visible: true }).fill('Verificado en producción');
    failedKey = 'albaranes_state_v1';
    await button('Guardar cambios').click();
    await expect(page.getByText(/Tus cambios se conservan en este dispositivo/)).toBeVisible();
    assert.equal(damages().find(d => d.kind === 'origen').comment, 'Viales vacíos');
    await page.reload();
    await expect(page.getByText(/Tus cambios se conservan en este dispositivo/)).toBeVisible();
    failedKey = undefined;
    await button('Reintentar guardado').click();
    await expect.poll(() => damages().find(d => d.kind === 'origen')?.comment).toBe('Verificado en producción');
    assert.equal(damages().length, 2);
    await page.reload();
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    await page.getByText('Historial de dañados · 2').click();
    await expect(page.getByText('Verificado en producción', { exact: true })).toBeVisible();
    await expect(page.getByText('Rotura de transporte', { exact: true })).toBeVisible();
    await button('Finalizar ensamblaje').click();
    await page.getByLabel(/Cajas buenas montadas/).fill('1785');
    await button('Confirmar ensamblaje').click();
    await expect.poll(() => records.get('inventory_canet_lot_finalizations_v1')?.[0]?.cajas_buenas).toBe(1785);
    await expect.poll(() => canet()?.ensamblaje_finalizado).toBe('SI');
    assert.equal(canet().estado, 'ACTIVO');
    await expect(page.getByText('1783 cajas', { exact: true })).toBeVisible();
    page.on('dialog', dialog => dialog.accept());
    await button('Agotar lote').click();
    await expect.poll(() => canet()?.estado).toBe('AGOTADO');
    await page.reload();
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    await expect(page.getByText('Historial de dañados · 2')).toBeVisible();
    await expect(metric('Stock vendible actual')).toHaveText('0 cajas');
    await expect(page.getByText('1783 cajas', { exact: true })).toBeVisible();
    const file = page.waitForEvent('download');
    await button('Descargar historial PDF').click();
    assert.match((await file).suggestedFilename(), /Danados.*pdf/);
    await button('Archivar lote').click();
    await expect.poll(() => records.get('inventory_canet_lot_archives_v1')?.[0]?.archivedAt).toBeTruthy();
    await expect(page.getByRole('button', { name: /Lote TEST-A22/ })).toHaveCount(0);
    await page.getByLabel('Incluir lotes archivados').check();
    await page.getByRole('button', { name: /Lote TEST-A22/ }).click();
    await button('Restaurar lote').click();
    await expect.poll(() => records.get('inventory_canet_lot_archives_v1')?.[0]?.restoredAt).toBeTruthy();
    records.get(master).push({ producto: 'AV', lote: '260533' }, { producto: 'AV', lote: 'OTHER2' });
    await page.goto(origin + '/despachos');
    await page.goto(origin + '/dossier-trazabilidad?producto=AV&lote=2605-33');
    await button('Editar lote').click();
    await expect(metric('Viales según albarán')).toHaveText('Sin cantidad');
    await expect(metric('Stock vendible actual')).toHaveText('85 cajas');
    await page.getByLabel('Nº albarán').fill('ABC');
    await expect.poll(() => records.get(dossier).lots.find(row => row.lotNumber === '260533')?.albaranNumber).toBe('ABC');
    assert.equal(records.get(dossier).lots.length, 3);
    assert.equal(damages().length, 2);
    await page.getByLabel('Cantidad según albarán').fill('1731');
    await expect.poll(() => records.get(dossier).lots.find(row => row.lotNumber === '260533')?.calculatedBoxes).toBe('1731');
    records.get('albaranes_state_v1').products[0].tags[0].documents.push({
      id: 'existing', title: 'LOTE 260533 ALBARAN 1234', damageHistory: [
        { id: 'broken', kind: 'origen', quantity: 3 }, { id: 'sent', kind: 'envio', quantity: 10 },
      ],
    });
    await page.goto(origin + '/inventory?view=canet&tab=control_stock');
    await expect(page.getByText('Control de stock vendible', { exact: true })).toBeVisible();
    const stock = page.getByRole('row').filter({ hasText: /AV/ }).filter({ hasText: /1628/ }).first();
    // 1731 received - 3 production losses - 100 assembled = 1628 pending.
    // 100 assembled - 15 sold = 85 in stock. Shipping incidents are not a second sale.
    await expect(stock).toBeVisible();
    await expect(stock.getByRole('cell').nth(2)).toHaveText('85');
    await expect(stock.getByRole('cell').nth(4)).toHaveText('1713');
    records.get('albaranes_state_v1').products[0].tags[0].documents.push({
      id: 'legacy', title: 'Lote 2410A06 Alabaran 24/57886', damageHistory: [],
    });
    const historical = () => records.get('albaranes_state_v1').products[0].tags[0].documents.find(d => d.id === 'legacy');
    const masterBefore = JSON.stringify(records.get(master));
    await page.goto(origin + '/dossier-trazabilidad');
    await expect(page.getByText('Recepciones y lotes')).toHaveCount(0);
    await expect(button('Preparar alta')).toHaveCount(0);
    await page.getByText('Lote 2410A06 · Solo historial').click();
    await button('Registrar daño de producción').click();
    await page.getByLabel('Viales dañados').fill('4');
    await button('Guardar daño').click();
    await expect.poll(() => historical()?.damageHistory[0]?.quantity).toBe(4);
    await page.getByText('Historial de dañados · 1').click();
    await button('Editar daño').click();
    await page.getByLabel('Viales dañados').fill('3');
    await button('Guardar cambios').click();
    await expect.poll(() => historical()?.damageHistory[0]?.quantity).toBe(3);
    assert.equal(historical().damageHistory.length, 1);
    await page.getByText(/Informes mensuales de albaranes/).click();
    await expect(page.getByText('Historial de dañados del mes')).toBeVisible();
    await button('Abrir formulario para crear el lote en Canet').click();
    await expect(page.getByPlaceholder('Nº lote', { exact: true })).toHaveValue('2410A06');
    await expect(page.getByPlaceholder(/albarán/i).first()).toHaveValue('24/57886');
    assert.equal(JSON.stringify(records.get(master)), masterBefore);
    assert.equal(records.get(dossier).lots.some(row => row.lotNumber === '2410A06'), false);
    await button('Crear lote').click();
    await expect.poll(() => records.get(master).filter(row => row.lote === '2410A06').length).toBe(1);
    await expect(page.getByText('Historial de dañados · 1')).toBeVisible();
    await expect(page.getByText('Lote 2410A06 · Solo historial')).toHaveCount(0);
    await expect(button('Descargar ficha del lote')).toBeVisible();
    records.get('inventory_canet_productos_v1').push({ producto: 'SV', modo_stock: 'ENSAMBLAJE' });
    records.get(master).push({ producto: 'SV', lote: '2606A37', viales_recibidos: '121543', estado: 'ACTIVO' });
    const base = { producto: 'SV', lote: '2606A37', bodega: 'CANET', afecta_stock: 'SI', fecha: new Date().toISOString().slice(0, 10) };
    await page.route('**/rest/v1/inventory_movements?**', route => {
      const inventory = new URL(route.request().url()).searchParams.get('inventory_id');
      return route.fulfill({ json: inventory === 'eq.canet' ? [
        { ...base, id: 1, tipo_movimiento: 'ensamblaje_esp', cantidad: 4740, cantidad_signed: 4740 },
        { ...base, id: 2, tipo_movimiento: 'venta', cantidad: 4000, cantidad_signed: -4000 },
        { ...base, id: 3, tipo_movimiento: 'ajuste', bodega: 'MAS BORRAS', cantidad: 5, cantidad_signed: 5 },
        { ...base, id: 4, tipo_movimiento: 'ajuste', bodega: 'VALENCIA', cantidad: 30, cantidad_signed: 30 },
      ] : [
        { ...base, id: 5, tipo_movimiento: 'entrada', bodega: 'HUARTE', cantidad: 10, cantidad_signed: 10 },
        { ...base, id: 6, tipo_movimiento: 'entrada', bodega: 'CANET', cantidad: 50, cantidad_signed: 50 },
      ] });
    });
    await page.goto(origin + '/despachos');
    await page.goto(origin + '/dossier-trazabilidad?producto=SV&lote=2606A37');
    for (const name of ['Recepción del proveedor', 'Producción y ensamblaje', 'Distribución']) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    }
    await expect(metric('Cajas teóricas según albarán')).toHaveText('6077 cajas + 3 viales sueltos');
    await expect(metric('Cajas ya ensambladas')).toHaveText('4740 cajas');
    await expect(metric('Pendientes de montar')).toHaveText('1337 cajas');
    await expect(metric('Stock vendible actual')).toHaveText('755 cajas');
    for (const kind of ['producción', 'envío']) {
      await button('Registrar daño de ' + kind).click();
      await page.getByLabel('Viales dañados').fill('35');
      await expect(page.getByText('Equivalencia en cajas · 1,75 cajas (1 caja + 15 viales)')).toBeVisible();
      await page.getByLabel('Viales dañados').fill('15');
      await expect(page.getByText('Equivalencia en cajas · 0,75 cajas')).toBeVisible();
      await button('Guardar daño').click();
      await expect(metric('Daños de ' + kind)).toHaveText('15 viales = 0,75 cajas');
      await expect(metric('Viales aprovechables')).toHaveText('121.528 viales');
      await expect(metric('Cajas aprovechables')).toHaveText('6076 cajas + 8 viales sueltos');
      await expect(metric('Pendientes de montar')).toHaveText('1336 cajas');
      await expect(metric('Cajas útiles del lote')).toHaveText(kind === 'producción' ? '4740 cajas' : '4739 cajas');
      await expect(metric('Stock vendible actual')).toHaveText('755 cajas');
    }
    await expect(page.getByText('Total de daños del lote · 30 viales = 1,5 cajas')).toBeVisible();
    await page.getByText(/Informes mensuales de albaranes/).click();
    const monthly = page.getByText('Historial de dañados del mes', {exact:true}).locator('../..');
    const excel = page.waitForEvent('download');
    await monthly.getByRole('button', {name:'Excel'}).click();
    const XLSX = require('xlsx');
    const workbook = XLSX.readFile(await (await excel).path());
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {header:1});
    assert.ok(rows.some(row => row[6] === 'Cajas equivalentes'));
    assert.equal(rows.filter(row => row[5] === 15 && row[6] === 0.75).length, 2);
    const pdf = page.waitForEvent('download');
    await monthly.getByRole('button', {name:'PDF'}).click();
    assert.match((await pdf).suggestedFilename(), /^historial-danados-lunaris-.*\.pdf$/);
    if (process.env.SUMMARY_SCREENSHOT) {
      await page.getByRole('region', { name: 'Recepción del proveedor' }).locator('..').screenshot({ path: process.env.SUMMARY_SCREENSHOT });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const summaryRegion = page.getByRole('region', { name: 'Distribución', exact: true });
    await expect(summaryRegion).toBeVisible();
    assert.ok(await summaryRegion.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    // A previous month closed with 50 sellable units. Pre-close movements must not be added again.
    const today = new Date();
    const previousMonth = new Date(today.getFullYear(), today.getMonth(), 0);
    const monthKey = previousMonth.getFullYear() + '-' + String(previousMonth.getMonth() + 1).padStart(2, '0');
    records.set('inventory_monthly_closures_v1', [{
      id: 'closed', scope: 'canet', monthKey, rows: [{ producto: 'SV', lote: '2606A37', bodega: 'CANET', stock: 50 }],
    }]);
    await page.route('**/rest/v1/inventory_movements?**', route => {
      const inventory = new URL(route.request().url()).searchParams.get('inventory_id');
      return route.fulfill({ json: inventory === 'eq.canet' ? [
        { ...base, id: 1, fecha: monthKey + '-01', tipo_movimiento: 'ensamblaje_esp', cantidad: 200, cantidad_signed: 200 },
        { ...base, id: 2, tipo_movimiento: 'venta', cantidad: 5, cantidad_signed: -5 },
      ] : [] });
    });
    await page.goto(origin + '/despachos');
    await page.goto(origin + '/dossier-trazabilidad?producto=SV&lote=2606A37');
    await expect(metric('Stock vendible actual')).toHaveText('45 cajas');
    await expect(metric('Cajas ya ensambladas')).toHaveText('200 cajas');
    assert.deepEqual(issues, []);
    console.log('PASS: Anabella, Canet, autosave, reload, failed save, concurrency, linked damages, PDF, closure, archive, master import, lot balances, sellable stock and monthly close');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
