// Start npm run dev first. Run with Playwright installed or PLAYWRIGHT_MODULE pointing to its module.
// All external requests are intercepted; this never reads or writes real inventory data.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict'); const fs=require('node:fs'); const ts=require(process.cwd()+'/node_modules/typescript');
const ex={};new Function('exports',ts.transpileModule(fs.readFileSync('src/utils/inventoryDailyMerge.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(ex);
const base=()=>({reports:[{id:'day',dateKey:'2026-11-23',createdAt:'2026-11-23T08:00:00Z',updatedAt:'2026-11-23T08:00:00Z',notes:'',manualTables:{stock:[{id:'r1',physical:''}]}}]});
const key='daily_inventory_control_events_v1';const cache='shared_json_state_cache:'+key;
const html=`<div id="root"></div><script type="module">
import React from '/node_modules/.vite/deps/react.js';
import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';const {createRoot}=ReactDOM;
import {useSharedJsonState} from '/src/hooks/useSharedJsonState.ts';
import {stampInventoryDailyChanges,mergeInventoryDailyStates} from '/src/utils/inventoryDailyMerge.ts';
function App(){const [state,set,loading,persistence]=useSharedJsonState('${key}',{reports:[]},{optimisticConcurrency:true,protectFromEmptyOverwrite:true,initializeIfMissing:false,mergeStrategy:mergeInventoryDailyStates,pollIntervalMs:3000});
window.test={state,persistence,loading,edit:(text)=>set(prev=>stampInventoryDailyChanges(prev,{...prev,reports:prev.reports.map(r=>({...r,notes:text,updatedAt:new Date().toISOString()}))}))};return React.createElement('pre',{},JSON.stringify({state,status:persistence.status,loading}));}createRoot(document.getElementById('root')).render(React.createElement(App));</script>`;
(async()=>{const browser=await chromium.launch();const context=await browser.newContext({serviceWorkers:'block'});let data=base(),rev=1,failPage=null,holdBackup=false,releaseBackup,backupStarted;
await context.routeWebSocket('**/*',ws=>ws.close());await context.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.pathname==='/__test')return route.fulfill({contentType:'text/html',body:html});if(u.hostname==='127.0.0.1')return route.continue();
const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
if(!u.pathname.startsWith('/rest/v1/'))return route.abort();const k=(u.searchParams.get('key')||'').replace(/^eq\./,'');
if(req.method()==='GET'){const row=k===key?{key,payload:structuredClone(data),updated_at:String(rev)}:null;return send(req.headers().accept?.includes('object+json')?row:(row?[row]:[]));}
if(req.method()==='PATCH'&&k===key){if(req.frame().page()===failPage)return send({message:'offline fixture'},503);if(String(rev)!==u.searchParams.get('updated_at').replace(/^eq\./,''))return send([]);data=req.postDataJSON().payload;rev++;return send([{key}]);}
if(req.method()==='POST'){if(holdBackup){holdBackup=false;backupStarted();await new Promise(resolve=>releaseBackup=resolve)}return send([])}return send([])});
async function page(){const p=await context.newPage();p.on('pageerror',e=>console.log('PAGE ERROR',e.message));await p.clock.install();await p.goto('http://127.0.0.1:5173/__test');await p.waitForFunction(()=>window.test&&!window.test.loading&&window.test.state.reports.length);return p}
const a=await page();holdBackup=true;const pending=new Promise(resolve=>backupStarted=resolve);await a.evaluate(()=>window.test.edit('Anabella note'));await pending;
const next=structuredClone(data);next.reports[0].manualTables.stock[0].physical='17';next.reports[0].updatedAt=new Date(Date.now()+1000).toISOString();data=ex.stampInventoryDailyChanges(data,next);rev++;
await a.clock.setFixedTime(Date.now()+31000);await a.evaluate(()=>window.dispatchEvent(new Event('focus')));await a.waitForFunction(()=>window.test.state.reports[0].manualTables.stock[0].physical==='17');releaseBackup();await a.waitForFunction(()=>window.test.persistence.status==='saved');
assert.equal(await a.evaluate(()=>window.test.state.reports[0].manualTables.stock[0].physical),'17','late save response must preserve the newer physical count');
await a.close();await context.clearCookies();await context.clearPermissions();const clean=await context.newPage();await clean.goto('http://127.0.0.1:5173/__test');await clean.evaluate(()=>localStorage.clear());await clean.close();data=base();rev++;
const writer=await page(),reader=await page();failPage=writer;await writer.evaluate(()=>window.test.edit('Must survive another tab'));await writer.waitForFunction(()=>window.test.persistence.status==='error');
assert.equal(await writer.evaluate(()=>window.test.state.reports[0].notes),'Must survive another tab');
await reader.clock.fastForward(31000);await reader.waitForTimeout(200);
assert.equal(await reader.evaluate(cache=>JSON.parse(localStorage.getItem(cache)).reports[0].notes,cache),'','fixture: passive tab replaced the ordinary read cache');
failPage=null;await writer.reload();await writer.waitForFunction(()=>window.test&&!window.test.loading);await writer.waitForTimeout(500);
assert.equal(await writer.evaluate(()=>window.test.state.reports[0].notes),'Must survive another tab','pending note must survive a different tab refresh and reload');
await writer.waitForFunction(()=>window.test.persistence.status==='saved');
assert.equal(data.reports[0].notes,'Must survive another tab','recovered draft must reach the server');
console.log('PASS: late responses preserve newer data; pending inventory edits survive another tab and reload.');await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
