const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const rules = {};
new Function('exports', 'require', ts.transpileModule(fs.readFileSync('src/utils/inventoryDeliveries.ts','utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(rules, () => ({ toDateKey: date => date.toISOString().slice(0, 10) }));
const { collectDeliveries, movementDeliveryLookup, mergeReceipts, receiptUpdates } = rules;
const order = { id: 'a', status: 'DESPACHADO', invoiceNumber: 'F1', lines: [{movementId: 7}, {movementId: 8}] };
const [dispatch] = collectDeliveries([{ dateKey: '2026-12-28', orders: [order] }], [], []);
const received = receiptUpdates({}, [dispatch], true, 'actor', '2026-12-29T10:00:00Z');
const sale = { id: 7, tipo_movimiento: 'venta', cantidad_signed: -1, notas: 'ORDER:a|LINE:1|PART:BASE' };

test('one receipt covers the whole shipment and excludes stock entries and unrelated movements', () => {
  const status = movementDeliveryLookup(received, true);
  assert.equal(status(sale), 'Sí');
  assert.equal(status({...sale, id: 19, notas: 'ORDER:a|LINE:2|PART:KIT'}), 'Sí');
  assert.equal(status({...sale, id: 8, notas: 'notas editadas'}), 'Sí');
  assert.equal(status({...sale, id: 23, tipo_movimiento: 'traspaso'}), 'Sí');
  assert.equal(status({...sale, notas: 'ORDER:ab|LINE:1'}), 'Pendiente');
  assert.equal(status({...sale, id: 111, notas: 'Factura F1'}), '—');
  assert.equal(status({...sale, tipo_movimiento: 'ensamblaje_esp'}), '—');
  assert.equal(status({...sale, cantidad_signed: 1}), '—');
  assert.equal(movementDeliveryLookup(received, false)(sale), 'Sin confirmar');
});

test('undo survives a stale receipt and does not erase another shipment', () => {
  const undone = receiptUpdates(received, [dispatch], false, 'actor', '2026-12-29T10:01:00Z');
  const other = receiptUpdates(received, [{key:'order:b'}], true, 'another', '2026-12-29T10:02:00Z');
  for (const merged of [mergeReceipts(undone,other),mergeReceipts(other,undone)]) {
    assert.equal(movementDeliveryLookup(merged, true)(sale), 'Pendiente');
    assert.equal(merged['order:b'].received, true);
  }
});

test('repeated archive entries and queue snapshots produce one shipment with its later dispatch date', () => {
  const days = ['2026-12-27','2026-12-28'].map(dateKey=>({ dateKey,orders:[order] }));
  const items = collectDeliveries(days,[{...order,lastChangedAt:'2026-12-28T15:00:00Z'}],[]);
  assert.equal(items.length,1);
  assert.equal(items[0].dateKey,'2026-12-28');
  assert.equal(items[0].rows.length,2);
});

test('pending deliveries retain dispatch warehouse even without lines or with edited daily rows', () => {
  const orders = [
    {...order,id:'s',sourceWarehouse:'HUARTE',lines:[]},
    {...order,id:'t',sourceWarehouse:'CANET',movementType:'traspaso',transferOrigin:'MAS BORRAS',transferDestination:'HUARTE'},
    {...order,id:'u',sourceWarehouse:'CANET',lines:[{productCode:'AV'}]},
    {...order,id:'v',lines:[{productCode:'AV'}]},
  ];
  const dateKey = '2026-12-29';
  const items = collectDeliveries([{dateKey,orders}],[],[{dateKey,manualTables:{shipments:[
    {id:'u_0_AV',cliente:'corregido'}, {id:'v_0_AV',origen:'OTRA'},
  ]}}]);
  assert.deepEqual(items.map(item=>item.warehouse),['HUARTE','MAS BORRAS','CANET','OTRA']);
});
