// Run against local Vite with PLAYWRIGHT_MODULE pointing to playwright/test if needed.
// Every non-local HTTP/WebSocket request is intercepted; no real records are accessed.
const { chromium, expect } = require(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const constants = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/constants.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(constants);
const env = fs.readFileSync('.env', 'utf8');
const host = new URL(env.match(/VITE_SUPABASE_URL\s*=\s*["']?([^\s"']+)/)[1]).hostname;
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:5173';
const key = 'operational_control_monthly_v2';
const urlFor = (year, month) => origin + '/control-operativo?process=sistemas_analytics&year=' + year + '&month=' + month;
const records = new Map();
const put = (key, payload) => records.set(key, {key, payload, updated_at: String(++revision)});
let revision = 0, fail = false, races = 0;
let collide = false, releaseWrite, raceCorrection = false;
const issues = [];
const reviewSubscribers = new Set();
let offlineWriter = false, skipControlReads = false, blockInitialRead = false;
let legacyRead = false;

function reviewSocket(ws) {
  ws.onMessage(raw => {
    const message = JSON.parse(String(raw));
    const [join, ref, topic, event, payload] = Array.isArray(message) ? message
      : [message.join_ref, message.ref, message.topic, message.event, message.payload];
    const send = (event, payload) => ws.send(JSON.stringify(Array.isArray(message)
      ? [join, ref, topic, event, payload] : { join_ref: join, ref, topic, event, payload }));
    if (event === 'phx_join') {
      const filters = (payload.config?.postgres_changes || []).map((f,i) => ({...f, id:i+1}));
      send('phx_reply', {status:'ok', response:{postgres_changes:filters}});
      for (const f of filters) if (f.table === 'shared_json_state' && f.filter === 'key=eq.' + key) {
        const notify = record => send('postgres_changes', { ids:[f.id], data:{
          schema:'public', table:'shared_json_state', type:'UPDATE', columns:[], record,
          old_record:{}, commit_timestamp:new Date().toISOString(), errors:null,
        }});
        reviewSubscribers.add(notify);
        ws.onClose(() => reviewSubscribers.delete(notify));
      }
    } else if (event === 'heartbeat' || event === 'phx_leave') send('phx_reply',{status:'ok',response:{}});
  });
}

put(key, { records: [{
  id:'legacy', year:2026, month:12, process:'ventas_salidas', status:'pendiente', reviewed:false,
  updatedAt:'2026-01-01T10:00:00Z', fields:{observaciones:'Texto anterior', ventas_mes_zoho:'4'}, checklist:{}, attachments:{},
}], monthClosures: [] });
put('finance_operations_v1', { promotions: [
  { id: 'one', name: 'Fidelidad', kind: 'coupon', status: 'active', couponCode: 'ENERO' },
  { id: 'two', name: 'Pasado', kind: 'coupon', status: 'active', endDate: '2000-01-01' },
  { id: 'three', name: 'Promo', kind: 'promotion', status: 'active' },
] });
put('inventory_stock_control_snapshot_v1', { canetVisibleStockRows: [
  { producto: 'AV', lote: 'A07', bodega: 'CANET', stock: 50 },
  { producto: 'SV', lote: 'A37', bodega: 'CANET', stock: 100 },
] });
const movements = [
  ['canet','2026-11-09','AV',3], ['canet','2026-12-02','AV',2], ['canet','2026-12-10','SV',8],
  ['huarte','2026-12-12','SV',4], ['canet','2027-01-10','AV',9], ['canet','2026-12-10','AV',70,'Traspaso'],
].map(([inventory_id, fecha, producto, cantidad, tipo_movimiento = 'Venta'], id) => ({
  id: id+1, inventory_id, fecha, producto, cantidad, cantidad_signed: -cantidad, bodega: inventory_id.toUpperCase(),
  tipo_movimiento, lote: producto === 'AV' ? 'A07' : 'A37', afecta_stock:'SI',
}));
const save = page => page.getByRole('button', { name: 'Guardar sección', exact: true }).click();
const confirmed = page => expect(page.getByText('Cambios guardados en el servidor.', { exact: true })).toBeVisible();
const fields = () => records.get(key).payload.records.find(r => r.month === 12 && r.process === 'sistemas_analytics').fields;
async function testService(openUser) {
  const people = ['Itzi', 'Esteban'];
  const pages = await Promise.all(people.map(openUser));
  const serviceUrl = (y,m) => urlFor(y,m).replace('sistemas_analytics','atencion_cliente');
  const orders = ['one','two','three','transfer'].map(id => ({
    id, status:'DESPACHADO', movementType:id === 'transfer' ? 'traspaso' : 'venta', lastChangedAt:'2026-12-10T12:00:00Z',
  }));
  put('facturacion_archive_v1', [{dateKey:'2026-12-10',orders}]);
  put('facturacion_orders_v1', orders);
  put('inventory_delivery_receipts_v1', {'order:one':{received:true}, 'order:two':{received:true}});
  const [itzi, esteban] = pages;
  put('traceability_dossier_v1', {lots:[{id:'sample',productName:'Solar Vital',lotNumber:'A37'}]});
  await Promise.all(pages.map(page => page.goto(serviceUrl(2026,12))));
  const description = page => page.getByLabel('¿Qué incidencia se repite?');
  const proposal = page => page.getByLabel('Sugerencia de solución');
  const review = page => page.getByLabel('Propuesta revisada');
  const add = page => page.getByRole('button',{name:'Añadir incidencia'}).click();
  await expect(itzi.getByText('Incidencias frecuentes',{exact:true})).toBeVisible({timeout:15000});
  await expect(itzi.getByRole('button',{name:/9[.] Atención Atención al cliente Itzi/})).toBeVisible();
  await expect(itzi.getByText('Atención del equipo',{exact:true})).toHaveCount(0);
  await itzi.getByText('Consultar envíos a clientes del mes').click();
  await expect(itzi.getByText('Despachados',{exact:true}).locator('..')).toContainText('3');
  await expect(itzi.getByText('Por confirmar',{exact:true}).locator('..')).toContainText('1');
  await add(itzi);
  await description(itzi).fill('Viales abiertos');
  const product = itzi.getByLabel(/^Producto asociado/);
  const lot = itzi.getByLabel('Lote asociado');
  await expect(lot).toBeDisabled();
  await product.selectOption('SV');
  await expect(itzi.locator('datalist option[value="A37"]')).toHaveCount(1);
  await lot.fill('A37');
  await product.selectOption('AV');
  await expect(lot).toHaveValue('');
  await product.selectOption('SV');
  await expect(lot).toHaveValue('A37');
  await proposal(itzi).fill('Revisar el precinto');
  await itzi.getByLabel('Estado de la incidencia').selectOption('yes');
  await add(esteban);
  await description(esteban).fill('Retrasos en el reparto');
  releaseWrite = undefined;
  collide = true;
  await Promise.all([itzi.getByRole('button',{name:'Marcar revisado',exact:true}).click(),save(esteban)]);
  await Promise.all(pages.map(confirmed));
  await itzi.reload();
  await expect(description(itzi)).toHaveCount(2);
  await expect(itzi.getByText('Sin solucionar · 1',{exact:true})).toBeVisible();
  await expect(itzi.getByText('Propuestas por revisar · 1',{exact:true})).toBeVisible();
  await expect(itzi.getByText('Itzi: Revisado',{exact:true})).toBeVisible();
  await expect(review(itzi)).not.toBeChecked();
  const panel = itzi.getByText('Incidencias frecuentes',{exact:true}).locator('../..');
  if (process.env.MARKETING_PREVIEW) await panel.screenshot({path:'/tmp/itzi-incidents.png'});
  await itzi.setViewportSize({width:390,height:844});
  await expect.poll(async () => {
    const box = await panel.boundingBox();
    return box.x + box.width;
  }).toBeLessThanOrEqual(390);
  await itzi.getByRole('button',{name:/10[.] Cierre Cierre común del mes/}).click();
  await expect(itzi.getByText(/Sin solucionar · 1 · Propuestas por revisar · 1/)).toBeVisible();
  await expect(itzi.getByText('Solucionada · Solar Vital · Lote A37')).toBeVisible();
  await expect(itzi.getByText('Propuesta por revisar · Revisar el precinto')).toBeVisible();
  await itzi.goto(serviceUrl(2027,1));
  await expect(description(itzi)).toHaveCount(2);
  await review(itzi).check();
  await save(itzi);
  await confirmed(itzi);
  await esteban.goto(serviceUrl(2027,2));
  await expect(description(esteban)).toHaveCount(1);
  await expect(description(esteban)).toHaveValue('Retrasos en el reparto');
  await esteban.goto(serviceUrl(2026,12));
  await expect(esteban.getByText('Propuestas por revisar · 1',{exact:true})).toBeVisible();
  await Promise.all(pages.map(page => page.context().close()));
  releaseWrite = undefined;
  races = 0;
  console.log('PASS: Itzi, concurrent incidents, product and lot, delivery counts, common close and cross-month review');
}
async function testStockCutoff(openUser) {
  const lot = { producto:'AV', lote:'2603A08', bodega:'CANET' };
  const prefix = 'stock.AV · 2603A08 · CANET.';
  const override = prefix + 'Stock Lunaris';
  const source = 'inventory_stock_control_snapshot_v1';
  put(source, {updatedAt:'2026-12-30T09:00:00Z',canetVisibleStockRows:[
    {...lot,stock:1173}, {...lot,lote:'A99',stock:987},
  ]});
  put('inventory_canet_lotes_v1', [lot]);
  put('inventory_monthly_closures_v1', [
    {scope:'canet',monthKey:'2026-10',rows:[{...lot,stock:1250}]},
    {scope:'canet',monthKey:'2026-11',rows:[{...lot,stock:1185}]},
    {scope:'canet',monthKey:'2026-12',rows:[{...lot,stock:999}]},
  ]);
  put(key,{records:[{id:'current',year:2026,month:12,process:'inventario_stock',status:'pendiente',
    fields:{[override]:'1094',[prefix+'Stock Zoho']:'1094',[prefix+'Stock físico']:'1094',
      __manualOverrideKeys:JSON.stringify([override])},checklist:{},attachments:{}}]});
  const movement = (id,fecha,qty) => ({...lot,inventory_id:'canet',id,fecha,cantidad:Math.abs(qty),
    cantidad_signed:qty,afecta_stock:'SI',tipo_movimiento:'venta'});
  movements.splice(0,movements.length,movement(1,'2026-11-30',100),movement(2,'2026-12-02',-12),
    {...movement(3,'2026-12-29',-77),lote:'A08'}, {...movement(4,'2026-12-30',-2),tipo_movimiento:'traspaso'},
    movement(5,'2026-12-31',-25), {...movement(6,'2026-12-29',-90),afecta_stock:'NO'});
  const page = await openUser('Anabella');
  await page.clock.setFixedTime(new Date('2026-12-30T12:00:00Z'));
  const url = month => urlFor(2026,month).replace('sistemas_analytics','inventario_stock');
  await page.goto(url(12));
  const table = page.getByRole('group',{name:'Filtros de stock'}).locator('..');
  const rows = table.locator('tbody tr');
  const cell = i => rows.locator('td').nth(i);
  await expect(rows).toHaveCount(1);
  await expect(table).toContainText('Saldo de Lunaris al 30/12/2026');
  await expect(cell(5)).toContainText('Calculado 1094');
  const links = await page.locator('aside button').evaluateAll(nodes => nodes.map(n => n.textContent.trim()));
  assert.ok(links.includes('Evento diario inventario'), JSON.stringify(links));
  assert.equal(links[links.indexOf('Evento diario inventario')+1], 'Despachos');
  assert.equal(links.filter(href => href === 'Despachos').length,1);
  const red = cell(7).locator('.bg-red-50');
  await expect(cell(7)).toContainText('Lunaris 1094 ✓');
  await expect(red).toHaveCount(0);
  await cell(6).locator('input').fill('');
  await expect(cell(7)).toContainText('Físico —');
  await cell(6).locator('input').fill('1093');
  await expect(red).toHaveText('Físico 1093 (-1)');
  await cell(4).locator('input').fill('1093');
  await expect(red).toHaveText('Lunaris 1094 (+1)');
  await cell(6).locator('input').fill('1094');
  await expect(red).toHaveText('Zoho 1093 (-1)');
  await cell(4).locator('input').fill('1094');
  await cell(6).locator('input').fill('1093');
  const version = records.get(key).updated_at;
  movements.push(movement(7,'2026-12-30',-3));
  await expect(cell(5)).toContainText('Calculado 1091',{timeout:8500});
  await page.getByRole('button',{name:'Recargar sugeridos'}).click();
  await expect(cell(5)).toContainText('Calculado 1091');
  await expect(cell(5).locator('input')).toHaveValue('1094');
  await expect(cell(6).locator('input')).toHaveValue('1093');
  await expect(red).toHaveCount(3);
  await expect(red.last()).toContainText('Lunaris 1091 ≠');
  assert.equal(records.get(key).updated_at,version);
  await page.getByRole('button',{name:'Generar informe',exact:true}).click();
  await confirmed(page);
  const saved = records.get(key).payload;
  assert.equal(saved.records[0].fields[override],'1094');
  const report = saved.reports[0].parts[0].tables.find(t=>t.title==='Stock por producto, lote y bodega');
  assert.equal(report.rows[0][5],'1091');
  assert.equal(report.rows[0][7],'Zoho 1094 ≠ · Físico 1093 ≠ · Lunaris 1091 ≠');
  await page.goto(url(11));
  await expect(cell(5).locator('input')).toHaveValue('1185');
  assert.equal(records.get(source).payload.canetVisibleStockRows[0].stock,1173);
  assert.deepEqual(issues,[]);
  console.log('PASS: closed period, current-day stock, ignored stale panel, manual counts, refresh and report');
}
async function testStockFilters(openUser) {
  movements.length = 0;
  const source = 'inventory_stock_control_snapshot_v1';
  put(source, { canetVisibleStockRows: [
    {producto:'SV', lote:'A37', bodega:'CANET', stock:12},
    {producto:'SV', lote:'A36', bodega:'CANET', stock:13},
    {producto:'SV', lote:'A37', bodega:'HUARTE', stock:14},
    {producto:'AV', lote:'A07', bodega:'HUARTE', stock:15},
    {producto:'RG', lote:'A08', bodega:'MAS BORRAS', stock:16},
  ] });
  const original = JSON.stringify(records.get(source));
  movements.push(...records.get(source).payload.canetVisibleStockRows.map((row,id) => ({
    ...row,id:id+1, inventory_id:row.bodega==='HUARTE'?'huarte':'canet', fecha:'2026-12-01',
    cantidad:row.stock, cantidad_signed:row.stock, afecta_stock:'SI', tipo_movimiento:'entrada_bruto',
  })));
  const page = await openUser('Anabella');
  await page.goto(urlFor(2026, 12).replace('sistemas_analytics','inventario_stock'));
  const filters = page.getByRole('group', {name:'Filtros de stock'});
  const warehouse = filters.getByRole('combobox', {name:'Filtrar por bodega'});
  const product = filters.getByRole('combobox', {name:'Filtrar por producto'});
  const clear = filters.getByRole('button', {name:'Limpiar filtros'});
  const rows = filters.locator('..').locator('tbody tr');
  const optionValues = control => control.locator('option').evaluateAll(options => options.map(o => o.value));
  await expect(rows).toHaveCount(5);
  const version = records.get(key).updated_at;
  await warehouse.selectOption('CANET');
  await expect(rows).toHaveCount(2);
  assert.deepEqual(await optionValues(product), ['', 'SV']);
  await expect(filters).toContainText('2 de 5 filas');
  await rows.first().locator('td').last().locator('input').fill('Revisado en Canet');
  await warehouse.selectOption('HUARTE');
  await expect(rows).toHaveCount(2);
  assert.deepEqual(await optionValues(product), ['', 'AV', 'SV']);
  await product.selectOption('AV');
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('td').nth(3).locator('input')).toHaveValue('HUARTE');
  await clear.click();
  await product.selectOption('SV');
  await expect(rows).toHaveCount(3);
  assert.deepEqual(await optionValues(warehouse), ['', 'CANET', 'HUARTE']);
  await warehouse.selectOption('HUARTE');
  await expect(rows).toHaveCount(1);
  assert.equal(records.get(key).updated_at, version);
  await page.setViewportSize({width:390,height:844});
  assert.ok(await filters.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.getByRole('button',{name:'Generar informe',exact:true}).click();
  await confirmed(page);
  const report = records.get(key).payload.reports.find(r => r.process === 'inventario_stock');
  const table = report.parts[0].tables.find(t => t.title === 'Stock por producto, lote y bodega');
  assert.equal(table.rows.length, 5);
  assert.ok(table.rows.some(row => row.includes('Revisado en Canet')));
  await expect(rows).toHaveCount(1);
  await clear.click();
  await expect(rows).toHaveCount(5);
  await warehouse.selectOption('MAS BORRÁS');
  assert.deepEqual(await optionValues(product), ['', 'RG']);
  await page.reload();
  await expect(rows).toHaveCount(5);
  await expect(warehouse).toHaveValue('');
  await expect(product).toHaveValue('');
  await warehouse.selectOption('CANET');
  await expect(rows.first().locator('td').last().locator('input')).toHaveValue('Revisado en Canet');
  assert.equal(JSON.stringify(records.get(source)), original);
  assert.deepEqual(issues, []);
  console.log('PASS: linked stock filters, mobile layout, hidden edits, complete report and reload');
}
async function testAssemblyDamage(openUser) {
  const date = '2026-12-10';
  const lots = [{producto:'SV', lote:'2606A37'}, {producto:'AV', lote:'2606A07'}];
  put('inventory_canet_lotes_v1', lots);
  put('inventory_canet_lot_finalizations_v1', [{
    ...lots[0], id:'done', ensamblaje_finalizado:'SI', cajas_buenas:10, updatedAt:date,
  }]);
  movements.push({...lots[0], inventory_id:'canet', id:100, fecha:date, bodega:'CANET', cantidad:10,
    cantidad_signed:10, tipo_movimiento:'ensamblaje_esp', afecta_stock:'SI'});
  put('albaranes_state_v1', {products: lots.map(({producto, lote}) => ({
    id:producto, name:producto, tags:[{id:lote, documents:[{
      title:lote, traceLotKey:producto + '|' + lote, id:'doc-' + lote,
      damageHistory: ['origen', 'envio'].map((kind,i) => ({
        id:producto + kind, kind, quantity:i ? 5 : 30, createdAt:date, createdBy:'Anabella',
      })),
    }]}],
  }))});
  const source = JSON.stringify(records.get('albaranes_state_v1'));
  const page = await openUser('Anabella');
  await page.goto(urlFor(2026, 12).replace('sistemas_analytics', 'ensamblajes'));
  const section = title => page.getByRole('heading', {name:title, exact:true}).locator('xpath=ancestor::section[1]');
  const history = section('Historial de dañados Lunaris por lote');
  const finished = section('Ensamblajes finalizados');
  const assembly = section('Ensamblajes por producto y lote');
  const result = (area, text) => expect(area.getByText(text, {exact:true})).toBeVisible();
  const total = '1,75 cajas (1 caja + 15 viales)';
  for (const area of [assembly, history, finished]) await result(area, total);
  await result(history, '35 cajas');
  await result(history, '0,25 cajas');
  const finishedCell = async label => finished.locator('tbody td').nth(
    await finished.getByText(label, {exact:true}).evaluate(th => th.cellIndex));
  const received = (await finishedCell('Cantidad albarán (viales/unid.)')).getByRole('textbox');
  const difference = (await finishedCell('Diferencia albarán vs cierre Lunaris')).locator('div');
  const zoho = (await finishedCell('Cantidad final según Zoho')).getByRole('textbox');
  await zoho.fill('10');
  await expect(difference).toHaveText('—');
  await expect(difference).not.toHaveClass(/red-|emerald-/);
  // 10 good boxes, 30 production losses. The 5 shipping losses are not assembly losses.
  for (const [vials, delta, color] of [['231', '0,05', 'red'], ['230', '0', 'emerald'], ['210', '-1', 'red']]) {
    await received.fill(vials);
    await expect(difference).toHaveText(delta);
    await expect(difference).toHaveClass(new RegExp('text-' + color + '-'));
  }
  const solar = history.locator('tbody tr').filter({has:page.locator('option[value="SV"]:checked')});
  await solar.getByRole('textbox').first().fill('15');
  await result(solar, '0,75 cajas');
  await expect(solar.getByRole('textbox').nth(1)).toHaveValue('0,75');
  await expect(solar.locator('output').last()).toHaveText('1 caja');
  await page.getByRole('button', {name:'Generar informe', exact:true}).click();
  await confirmed(page);
  const report = records.get(key).payload.reports.find(r => r.process === 'ensamblajes');
  assert.ok(JSON.stringify(report).includes('15 viales = 0,75 cajas'));
  assert.ok(JSON.stringify(report).includes('35 viales = 35 cajas'));
  assert.equal(JSON.stringify(records.get('albaranes_state_v1')), source);
  await page.reload();
  await result(history, '0,75 cajas');
  await expect(difference).toHaveText('-1');
  await expect(difference).toHaveClass(/text-red-/);
  assert.deepEqual(issues, []);
  console.log('PASS: damage equivalents in assemblies, monthly history, finished lots, edits, report and reload');
}
async function testLiveReviews(openUser) {
  const url = urlFor(2026,12);
  const [esteban, itzi, thalia] = await Promise.all(['Esteban','Itzi','Thalia'].map(openUser));
  const viewers = [esteban, itzi, thalia];
  for (const p of viewers) p.setDefaultTimeout(7500);
  const badge = page => page.getByText(/^Esteban: (Falta|Revisado|Guardado)$/);
  const card = page => page.getByRole('button', {name:/7\. Marketing/});
  const target = page => page.getByLabel('Objetivo de ventas (ud.)');
  const action = page => page.getByLabel(/Qué acción probaremos/);
  const check = async (page, reviewed) => {
    await expect(badge(page)).toHaveText('Esteban: ' + (reviewed ? 'Revisado' : 'Falta'));
    await expect(card(page)).toContainText('Revisado: ' + (reviewed ? '1' : '0') + '/1');
  };
  const old = records.get(key);
  blockInitialRead = true;
  await Promise.all(viewers.map(p => p.goto(url)));
  await expect(card(thalia)).toContainText('Sin verificar');
  await expect(thalia.getByRole('button',{name:'Marcar revisado',exact:true})).toBeDisabled();
  await expect(thalia.getByText('No se pudieron cargar los últimos cambios del equipo.',{exact:false})).toBeVisible();
  blockInitialRead = false;
  await thalia.getByRole('button',{name:'Comprobar cambios'}).click();
  await Promise.all(viewers.map(p => check(p,false)));
  await expect.poll(() => reviewSubscribers.size).toBeGreaterThan(0);
  await action(itzi).fill('Idea de Itzi sin guardar');
  await target(esteban).fill('17');
  offlineWriter = true;
  await esteban.getByRole('button',{name:'Marcar revisado',exact:true}).click();
  await expect(esteban.getByRole('button',{name:'Reintentar guardado'})).toBeVisible();
  assert.equal(records.get(key),old);
  await check(esteban,false);
  await expect(esteban.getByText(/Revisión de Esteban pendiente de confirmación/)).toBeVisible();
  skipControlReads = true;
  offlineWriter = false;
  await esteban.getByRole('button',{name:'Reintentar guardado'}).click();
  await confirmed(esteban);
  await check(esteban,true);
  await expect(target(itzi)).toHaveValue('17',{timeout:2500});
  await check(itzi,true);
  await expect(action(itzi)).toHaveValue('Idea de Itzi sin guardar');
  skipControlReads = false;
  await expect(card(thalia)).toContainText('Revisado: 1/1',{timeout:6500});
  // A delayed event from before the review must never replace it.
  for (const notify of reviewSubscribers) notify(old);
  await save(itzi);
  await confirmed(itzi);
  await check(itzi,true);
  assert.equal(fields().marketingTarget,'17');
  assert.equal(fields().marketingAction,'Idea de Itzi sin guardar');
  const withSignature = records.get(key);
  await expect.poll(() => [...records.keys()].filter(k=>k.startsWith('history-v2:' + key + ':')).length).toBeGreaterThan(1);
  assert.equal(legacyRead,false);
  await thalia.getByRole('button',{name:'Ver copias'}).click();
  await expect(thalia.getByRole('button',{name:'Restaurar copia', exact:true}).first()).toBeVisible();
  assert.ok(legacyRead);
  await esteban.getByRole('button',{name:'Quitar completado'}).click();
  await confirmed(esteban);
  await expect(card(itzi)).toContainText('Revisado: 0/1');
  await expect(badge(itzi)).toHaveText('Esteban: Guardado');
  // Simulate an old ordinary cache on a fourth device, with no pending drafts.
  const fourth = await openUser('Anabella');
  await fourth.addInitScript(({key, payload}) => localStorage.setItem('shared_json_state_cache:'+key,JSON.stringify(payload)),
    {key,payload:withSignature.payload});
  await fourth.goto(url);
  await expect(badge(fourth)).toHaveText('Esteban: Guardado');
  await save(fourth);
  await confirmed(fourth);
  await Promise.all(viewers.map(page => expect(card(page)).toContainText('Revisado: 0/1',{timeout:6500})));
  assert.ok(!records.get(key).payload.records.find(r=>r.process==='sistemas_analytics').participantProgress.esteban.reviewedAt);
  await target(fourth).fill('37');
  await fourth.reload();
  await expect(fourth.getByRole('button',{name:'Recuperar borrador'})).toBeVisible();
  await expect(target(fourth)).toHaveValue('17');
  await fourth.getByRole('button',{name:'Recuperar borrador'}).click();
  await expect(target(fourth)).toHaveValue('37');
  assert.equal(fields().marketingTarget,'17');
  await save(fourth);
  await confirmed(fourth);
  await expect(target(itzi)).toHaveValue('37');
  await fourth.reload();
  await expect(target(fourth)).toHaveValue('37');
  await expect(fourth.getByRole('button',{name:'Recuperar borrador'})).toHaveCount(0);
  assert.deepEqual(issues,[]);
  console.log('PASS: confirmed signatures, live Marketing edits, draft, offline retry, polling, stale cache and removal');
}

async function testParticipantReviews(openUser) {
  const [esteban, anabela] = await Promise.all(['Esteban', 'Anabella'].map(openUser));
  const url = urlFor(2026, 12).replace('sistemas_analytics', 'entradas_canet');
  const card = () => records.get(key).payload.records.find(r => r.month === 12 && r.process === 'entradas_canet');
  const review = page => page.getByRole('button', { name: 'Marcar revisado', exact: true }).click();
  const badge = (page, label) => expect(page.getByText(label, { exact: true })).toBeVisible();
  await esteban.goto(url);
  await review(esteban);
  await confirmed(esteban);
  await anabela.goto(url);
  await badge(anabela, 'Esteban: Revisado');
  await review(anabela);
  await confirmed(anabela);
  assert.ok(Object.values(card().participantProgress).some(p => p.reviewedByName === 'Anabella' && p.reviewedAt));
  await anabela.reload();
  await badge(anabela, 'Anabela: Revisado');
  await save(anabela);
  await confirmed(anabela);
  for (const page of [esteban, anabela]) {
    await page.reload();
    await badge(page, 'Anabela: Revisado');
    await badge(page, 'Esteban: Revisado');
    await badge(page, '2/4 · 2/4');
  }
  assert.deepEqual(Object.keys(card().participantProgress).sort(), ['anabela', 'esteban']);

  // An old browser saved the review under the account name and another only saved the section.
  await Promise.all([esteban, anabela].map(page => page.context().close()));
  const original = card().participantProgress.anabela;
  const savedAt = new Date(Date.parse(original.savedAt) + 1000).toISOString();
  card().participantProgress.anabella = { ...original, label: 'Anabella' };
  card().participantProgress.anabela = { label: 'Anabela', savedAt, savedBy: original.savedBy, savedByName: 'Anabella' };
  put(key, records.get(key).payload);
  const fer = await openUser('Fer');
  await fer.goto(url);
  await badge(fer, 'Anabela: Revisado');
  await badge(fer, '2/4 · 2/4');
  await expect(fer.getByRole('button', { name: 'Generar informe', exact: true })).toBeEnabled();
  await review(fer);
  await confirmed(fer);
  await fer.reload();
  await badge(fer, 'Fernando: Revisado');
  await badge(fer, '3/4 · 3/4');
  assert.deepEqual(Object.keys(card().participantProgress).sort(), ['anabela', 'esteban', 'fernando']);
  assert.equal(card().participantProgress.anabela.reviewedAt, original.reviewedAt);
  assert.equal(card().participantProgress.anabela.savedAt, savedAt);
  const report = records.get(key).payload.reports.find(r => r.process === 'entradas_canet');
  assert.deepEqual(report.parts[0].reviewers.sort(), ['Anabella', 'Esteban', 'Fer']);

  // Both users review a new month from the same server revision.
  const team = await Promise.all(['Anabella', 'Esteban'].map(openUser));
  await Promise.all(team.map(page => page.goto(url.replace('month=12', 'month=11'))));
  await Promise.all(team.map(page => badge(page, '0/4 · 0/4')));
  collide = true;
  await Promise.all(team.map(review));
  await Promise.all(team.map(confirmed));
  assert.ok(races > 0);
  await Promise.all(team.map(page => page.reload()));
  for (const page of team) {
    await badge(page, 'Anabela: Revisado');
    await badge(page, 'Esteban: Revisado');
    await badge(page, '2/4 · 2/4');
  }
  assert.deepEqual(issues, []);
  console.log('PASS: Entradas Canet keeps both reviews after saving and reloading');
}
async function testReports(openUser) {
  // A legacy dispatch must stay untouched while preparing operational reports.
  movements.push({ ...movements[0], id: 901, bodega: 'MIMEDICO', cliente: 'MIMEDICO', source: 'facturacion' });
  const page = await openUser('Thalia');
  const controls = 'operational_control_monthly_v2';
  const names = ['entradas_canet', 'traspasos_huarte', 'ensamblajes', 'inventario_stock', 'ventas_salidas',
    'contabilidad', 'sistemas_analytics', 'estado_almacen', 'atencion_cliente'];
  const go = async name => {
    await page.goto(urlFor(2026, 12).replace('sistemas_analytics',name));
    await expect(page.getByPlaceholder(/Notas, explicación/)).toBeVisible({timeout:15000});
  };
  const button = name => page.getByRole('button',{name, exact:true});
  const reader = page.getByRole('dialog');
  const openReport = () => button('Abrir informe');
  const reports = () => records.get(controls).payload.reports || [];
  const report = name => reports().find(r=>r.process===name);
  const generate = async (name, action = 'Generar informe') => {
    const at = report(name)?.generatedAt;
    await expect(button(action)).toBeEnabled({timeout:10000});
    await button(action).click();
    await expect.poll(()=>report(name)?.generatedAt).toBeTruthy();
    await expect.poll(()=>report(name)?.generatedAt).not.toBe(at);
    await confirmed(page);
  };
  let expectedDialog;
  page.on('dialog', async dialog => {
    if (expectedDialog && dialog.type() === 'confirm' && expectedDialog.test(dialog.message())) {
      expectedDialog = undefined;
      await dialog.accept();
    } else {
      issues.push(dialog.message());
      await dialog.dismiss();
    }
  });
  await go('cierre_comun');
  await expect(button('Generar informe final')).toBeDisabled();
  for (const name of names) {
    await go(name);
    await expect(page.locator('input[type=file]')).toHaveCount(0);
    await page.getByPlaceholder(/Notas, explicación/).fill('Comentario ' + name);
    if (name==='estado_almacen') await page.getByRole('radio').first().check();
    if (name==='sistemas_analytics') await expect(page.getByText('Cupones activos hoy (1)')).toBeVisible();
    if (name==='atencion_cliente') await expect(page.getByText('Despachados',{exact:true})).toBeAttached();
    await generate(name,name==='estado_almacen'?'Marcar revisado':'Generar informe');
    assert.ok(JSON.stringify(report(name)).includes('Comentario ' + name));
    await openReport().click();
    await expect(reader).toContainText('Comentario ' + name);
    if (name==='inventario_stock') {
      await page.setViewportSize({width:390,height:844});
      await expect(reader.getByText('Stock por producto, lote y bodega')).toBeVisible();
      assert.ok(await reader.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      if (process.env.READER_PREVIEW) await page.screenshot({path:process.env.READER_PREVIEW + '/mobile.png'});
      await page.setViewportSize({width:1440,height:1000});
    }
    await page.keyboard.press('Escape');
    await expect(reader).toHaveCount(0);
  }
  assert.equal(reports().length,9);
  await go('cierre_comun');
  await expect(page.getByText('9 de 9 al día')).toBeVisible();
  await openReport().first().click();
  await expect(reader).toContainText('Comentario entradas_canet');
  await button('Cerrar informe').click();
  await button('Ir al estado y al resumen').click();
  await page.getByLabel('Estado general del mes').selectOption('Correcto');
  await page.getByLabel('Resumen del mes').fill('Revisión de existencias terminada');
  // Leave the common close to regenerate Accounting and return to the same tab.
  expectedDialog = /Los cambios sin guardar/;
  await button('6. Contabilidad').click();
  await generate('contabilidad');
  await page.getByRole('button',{name:/10\. Cierre Cierre común del mes/}).click();
  await expect(page.getByText('9 de 9 al día')).toBeVisible();
  await expect(button('Generar informe final')).toBeDisabled();
  await expect(button('Cerrar mes')).toBeDisabled();
  const recovery = button('Recuperar y revisar el cierre');
  await expect(recovery).toHaveCount(2);
  await recovery.first().click();
  await expect(page.getByLabel('Estado general del mes')).toHaveValue('Correcto');
  await expect(page.getByLabel('Resumen del mes')).toHaveValue('Revisión de existencias terminada');
  await expect(page.getByLabel('Resumen del mes')).toBeInViewport();
  await expect(button('Cerrar mes')).toBeDisabled();
  assert.equal(report('cierre_comun'), undefined);
  await generate('cierre_comun','Generar informe final');
  const finalReport = report('cierre_comun');
  assert.equal(finalReport.parts.length,10);
  assert.equal(records.get(controls).payload.monthClosures.length,0);
  assert.ok(JSON.stringify(finalReport).includes('Revisión de existencias terminada'));
  assert.ok(JSON.stringify(finalReport).includes('Fidelidad'));
  assert.ok(JSON.stringify(finalReport).includes('Limpieza y orden'));
  assert.ok(JSON.stringify(finalReport).includes('Envíos a clientes del mes'));
  await page.reload();
  await expect(page.getByText(/Informe final · /)).toBeVisible();
  await expect(button('Cerrar mes')).toBeEnabled();
  expectedDialog = /Cerrar diciembre de 2026/i;
  await button('Cerrar mes').click();
  await confirmed(page);
  await page.reload();
  await expect(button('Reabrir mes')).toBeVisible();
  const archive = records.get(controls).payload.operationalClosures[0];
  assert.equal(archive.records.length,10);
  assert.equal(archive.records.find(r => r.process === 'cierre_comun').fields.resumen_mes,'Revisión de existencias terminada');
  assert.deepEqual(report('cierre_comun'),finalReport);
  expectedDialog = /Reabrir diciembre de 2026/i;
  await button('Reabrir mes').click();
  await confirmed(page);
  await expect(button('Cerrar mes')).toBeEnabled();
  await page.goto(origin+'/finanzas-operativas?view=informes');
  const month = page.locator('input[type=month]').first();
  await month.fill('2026-12');
  await expect(page.getByText('Informe final de Control operativo · 2026-12')).toBeVisible();
  await openReport().click();
  await expect(reader.locator('article')).toHaveCount(10);
  await reader.getByRole('combobox').selectOption('7');
  await expect(reader.getByRole('heading', {name:'7. Sistemas, Analytics y Marketing',exact:true})).toBeInViewport();
  if (process.env.READER_PREVIEW) await page.screenshot({path:process.env.READER_PREVIEW + '/desktop.png'});
  const file=page.waitForEvent('download',{timeout:10000});
  await reader.getByRole('button',{name:'Descargar PDF'}).click();
  const download=await file;
  assert.equal(download.suggestedFilename(),'Lunaris-2026-12-cierre_comun.pdf');
  if (process.env.TEST_REPORT_PDF) await download.saveAs(process.env.TEST_REPORT_PDF);
  await button('Cerrar informe').click();
  await month.fill('2027-01');
  await expect(page.getByText('Informe final de Control operativo · 2026-12')).toHaveCount(0);
  await go('inventario_stock');
  await page.getByPlaceholder(/Notas, explicación/).fill('Cambio pendiente de revisar');
  await save(page);
  await confirmed(page);
  await go('cierre_comun');
  await expect(page.getByText('8 de 9 al día')).toBeVisible();
  await expect(button('Generar informe final')).toBeDisabled();
  assert.equal(reports().length,10);
  assert.ok(!JSON.stringify(report('cierre_comun')).includes('Cambio pendiente de revisar'));
  assert.deepEqual(issues,[]);
  await page.context().close();
  console.log('PASS: nine cards, recovered draft, final report, month archive, reopening, PDF and stale report');
}

async function testCorrections(openUser) {
  const page = await openUser('Thalia');
  page.setDefaultTimeout(10000);
  const date = new Date();
  const year = date.getFullYear(), month = date.getMonth()+1;
  const day = [year,month,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
  const lot = {producto:'ISO', lote:'260533', estado:'ACTIVO'};
  const cell = 'stock.ISO · 260533 · HUARTE.Stock Lunaris';
  const generatedAt = new Date(date.getTime()-20000).toISOString();
  const part = {process:'inventario_stock', generatedAt, title:'Stock', tables:[], author:'Test'};
  const state = () => records.get(key).payload;
  const card = () => state().records.find(r=>r.process==='inventario_stock');
  put(key,{records:[{
    year,month,id:'stock',process:part.process,status:'pendiente',reviewed:false,updatedAt:generatedAt,
    fields:{observaciones:'Preservar',__manualOverrideKeys:'["otros"]', otros:'123'},attachments:{},checklist:{},
  }],monthClosures:[],reports:[
    {year,month,process:part.process,generatedAt,parts:[part]},
    {year,month,process:'cierre_comun',generatedAt,parts:[part,{...part,process:'cierre_comun'}]},
  ]});
  put('inventory_canet_lotes_v1',[lot]);
  put('traceability_dossier_v1',{lots:[{productName:'ISO',lotNumber:'260533',deliveryNoteQuantity:'100'}]});
  put('albaranes_state_v1',{products:[]});
  put('inventory_stock_control_snapshot_v1',{canetVisibleStockRows:[
    {...lot,bodega:'CANET',stock:40},{...lot,bodega:'HUARTE',stock:60}
  ]});
  const lastMonth = new Date(year,month-2,1);
  put('inventory_monthly_closures_v1',[{scope:'huarte',
    monthKey:lastMonth.getFullYear()+'-'+String(lastMonth.getMonth()+1).padStart(2,'0'),
    rows:[{...lot,bodega:'HUARTE',stock:60}]}]);
  movements.splice(0,movements.length,{...lot,inventory_id:'canet',id:1,fecha:day,bodega:'CANET',cantidad:40,signo:1,tipo_movimiento:'entrada_bruto',afecta_stock:'SI'});
  const originData = () => JSON.stringify([...records].filter(([k])=>k!==key));
  const unchanged = originData();
  const start = () => page.getByRole('button',{name:'Generar comparativa'}).click();
  const review = page.getByRole('dialog',{name:/Revisar diferencia|Confirmar cambio|Historial ·/});
  const huarte = page.locator('tbody tr').filter({hasText:'Stock Huarte'}).first();
  const begin = () => huarte.getByRole('button',{name:'Difiere'}).click();
  const pickZero = () => review.getByRole('radio',{name:'Stock 0',exact:true}).check();
  const apply = review.getByRole('button',{name:'Aplicar corrección en Control operativo'});
  const confirm = review.getByRole('button',{name:'Confirmar corrección'});
  const update = () => page.getByRole('button',{name:'Actualizar',exact:true}).click();
  await page.goto(origin+'/finanzas-operativas?view=informes');
  await start();
  await begin();
  await review.getByRole('radio',{name:'Control operativo 60'}).check();
  await expect(apply).toBeDisabled();
  await pickZero();
  await review.getByRole('textbox',{name:/Cómo lo comprobaste/}).fill('Comprobado en Huarte');
  await apply.click();
  await expect(review.getByText('60 → 0')).toBeVisible();
  assert.equal(card().fields[cell],undefined);
  await review.getByRole('button',{name:'Volver'}).click();
  await apply.click();
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/confirm.png'});
  await confirm.click();
  await expect(huarte).toContainText('Coincide');
  assert.equal(card().fields[cell],'0');
  assert.equal(card().fields.observaciones,'Preservar');
  assert.ok(JSON.parse(card().fields.__manualOverrideKeys).includes('otros'));
  assert.ok(card().reportOutdated);
  assert.equal(state().reports[0].generatedAt,generatedAt);
  assert.equal(originData(),unchanged);
  await page.keyboard.press('Escape');
  await expect(page.getByText(/Hay cambios posteriores/)).toBeVisible({timeout:15000});
  await page.goto(urlFor(year,month).replace('sistemas_analytics','inventario_stock'));
  const badge = page.getByText('Corregido desde Comparativa',{exact:true});
  await expect(badge).toBeVisible({timeout:15000});
  await expect(badge.locator('xpath=ancestor::td').locator('input')).toHaveValue('0');
  const filters = page.getByRole('group', {name:'Filtros de stock'});
  await filters.getByRole('combobox', {name:'Filtrar por producto'}).selectOption('ISO');
  await expect(filters.getByRole('combobox', {name:'Filtrar por bodega'}).locator('option')).toHaveText(['Todas las bodegas', 'CANET']);
  await expect(badge).toHaveCount(0);
  await filters.getByRole('button', {name:'Limpiar filtros'}).click();
  await badge.click();
  await expect(page.getByText('Comprobado en Huarte',{exact:true})).toBeVisible();
  const priorVersion = records.get(key).updated_at;
  await page.getByRole('button',{name:'Recargar sugeridos'}).click();
  await expect(badge.locator('xpath=ancestor::td').locator('input')).toHaveValue('0');
  assert.equal(records.get(key).updated_at,priorVersion);
  await save(page);
  await confirmed(page);
  await page.reload();
  await expect(badge).toBeVisible();
  await page.goto(origin+'/finanzas-operativas?view=informes');
  await start();
  await huarte.getByRole('button',{name:'Historial'}).click();
  await review.getByRole('button',{name:/Restaurar sugerencia automática/}).click();
  await review.getByRole('button',{name:'Confirmar reversión'}).click();
  await expect(huarte).toContainText('Difiere');
  assert.ok(!JSON.parse(card().fields.__manualOverrideKeys).includes(cell));
  assert.equal(JSON.parse(card().fields['__comparisonHistory.'+cell]).length,2);
  await begin();
  await pickZero();
  await apply.click();
  // A second editor writes after the fresh control read but before the versioned update.
  raceCorrection = true;
  await confirm.click();
  await expect(review.getByRole('alert')).toContainText('han cambiado');
  assert.equal(card().fields.observaciones,'Aporte concurrente');
  await page.keyboard.press('Escape');
  await update();
  await begin();
  await pickZero();
  await apply.click();
  state().monthClosures=[{year,month,closed:true}];
  await confirm.click();
  await expect(review.getByRole('alert')).toContainText('han cambiado');
  await page.keyboard.press('Escape');
  await update();
  await begin();
  await expect(review.getByText(/El mes está cerrado/)).toBeVisible();
  await expect(apply).toHaveCount(0);
  assert.equal(JSON.parse(card().fields['__comparisonHistory.'+cell]).length,2);
  assert.deepEqual(issues,[]);
  console.log('PASS: confirmed 60 to 0, separate inventory, stale reports, visible audit after reload, undo and closed month');
}

async function testComparison(openUser) {
  const page = await openUser('Thalia');
  const date = new Date();
  const day = [date.getFullYear(),date.getMonth()+1,date.getDate()].map(x=>String(x).padStart(2,'0')).join('-');
  const lots = [
    {producto:'SV',lote:'2606A37',estado:'ACTIVO'},
    {producto:'AV',lote:'2606A07',estado:'ACTIVO'},
    {producto:'ENT',lote:'2610A22',estado:'ACTIVO'},
    {producto:'RG',lote:'2603A08',estado:'ACTIVO'},
  ];
  put('inventory_canet_lotes_v1',lots);
  put('traceability_dossier_v1',{lots:lots.map((l,i)=>({productName:l.producto,lotNumber:l.lote,deliveryNoteQuantity:['1015','120','','60'][i]}))});
  put('albaranes_state_v1',{products:[{id:'p',name:'Solar Vital',tags:[{id:'tag',documents:[{id:'doc',title:'Lote 2606A37',traceLotKey:'SV|2606A37',damageHistory:[{id:'d',quantity:15,kind:'origen'}]}]}]}]});
  put('inventory_stock_control_snapshot_v1',{
    canetVisibleStockRows:lots.map((l,i)=>({...l,bodega:'CANET',stock:[40,100,2,60][i]})),
    potentialLotRows:lots.map((l,i)=>({...l,salidas:[40,100,2,60][i],potencialCajas:[10,25,0,0][i],viales:[1015,120,0,60][i]})),
  });
  const manual = 'stock.SV · 2606A37 · CANET.Stock Lunaris';
  put(key,{records:[{year:date.getFullYear(),month:date.getMonth()+1,process:'inventario_stock',fields:{__manualOverrideKeys: JSON.stringify([manual]),[manual]:'41'}}]});
  put('daily_inventory_control_events_v1',{reports:[{dateKey:day,manualTables:{stock:[
    {...lots[0],bodega:'CANET',lunaris:'40'}, {...lots[0],bodega:'HUARTE',lunaris:'7'}, {...lots[2],lunaris:''}
  ]}}]});
  movements.splice(0,movements.length,...lots.map((l,i)=>({...l,inventory_id:'canet',id:i+1,fecha:day,bodega:'CANET',cantidad:[40,100,2,60][i],signo:1,tipo_movimiento:'Ensamblaje España',afecta_stock:'SI'})));
  await page.goto(origin+'/finanzas-operativas?view=informes');
  const launch = page.getByRole('button',{name:'Generar comparativa'});
  await expect(launch).toBeVisible({timeout:15000});
  const uploader = page.getByPlaceholder('Título del informe');
  await expect(uploader).toBeHidden();
  await page.getByText('Subir informe',{exact:true}).click();
  await expect(uploader).toBeVisible();
  await page.getByText('Subir informe',{exact:true}).click();
  await page.locator('input[type=month]').first().fill('2020-01');
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/reports.png'});
  const before = JSON.stringify([...records]);
  await launch.click();
  const modal = page.getByRole('dialog');
  const select = modal.getByRole('combobox');
  await expect(select).toBeVisible({timeout:10000});
  await select.selectOption('SV|2606A37');
  const row = name => modal.locator('tbody tr').filter({hasText:name}).first();
  await expect(row('Stock Canet')).toContainText('Difiere');
  await expect(row('Stock Canet').locator('td').nth(2)).toContainText('40');
  await expect(row('Stock Canet').locator('td').nth(3)).toContainText('41');
  await expect(row('Por montar')).toContainText('Coincide');
  await expect(row('Por montar').locator('td').first()).toContainText('10');
  await expect(row('Producción ·')).toContainText('0,75 cajas');
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/matrix.png'});
  const [file] = await Promise.all([page.waitForEvent('download'),modal.getByRole('button',{name:/Descargar diferencias/}).click()]);
  assert.ok(file.suggestedFilename().endsWith(day+'.pdf'));
  if (process.env.COMPARISON_DIR) await file.saveAs(process.env.COMPARISON_DIR+'/lot.pdf');
  await modal.getByRole('checkbox').check();
  await expect(select.locator('option')).toHaveCount(3);
  await select.selectOption('AV|2606A07');
  await expect(row('Por montar')).toContainText('Difiere');
  await expect(row('Por montar').locator('td').first()).toContainText('20');
  await select.selectOption('ENT|2610A22');
  await expect(row('Viales del albarán')).toContainText('Falta dato');
  await expect(row('Stock Canet')).toContainText('Sin datos');
  await modal.getByText(/Lotes con stock vendible/).click();
  await modal.getByRole('button',{name:/Regeneryum/}).click();
  await expect(select).toHaveValue('RG|2603A08');
  await page.setViewportSize({width:390,height:844});
  await expect(modal.getByRole('heading',{name:/Regeneryum/})).toBeVisible();
  assert.ok(await modal.evaluate(e=>e.scrollWidth<=e.clientWidth));
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/small.png'});
  assert.equal(JSON.stringify([...records]),before);
  fail = true;
  await modal.getByRole('button',{name:'Actualizar'}).click();
  await expect(modal.getByRole('alert')).toBeVisible();
  fail = false;
  await modal.getByRole('button',{name:'Reintentar'}).click();
  await expect(select).toBeVisible();
  await modal.getByRole('button',{name:'¿Qué es el Panel?'}).click();
  await expect(modal.getByText(/«Inventario · Visión general»/)).toBeVisible();
  await modal.getByRole('button',{name:'¿Qué es el Panel?'}).click();
  await page.setViewportSize({width:1280,height:910});
  await select.selectOption("SV|2606A37");
  const review = page.getByRole('dialog',{name:/Revisar diferencia/});
  const saveReference = review.getByRole('button',{name:'Guardar referencia'});
  const reviewKey = 'lot_comparison_reviews_v1:' + day.slice(0,7);
  const reviewLog = () => records.get(reviewKey).payload.entries;
  await row('Stock Canet').getByRole('button',{name:'Difiere'}).click();
  await expect(saveReference).toBeDisabled();
  await review.getByRole('radio',{name:/Control operativo/}).check();
  await review.getByRole('textbox',{name:/Cómo lo comprobaste/}).fill('Recuento en Canet');
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/verify.png'});
  await saveReference.click();
  await expect(review).toBeHidden();
  await expect(row('Stock Canet')).toContainText('Verificada · 41');
  await expect(row('Stock Canet').locator('td').first()).toContainText('40');
  assert.equal(reviewLog()[0].choice.note,'Recuento en Canet');
  assert.equal(reviewLog()[0].author,'Thalia');
  assert.equal(JSON.stringify([...records].filter(([id])=>id!==reviewKey)),before);
  await page.reload();
  await launch.click();
  await select.selectOption('SV|2606A37');
  await expect(row('Stock Canet')).toContainText('Verificada · 41');
  await modal.getByRole('checkbox').check();
  await expect(select.locator('option')).toHaveCount(2);
  await modal.getByRole('checkbox').uncheck();
  await select.selectOption('SV|2606A37');
  const [verifiedPdf] = await Promise.all([page.waitForEvent('download'),modal.getByRole('button',{name:/Descargar diferencias/}).click()]);
  if (process.env.COMPARISON_DIR) await verifiedPdf.saveAs(process.env.COMPARISON_DIR+'/verified.pdf');
  await row('Stock Canet').getByRole('button',{name:/Verificada/}).click();
  await expect(review.getByText('Recuento en Canet',{exact:true}).first()).toBeVisible();
  await review.getByRole('button',{name:'Volver a dejar pendiente'}).click();
  await expect(review).toBeHidden();
  await row('Stock Canet').getByRole('button',{name:'Difiere'}).click();
  await review.getByRole('radio',{name:/Otra cantidad/}).check();
  await review.getByRole('textbox',{name:/Cantidad comprobada/}).fill('0');
  await saveReference.click();
  await expect(row('Stock Canet')).toContainText('Verificada · 0');
  await row('Stock Canet').getByRole('button',{name:/Verificada/}).click();
  records.get(key).payload.records[0].fields[manual]='48';
  await saveReference.click();
  await expect(review.getByRole('alert')).toContainText('han cambiado');
  await review.getByRole('button',{name:'Cancelar'}).click();
  await modal.getByRole('button',{name:'Actualizar'}).click();
  await row('Stock Canet').getByRole('button',{name:'Difiere'}).click();
  await expect(review.getByText(/Las cifras cambiaron/)).toBeVisible();
  await expect(saveReference).toBeDisabled();
  await page.setViewportSize({width:390,height:844});
  await review.getByRole('radio',{name:/Control operativo/}).check();
  assert.ok(await review.evaluate(e=>e.scrollWidth<=e.clientWidth));
  if (process.env.COMPARISON_DIR) await page.screenshot({path:process.env.COMPARISON_DIR+'/review-mobile.png'});
  records.get(reviewKey).payload.entries.unshift({...reviewLog()[0],id:'another-user'});
  await saveReference.click();
  await expect(review.getByRole('alert')).toContainText('han cambiado');
  assert.equal(reviewLog()[0].id,'another-user');
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  await expect(page.getByRole('dialog')).toBeVisible();
  records.get(key).payload.records[0].fields[manual]='41';
  assert.equal(JSON.stringify([...records].filter(([id])=>id!==reviewKey)),before);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  assert.deepEqual(issues,[]);
  console.log('PASS: lot comparison, separate references, stale and concurrent edits, zero, PDF, retry and mobile');
}

async function testCanetClose(openUser) {
  const closeKey='inventory_monthly_closures_v1';
  const expected=[
    ['AV','2603A08',1094],['ENT','2603A21',2950],['ENT','2610A22',2120],['ISO','260533',4462],
    ['KL','260101',951],['RG','2504A04',2453],['SV','2602A36',887],['SV','2606A37',4740],
  ].map(([producto,lote,stock])=>({producto,lote,stock,bodega:'CANET'}));
  const other={...expected[0],stock:19,bodega:'MAS BORRAS'};
  const snapshot=(month,rows)=>({scope:'canet',id:'canet:'+month,monthKey:month,monthLabel:month,closedAt:month+'-28T15:00:00Z',
    rows,totalStock:rows.reduce((sum,r)=>sum+r.stock,0),productCount:6,lotCount:8,warehouseCount:2});
  const nov=snapshot('2026-11',[...expected.map(r=>({...r,stock:r.stock+10})),other]);
  const huarte={...snapshot('2026-11',[{...other,bodega:'HUARTE'}]),scope:'huarte',id:'huarte:2026-11'};
  const prior=snapshot('2026-12',[...expected,other]);
  put(closeKey,process.env.EXISTING_CLOSE ? [prior,nov,huarte] : [nov,huarte]);
  put('inventory_canet_lotes_v1',expected.map(row=>({...row,estado:'ABIERTO'})));
  const move=(row, id, fecha, units)=>({inventory_id:'canet',id,fecha,producto:row.producto,lote:row.lote,bodega:row.bodega,
    cantidad:Math.abs(units),cantidad_signed:units,tipo_movimiento:units>0?'entrada_bruto':'venta',afecta_stock:'SI'});
  movements.splice(0,movements.length,...expected.map((r,i)=>move(r,i+1,'2026-12-31',process.env.EXISTING_CLOSE?-100:-10)),
    move(expected[0],9,'2027-01-01',-5),move(expected[7],10,'2027-01-01',20));
  const page=await openUser('Thalia');
  const dialogs=[];
  page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.accept()});
  page.setDefaultTimeout(7500);
  await page.clock.setFixedTime(new Date('2026-12-31T12:50:00Z'));
  const load=async()=>{
    await page.goto(origin+'/inventory?view=canet');
    await page.getByText('Editar',{exact:true}).first().click();
  };
  const rows=page.getByText('Stock por producto por lote y bodega',{exact:true}).locator('xpath=ancestor::section[1]').locator('tbody tr');
  const canet=async()=>rows.evaluateAll(rs=>rs.map(r=>[...r.cells].map(c=>c.textContent.trim())).filter(c=>c[2]==='CANET')
    .map(([producto,lote,bodega,n])=>({producto,lote,bodega,stock:Number(n)})));
  const check=async wanted=>expect.poll(canet,{timeout:8500}).toEqual(wanted);
  const close=()=>records.get(closeKey).payload.find(s=>s.id==='canet:2026-12');
  await load();
  await check(expected);
  await expect(rows).toHaveCount(9);
  if (!await page.getByPlaceholder('Escribe bodega...').isVisible()) await page.getByRole('button',{name:'Filtros',exact:true}).click();
  await page.getByPlaceholder('Escribe bodega...').fill('CANET');
  await expect(rows).toHaveCount(8);
  await page.getByRole('button',{name:'Guardar cierre',exact:true}).click();
  await expect.poll(()=>close()?.closedAt).toContain('2026-12-31');
  assert.equal(close().totalStock,19676);
  assert.deepEqual(close().rows.filter(r=>r.bodega==='CANET'),expected);
  assert.ok(close().rows.some(r=>r.bodega===other.bodega && r.stock===19));
  assert.deepEqual(records.get(closeKey).payload.find(r=>r.scope==='huarte'),huarte);
  await check(expected);
  await load();
  await check(expected);
  const frozen=JSON.stringify(close());
  // Neither a correction to an included sale nor old stock of a missing lot can change the opening.
  movements[0].cantidad_signed=-800;
  movements.push(move({...expected[0],lote:'A99'},12,'2026-11-15',12345));
  await load();
  await check(expected);
  await page.locator('select').filter({has:page.locator('option[value="all"]')}).first().selectOption('all');
  await check(expected);
  movements.push(move(expected[0],11,'2026-12-31',-2));
  await check(expected.map((r,i)=>i===0?{...r,stock:1092}:r));
  await page.clock.setFixedTime(new Date('2027-01-01T10:00:00Z'));
  await load();
  await check(expected.map((r,i)=>({...r,stock:i===0?1087:i===7?4760:r.stock})));
  await page.goto(origin+'/inventory?view=general');
  await expect(page.getByRole('button',{name:/Canet Stock operativo/})).toContainText('19.689');
  assert.equal(JSON.stringify(close()),frozen);
  assert.deepEqual(issues,[]);
  console.log('PASS: 8 exact Canet balances, other warehouses, frozen snapshot, late dispatch and January',dialogs);
}

const tasks = [], notices = [];
async function testTaskReplies(openUser) {
  const [owner, member] = await Promise.all(['Thalia','Anabella'].map(openUser));
  const title = 'Comprobar lote de prueba';
  const reply = 'Recuento de prueba terminado';
  await Promise.all([owner,member].map(async page => {
    page.setDefaultTimeout(11000);
    await page.goto(origin+'/tasks');
    await expect(page.getByText('Tareas del equipo',{exact:true})).toBeVisible({timeout:15000});
  }));
  await owner.getByRole('button',{name:'Nueva tarea',exact:true}).click();
  await owner.getByPlaceholder('Ej.: Revisar inventario mensual').fill(title);
  for (const name of ['Anabella','Thalia']) await owner.locator('form label').filter({hasText:name}).click();
  await owner.getByRole('button',{name:'Crear tarea',exact:true}).click();
  await expect.poll(()=>notices.length).toBe(1);
  const id = name => constants.USERS.find(u=>u.name===name).id;
  assert.deepEqual(tasks[0].assigned_to,[id('Anabella')]);
  assert.equal(notices[0].user_id,id('Anabella'));
  await member.locator('article').filter({hasText:title}).first().getByRole('button',{name:'Abrir',exact:true}).click();
  await member.getByPlaceholder(/^Responde, aclara/).fill(reply);
  await member.getByRole('button',{name:'Enviar respuesta'}).click();
  await expect.poll(()=>notices.length).toBe(2);
  assert.equal(notices[1].user_id,id('Thalia'));
  assert.ok(notices[1].message.includes('[#12]') && notices[1].message.includes(reply));
  await expect(owner.getByText('Respuestas sin leer',{exact:true})).toBeVisible({timeout:11500});
  await owner.locator('article').filter({hasText:title}).first().getByRole('button',{name:'Abrir',exact:true}).click();
  await expect(owner.getByText(reply,{exact:true})).toBeVisible();
  await owner.getByRole('button',{name:'Marcar leído'}).first().click();
  await expect(owner.getByText('Respuestas sin leer',{exact:true})).toHaveCount(0);
  assert.deepEqual(issues,[]);
  console.log('PASS: assignment, first reply to non-assigned creator, unread until confirmed, no reload');
}

async function testCash(openUser) {
  const cash = 'facturacion_cash_movements_v1';
  const rows = [
    ['INGRESO',200,'NAVE_BUDGET'],['SALIDA',50,'NAVE_BUDGET'],['INGRESO',90,'SALES_CASH'],['SALIDA',20,'OTHER'],
  ].map(([type,amount,cashBucket],i)=>({id:'m'+i,date:'2026-12-20',concept:'Mov '+i,type,amount,cashBucket}));
  put(cash,[...rows,{...rows[0],id:'deleted',deletedAt:'2026-12-21'},{...rows[0],id:'before',date:'2026-11-05'}]);
  const page = await openUser('Anabella');
  await page.goto(origin+'/facturacion?tab=cash');
  const box = label => page.getByText(label,{exact:true}).locator('..');
  await expect(box('Efectivo actual')).toContainText('420,00',{timeout:15000});
  await expect(page.getByText('Presupuesto nave')).toHaveCount(0);
  await page.locator('label').filter({hasText:/^Mes/}).locator('select').first().selectOption('2026-12');
  await expect(box('Ingresos del periodo')).toContainText('290,00');
  await expect(box('Salidas del periodo')).toContainText('70,00');
  await expect(box('Saldo del periodo')).toContainText('220,00');
  await expect(box('Efectivo actual')).toContainText('420,00');
  await page.getByLabel('Tipo de movimiento de efectivo').selectOption('SALIDA');
  await page.getByPlaceholder('Concepto',{exact:true}).fill('Gasto de prueba');
  await page.getByPlaceholder('Importe',{exact:true}).fill('10');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect.poll(()=>records.get(cash).payload.length).toBe(7);
  assert.equal(records.get(cash).payload.find(row=>row.id==='m0').cashBucket,'NAVE_BUDGET');
  await expect(box('Efectivo actual')).toContainText('410,00');
  assert.deepEqual(issues,[]);
  console.log('PASS: cash across categories, month filter, deleted entry, new expense and legacy data');
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const pages = [];
    async function openUser(name) {
      const person = constants.USERS.find(user => user.name === name);
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
      const exp = process.env.TEST_CANET_CLOSE ? 1900000000 : Math.floor(Date.now() / 1000) + 3600;
      const user = { id: person.id, email: person.email, role: 'authenticated', aud: 'authenticated', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString() };
      const token = [{ alg: 'HS256', typ: 'JWT' }, { sub: user.id, exp, role: 'authenticated' }, 'fixture'].map(x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')).join('.');
      await context.addInitScript(({ key, session }) => localStorage.setItem(key, JSON.stringify(session)), { key: `sb-${host.split('.')[0]}-auth-token`, session: { access_token: token, refresh_token: 'fixture', expires_at: exp, expires_in: 3600, token_type: 'bearer', user } });
      await context.routeWebSocket('**/*', ws =>
        process.env.TEST_LIVE_REVIEWS && name === 'Itzi' ? reviewSocket(ws) : ws.close());
      await context.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === origin) return route.continue();
        if (url.hostname !== host) return route.abort();
        const send = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (url.pathname === '/auth/v1/user') return send(user);
        if (url.pathname === '/rest/v1/todos') {
          if (request.method()==='POST') {
            tasks.push({...request.postDataJSON(),id:12});
            return send(tasks[0]);
          }
          if (request.method()==='PATCH') {
            assert.equal(url.searchParams.get('comments->'+tasks[0].comments.length),'is.null');
            Object.assign(tasks[0],request.postDataJSON());
            return send(request.headers().accept?.includes('object+json') ? tasks[0] : [tasks[0]]);
          }
          return send(url.searchParams.has('id') ? tasks[0] : tasks);
        }
        if (url.pathname === '/rest/v1/notifications') {
          if (request.method()==='POST') {
            notices.push({...request.postDataJSON(),id:notices.length+1});
            return send([]);
          }
          return send(notices.filter(n=>'eq.'+n.user_id===url.searchParams.get('user_id') && !url.searchParams.has('message')));
        }
        if (url.pathname === '/rest/v1/inventory_movements') {
          if (!['GET','HEAD'].includes(request.method())) issues.push('Unexpected movement write: ' + request.method());
          const rows = movements.filter(m => 'eq.'+m.inventory_id === url.searchParams.get('inventory_id'));
          if (url.searchParams.get('select')==='id,updated_at') return send(rows.slice(-1));
          return send(rows);
        }
        if (url.pathname !== '/rest/v1/shared_json_state') return send([]);
        const method = request.method(), body = method === 'GET' ? null : request.postDataJSON();
        const id = url.searchParams.get('key')?.replace(/^eq\./, '') || body?.key;
        if (method === 'GET' && id?.startsWith('in.(')) {
          assert.equal(url.searchParams.get('select'),'key,updated_at');
          const keys = id.slice(4,-1).split(',');
          return send(keys.filter(k=>records.has(k)).map(k=>({key:k, updated_at:records.get(k).updated_at})));
        }
        if (method === 'GET' && id?.startsWith('like.history-v2:')) {
          const slots = [...records.values()].filter(r => r.key.startsWith('history-v2:' + key + ':'));
          if (url.searchParams.get('select') === 'key,payload') return send(slots.reverse().slice(0,8));
          return send(slots.map(r => ({key:r.key,updated_at:r.updated_at,version:r.payload.id})));
        }
        if (method === 'GET' && id === 'shared_json_state_history:' + key) {
          legacyRead = true;
          if (!url.searchParams.get('select')?.startsWith('s0:payload->snapshots->0')) issues.push('Full history read');
          return send({s0:null});
        }
        if (id === key && method === 'GET' && blockInitialRead && name === 'Thalia') return send({message:'Offline'},503);
        if (id === key && ((offlineWriter && name === 'Esteban' && method === 'PATCH') ||
            (skipControlReads && name === 'Itzi' && method === 'GET'))) return send({message:'Offline'}, 503);
        if (id === key && fail) return send({message:'Offline'}, 503);
        if (method === 'GET') return send(records.get(id) || null);
        // Force two writes based on the exact same version, regardless of browser speed.
        if (id === key && collide) {
          if (!releaseWrite) await new Promise(resolve => { releaseWrite = resolve; });
          else { collide = false; releaseWrite(); }
        }
        if (id === key && raceCorrection && method === 'PATCH') {
          raceCorrection = false;
          const concurrent = records.get(key).payload;
          concurrent.records[0].fields.observaciones = 'Aporte concurrente';
          put(key, concurrent);
        }
        if (method === 'PATCH' && url.searchParams.get('updated_at') !== 'eq.'+records.get(id)?.updated_at) {
          races++;
          return send([]);
        }
        if (method === 'POST' && records.has(id) && !url.searchParams.has('on_conflict')) return send({ code: '23505' }, 409);
        put(id, body.payload);
        if (id === key) for (const notify of reviewSubscribers) notify(records.get(key));
        return send([{key:id,updated_at:records.get(id).updated_at}]);
      });
      const page = await context.newPage();
      page.on('pageerror', error => issues.push(error.message));
      return page;
    }
    if (process.env.TEST_CANET_CLOSE) return await testCanetClose(openUser);
    if (process.env.TEST_TASK_REPLIES) return await testTaskReplies(openUser);
    if (process.env.TEST_CASH) return await testCash(openUser);
    if (process.env.TEST_STOCK_CUTOFF) return await testStockCutoff(openUser);
    if (process.env.TEST_STOCK_FILTERS) return await testStockFilters(openUser);
    if (process.env.TEST_DAMAGE) return await testAssemblyDamage(openUser);
    if (process.env.TEST_REVIEWS) return await testParticipantReviews(openUser);
    if (process.env.TEST_CORRECTIONS) return await testCorrections(openUser);
    if (process.env.TEST_COMPARISON) return await testComparison(openUser);
    if (process.env.TEST_REPORTS) return await testReports(openUser);
    if (!process.env.TEST_LIVE_REVIEWS) await testService(openUser);
    put('inventory_monthly_closures_v1', [{scope:'canet',monthKey:'2026-11',rows:[
      {producto:'AV',lote:'A07',bodega:'CANET',stock:122}, {producto:'SV',lote:'A37',bodega:'CANET',stock:108},
    ]}]);
    if (process.env.TEST_LIVE_REVIEWS) return await testLiveReviews(openUser);
    for (const name of ['Esteban', 'Heidy']) {
      const page = await openUser(name);
      pages.push(page);
      await page.goto(urlFor(2026, 12));
      await expect(page.getByText('Indicadores del mes', {exact:true})).toBeVisible({timeout:15000});
      await expect(page.getByText('Campos de control', {exact:true})).toHaveCount(0);
      await expect(page.getByText('Cupones activos hoy (1)')).toBeVisible();
      await expect(page.getByLabel('Producto a impulsar')).toHaveValue('AV');
      await expect(page.getByText('12 ud.', {exact:true})).toBeVisible();
      await expect(page.getByText('2 ud.', {exact:true})).toBeVisible();
    }
    const [a,b] = pages;
    if (process.env.MARKETING_PREVIEW) {
      await a.getByText('Indicadores del mes', {exact:true}).locator('..').screenshot({path:'/tmp/operational-marketing.png'});
      await a.getByText(/Plan de marketing para/).locator('..').screenshot({path:'/tmp/operational-plan.png'});
    }
    await a.setViewportSize({width:390,height:844});
    const mobilePanel = a.getByText('Indicadores del mes', {exact:true}).locator('..');
    await expect.poll(async () => {
      const box = await mobilePanel.boundingBox();
      return box.x + box.width;
    }).toBeLessThanOrEqual(390);
    await expect.poll(() => mobilePanel.locator('table').evaluate(table => table.scrollWidth <= table.parentElement.clientWidth)).toBe(true);
    if (process.env.MARKETING_PREVIEW) await mobilePanel.screenshot({path:'/tmp/operational-mobile.png'});
    await a.setViewportSize({width:1440,height:1000});
    const target = page => page.getByLabel('Objetivo de ventas (ud.)');
    const action = page => page.getByLabel(/Qué acción probaremos/);
    await action(b).fill('Correo a clientes');
    await target(a).fill('8');
    await a.getByLabel('Cupón para la campaña').selectOption('one');
    await save(a);
    await confirmed(a);
    await expect(target(b)).toHaveValue('8', {timeout:6000});
    await expect(action(b)).toHaveValue('Correo a clientes');
    await save(b);
    await confirmed(b);
    await expect(action(a)).toHaveValue('Correo a clientes', {timeout:6000});
    await target(a).fill('9');
    await action(b).fill('Correo y redes');
    collide = true;
    await Promise.all([save(a), save(b)]);
    await Promise.all([confirmed(a), confirmed(b)]);
    assert.equal(fields().marketingTarget, '9');
    assert.equal(fields().marketingAction, 'Correo y redes');
    assert.equal(fields().marketingCouponName, 'ENERO · Fidelidad');
    assert.ok(races > 0);
    await b.reload();
    await expect(target(b)).toHaveValue('9');
    await expect(action(b)).toHaveValue('Correo y redes');
    fail = true;
    await action(b).fill('Solo redes');
    await save(b);
    await expect(b.getByText(/No se pudo confirmar el guardado/)).toBeVisible({timeout:15000});
    assert.equal(fields().marketingAction, 'Correo y redes');
    fail = false;
    await b.getByRole('button', { name: 'Reintentar guardado' }).click();
    await confirmed(b);
    assert.equal(fields().marketingAction, 'Solo redes');
    await a.goto(urlFor(2027, 1));
    await expect(a.getByText(/Resultado del plan de diciembre de 2026 · Aviro Vital/)).toBeVisible();
    await expect(a.getByText(/2 ud. el mes anterior → 9 ud. este mes/)).toBeVisible();
    await expect(a.getByText(/Objetivo de 9 ud. · Alcanzado/)).toBeVisible();
    await a.getByLabel(/^Decisión/).selectOption('Repetir');
    await save(a);
    await confirmed(a);
    await b.goto(urlFor(2027, 1));
    await expect(b.getByLabel(/^Decisión/)).toHaveValue('Repetir');
    // A pre-versioning record in another section should retain both manual overrides.
    const salesUrl = urlFor(2026,12).replace('sistemas_analytics','ventas_salidas');
    await Promise.all(pages.map(page => page.goto(salesUrl)));
    const note = page => page.getByPlaceholder(/^Notas, explicación/);
    const sold = page => page.getByLabel(/^Ventas del mes en Lunaris/);
    const transfers = page => page.getByLabel(/^Traspasos y envíos del mes en Lunaris/);
    for (const page of pages) await expect(note(page)).toHaveValue('Texto anterior');
    await sold(a).fill('16');
    await transfers(b).fill('11');
    await note(a).fill('');
    releaseWrite = undefined;
    collide = true;
    await Promise.all([save(a), save(b)]);
    await Promise.all([confirmed(a), confirmed(b)]);
    await b.reload();
    await expect(sold(b)).toHaveValue('16');
    await expect(transfers(b)).toHaveValue('11');
    await expect(note(b)).toHaveValue('');
    await expect(b.getByLabel(/^Ventas del mes en Zoho/)).toHaveValue('4');
    assert.equal(fields().marketingAction, 'Solo redes');
    assert.deepEqual(issues, []);
    console.log('PASS: monthly sales, stock, coupons, two users, competing saves, offline retry, reload and January evaluation');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
