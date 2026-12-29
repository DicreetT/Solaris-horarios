import { useInventoryDeliveries, PendingDeliveries, DailyShipments } from '../components/InventoryDeliveries';
import { InventoryDailyRecovery } from '../components/InventoryDailyRecovery';
import { SharedSaveStatus } from '../components/SharedSaveStatus';
import React, { useMemo, useState } from 'react';
import { AlertTriangle, Boxes, CalendarClock, ClipboardCheck, FileText, History, Plus, Trash2, Truck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  getInventoryDailyStatus,
  InventoryDailyClientRow,
  InventoryDailyManualStockRow,
  InventoryDailyReport,
  InventoryDailyReviewerKey,
  InventoryDailyReviewStatus,
  InventoryDailySimpleRow,
  InventoryStockControlSnapshot,
  useInventoryDailyEvents,
} from '../hooks/useInventoryDailyEvents';
import { toDateKey } from '../utils/dateUtils';

type ArchiveOrderLine = {
  quantity: number;
  productCode: string;
  productRaw: string;
  lote?: string;
  lotePending?: boolean;
};

type ArchiveOrder = {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  sourceFileName: string;
  status?: string;
  movementType?: string;
  sourceWarehouse?: string;
  transferOrigin?: string;
  transferDestination?: string;
  lines: ArchiveOrderLine[];
};

type BillingArchiveEntry = {
  dateKey: string;
  archivedAt: string;
  orders: ArchiveOrder[];
  totalOrders: number;
  totalLines: number;
  totalQuantity: number;
};

function classNames(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

function reviewStatusLabel(status: InventoryDailyReviewStatus) {
  if (status === 'conforme') return 'Conforme';
  if (status === 'waiting') return 'En espera';
  if (status === 'issue') return 'Incidencia';
  return 'Pendiente';
}

function reviewStatusClass(status: InventoryDailyReviewStatus) {
  if (status === 'conforme') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (status === 'waiting') return 'border-amber-200 bg-amber-50 text-amber-700';
  if (status === 'issue') return 'border-rose-200 bg-rose-50 text-rose-700';
  return 'border-sky-200 bg-sky-50 text-sky-700';
}

function statusClass(tone: string) {
  if (tone === 'emerald') return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  if (tone === 'rose') return 'border-rose-200 bg-rose-50 text-rose-700';
  if (tone === 'amber') return 'border-amber-200 bg-amber-50 text-amber-700';
  if (tone === 'sky') return 'border-sky-200 bg-sky-50 text-sky-700';
  return 'border-slate-200 bg-slate-50 text-slate-600';
}

function formatDate(dateKey: string) {
  if (!dateKey) return '-';
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1).toLocaleDateString('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function canReview(currentUserName: string, isAdmin: boolean, reviewerKey: InventoryDailyReviewerKey) {
  if (isAdmin) return true;
  const normalized = currentUserName.toLowerCase();
  if (reviewerKey === 'anabella') return normalized.includes('anab') || normalized.includes('fer');
  if (reviewerKey === 'heidy') return normalized.includes('heid');
  return normalized.includes('itzi');
}

function getStockRows(report: InventoryDailyReport | null) {
  return (report?.manualTables?.stock || []).map((row) => {
    const lunaris = toNumber(row.lunaris);
    const physical = row.physical || '';
    const zoho = row.zoho || '';
    const diffPhysical = physical === '' ? null : toNumber(physical) - lunaris;
    const diffZoho = zoho === '' ? null : toNumber(zoho) - lunaris;
    const diffPhysicalZoho = physical === '' || zoho === '' ? null : toNumber(physical) - toNumber(zoho);
    return {
    key: row.id,
    producto: row.producto || '',
    lote: row.lote || '',
    bodega: row.bodega || '',
    lunaris,
    physical,
    physicalOk: physical !== '' && Math.abs(diffPhysical || 0) < 0.000001,
    zoho,
    zohoOk: zoho !== '' && Math.abs(diffZoho || 0) < 0.000001,
    diffPhysical,
    diffZoho,
    diffPhysicalZoho,
    difference: diffPhysical,
    observation: row.observation || '',
  };
  });
}

function toNumber(value: unknown) {
  const parsed = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function diffClass(value: number | null) {
  if (value === null) return 'text-slate-400';
  if (Math.abs(value) < 0.000001) return 'text-emerald-700';
  return 'text-rose-700';
}

function formatDiff(value: number | null) {
  if (value === null) return '-';
  return value.toLocaleString('es-ES', { maximumFractionDigits: 2 });
}

function cleanText(value: unknown) {
  return String(value ?? '').trim();
}

function isRealDispatchedOrder(order: ArchiveOrder) {
  return cleanText(order.status).toUpperCase() === 'DESPACHADO';
}

function dispatchStatusLabel(order: ArchiveOrder) {
  const status = cleanText(order.status).toUpperCase();
  if (status === 'DESPACHADO') return 'Despachado';
  if (status === 'EN_PREPARACION') return 'En preparación';
  if (status === 'PENDIENTE_BULTOS') return 'Pendiente etiquetas';
  if (status === 'PENDIENTE_MANUAL') return 'Pendiente manual';
  if (status === 'CANCELADO') return 'Cancelado';
  return status || 'Snapshot';
}

function dispatchStatusClass(order: ArchiveOrder) {
  if (isRealDispatchedOrder(order)) return 'border-emerald-200 bg-emerald-50 text-emerald-700';
  const status = cleanText(order.status).toUpperCase();
  if (status.includes('PENDIENTE')) return 'border-amber-200 bg-amber-50 text-amber-700';
  if (status === 'CANCELADO') return 'border-rose-200 bg-rose-50 text-rose-700';
  return 'border-slate-200 bg-slate-50 text-slate-600';
}

function dispatchWarehouse(order: ArchiveOrder) {
  const movementType = cleanText(order.movementType).toLowerCase();
  if (movementType === 'traspaso') {
    return `${cleanText(order.transferOrigin || order.sourceWarehouse) || 'Origen sin registrar'} → ${cleanText(order.transferDestination) || 'Destino sin registrar'}`;
  }
  return cleanText(order.sourceWarehouse || order.transferOrigin) || 'Bodega sin registrar';
}

function normalizeStockLookupPart(value: unknown) {
  return cleanText(value)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function stockLookupKey(row: Partial<InventoryDailyManualStockRow>) {
  return [
    normalizeStockLookupPart(row.producto),
    normalizeStockLookupPart(row.lote),
    normalizeStockLookupPart(row.bodega || 'CANET'),
  ].join('|');
}

function buildLunarisStockLookup(snapshot: InventoryStockControlSnapshot | null | undefined) {
  const lookup = new Map<string, number>();
  const rows = Array.isArray(snapshot?.canetVisibleStockRows) ? snapshot.canetVisibleStockRows : [];
  rows.forEach((row) => {
    const producto = cleanText(row.producto);
    const lote = cleanText(row.lote);
    const bodega = cleanText(row.bodega) || 'CANET';
    if (!producto || !lote || normalizeStockLookupPart(bodega) !== 'CANET') return;
    lookup.set(stockLookupKey({ producto, lote, bodega: 'CANET' }), Number(row.stock ?? row.stockTotal ?? 0));
  });
  return lookup;
}

function countStockDifferences(stockRows: ReturnType<typeof getStockRows>) {
  return stockRows.filter((row) => (
    (row.diffPhysical !== null && Math.abs(Number(row.diffPhysical)) > 0.000001)
    || (row.diffZoho !== null && Math.abs(Number(row.diffZoho)) > 0.000001)
    || (row.diffPhysicalZoho !== null && Math.abs(Number(row.diffPhysicalZoho)) > 0.000001)
  )).length;
}

function InventoryWorkflowPanel({
  report,
  stockRows,
}: {
  report: InventoryDailyReport;
  stockRows: ReturnType<typeof getStockRows>;
}) {
  const reviews = report.reviews || ({} as NonNullable<InventoryDailyReport['reviews']>);
  const missingPhysical = stockRows.filter((row) => row.physical === '').length;
  const missingZoho = stockRows.filter((row) => row.zoho === '').length;
  const differences = countStockDifferences(stockRows);
  const physicalDone = stockRows.length > 0 && missingPhysical === 0 && reviews.anabella?.status === 'conforme';
  const zohoDone = physicalDone && missingZoho === 0 && reviews.itzi?.status === 'conforme';
  const reconciliationDone = zohoDone && reviews.heidy?.status === 'conforme';
  const steps = [
    {
      title: 'Control creado',
      detail: `${stockRows.length} fila(s) CANET cargadas desde Control de Stock.`,
      done: true,
      tone: 'emerald',
    },
    {
      title: 'Físico Anabela / Fer',
      detail: missingPhysical > 0 ? `Faltan ${missingPhysical} físico(s).` : 'Físico completo; falta guardar conforme si no aparece cerrado.',
      done: physicalDone,
      tone: physicalDone ? 'emerald' : 'sky',
    },
    {
      title: 'Zoho / movimientos Itzi',
      detail: !physicalDone ? 'Se puede ir revisando, pero físico aún no está cerrado.' : (missingZoho > 0 ? `Faltan ${missingZoho} valor(es) Zoho.` : 'Zoho completo; falta guardar conforme si no aparece cerrado.'),
      done: zohoDone,
      tone: zohoDone ? 'emerald' : 'sky',
    },
    {
      title: 'Conciliación Heidi',
      detail: !zohoDone ? 'Queda esperando físico y Zoho completos.' : (differences > 0 ? `${differences} diferencia(s) para revisar.` : 'Sin diferencias pendientes.'),
      done: reconciliationDone,
      tone: reconciliationDone ? 'emerald' : differences > 0 ? 'amber' : 'sky',
    },
  ];

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-2">
        <ClipboardCheck size={18} className="text-teal-700" />
        <h2 className="text-lg font-black text-slate-950">Orden del control</h2>
      </div>
      <div className="mt-4 grid gap-3 lg:grid-cols-4">
        {steps.map((step, index) => (
          <div key={step.title} className={classNames('rounded-xl border p-3', step.done ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200 bg-slate-50')}>
            <div className="flex items-start justify-between gap-2">
              <span className={classNames('inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-black', step.done ? 'bg-emerald-600 text-white' : 'bg-white text-slate-500')}>
                {index + 1}
              </span>
              <span className={classNames('rounded-full border px-2 py-0.5 text-[10px] font-black', statusClass(step.tone))}>
                {step.done ? 'Listo' : 'Pendiente'}
              </span>
            </div>
            <h3 className="mt-3 text-sm font-black text-slate-950">{step.title}</h3>
            <p className="mt-1 text-xs font-semibold text-slate-600">{step.detail}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function ReviewCard({
  report,
  reviewerKey,
  currentUserName,
  isAdmin,
  onChange,
}: {
  report: InventoryDailyReport;
  reviewerKey: InventoryDailyReviewerKey;
  currentUserName: string;
  isAdmin: boolean;
  onChange: (patch: { status?: InventoryDailyReviewStatus; comment?: string }) => void;
}) {
  const review = report.reviews?.[reviewerKey];
  const editable = canReview(currentUserName, isAdmin, reviewerKey);
  const status = review?.status || 'pending';
  const comment = review?.comment || '';

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">{review?.responsibility}</p>
          <h3 className="mt-1 text-sm font-black text-slate-950">{review?.label}</h3>
        </div>
        <span className={classNames('rounded-full border px-3 py-1 text-xs font-black', reviewStatusClass(review?.status || 'pending'))}>
          {reviewStatusLabel(review?.status || 'pending')}
        </span>
      </div>
      <div className="mt-4 grid gap-2">
        <select
          value={status}
          aria-label={`Estado de revisión de ${review?.label}`}
          onChange={(event) => onChange({ status: event.target.value as InventoryDailyReviewStatus })}
          disabled={!editable}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 disabled:bg-slate-50"
        >
          <option value="pending">Pendiente</option>
          <option value="conforme">Conforme</option>
          <option value="waiting">En espera</option>
          <option value="issue">Incidencia</option>
        </select>
        <textarea
          value={comment}
          aria-label={`Observación de revisión de ${review?.label}`}
          onChange={(event) => onChange({ comment: event.target.value })}
          disabled={!editable}
          placeholder="Observación de revisión"
          className="min-h-[64px] rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 disabled:bg-slate-50"
        />
        <p className="text-xs text-slate-500">La revisión se guarda automáticamente.</p>
      </div>
      {review?.reviewedAt && (
        <p className="mt-3 text-xs font-semibold text-slate-500">
          Última revisión: {new Date(review.reviewedAt).toLocaleString('es-ES')}
        </p>
      )}
    </div>
  );
}

function DispatchDayFolder({
  day,
  loading,
  selectedDateKey,
}: {
  day?: BillingArchiveEntry;
  loading: boolean;
  selectedDateKey: string;
}) {
  const orders = Array.isArray(day?.orders) ? day.orders : [];
  const realDispatches = orders.filter(isRealDispatchedOrder);
  const snapshots = orders.filter((order) => !isRealDispatchedOrder(order));

  return (
    <details className="rounded-xl border border-teal-100 bg-teal-50/30" open>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="rounded-xl bg-white p-2 text-teal-700 shadow-sm">
            <FileText size={17} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-slate-950">Carpeta despachos del día</h3>
            <p className="truncate text-xs font-semibold text-slate-500">
              {formatDate(selectedDateKey)} · {orders.length} registro(s)
            </p>
          </div>
        </div>
        <span className="rounded-lg border border-teal-100 bg-white px-2 py-1 text-[11px] font-black text-teal-700">
          Ver / ocultar
        </span>
      </summary>

      <div className="border-t border-teal-100 p-4">
        {loading ? (
          <p className="rounded-xl border border-dashed border-slate-200 bg-white p-3 text-sm font-semibold text-slate-500">
            Cargando despachos guardados...
          </p>
        ) : orders.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 bg-white p-3 text-sm font-semibold text-slate-500">
            No hay despachos archivados para esta fecha.
          </p>
        ) : (
          <div className="grid gap-3 xl:grid-cols-2">
            {[
              { title: `Despachos reales (${realDispatches.length})`, list: realDispatches },
              { title: `Archivo diario / pendientes (${snapshots.length})`, list: snapshots },
            ].map((group) => (
              <div key={group.title} className="space-y-2 rounded-xl bg-white p-3">
                <h4 className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">{group.title}</h4>
                {group.list.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs font-semibold text-slate-500">
                    Sin registros en esta sección.
                  </p>
                ) : (
                  group.list.map((order) => (
                    <details key={order.id} className="rounded-lg border border-slate-200 bg-slate-50">
                      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-black text-slate-900">
                            {order.invoiceNumber || order.sourceFileName || 'Despacho sin número'}
                          </p>
                          <p className="truncate text-xs font-semibold text-slate-500">
                            {order.customerName || 'Cliente sin registrar'} · {dispatchWarehouse(order)}
                          </p>
                        </div>
                        <span className={classNames('shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-black', dispatchStatusClass(order))}>
                          {dispatchStatusLabel(order)}
                        </span>
                      </summary>
                      <div className="space-y-2 border-t border-slate-200 px-3 py-2">
                        {(order.lines || []).map((line, index) => (
                          <div key={`${order.id}-${index}`} className="grid gap-2 rounded-md bg-white px-2 py-2 text-xs font-semibold text-slate-600 sm:grid-cols-[1fr_96px_80px]">
                            <span className="min-w-0 truncate font-black text-slate-800">{line.productCode || line.productRaw || 'Producto'}</span>
                            <span>Lote {line.lote || 'pendiente'}</span>
                            <span>{Number(line.quantity || 0).toLocaleString('es-ES')} uds</span>
                          </div>
                        ))}
                        {(order.lines || []).length === 0 && (
                          <p className="text-xs font-semibold text-slate-500">Sin líneas leídas en este despacho.</p>
                        )}
                      </div>
                    </details>
                  ))
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function SimpleTable({
  title,
  rows,
  empty,
  addLabel,
  onChange,
  clientMode = false,
  supportMode = false,
}: {
  title: string;
  rows: Array<InventoryDailySimpleRow | InventoryDailyClientRow>;
  empty: string;
  addLabel: string;
  onChange: (updater: (rows: Array<InventoryDailySimpleRow | InventoryDailyClientRow>) => Array<InventoryDailySimpleRow | InventoryDailyClientRow>) => void;
  clientMode?: boolean;
  supportMode?: boolean;
}) {
  const addRow = () => {
    onChange((rows) => [
      ...rows,
      supportMode
        ? { id: uid('support'), concepto: '', detalle: '', responsable: '', observation: '' }
        : clientMode
        ? { id: uid('client'), cliente: '', pedidos: '', productos: '', observation: '' }
        : { id: uid('row'), producto: '', lote: '', cantidad: '', cliente: '', origen: '', destino: '', observation: '' },
    ]);
  };
  const patchRow = (id: string, patch: Record<string, string>) => {
    onChange((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };
  const removeRow = (id: string) => onChange((rows) => rows.filter((row) => row.id !== id));

  return (
    <div className="rounded-xl border border-slate-100 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">{title}</h3>
        <button type="button" onClick={addRow} className="inline-flex items-center gap-1 rounded-full border border-teal-200 px-2 py-1 text-[11px] font-black text-teal-700 hover:bg-teal-50">
          <Plus size={13} />
          {addLabel}
        </button>
      </div>
      <div className="mt-3 space-y-2">
        {rows.map((row) => (
          <div key={row.id} className="grid gap-2 rounded-lg border border-slate-100 bg-slate-50 p-2 text-xs sm:grid-cols-5">
            {supportMode ? (
              <>
                <input value={(row as InventoryDailySimpleRow).concepto ?? (row as InventoryDailySimpleRow).producto ?? ''} onChange={(event) => patchRow(row.id, { concepto: event.target.value, producto: event.target.value })} placeholder="Concepto" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailySimpleRow).detalle ?? (row as InventoryDailySimpleRow).observation ?? ''} onChange={(event) => patchRow(row.id, { detalle: event.target.value, observation: event.target.value })} placeholder="Detalle" className="rounded-md border border-slate-200 px-2 py-1 sm:col-span-2" />
                <input value={(row as InventoryDailySimpleRow).responsable ?? (row as InventoryDailySimpleRow).cliente ?? ''} onChange={(event) => patchRow(row.id, { responsable: event.target.value, cliente: event.target.value })} placeholder="Responsable" className="rounded-md border border-slate-200 px-2 py-1" />
              </>
            ) : clientMode ? (
              <>
                <input value={(row as InventoryDailyClientRow).cliente || ''} onChange={(event) => patchRow(row.id, { cliente: event.target.value })} placeholder="Cliente" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailyClientRow).pedidos || ''} onChange={(event) => patchRow(row.id, { pedidos: event.target.value })} placeholder="Pedidos" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailyClientRow).productos || ''} onChange={(event) => patchRow(row.id, { productos: event.target.value })} placeholder="Productos" className="rounded-md border border-slate-200 px-2 py-1 sm:col-span-2" />
              </>
            ) : (
              <>
                <input value={(row as InventoryDailySimpleRow).producto || ''} onChange={(event) => patchRow(row.id, { producto: event.target.value })} placeholder="Producto" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailySimpleRow).lote || ''} onChange={(event) => patchRow(row.id, { lote: event.target.value })} placeholder="Lote" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailySimpleRow).cantidad || ''} onChange={(event) => patchRow(row.id, { cantidad: event.target.value })} placeholder="Cantidad" className="rounded-md border border-slate-200 px-2 py-1" />
                <input value={(row as InventoryDailySimpleRow).cliente ?? (row as InventoryDailySimpleRow).destino ?? ''} onChange={(event) => patchRow(row.id, { cliente: event.target.value, destino: event.target.value })} placeholder="Cliente/destino" className="rounded-md border border-slate-200 px-2 py-1" />
              </>
            )}
            <button type="button" onClick={() => removeRow(row.id)} className="inline-flex items-center justify-center rounded-md border border-rose-100 bg-white px-2 py-1 text-rose-600 hover:bg-rose-50">
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {rows.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs font-semibold text-slate-500">{empty}</p>}
      </div>
    </div>
  );
}

function StockControlTable({
  rows,
  onChange,
  lunarisStockLookup,
}: {
  rows: InventoryDailyManualStockRow[];
  onChange: (updater: (rows: InventoryDailyManualStockRow[]) => InventoryDailyManualStockRow[]) => void;
  lunarisStockLookup: Map<string, number>;
}) {
  const addRow = () => onChange((rows) => [...rows, { id: uid('stock'), producto: '', lote: '', bodega: 'CANET', lunaris: '', physical: '', zoho: '', observation: '' }]);
  const patchRow = (id: string, patch: Partial<InventoryDailyManualStockRow>) => onChange((rows) => rows.map((row) => {
    if (row.id !== id) return row;
    const next = { ...row, ...patch };
    const identityChanged = patch.producto !== undefined || patch.lote !== undefined || patch.bodega !== undefined;
    if (!identityChanged) return next;
    const lookupValue = lunarisStockLookup.get(stockLookupKey(next));
    if (lookupValue === undefined) return next;
    const previousAutoValue = lunarisStockLookup.get(stockLookupKey(row));
    const currentLunaris = cleanText(row.lunaris);
    const canReplace = !currentLunaris || (
      previousAutoValue !== undefined
      && Math.abs(toNumber(currentLunaris) - previousAutoValue) < 0.000001
    );
    return canReplace ? { ...next, lunaris: String(lookupValue) } : next;
  }));
  const removeRow = (id: string) => onChange((rows) => rows.filter((row) => row.id !== id));
  const decorated = rows.map((row) => {
    const lunaris = toNumber(row.lunaris);
    const physical = row.physical || '';
    const zoho = row.zoho || '';
    return {
      row,
      diffPhysical: physical === '' ? null : toNumber(physical) - lunaris,
      diffZoho: zoho === '' ? null : toNumber(zoho) - lunaris,
      diffPhysicalZoho: physical === '' || zoho === '' ? null : toNumber(physical) - toNumber(zoho),
    };
  });

  return (
    <div className="rounded-2xl border border-teal-100 bg-teal-50/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.18em] text-teal-700">Stock del día</p>
          <h2 className="text-lg font-black text-slate-950">Control editable Lunaris · Físico · Zoho</h2>
        </div>
        <button type="button" onClick={addRow} className="inline-flex items-center gap-2 rounded-xl border border-teal-200 bg-white px-3 py-2 text-xs font-black text-teal-700 hover:bg-teal-50">
          <Plus size={14} />
          Fila stock
        </button>
      </div>
      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-[980px] text-left text-xs">
          <thead className="bg-slate-50 text-[11px] font-black uppercase tracking-widest text-slate-500">
            <tr>
              <th className="px-3 py-2">Producto</th>
              <th className="px-3 py-2">Lote</th>
              <th className="px-3 py-2">Bodega</th>
              <th className="px-3 py-2">Lunaris</th>
              <th className="px-3 py-2">Físico</th>
              <th className="px-3 py-2">OK físico</th>
              <th className="px-3 py-2">Zoho</th>
              <th className="px-3 py-2">OK Zoho</th>
              <th className="px-3 py-2">L-F</th>
              <th className="px-3 py-2">L-Z</th>
              <th className="px-3 py-2">F-Z</th>
              <th className="px-3 py-2">Observación</th>
              <th className="px-3 py-2">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {decorated.map(({ row, diffPhysical, diffZoho, diffPhysicalZoho }) => (
              <tr key={row.id}>
                <td className="px-2 py-2"><input aria-label={`Producto · ${row.id}`} value={row.producto || ''} onChange={(event) => patchRow(row.id, { producto: event.target.value })} className="w-28 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-2 py-2"><input aria-label={`Lote · ${row.id}`} value={row.lote || ''} onChange={(event) => patchRow(row.id, { lote: event.target.value })} className="w-24 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-2 py-2"><input aria-label={`Bodega · ${row.id}`} value={row.bodega || ''} onChange={(event) => patchRow(row.id, { bodega: event.target.value })} className="w-24 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-2 py-2"><input aria-label={`Lunaris · ${row.id}`} value={row.lunaris || ''} onChange={(event) => patchRow(row.id, { lunaris: event.target.value })} className="w-20 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-2 py-2"><input aria-label={`Físico · ${row.id}`} value={row.physical || ''} onChange={(event) => patchRow(row.id, { physical: event.target.value })} className="w-20 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-3 py-2 text-center">{diffPhysical !== null && Math.abs(diffPhysical) < 0.000001 ? '✓' : '—'}</td>
                <td className="px-2 py-2"><input aria-label={`Zoho · ${row.id}`} value={row.zoho || ''} onChange={(event) => patchRow(row.id, { zoho: event.target.value })} className="w-20 rounded-md border border-slate-200 px-2 py-1 font-semibold" /></td>
                <td className="px-3 py-2 text-center">{diffZoho !== null && Math.abs(diffZoho) < 0.000001 ? '✓' : '—'}</td>
                <td className={classNames('px-3 py-2 font-black', diffClass(diffPhysical))}>{formatDiff(diffPhysical)}</td>
                <td className={classNames('px-3 py-2 font-black', diffClass(diffZoho))}>{formatDiff(diffZoho)}</td>
                <td className={classNames('px-3 py-2 font-black', diffClass(diffPhysicalZoho))}>{formatDiff(diffPhysicalZoho)}</td>
                <td className="px-2 py-2"><input aria-label={`Observación · ${row.id}`} value={row.observation || ''} onChange={(event) => patchRow(row.id, { observation: event.target.value })} placeholder="Observación" className="w-32 rounded-md border border-slate-200 px-2 py-1" /></td>
                <td className="px-2 py-2">
                  <button type="button" onClick={() => removeRow(row.id)} className="rounded-md border border-rose-100 px-2 py-1 text-rose-600 hover:bg-rose-50"><Trash2 size={14} /></button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={13} className="px-3 py-6 text-center text-sm font-semibold text-slate-500">Sin filas de stock. Usa Fila stock o genera snapshot desde Control de Stock.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function InventoryDailyEventsPage() {
  const { currentUser } = useAuth();
  const todayKey = toDateKey(new Date());
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [updating, setUpdating] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<{ date: string; error: boolean; message: string } | null>(null);
  const {
    reports,
    inventorySnapshot,
    dispatchArchive,
    archiveLoading,
    archiveSync,
    createEventForDate,
    createFreshEventForDate,
    deleteEventForDate,
    updateReview,
    updateNotes,
    updateManualTable,
    loading,
    persistence,
    restoreReport,
  } = useInventoryDailyEvents(currentUser?.id);
  const currentReport = useMemo(
    () => reports.find((report) => report.dateKey === selectedDateKey) || null,
    [reports, selectedDateKey],
  );
  const selectedArchiveDay = useMemo(
    () => (Array.isArray(dispatchArchive) ? dispatchArchive : []).find((day) => day.dateKey === selectedDateKey) as BillingArchiveEntry | undefined,
    [dispatchArchive, selectedDateKey],
  );
  const lunarisStockLookup = useMemo(
    () => buildLunarisStockLookup(inventorySnapshot),
    [inventorySnapshot],
  );
  const currentStatus = getInventoryDailyStatus(currentReport);
  React.useEffect(() => {
    if (!updateNotice) return;
    const timer = window.setTimeout(() => setUpdateNotice(null), 12000);
    return () => window.clearTimeout(timer);
  }, [updateNotice, selectedDateKey]);
  const currentUserName = currentUser?.name || '';
  const stockRows = getStockRows(currentReport);
  const stockDiffs = countStockDifferences(stockRows);
  const unavailable = loading || !!persistence.syncError;
  const handleCreate = async () => {
    if (updating || unavailable) return;
    setUpdating(true);
    setUpdateNotice(null);
    try {
      const { sameDayStock } = await createEventForDate(selectedDateKey);
      await persistence.flush();
      setUpdateNotice({ date: selectedDateKey, error: false, message: sameDayStock
        ? 'Control actualizado y guardado.'
        : 'Movimientos actualizados y guardados. Se conservó el stock del control porque no hay datos de stock nuevos para esta fecha.' });
    } catch {
      setUpdateNotice({ date: selectedDateKey, error: true, message: 'No se pudo confirmar la actualización. Conserva esta pestaña abierta y vuelve a intentarlo cuando haya conexión.' });
    } finally {
      setUpdating(false);
    }
  };

  const handleCreateFresh = () => {
    if (currentReport && !window.confirm('¿Crear un control nuevo para esta fecha? Se reiniciarán filas, revisiones y notas de este control.')) return;
    createFreshEventForDate(selectedDateKey);
  };

  const handleDelete = () => {
    if (!currentReport) return;
    if (!window.confirm(`¿Eliminar el control de inventario de ${selectedDateKey}?`)) return;
    deleteEventForDate(selectedDateKey);
  };

  const tables = currentReport?.manualTables || {};
  const tracking = useInventoryDeliveries(currentUser?.id, dispatchArchive, reports);
  const shipments = tracking.items.filter(item => item.dateKey === selectedDateKey);
  const deliveryLoading = loading || archiveLoading || tracking.queueLoading || tracking.loading;
  const deliveryError = !!(archiveSync.syncError || persistence.syncError || tracking.queueSync.syncError || tracking.save.syncError || tracking.save.error);
  const retryDeliveries = () => {
    archiveSync.refresh();
    persistence.refresh();
    tracking.queueSync.refresh();
    tracking.save.refresh();
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 lg:px-8">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.18em] text-teal-700">Inventario diario</p>
            <h1 className="mt-2 text-3xl font-black text-slate-950">Controles diarios de inventario</h1>
            <p className="mt-2 max-w-3xl text-sm font-semibold text-slate-600">
              Anabela crea el control, Itzi valida movimientos/Zoho y Heidy valida conciliación. La plantilla se alimenta de despachos y Control de Stock, pero permite correcciones manuales guardadas.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 lg:max-w-xs lg:justify-end">
            <input
              type="date"
              value={selectedDateKey}
              onChange={(event) => setSelectedDateKey(event.target.value || todayKey)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-700"
            />
            {currentReport ? (
              <>
                <button
                  type="button"
                  onClick={handleCreate}
                  disabled={updating || unavailable}
                  className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-black text-white shadow-sm hover:bg-teal-800 disabled:opacity-50"
                >
                  <CalendarClock size={16} />
                  {updating ? 'Actualizando…' : 'Actualizar control'}
                </button>
                <button
                  type="button"
                  onClick={handleCreateFresh}
                  disabled={updating || unavailable}
                  className="inline-flex items-center gap-2 rounded-xl border border-teal-200 bg-white px-4 py-2 text-sm font-black text-teal-700 shadow-sm hover:bg-teal-50"
                >
                  <Plus size={16} />
                  Crear control nuevo
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={updating || unavailable}
                  className="inline-flex items-center gap-2 rounded-xl border border-rose-100 bg-white px-4 py-2 text-sm font-black text-rose-600 shadow-sm hover:bg-rose-50"
                >
                  <Trash2 size={16} />
                  Eliminar control
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleCreateFresh}
                disabled={updating || unavailable}
                className="inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-black text-white shadow-sm hover:bg-teal-800"
              >
                <CalendarClock size={16} />
                Crear control inventario diario
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="sticky top-16 z-20 bg-white shadow-sm">
        {(tracking.save.status === 'idle' || persistence.status !== 'idle' || persistence.syncError) &&
          <SharedSaveStatus persistence={persistence} />}
        {(tracking.save.status !== 'idle' || tracking.save.syncError) &&
          <div className="flex items-center gap-2 text-sm font-bold text-slate-800">Entregas<SharedSaveStatus persistence={tracking.save} /></div>}
        {updateNotice?.date === selectedDateKey && !persistence.syncError && persistence.status !== 'saving' && persistence.status !== 'error' && (
          <p role={updateNotice.error ? 'alert' : 'status'} className={classNames('px-3 py-2 text-sm font-bold', updateNotice.error ? 'text-amber-900' : 'text-teal-800')}>
            {updateNotice.message}
          </p>
        )}
      </div>
      <InventoryDailyRecovery key={selectedDateKey} dateKey={selectedDateKey} onRestore={restoreReport} />

      <details className="rounded-2xl border border-slate-200 bg-white shadow-sm" open>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5">
          <div className="flex items-center gap-2">
            <History size={18} className="text-slate-500" />
            <div>
              <h2 className="text-lg font-black text-slate-950">Histórico de controles</h2>
              <p className="text-sm font-semibold text-slate-500">Elige un día y el formulario se actualiza con ese control.</p>
            </div>
          </div>
          <span className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-600">
            {unavailable ? 'Sin confirmar' : `${reports.length} control(es)`}
          </span>
        </summary>
        <div className="grid gap-2 border-t border-slate-100 p-5 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          {reports.slice(0, 12).map((report) => {
            const status = getInventoryDailyStatus(report);
            const selected = report.dateKey === selectedDateKey;
            return (
              <button
                key={report.id}
                type="button"
                onClick={() => setSelectedDateKey(report.dateKey)}
                className={classNames(
                  'rounded-xl border px-3 py-2 text-left transition hover:bg-slate-50',
                  selected ? 'border-teal-300 bg-teal-50' : 'border-slate-200 bg-white',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-black text-slate-800">{report.dateKey}</span>
                  <span className={classNames('rounded-full border px-2 py-0.5 text-[11px] font-black', statusClass(status.tone))}>{status.label}</span>
                </div>
              </button>
            );
          })}
          {!unavailable && reports.length === 0 && (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-500">
              Todavía no hay eventos guardados.
            </p>
          )}
        </div>
      </details>

      <PendingDeliveries tracking={tracking} today={todayKey} busy={deliveryLoading} error={deliveryError} retry={retryDeliveries} />

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.14em] text-slate-500">{formatDate(selectedDateKey)}</p>
            <h2 className="mt-1 text-2xl font-black text-slate-950">Control inventario diario</h2>
            <p className="mt-2 text-xs font-black uppercase tracking-wide text-slate-500">
              Stock: {inventorySnapshot?.updatedAt ? new Date(inventorySnapshot.updatedAt).toLocaleString('es-ES') : 'sin snapshot guardado'}
            </p>
          </div>
          <span className={classNames('rounded-full border px-3 py-1 text-xs font-black', statusClass(currentStatus.tone))}>
            {unavailable ? 'Pendiente de sincronizar' : currentStatus.label}
          </span>
        </div>

        {!currentReport ? (
          <div className="mt-5 space-y-3">
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-sm font-semibold text-slate-600">
            {loading ? 'Cargando control…' : persistence.syncError ? 'Esperando conexión para cargar el control de esta fecha.' : 'No hay control para esta fecha todavía. Crea el control para cargar la plantilla y activar las tres revisiones.'}
          </div>
          {shipments.length > 0 && <DailyShipments key={selectedDateKey} items={shipments} tracking={tracking} />}
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                <Truck className="text-teal-700" size={20} />
                <p className="mt-3 text-2xl font-black text-slate-950">{shipments.filter(item => !item.manual && !tracking.receipts[item.key]?.received).length}</p>
                <p className="text-xs font-black uppercase tracking-wide text-slate-500">Envíos pendientes del día</p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                <Boxes className="text-teal-700" size={20} />
                <p className="mt-3 text-2xl font-black text-slate-950">{stockRows.length}</p>
                <p className="text-xs font-black uppercase tracking-wide text-slate-500">Filas de stock</p>
              </div>
              <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                <AlertTriangle className={stockDiffs > 0 ? 'text-amber-600' : 'text-emerald-600'} size={20} />
                <p className="mt-3 text-2xl font-black text-slate-950">{stockDiffs}</p>
                <p className="text-xs font-black uppercase tracking-wide text-slate-500">Diferencias</p>
              </div>
            </div>

            <DispatchDayFolder day={selectedArchiveDay} loading={archiveLoading} selectedDateKey={selectedDateKey} />

            <InventoryWorkflowPanel report={currentReport} stockRows={stockRows} />

            <DailyShipments key={selectedDateKey} items={shipments} tracking={tracking}
              onChange={(updater, dispatchRow) => updateManualTable(selectedDateKey, 'shipments', updater, dispatchRow)} />
            <div className="grid gap-3 xl:grid-cols-2">
              <SimpleTable
                title="Traspasos"
                rows={tables.transfers || []}
                empty="Sin traspasos registrados."
                addLabel="Fila"
                onChange={(rows) => updateManualTable(selectedDateKey, 'transfers', rows)}
              />
              <SimpleTable
                title="Ensamblajes"
                rows={tables.assemblies || []}
                empty="Sin ensamblajes registrados."
                addLabel="Fila"
                onChange={(rows) => updateManualTable(selectedDateKey, 'assemblies', rows)}
              />
              <SimpleTable
                title="Soporte del día"
                supportMode
                rows={tables.support || []}
                empty="Sin soporte registrado."
                addLabel="Soporte"
                onChange={(rows) => updateManualTable(selectedDateKey, 'support', rows)}
              />
            </div>

            <StockControlTable
              rows={tables.stock || []}
              lunarisStockLookup={lunarisStockLookup}
              onChange={(rows) => updateManualTable(selectedDateKey, 'stock', rows)}
            />

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-black uppercase tracking-[0.14em] text-slate-600">Notas del evento</h3>
                <span className="text-xs text-slate-500">Guardado automático</span>
              </div>
              <textarea
                value={currentReport.notes || ''}
                onChange={(event) => updateNotes(selectedDateKey, event.target.value)}
                placeholder="Observaciones generales del evento diario"
                className="mt-3 min-h-[78px] w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
              />
            </div>

            <div className="grid gap-3 lg:grid-cols-3">
              {(['anabella', 'itzi', 'heidy'] as InventoryDailyReviewerKey[]).map((reviewerKey) => (
                <ReviewCard
                  key={`${currentReport.id}:${reviewerKey}`}
                  report={currentReport}
                  reviewerKey={reviewerKey}
                  currentUserName={currentUserName}
                  isAdmin={!!currentUser?.isAdmin}
                  onChange={(patch) => updateReview(selectedDateKey, reviewerKey, patch)}
                />
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
