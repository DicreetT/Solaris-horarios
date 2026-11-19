const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const exportsForTest = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/laborDocuments.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(exportsForTest);
const { mergeLaborDocuments: merge, updateLaborFiles: update, getLaborProfile: profile, laborDocumentUserId: userId } = exportsForTest;
const empty = () => ({ profiles: {} });
const file = name => ({ name, url: `https://example.test/${name}`, type: 'application/pdf', size: 10 });

test('admin attachments stay with their recipient and preserve existing personal and medical documents', () => {
    let state = update(empty(), 'thalia', 'contract', [], [file('admin.pdf')]);
    state = update(state, 'itzi', 'medical', [], [file('medical.pdf')]);
    state = update(state, 'itzi', 'contract', [], [file('contract.pdf')]);
    state = update(state, 'itzi', 'payroll', [], [file('payroll.pdf'), file('receipt.pdf')]);
    assert.deepEqual(profile(state, 'thalia').contract.map(f => f.name), ['admin.pdf']);
    assert.equal(profile(state, 'itzi').medical[0].name, 'medical.pdf');
    assert.equal(profile(state, 'itzi').payroll.length, 2);
    assert.equal(profile(state, 'anabella').contract.length, 0);
});
test('concurrent uploads for different workers and the same section both survive merging', () => {
    const a = update(empty(), 'itzi', 'contract', [], [file('a.pdf')]);
    let b = update(empty(), 'itzi', 'contract', [], [file('b.pdf')]);
    b = update(b, 'anabella', 'payroll', [], [file('c.pdf')]);
    const result = merge(a, b);
    assert.equal(profile(result, 'itzi').contract.length, 2);
    assert.equal(profile(result, 'anabella').payroll.length, 1);
    assert.deepEqual(merge(a,b), merge(b,a));
});
test('an in-flight uploader preserves files added while it was uploading', () => {
    const base = update(empty(), 'itzi', 'contract', [], [file('a.pdf')]);
    const concurrent = update(base, 'itzi', 'contract', [file('a.pdf')], [file('a.pdf'), file('b.pdf')]);
    const result = update(concurrent, 'itzi', 'contract', [file('a.pdf')], [file('a.pdf'), file('c.pdf')]);
    assert.deepEqual(profile(result, 'itzi').contract.map(f=>f.name), ['a.pdf','b.pdf','c.pdf']);
});
test('removed files stay removed across stale reads without deleting concurrent uploads', () => {
    const base = update(empty(), 'itzi', 'contract', [], [file('a.pdf')]);
    const removed = update(base, 'itzi', 'contract', [file('a.pdf')], []);
    const concurrent = update(base, 'itzi', 'contract', [file('a.pdf')], [file('a.pdf'),file('b.pdf')]);
    const result = merge(merge(removed, concurrent), base);
    assert.deepEqual(profile(result, 'itzi').contract.map(f=>f.name), ['b.pdf']);
});
test('accounts with runtime UUIDs see admin documents plus legacy own documents', () => {
    const directory = [{ id: 'configured', email: 'carlos@example.test', name: 'Carlos' }];
    const actual = { ...directory[0], id: 'runtime', email: 'CARLOS@example.test' };
    const id = userId(actual, directory);
    assert.equal(id, 'configured');
    let state = update(empty(), 'configured', 'contract', [], [file('admin.pdf')]);
    state = update(state, 'runtime', 'contract', [], [file('legacy.pdf')]);
    const before = profile(state, id, actual.id).contract;
    assert.equal(before.length, 2);
    state = update(state, id, 'contract', before, [file('admin.pdf')], actual.id);
    assert.deepEqual(profile(state, id, actual.id).contract.map(f=>f.name), ['admin.pdf']);
});
