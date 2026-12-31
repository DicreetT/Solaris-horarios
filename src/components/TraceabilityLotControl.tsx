import React, { useState } from 'react';
import { Download, Factory, Truck, Plus, PackageOpen } from 'lucide-react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { FileUploader, type Attachment } from './FileUploader';
import { getDocumentAttachments, type AlbaranDocument, type AlbaranDamageEntry, type useAlbaranes } from '../hooks/useAlbaranes';
import { damageBoxEquivalent, damageTotals, lotBalance, masterLotKey, productKey } from '../utils/traceability';

type Props = {
  lot: { productName: string; lotNumber: string; albaranNumber: string };
  actor: string;
  docs: AlbaranDocument[];
  update: ReturnType<typeof useAlbaranes>['updateState'];
  received: number | null;
  factor: number;
  assembled: number | null;
  sellable?: number | null;
  stockError?: boolean;
  refreshStock?: () => void;
  confirmed?: number;
  finished: boolean;
  exhausted: boolean;
  archived: boolean;
  historical?: boolean;
  onFinish?: (boxes: number | null) => void;
  onExhaust?: () => void;
  onArchive?: () => void;
};
const button = 'rounded-xl border border-teal-200 bg-white px-3 py-2 font-bold text-teal-900 hover:bg-teal-50 disabled:opacity-50';
const field = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-slate-950';
const kindLabel = (kind: string) => kind === 'envio' ? 'Envío' : 'Producción';
const date = (value: string) => new Date(value).toLocaleDateString('es-ES');
const units = (n: number | null, unit: 'vial' | 'caja') => {
  if (n == null) return 'Sin datos';
  const label = Math.abs(n) === 1 ? unit : unit === 'vial' ? 'viales' : 'cajas';
  return n.toLocaleString('es-ES') + ' ' + label;
};
const boxesWithRemainder = (boxes: number, loose: number) =>
  units(boxes, 'caja') + (loose ? ' + ' + units(loose, 'vial') + (loose === 1 ? ' suelto' : ' sueltos') : '');
type SummaryRow = [label: string, value: string];


export function TraceabilityLotControl({
  lot, actor, docs, update, received, factor, assembled, confirmed, finished, exhausted, archived,
  onFinish, onExhaust, onArchive, historical = false, sellable, stockError, refreshStock,
}: Props) {
  const [closing, setClosing] = useState(false);
  const [boxes, setBoxes] = useState('');
  const [kind, setKind] = useState<'origen' | 'envio' | null>(null);
  const [quantity, setQuantity] = useState('');
  const [comment, setComment] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [editing, setEditing] = useState<AlbaranDamageEntry | null>(null);
  const [message, setMessage] = useState('');
  const closeForm = () => {
    setKind(null);
    setEditing(null);
    setQuantity('');
    setComment('');
    setFiles([]);
    setDocumentId('');
    setMessage('');
  };
  const code = productKey(lot.productName);
  const key = masterLotKey(code, lot.lotNumber);
  const { production, shipping } = damageTotals(docs);
  const damageLabel = (vials: number) => {
    const equivalent = damageBoxEquivalent(vials, factor);
    return units(vials, 'vial') + (equivalent ? ' = ' + equivalent : '');
  };
  const preview = +quantity > 0 ? damageBoxEquivalent(+quantity, factor) : '';
  const made = finished && confirmed != null ? confirmed : assembled;
  const balance = lotBalance(received ?? 0, factor, made ?? 0, production, shipping, finished || exhausted);
  const history = docs.flatMap(doc => doc.damageHistory.map(entry => ({ entry, doc })))
    .sort((a, b) => Date.parse(b.entry.createdAt) - Date.parse(a.entry.createdAt));
  const hasReceipt = received != null && factor > 0;
  const productionRows: SummaryRow[] = [
    ['Daños de producción', damageLabel(production)],
    ['Viales aprovechables', received == null ? 'Sin cantidad' : units(balance.goodVials, 'vial')],
    ['Cajas aprovechables', hasReceipt ? boxesWithRemainder(balance.capacity, balance.goodLoose) : 'Sin datos'],
    ['Cajas ya ensambladas', units(made, 'caja')],
    ['Pendientes de montar', finished || exhausted ? '0 cajas' : hasReceipt && made != null ? units(balance.potential, 'caja') : 'Sin datos'],
  ];
  if (finished && hasReceipt && made != null) {
    productionRows.push(['Diferencia sin explicar', units(balance.difference, 'vial')]);
  }
  const distributionRows: SummaryRow[] = [
    ['Daños de envío', damageLabel(shipping)],
    ['Cajas útiles del lote', made != null && factor ? units(balance.usable, 'caja') : 'Sin datos'],
    ['Stock vendible actual', exhausted ? '0 cajas' : archived ? 'Archivado' : stockError ? 'Sin confirmar'
      : sellable == null ? 'Consultando…' : units(sellable, 'caja')],
  ];
  const receiptRows: SummaryRow[] = [
    ['N.º de albarán', lot.albaranNumber || 'Sin número'],
    ['Viales según albarán', received == null ? 'Sin cantidad' : units(received, 'vial')],
    ['Presentación', factor ? units(factor, 'vial') + ' por caja' : 'Sin conversión'],
    ['Cajas teóricas según albarán', hasReceipt ? boxesWithRemainder(balance.boxes, balance.loose) : 'Sin datos'],
  ];
  const sections = [
    {
      title: 'Recepción del proveedor', Icon: PackageOpen, rows: receiptRows,
      accent: 'bg-slate-100 text-slate-800',
      note: received == null ? 'Completa la cantidad en «Editar lote» para calcular las cajas.' : 'Las cantidades originales se mantienen aunque registres daños.',
    },
    {
      title: 'Producción y ensamblaje', Icon: Factory, rows: productionRows,
      accent: 'bg-teal-50 text-teal-900',
      note: finished && confirmed != null
        ? 'El cierre usa las cajas buenas que confirmaste tras el control de calidad.'
        : 'Los daños de producción reducen los viales aprovechables. Las cajas ya montadas se cuentan en los movimientos de Canet.',
    },
    {
      title: 'Distribución', Icon: Truck, rows: distributionRows,
      accent: 'bg-indigo-50 text-indigo-900',
      note: 'Las útiles incluyen las vendidas y descuentan daños de envío. El stock vendible suma las existencias de Canet, Huarte y Mas Borrás.',
    },
  ];

  const download = () => {
    const pdf = new jsPDF();
    pdf.setFontSize(15);
    pdf.text(lot.productName + ' · Lote ' + lot.lotNumber, 14, 17);
    pdf.setFontSize(10);
    if (historical) pdf.text('Historial de daños · Sin registro en Canet', 14, 25);
    else pdf.text('Albarán ' + (lot.albaranNumber || '—') + ' · ' + (finished ? 'Ensamblaje finalizado' : 'En montaje') + ' · ' + (exhausted ? 'Agotado' : 'Activo'), 14, 25);
    if (historical) {
      autoTable(pdf, { startY: 30, body: [productionRows[0], distributionRows[0]] });
    } else {
      sections.forEach(({ title, rows }, index) => {
        autoTable(pdf, {
          startY: index === 0 ? 30 : (pdf as any).lastAutoTable.finalY + 4,
          head: [[{ content: title, colSpan: 2 }]], body: rows,
          headStyles: { fillColor: [15, 118, 110] }, styles: { fontSize: 9, cellPadding: 1.8 },
          columnStyles: { 0: { cellWidth: 90 } },
        });
      });
    }
    autoTable(pdf, {
      head: [['Fecha', 'Documento', 'Origen', 'Cantidad dañada', 'Comentario', 'Registrado por']],
      body: history.map(({ doc, entry }) => [date(entry.createdAt), doc.title, kindLabel(entry.kind), damageLabel(entry.quantity), entry.comment, entry.createdBy]),
      styles: { fontSize: 8 },
    });
    pdf.save('Danados-' + key.replace('|', '-') + '.pdf');
  };

  const addDamage = () => {
    if (!kind || !Number.isSafeInteger(Number(quantity)) || Number(quantity) <= 0) return;
    const now = new Date().toISOString();
    const id = documentId || docs[0]?.id || 'doc-' + key;
    const source = docs.find(doc => doc.id === id);
    if ((documentId && !source) || (editing && !source?.damageHistory.some(item => item.id === editing.id && item.updatedAt === editing.updatedAt))) {
      setMessage('Este registro ha cambiado. Cierra el formulario y vuelve a abrirlo para revisar la última versión.');
      return;
    }
    const entry: AlbaranDamageEntry = {
      id: editing?.id || crypto.randomUUID(), documentId: id, quantity: Number(quantity), kind, comment: comment.trim(),
      attachments: files, createdAt: editing?.createdAt || now, updatedAt: now, createdBy: editing?.createdBy || actor, updatedBy: actor,
    };
    update(({ products }) => {
      const current = products.find(p => p.tags.some(t => t.documents.some(d => d.id === id)))
        || products.find(p => productKey(p.name) === code);
      const timestamps = { createdAt: now, updatedAt: now };
      const product = current || { id: 'product-' + code, name: lot.productName, tags: [], ...timestamps };
      const tag = product.tags.find(t => t.documents.some(d => d.id === id))
        || product.tags.find(t => /^(viales|frascos|trazabilidad)$/i.test(t.name) && t.active)
        || { id: 'tag-' + code, name: 'Trazabilidad', active: true, documents: [], damageHistory: [], ...timestamps };
      const doc = tag.documents.find(d => d.id === id) || {
        id, title: 'Lote ' + lot.lotNumber + (lot.albaranNumber ? ' Albarán ' + lot.albaranNumber : ''),
        active: !exhausted, attachments: [], note: '', createdBy: actor, damageHistory: [], ...timestamps,
      };
      const changed = { ...doc, traceLotKey: key, updatedAt: now, updatedBy: actor, damageHistory: editing
        ? doc.damageHistory.map(item => item.id === editing.id ? entry : item)
        : [entry, ...doc.damageHistory] };
      const nextTag = { ...tag, updatedAt: now, documents: [changed, ...tag.documents.filter(d => d.id !== id)] };
      const next = { ...product, updatedAt: now, tags: [nextTag, ...product.tags.filter(t => t.id !== tag.id)] };
      return { products: [next, ...products.filter(p => p.id !== product.id)] };
    });
    closeForm();
  };

  return <section className="space-y-4 rounded-xl border border-teal-200 bg-white p-4 text-sm text-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-black">Daños del lote {lot.lotNumber}</h3>
      <button type="button" className="inline-flex items-center gap-1 text-xs font-bold text-teal-800 hover:underline" onClick={download}>
        <Download size={15} /> Descargar historial PDF
      </button>
    </div>
    {production + shipping > 0 && <p className="font-bold tabular-nums text-teal-900">
      Total de daños del lote · {damageLabel(production + shipping)}
    </p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {(['origen', 'envio'] as const).map(value => {
        const origin = value === 'origen';
        const Icon = origin ? Factory : Truck;
        const count = origin ? production : shipping;
        return <div key={value} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-black"><Icon size={17} />{kindLabel(value)}</span>
            <span className="text-sm font-bold tabular-nums text-teal-900">{damageLabel(count)}</span>
          </div>
          <p className="text-xs text-slate-600">{origin ? 'Viales que llegaron vacíos, abiertos o en mal estado.' : 'Roturas o pérdidas durante el transporte al cliente.'}</p>
          <button type="button" aria-expanded={kind === value && !editing} disabled={!!editing}
            className="inline-flex w-full items-center justify-center gap-1 rounded-lg bg-teal-700 px-3 py-2.5 font-bold text-white hover:bg-teal-800 disabled:opacity-50"
            onClick={() => setKind(value)}>
            <Plus size={16} /> Registrar daño de {origin ? 'producción' : 'envío'}
          </button>
        </div>;
      })}
    </div>
    {kind && <form className="grid gap-3 rounded-xl border border-teal-200 bg-teal-50 p-3 sm:grid-cols-2"
      onSubmit={event => { event.preventDefault(); addDamage(); }}>
      <h4 className="font-bold sm:col-span-2">{editing ? 'Editar daño' : 'Nuevo daño'} de {kindLabel(kind).toLowerCase()} · Lote {lot.lotNumber}</h4>
      {docs.length > 1 && <label className="sm:col-span-2">Albarán<select disabled={!!editing} className={field} value={documentId || docs[0].id} onChange={e => setDocumentId(e.target.value)}>
        {docs.map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
      </select></label>}
      <label>Origen<select className={field} value={kind} onChange={e => setKind(e.target.value === 'envio' ? 'envio' : 'origen')}>
        <option value="origen">Producción / proveedor</option><option value="envio">Envío / transporte</option>
      </select></label>
      <div>
        <label>Viales dañados<input autoFocus required className={field} type="number" min="1" step="1" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        {factor > 0 && <p className="mt-1 text-xs text-slate-600">Cada caja contiene {factor} {factor === 1 ? 'vial' : 'viales'}.</p>}
        <output className="mt-1 block font-bold tabular-nums text-teal-900">
          {preview && <span className="inline-block rounded-lg border border-teal-200 bg-white px-2 py-1.5">Equivalencia en cajas · {preview}</span>}
        </output>
      </div>
      <label className="sm:col-span-2">Comentario<textarea className={field} value={comment} onChange={e => setComment(e.target.value)} /></label>
      <div className="sm:col-span-2">
        <p className="mb-1 text-xs font-bold">Fotos o documentos opcionales</p>
        <FileUploader compact folderPath={'albaranes/damages/' + key.replace('|', '_')} existingFiles={files} onUploadComplete={setFiles} />
      </div>
      {message && <p className="text-red-800 sm:col-span-2" role="alert">{message}</p>}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className="rounded-lg bg-teal-700 px-4 py-2 font-bold text-white disabled:opacity-50"
          disabled={!Number.isSafeInteger(+quantity) || +quantity <= 0}>{editing ? 'Guardar cambios' : 'Guardar daño'}</button>
        <button type="button" className={button} onClick={closeForm}>Cancelar</button>
      </div>
    </form>}
    <details className="rounded-lg border border-slate-200 p-3">
      <summary className="cursor-pointer font-bold">Historial de dañados · {history.length}</summary>
      {!history.length && <p className="mt-2 text-slate-600">Todavía no se han registrado daños.</p>}
      {history.map(({ entry, doc }) => <div className="mt-2 border-t pt-2 text-xs" key={entry.id}>
        <button type="button" disabled={!!kind} className="float-right font-bold text-teal-800 underline disabled:opacity-40"
          onClick={() => {
            setEditing(entry);
            setDocumentId(doc.id);
            setQuantity(String(entry.quantity));
            setKind(entry.kind);
            setComment(entry.comment);
            setFiles(entry.attachments);
          }}>Editar daño</button>
        <strong>{kindLabel(entry.kind)} · {damageLabel(entry.quantity)}</strong> · {date(entry.createdAt)} · {entry.createdBy} · {doc.title}
        <p className="whitespace-pre-wrap">{entry.comment}</p>
        {entry.attachments.map(file => <a key={file.url} className="mr-3 text-teal-800 underline" href={file.url} target="_blank" rel="noreferrer">{file.name}</a>)}
      </div>)}
    </details>
    {docs.map(doc => <div key={doc.id} className="flex flex-wrap gap-3 break-all text-xs">
      <strong>{doc.title}</strong>{doc.note}
      {getDocumentAttachments(doc).map(file => <a className="text-teal-800 underline" key={file.url} href={file.url} target="_blank" rel="noreferrer">{file.name}</a>)}
    </div>)}
    {!historical && <>
    <h3 className="font-black">{finished ? 'Ensamblaje finalizado' : 'Ensamblaje pendiente'} · {exhausted ? 'Lote agotado' : 'Lote activo'}{archived && ' · Archivado'}</h3>
    <div className="grid gap-3 lg:grid-cols-3" aria-live="polite">
      {sections.map(({ title, Icon, rows, accent, note }) => (
        <section key={title} aria-label={title} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200">
          <h4 className={`flex items-center gap-2 px-3 py-3 text-sm font-black ${accent}`}>
            <Icon size={17} className="shrink-0" />{title}
          </h4>
          <dl className="flex-1 divide-y divide-slate-100 px-3">
            {rows.map(([label, value]) => <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2.5">
              <dt className="text-xs font-medium text-slate-600">{label}</dt>
              <dd className={`break-words font-bold tabular-nums ${label === 'Stock vendible actual' ? 'text-lg text-indigo-900' : 'text-slate-950'}`}>{value}</dd>
            </div>)}
          </dl>
          <p className="border-t border-slate-100 bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">{note}</p>
          {rows === distributionRows && stockError && !exhausted && !archived &&
            <button type="button" className="m-3 text-xs font-bold text-teal-800 underline" onClick={refreshStock}>Reintentar consulta de stock</button>}
        </section>
      ))}
    </div>
    {received != null && production > received && <p role="alert" className="text-amber-900">Los daños de producción superan los viales del albarán. Revisa las cantidades.</p>}
    {factor > 0 && made != null && shipping > made * factor && <p className="text-amber-900">Los daños de envío superan las cajas buenas registradas. Revisa las cantidades.</p>}
    {assembled == null && <p role="status">Movimientos de Canet pendientes de confirmar.</p>}
    {finished && confirmed != null && assembled != null && confirmed !== assembled &&
      <p className="rounded-lg bg-amber-50 p-2 text-amber-900">En movimientos constan {assembled} cajas. Revisa la diferencia de {confirmed - assembled} en Canet. El cierre no genera entradas ni salidas.</p>}
    <div className="flex flex-wrap gap-2 text-xs">
      <button className={button} onClick={() => {
        if (finished) {
          if (window.confirm('¿Reabrir el ensamblaje? Se volverán a usar las cajas registradas en movimientos.')) onFinish(null);
          return;
        }
        setBoxes(String(assembled ?? ''));
        setClosing(!closing);
      }}>
        {finished ? 'Reabrir ensamblaje' : 'Finalizar ensamblaje'}
      </button>
      <button className={button} onClick={() => {
        if (exhausted || window.confirm('¿Se ha vendido todo el lote? Dejará de aparecer como disponible en stock.')) onExhaust();
      }}>{exhausted ? 'Reactivar lote' : 'Agotar lote'}</button>
      <button className={button} onClick={() => {
        if (archived || window.confirm('¿Ocultar el lote en stock y en el panel? Conservarás su historial.')) onArchive();
      }}>{archived ? 'Restaurar lote' : 'Archivar lote'}</button>
    </div>
    {closing && !finished && <div className="space-y-2 rounded-lg bg-teal-50 p-3">
      <label className="block font-semibold">Cajas buenas montadas tras el control de calidad
        <input type="number" min="0" step="1" className={field} value={boxes} onChange={e => setBoxes(e.target.value)} />
      </label>
      {received != null && factor > 0 && <p>Según el albarán y los daños de producción caben {balance.capacity} cajas completas.</p>}
      <button className={button} disabled={!boxes || !Number.isSafeInteger(+boxes) || +boxes < 0}
        onClick={() => { onFinish(+boxes); setClosing(false); }}>Confirmar ensamblaje</button>
    </div>}
    </>}
  </section>;
}
