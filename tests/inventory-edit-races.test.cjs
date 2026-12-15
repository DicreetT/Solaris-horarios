const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');
const source = path => process.env.INVENTORY_SOURCE_REV
  ? execFileSync('git', ['show', `${process.env.INVENTORY_SOURCE_REV}:${path}`], { encoding: 'utf8' })
  : fs.readFileSync(path, 'utf8');
function load(path, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(source(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('exports', 'require', code)(exports, name => imports[name] || {});
  return exports;
}
const { stampInventoryDailyChanges: stamp, mergeInventoryDailyStates: merge } = load('src/utils/inventoryDailyMerge.ts');
const react = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: 'fragment', useMemo: fn => fn() };
function component(name) {
  const parsed = ts.createSourceFile('page.tsx', source('src/pages/InventoryDailyEventsPage.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const node = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === name);
  const code = ts.transpileModule(node.getText(parsed), { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 } }).outputText;
  return new Function('React', 'Plus', 'Trash2', 'uid', 'stockLookupKey', 'cleanText', 'window', 'toNumber', 'classNames', 'diffClass', 'formatDiff', code + `; return ${name};`)(react, 'plus', 'trash', () => 'new-row', row => `${row.producto}|${row.lote}|${row.bodega}`, x => String(x || '').trim(), { confirm: () => true }, value => Number(value || 0), (...values) => values.filter(Boolean).join(' '), () => '', value => String(value ?? ''));
}
function flatten(node) {
  return !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(flatten) : [node, ...node.children.flatMap(flatten)];
}
function fixture(table) {
  let current = { reports: [{ id: 'report', dateKey: '2026-12-15', createdAt: '2026-12-15T08:00:00Z', updatedAt: '2026-12-15T08:00:00Z', manualTables: { [table]: [{ id: 'existing', producto: 'ENT', lote: 'A08', cantidad: '1', cliente: '', destino: '', physical: '', zoho: '' }] } }] };
  const hook = load('src/hooks/useInventoryDailyEvents.ts', {
    react, '../constants': { USERS: [] }, '../utils/inventoryDailyMerge': { stampInventoryDailyChanges: stamp, mergeInventoryDailyStates: merge },
    './useInventoryMovementsDB': { useInventoryMovementsDB: () => [[]] },
    './useSharedJsonState': { useSharedJsonState: (key, fallback) => key === 'daily_inventory_control_events_v1' ? [current, update => { current = update(current); }, false, {}] : [fallback] },
  }).useInventoryDailyEvents('fixture-user');
  const tree = component(table === 'stock' ? 'StockControlTable' : 'SimpleTable')({
    rows: current.reports[0].manualTables[table], title: 'Ventas', empty: '', addLabel: 'Fila', lunarisStockLookup: new Map(),
    onChange: update => hook.updateManualTable('2026-12-15', table, update),
  });
  const remote = structuredClone(current);
  remote.reports[0].updatedAt = '2026-12-15T09:00:00Z';
  remote.reports[0].manualTables[table][0].cliente = 'Cliente guardado por otra persona';
  remote.reports[0].manualTables[table][0].physical = '1720';
  remote.reports[0].manualTables[table].push({ id: 'a22', producto: 'ENT', lote: '2610A22', cliente: 'Venta A22', cantidad: '2' });
  current = stamp(current, remote); // Realtime arrives before the already-rendered handler runs.
  return { elements: flatten(tree), get: () => current, remote: structuredClone(current) };
}
for (const table of ['shipments', 'stock']) {
  test(`${table}: editing an older rendered row preserves the new A22 row and another user's customer/count`, () => {
    const f = fixture(table);
    const inputs = f.elements.filter(el => el.type === 'input');
    const input = table === 'stock' ? inputs[5] : inputs.find(el => el.props.placeholder === 'Cantidad');
    assert.ok(input, 'fixture input exists');
    input.props.onChange({ target: { value: '3' } });
    const persisted = merge(f.remote, f.get()).reports[0].manualTables[table];
    assert.ok(persisted.some(row => row.id === 'a22'), 'A22 must not be interpreted as a deleted row');
    const row = persisted.find(row => row.id === 'existing');
    assert.equal(row.cliente, 'Cliente guardado por otra persona');
    assert.equal(row.physical, '1720');
    assert.equal(row[table === 'stock' ? 'zoho' : 'cantidad'], '3');
  });
  test(`${table}: adding or removing from an older render preserves unrelated newly received rows`, () => {
    for (const action of ['add', 'remove']) {
      const f = fixture(table);
      const buttons = f.elements.filter(el => el.type === 'button');
      buttons[action === 'add' ? 0 : buttons.length - 1].props.onClick();
      const persisted = merge(f.remote, f.get()).reports[0].manualTables[table];
      assert.ok(persisted.some(row => row.id === 'a22'), `${action} must keep A22`);
      if (action === 'remove') assert.ok(!persisted.some(row => row.id === 'existing'));
    }
  });
}
