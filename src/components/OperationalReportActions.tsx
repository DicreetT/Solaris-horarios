import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Eye, X } from 'lucide-react';
import { downloadOperationalReport, finalProcess, reportIsCurrent, reportPeriod, reportTitle, type OperationalReport } from '../utils/operationalReports';
import { useSharedJsonState } from '../hooks/useSharedJsonState';

function DownloadButton({ report, label = 'Descargar PDF' }: { report: OperationalReport; label?: string }) {
  const [busy, setBusy] = useState(false);
  return <button type="button" disabled={busy}
    className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-white px-3 py-2 text-xs font-bold text-teal-900 hover:bg-teal-50"
    onClick={async () => {
      setBusy(true);
      try { await downloadOperationalReport(report); }
      catch { window.alert('No se pudo descargar el PDF. Vuelve a intentarlo.'); }
      finally { setBusy(false); }
    }}><Download size={15} />{busy ? 'Preparando PDF…' : label}</button>;
}

function ReportReader({ report, onClose }: { report: OperationalReport; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sections = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.showModal();
    return () => {
      element.close();
      document.body.style.overflow = previous;
    };
  }, []);
  const title = reportTitle(report);
  const period = reportPeriod(report.year, report.month);
  return createPortal(
    <dialog ref={dialog} aria-label={title} onCancel={onClose}
      onClick={event => { if (event.target === dialog.current) onClose(); }}
      className="fixed inset-0 m-auto h-[92dvh] w-[96vw] max-w-6xl overflow-hidden rounded-2xl bg-slate-50 p-0 text-left text-slate-950 shadow-2xl backdrop:bg-slate-950/60">
      <div className="flex h-full flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white p-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold uppercase tracking-widest text-teal-800">Lunaris · {period}</p>
            <h2 className="text-base font-black sm:text-xl">{title}</h2>
          </div>
          <div className="flex items-center gap-2">
            <DownloadButton report={report} />
            <button type="button" className="rounded-lg bg-slate-100 p-2 hover:bg-slate-200" aria-label="Cerrar informe" onClick={onClose}><X size={20} /></button>
          </div>
          {report.parts.length > 1 &&
            <select aria-label="Ir a la tarjeta" defaultValue="" className="w-full min-w-0 rounded-lg border border-slate-300 p-2 text-sm font-bold"
              onChange={event => {
                sections.current[Number(event.target.value)]?.scrollIntoView({block: 'start'});
                event.target.value = '';
              }}>
              <option value="" disabled>Ir a una tarjeta…</option>
              {report.parts.map((part, index) => <option key={part.process} value={index}>{part.title}</option>)}
            </select>}
        </header>
        <div className="min-h-0 flex-1 space-y-6 overflow-auto overscroll-contain p-3 sm:p-5">
          {report.parts.map((part, index) => (
            <article key={part.process} ref={node => { sections.current[index] = node; }} className="scroll-mt-3 space-y-4">
              <div className="space-y-1 text-sm text-slate-700">
                {report.parts.length > 1 && <h3 className="text-lg font-black text-teal-900">{part.title}</h3>}
                <p className="font-semibold">{part.status} · Responsables · {part.responsible}</p>
                <p>Generado por {part.author} el {new Date(part.generatedAt).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}</p>
                {!!part.reviewers?.length && <p>Revisado por {part.reviewers.join(', ')}</p>}
              </div>
              {part.tables.map((table, n) => (
                <section key={n} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <h4 className="bg-teal-800 px-3 py-2 text-sm font-bold text-white">{table.title}</h4>
                  <div className="max-h-[55dvh] overflow-auto">
                    <table className="block w-full text-left text-sm tabular-nums sm:table">
                      <thead className="sticky top-0 hidden bg-slate-100 sm:table-header-group text-xs font-bold text-slate-700">
                        <tr>{table.columns.map((column, j) => <th key={j} className="p-3" scope="col">{column}</th>)}</tr>
                      </thead>
                      <tbody className="block sm:table-row-group">{table.rows.map((row, i) => <tr key={i} className="block border-t border-slate-100 py-2 align-top even:bg-slate-50 sm:table-row sm:py-0">
                        {row.map((value, j) => (
                          <td key={j} className={`grid grid-cols-[40%_1fr] gap-2 whitespace-pre-wrap px-3 py-1 [overflow-wrap:anywhere] sm:table-cell sm:py-3 ${table.columns.length > 2 ? 'sm:min-w-28' : j === 0 ? 'font-semibold sm:w-1/3' : ''}`}>
                            <span className="text-xs font-semibold text-slate-600 sm:hidden">{table.columns[j]}</span>
                            <span>{value || '—'}</span>
                          </td>
                        ))}
                      </tr>)}</tbody>
                    </table>
                  </div>
                </section>
              ))}
            </article>
          ))}
        </div>
      </div>
    </dialog>, document.body);
}

export function OperationalReportActions({ report, label }: { report: OperationalReport; label?: string }) {
  // A refresh in another tab must not change what the reader is viewing or downloading.
  const [reading, setReading] = useState<OperationalReport | null>(null);
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" aria-haspopup="dialog" className="inline-flex items-center gap-1 rounded-lg bg-teal-800 px-3 py-2 text-xs font-bold text-white hover:bg-teal-900"
      onClick={() => setReading(report)}><Eye size={16} /> Abrir informe</button>
    <DownloadButton report={report} label={label} />
    {reading && <ReportReader report={reading} onClose={() => setReading(null)} />}
  </div>;
}

type ReadOnlyState = {
  reports?: OperationalReport[];
  records?: { year: number; month: number; process: string; updatedAt: string }[];
};

export function OperationalFinalReport({ monthKey, userId }: { monthKey: string; userId: string }) {
  const [state, , loading, sync] = useSharedJsonState<ReadOnlyState>('operational_control_monthly_v2', {}, {
    userId, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false, pollIntervalMs: 8000,
  });
  const report = state?.reports?.find(r => r.process === finalProcess && reportPeriod(r.year, r.month) === monthKey);
  if (sync.syncError) return <button type="button" onClick={sync.refresh}>Reintentar consulta del cierre operativo</button>;
  if (loading) return <p role="status">Consultando el cierre mensual…</p>;
  if (!report) return <section className="rounded-2xl border border-slate-200 bg-white p-4 text-slate-700">
    <h3 className="font-black">Cierre de Control operativo · {monthKey}</h3>
    <p className="mt-1 text-sm">Cuando se genere el informe final en «Cierre común», aparecerá aquí para abrirlo o descargarlo.</p>
  </section>;
  const last = report.parts[report.parts.length - 1];
  return <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-950">
    <div>
      <h3 className="text-base font-black">Informe final de Control operativo · {monthKey}</h3>
      <p>Generado el {new Date(report.generatedAt).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })} · {last.author} · {report.parts.length} tarjetas</p>
      {!reportIsCurrent(report, state.records || []) && <p className="font-bold text-amber-900">Hay cambios posteriores. Revisa el cierre común antes de usar esta versión.</p>}
    </div>
    <OperationalReportActions report={report} />
  </section>;
}
