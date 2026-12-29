const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
function load(file, imports = {}) {
  const exports = {};
  new Function('exports', 'require', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(exports, name => imports[name] || {});
  return exports;
}
const { stampInventoryDailyChanges: stamp, mergeInventoryDailyStates: merge } = load('src/utils/inventoryDailyMerge.ts');
const { persistSharedJsonWithCas: persist } = load('src/utils/sharedJsonConcurrency.ts');
const state = () => ({ reports: [{ id: 'day1', dateKey: '2026-11-05', createdAt: '2026-11-05T08:00:00Z', updatedAt: '2026-11-05T08:00:00Z', notes: '', manualTables: { stock: [{ id: 'row1', producto: 'SV', physical: '', zoho: '' }], support: [{id:'support1', concepto:'Preparar pedido', detalle:'Dos cajas', responsable:'Fer'}] }, reviews: {} }] });
function edit(base, hour, fn) {
  const next = structuredClone(base); fn(next.reports[0]); next.reports[0].updatedAt = `2026-11-05T${hour}:00:00Z`;
  return stamp(base, next);
}
test('a later review from a stale tab preserves physical counts and notes', () => {
 const base=state(); const a=edit(base,'09',r=>{r.manualTables.stock[0].physical='25';r.notes='Contado por Anabella'});
 const b=edit(base,'10',r=>{r.reviews.itzi={status:'conforme'}});
 const result=merge(a,b).reports[0]; assert.equal(result.manualTables.stock[0].physical,'25');assert.equal(result.notes,'Contado por Anabella');assert.equal(result.reviews.itzi.status,'conforme');
});
test('independent physical and Zoho edits on the same row survive repeated merges',()=>{
 const base=state(),a=edit(base,'09',r=>r.manualTables.stock[0].physical='25'),b=edit(base,'10',r=>r.manualTables.stock[0].zoho='24');
 const result=merge(merge(a,b),base);assert.equal(result.reports[0].manualTables.stock[0].physical,'25');assert.equal(result.reports[0].manualTables.stock[0].zoho,'24');
 assert.deepEqual(merge(a,b),merge(b,a));
});
test('row deletion stays deleted; explicit clears and unrelated rows are preserved',()=>{
 const base=state();base.reports[0].notes='Old note';
 const deleted=edit(base,'10',r=>{r.manualTables.stock=[];r.notes=''});
 const other=edit(base,'09',r=>r.manualTables.stock.push({id:'row2',producto:'ENT'}));
 const result=merge(deleted,other).reports[0];assert.deepEqual(result.manualTables.stock.map(r=>r.id),['row2']);assert.equal(result.notes,'');
});
test('legacy support fields and other days survive a new editor save',()=>{
 const base=state();base.reports.push({...structuredClone(base.reports[0]),id:'day2',dateKey:'2026-11-04'});
 const next=edit(base,'10',r=>r.notes='New note');const result=merge(base,next);assert.equal(result.reports.length,2);assert.equal(result.reports[0].manualTables.support[0].detalle,'Dos cajas');
});
test('deleting or replacing a report honors report tombstones',()=>{
 const base=state(),fresh=state();fresh.reports[0].id='fresh';fresh.deletedReportIds=['day1'];assert.equal(merge(base,fresh).reports[0].id,'fresh');assert.equal(merge(base,{reports:[],deletedReportIds:['day1']}).reports.length,0);
});
function database(initial, onUpdate) {
 let row=initial?{payload:structuredClone(initial),updated_at:'1'}:null;let revision=1;let writes=0;
 const client={from(){let op='read',data,expected;const q={select(){return q},eq(k,v){if(k==='updated_at')expected=v;return q},maybeSingle(){return Promise.resolve({data:structuredClone(row),error:null})},update(v){op='update';data=v;return q},insert(v){op='insert';data=v;return q},then(resolve){if(onUpdate)onUpdate({get:()=>row,set:v=>{row={payload:v,updated_at:String(++revision)}}}); if(op==='insert'&&row)return Promise.resolve({error:{code:'23505'}}).then(resolve);if(op==='update'&&row.updated_at!==expected)return Promise.resolve({data:[],error:null}).then(resolve);row={payload:structuredClone(data.payload),updated_at:String(++revision)};writes++;return Promise.resolve({data:[{key:data.key}],error:null}).then(resolve)}};return q}};
 return {client,get:()=>row.payload,writes:()=>writes};
}
test('a concurrent write between read and update retries without erasing either edit',async()=>{
 const base=state(),a=edit(base,'09',r=>r.notes='Anabella'),b=edit(base,'10',r=>r.manualTables.stock[0].zoho='12');let raced=false;
 const db=database(base,io=>{if(!raced){raced=true;io.set(a)}});await persist(db.client,'daily',b,merge);assert.equal(db.get().reports[0].notes,'Anabella');assert.equal(db.get().reports[0].manualTables.stock[0].zoho,'12');assert.equal(db.writes(),1);
});
test('failed merge reads never write a local snapshot over the server',async()=>{
 let writes=0;const client={from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({error:new Error('offline')}),update(){writes++}})};
 await assert.rejects(persist(client,'daily',state(),merge),/offline/);assert.equal(writes,0);
});
test('first save inserts a missing record',async()=>{const db=database(null);await persist(db.client,'daily',state(),merge);assert.equal(db.get().reports[0].id,'day1')});

test("both inventory editors preserve each other's row fields and version metadata", () => {
 const { normalizeInventoryDailyState: normalize } = load('src/hooks/useInventoryDailyEvents.ts', {'../constants':{USERS:[]}});
 const source=fs.readFileSync('src/pages/Dashboard.tsx','utf8');
 const normalizers=source.slice(source.indexOf('const newManualRowId'),source.indexOf('function Dashboard()'));
 const compiled=ts.transpileModule(normalizers, {compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
 const dashboard=new Function('clean','uid','normalizeAttachmentsList', compiled+'; return normalizeDailyInventoryControlState;')(x=>String(x??'').trim(),()=> 'generated',x=>x||[]);
 const base=edit(state(),'09',r=>{r.notes='Anabella';r.manualTables.clients=[{id:'client1',cliente:'Cliente',pedidos:'2',productos:'SV'}];r.manualTables.shipments=[{id:'row_new',producto:'',observacion:'Nota desde calendario'}]});
 for(const normalized of [normalize(dashboard(base)),dashboard(normalize(base))]) {
  const r=normalized.reports[0];assert.equal(r.manualTables.support[0].detalle,'Dos cajas');assert.equal(r.manualTables.clients[0].pedidos,'2');assert.equal(r.manualTables.shipments[0].observacion,'Nota desde calendario');assert.deepEqual(r._fieldVersions,base.reports[0]._fieldVersions);
 }
});
test('restoring an older copy stamps the restored fields as a new edit',()=>{
 const old=state(),current=edit(old,'10',r=>r.manualTables.stock[0].physical='30');
 const restored=stamp(current,{reports:[{...old.reports[0],updatedAt:'2026-11-05T11:00:00Z'}]});
 assert.equal(merge(current,restored).reports[0].manualTables.stock[0].physical,'');
});
test('persistent write contention returns an error without an unconditional overwrite',async()=>{
 const db=database(state(),io=>io.set(io.get().payload));
 await assert.rejects(persist(db.client,'daily',state(),merge),/Otro usuario/);assert.equal(db.writes(),0);
});

test('a more recent edit survives an older row deletion',()=>{
 const base=state(),deleted=edit(base,'09',r=>r.manualTables.stock=[]),edited=edit(base,'10',r=>r.manualTables.stock[0].physical='17');
 assert.equal(merge(deleted,edited).reports[0].manualTables.stock[0].physical,'17');
});
test('same-millisecond edits keep the last local edit, including clearing a cell',()=>{
 const first=edit(state(),'10',r=>r.manualTables.stock[0].physical='9');
 const second=edit(first,'10',r=>r.manualTables.stock[0].physical='');
 assert.equal(merge(first,second).reports[0].manualTables.stock[0].physical,'');
});

test('normalization preserves spaces and line breaks while editing either inventory screen', () => {
 const { normalizeInventoryDailyState: normalize } = load('src/hooks/useInventoryDailyEvents.ts', {'../constants':{USERS:[]}});
 const source=fs.readFileSync('src/pages/Dashboard.tsx','utf8');
 const normalizers=source.slice(source.indexOf('const newManualRowId'),source.indexOf('function Dashboard()'));
 const dashboard=new Function('clean','uid','normalizeAttachmentsList',ts.transpileModule(normalizers,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText+'; return normalizeDailyInventoryControlState;')(x=>String(x??'').trim(),()=> 'generated',x=>x||[]);
 const base=state();base.reports[0].notes='Incidencia pendiente \n';base.reports[0].manualTables.stock[0].observation='Revisar lote ';base.reports[0].reviews.heidy={status:'issue',comment:'Faltan seis unidades \n'};
 for(const normalized of [normalize(dashboard(base)),dashboard(normalize(base))]){
  assert.equal(normalized.reports[0].notes,'Incidencia pendiente \n');
  assert.equal(normalized.reports[0].manualTables.stock[0].observation,'Revisar lote ');
  assert.equal(normalized.reports[0].reviews.heidy.comment,'Faltan seis unidades \n');
 }
});

test('a callback from an older render patches the latest row and review without replacing remote fields',()=>{
 let current=state();
 const hook=load('src/hooks/useInventoryDailyEvents.ts',{
  react:{useMemo:fn=>fn()},'../constants':{USERS:[]},
  '../utils/inventoryDailyMerge':{stampInventoryDailyChanges:stamp,mergeInventoryDailyStates:merge},
  './useInventoryMovementsDB':{useInventoryMovementsDB:()=>[[]]},
  './useSharedJsonState':{useSharedJsonState:(key,fallback)=>key==='daily_inventory_control_events_v1'?[current,update=>{current=update(current)},false,{}]:[fallback]},
 });
 const editor=hook.useInventoryDailyEvents('heidy');
 current=edit(current,'10',r=>{r.manualTables.stock[0].physical='1185';r.reviews.heidy={status:'issue',comment:'Revisar'};});
 editor.updateManualTable('2026-11-05','stock',rows=>rows.map(row=>({...row,zoho:'1184'})));
 editor.updateReview('2026-11-05','heidy',{comment:'Falta una unidad'});
 assert.equal(current.reports[0].manualTables.stock[0].physical,'1185');
 assert.equal(current.reports[0].manualTables.stock[0].zoho,'1184');
 assert.equal(current.reports[0].reviews.heidy.status,'issue');
 assert.equal(current.reports[0].reviews.heidy.comment,'Falta una unidad');
});

test('calendar editor respects intentional empty fields and deleted tables instead of restoring legacy aliases',()=>{
 const source=fs.readFileSync('src/pages/Dashboard.tsx','utf8');
 const normalizers=source.slice(source.indexOf('const newManualRowId'),source.indexOf('function Dashboard()'));
 const normalize=new Function('clean','uid','normalizeAttachmentsList',ts.transpileModule(normalizers,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText+'; return normalizeDailyInventoryControlState;')(x=>String(x??'').trim(),()=> 'generated',x=>x||[]);
 const base=state();const report=base.reports[0];
 report.manualTables.support=[{id:'s',concepto:'',producto:'old',detalle:'',observation:'old',responsable:'',cliente:'old'}];
 report.manualTables.stock=[];report.manualSections={stock:'Old stock row',shipments:'New line \n'};
 const result=normalize(base).reports[0];
 assert.equal(result.manualTables.support[0].concepto,'');assert.equal(result.manualTables.support[0].detalle,'');assert.equal(result.manualTables.support[0].responsable,'');
 assert.deepEqual(result.manualTables.stock,[]);
 assert.equal(result.manualSections.shipments,'New line \n');
});

test('the most recent edit of the same cell survives a delayed older save and reload', () => {
 const base=state();
 const old=edit(base,'09',r=>{r.manualTables.stock[0].zoho='113';r.notes='Nota anterior'});
 const newer=edit(base,'10',r=>{r.manualTables.stock[0].zoho='114'});
 for (const saved of [merge(old,newer),merge(newer,old)]) {
  const reloaded=merge(JSON.parse(JSON.stringify(saved)),old).reports[0];
  assert.equal(reloaded.manualTables.stock[0].zoho,'114');
  assert.equal(reloaded.notes,'Nota anterior');
 }
});

test('traceability retains independent lot edits and a corrected damage alongside another incident', () => {
 const {stampInventoryFields,mergeInventoryFields}=load('src/utils/inventoryDailyMerge.ts');
 const base={_fieldVersionBase:'2026-11-05T07:00:00Z',lots:[{id:'a37',albaranNumber:'',processNotes:''}],
   products:[{id:'sv',tags:[{id:'viales',documents:[{id:'doc',damageHistory:[{id:'first',quantity:15,kind:'origen'}]}]}]}]};
 const history=s=>s.products[0].tags[0].documents[0].damageHistory;
 const a=structuredClone(base), b=structuredClone(base);
 a.lots[0].albaranNumber='F100';
 history(a)[0].quantity=14;
 b.lots[0].processNotes='Revisado';
 history(b).push({id:'second',quantity:2,kind:'envio'});
 const first=stampInventoryFields(base,a), second=stampInventoryFields(base,b);
 for(const saved of [mergeInventoryFields(first,second),mergeInventoryFields(second,first)]){
  const read=mergeInventoryFields(JSON.parse(JSON.stringify(saved)),base);
  assert.deepEqual(read.lots[0],{id:'a37',albaranNumber:'F100',processNotes:'Revisado'});
  assert.deepEqual(history(read),[{id:'first',quantity:14,kind:'origen'},{id:'second',quantity:2,kind:'envio'}]);
 }
});
