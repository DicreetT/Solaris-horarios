const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const marketing = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/operationalMarketing.ts', 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(marketing);

test('Marketing suma lotes, distingue agotados y prioriza stock sin ventas, incluidos los empates', () => {
  const summary = marketing.marketingSummary(
    [{product: 'AV', quantity: 3}, {product: 'AV', quantity: 7}, {product: 'SV', quantity: 10}],
    [{product: 'RG', quantity: 5}, {product: 'AV', quantity: 5}],
    [{product: 'KL', stock: 5}, {product: 'ENT', stock: 8}, {product: 'KL', stock: 6}],
  );
  assert.equal(summary.total, 20);
  assert.equal(summary.previousTotal, 10);
  assert.deepEqual(summary.best.map(item => item.product), ['AV', 'SV']);
  assert.deepEqual(summary.least.map(item => item.product), ['KL', 'ENT']);
  assert.equal(summary.least[0].stock, 11);
  assert.equal(summary.rows.find(row => row.product === 'RG').sold, 0);
});

test('Marketing evita porcentajes sin base y sugerencias sin stock', () => {
  assert.deepEqual(marketing.marketingSummary([], [], []).least, []);
  assert.deepEqual(marketing.marketingSummary([], [], [{product:'AV', stock:1}]).best, []);
  assert.equal(marketing.salesChange(9, 0), 'Sin base anterior');
  assert.match(marketing.salesChange(0, 7), /^-100/);
  assert.match(marketing.salesChange(15, 10), /^\+50/);
});

test('Marketing separa los cupones vigentes de los programados para el plan y respeta fechas inclusivas', () => {
  const coupons = [
    {endDate:'2026-12-29'}, {startDate:'2026-12-29'}, {deletedAt:'2026-12-10'},
    {status:'scheduled', startDate:'2027-01-31'}, {status:'finished'}, {kind:'promotion'},
    {startDate:'2027-02-01'}, {endDate:'2026-12-28'}, {status:'in_review'},
  ].map((item, id) => ({id, kind:'coupon', status:'active', ...item}));
  assert.deepEqual(marketing.availableCoupons(coupons, '2026-12-29', '2026-12-29').map(c=>c.id), [0,1]);
  assert.deepEqual(marketing.availableCoupons(coupons, '2027-01-01', '2027-01-31', true).map(c=>c.id), [1,3]);
});
