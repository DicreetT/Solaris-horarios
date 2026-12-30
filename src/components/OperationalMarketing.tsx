import { reportFields, type CustomReport } from '../utils/operationalReports';
import React, { useMemo } from 'react';
import { FINANCE_OPERATIONS_KEY, normalizeFinanceOperationsState, type FinanceOperationsState, type PromotionRecord } from '../hooks/useFinanceOperations';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import { availableCoupons, marketingSummary, salesChange } from '../utils/operationalMarketing';

type Props = {
  reportRef: React.Ref<CustomReport>;
  year: number;
  month: number;
  sales: { product: string; quantity: number }[];
  previousSales: Props['sales'];
  stock: { product: string; stock: number }[];
  inventoryStatus: string;
  products: { code: string; label: string }[];
  fields: Record<string, string>;
  previousFields?: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled: boolean;
};

const input = 'mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100';
const panel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-bold text-slate-700';
const title = 'text-base font-black text-slate-950';
const hint = 'text-xs font-semibold leading-5 text-slate-600';
const dateKey = (date: Date) => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
const monthName = (date: Date) => date.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
const units = (n: number) => n.toLocaleString('es-ES') + ' ud.';
const couponLabel = (coupon: PromotionRecord) => [coupon.couponCode, coupon.name].filter(Boolean).join(' · ');
const emptyFinance: FinanceOperationsState = { promotions: [], promotionMetaByProjectId: {}, monthlyReports: [] };

export function OperationalMarketing({ reportRef, year, month, sales, previousSales, stock, inventoryStatus, products, fields, previousFields: plan = {}, onChange, disabled }: Props) {
  const [finance, , loading, sync] = useSharedJsonState(FINANCE_OPERATIONS_KEY, emptyFinance, {
    initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false, pollIntervalMs: 30000,
  });
  const promotions = useMemo(() => normalizeFinanceOperationsState(finance).promotions, [finance]);
  const today = dateKey(new Date());
  const next = new Date(year, month, 1);
  const previous = new Date(year, month - 2, 1);
  const active = availableCoupons(promotions, today, today);
  const options = availableCoupons(promotions, dateKey(next), dateKey(new Date(year, month + 1, 0)), true);
  const { rows, best, least, total, previousTotal } = useMemo(
    () => marketingSummary(sales, previousSales, stock), [sales, previousSales, stock]);
  const name = (code: string) => products.find(p => p.code === code)?.label || code;
  const focus = fields.marketingProduct || (!inventoryStatus && least[0]?.product) || '';
  const selectedStock = rows.find(item => item.product === focus)?.stock || 0;
  const choices = new Set([...rows.map(item => item.product), ...products.map(item => item.code), focus].filter(Boolean));
  const result = rows.find(item => item.product === plan.marketingProduct);
  const actual = result?.sold ?? 0;
  const baseline = result?.previous ?? 0;
  React.useImperativeHandle(reportRef, () => ({
    unavailable: loading || !!sync.syncError || !!inventoryStatus,
    tables: [
      reportFields('Indicadores del mes', [
        ['Más vendido', best.map(item => name(item.product)).join(', ')],
        ['Menos vendido con stock', least.map(item => name(item.product)).join(', ')],
        ['Ventas del mes', total], ['Ventas del mes anterior', previousTotal],
        ['Variación', salesChange(total, previousTotal)],
        ['Cupones activos al generar', active.map(item => [couponLabel(item), item.products, item.endDate].filter(Boolean).join(' · ')).join('\n') || 'Ninguno'],
      ]),
      { title: 'Ventas y existencias', columns: ['Producto', 'Vendidas', 'Mes anterior', 'Variación', 'Stock', 'Zoho'],
        rows: rows.map(r => [name(r.product), String(r.sold), String(r.previous), salesChange(r.sold, r.previous),
          String(r.stock), fields['marketingZoho.' + r.product] || '']) },
      ...(plan.marketingProduct ? [reportFields('Evaluación del plan anterior', [
        ['Producto', name(plan.marketingProduct)], ['Público', plan.marketingAudience], ['Acción', plan.marketingAction],
        ['Cupón', plan.marketingCouponName], ['Objetivo', plan.marketingTarget], ['Ventas anteriores', baseline],
        ['Ventas actuales', actual], ['Variación', salesChange(actual, baseline)], ['Pedidos con cupón', fields.marketingOrders],
        ['Margen (€)', fields.marketingMargin], ['Decisión', fields.marketingDecision], ['Aprendizaje', fields.marketingLearning],
      ])] : []),
      reportFields('Plan para ' + monthName(next), [
        ['Producto a impulsar', name(focus)], ['Objetivo', fields.marketingTarget], ['Cupón', fields.marketingCouponName],
        ['Público y barreras', fields.marketingAudience], ['Acción y canal', fields.marketingAction],
      ]),
    ],
  }));
  const changePlan = (key: string, value: string) => {
    // Pin the suggestion as soon as the plan is edited, even if the ranking changes later.
    if (!fields.marketingProduct && focus) onChange('marketingProduct', focus);
    onChange(key, value);
  };
  const ranking = (label: string, items: typeof rows, empty: string) => (
    <div className="rounded-xl border border-blue-100 bg-blue-50 p-3">
      <p className="text-xs font-bold text-blue-800">{label}</p>
      <p className="mt-1 text-base font-black text-slate-950">{items.map(item => name(item.product)).join(', ') || empty}</p>
      {!!items.length && <p className="mt-1">{units(items[0].sold)}{items.length > 1 ? ' por producto' : ''}</p>}
    </div>
  );
  return (
    <>
      <section className={panel}>
        <h3 className={title}>Indicadores del mes</h3>
        {inventoryStatus ? <p role="status">{inventoryStatus}</p> : <>
          <div className="grid gap-3 md:grid-cols-3">
            {ranking('Más vendido', best, 'Sin ventas registradas')}
            {ranking('Menos vendido con stock', least, 'Sin stock registrado')}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="text-xs">Ventas frente a {monthName(previous)}</p>
              <p className="mt-1 text-base font-black text-slate-950">{salesChange(total, previousTotal)}</p>
              <p className="mt-1">{units(total)} frente a {units(previousTotal)}</p>
            </div>
          </div>
          <p className={hint}>Se suman las salidas por venta de Canet y Huarte, sin restar devoluciones. El stock es la referencia de Inventario. Los datos de Zoho se anotan a mano y no cambian el cálculo.</p>
          {rows.length > 0 && <div className="overflow-x-auto">
            <table className="block w-full text-left text-sm md:table md:whitespace-nowrap md:text-right">
              <thead className="hidden bg-slate-50 text-xs text-slate-600 md:table-header-group"><tr>
                <th className="p-2 text-left">Producto</th><th className="p-2">Vendidas</th><th className="p-2">Mes anterior</th>
                <th className="p-2">Variación</th><th className="p-2">Stock</th><th className="p-2">Zoho (ud.) · opcional</th>
              </tr></thead>
              <tbody className="block md:table-row-group">{rows.map(item => <tr key={item.product} className="grid grid-cols-2 border-t border-slate-200 py-2 md:table-row">
                <th className="col-span-2 bg-slate-50 p-2 text-left md:bg-transparent">{name(item.product)}</th>
                <td className="p-2"><span className="block text-xs text-slate-500 md:hidden">Vendidas</span>{item.sold}</td>
                <td className="p-2"><span className="block text-xs text-slate-500 md:hidden">Mes anterior</span>{item.previous}</td>
                <td className="p-2"><span className="block text-xs text-slate-500 md:hidden">Variación</span>{salesChange(item.sold, item.previous)}</td>
                <td className="p-2"><span className="block text-xs text-slate-500 md:hidden">Stock</span>{item.stock}</td>
                <td className="col-span-2 flex items-center justify-between p-2 md:table-cell md:p-1">
                  <span className="text-xs text-slate-500 md:hidden">Zoho (ud.) · opcional</span>
                  <input aria-label={`Unidades Zoho de ${name(item.product)}`} type="number" min="0" className="w-24 rounded-lg border border-slate-300 p-2 text-right text-slate-900"
                  disabled={disabled} value={fields['marketingZoho.' + item.product] || ''} onChange={event => onChange('marketingZoho.' + item.product, event.target.value)} /></td>
              </tr>)}</tbody>
            </table>
          </div>}
        </>}
        <div className="rounded-xl bg-teal-50 p-3 text-teal-900">
          <h4 className="font-black">Cupones activos hoy {loading || sync.syncError ? '' : `(${active.length})`}</h4>
          {loading ? 'Consultando cupones…' : sync.syncError ? 'No se pudieron consultar los cupones.' :
            <ul className="mt-1 flex flex-wrap gap-2">{active.map(item => <li key={item.id} className="rounded-lg border border-teal-100 bg-white px-2 py-1 text-xs">
              {couponLabel(item)}{item.products && ' · ' + item.products}{item.endDate && ' · hasta ' + item.endDate.split('-').reverse().join('/')}
            </li>)}</ul>}
        </div>
      </section>
      {plan.marketingProduct && <fieldset className={panel} disabled={disabled}>
        <h3 className={title}>Resultado del plan de {monthName(previous)} · {name(plan.marketingProduct)}</h3>
        <p className="whitespace-pre-wrap">{[plan.marketingAudience, plan.marketingAction, plan.marketingCouponName].filter(Boolean).join(' · ')}</p>
        {!inventoryStatus && <div className="rounded-lg bg-blue-50 p-3 text-blue-950">
          {units(baseline)} el mes anterior → {units(actual)} este mes · {salesChange(actual, baseline)}
          {plan.marketingTarget && <p>Objetivo de {units(Number(plan.marketingTarget))} · {actual >= Number(plan.marketingTarget) ? 'Alcanzado' : `Faltan ${units(Number(plan.marketingTarget) - actual)}`}</p>}
        </div>}
        <p className={hint}>La comparación se actualiza con las ventas del mismo producto. Revisa el resultado al cierre, ya que las ventas también pueden variar por otros motivos.</p>
        <div className="grid gap-3 md:grid-cols-3">
          <label>Pedidos con el cupón<input className={input} type="number" min="0" value={fields.marketingOrders || ''} onChange={e => onChange('marketingOrders', e.target.value)} /></label>
          <label>Margen tras descuentos (€)<input className={input} type="number" step="0.01" value={fields.marketingMargin || ''} onChange={e => onChange('marketingMargin', e.target.value)} /></label>
          <label>Decisión<select className={input} value={fields.marketingDecision || ''} onChange={e => onChange('marketingDecision', e.target.value)}>
            <option value="">Pendiente de evaluar</option><option>Repetir</option><option>Ajustar</option><option>Detener</option>
          </select></label>
        </div>
        <label className="block">¿Qué funcionó y qué cambiarías?<textarea className={input + ' min-h-20 py-2'} value={fields.marketingLearning || ''} onChange={e => onChange('marketingLearning', e.target.value)} /></label>
      </fieldset>}
      <fieldset className={panel} disabled={disabled}>
        <h3 className={title}>Plan de marketing para {monthName(next)}</h3>
        <p className={hint}>Sugerimos el producto con menos ventas y stock disponible. En caso de empate, priorizamos el de mayor stock. Al guardar el plan podrás evaluar ese producto el próximo mes.</p>
        <div className="grid gap-3 md:grid-cols-3">
          <label>Producto a impulsar<select className={input} value={focus} onChange={e => onChange('marketingProduct', e.target.value)}>
            <option value="" disabled>Elige un producto</option>
            {[...choices].map(code => <option key={code} value={code}>{name(code)}</option>)}
          </select></label>
          <label>Objetivo de ventas (ud.)<input disabled={!focus} className={input} type="number" min="1" value={fields.marketingTarget || ''} onChange={e => changePlan('marketingTarget', e.target.value)} /></label>
          <label>Cupón para la campaña<select className={input} disabled={!focus || loading || !!sync.syncError} value={fields.marketingCoupon || ''} onChange={e => {
            const item = options.find(c => c.id === e.target.value);
            changePlan('marketingCoupon', item?.id || '');
            onChange('marketingCouponName', item ? couponLabel(item) : '');
          }}>
            <option value="">Sin cupón</option>
            {fields.marketingCoupon && !options.some(item => item.id === fields.marketingCoupon) && <option value={fields.marketingCoupon}>{fields.marketingCouponName} (guardado)</option>}
            {options.map(item => <option value={item.id} key={item.id}>{couponLabel(item)}</option>)}
          </select></label>
        </div>
        {!inventoryStatus && focus && (selectedStock === 0 || Number(fields.marketingTarget) > selectedStock) && (
          <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Stock de {name(focus)} en Inventario · {units(selectedStock)}. Confirma la reposición antes de lanzar la campaña.</p>
        )}
        <label className="block">¿A quién queremos llegar y qué frena la compra?<input disabled={!focus} className={input} value={fields.marketingAudience || ''} onChange={e => changePlan('marketingAudience', e.target.value)} /></label>
        <label className="block">¿Qué acción probaremos y por qué canal?<textarea disabled={!focus} className={input + ' min-h-20 py-2'} placeholder="Ej. enviar un correo a clientes que ya compraron el producto y ofrecerles un cupón de recompra." value={fields.marketingAction || ''} onChange={e => changePlan('marketingAction', e.target.value)} /></label>
      </fieldset>
    </>
  );
}
