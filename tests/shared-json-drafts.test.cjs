const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const exportsForTest = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/sharedJsonDrafts.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(exportsForTest);
const { readSharedJsonDrafts: read, writeSharedJsonDraft: write, acknowledgeSharedJsonDrafts: acknowledge } = exportsForTest;
function storage() {
  const entries = new Map();
  return { get length() { return entries.size; }, key: i => [...entries.keys()][i] || null, getItem: k => entries.get(k) ?? null, setItem: (k,v) => entries.set(k,v), removeItem: k => entries.delete(k) };
}
test('another tab replacing the read cache cannot erase a pending edit', () => {
  const db = storage();
  write(db, 'inventory', 'anabella', 1, { notes: 'Counted 17' });
  db.setItem('shared_json_state_cache:inventory', JSON.stringify({ notes: '' }));
  assert.equal(read(db, 'inventory')[0].payload.notes, 'Counted 17');
});
test('acknowledging an old save cannot clear a newer edit from the same editor', () => {
  const db = storage();
  const old = write(db, 'inventory', 'anabella', 1, { notes: 'First' });
  write(db, 'inventory', 'anabella', 2, { notes: 'Last' });
  acknowledge(db, [old]);
  assert.equal(read(db, 'inventory')[0].payload.notes, 'Last');
});
test('a successful save only clears drafts included in that request', () => {
  const db = storage();
  write(db, 'inventory', 'anabella', 1, { physical: 17 });
  const captured = read(db, 'inventory');
  write(db, 'inventory', 'itzi', 1, { zoho: 18 });
  acknowledge(db, captured);
  assert.deepEqual(read(db, 'inventory').map(d=>d.payload), [{ zoho: 18 }]);
});
test('drafts are scoped by exact key and all acknowledged copies are removed', () => {
  const db = storage();
  write(db, 'inventory', 'a', 1, { notes: 'a' });
  write(db, 'inventory:history', 'b', 1, { notes: 'b' });
  acknowledge(db, read(db, 'inventory'));
  assert.equal(read(db, 'inventory').length, 0);
  assert.equal(read(db, 'inventory:history').length, 1);
});
test('unavailable or full storage reports failure without discarding prior drafts', () => {
  assert.equal(write(undefined, 'inventory', 'a', 1, {}), undefined);
  assert.deepEqual(read(undefined, 'inventory'), []);
  assert.equal(write({ setItem() { throw new Error('quota'); } }, 'inventory', 'a', 1, {}), undefined);
});
