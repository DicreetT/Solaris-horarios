const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const rules = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/operationalReports.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(rules);
const { mergeReports, reportIsCurrent, finalProcess, reportPeriod } = rules;
const period = { year: 2026, month: 12 };
const section = (process, generatedAt) => ({ process, generatedAt });
const a = section('inventario_stock', '2026-12-30T12:00:00Z');
const b = section('ensamblajes', '2026-12-30T13:00:00Z');
const close = section(finalProcess, '2026-12-31T14:00:00Z');
const report = part => ({ ...period, ...part, parts: [part] });
const final = { ...report(close), parts: [close, a, b] };
const records = final.parts.map(part => ({ ...period, process: part.process, updatedAt: part.generatedAt }));

test('Generar de nuevo sustituye solo esa tarjeta y ese mes, incluso con una copia antigua', () => {
  const prior = { ...report(a), month: 11 };
  const newer = report(section(a.process, '2026-12-31T16:00:00Z'));
  const r = mergeReports([prior, newer, final], [report(a), report(b)]);
  assert.equal(r.length, 4);
  assert.equal(r[0], newer);
  assert.deepEqual(mergeReports(r, [prior, report(a)]), r);
  assert.equal(final.parts[1].generatedAt, a.generatedAt);
  assert.equal(reportPeriod(2027, 1), '2027-01');
});

test('El informe final pierde vigencia si falta una sección, se modifica o se fusionan ediciones simultáneas', () => {
  assert.ok(reportIsCurrent(final, records));
  assert.ok(!reportIsCurrent(final, records.slice(1)));
  assert.ok(!reportIsCurrent(final, records.map(r => ({ ...r, month: 11 }))));
  assert.ok(!reportIsCurrent(final, records.map(r => r.process === a.process ? { ...r, reportOutdated: true } : r)));
  assert.ok(!reportIsCurrent(final, records.map(r => r.process === b.process ? { ...r, updatedAt: '2026-12-31T16:00:00Z' } : r)));
  assert.ok(reportIsCurrent(report(a), records.slice(1)));
});
