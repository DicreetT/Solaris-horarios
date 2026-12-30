import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, ChevronDown, Download, RefreshCw, X } from 'lucide-react';
import type { Comparison, ComparisonRow } from '../utils/lotComparison';

type Engine = typeof import('../utils/lotComparison');
const badges = {
  'Coincide': 'bg-emerald-100 text-emerald-900', 'Difiere': 'bg-rose-100 text-rose-900',
  'Falta dato': 'bg-amber-100 text-amber-900', 'Sin cruce': 'bg-slate-100 text-slate-600',
};
const button = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold disabled:opacity-60';
const box = 'rounded-2xl border border-slate-200 bg-white p-3 sm:p-5';
const th = 'bg-[#eaf1f6] p-2.5 text-xs font-bold text-slate-700 whitespace-nowrap';

export function LotComparison() {
  const [open, setOpen] = useState(false);
  return <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[#153348] p-5 text-white">
    <div>
      <h2 className="text-xl font-black">Comparativa de lotes</h2>
      <p className="mt-1 text-sm font-semibold text-slate-200">Comprueba las cantidades actuales entre pantallas y descarga las diferencias en PDF.</p>
    </div>
    <button className={button + ' bg-teal-100 text-teal-950 hover:bg-teal-200'} type="button" onClick={() => setOpen(true)}>
      <ArrowLeftRight size={17} /> Generar comparativa
    </button>
    {open && <ComparisonDialog close={() => setOpen(false)} />}
  </section>;
}

function ComparisonDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ report: Comparison; engine: Engine }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pdfError, setPdfError] = useState(false);
  const [chosen, choose] = useState('');
  const [onlyReview, filter] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.showModal();
    return () => { element.close(); document.body.style.overflow = previous; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setError('La consulta tardó demasiado. Comprueba tu conexión.');
    }, 60000);
    setResult(undefined);
    setPdfError(false);
    setError('');
    import('../utils/lotComparison').then(async engine => {
      if (controller.signal.aborted) return;
      const report = await engine.loadComparison(controller.signal);
      if (!controller.signal.aborted) setResult({ report, engine });
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message || 'No se pudo completar la consulta.');
    }).finally(() => window.clearTimeout(timeout));
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [attempt]);

  const { report, engine } = result || {};
  const review = report?.lots.filter(l => l.review) || [];
  const withStock = report?.lots.filter(l => l.sellable > 0) || [];
  const filtered = onlyReview && review.length > 0;
  const list = (filtered ? review : report?.lots) || [];
  const lot = list.find(l => l.id === chosen) || list[0];
  const fmt = engine?.formatValue;
  const download = async () => {
    setBusy(true);
    setPdfError(false);
    try { await engine.downloadComparison(report); }
    catch { setPdfError(true); }
    finally { setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} aria-labelledby="lot-comparison-title" onCancel={close}
    className="m-auto h-[100dvh] max-h-none w-full max-w-none overflow-auto overscroll-contain bg-[#f4f7fa] text-[#153348] backdrop:bg-slate-900/50">
    <div className="mx-auto max-w-[1240px] space-y-4 p-2 tabular-nums sm:p-5">
      <header className="relative flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[#153348] p-4 text-white sm:p-6">
        <div className="pr-10">
          <p className="text-xs font-bold uppercase tracking-widest text-teal-200">Lunaris {report && ' · ' + engine.comparisonTime(report.date)}</p>
          <h1 id="lot-comparison-title" className="mt-1 text-2xl font-black sm:text-3xl">Un lote en cada pantalla</h1>
          <p className="mt-1 text-sm text-slate-200">Consulta de hoy · Solo lectura</p>
        </div>
        {lot && <label className="w-full min-w-0 text-sm font-bold sm:mr-14 sm:w-80">Consultar otro lote
          <select className="mt-1 block w-full rounded-xl border-0 bg-white p-3 text-base font-bold text-[#153348]" value={lot.id} onChange={event => choose(event.target.value)}>
            {list.map(l => <option key={l.id} value={l.id}>{l.label}{l.archived ? ' (archivado)' : ''}{l.review ? ' · Revisar' : ''}</option>)}
          </select>
        </label>}
        <button type="button" onClick={close} className="absolute right-3 top-3 rounded-full bg-white/10 p-2 hover:bg-white/20" aria-label="Cerrar comparativa"><X size={20} /></button>
      </header>
      <div className="flex flex-wrap items-center gap-3">
        {report && <label className="mr-auto flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" className="size-4 accent-teal-700" checked={filtered} disabled={!review.length} onChange={e => filter(e.target.checked)} />
          Solo por revisar ({review.length} de {report.lots.length} lotes)
        </label>}
        {(error || report) && <button type="button" className={button + ' border border-slate-300 bg-white hover:bg-slate-50'} onClick={() => setAttempt(a => a + 1)} disabled={busy}>
          <RefreshCw size={16} />{error ? 'Reintentar' : 'Actualizar'}
        </button>}
        {review.length > 0 && <button type="button" className={button + ' bg-teal-800 text-white hover:bg-teal-900'} onClick={download} disabled={busy}>
          <Download size={16} />{busy ? 'Preparando PDF…' : 'Descargar diferencias de todos los lotes (PDF)'}
        </button>}
      </div>
      {pdfError && <p role="alert">No se pudo descargar el PDF. Vuelve a intentarlo.</p>}
      {error ? <p className={box} role="alert">{error}</p> : !report ? <p className={box} role="status">Consultando lotes y movimientos…</p>
        : !lot ? <p className={box}>No hay lotes disponibles para comparar.</p> : <>
        <section className={box}>
          <h2 className="text-xl font-black">{lot.label}{lot.archived && ' (archivado)'}</h2>
          <p className="mb-3 mt-1 text-sm font-semibold text-slate-600">
            {lot.pending == null ? 'Sin saldo vendible en el detalle actual de Control de stock.' :
              'Vendibles ' + fmt(lot.sellable) + ' · Por montar según Stock ' + fmt(lot.pending) + ' · Disponible con potencial ' + fmt(lot.sellable + lot.pending)}
          </p>
          <div className="overflow-auto rounded-xl border border-slate-200">
            <table className="block w-full text-right text-sm md:table">
              <thead className="hidden md:table-header-group"><tr>
                {['Concepto', ...engine.columns, 'Resultado'].map(c => <th scope="col" className={th + ' first:sticky first:left-0 first:text-left'} key={c}>{c}</th>)}
              </tr></thead>
              <tbody className="block md:table-row-group">
                {lot.rows.map(row => <MatrixRow key={row.name} row={row} engine={engine} />)}
              </tbody>
            </table>
          </div>
          {!!lot.notes.length && <ul className="mt-3 list-disc space-y-1 rounded-xl bg-sky-50 py-3 pl-8 pr-3 text-sm text-slate-800">
            {lot.notes.map(note => <li key={note}>{note}</li>)}
          </ul>}
          <div className="mt-3 space-y-1 text-sm text-slate-600">
            {!lot.hasMaster && <p className="font-bold text-amber-900">Este lote aparece en otras pantallas sin ficha en Canet.</p>}
            {!report.daily && <p className="font-bold text-amber-900">No hay un evento diario guardado para hoy.</p>}
            {!report.hasPanel && <p className="font-bold text-amber-900">No hay cantidades publicadas en el panel.</p>}
            {!review.length && <p>No se encontraron diferencias entre los datos comparables.</p>}
            <p>— Sin valor comparable en esa pantalla. «Sin cruce» indica que solo hay una cifra. «Sin datos» señala una cantidad pendiente.</p>
            <p>Evento diario usa Lunaris para Stock Canet. El físico y Zoho se muestran aparte cuando tienen cifra. Control operativo usa el mes actual y respeta los ajustes manuales. Solo incluye ensamblajes finalizados este mes.</p>
            {!report.hasControl && <p>Sin tarjeta de stock guardada para este mes. Control operativo muestra las sugerencias automáticas.</p>}
            <p>{report.huarteSource}</p>
            <p>Stock y Trazabilidad comparten movimientos. Los daños proceden de Albaranes. El panel usa los últimos datos publicados{report.publishedAt ? ' (' + engine.comparisonTime(new Date(report.publishedAt)) + ')' : ''}.</p>
          </div>
        </section>
        <details className={box + ' group'}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-black">
            Lotes con stock vendible ({withStock.length}) <ChevronDown className="group-open:rotate-180" size={18} />
          </summary>
          <div className="mt-3 overflow-auto">
            <table className="w-full text-right text-sm">
              <thead><tr>{['Producto · Lote','Vendible · Stock','Vendible · Traza.','Por montar · Stock','Por montar · Traza.','Canet · Stock','Canet · Operativo']
                .map(c => <th key={c} className={th + ' first:sticky first:left-0 first:text-left'}>{c}</th>)}</tr></thead>
              <tbody>{withStock.map(l => <tr key={l.id} className="border-b border-slate-100">
                <th scope="row" className="sticky left-0 bg-white p-2 text-left"><button type="button" className="font-bold text-teal-800 underline" onClick={() => {
                  filter(false); choose(l.id); dialog.current.scrollTop = 0;
                }}>{l.label}</button></th>
                {[l.sellable, l.trSellable, l.pending, l.trPending, l.canetStock, l.opCanet].map((v, i, values) => <td key={i} className={'p-2 ' + (
                  v === 'Sin datos' ? badges['Falta dato'] : i % 2 && v != null && v !== values[i - 1] ? badges.Difiere : '')}>{fmt(v)}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </>}
    </div>
  </dialog>, document.body);
}

function MatrixRow({ row, engine }: { row: ComparisonRow; engine: Engine }) {
  return <tr className="group block border-b border-slate-100 pb-2 last:border-0 hover:bg-slate-50 md:table-row">
    <th scope="row" className="block bg-slate-100 p-2 text-left font-bold group-hover:bg-slate-50 md:sticky md:left-0 md:table-cell md:bg-white">
      {row.name}{row.note && <small className="block font-medium text-slate-600">{row.note}</small>}
    </th>
    {row.cells.map((v, i) => <td key={i} className={(v == null ? 'hidden text-slate-400' : 'flex justify-between font-semibold') + ' px-2.5 py-1 md:table-cell md:py-2'}>
      <span className="text-slate-600 md:hidden">{engine.columns[i]}</span>{engine.formatValue(v)}
    </td>)}
    <td className="flex items-center justify-between px-2.5 py-1 md:table-cell md:py-2">
      <span className="text-slate-600 md:hidden">Resultado</span>
      <span className={'inline-block whitespace-nowrap rounded-lg px-2 py-1 text-xs font-bold ' + badges[row.status]}>{row.status}</span>
    </td>
  </tr>;
}
