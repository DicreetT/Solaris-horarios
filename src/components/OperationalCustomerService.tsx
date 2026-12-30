import { reportFields, type CustomReport } from '../utils/operationalReports';
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, MessageCircle, PackageCheck, Plus, Trash2 } from 'lucide-react';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import { useInventoryDeliveries } from './InventoryDeliveries';
import type { BillingArchiveEntry } from '../utils/inventoryDeliveries';
import { incidentKey, serviceShipments, type ServiceIncident, type ServiceFields } from '../utils/operationalCustomerService';

type Props = {
  reportRef: React.Ref<CustomReport>;
  userId: string;
  year: number;
  month: number;
  fields: ServiceFields;
  incidents: ServiceIncident[];
  products: { code: string; label: string }[];
  lots: Map<string, string[]>;
  newId: () => string;
  disabled: boolean;
  onChange: (key: string, value: string) => void;
};

const panel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-bold text-slate-700';
const title = 'flex items-center gap-2 text-base font-black text-slate-950';
const hint = 'text-xs font-semibold leading-5 text-slate-600';
const input = 'mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-950 outline-none focus:border-cyan-600 focus:ring-2 focus:ring-cyan-100 disabled:bg-slate-50';
const emptyReports: [] = [];

function ServiceDeliveries({ reportRef, userId, year, month }: Pick<Props, 'reportRef' | 'userId' | 'year' | 'month'>) {
  const [archives, , loading, sync] = useSharedJsonState<BillingArchiveEntry[]>('facturacion_archive_v1', [], {
    userId, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false, pollIntervalMs: 15000,
  });
  const tracking = useInventoryDeliveries(userId, archives, emptyReports);
  const busy = loading || tracking.queueLoading || tracking.loading;
  const failed = sync.syncError || tracking.queueSync.syncError || tracking.save.syncError || tracking.save.error;
  const orders = serviceShipments(tracking.items, tracking.receipts, year, month);
  React.useImperativeHandle(reportRef, () => ({
    unavailable: !!busy || !!failed,
    tables: [reportFields('Envíos a clientes del mes', [
      ['Despachados', orders.dispatched], ['Entrega confirmada', orders.confirmed], ['Por confirmar', orders.pending],
    ])],
  }));
  return (
    <section className="rounded-xl border border-cyan-100 bg-cyan-50 p-4 text-sm font-bold text-cyan-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-black"><PackageCheck size={18} /> Envíos a clientes del mes</h3>
        <Link className="inline-flex items-center gap-1 text-xs underline" to="/eventos-inventario">Revisar entregas <ArrowUpRight size={14} /></Link>
      </div>
      {failed ? <p role="alert" className="mt-2">No se pudieron comprobar las entregas. <button className="underline" type="button"
        onClick={() => { sync.refresh(); tracking.queueSync.refresh(); tracking.save.refresh(); }}>Reintentar</button></p>
        : busy ? <p className="mt-2">Consultando despachos…</p> : (
          <div className="my-3 grid gap-2 sm:grid-cols-3">
            {Object.entries({ 'Despachados': orders.dispatched, 'Entrega confirmada': orders.confirmed, 'Por confirmar': orders.pending }).map(([label, total]) =>
              <div key={label} className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-white px-3 py-2">
                <span className="text-xs">{label}</span><strong className="text-lg">{total}</strong>
              </div>)}
          </div>
        )}
      <p className={hint}>Estado actual de los pedidos despachados en el mes, sin traspasos. Una entrega sin confirmar no implica una reclamación.</p>
    </section>
  );
}

export function OperationalCustomerService({ reportRef, userId, year, month, incidents, products, lots, newId, disabled, onChange, fields }: Props) {
  const period = year * 100 + month;
  const pending = incidents.filter(item => !item.solved).length;
  const review = incidents.filter(item => item.needsReview).length;
  const legacyNotes = [fields['service.Itzi.followup'], fields['service.Esteban.followup'], fields.serviceAction, fields.serviceLearning].filter(Boolean);
  return (
    <>
      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className={title}><MessageCircle size={18} className="text-cyan-700" /> Incidencias frecuentes</h3>
          <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-cyan-800 px-4 py-2 text-sm font-bold text-white hover:bg-cyan-900 disabled:opacity-50"
            disabled={disabled} onClick={() => onChange(incidentKey(newId(), 'description'), '')}>
            <Plus size={16} /> Añadir incidencia
          </button>
        </div>
        <p className={hint}>Escribe una ficha por problema recurrente. Las incidencias abiertas y las propuestas sin revisar seguirán visibles el mes siguiente.</p>
        {incidents.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-sm text-slate-600">No hay incidencias registradas ni pendientes de otros meses.</p>
        ) : (
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">Sin solucionar · {pending}</span>
            <span className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">Solucionadas · {incidents.length - pending}</span>
            <span className="rounded-lg bg-cyan-50 px-3 py-2 text-cyan-900">Propuestas por revisar · {review}</span>
          </div>
        )}
        {incidents.map(item => {
          const set = (field: string, value: string) => onChange(incidentKey(item.id, field), value);
          const lotList = 'service-lots-' + item.id;
          const from = new Date(Math.floor(item.opened / 100), item.opened % 100 - 1, 1);
          return (
            <fieldset key={item.id} disabled={disabled} className="min-w-0 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex flex-wrap items-center gap-2">
                  Estado
                  <select value={item.solved ? 'yes' : 'no'} onChange={e => set('solved', e.target.value)}
                    aria-label="Estado de la incidencia"
                    className={'rounded-lg border px-3 py-2 text-xs font-black ' + (item.solved ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900')}>
                    <option value="no">Sin solucionar</option>
                    <option value="yes">Solucionada</option>
                  </select>
                </label>
                {item.opened < period && <span className={hint}>Desde {from.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</span>}
                <button type="button" className="inline-flex items-center gap-1 text-xs text-rose-700 hover:underline"
                  onClick={() => {
                    if (window.confirm('¿Quitar esta incidencia del seguimiento desde este mes? Los meses anteriores se conservarán.')) set('removed', 'yes');
                  }}><Trash2 size={14} /> Quitar</button>
              </div>
              <label className="block">¿Qué incidencia se repite?
                <textarea rows={2} className={input} value={item.description} onChange={e => set('description', e.target.value)}
                  placeholder="Ej. Varias cajas han llegado con viales abiertos. Evita incluir datos personales." />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label>Producto asociado
                  <select className={input} value={item.product} onChange={e => set('product', e.target.value)}>
                    <option value="">Sin producto asociado</option>
                    {products.map(product => <option key={product.code} value={product.code}>{product.label}</option>)}
                    {item.product && !products.some(p => p.code === item.product) && <option value={item.product}>{item.product}</option>}
                  </select>
                </label>
                <label>Lote asociado
                  <input className={input} list={lotList} value={item.lot} disabled={!item.product || disabled}
                    placeholder={item.product ? 'Elige o escribe el lote' : 'Selecciona un producto'} onChange={e => set('lot.' + item.product, e.target.value)} />
                  <datalist id={lotList}>{lots.get(item.product)?.map(lot => <option key={lot} value={lot} />)}</datalist>
                </label>
              </div>
              <label className="block">Sugerencia de solución
                <textarea rows={2} className={input} value={item.proposal} onChange={e => set('proposal', e.target.value)}
                  placeholder="Ej. Revisar el precinto de este lote antes del próximo envío." />
              </label>
              {item.proposal.trim() && <label className="flex flex-wrap items-center gap-2 text-xs">
                <input type="checkbox" className="h-4 w-4 accent-cyan-800" checked={!item.needsReview}
                  onChange={e => set('reviewedProposal', e.target.checked ? item.proposal : '')} />
                Propuesta revisada
                {item.needsReview && <span className="rounded-lg bg-cyan-100 px-2 py-1 text-cyan-900">Pendiente para el cierre</span>}
              </label>}
            </fieldset>
          );
        })}
        {!!incidents.length && <p className={hint}>Pulsa «Guardar sección» para compartir los cambios. Puedes solucionar una incidencia y dejar su propuesta pendiente de revisión.</p>}
      </section>
      {!!legacyNotes.length && <details className={panel}>
        <summary className="cursor-pointer">Notas del formulario anterior</summary>
        {legacyNotes.map((note, i) => <p className="whitespace-pre-wrap" key={i}>{note}</p>)}
      </details>}
      <details className={panel}>
        <summary className="cursor-pointer">Consultar envíos a clientes del mes</summary>
        <ServiceDeliveries reportRef={reportRef} userId={userId} year={year} month={month} />
      </details>
    </>
  );
}
