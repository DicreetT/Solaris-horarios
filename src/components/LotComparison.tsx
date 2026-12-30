import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, ChevronDown, ChevronRight, CircleHelp, Download, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ReviewConflict, type ReferenceChoice } from '../utils/lotReviews';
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
  const [editing, edit] = useState<ComparisonRow>();
  const [explainPanel, explain] = useState(false);
  const [notice, setNotice] = useState('');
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
    setNotice('');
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
  const confirmedCount = report?.lots.reduce((n, l) => n + l.rows.filter(engine.isConfirmed).length, 0) || 0;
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
          <p className="mt-1 text-sm text-slate-200">Consulta de hoy · Las revisiones no cambian el stock</p>
        </div>
        {lot && <label className="w-full min-w-0 text-sm font-bold sm:mr-14 sm:w-80">Consultar otro lote
          <select className="mt-1 block w-full rounded-xl border-0 bg-white p-3 text-base font-bold text-[#153348]" value={lot.id} onChange={event => { choose(event.target.value); setNotice(''); }}>
            {list.map(l => <option key={l.id} value={l.id}>{l.label}{l.archived ? ' (archivado)' : ''}{l.review ? ' · Revisar' : ''}</option>)}
          </select>
        </label>}
        <button type="button" onClick={close} className="absolute right-3 top-3 rounded-full bg-white/10 p-2 hover:bg-white/20" aria-label="Cerrar comparativa"><X size={20} /></button>
      </header>
      <div className="flex flex-wrap items-center gap-3">
        {report && <label className="mr-auto flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" className="size-4 accent-teal-700" checked={filtered} disabled={!review.length} onChange={e => { setNotice(''); filter(e.target.checked); }} />
          Solo por revisar ({review.length} de {report.lots.length} lotes)
        </label>}
        {(error || report) && <button type="button" className={button + ' border border-slate-300 bg-white hover:bg-slate-50'} onClick={() => setAttempt(a => a + 1)} disabled={busy}>
          <RefreshCw size={16} />{error ? 'Reintentar' : 'Actualizar'}
        </button>}
        {(review.length > 0 || confirmedCount > 0) && <button type="button" className={button + ' bg-teal-800 text-white hover:bg-teal-900'} onClick={download} disabled={busy}>
          <Download size={16} />{busy ? 'Preparando PDF…' : 'Descargar diferencias de todos los lotes (PDF)'}
        </button>}
      </div>
      {notice && <p role="status" className="rounded-xl bg-teal-100 p-3 text-sm font-bold text-teal-950">{notice}</p>}
      {pdfError && <p role="alert">No se pudo descargar el PDF. Vuelve a intentarlo.</p>}
      {error ? <p className={box} role="alert">{error}</p> : !report ? <p className={box} role="status">Consultando lotes y movimientos…</p>
        : !lot ? <p className={box}>No hay lotes disponibles para comparar.</p> : <>
        <section className={box}>
          <h2 className="text-xl font-black">{lot.label}{lot.archived && ' (archivado)'}</h2>
          <p className="mb-3 mt-1 text-sm font-semibold text-slate-600">
            {lot.pending == null ? 'Sin saldo vendible en el detalle actual de Control de stock.' :
              'Vendibles ' + fmt(lot.sellable) + ' · Por montar según Stock ' + fmt(lot.pending) + ' · Disponible con potencial ' + fmt(lot.sellable + lot.pending)}
          </p>
          <button type="button" className="mb-2 flex items-center gap-1 text-xs font-bold text-teal-800 md:hidden"
            aria-expanded={explainPanel} onClick={() => explain(!explainPanel)}><CircleHelp size={15} />¿Qué es el Panel?</button>
          {explainPanel && <p className="mb-3 rounded-xl bg-sky-50 p-3 text-sm text-slate-800">
            «Panel» muestra las últimas cantidades publicadas en «Inventario · Visión general» y las alertas de stock.
            Puede ir por detrás de los movimientos. Un guion indica que no hay cifra para comparar.
            {report.publishedAt && ' Última publicación de Control de stock · ' + engine.comparisonTime(new Date(report.publishedAt)) + '.'}
          </p>}
          <div className="overflow-auto rounded-xl border border-slate-200">
            <table className="block w-full text-right text-sm md:table">
              <thead className="hidden md:table-header-group"><tr>
                {['Concepto', ...engine.columns, 'Resultado'].map(c => <th scope="col" className={th + ' first:sticky first:left-0 first:text-left'} key={c}>
                  {c === 'Panel' ? <button type="button" className="inline-flex items-center gap-1 text-teal-800 underline decoration-dotted underline-offset-4"
                    aria-label="¿Qué es el Panel?" aria-expanded={explainPanel} onClick={() => explain(!explainPanel)}>Panel <CircleHelp size={14} /></button> : c}
                </th>)}
              </tr></thead>
              <tbody className="block md:table-row-group">
                {lot.rows.map(row => <MatrixRow key={row.name} row={row} engine={engine} edit={edit} />)}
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
            {!!confirmedCount && <p className="font-bold text-teal-800">Referencias verificadas este mes en la comparativa actual · {confirmedCount}</p>}
            {!review.length && <p>No quedan diferencias ni datos pendientes de revisión.</p>}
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
                  filter(false); setNotice(''); choose(l.id); dialog.current.scrollTop = 0;
                }}>{l.label}</button></th>
                {[l.sellable, l.trSellable, l.pending, l.trPending, l.canetStock, l.opCanet].map((v, i, values) => <td key={i} className={'p-2 ' + (
                  v === 'Sin datos' ? badges['Falta dato'] : i % 2 && v != null && v !== values[i - 1] ? badges.Difiere : '')}>{fmt(v)}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </details>
      </>}
      {editing && <ReviewDialog report={report} lot={lot} row={editing} engine={engine} cancel={() => edit(undefined)}
        saved={(updated, choice, corrected) => {
          setResult({ report: updated, engine });
          choose(lot.id);
          if (corrected) {
            filter(false);
            setNotice(lot.label + ' · ' + editing.name + ' · Control operativo actualizado a ' + fmt(choice.value) + '. Las existencias se conservan.');
            dialog.current.scrollTop = 0;
          } else setNotice(lot.label + ' · ' + editing.name + (choice ? ' · Referencia guardada · ' + fmt(choice.value) + ' (' + choice.source + ')' : ' · Pendiente de revisión'));
          edit(undefined);
        }} />}
    </div>
  </dialog>, document.body);
}

function MatrixRow({ row, engine, edit }: { row: ComparisonRow; engine: Engine; edit: (r: ComparisonRow) => void }) {
  const choice = engine.isConfirmed(row) ? row.lastReview.choice : null;
  return <tr className="group block border-b border-slate-100 pb-2 last:border-0 hover:bg-slate-50 md:table-row">
    <th scope="row" className="block bg-slate-100 p-2 text-left font-bold group-hover:bg-slate-50 md:sticky md:left-0 md:table-cell md:bg-white">
      {row.name}{row.note && <small className="block font-medium text-slate-600">{row.note}</small>}
    </th>
    {row.cells.map((v, i) => <td key={i} className={(v == null ? 'hidden text-slate-400' : 'flex justify-between font-semibold') + ' px-2.5 py-1 md:table-cell md:py-2'}>
      <span className="text-slate-600 md:hidden">{engine.columns[i]}</span>
      <span>{engine.formatValue(v)}
        {i === 3 && !!row.target?.history.length && <button type="button" className="ml-auto block rounded bg-sky-100 px-2 py-1 text-xs font-bold text-sky-900 hover:underline"
          onClick={() => edit(row)}>Historial</button>}
      </span>
    </td>)}
    <td className="flex items-center justify-between px-2.5 py-1 md:table-cell md:py-2">
      <span className="text-slate-600 md:hidden">Resultado</span>
      {row.status === 'Difiere' ? <button type="button" onClick={() => edit(row)} className={'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold hover:underline ' + (choice ? 'bg-sky-100 text-sky-900' : badges.Difiere)}>
        <span>{choice ? 'Verificada · ' + engine.formatValue(choice.value) : 'Difiere'}
          {choice && <small className="block text-xs">{choice.source}</small>}
        </span><ChevronRight size={14} />
      </button> : <span className={'inline-block whitespace-nowrap rounded-lg px-2 py-1 text-xs font-bold ' + badges[row.status]}>{row.status}</span>}
    </td>
  </tr>;
}

function ReviewDialog({ report, lot, row, engine, cancel, saved }: {
  report: Comparison; lot: Comparison['lots'][number]; row: ComparisonRow; engine: Engine;
  cancel: () => void; saved: (updated: Comparison, choice: ReferenceChoice | null, corrected?: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { currentUser } = useAuth();
  const [preview, setPreview] = useState<{ choice: ReferenceChoice; reverse: boolean }>();
  const target = row.target;
  const last = target?.history[0];
  const undoValue = last?.wasManual ? last.before : target?.suggested;
  const mayCorrect = !!currentUser?.isAdmin && !!target && !report.closed;
  const mayUndo = mayCorrect && !!last && !last.reversed && target.manual && target.value === last.after
    && Number.isFinite(undoValue) && undoValue !== target.value;
  const previous = row.lastReview;
  const confirmed = engine.isConfirmed(row);
  const choice = confirmed ? previous.choice : null;
  const custom = 'Comprobación manual';
  const [source, select] = useState(choice?.source || '');
  const [manual, setManual] = useState(choice?.source === custom ? String(choice.value).replace('.', ',') : '');
  const [note, setNote] = useState(choice?.note || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  const options = row.cells.flatMap((value, i) => typeof value === 'number'
    ? [{ source: engine.columns[i] === 'C. operativo' ? 'Control operativo' : engine.columns[i], value }]
    : []);
  const value = source === custom
    ? (/^\d+(?:[.,]\d{1,2})?$/.test(manual.trim()) ? Number(manual.replace(',', '.')) : NaN)
    : options.find(option => option.source === source)?.value;
  const valid = Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
  const stockCell = target?.process === 'inventario_stock';
  const canApply = mayCorrect && valid && value !== target.value && (!stockCell || Number.isInteger(value));
  async function save(next: ReferenceChoice | null) {
    if (saving || conflict) return;
    setSaving(true);
    setError('');
    try {
      const updated = preview
        ? await engine.correctComparison(report, lot.id, row, preview.choice, currentUser, preview.reverse)
        : await engine.confirmComparison(report, lot.id, row, next, currentUser);
      saved(updated, next, !!preview);
    } catch (e) {
      setConflict(e instanceof ReviewConflict);
      setError(e instanceof ReviewConflict ? e.message : 'No se pudo confirmar el guardado. Comprueba la conexión y vuelve a intentarlo.');
      setSaving(false);
    }
  }

  return createPortal(<dialog ref={dialog} aria-labelledby="review-title"
    onCancel={event => { event.stopPropagation(); event.preventDefault(); if (!saving) cancel(); }}
    className="m-auto max-h-[92dvh] w-[94vw] max-w-lg overflow-auto overscroll-contain rounded-2xl bg-white text-[#153348] shadow-xl backdrop:bg-slate-950/55">
    <div className="flex items-start justify-between gap-3 bg-[#153348] p-5 text-white">
      <div>
        <p className="text-sm font-bold text-teal-200">{lot.label}</p>
        <h2 className="mt-1 text-xl font-black" id="review-title">{preview ? 'Confirmar cambio' : row.status === 'Difiere' ? 'Revisar diferencia' : 'Historial'} · {row.name}</h2>
      </div>
      <button type="button" className="rounded-full bg-white/10 p-2" aria-label="Cerrar revisión" onClick={cancel} disabled={saving}><X size={18}/></button>
    </div>
    <div className="space-y-4 p-4 text-sm sm:p-5">
      {preview ? <>
        <div className="rounded-xl border border-sky-200 bg-sky-50 p-4">
          <p className="font-black">Control operativo · {report.day.slice(0, 7)}</p>
          <p className="mt-1">{stockCell ? 'Inventario / Stock · Stock Lunaris' : 'Ensamblajes finalizados · ' + target.key.split('.').pop()}</p>
          <p className="my-2 text-2xl font-black">{engine.formatValue(target.value)} → {engine.formatValue(preview.choice.value)}</p>
          <p>{preview.choice.source}</p>
          {preview.choice.note && <p className="mt-2 break-words">{preview.choice.note}</p>}
        </div>
        <p>Se guardará el cambio con tu nombre y la fecha. Solo se modificará esta casilla del control mensual. Las existencias, los movimientos y los demás registros de origen se conservan.</p>
        <p className="rounded-xl bg-amber-50 p-3 text-amber-950">Si ya generaste el informe de la tarjeta o el cierre común, tendrás que volver a generarlos.</p>
        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" className={button + ' border border-slate-300'} disabled={saving} onClick={() => {setPreview(undefined); setError('');}}>Volver</button>
          <button type="button" className={button + ' bg-teal-800 text-white'} disabled={saving || conflict} onClick={() => save(preview.choice)}>
            {saving ? 'Comprobando…' : preview.reverse ? 'Confirmar reversión' : 'Confirmar corrección'}
          </button>
        </div>
        {error && <p role="alert" className="font-bold text-rose-800">{error}</p>}
      </> : <>
      {last && <div className="space-y-2 rounded-xl bg-sky-50 p-3 text-sky-950">
        <p className="font-bold">Historial de Control operativo</p>
        {target.history.map(item => <div key={item.id} className="border-t border-sky-200 pt-2">
          <strong>{engine.formatValue(item.before)} → {engine.formatValue(item.after)} · {item.source}</strong>
          <p>{item.author} · {engine.comparisonTime(new Date(item.at))}</p>
          {item.note && <p className="break-words">{item.note}</p>}
        </div>)}
        {mayUndo && <button type="button" className="font-bold underline" disabled={saving || conflict}
          onClick={() => setPreview({reverse: true, choice: {value: undoValue, source: last.wasManual ? 'Reversión manual' : 'Restaurar sugerencia automática', note: ''}})}>
          {last.wasManual ? 'Deshacer última corrección' : 'Restaurar sugerencia automática'} · {engine.formatValue(undoValue)}
        </button>}
      </div>}
      {report.closed && <p className="rounded-xl bg-amber-50 p-3 text-amber-950">El mes está cerrado. Las correcciones de Control operativo están bloqueadas.</p>}
      {row.status === 'Difiere' && <>
      {previous?.choice && <div className={'rounded-xl p-3 ' + (confirmed ? 'bg-sky-50' : 'bg-amber-50')}>
        <p className="font-bold">{confirmed ? 'Referencia actual' : 'Las cifras cambiaron. Revisa la referencia anterior.'}</p>
        <p>{engine.formatValue(previous.choice.value)} · {previous.choice.source} · {previous.author} · {engine.comparisonTime(new Date(previous.date))}</p>
        {previous.choice.note && <p className="mt-1 break-words">{previous.choice.note}</p>}
      </div>}
      <fieldset disabled={saving || conflict} className="space-y-2">
        <legend className="mb-2 font-bold">¿Qué cantidad has comprobado?</legend>
        {[...options, { source: custom, value: null }].map(option =>
          <label key={option.source} className={'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 font-bold ' +
            (source === option.source ? 'border-teal-600 bg-teal-50 text-teal-950' : 'border-slate-200 hover:bg-slate-50')}>
            <input type="radio" name="reference" className="size-4 accent-teal-700" checked={source === option.source} onChange={() => select(option.source)} />
            <span className="flex-1">{option.source === custom ? 'Otra cantidad comprobada' : option.source}</span>
            {option.value != null && <span className="text-base tabular-nums">{engine.formatValue(option.value)}</span>}
          </label>)}
        {source === custom && <label className="block font-bold">Cantidad comprobada
          <input className="mt-1 w-full rounded-lg border border-slate-300 p-2" inputMode="decimal" value={manual}
            onChange={event => setManual(event.target.value)} placeholder="Sin separador de miles" />
          {manual && !valid && <span className="text-xs text-rose-800">Escribe una cantidad sin separador de miles, con dos decimales como máximo.</span>}
        </label>}
        <label className="block pt-1 font-bold">Cómo lo comprobaste (opcional)
          <textarea maxLength={400} rows={2} className="mt-1 block w-full rounded-xl border border-slate-300 p-2 font-medium"
            placeholder="Ej. Recuento físico con el equipo de Huarte" value={note} onChange={event => setNote(event.target.value)} />
        </label>
      </fieldset>
      <p className="text-slate-600">«Guardar referencia» solo anota tu elección en la comparativa y el PDF del mes.</p>
      {mayCorrect && valid && target.value === value && <p className="font-semibold text-teal-900">Control operativo ya indica esa cantidad. La diferencia con las demás pantallas seguirá visible.</p>}
      {mayCorrect && stockCell && valid && !Number.isInteger(value) && <p className="text-amber-900">El stock de la bodega se corrige en cajas enteras.</p>}
      {!target && typeof row.cells[3] === 'number' && <p className="text-amber-900">Esta cifra no corresponde a una única casilla. Revisa el desglose en Control operativo.</p>}
      {error && <p role="alert" className="font-bold text-rose-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={cancel} disabled={saving} className={button + ' border border-slate-300'}>Cancelar</button>
        <button type="button" className={button + ' bg-teal-800 text-white hover:bg-teal-900'} disabled={!valid || saving || conflict}
          onClick={() => save({source, value, note: note.trim()})}>{saving ? 'Comprobando…' : 'Guardar referencia'}</button>
      </div>
      {mayCorrect && <button type="button" className={button + ' w-full border border-sky-300 bg-sky-50 text-sky-950 hover:bg-sky-100'}
        disabled={saving || conflict || !canApply}
        onClick={() => setPreview({ choice: {source, value, note: note.trim()}, reverse: false })}>
        Aplicar corrección en Control operativo <ChevronRight size={16}/>
      </button>}
      {confirmed && <button type="button" className="font-bold text-rose-800 underline" disabled={saving || conflict} onClick={() => save(null)}>Volver a dejar pendiente</button>}
      </>}
      </>}
    </div>
  </dialog>, document.body);
}
