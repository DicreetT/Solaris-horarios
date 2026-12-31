import { useMemo, useState } from 'react';
import { Check, ChevronDown, PackageCheck, Plus, Trash2 } from 'lucide-react';
import type { InventoryDailyReport, InventoryDailySimpleRow as Row } from '../hooks/useInventoryDailyEvents';
import { useDeliveryReceipts } from '../hooks/useDeliveryReceipts';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import {
  collectDeliveries, hasDeliveryData, receiptUpdates,
  type BillingArchiveEntry, type Delivery, type DispatchOrder,
} from '../utils/inventoryDeliveries';

export function useInventoryDeliveries(userId: string, archives: BillingArchiveEntry[], reports: InventoryDailyReport[]) {
  const [queue, , queueLoading, queueSync] = useSharedJsonState<DispatchOrder[]>('facturacion_orders_v1', [], {
    userId, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false, pollIntervalMs: 15000,
  });
  const [receipts, setReceipts, loading, save] = useDeliveryReceipts(userId);
  const [last, setLast] = useState('');
  const items = useMemo(() => collectDeliveries(archives, queue, reports), [archives, queue, reports]);
  const mark = (item: Delivery, received: boolean) => {
    const at = new Date().toISOString();
    setReceipts(prev => receiptUpdates(prev, [item], received, userId, at));
    setLast(received ? item.key : '');
  };
  return {
    items, receipts, save, mark, last, queueSync, queueLoading, loading,
    disabled: loading || !!save.syncError,
  };
}

type Tracking = ReturnType<typeof useInventoryDeliveries>;

function ReceiptButton({ item, tracking }: { item: Delivery; tracking: Tracking }) {
  return <button type="button" aria-label={'Marcar como recibido · ' + (item.invoice || item.customer || 'envío')}
    disabled={tracking.disabled || !hasDeliveryData(item)}
    onClick={() => tracking.mark(item, true)}
    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-teal-300 bg-white px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-50 disabled:opacity-50">
    <Check size={14} /> Recibido
  </button>;
}

function UndoReceipt({ tracking, items }: { tracking: Tracking; items: Delivery[] }) {
  const last = items.find(item => item.key === tracking.last && tracking.receipts[item.key]?.received);
  if (!last) return null;
  return <p className="rounded-lg bg-teal-50 p-2 text-teal-900">Marcado como recibido · {last.customer} {last.invoice}
    <button type="button" className="ml-2 font-bold underline" disabled={tracking.disabled} onClick={() => tracking.mark(last, false)}>Deshacer</button>
  </p>;
}

const products = (item: Delivery) => item.rows.map(row => [row.cantidad, row.producto, row.lote].filter(Boolean).join(' ')).filter(Boolean).join(' · ');
const reference = (item: Delivery) => [item.transfer ? 'Traspaso' : item.manual ? 'Manual' : 'Despacho', item.invoice].filter(Boolean).join(' · ');

function age(date: string, today: string) {
  const days = Math.round((Date.parse(today) - Date.parse(date)) / 86400000);
  return days === 0 ? 'Hoy' : days === 1 ? 'Ayer' : days > 1 ? 'Hace ' + days + ' días' : '';
}

export function PendingDeliveries({ tracking, today, busy, error, retry }: {
  tracking: Tracking; today: string; busy: boolean; error: boolean; retry: () => void;
}) {
  const [search, setSearch] = useState('');
  const pending = tracking.items.filter(item => !item.manual && !tracking.receipts[item.key]?.received);
  const matches = pending.filter(item => [item.customer, reference(item), item.warehouse, item.dateKey, products(item)]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const [limit, setLimit] = useState(50);
  return <details className="group rounded-2xl border border-slate-200 bg-white shadow-sm">
    <summary className="flex cursor-pointer list-none items-center gap-2 p-4 sm:gap-3 sm:p-5">
      <PackageCheck size={20} className="shrink-0 text-teal-700" />
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-black text-slate-950">Entregas pendientes</h2>
        <p className="text-sm font-semibold text-slate-500">Envíos de todas las fechas sin confirmar, del más antiguo al más reciente.</p>
      </div>
      <span className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-black text-amber-900">
        {error ? 'Sin confirmar' : busy ? 'Cargando…' : pending.length}
      </span>
      <ChevronDown size={17} className="shrink-0 text-slate-500 group-open:rotate-180" />
    </summary>
    <div className="space-y-3 border-t border-slate-100 p-4 text-sm text-slate-700">
      <p>Comprueba la entrega con el transportista y marca «Recibido» una vez por pedido. Al confirmarlo, desaparece de pendientes y la entrega queda reflejada en los movimientos de Canet.</p>
      {error && <p role="alert" className="text-amber-900">Puede faltar información. <button type="button" className="font-bold underline" onClick={retry}>Volver a consultar</button></p>}
      <UndoReceipt tracking={tracking} items={tracking.items} />
      <input type="search" aria-label="Buscar entregas pendientes" placeholder="Buscar cliente, factura, lote o bodega" value={search}
        onChange={event => { setSearch(event.target.value); setLimit(50); }} className="w-full rounded-lg border border-slate-200 px-3 py-2 sm:max-w-sm" />
      <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
        {matches.slice(0, limit).map(item => <li key={item.key} className="flex flex-wrap items-center gap-3 py-3 pr-2">
          <div className="w-28 text-xs"><strong className="text-amber-900">{age(item.dateKey, today)}</strong>
            <p>{item.dateKey.split('-').reverse().join('/')}</p></div>
          <div className="min-w-[140px] flex-1 break-words">
            <p className="font-bold text-slate-900">{item.customer || 'Sin cliente'} · {reference(item)}</p>
            <p className="text-xs text-slate-600">{products(item)}</p>
          </div>
          <div className="min-w-28 text-xs">
            <p className="font-semibold text-slate-500">Bodega de salida</p>
            <p className="font-bold text-teal-900">{item.warehouse || 'Sin registrar'}</p>
          </div>
          <ReceiptButton item={item} tracking={tracking} />
        </li>)}
        {matches.length > limit && <li><button type="button" className="py-2 font-bold text-teal-800 underline" onClick={() => setLimit(n => n + 50)}>Mostrar más pendientes</button></li>}
      </ul>
      {!matches.length && !busy && !error && <p>{pending.length ? 'Sin coincidencias.' : 'No hay entregas pendientes.'}</p>}
    </div>
  </details>;
}

const fields = [['producto', 'Producto'], ['lote', 'Lote'], ['cantidad', 'Cantidad'], ['cliente', 'Cliente/destino']] as const;

export function DailyShipments({ items, tracking, onChange }: {
  items: Delivery[]; tracking: Tracking; onChange?: (update: (rows: Row[]) => Row[], dispatchRow?: Row) => void;
}) {
  const pending = items.filter(item => !item.manual && !tracking.receipts[item.key]?.received);
  const manual = items.filter(item => item.manual);
  const [showManual, setShowManual] = useState(false);
  const patch = (item: Delivery, row: Row, field: string, value: string) => onChange?.(rows => {
    const change = { [field]: value, ...(field === 'cliente' ? { destino: value } : {}) };
    return rows.map(r => r.id === row.id ? { ...r, ...change } : r);
  }, item.manual ? undefined : row);
  const renderItem = (item: Delivery) => <div key={item.key} className="grid items-center gap-3 border-b border-slate-100 px-2 py-3 md:grid-cols-[1fr_150px]">
      <div className="min-w-0 space-y-2">
        {(!item.manual || item.invoice) && <p className="font-bold text-slate-600">{reference(item)}</p>}
        {!onChange || item.transfer || !item.rows.length
          ? <p>{item.customer} · {products(item) || 'Sin líneas de producto'}</p>
          : item.rows.map(row => <div key={row.id} className="grid grid-cols-2 gap-2 md:grid-cols-[1fr_1fr_0.8fr_2fr]">
            {fields.map(([field, label]) => <label key={field} className="min-w-0"><span className="md:sr-only">{label}</span>
              <input placeholder={label} value={row[field] ?? ''} onChange={e => patch(item, row, field, e.target.value)}
                className="w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-slate-900" />
            </label>)}
          </div>)}
      </div>
      <div className="flex items-center gap-2">
        {!item.manual && <ReceiptButton item={item} tracking={tracking} />}
        {item.manual && onChange && <button type="button" aria-label="Eliminar fila manual" className="rounded-md border border-rose-100 p-2 text-rose-600"
          onClick={() => onChange(rows => rows.filter(row => row.id !== item.rows[0].id))}><Trash2 size={14} /></button>}
      </div>
    </div>;
  return <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-800">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-black uppercase tracking-wider text-slate-600">Ventas / envíos</h3>
      {onChange && <button type="button" onClick={() => {
        setShowManual(true);
        onChange(rows => [...rows, { id: 'row_' + crypto.randomUUID() }]);
      }}
        className="inline-flex items-center gap-1 rounded-full border border-teal-200 px-2 py-1 font-black text-teal-700 hover:bg-teal-50">
        <Plus size={13} /> Fila
      </button>}
    </div>
    <p className="my-2 text-slate-600">Aquí se muestran los envíos pendientes del día. Consulta las entregas en Canet → Movimientos.</p>
    <UndoReceipt tracking={tracking} items={items} />
    {!!pending.length && <div className="hidden grid-cols-[1fr_150px] gap-3 rounded-lg bg-slate-50 p-2 font-bold md:grid">
      <div className="grid grid-cols-[1fr_1fr_0.8fr_2fr] gap-2">{fields.map(([name, text]) => <span key={name}>{text}</span>)}</div>
      <span>Recibido</span>
    </div>}
    {pending.map(renderItem)}
    {!pending.length && <p className="p-3 text-slate-500">Sin envíos pendientes para esta fecha.</p>}
    {!!manual.length && <details className="mt-2 border-t border-slate-200 pt-2" open={showManual}
      onToggle={event => setShowManual(event.currentTarget.open)}>
      <summary className="cursor-pointer font-bold text-slate-700">Filas manuales del control ({manual.length})</summary>
      <p className="mt-1 text-slate-600">Estas anotaciones se conservan aparte. Solo los pedidos de Despachos cuentan como entregas pendientes.</p>
      {manual.map(renderItem)}
    </details>}
  </div>;
}
