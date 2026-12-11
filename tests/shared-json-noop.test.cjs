const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

// Exercise the real setter up to its persistence boundary without React or a database.
const file = ts.createSourceFile('hook.ts', fs.readFileSync('src/hooks/useSharedJsonState.ts', 'utf8'), ts.ScriptTarget.Latest, true);
let callback;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'setSharedValue') callback = node.initializer.arguments[0];
  ts.forEachChild(node, visit);
}
visit(file);
function setter(previous) {
  const exports = {};
  const js = ts.transpileModule(`exports.run=${callback.getText(file)};`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  new Function('exports', 'valueRef', 'optimisticConcurrency', 'readSharedJsonDrafts', 'browserDraftStorage', 'key', js)(
    exports, { current: previous }, true,
    () => { throw new Error('persistence-started'); }, () => null, 'fixture',
  );
  return exports.run;
}
test('functional no-op does not initiate persistence or a saving render', () => {
  const update = setter([{ id: 'one' }]);
  for (let i = 0; i < 10; i++) assert.doesNotThrow(() => update(prev => prev));
});
test('explicit retry of the same snapshot still initiates persistence', () => {
  const state = [{ id: 'one' }];
  assert.throws(() => setter(state)(state), /persistence-started/);
});
test('a functional update with changed data still initiates persistence', () => {
  assert.throws(() => setter([{ id: 'one' }])(prev => [...prev, { id: 'two' }]), /persistence-started/);
});
