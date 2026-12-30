import { isConfirmed, loadReviews, matchesValues, needsReview, ReviewConflict, saveReview, type LotReview, type ReferenceChoice } from './lotReviews';
export { isConfirmed } from './lotReviews';
import seed from '../data/inventory_seed.json';
import { supabase } from '../lib/supabase';
import { INVENTORY_MOVEMENT_COLUMNS, type InventoryMovementRow } from '../hooks/useInventoryMovementsDB';
import { DAILY_INVENTORY_CONTROL_KEY, INVENTORY_STOCK_CONTROL_SNAPSHOT_KEY, normalizeInventoryDailyState } from '../hooks/useInventoryDailyEvents';
import { normalizeProduct } from '../hooks/useAlbaranes';
import { traceabilityStockAt } from '../hooks/useTraceabilityStock';
import { inventoryComparisonCatalog, inventoryComparisonQuantities } from '../pages/InventoryPage';
import { operationalLotValues, correctOperationalCell, type CorrectionTarget } from '../pages/OperationalControlPage';
import { STORAGE_HUARTE_VISUAL_STOCK_BY_LOT } from './canetStock';
import { INVENTORY_MONTHLY_CLOSURES_KEY } from './inventoryMonthlyClose';
import { normalizeInventoryWarehouse } from './inventoryStock';
import {
  boxFactor, canetLots, damageBoxEquivalent, damageTotals, finishedBoxes, isArchived,
  linkedDocuments, lotBalance, masterLotKey, vialCount,
} from './traceability';

const keys = {
  lots: 'inventory_canet_lotes_v1', products: 'inventory_canet_productos_v1', types: 'inventory_canet_tipos_v1',
  final: 'inventory_canet_lot_finalizations_v1', archives: 'inventory_canet_lot_archives_v1',
  deleted: 'inventory_canet_deleted_lot_keys_v1', closures: INVENTORY_MONTHLY_CLOSURES_KEY,
  cache: STORAGE_HUARTE_VISUAL_STOCK_BY_LOT, snapshot: INVENTORY_STOCK_CONTROL_SNAPSHOT_KEY,
  alerts: 'inventory_alerts_summary_v1', daily: DAILY_INVENTORY_CONTROL_KEY, control: 'operational_control_monthly_v2',
  dossier: 'traceability_dossier_v1', documents: 'albaranes_state_v1',
};
type Sources = Record<keyof typeof keys, any>;
type Row = Record<string, any>;
const names: Record<string, string> = {
  SV: 'Solar Vital', ENT: 'Entero Vital', AV: 'Aviro Vital', ISO: 'Isotónico', KL: 'Khala', RG: 'Regeneryum',
};
const idOf = (row: Row) => masterLotKey(row.producto, row.lote);
const index = (rows: Row[]) => new Map(rows.filter(r => r.producto && r.lote).map(row => [idOf(row), row]));
const pad = (value: number) => String(value).padStart(2, '0');
export const columns = ['Stock', 'Trazabilidad', 'Evento diario', 'C. operativo', 'Panel', 'Albaranes'];
type Value = number | 'Sin datos' | null;
type Cells = [stock: Value, trace: Value, daily?: Value, control?: Value, panel?: Value, documents?: Value];
export type ComparisonRow = {
  lastReview?: LotReview;
  target?: CorrectionTarget;
  name: string; cells: Value[]; note: string; status: 'Difiere' | 'Falta dato' | 'Coincide' | 'Sin cruce';
};
export const formatValue = (x: Value) => typeof x === 'number' ? x.toLocaleString('de-DE') : x ?? '—';
const number = (raw: unknown) => {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const text = String(raw ?? '').trim().replace(/\s/g, '').replace(/\.(?=\d{3}(?:[.,]|$))/g, '').replace(',', '.');
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
};
function comparisonRow(name: string, values: Cells, note = ''): ComparisonRow {
  const cells = columns.map((_, i) => values[i] === 'Sin datos' ? 'Sin datos' : number(values[i]));
  const numbers = cells.filter((x): x is number => typeof x === 'number');
  const status = new Set(numbers).size > 1 ? 'Difiere' : cells.includes('Sin datos') ? 'Falta dato'
    : numbers.length > 1 ? 'Coincide' : 'Sin cruce';
  return { name, cells, note, status };
}


// No se montan las páginas de inventario ni sus tareas de reparación. La paginación
// por id evita repetir movimientos si entra una venta durante la consulta.
async function readMovements(scope: 'canet' | 'huarte', signal: AbortSignal) {
  const rows: InventoryMovementRow[] = [];
  let expected: number | null = null;
  for (;;) {
    let query = supabase.from('inventory_movements')
      .select(INVENTORY_MOVEMENT_COLUMNS, rows.length ? {} : { count: 'exact' })
      .eq('inventory_id', scope).order('id', { ascending: false }).limit(1000);
    const last = rows[rows.length - 1];
    if (last) query = query.lt('id', last.id);
    const { data, error, count } = await query.abortSignal(signal);
    if (error || !data) throw new Error('No se pudieron leer los movimientos de ' + scope + '.');
    if (!last) expected = count;
    const batch = data as unknown as InventoryMovementRow[];
    if (last && batch.some(row => row.id >= last.id)) throw new Error('No se pudo completar la lectura de movimientos.');
    rows.push(...batch);
    if (rows.length === expected || !batch.length || (expected == null && batch.length < 1000)) break;
  }
  if (expected != null && rows.length !== expected) throw new Error('Los movimientos cambiaron durante la consulta. Vuelve a intentarlo.');
  return rows;
}

async function readSources(signal: AbortSignal) {
  let controlVersion: string | null = null;
  const shared = await Promise.all(Object.entries(keys).map(async ([name, key]) => {
    const { data, error } = await supabase.from('shared_json_state').select('payload,updated_at')
      .eq('key', key).abortSignal(signal).maybeSingle();
    if (error) throw new Error('No se pudieron consultar los datos compartidos.');
    if (name === 'control' && data) {
      if (!data.updated_at || !Array.isArray(data.payload?.records)) throw new Error('No se pudo verificar el control mensual.');
      controlVersion = data.updated_at;
    }
    return [name, data?.payload] as const;
  }));
  const [canet, huarte] = await Promise.all([
    readMovements('canet', signal), readMovements('huarte', signal),
  ]);
  const sources = Object.fromEntries(shared) as Sources;
  if (!Array.isArray(sources.lots) || !Array.isArray(sources.dossier?.lots) || !Array.isArray(sources.documents?.products)) {
    throw new Error('Faltan datos de lotes, trazabilidad o albaranes. No se ha generado una comparativa parcial.');
  }
  return { sources, canet, huarte, controlVersion };
}

export async function loadComparison(signal: AbortSignal) {
  const { sources, canet, huarte } = await readSources(signal);
  return loadReviews(compareLots(sources, canet, huarte, new Date()), signal);
}

export function compareLots(d: Sources, canet: InventoryMovementRow[], huarte: InventoryMovementRow[], date: Date) {
  const year = date.getFullYear(), month = date.getMonth() + 1;
  const day = [year, pad(month), pad(date.getDate())].join('-');
  const end = new Date(date).setHours(23, 59, 59, 999);
  const archives: Row[] = d.archives ?? [], finals: Row[] = d.final ?? [];
  const products = d.products ?? seed.productos, types = d.types ?? seed.tipos_movimiento;
  const master = canetLots(d.lots, d.dossier.lots, d.deleted);
  const traced = new Map<string, Row>(d.dossier.lots.map((lot: Row) => [masterLotKey(lot.productName, lot.lotNumber), lot]));
  const documents = linkedDocuments(d.documents.products.map(normalizeProduct));
  const archived = new Set(archives.filter(isArchived).map(r => r.id || idOf(r)));
  const hidden = new Set<string>([...archived, ...(d.deleted || [])]);
  master.forEach((row, id) => { if (row.estado === 'AGOTADO') hidden.add(id); });
  const catalog = Array.from(master.values());
  const { visible, known } = inventoryComparisonCatalog(catalog, hidden);
  const trace = traceabilityStockAt(catalog, canet, huarte, types, d.closures ?? [], d.cache, archives, end);
  const { stock, movements } = traceabilityStockAt(visible, canet, huarte, types, d.closures ?? [], d.cache, [], end, known);
  const quantities = inventoryComparisonQuantities(visible, known, products, movements, traced, d.final ?? []);
  const op = operationalLotValues({
    year, month, canetProductos: products, canetLotes: d.lots, canetMovements: canet, huarteMovements: huarte,
    inventoryMonthlyClosures: d.closures ?? [], lotAssemblyFinalizations: d.final ?? [], traceabilityDossier: d.dossier,
    albaranesState: d.documents, inventoryStockControlSnapshot: d.snapshot, huarteVisualStockByLotCache: d.cache,
    records: d.control?.records ?? [],
  });
  const adjustments = new Map<string, string[]>();
  const opWarehouses = new Map<string, Map<string, Value>>();
  const destinations = new Map<string, CorrectionTarget>();
  // Short and long aliases may map to the same visible lot. Do not edit an ambiguous destination.
  function register(id: string, name: string, target: CorrectionTarget) {
    const key = id + ':' + name;
    destinations.set(key, destinations.has(key) ? undefined : target);
  }
  for (const row of op.stock) {
    const warehouse = normalizeInventoryWarehouse(row.warehouse);
    if (!['CANET', 'HUARTE', 'MAS BORRAS'].includes(warehouse)) continue;
    const id = masterLotKey(row.product, row.lot);
    const concept = warehouse === 'CANET' ? 'Stock Canet' : warehouse === 'HUARTE' ? 'Stock Huarte' : 'Stock Mas Borrás';
    register(id, concept, row.target);
    if (!opWarehouses.has(id)) opWarehouses.set(id, new Map());
    opWarehouses.get(id).set(warehouse, row.stock ?? 'Sin datos');
    if (row.stock !== row.suggested) {
      const note = row.warehouse + ' · Control operativo tiene un ajuste manual. La sugerencia actual es ' + formatValue(row.suggested) + '.';
      adjustments.set(id, [...(adjustments.get(id) ?? []), note]);
    }
  }
  const opFinal = new Map(op.finalized.map(r => [masterLotKey(r.product, r.lot), r]));
  for (const row of op.finalized) {
    const id = masterLotKey(row.product, row.lot);
    register(id, 'Ensambladas acumuladas', row.assembled);
    register(id, 'Viales del albarán', row.vials);
    register(id, 'Cajas teóricas completas', row.boxes);
  }
  const report = normalizeInventoryDailyState(d.daily).reports.find(r => r.dateKey === day);
  const daily = index((report?.manualTables.stock || []).filter(r => normalizeInventoryWarehouse(r.bodega || 'CANET') === 'CANET'));
  const published = (main: string, fallback: string) => index((d.snapshot?.[main]?.length
    ? d.snapshot[main] : d.alerts?.[fallback] ?? []).filter((row: Row) => !hidden.has(idOf(row))));
  const panel = published('potentialLotRows', 'potentialControlLotRows');
  const panelCanet = published('canetRows', 'canetControlRows');
  const combined = published('canetHuarteRows', 'canetHuarteControlRows');
  const assembled = new Map<string, number>();
  for (const m of canet) {
    const id = idOf(m);
    assembled.set(id, (assembled.get(id) || 0) + finishedBoxes(m, boxFactor(m.producto)));
  }
  const warehouses = new Map<string, Map<string, number>>();
  stock.sellableStockBreakdownByLot.forEach((values, key) => {
    const [product, lot] = key.split('|');
    const id = masterLotKey(product, lot);
    if (hidden.has(id)) return;
    if (!warehouses.has(id)) warehouses.set(id, new Map());
    const totals = warehouses.get(id);
    values.forEach((n, w) => totals.set(w, (totals.get(w) || 0) + n));
  });
  const ids = new Set([master, documents, warehouses, daily, panel, panelCanet, combined, opWarehouses, opFinal]
    .flatMap(map => [...map.keys()]));
  const lots = Array.from(ids).map(id => {
    const [product, code] = id.split('|');
    const lot = master.get(id), current = panel.get(id), event = daily.get(id);
    const label = (names[product] || product) + ' · ' + (lot?.lote || current?.lote || event?.lote || code);
    const factor = boxFactor(product);
    const { production, shipping } = damageTotals(documents.get(id));
    const final = finals.find(entry => entry.id === id);
    const finished = (final?.ensamblaje_finalizado ?? lot?.ensamblaje_finalizado) === 'SI';
    const closed = finished || lot?.estado === 'AGOTADO';
    const made = finished && final?.cajas_buenas != null ? final.cajas_buenas : assembled.get(id) ?? 0;
    const received = lot?.viales_recibidos ? vialCount(lot.viales_recibidos) : null;
    const balance = lotBalance(received ?? 0, factor, made, production, shipping, closed);
    const trPending: Value = !lot || archived.has(id) || !factor ? null : closed ? 0 : received == null ? 'Sin datos' : balance.potential;
    const trSellable = !lot || archived.has(id) ? null : lot.estado === 'AGOTADO' ? 0 : trace.byLot.get(id) ?? 0;
    const vials = quantities.vials.get(id), done = quantities.assembled.get(id) ?? 0;
    const pending = lotBalance(vials ?? 0, factor, done, production, 0, quantities.finished.get(id) === 'SI' || hidden.has(id)).potential;
    const byWarehouse = warehouses.get(id);
    const sellable = Array.from(byWarehouse?.values() ?? []).reduce((a, b) => a + b, 0);
    const active = sellable > 0 || pending > 0;
    const warehouse = (name: string) => active ? byWarehouse?.get(name) ?? 0 : null;
    const opStock = opWarehouses.get(id), fin = opFinal.get(id);
    const canetStock = warehouse('CANET'), huarteStock = warehouse('HUARTE');
    const rows: ComparisonRow[] = [];
    function add(name: string, values: Cells, note?: string) {
      const row = comparisonRow(name, values, note);
      const target = destinations.get(id + ':' + name);
      if (target && Number.isFinite(target.value) && row.cells[3] === target.value) row.target = target;
      if (row.cells.some(v => v != null)) rows.push(row);
    }
    add('Stock vendible', [active ? sellable : null, trSellable]);
    add('Por montar', [active ? pending : null, trPending, null, null, current?.potencialCajas]);
    add('Stock Canet', [canetStock, null, event ? number(event.lunaris) ?? 'Sin datos' : null, opStock?.get('CANET'), panelCanet.get(id)?.stockCanet]);
    if (number(event?.physical) != null) add('Canet · físico', [canetStock, null, number(event.physical)]);
    if (number(event?.zoho) != null) add('Canet · Zoho', [canetStock, null, number(event.zoho)]);
    add('Stock Huarte', [huarteStock, null, null, opStock?.get('HUARTE')]);
    add('Stock Mas Borrás', [warehouse('MAS BORRAS'), null, null, opStock?.get('MAS BORRAS')]);
    add('Ensambladas acumuladas', [active ? done : quantities.assembled.get(id), lot ? made : null, null, fin?.assembled.value, current?.salidas]);
    add('Viales del albarán', [vials || null, lot && factor ? received ?? 'Sin datos' : null, null, fin?.vials.value, current?.viales || null]);
    add('Cajas teóricas completas', [null, received != null && factor ? balance.boxes : null, null, fin?.boxes.value],
      factor ? factor === 1 ? '1 vial por caja' : factor + ' viales por caja' : '');
    add('Producción · viales dañados', [null, lot ? production : null, null, fin?.production, null, documents.has(id) ? production : null],
      damageBoxEquivalent(production, factor));
    add('Envío · viales dañados', [null, lot ? shipping : null, null, fin?.shipping, null, documents.has(id) ? shipping : null],
      damageBoxEquivalent(shipping, factor));
    add('Canet + Huarte', [active ? canetStock + huarteStock : null, null, null, null, combined.get(id)?.stockCanetHuarte],
      'Suma vendible frente a la tabla combinada');
    const notes = [...(adjustments.get(id) || [])];
    if (lot && factor && received == null) notes.push('Falta la cantidad del albarán en Trazabilidad. No se puede confirmar el potencial a partir de los viales.');
    if (balance.loose) notes.push('Además de las cajas teóricas completas, el albarán deja ' + balance.loose + (balance.loose === 1 ? ' vial suelto.' : ' viales sueltos.'));
    if (closed) notes.push('El lote está agotado o el ensamblaje ya se cerró. Por eso el pendiente de Trazabilidad es cero.');
    if (finished && final?.cajas_buenas != null && made !== done) notes.push('Trazabilidad usa las cajas buenas confirmadas al cerrar. Stock suma las entradas de cajas terminadas.');
    if (fin && fin.assembled.value !== made && final?.cajas_buenas == null) notes.push('Sin cajas buenas confirmadas, Control operativo toma el montaje de España. Comprueba los demás movimientos del lote.');
    if (rows.some(r => r.name === 'Canet + Huarte' && r.status === 'Difiere')) notes.push('La tabla combinada del panel usa el inventario visual de Huarte. Stock suma los saldos vendibles de las dos bodegas.');
    return {
      id, label, rows, notes, sellable, trSellable, pending: active ? pending : null, trPending, canetStock, opCanet: opStock?.get('CANET'),
      archived: archived.has(id), review: rows.some(needsReview), hasMaster: !!lot,
    };
  }).filter(l => l.rows.length).sort((a, b) => b.sellable - a.sellable || a.label.localeCompare(b.label, 'es'));
  const huarteSource = stock.hasCacheBreakdown ? 'Stock Huarte usa el desglose de ' + d.cache.monthKey +
    (d.cache.updatedAt ? ' publicado el ' + comparisonTime(new Date(d.cache.updatedAt)) : '') + '.'
    : 'Stock Huarte usa los movimientos del inventario.' +
      (d.cache?.monthKey ? ' El desglose publicado corresponde a ' + d.cache.monthKey + '.' : '');
  const hasControl = d.control?.records?.some((r: Row) =>
    Number(r.year) === year && Number(r.month) === month && r.process === 'inventario_stock');
  const closed = !!d.control?.monthClosures?.some((c: Row) => c.year === year && c.month === month && c.closed);
  return { lots, day, date, closed, daily: !!report, huarteSource, hasControl, publishedAt: d.snapshot?.updatedAt, hasPanel: !!(panel.size || panelCanet.size || combined.size) };
}
export type Comparison = ReturnType<typeof compareLots>;

export async function confirmComparison(
  report: Comparison, lotId: string, row: ComparisonRow, choice: ReferenceChoice | null,
  actor: Parameters<typeof saveReview>[4],
) {
  // A tab may have been open all day. Compare against freshly read sources before recording the decision.
  const current = await loadComparison(AbortSignal.timeout(60000));
  const latest = current.lots.find(lot => lot.id === lotId)?.rows.find(item => item.name === row.name);
  if (current.day !== report.day || !latest || latest.status !== 'Difiere' ||
    !matchesValues(row.cells, latest) || row.lastReview?.id !== latest.lastReview?.id) throw new ReviewConflict();
  return saveReview(current, lotId, latest, choice, actor);
}

// Correction and provenance are committed together, exclusively to Control operativo.
// A concurrent change to that document (including closing the month) must abort the write.
export async function correctComparison(
  report: Comparison, lotId: string, row: ComparisonRow, choice: ReferenceChoice,
  actor: Parameters<typeof saveReview>[4], reverse: boolean,
) {
  if (!actor?.isAdmin || report.closed || !row.target || (!reverse && row.status !== 'Difiere')) throw new ReviewConflict();
  const signal = AbortSignal.timeout(60000);
  const { sources, canet, huarte, controlVersion } = await readSources(signal);
  const date = new Date();
  const current = await loadReviews(compareLots(sources, canet, huarte, date), signal);
  const lot = current.lots.find(item => item.id === lotId);
  const latest = lot?.rows.find(item => item.name === row.name);
  if (current.closed || current.day !== report.day || !latest?.target || latest.lastReview?.id !== row.lastReview?.id ||
    !matchesValues(row.cells, latest) || JSON.stringify(latest.target) !== JSON.stringify(row.target)) throw new ReviewConflict();
  const payload = correctOperationalCell(sources.control, latest.target, current.day,
    lot.label + ' · ' + row.name, choice, actor, reverse);
  const updated = compareLots({ ...sources, control: payload }, canet, huarte, date);
  const changed = updated.lots.find(item => item.id === lotId)?.rows.find(item => item.name === row.name);
  if (changed?.cells[3] !== choice.value) throw new ReviewConflict();
  const table = supabase.from('shared_json_state');
  const data = { key: keys.control, payload, updated_by: actor.id };
  const write = controlVersion
    ? table.update(data).eq('key', keys.control).eq('updated_at', controlVersion)
    : table.insert(data);
  const result = await write.select('key').abortSignal(signal);
  if (result.error?.code === '23505' || (!result.error && !result.data?.length)) throw new ReviewConflict();
  if (result.error) throw result.error;
  // Retain already-read references without a second network request after the write.
  return { ...updated, lots: updated.lots.map(item => {
    const previous = current.lots.find(old => old.id === item.id);
    const rows = item.rows.map(r => ({ ...r, lastReview: previous?.rows.find(old => old.name === r.name)?.lastReview }));
    return { ...item, rows, review: rows.some(needsReview) };
  }) };
}

export function comparisonTime(date: Date) {
  return date.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

export async function downloadComparison(report: Comparison) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const width = pdf.internal.pageSize.getWidth(), height = pdf.internal.pageSize.getHeight();
  const review = report.lots.filter(lot => lot.review);
  const items = report.lots.flatMap(lot => lot.rows.filter(r => needsReview(r) || isConfirmed(r))
    .map(row => ({ lot, row })));
  const rows = items.map(({ lot, row }) => {
    const choice = isConfirmed(row) ? row.lastReview.choice : null;
    return [
      lot.label + (lot.archived ? ' (archivado)' : ''), row.name, ...row.cells.map(formatValue),
      choice ? 'Verificada' : row.status,
      choice ? formatValue(choice.value) + ' · ' + choice.source : '—',
    ];
  });
  const differences = items.filter(({row}) => !isConfirmed(row) && row.status === 'Difiere').length;
  const confirmed = items.filter(({row}) => isConfirmed(row)).length;
  pdf.setProperties({ title: 'Lunaris · Diferencias por lote · ' + report.day });
  autoTable(pdf, {
    head: [['Producto · Lote', 'Concepto', ...columns, 'Resultado', 'Referencia']],
    body: rows,
    margin: { left: 28, right: 28, top: 91, bottom: 60 },
    rowPageBreak: 'avoid',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 6, halign: 'right', valign: 'middle', textColor: '#153348' },
    headStyles: { fillColor: '#153348', textColor: '#ffffff' },
    columnStyles: { 0: { halign: 'left', cellWidth: 113, fontStyle: 'bold' }, 1: { halign: 'left', cellWidth: 113 } },
    alternateRowStyles: { fillColor: '#f0f6f8' },
    didParseCell({ section, cell, column }) {
      if (column.index <= 1) cell.styles.halign = 'left';
      if (section !== 'body' || column.index !== 8) return;
      cell.styles.fontStyle = 'bold';
      if (cell.raw === 'Verificada') {
        cell.styles.textColor = '#115e59';
        cell.styles.fillColor = '#ccfbf1';
        return;
      }
      cell.styles.textColor = cell.raw === 'Difiere' ? '#9e342b' : '#855209';
      cell.styles.fillColor = cell.raw === 'Difiere' ? '#ffe5de' : '#fff1cf';
    },
  });
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    pdf.setTextColor('#086253').setFontSize(10).setFont('helvetica', 'bold');
    pdf.text('LUNARIS   /   INVENTARIO', 28, 27);
    pdf.text(comparisonTime(report.date), width - 28, 27, { align: 'right' });
    pdf.setFontSize(19).setTextColor('#153348').text('Diferencias por lote', 28, 52);
    pdf.setFontSize(10).setFont('helvetica', 'normal');
    const missing = rows.length - differences - confirmed;
    pdf.text([
      review.length + ' de ' + report.lots.length + ' lotes para revisar',
      differences + (differences === 1 ? ' diferencia pendiente' : ' diferencias pendientes'),
      missing + (missing === 1 ? ' fila sin datos' : ' filas sin datos'),
      confirmed + (confirmed === 1 ? ' referencia verificada' : ' referencias verificadas'),
    ].join('     ·     '), 28, 73);
    pdf.setFontSize(9).setTextColor('#435e73');
    pdf.text('— Sin valor comparable en esa pantalla. «Sin datos» indica una cantidad pendiente. La referencia verificada no altera el inventario.', 28, height - 34);
    pdf.text([report.daily ? 'Evento diario de hoy (Lunaris)' : 'Sin evento diario de hoy', 'Control operativo del mes en curso',
      report.hasPanel ? 'Últimos datos publicados del panel' : 'Sin datos del panel'].join('   ·   '), 28, height - 19);
    pdf.text(page + ' / ' + pages, width - 28, height - 19, { align: 'right' });
  }
  pdf.save('Lunaris-diferencias-lotes-' + report.day + '.pdf');
}
