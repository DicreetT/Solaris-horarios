const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const service = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/operationalCustomerService.ts', 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(service);

const { incidentKey, serviceIncidents } = service;
const issue = (id, fields) => Object.fromEntries(Object.entries(fields).map(([field, value]) => [incidentKey(id, field), value]));
const december = { process: 'atencion_cliente', year: 2026, month: 12, fields: {
  ...issue('1', {description:'Precinto abierto', product:'SV', 'lot.SV':'A37', solved:'yes', proposal:'Revisar el precinto'}),
  ...issue('2', {description:'Retrasos'}),
  ...issue('3', {description:'Duda resuelta', solved:'yes'}),
  'service.Itzi.followup': 'Nota anterior',
} };

test('Only open issues and pending suggestions carry across the year without duplication', () => {
  const rows = serviceIncidents([december],2027,1,{});
  assert.equal(rows.length,2);
  assert.equal(rows[0].description, 'Retrasos');
  assert.equal(rows[1].lot,'A37');
  assert.equal(rows[1].solved,true);
  assert.equal(rows[1].needsReview,true);
  assert.equal(rows[1].opened,202612);
});

test('A later review does not modify the original close, and changing the suggestion reopens review', () => {
  const january = { process: 'atencion_cliente', year:2027, month:1, fields:{
    ...issue('1',{reviewedProposal:'Revisar el precinto'}), ...issue('2',{solved:'yes'}),
  }};
  const history = [january, december];
  assert.deepEqual(serviceIncidents(history,2027,2,{}), []);
  const updated = serviceIncidents(history,2027,1,{...january.fields, ...issue('1',{proposal:'Cambiar precinto'})});
  assert.equal(updated.find(row => row.id==='1').needsReview,true);
  assert.equal(serviceIncidents(history,2026,12,december.fields).length,3);
  assert.equal(serviceIncidents(history,2026,12,december.fields).find(row=>row.id==='2').solved,false);
});

test('An issue cannot inherit another product’s lot, and removal only applies from that month', () => {
  const fields = {...issue('1',{product:'AV'}), ...issue('2',{removed:'yes'})};
  const rows = serviceIncidents([december],2027,1,fields);
  assert.equal(rows.length,1);
  assert.equal(rows[0].product,'AV');
  assert.equal(rows[0].lot,'');
  assert.equal(serviceIncidents([december],2026,12,december.fields).length,3);
});

test('Customer shipments exclude transfers, manual entries and other periods', () => {
  const items = [{key:'a'}, {key:'b'}, {key:'c',manual:true}, {key:'d',transfer:true}, {key:'e',dateKey:'2027-01-03'}]
    .map(item => ({dateKey:'2026-12-29',...item}));
  assert.deepEqual(service.serviceShipments(items, {a:{received:true}, b:{received:false}}, 2026, 12),
    {dispatched:2, confirmed:1, pending:1});
});
