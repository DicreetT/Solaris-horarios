// Run with a local Vite server. All non-local requests are intercepted; no real data is changed.
// PLAYWRIGHT_MODULE may point at an existing Playwright installation.
const { chromium, expect } = require(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const constants = {};
new Function('exports', ts.transpileModule(fs.readFileSync('src/constants.ts','utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(constants);
const env = fs.readFileSync('.env','utf8');
const host = new URL(env.match(/VITE_SUPABASE_URL\s*=\s*["']?([^\s"']+)/)[1]).hostname;
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:5173';
const key = 'daily_inventory_control_events_v1';
const date = new Date().toLocaleDateString('en-CA');
const base = {reports:[{id:'test-day',dateKey:date,createdAt:date+'T08:00:00Z',updatedAt:date+'T08:00:00Z',manualMode:true,notes:'',checks:{},rows:{},attachments:[],manualTables:{stock:[{id:'stock1',producto:'AV',lote:'A08',bodega:'CANET',lunaris:'1185',physical:'',zoho:'',observation:''}],shipments:[],transfers:[],assemblies:[],support:[]},reviews:{}}]};
base.reports.push({ ...structuredClone(base.reports[0]), id:'older-day', dateKey:'2020-01-01' });
const database = new Map([[key,{key,payload:base,updated_at:'1'}]]);
const contexts = [], pages = {}, connections = {};
let revision=1, mainWrites=0, delayCopies=false;
const issues=[];
const realtimeSubscribers = [];
const report=()=>database.get(key).payload.reports[0];
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
 const activeUsers=constants.USERS.filter(person=>!person.isRestricted);
 for(const person of activeUsers){
  const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
  contexts.push(context);connections[person.name]={offline:false,readsFail:false};
  // One real-protocol fixture receives realtime; the other users exercise polling.
  await context.routeWebSocket('**/*',ws=>{
   if(person.name!=='Thalia')return ws.close();
   ws.onMessage(raw=>{
    const message=JSON.parse(String(raw));
    const [joinRef,ref,topic,event,payload]=Array.isArray(message)?message:[message.join_ref,message.ref,message.topic,message.event,message.payload];
    const send=(event,payload)=>ws.send(JSON.stringify(Array.isArray(message)?[joinRef,ref,topic,event,payload]:{join_ref:joinRef,ref,topic,event,payload}));
    if(event==='phx_join'){
     const filters=(payload.config?.postgres_changes||[]).map((filter,index)=>({...filter,id:index+1}));
     send('phx_reply',{status:'ok',response:{postgres_changes:filters}});
     for(const filter of filters)if(filter.table==='shared_json_state'&&filter.filter===`key=eq.${key}`)realtimeSubscribers.push(record=>send('postgres_changes',{ids:[filter.id],data:{schema:'public',table:'shared_json_state',type:'UPDATE',columns:[],record,old_record:{},commit_timestamp:new Date().toISOString(),errors:null}}));
    }else if(event==='heartbeat'||event==='phx_leave')send('phx_reply',{status:'ok',response:{}});
   });
  });
  const exp=Math.floor(Date.now()/1000)+3600;
  const user={id:person.id,email:person.email,role:'authenticated',aud:'authenticated',app_metadata:{provider:'email'},user_metadata:{},created_at:new Date().toISOString()};
  const token=[{alg:'HS256',typ:'JWT'},{sub:user.id,exp,role:'authenticated'},'fixture'].map(x=>Buffer.from(typeof x==='string'?x:JSON.stringify(x)).toString('base64url')).join('.');
  await context.addInitScript(({key,session})=>localStorage.setItem(key,JSON.stringify(session)),{key:`sb-${host.split('.')[0]}-auth-token`,session:{access_token:token,refresh_token:'fixture',expires_at:exp,expires_in:3600,token_type:'bearer',user}});
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin===origin)return route.continue();
   if(url.hostname!==host)return route.abort();
   const send=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)}).catch(()=>{});
   if(url.pathname==='/auth/v1/user')return send(user);
   if(url.pathname!=='/rest/v1/shared_json_state')return send([]);
   const method=req.method(),payload=method==='GET'?null:req.postDataJSON();
   const recordKey=url.searchParams.get('key')?.replace(/^eq\./,'') || payload?.key;
   const flags=connections[person.name];
   if(recordKey===key&&(flags.offline||(flags.readsFail&&method==='GET')))return send({message:'Simulated network outage'},503);
   if(delayCopies&&recordKey!==key&&method!=='GET')await new Promise(resolve=>setTimeout(resolve,6000));
   const existing=database.get(recordKey);
   if(method==='GET')return send(existing||null);
   if(method==='PATCH'&&(!existing||url.searchParams.get('updated_at')!==`eq.${existing.updated_at}`))return send([]);
   if(method==='POST'&&existing&&!req.headers().prefer?.includes('resolution=merge-duplicates'))return send({code:'23505'},409);
   database.set(recordKey,{...payload,updated_at:String(++revision)});
   if(recordKey===key){mainWrites++;for(const notify of realtimeSubscribers)notify(database.get(key));}
   return send([{key:recordKey}]);
  });
  const page=await context.newPage();pages[person.name]=page;
  page.on('pageerror',err=>issues.push(err.message));
  await page.goto(origin+'/eventos-inventario');
  await expect(page.getByRole('heading',{name:'Controles diarios de inventario',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Evento diario inventario',exact:true})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'Control operativo',exact:true})).toHaveCount(1);
  await expect(page.getByLabel('Zoho · stock1',{exact:true})).toHaveValue('');
 }
 console.log(`PASS: all ${activeUsers.length} active users can open the shared inventory from one sidebar entry`);
 const a=pages.Anabella,h=pages.Heidy,i=pages.Itzi;
 await Promise.all([
  a.getByLabel('Físico · stock1',{exact:true}).fill('1185'),
  h.getByLabel('Zoho · stock1',{exact:true}).fill('1184'),
  i.getByPlaceholder('Observaciones generales del evento diario').fill('Nota con espacios y salto\nsegunda línea '),
 ]);
 await h.getByLabel('Estado de revisión de Heidy',{exact:true}).selectOption('issue');
 await h.getByLabel('Observación de revisión de Heidy',{exact:true}).pressSequentially('Falta una unidad en Zoho');
 await expect.poll(()=>report().reviews?.heidy?.comment,{timeout:10000}).toBe('Falta una unidad en Zoho');
 assert.equal(report().manualTables.stock[0].physical,'1185');
 assert.equal(report().manualTables.stock[0].zoho,'1184');
 assert.equal(report().reviews.heidy.status,'issue');
 for(const page of Object.values(pages)){
  await expect(page.getByLabel('Zoho · stock1',{exact:true})).toHaveValue('1184',{timeout:8000});
  await expect(page.getByLabel('Físico · stock1',{exact:true})).toHaveValue('1185');
  await expect(page.getByLabel('Observación de revisión de Heidy',{exact:true})).toHaveValue('Falta una unidad en Zoho');
  await expect(page.getByPlaceholder('Observaciones generales del evento diario')).toHaveValue('Nota con espacios y salto\nsegunda línea ');
 }
 console.log('PASS: concurrent physical/Zoho/notes/review edits converge for every user without pressing Save or refreshing');
 // Disable HTTP reads for Thalia: only the realtime message can deliver this value.
 assert.ok(realtimeSubscribers.length>0,'Realtime channel subscribed');
 connections.Thalia.readsFail=true;
 await h.getByLabel('Observación · stock1',{exact:true}).fill('Cambio por realtime');
 await expect(pages.Thalia.getByLabel('Observación · stock1',{exact:true})).toHaveValue('Cambio por realtime',{timeout:3000});
 connections.Thalia.readsFail=false;
 console.log('PASS: realtime delivers saved edits even when HTTP polling is unavailable');
 // Exercise every editable stock column and every simple-table input.
 const stockEdits=[['Producto','producto','AV nuevo'],['Lote','lote','Lote 2026'],['Bodega','bodega','CANET A'],['Lunaris','lunaris','1186'],['Observación','observation','Revisar las cajas ']];
 for(const [label,field,value] of stockEdits){
  await pages.Fer.getByLabel(`${label} · stock1`,{exact:true}).fill(value);
  await expect.poll(()=>report().manualTables.stock[0][field],{timeout:5000}).toBe(value);
 }
 for(const [section,title] of [['shipments','Ventas / envíos'],['transfers','Traspasos'],['assemblies','Ensamblajes'],['support','Soporte del día']]){
  const container=a.locator('div.rounded-xl').filter({has:a.getByRole('heading',{name:title,exact:true})}).last();
  await container.getByRole('button',{name:section==='support'?'Soporte':'Fila',exact:true}).click();
  const values=section==='support'?['Preparar cajas','Dos cajas nuevas','Fer']:['Producto nuevo','Lote 2','42','Cliente de prueba'];
  const inputs=container.locator('input');
  for(let n=0;n<values.length;n++)await inputs.nth(n).pressSequentially(values[n]);
  await expect.poll(()=>report().manualTables[section]?.[0]?.[section==='support'?'responsable':'cliente'],{timeout:5000}).toBe(values.at(-1));
  const fields=section==='support'?['concepto','detalle','responsable']:['producto','lote','cantidad','cliente'];
  for(let n=0;n<fields.length;n++)assert.equal(report().manualTables[section][0][fields[n]],values[n]);
 }
 await a.reload();
 await expect(a.getByLabel('Observación · stock1',{exact:true})).toHaveValue('Revisar las cajas ');
 await expect(a.getByPlaceholder('Detalle',{exact:true})).toHaveValue('Dos cajas nuevas');
 console.log('PASS: every stock column and shipments/transfers/assemblies/support input persists, including typed spaces');
 // Regression for the reported missing lot and customer names: two users edit different cells while a row is added.
 const sales = page => page.locator('div.rounded-xl').filter({has:page.getByRole('heading',{name:'Ventas / envíos',exact:true})}).last();
 await expect(sales(h).getByPlaceholder('Cliente/destino')).toHaveValue('Cliente de prueba');
 for (const p of [a,h]) await sales(p).getByText(/Filas manuales del control/).click();
 await Promise.all([
  sales(a).getByPlaceholder('Cliente/destino').fill('Cliente venta A22'),
  sales(h).getByPlaceholder('Cantidad').fill('7'),
  i.getByRole('button',{name:'Fila stock',exact:true}).click(),
 ]);
 await expect.poll(()=>report().manualTables.stock.length).toBe(2);
 const a22id=report().manualTables.stock.find(row=>row.id!=='stock1').id;
 await i.getByLabel(`Producto · ${a22id}`,{exact:true}).fill('ENT');
 await i.getByLabel(`Lote · ${a22id}`,{exact:true}).fill('2610A22');
 await expect.poll(()=>report().manualTables.shipments[0].cliente).toBe('Cliente venta A22');
 await expect.poll(()=>report().manualTables.shipments[0].cantidad).toBe('7');
 await expect.poll(()=>report().manualTables.stock.find(row=>row.id===a22id).lote).toBe('2610A22');
 for(const page of Object.values(pages)){
  await expect(page.getByLabel(`Lote · ${a22id}`,{exact:true})).toHaveValue('2610A22',{timeout:8000});
  await expect(sales(page).getByPlaceholder('Cliente/destino')).toHaveValue('Cliente venta A22');
  await expect(sales(page).getByPlaceholder('Cantidad')).toHaveValue('7');
 }
 await a.reload();
 await expect(a.getByLabel(`Lote · ${a22id}`,{exact:true})).toHaveValue('2610A22');
 await expect(sales(a).getByPlaceholder('Cliente/destino')).toHaveValue('Cliente venta A22');
 console.log('PASS: A22 and customer names survive concurrent sales edits, another added stock row, all users syncing and reload');
 // A lagging backup request cannot hold later main writes hostage.
 delayCopies=true;
 await h.getByLabel('Zoho · stock1',{exact:true}).fill('1183');
 await expect.poll(()=>report().manualTables.stock[0].zoho,{timeout:3000}).toBe('1183');
 await h.getByLabel('Zoho · stock1',{exact:true}).fill('1182');
 await expect.poll(()=>report().manualTables.stock[0].zoho,{timeout:3000}).toBe('1182');
 delayCopies=false;
 console.log('PASS: slow history/backup writes do not delay new cell edits');
 // A failed save survives reloading this browser and is automatically retried.
 connections.Heidy.offline=true;
 await h.getByLabel('Zoho · stock1',{exact:true}).fill('1200');
 await expect(h.getByRole('alert').filter({hasText:'No se pudo confirmar el guardado'})).toBeVisible({timeout:5000});
 await h.reload();
 await expect(h.getByLabel('Zoho · stock1',{exact:true})).toHaveValue('1200');
 await expect(h.getByText('No se pudieron cargar los últimos cambios del equipo.',{exact:false})).toBeVisible();
 connections.Heidy.offline=false;
 await expect.poll(()=>report().manualTables.stock[0].zoho,{timeout:10000}).toBe('1200');
 await expect(h.getByRole('status').filter({hasText:'Cambios guardados en el servidor.'})).toBeVisible();
 console.log('PASS: outage warning, durable draft across reload, automatic retry after connection returns');
 // Explicitly clearing a value must synchronize too (not be restored by old snapshots).
 await h.getByLabel('Zoho · stock1',{exact:true}).fill('');
 await expect.poll(()=>report().manualTables.stock[0].zoho,{timeout:5000}).toBe('');
 await expect(a.getByLabel('Zoho · stock1',{exact:true})).toHaveValue('',{timeout:8000});
 await h.reload();
 await expect(h.getByLabel('Zoho · stock1',{exact:true})).toHaveValue('');
 assert.equal(report().reviews.heidy.comment,'Falta una unidad en Zoho');
 assert.equal(report().manualTables.stock[0].physical,'1185');
 assert.deepEqual(issues,[]);
 console.log(`PASS: clears persist, reload preserves unrelated fields; ${mainWrites} main saves; no runtime errors`);
 const historyKey = 'shared_json_state_history:' + key + ':' + date;
 await expect.poll(()=>database.get(historyKey)?.payload.snapshots.length || 0).toBeGreaterThan(0);
 assert.ok(database.get(historyKey).payload.snapshots.every(s=>s.payload.reports.length===1 && s.payload.reports[0].dateKey===date));
 assert.ok(!database.has('shared_json_state_history:' + key));
 await a.getByRole('button',{name:'Consultar copias guardadas de '+date}).click();
 await expect(a.getByText('Ver contenido antes de restaurar').first()).toBeVisible();
 const refresh=a.getByRole('button',{name:'Actualizar control',exact:true});
 const writesBefore=mainWrites;
 await refresh.click();
 await expect(a.getByText(/No se pudo confirmar la actualización/)).toBeVisible();
 assert.equal(mainWrites,writesBefore,'failed source reads must not write stale data');
 const snapshot = {updatedAt:'2020-01-01T10:00:00Z',canetVisibleStockRows:[{producto:'AV nuevo',lote:'Lote 2026',bodega:'CANET',stock:42}]};
 database.set('inventory_stock_control_snapshot_v1',{payload:snapshot});
 database.set('facturacion_archive_v1',{payload:[{dateKey:date,orders:[{id:'fresh',status:'DESPACHADO',customerName:'Cliente nuevo',lines:[{productCode:'AV',quantity:1}]}]}]});
 await refresh.click();
 await expect(a.getByText(/Se conservó el stock/)).toBeVisible();
 assert.ok(report().manualTables.shipments.some(row=>row.cliente==='Cliente nuevo'));
 assert.equal(report().manualTables.stock.find(row=>row.id==='stock1').lunaris,'1186');
 snapshot.updatedAt=new Date().toISOString();
 snapshot.canetVisibleStockRows.push({producto:'SV',lote:'FRESH',bodega:'CANET',stock:100});
 await refresh.click();
 await expect(a.getByText('Control actualizado y guardado.',{exact:true})).toBeVisible();
 assert.equal(report().manualTables.stock.find(row=>row.lote==='FRESH').lunaris,'100');
 assert.equal(report().manualTables.stock.find(row=>row.id==='stock1').physical,'1185');
 assert.equal(report().manualTables.shipments.filter(row=>row.cliente==='Cliente nuevo').length,1);
 assert.deepEqual(issues,[]);
 console.log('PASS: history by day, failed refresh, fresh dispatches and same-day stock only');
 const receipts='inventory_delivery_receipts_v1';
 const archive='facturacion_archive_v1';
 const order={id:'late',status:'DESPACHADO',invoiceNumber:'F-100',customerName:'Cliente nuevo',lines:[{productCode:'AV',quantity:1},{productCode:'SV',lote:'A37',quantity:2}]};
 database.get(archive).payload[0].orders.push(order,{...order,id:'cancel',status:'CANCELADO',invoiceNumber:'F-101'});
 database.get(archive).payload.push({dateKey:'2021-08-03',orders:[{...order,id:'old',invoiceNumber:'F-102',movementType:'traspaso',transferDestination:'HUARTE'}]});
 database.set('facturacion_orders_v1',{payload:[{...order,lastChangedAt:new Date().toISOString()},{...order,id:'queue',invoiceNumber:'F-103',lastChangedAt:new Date().toISOString()}]});
 const panel=p=>p.locator('details').filter({has:p.getByRole('heading',{name:'Entregas pendientes'})});
 const mark=(scope,invoice)=>scope.getByRole('button',{name:'Marcar como recibido · '+invoice,exact:true});

 for(const p of [a,h]){
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await panel(p).locator('summary').click();
  await expect(mark(panel(p),'F-100')).toHaveCount(1);
  await expect(mark(sales(p),'F-100')).toHaveCount(1);
  await expect(mark(panel(p),'F-101')).toHaveCount(0);
  await expect(panel(p).getByText(/Cliente venta A22/)).toHaveCount(0);
  await expect(mark(panel(p),'F-103')).toHaveCount(1);
  await expect(panel(p).getByRole('listitem').first()).toContainText('HUARTE');
 }
 // The order was dispatched after this control was saved. Both sessions see an unsaved line.
 const firstLine=p=>sales(p).getByText('Despacho · F-100',{exact:true}).locator('..');
 await Promise.all([
  firstLine(a).getByPlaceholder('Cantidad').first().fill('17'),
  firstLine(h).getByPlaceholder('Cliente/destino').first().fill('Cliente corregido'),
 ]);
 await expect.poll(()=>report().manualTables.shipments.find(r=>r.id==='late_0_AV')).toMatchObject({cantidad:'17',cliente:'Cliente corregido'});
 await expect(firstLine(a).getByPlaceholder('Cliente/destino').first()).toHaveValue('Cliente corregido',{timeout:8500});
 await expect(firstLine(h).getByPlaceholder('Cantidad').first()).toHaveValue('17',{timeout:8500});
 const before=JSON.stringify(report());
 await Promise.all([mark(sales(a),'F-100').click(),mark(panel(h),'F-102').click()]);
 await expect.poll(()=>Object.keys(database.get(receipts)?.payload||{}).length).toBe(2);
 await expect(mark(panel(h),'F-100')).toHaveCount(0,{timeout:15000});
 await expect(mark(panel(a),'F-102')).toHaveCount(0,{timeout:15000});
 assert.equal(JSON.stringify(report()),before);
 await expect(mark(sales(a),'F-100')).toHaveCount(0);
 await sales(a).getByRole('button',{name:'Deshacer'}).click();
 await expect.poll(()=>database.get(receipts).payload['order:late'].received).toBe(false);
 await a.reload();
 await panel(a).locator('summary').click();
 await expect(mark(panel(a),'F-100')).toBeVisible();
 await expect(firstLine(a).getByPlaceholder('Cantidad').first()).toHaveValue('17');
 await a.locator('input[type=date]').first().fill('2021-08-03');
 await expect(sales(a).getByText('Sin envíos pendientes para esta fecha.')).toBeVisible();
 await a.setViewportSize({width:390,height:844});
 await expect.poll(()=>panel(a).evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
 await expect.poll(()=>sales(a).evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
 assert.deepEqual(issues,[]);
 console.log('PASS: late and multi-line orders, pending transfers without a report, concurrent confirmations, reload, undo and mobile');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
