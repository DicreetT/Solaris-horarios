import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { DAILY_INVENTORY_CONTROL_KEY, normalizeInventoryDailyState, type InventoryDailyReport } from '../hooks/useInventoryDailyEvents';
import { sharedJsonHistoryKeyFor } from '../hooks/useSharedJsonState';

const labels: Record<string, string> = { shipments: 'Ventas / envíos', clients: 'Clientes', transfers: 'Traspasos', assemblies: 'Ensamblajes', support: 'Soporte', stock: 'Stock', producto: 'Producto', lote: 'Lote', bodega: 'Bodega', lunaris: 'Lunaris', physical: 'Físico', zoho: 'Zoho', cantidad: 'Cantidad', cliente: 'Cliente', origen: 'Origen', destino: 'Destino', observation: 'Observación', observacion: 'Observación', concepto: 'Concepto', detalle: 'Detalle', responsable: 'Responsable', pedidos: 'Pedidos', productos: 'Productos', tipo: 'Tipo' };

type Copy = { id: string; savedAt: string; report: InventoryDailyReport };
export function InventoryDailyRecovery({ dateKey, onRestore }: { dateKey: string; onRestore: (report: InventoryDailyReport) => void }) {
  const [copies, setCopies] = useState<Copy[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [legacyLoaded, setLegacyLoaded] = useState(false);
  const load = async (legacy = false) => {
    setLoading(true);
    setError('');
    try {
      const key = legacy ? DAILY_INVENTORY_CONTROL_KEY : `${DAILY_INVENTORY_CONTROL_KEY}:${dateKey}`;
      const { data, error: readError } = await supabase.from('shared_json_state').select('payload')
        .eq('key', sharedJsonHistoryKeyFor(key)).abortSignal(AbortSignal.timeout(20000)).maybeSingle();
      if (readError) throw readError;
      const matches: Copy[] = legacy ? [...(copies || [])] : [];
      const signatureOf = (report: InventoryDailyReport) => JSON.stringify([report.manualTables, report.notes, report.reviews]);
      const seen = new Set(matches.map(copy => signatureOf(copy.report)));
      for (const snapshot of data?.payload?.snapshots || []) {
        const report = normalizeInventoryDailyState(snapshot.payload).reports.find((item) => item.dateKey === dateKey);
        if (!report) continue;
        const signature = signatureOf(report);
        if (seen.has(signature)) continue;
        seen.add(signature);
        matches.push({ id: snapshot.id, savedAt: snapshot.savedAt, report });
      }
      setCopies(matches);
      setLegacyLoaded(legacy);
    } catch {
      setError('No se pudieron consultar las copias. Inténtalo de nuevo cuando haya conexión.');
    } finally {
      setLoading(false);
    }
  };
  return <section className="rounded-xl border border-slate-200 bg-white p-4">
    <button type="button" onClick={() => load()} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-800 disabled:opacity-60">
      {loading ? 'Buscando copias…' : `Consultar copias guardadas de ${dateKey}`}
    </button>
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {copies && !legacyLoaded && !loading && <button type="button" onClick={() => load(true)} className="ml-3 text-sm font-bold text-teal-800 underline">Consultar también el archivo anterior</button>}
    {!loading && !error && copies?.length === 0 && <p className="mt-2 text-sm text-slate-600">{legacyLoaded ? 'No hay versiones anteriores disponibles para esta fecha.' : 'No hay copias recientes. Puedes consultar el archivo anterior.'}</p>}
    <div className="mt-3 space-y-2">{copies?.map((copy) => <div key={copy.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
      <p className="font-bold">{new Date(copy.savedAt).toLocaleString('es-ES')}</p>
      <p>{Object.values(copy.report.manualTables || {}).reduce((total, rows) => total + (rows?.length || 0), 0)} filas · {copy.report.notes ? `Notas: ${copy.report.notes.slice(0, 160)}` : 'Sin notas'}</p>
      <details className="mt-2"><summary className="cursor-pointer font-semibold">Ver contenido antes de restaurar</summary>
        <div className="mt-2 max-h-80 space-y-3 overflow-auto">
          {Object.entries(copy.report.manualTables || {}).map(([section, rows]) => <div key={section}>
            <h4 className="font-bold">{labels[section] || section}</h4>
            {rows?.length ? rows.map((row) => <p key={row.id} className="border-b border-slate-200 py-1 text-xs">
              {Object.entries(row).filter(([field, value]) => field !== 'id' && value !== '' && value != null && typeof value !== 'boolean')
                .map(([field, value]) => `${labels[field] || field}: ${String(value)}`).join(' · ') || 'Fila vacía'}
            </p>) : <p className="text-xs">Sin filas</p>}
          </div>)}
          <p className="whitespace-pre-wrap"><b>Notas:</b> {copy.report.notes || 'Sin notas'}</p>
          {Object.entries(copy.report.reviews || {}).map(([name, review]) => <p key={name}><b>{review.label}:</b> {review.status} {review.comment}</p>)}
        </div>
      </details>
      <button type="button" className="mt-2 rounded-lg bg-teal-700 px-3 py-2 font-bold text-white" onClick={() => {
        if (window.confirm(`¿Restaurar esta copia para ${dateKey}? Sustituirá el contenido de este día. Revisa el contenido antes de confirmar.`)) onRestore(copy.report);
      }}>Restaurar esta copia</button>
    </div>)}</div>
  </section>;
}
