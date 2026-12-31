const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const api = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/utils/sharedJsonHistorySlots.ts','utf8'), {
  compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020}
}).outputText)(api);

function database() {
  let sequence = 0;
  const rows = new Map();
  const client = {
    from(table) {
      assert.equal(table, 'shared_json_state');
      let next, insert, revision, projection;
      const builder = {
        select(s) { projection = s; return builder; },
        like() { return builder; },
        order() { return builder; },
        insert(row) { next = row; insert = true; return builder; },
        update(row) { next = row; return builder; },
        eq(key, value) { if (key === 'updated_at') revision = value; return builder; },
        async abortSignal(signal) {
          signal.throwIfAborted();
          if (!next) {
            assert.equal(projection, 'key,updated_at,version:payload->>id');
            return { data: [...rows.values()].sort((a,b)=>a.updated_at-b.updated_at)
              .map(({key,updated_at,payload}) => ({key,updated_at,version:payload.id})) };
          }
          if (insert && rows.has(next.key)) return { error:{code:'23505'} };
          if (!insert && rows.get(next.key)?.updated_at !== revision) return {data:[]};
          rows.set(next.key, {...next,updated_at:++sequence});
          return {data:[{key:next.key}]};
        },
      };
      return builder;
    }
  };
  return {
    save:id => api.saveHistorySlot(client,'control',{id,payload:{records:[id]}},3,new AbortController().signal),
    versions:() => [...rows.values()].map(row=>row.payload.id).sort()
  };
}
test('concurrent control backups use separate rows and deduplicate revisions', async () => {
  const {save,versions} = database();
  await Promise.all([save('a'),save('a'),save('b')]);
  assert.deepEqual(versions(),['a','b']);
});
test('simultaneous rotation replaces only the oldest copies without downloading the archive', async () => {
  const {save,versions} = database();
  for (const id of ['a','b','c']) await save(id);
  await Promise.all([save('d'),save('e')]);
  assert.deepEqual(versions(),['c','d','e']);
});
