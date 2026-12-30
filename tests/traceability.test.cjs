const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const rules = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/traceability.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(rules);
const { boxFactor, canetLots, damageTotals, finishedBoxes, isArchived, linkedDocuments, lotBalance, masterLotKey, vialCount } = rules;

test('Viales enteros, presentaciones y restos de cajas', () => {
  for (const product of ['Aviro Vital', 'Regeneryum', 'KALAH', 'Khala', 'RG', 'AV', 'KL']) assert.equal(boxFactor(product, ''), 1);
  for (const product of ['Solar Vital', 'Entero Vital', 'ENT', 'Enthero', 'SV']) assert.equal(boxFactor(product), 20);
  assert.equal(boxFactor('KIT'), 0);
  assert.equal(boxFactor('ISO', 20), 1);
  assert.equal(boxFactor('AV', 20), 1);
  assert.equal(vialCount('1.800'), 1800);
  assert.equal(vialCount('4.285,00 FRASCO'), 4285);
  assert.equal(lotBalance(121543, 20, 4740, 0, 0, false).boxes, 6077);
  assert.equal(lotBalance(121543, 20, 4740, 0, 0, false).loose, 3);
});

test('Los daños se muestran como cajas equivalentes sin redondear a cajas enteras', () => {
  const { damageBoxEquivalent } = rules;
  assert.equal(damageBoxEquivalent(15, boxFactor('SV')), '0,75 cajas');
  assert.equal(damageBoxEquivalent(1, boxFactor('ENT')), '0,05 cajas');
  assert.equal(damageBoxEquivalent(20, 20), '1 caja');
  assert.equal(damageBoxEquivalent(35, 20), '1,75 cajas (1 caja + 15 viales)');
  assert.equal(damageBoxEquivalent(1001, 20), '50,05 cajas (50 cajas + 1 vial)');
  assert.equal(damageBoxEquivalent(0, 20), '0 cajas');
  for (const product of ['Aviro Vital', 'Khala', 'Regenerium']) {
    assert.equal(damageBoxEquivalent(15, boxFactor(product)), '15 cajas');
  }
  assert.equal(damageBoxEquivalent(1, 1), '1 caja');
  assert.equal(damageBoxEquivalent(1, 0), '');
  assert.equal(damageBoxEquivalent(1.5, 20), '');
});

test('El cierre usa cajas buenas y separa incidencias del envío', () => {
  assert.deepEqual(lotBalance(1000, 20, 40, 15, 20, false), {
    boxes: 50, loose: 0, goodVials: 985, goodLoose: 5, capacity: 49, potential: 9, difference: 185, usable: 39,
  });
  assert.equal(lotBalance(1000, 20, 40, 15, 20, true).potential, 0);
  assert.equal(lotBalance(1000, 1, 985, 15, 2, true).usable, 983);
  assert.equal(lotBalance(1000, 1, 985, 15, 2, true).difference, 0);
  assert.equal(lotBalance(1000, 1, 985, 15, 2, false).potential, 0);
  const movement = { afecta_stock: 'SI', tipo_movimiento: 'entrada_bruto', cantidad_signed: 25 };
  assert.equal(finishedBoxes(movement, 1), 25);
  assert.equal(finishedBoxes(movement, 20), 0);
  assert.equal(finishedBoxes({ ...movement, tipo_movimiento: 'ensamblaje_esp' }, 20), 25);
  assert.equal(finishedBoxes({ ...movement, afecta_stock: 'NO' }, 1), 0);
});

test('Los lotes históricos se unen por producto y referencia completa sin duplicar, resucitar ni adivinar', () => {
  const rows = [
    { producto: 'RG', lote: '2504A04', estado: 'AGOTADO' }, { producto: 'Regeneryum', lote: '2504A04' },
    { producto: 'ISO', lote: '260533' }, { producto: 'SV', lote: '2606A27' },
  ];
  const lots = canetLots(rows, [
    { productName: 'Regenerium', lotNumber: '2504A04', quantity: '4.285' },
    { productName: 'Isotónico', lotNumber: '2605-33' },
  ], ['SV|2606A27']);
  assert.equal(lots.size, 2);
  assert.equal(lots.get('RG|2504A04').estado, 'AGOTADO');
  assert.equal(lots.get('RG|2504A04').viales_recibidos, '4.285');
  assert.equal(lots.get('ISO|260533').viales_recibidos, '');
  assert.notEqual(masterLotKey('SV', 'A37'), masterLotKey('SV', '2606A37'));
  assert.equal(rows[0].viales_recibidos, undefined);
  assert.equal(isArchived({ archivedAt: '2026-10-12', restoredAt: '2026-10-14' }), false);
});

test('Se vinculan los documentos por lote, sin atribuir otro producto ni duplicar daños', () => {
  const documents = [
    { id: 'a', title: 'Lote 2606A37 Albaran 260459', damageHistory: [{ id: '1', quantity: 15, kind: 'origen' }] },
    { id: 'b', title: 'LOTE 2606A37', damageHistory: [{ id: '2', quantity: 2, kind: 'envio' }] },
    { id: 'c', title: 'LOTE 2606A370', damageHistory: [{ id: '3', quantity: 9, kind: 'origen' }] },
  ];
  const map = linkedDocuments([{ name: 'Solarvital', tags: [{ documents: [...documents, documents[0]] }] }]);
  assert.deepEqual(damageTotals(map.get('SV|2606A37')), { production: 15, shipping: 2 });
  assert.equal(map.has('ENT|2606A37'), false);
});

test('A37 conserva el albarán y aplica cada merma a su etapa', () => {
  const result = lotBalance(121543, 20, 4740, 15, 0, false);
  assert.deepEqual(result, {
    boxes: 6077, loose: 3, goodVials: 121528, goodLoose: 8, capacity: 6076,
    potential: 1336, difference: 26728, usable: 4740,
  });
  assert.deepEqual(lotBalance(121543, 20, 4740, 15, 15, false), { ...result, usable: 4739 });
  assert.equal(lotBalance(6, 1, 0, 7, 0, false).goodVials, 0);
});
