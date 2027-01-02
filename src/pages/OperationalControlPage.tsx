import { historySlotPrefix } from '../utils/sharedJsonHistorySlots';
import { OperationalReportActions } from '../components/OperationalReportActions';
import { finalProcess, mergeReports, reportFields, reportIsCurrent, type CustomReport, type OperationalReport, type ReportPart, type ReportTable } from '../utils/operationalReports';
import { OperationalCustomerService } from '../components/OperationalCustomerService';
import { serviceIncidents } from '../utils/operationalCustomerService';
import { OperationalMarketing } from '../components/OperationalMarketing';
import { SharedSaveStatus } from '../components/SharedSaveStatus';
import { stampInventoryFields, mergeInventoryFields } from '../utils/inventoryDailyMerge';
import { boxFactor, damageBoxCount, damageBoxEquivalent, productKey as traceProductKey, vialCount } from '../utils/traceability';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AtSign,
  AlertTriangle,
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  FileCheck2,
  FileText,
  Lock,
  Monitor,
  Headset,
  PackageCheck,
  RotateCcw,
  Save,
  Send,
  ShoppingCart,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { USERS } from '../constants';
import { sharedJsonHistoryKeyFor, useSharedJsonState } from '../hooks/useSharedJsonState';
import { useInventoryMovementsDB, type InventoryMovementRow } from '../hooks/useInventoryMovementsDB';
import { useTodos } from '../hooks/useTodos';
import { supabase } from '../lib/supabase';
import { emitSuccessFeedback } from '../utils/uiFeedback';
import { getOperationalControlUrl, makeOperationalControlTag } from '../utils/taskLinks';
import { FileUploader, type Attachment } from '../components/FileUploader';
import {
  calculateInventoryStockSnapshot,
  formatInventoryWarehouseLabel,
  getInventorySignedQuantity,
  normalizeInventoryWarehouse,
} from '../utils/inventoryStock';
import {
  INVENTORY_MONTHLY_CLOSURES_KEY,
  type InventoryMonthlyCloseScope,
  type InventoryMonthlyCloseSnapshot,
} from '../utils/inventoryMonthlyClose';
import { latestCanetClose, canetStockAfterClose, normalizeCanetMovements, type Movement } from '../utils/canetStock';
import canetSeed from '../data/inventory_seed.json';
import huarteSeed from '../data/inventory_facturacion_seed.json';

type ProcessKey =
  | 'entradas_canet'
  | 'traspasos_huarte'
  | 'ensamblajes'
  | 'inventario_stock'
  | 'ventas_salidas'
  | 'contabilidad'
  | 'sistemas_analytics'
  | 'estado_almacen'
  | 'atencion_cliente'
  | 'cierre_comun';

type StatusKey = 'pendiente' | 'correcto' | 'revision' | 'critica';
type FieldType = 'text' | 'number' | 'date' | 'textarea' | 'money' | 'status';

type ProcessRecord = {
  id: string;
  process: ProcessKey;
  year: number;
  month: number;
  status: StatusKey;
  reviewed: boolean;
  reportOutdated?: boolean;
  _fieldVersions?: Record<string, string>;
  _fieldVersionBase?: string;
  fields: Record<string, string>;
  checklist: Record<string, boolean>;
  attachments: Record<string, Attachment[]>;
  participantProgress?: Record<string, ParticipantProgress>;
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
};

type ParticipantProgress = {
  label: string;
  savedAt?: string;
  savedBy?: string;
  savedByName?: string;
  reviewedAt?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewRemovedAt?: string;
};

type MonthClosure = {
  id: string;
  year: number;
  month: number;
  closed: boolean;
  closedAt?: string;
  closedBy?: string;
  closedByName?: string;
  reopenedAt?: string;
  reopenedBy?: string;
  reopenedByName?: string;
  archiveId?: string;
};

type OperationalMonthArchive = {
  id: string;
  year: number;
  month: number;
  monthLabel: string;
  closedAt: string;
  closedBy: string;
  closedByName: string;
  records: ProcessRecord[];
  statusCounts: Record<StatusKey, number>;
  missingAttachments: number;
  openIncidentCount: number;
};

type OperationalMonthlyState = {
  reports?: OperationalReport[];
  records: ProcessRecord[];
  monthClosures: MonthClosure[];
  operationalClosures?: OperationalMonthArchive[];
};

type OperationalHistorySnapshot = {
  id: string;
  savedAt: string;
  source?: 'before_remote' | 'after_save' | 'backup_non_empty';
  updatedBy?: string | null;
  payload: OperationalMonthlyState;
};

type MetricField = {
  id: string;
  label: string;
  type?: FieldType;
  hint?: string;
};

type TableDefinition = {
  id: string;
  title: string;
  subtitle?: string;
  columns: string[];
  rows: string[];
};

type ProcessDefinition = {
  key: ProcessKey;
  index: number;
  title: string;
  shortTitle: string;
  responsible: string;
  review?: string;
  warehouse?: string;
  accounting?: string;
  users: string[];
  icon: React.ElementType;
  color: {
    text: string;
    border: string;
    soft: string;
    button: string;
    ring: string;
  };
  summary: string;
  fields?: MetricField[];
  tables?: TableDefinition[];
  checklist?: string[];
  attachments: string[];
  validations: string[];
};

type GenericRow = Record<string, any>;

type TraceabilityDossierState = {
  suppliers?: Array<{
    id: string;
    name: string;
    sanitaryRegister?: string;
    products?: Array<{ id: string; name: string; reference?: string; category?: string; unit?: string }>;
  }>;
  lots?: Array<{
    id: string;
    productName: string;
    lotNumber: string;
    quantity?: string;
    quantityUnit?: string;
    deliveryDate?: string;
    albaranNumber?: string;
    zohoPurchaseOrder?: string;
    zohoInvoiceNumber?: string;
    deliveryNoteQuantity?: string;
    calculatedBoxes?: string;
    expiryDate?: string;
    status?: string;
    entries?: Array<{
      id: string;
      supplierId: string;
      supplierProductId: string;
      deliveryDate?: string;
      albaranNumber?: string;
      solarisInvoiceNumber?: string;
      deliveryNoteQuantity?: string;
      quantity?: string;
      quantityMatchesInvoice?: string;
      quantityDifference?: string;
      quantityCheckNotes?: string;
      expiryDate?: string;
      attachments?: Record<string, Attachment[]>;
    }>;
  }>;
};

type AlbaranesState = {
  products?: Array<{
    id: string;
    name: string;
    createdAt?: string;
    damageHistory?: Array<{
      id: string;
      documentId?: string;
      quantity?: number;
      cantidad?: number;
      kind?: 'origen' | 'envio';
      comment?: string;
      comentario?: string;
      createdAt?: string;
      fecha?: string;
      updatedAt?: string;
      createdBy?: string;
      attachments?: Attachment[];
    }>;
    documents?: Array<{
      id: string;
      title?: string;
      damageHistory?: Array<{
        id: string;
        documentId?: string;
        quantity?: number;
        cantidad?: number;
        kind?: 'origen' | 'envio';
        comment?: string;
        comentario?: string;
        createdAt?: string;
        fecha?: string;
        updatedAt?: string;
        createdBy?: string;
        attachments?: Attachment[];
      }>;
    }>;
    tags?: Array<{
      id: string;
      name: string;
      createdAt?: string;
      damageHistory?: Array<{
        id: string;
        documentId?: string;
        quantity?: number;
        cantidad?: number;
        kind?: 'origen' | 'envio';
        comment?: string;
        comentario?: string;
        createdAt?: string;
        fecha?: string;
        updatedAt?: string;
        createdBy?: string;
        attachments?: Attachment[];
      }>;
      documents?: Array<{
        id: string;
        title?: string;
        damageHistory?: Array<{
          id: string;
          documentId?: string;
          quantity?: number;
          cantidad?: number;
          kind?: 'origen' | 'envio';
          comment?: string;
          comentario?: string;
          createdAt?: string;
          fecha?: string;
          updatedAt?: string;
          createdBy?: string;
          attachments?: Attachment[];
        }>;
      }>;
    }>;
  }>;
};

type LotAssemblyFinalizationEntry = {
  cajas_buenas?: number;
  id: string;
  producto: string;
  lote: string;
  ensamblaje_finalizado: 'SI' | 'NO';
  updatedAt: string;
  updatedBy?: string;
};

const INVENTORY_CANET_LOT_FINALIZATIONS_KEY = 'inventory_canet_lot_finalizations_v1';
const RECEIPT_DIFFERENCE = 'Diferencia albarán vs cierre Lunaris';
const AUTOMATIC_DATA_TABLE_IDS = new Set([
  'ensamblajes',
  'danados_ensamblaje',
  'ensamblajes_finalizados',
  'traspasos',
  'stock',
  'ventas_producto_lote',
  'devoluciones_lunaris',
]);

function isControlSnapshot(value: unknown): value is OperationalMonthlyState {
  return Array.isArray((value as OperationalMonthlyState | null)?.records);
}

const CONTROL_KEY = 'operational_control_monthly_v2';
const EMPTY_STATE: OperationalMonthlyState = {
  records: [],
  monthClosures: [],
  operationalClosures: [],
};

const STATUS_META: Record<StatusKey, { label: string; short: string; dot: string; badge: string; border: string }> = {
  correcto: {
    label: 'Completado',
    short: 'Correcto',
    dot: 'bg-emerald-600',
    badge: 'bg-emerald-100 text-emerald-800',
    border: 'border-emerald-200',
  },
  revision: {
    label: 'En revisión',
    short: 'Revisión',
    dot: 'bg-amber-400',
    badge: 'bg-amber-100 text-amber-800',
    border: 'border-amber-200',
  },
  critica: {
    label: 'Incidencia',
    short: 'Crítico',
    dot: 'bg-red-500',
    badge: 'bg-red-100 text-red-700',
    border: 'border-red-200',
  },
  pendiente: {
    label: 'Pendiente',
    short: 'Pendiente',
    dot: 'bg-slate-300',
    badge: 'bg-slate-100 text-slate-600',
    border: 'border-slate-200',
  },
};

const DIFFERENCE_REASONS = [
  'Movimiento pendiente',
  'Traspaso pendiente',
  'Devolución',
  'Error de lectura',
  'Error del sistema',
  'Producto dañado',
  'Evolución / ajuste justificado',
  'Pendiente investigar',
  'Otro',
];

const PRODUCT_OPTIONS = [
  { code: 'SV', label: 'Solar Vital' },
  { code: 'ENT', label: 'Enterovital' },
  { code: 'AV', label: 'Aviro Vital' },
  { code: 'RG', label: 'Regenerium' },
  { code: 'ISO', label: 'Isotónico' },
  { code: 'KL', label: 'Cala' },
];

const BASE_LOTS_BY_PRODUCT: Record<string, string[]> = {
  SV: ['2511A34', '2601A35', '2602A36'],
  ENT: ['2511A20', '2603A21'],
  AV: ['2403A05', '2410A06', '2507A07'],
  RG: ['2504A04'],
  ISO: ['250932'],
  KL: ['260101'],
};

const productLookupKey = (value: unknown) => normalize(String(value || '')).replace(/[^a-z0-9]+/g, '');
const PRODUCT_CODE_BY_LABEL = new Map(
  PRODUCT_OPTIONS.flatMap((product) => [
    [normalize(product.code), product.code],
    [normalize(product.label), product.code],
    [productLookupKey(product.code), product.code],
    [productLookupKey(product.label), product.code],
  ]),
);

const operationalProductCode = (value: unknown) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const normalized = normalize(raw);
  return PRODUCT_CODE_BY_LABEL.get(normalized) || PRODUCT_CODE_BY_LABEL.get(productLookupKey(raw)) || traceProductKey(raw);
};

const operationalLotCode = (value: unknown) => {
  const compact = String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!compact) return '';
  const longMatch = compact.match(/2[3-9]\d{2}A\d{2}|2[3-9]\d{4}/);
  if (longMatch) return longMatch[0];
  const shortLotMatch = compact.match(/[A-Z]\d{2}$/) || compact.match(/[A-Z]\d{2}/);
  if (shortLotMatch) return shortLotMatch[0];
  return compact.replace(/^LOTE/, '');
};
const operationalLotCodeFromText = (value: unknown) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const longMatch = compact.match(/2[3-9]\d{2}A\d{2}|2[3-9]\d{4}/);
  if (longMatch) return longMatch[0];
  const explicitALot = compact.match(/A\d{2}/);
  if (explicitALot) return explicitALot[0];
  const lotWord = raw.match(/\b(?:LOTE|LOT)\s*([A-Z]?\d{2})\b/i);
  if (lotWord) {
    const token = lotWord[1].toUpperCase();
    return /^[A-Z]\d{2}$/.test(token) ? token : `A${token}`;
  }
  const productLot = raw.match(/\b(?:SV|SOLAR\s*VITAL|SOLARVITAL|ENT|ENTERO\s*VITAL|ENTEROVITAL|AV|AVIRO\s*VITAL|VIROVITAL)\D*([A-Z]?\d{2})\b/i);
  if (productLot) {
    const token = productLot[1].toUpperCase();
    return /^[A-Z]\d{2}$/.test(token) ? token : `A${token}`;
  }
  return operationalLotCode(value);
};
const isLongOperationalLot = (value: string) => {
  const lot = operationalLotCode(value);
  return /^2[3-9]\d{2}A\d{2}$/.test(lot) || /^2[3-9]\d{4}$/.test(lot);
};
const isLikelyOperationalLotCode = (value: unknown) => {
  const lot = operationalLotCode(value);
  return /^A\d{2}$/i.test(lot) || /^\d{2}$/.test(lot) || /^2[3-9]\d{2}A\d{2}$/.test(lot) || /^2[3-9]\d{4}$/.test(lot);
};
const isActiveOperationalLot = (row: GenericRow) => {
  const state = normalize(String(row.estado || row.activo_si_no || row.activo || 'ACTIVO'));
  return !state || (!state.includes('agotado') && !state.includes('archivado') && state !== 'no');
};
const normalizeAssemblyFinalized = (value: unknown) => {
  const token = normalize(String(value || ''));
  return token === 'si' || token === 'true' || token === '1' || token === 'finalizado';
};
const operationalLotMatches = (left: unknown, right: unknown) => {
  const a = operationalLotCode(left);
  const b = operationalLotCode(right);
  if (!a || !b) return false;
  return a === b || a.endsWith(b) || b.endsWith(a);
};
const operationalLotCompareToken = (value: unknown) =>
  String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0');
const canonicalOperationalLotForProduct = (knownLots: GenericRow[], productRaw: unknown, lotRaw: unknown) => {
  const product = operationalProductCode(productRaw);
  const lot = operationalLotCode(lotRaw);
  const token = operationalLotCompareToken(lot);
  if (!product || !lot || !token) return lot;
  const candidates = [
    ...(BASE_LOTS_BY_PRODUCT[product] || []),
    ...knownLots
      .filter((row) => operationalProductCode(row?.producto || row?.product) === product)
      .map((row) => operationalLotCode(row?.lote || row?.lot))
      .filter(Boolean),
  ];
  const uniqueCandidates = Array.from(new Set(candidates));
  const best = uniqueCandidates
    .filter((candidate) => {
      const candidateToken = operationalLotCompareToken(candidate);
      return candidateToken === token || candidateToken.endsWith(token) || token.endsWith(candidateToken);
    })
    .sort((a, b) => operationalLotCompareToken(b).length - operationalLotCompareToken(a).length)[0];
  return best || lot;
};
const numberFromControlValue = (value: unknown) => parseControlNumber(String(value || '')) || 0;
const formatControlQuantity = (value: number, decimals = 2) => {
  if (!Number.isFinite(value)) return '-';
  const rounded = Number(value.toFixed(decimals));
  return rounded.toLocaleString('es-ES', { maximumFractionDigits: decimals });
};
const traceabilityDateInMonth = (value: unknown, targetYear: number, targetMonth: number) => {
  const date = parseOperationalDate(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getFullYear() === targetYear && date.getMonth() + 1 === targetMonth;
};
const traceabilityFilesCount = (attachments?: Record<string, Attachment[]>) => (
  Object.values(attachments || {}).reduce((total, files) => total + (Array.isArray(files) ? files.length : 0), 0)
);
const parseOperationalDate = (value: unknown): Date => {
  const raw = String(value || '').trim();
  if (!raw) return new Date(Number.NaN);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const date = new Date(`${raw.slice(0, 10)}T00:00:00`);
    return Number.isNaN(date.getTime()) ? new Date(Number.NaN) : date;
  }
  const slash = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (slash) {
    const date = new Date(
      Number(slash[3]),
      Number(slash[2]) - 1,
      Number(slash[1]),
      Number(slash[4] || 0),
      Number(slash[5] || 0),
      Number(slash[6] || 0),
      0,
    );
    return Number.isNaN(date.getTime()) ? new Date(Number.NaN) : date;
  }
  const normalizedNumber = Number(raw.replace(',', '.'));
  if (Number.isFinite(normalizedNumber) && normalizedNumber > 20000 && normalizedNumber < 80000) {
    const date = new Date((normalizedNumber - 25569) * 86400 * 1000);
    return Number.isNaN(date.getTime()) ? new Date(Number.NaN) : date;
  }
  const fallback = new Date(raw);
  return Number.isNaN(fallback.getTime()) ? new Date(Number.NaN) : fallback;
};
const movementDateInMonth = (movement: InventoryMovementRow, targetYear: number, targetMonth: number) => {
  const date = parseOperationalDate((movement as any).fecha || (movement as any).date || (movement as any).created_at);
  if (Number.isNaN(date.getTime())) return false;
  return date.getFullYear() === targetYear && date.getMonth() + 1 === targetMonth;
};
const isoDateInMonth = (value: unknown, targetYear: number, targetMonth: number) => {
  const date = parseOperationalDate(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getFullYear() === targetYear && date.getMonth() + 1 === targetMonth;
};
const isTransferLikeMovement = (movement: InventoryMovementRow) => {
  const haystack = normalize([
    movement.tipo_movimiento,
    (movement as any).cliente,
    (movement as any).destino,
    (movement as any).source,
    (movement as any).notas,
  ].filter(Boolean).join(' '));
  return haystack.includes('traspas') || haystack.includes('transfer') || haystack.includes('traslado');
};
const isSaleMovement = (movement: InventoryMovementRow) => {
  const type = normalize(String(movement.tipo_movimiento || ''));
  return type.includes('venta') && !isTransferLikeMovement(movement);
};
const isTransferOrShipmentMovement = (movement: InventoryMovementRow) => {
  if (isTransferLikeMovement(movement)) return true;
  const type = normalize(String(movement.tipo_movimiento || ''));
  return !isSaleMovement(movement) && (type.includes('envio') || type.includes('salida'));
};
const transferOriginFromNotes = (movement: InventoryMovementRow) => {
  const notes = String((movement as any).notas || '');
  const match = notes.match(/desde\s+([^|]+)/i);
  return formatInventoryWarehouseLabel(match?.[1] || '').trim();
};
const isIncomingTransferMovement = (movement: InventoryMovementRow) => {
  const type = normalize(String(movement.tipo_movimiento || '')).replace(/[\s-]+/g, '_');
  const source = normalize(String((movement as any).source || ''));
  const notes = normalize(String((movement as any).notas || ''));
  return (
    type.includes('entrada_traspas')
    || type.includes('entrada_transfer')
    || source.includes('auto_in')
    || notes.includes('auto entrada por traspaso')
  );
};
const isMonthlySaleMovement = (movement: InventoryMovementRow, targetYear: number, targetMonth: number) => {
  if (String((movement as any).afecta_stock || 'SI').trim().toUpperCase() !== 'SI') return false;
  if (!movementDateInMonth(movement, targetYear, targetMonth)) return false;
  const type = normalize(String(movement.tipo_movimiento || ''));
  if (type.includes('inicio') || type.includes('cierre') || type.includes('ensambl')) return false;
  const signed = getInventorySignedQuantity(movement as any);
  if (signed >= 0) return false;
  return type.includes('venta') && !isTransferLikeMovement(movement);
};
const isSpainAssemblyMovement = (movement: InventoryMovementRow) => {
  if (String((movement as any).afecta_stock || 'SI').trim().toUpperCase() !== 'SI') return false;
  const type = normalize(String(movement.tipo_movimiento || '')).replace(/[\s-]+/g, '_');
  if (!type.includes('ensamblaje')) return false;
  if (type.includes('col') || type.includes('colombia')) return false;
  if (type.includes('traspas') || type.includes('cierre') || type.includes('inicio')) return false;
  return type.includes('ensamblaje_esp') || type.includes('espana');
};
const monthEndDateForOperationalPeriod = (targetYear: number, targetMonth: number) =>
  new Date(targetYear, targetMonth, 0, 23, 59, 59, 999);
const stockCutoff = (year: number, month: number, asOf: Date) => Math.min(
  monthEndDateForOperationalPeriod(year, month).getTime(),
  new Date(asOf).setHours(23, 59, 59, 999),
);
const monthEndDateFromOperationalKey = (monthKey: string) => {
  const [targetYear, targetMonth] = String(monthKey || '').split('-').map(Number);
  if (!Number.isFinite(targetYear) || !Number.isFinite(targetMonth)) return null;
  return monthEndDateForOperationalPeriod(targetYear, targetMonth);
};
const monthlyCloseRowsAsOperationalMovements = (snapshot: InventoryMonthlyCloseSnapshot | null | undefined): InventoryMovementRow[] => {
  if (!snapshot) return [];
  return (snapshot.rows || []).map((row, index) => ({
    id: Number.MAX_SAFE_INTEGER - index,
    inventory_id: snapshot.scope,
    fecha: `${snapshot.monthKey}-01`,
    tipo_movimiento: 'cierre_base',
    producto: String(row.producto || '').trim(),
    lote: String(row.lote || '').trim(),
    cantidad: Math.max(0, numberFromControlValue(row.stock)),
    cantidad_signed: Math.max(0, numberFromControlValue(row.stock)),
    signo: 1,
    bodega: formatInventoryWarehouseLabel(row.bodega),
    cliente: '',
    destino: '',
    notas: `Base congelada ${snapshot.monthLabel}`,
    afecta_stock: 'SI',
    source: 'monthly_close_base',
    created_at: snapshot.closedAt,
    updated_at: snapshot.closedAt,
    updated_by: snapshot.closedBy,
  }));
};
const buildOperationalStockBase = (
  movements: Movement[],
  monthlyClosures: InventoryMonthlyCloseSnapshot[] | null | undefined,
  scope: InventoryMonthlyCloseScope,
  cutoff: number,
) => {
  if (scope === 'canet') {
    const end = new Date(cutoff);
    const latest = latestCanetClose(monthlyClosures, end);
    if (latest) return canetStockAfterClose(latest, end, movements);
  }
  const previousClosures = (Array.isArray(monthlyClosures) ? monthlyClosures : [])
    .filter((snapshot) => snapshot.scope === scope && !snapshot.deletedAt)
    .filter((snapshot) => {
      const snapshotEnd = monthEndDateFromOperationalKey(snapshot.monthKey);
      return !!snapshotEnd && snapshotEnd.getTime() <= cutoff;
    })
    .sort((a, b) => String(a.monthKey || '').localeCompare(String(b.monthKey || '')));
  const previousClose = previousClosures.length > 0 ? previousClosures[previousClosures.length - 1] : undefined;
  const previousEnd = previousClose ? monthEndDateFromOperationalKey(previousClose.monthKey) : null;
  const movementRows = (Array.isArray(movements) ? movements : []).filter((movement) => {
    if (String((movement as any).afecta_stock || 'SI').trim().toUpperCase() !== 'SI') return false;
    const date = parseOperationalDate((movement as any).fecha || (movement as any).date || (movement as any).created_at);
    if (Number.isNaN(date.getTime())) return !previousClose;
    if (date.getTime() > cutoff) return false;
    if (previousEnd && date.getTime() <= previousEnd.getTime()) return false;
    return true;
  });
  return [...monthlyCloseRowsAsOperationalMovements(previousClose), ...movementRows];
};
const operationalSignedQuantity = (movement: InventoryMovementRow) => {
  const signedRaw = (movement as any).cantidad_signed;
  if (signedRaw !== undefined && signedRaw !== null && String(signedRaw).trim() !== '') {
    return numberFromControlValue(signedRaw);
  }
  const quantity = Math.abs(numberFromControlValue((movement as any).cantidad));
  const explicitSign = numberFromControlValue((movement as any).signo);
  if (explicitSign !== 0) return quantity * explicitSign;
  const inferred = getInventorySignedQuantity(movement as any);
  return inferred < 0 ? -quantity : quantity;
};

const PROCESS_DEFINITIONS: Record<ProcessKey, ProcessDefinition> = {
  entradas_canet: {
    key: 'entradas_canet',
    index: 1,
    title: 'Entradas Canet',
    shortTitle: 'Entradas',
    responsible: 'Anabela / Fernando / Heidy / Esteban',
    review: 'Esteban',
    warehouse: 'Canet',
    accounting: 'Heidy',
    users: ['anabela', 'anabella', 'fernando', 'fer', 'heidy', 'heidi', 'esteban'],
    icon: Building2,
    color: {
      text: 'text-emerald-800',
      border: 'border-emerald-200',
      soft: 'bg-emerald-50',
      button: 'bg-emerald-700 hover:bg-emerald-800',
      ring: 'focus:ring-emerald-100 focus:border-emerald-500',
    },
    summary: 'Canet es la única bodega que recibe entradas directas de proveedor.',
    tables: [
      {
        id: 'entradas',
        title: 'Recepciones del mes',
        subtitle: 'Cada línea representa una recepción/albarán cuya entrada cae en este mes. El cierre final del lote puede ocurrir meses después.',
        columns: [
          'Producto',
          'Lote',
          'Cantidad según albarán',
          'Orden de compra Zoho',
          'Ingresó a Lunaris',
          'Cantidad recibida/verificada',
          'Factura Solaris',
          'Situación del ingreso',
          'Revisión contable',
          'Observaciones',
        ],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5', 'Línea 6'],
      },
    ],
    attachments: [
      'Informe de órdenes de compra del mes descargado desde Zoho',
      'Informe de entradas desde Lunaris',
      'Informe de proveedores del mes de contabilidad',
    ],
    validations: [
      'Cada albarán del mes debe indicar si la recepción quedó registrada en Lunaris.',
      'Si la cantidad recibida/verificada todavía no está cerrada, debe quedar como pendiente o en proceso.',
      'Contabilidad debe marcar si existe registro de pago en banco o si aún está pendiente.',
    ],
  },
  traspasos_huarte: {
    key: 'traspasos_huarte',
    index: 2,
    title: 'Traspasos',
    shortTitle: 'Traspasos',
    responsible: 'Itziar',
    review: 'Esteban',
    warehouse: 'Todas',
    users: ['itzi', 'itziar'],
    icon: PackageCheck,
    color: {
      text: 'text-amber-800',
      border: 'border-amber-200',
      soft: 'bg-amber-50',
      button: 'bg-amber-600 hover:bg-amber-700',
      ring: 'focus:ring-amber-100 focus:border-amber-500',
    },
    summary: 'Control mensual de traspasos entre bodegas registrados en Lunaris y contrastables con Zoho.',
    tables: [
      {
        id: 'traspasos',
        title: 'Traspasos entre bodegas',
        columns: [
          'Producto',
          'Lote',
          'Bodega origen',
          'Bodega destino',
          'Cantidad enviada',
          'Cantidad recibida',
          'Cantidad registrada en Zoho',
          'Cantidad registrada en Lunaris',
          'Diferencia',
          'Motivo diferencia',
          'Movimiento Lunaris',
          'Observaciones',
        ],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5', 'Línea 6'],
      },
    ],
    attachments: [
      'Informe de traspasos entre bodegas descargado desde Zoho',
      'Informe de traspasos entre bodegas descargado desde Lunaris',
    ],
    validations: [
      'Los traspasos de Zoho deben coincidir con los traspasos de Lunaris.',
      'Las cantidades enviadas desde una bodega deben coincidir con las recibidas en la bodega destino.',
    ],
  },
  ensamblajes: {
    key: 'ensamblajes',
    index: 3,
    title: 'Ensamblajes',
    shortTitle: 'Ensamblajes',
    responsible: 'Itziar / Anabela / Fernando / Esteban',
    review: 'Esteban',
    users: ['itzi', 'itziar', 'anabela', 'anabella', 'fernando', 'fer', 'esteban'],
    icon: ClipboardCheck,
    color: {
      text: 'text-teal-800',
      border: 'border-teal-200',
      soft: 'bg-teal-50',
      button: 'bg-teal-700 hover:bg-teal-800',
      ring: 'focus:ring-teal-100 focus:border-teal-500',
    },
    summary: 'Control de cajas ensambladas frente a Zoho y Lunaris.',
    tables: [
      {
        id: 'ensamblajes',
        title: 'Ensamblajes por producto y lote',
        subtitle: 'Indica los daños en viales. Solar Vital y Entero Vital llevan 20 viales por caja. Los demás productos individuales llevan uno.',
        columns: [
          'Producto ensamblado',
          'Lote',
          'Cantidad ensamblada en Zoho',
          'Cantidad ensamblada en Lunaris',
          'Cantidad dañada o perdida',
          'Diferencia',
          'Motivo diferencia',
          'Observaciones',
        ],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5'],
      },
      {
        id: 'danados_ensamblaje',
        title: 'Historial de dañados Lunaris por lote',
        subtitle: 'Daños registrados este mes en el historial compartido de Trazabilidad y Albaranes. Se separan producción y envío.',
        columns: [
          'Producto',
          'Lote',
          'Dañados origen (viales/unid.)',
          'Pérdida origen (cajas)',
          'Dañados envío (viales/unid.)',
          'Pérdida envío (cajas)',
          'Total dañados (viales/unid.)',
          'Total pérdida (cajas)',
          'Documentos del historial',
          'Observaciones',
        ],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5'],
      },
      {
        id: 'ensamblajes_finalizados',
        title: 'Ensamblajes finalizados',
        subtitle: 'Aparecen los lotes marcados como ensamblaje finalizado en Inventario durante este mes.',
        columns: [
          'Producto',
          'Lote',
          'Fecha finalización',
          'Cantidad albarán (viales/unid.)',
          'Cantidad caja según albarán',
          'Cantidad ensamblada Lunaris',
          'Dañados Canet origen (viales/unid.)',
          'Pérdida Canet origen (cajas)',
          'Dañados Canet envío (viales/unid.)',
          'Pérdida Canet envío (cajas)',
          'Dañados Huarte origen (viales/unid.)',
          'Pérdida Huarte origen (cajas)',
          'Dañados Huarte envío (viales/unid.)',
          'Pérdida Huarte envío (cajas)',
          'Total dañados (viales/unid.)',
          'Total pérdida (cajas)',
          RECEIPT_DIFFERENCE,
          'Cantidad final según Zoho',
          'Diferencia Zoho vs Lunaris',
          'Motivo diferencia',
          'Observaciones',
        ],
        rows: ['Lote 1', 'Lote 2', 'Lote 3'],
      },
    ],
    attachments: [
      'Informe de ensamblajes descargado desde Zoho',
      'Informe de ensamblajes descargado desde Lunaris',
      'Informe del historial de dañados del mes',
    ],
    validations: [
      'Los ensamblajes de Zoho deben coincidir con los ensamblajes de Lunaris.',
      'Las cantidades ensambladas deben descontar daños o pérdidas cuando aplique.',
    ],
  },
  inventario_stock: {
    key: 'inventario_stock',
    index: 4,
    title: 'Inventario / Stock',
    shortTitle: 'Inventario',
    responsible: 'Anabela / Fernando / Itziar',
    review: 'Esteban',
    users: ['anabela', 'anabella', 'fernando', 'fer', 'itzi', 'itziar'],
    icon: FileCheck2,
    color: {
      text: 'text-red-700',
      border: 'border-red-200',
      soft: 'bg-red-50',
      button: 'bg-red-600 hover:bg-red-700',
      ring: 'focus:ring-red-100 focus:border-red-500',
    },
    summary: 'Comparación por producto, lote y bodega: Zoho, Lunaris y conteo físico.',
    tables: [
      {
        id: 'stock',
        title: 'Stock por producto, lote y bodega',
        subtitle: 'Lunaris suma al último cierre los movimientos posteriores. En rojo verás la diferencia frente a las dos cifras que coinciden. Si ninguna coincide, revisa las marcadas con ≠. Los ajustes manuales se muestran aparte.',
        columns: [
          'Producto',
          'Lote',
          'Bodega',
          'Stock Zoho',
          'Stock Lunaris',
          'Stock físico',
          'Diferencia',
          'Motivo diferencia',
          'Observaciones',
        ],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5', 'Línea 6', 'Línea 7', 'Línea 8'],
      },
    ],
    attachments: [
      'Informe de stock por producto, lote y bodega descargado desde Zoho',
      'Informe de stock por producto, lote y bodega descargado desde Lunaris',
      'Conteo físico de Canet',
      'Conteo físico de Huarte',
    ],
    validations: [
      'Stock Zoho, stock Lunaris y stock físico deben coincidir por producto, lote y bodega.',
      'Si no coinciden, debe quedar registrado el motivo.',
    ],
  },
  ventas_salidas: {
    key: 'ventas_salidas',
    index: 5,
    title: 'Ventas / Salidas',
    shortTitle: 'Ventas',
    responsible: 'Itziar / Esteban / Anabela / Fernando / Heidy',
    review: 'Anabela cuando aplique',
    accounting: 'Heidy',
    users: ['itzi', 'itziar', 'esteban', 'anabela', 'anabella', 'fernando', 'fer', 'heidy', 'heidi'],
    icon: ShoppingCart,
    color: {
      text: 'text-violet-800',
      border: 'border-violet-200',
      soft: 'bg-violet-50',
      button: 'bg-violet-700 hover:bg-violet-800',
      ring: 'focus:ring-violet-100 focus:border-violet-500',
    },
    summary: 'Ventas y salidas físicas separadas para comparar Zoho y Lunaris sin mezclar traspasos con ventas.',
    fields: [
      { id: 'ventas_mes_lunaris', label: 'Ventas del mes en Lunaris', type: 'number' },
      { id: 'ventas_mes_zoho', label: 'Ventas del mes en Zoho', type: 'number' },
      { id: 'diferencia_ventas_mes', label: 'Diferencia ventas Zoho - Lunaris', type: 'number' },
      { id: 'traspasos_mes_lunaris', label: 'Traspasos y envíos del mes en Lunaris', type: 'number' },
      { id: 'traspasos_mes_zoho', label: 'Traspasos y envíos del mes en Zoho', type: 'number' },
      { id: 'diferencia_traspasos_mes', label: 'Diferencia traspasos y envíos Zoho - Lunaris', type: 'number' },
      { id: 'total_salidas_mes_lunaris', label: 'Total salidas del mes en Lunaris', type: 'number' },
      { id: 'total_salidas_mes_zoho', label: 'Total salidas del mes en Zoho', type: 'number' },
      { id: 'diferencia_total_salidas_mes', label: 'Diferencia total salidas Zoho - Lunaris', type: 'number' },
      { id: 'devoluciones_mes_lunaris', label: 'Devoluciones/rectificativas en Lunaris' },
      { id: 'devoluciones_mes_zoho', label: 'Devoluciones/rectificativas en Zoho' },
      { id: 'diferencia_devoluciones_mes', label: 'Diferencia devoluciones Zoho - Lunaris' },
      { id: 'ventas_por_bodega_lunaris', label: 'Ventas por bodega en Lunaris', type: 'textarea' },
      { id: 'ventas_por_bodega_zoho', label: 'Ventas por bodega en Zoho', type: 'textarea' },
      { id: 'traspasos_por_bodega_lunaris', label: 'Traspasos y envíos por bodega en Lunaris', type: 'textarea' },
      { id: 'traspasos_por_bodega_zoho', label: 'Traspasos y envíos por bodega en Zoho', type: 'textarea' },
      { id: 'estado_ventas_salidas', label: 'Estado ventas vs salidas', type: 'status' },
      { id: 'comentario_ventas', label: 'Comentario de ventas/salidas', type: 'textarea' },
    ],
    tables: [
      {
        id: 'ventas_producto_lote',
        title: 'Ventas por producto, lote e inventario',
        subtitle: 'Lunaris prellena únicamente movimientos de venta del mes por producto, lote e inventario; Zoho se completa para comparar por línea.',
        columns: ['Producto', 'Lote', 'Inventario', 'Cantidad vendida Zoho', 'Cantidad vendida Lunaris', 'Diferencia', 'Ventas revisadas por contabilidad', 'Motivo diferencia', 'Observaciones'],
        rows: ['Línea 1', 'Línea 2', 'Línea 3', 'Línea 4', 'Línea 5'],
      },
      {
        id: 'devoluciones_lunaris',
        title: 'Devoluciones / rectificativas detectadas en Lunaris',
        subtitle: 'Detalle de movimientos del mes que contienen devolución, rectificativa o nota crédito.',
        columns: ['Fecha', 'Producto', 'Lote', 'Inventario', 'Tipo', 'Cantidad', 'Movimiento Lunaris', 'Observaciones'],
        rows: ['Movimiento 1', 'Movimiento 2', 'Movimiento 3'],
      },
    ],
    attachments: [
      'Informe de facturas emitidas descargado desde Zoho',
      'Informe de ventas por producto y lote descargado desde Zoho',
      'Informe de salidas por venta descargado desde Lunaris',
      'Soporte de devoluciones o rectificativas del mes',
    ],
    validations: [
      'La comparación principal se revisa por producto, lote e inventario.',
      'Las cantidades vendidas en Zoho deben coincidir con las salidas por venta/envío de Lunaris.',
      'Las devoluciones o rectificativas deben quedar anotadas para explicar diferencias.',
    ],
  },
  contabilidad: {
    key: 'contabilidad',
    index: 6,
    title: 'Contabilidad',
    shortTitle: 'Contabilidad',
    responsible: 'Heidy',
    users: ['heidy', 'heidi'],
    icon: Calculator,
    color: {
      text: 'text-orange-700',
      border: 'border-orange-200',
      soft: 'bg-orange-50',
      button: 'bg-orange-600 hover:bg-orange-700',
      ring: 'focus:ring-orange-100 focus:border-orange-500',
    },
    summary: 'Resumen financiero mensual: gastos, ingresos, objetivos de colchón y cobros pendientes.',
    fields: [
      { id: 'gastos_proveedores', label: 'Gastos en proveedores', type: 'money' },
      { id: 'gastos_fijos_mensuales', label: 'Gastos fijos mensuales de la empresa', type: 'money' },
      { id: 'ingreso_mensual', label: 'Ingreso mensual', type: 'money' },
      { id: 'deuda_clientes_zoho', label: 'Por cobrar según Zoho', type: 'money' },
      { id: 'estado_financiero', label: 'Estado financiero del mes', type: 'status' },
      { id: 'objetivo_caixa', label: 'Objetivo colchón Caixa', type: 'money' },
      { id: 'diferencia_objetivo_caixa', label: 'Diferencia frente a objetivo Caixa', type: 'money' },
      { id: 'objetivo_bbva', label: 'Objetivo colchón BBVA', type: 'money' },
      { id: 'diferencia_objetivo_bbva', label: 'Diferencia frente a objetivo BBVA', type: 'money' },
      { id: 'resultado_mes', label: 'Resultado del mes', type: 'money' },
      { id: 'comparacion_mes_anterior', label: 'Comparación con mes anterior' },
      { id: 'comentario_financiero', label: 'Comentario financiero general', type: 'textarea' },
    ],
    tables: [
      {
        id: 'cobros_pendientes',
        title: 'Cobros pendientes y vencidos',
        columns: ['Cliente', 'Factura', 'Importe pendiente', 'Vencimiento', 'Más de un mes', 'Estado', 'Observaciones'],
        rows: ['Cobro 1', 'Cobro 2', 'Cobro 3'],
      },
    ],
    attachments: [
      'Informe de gastos en proveedores',
      'Informe de gastos fijos mensuales',
      'Informe de ingresos mensuales',
      'Informe de cobros vencidos',
    ],
    validations: [
      'Ingresos y gastos deben dejar claro el resultado del mes.',
      'Por cobrar según Zoho debe revisarse junto con los cobros pendientes y vencidos.',
      'Los objetivos de colchón de Caixa y BBVA deben actualizarse al cierre.',
    ],
  },
  sistemas_analytics: {
    key: 'sistemas_analytics',
    index: 7,
    title: 'Sistemas, Analytics y Marketing',
    shortTitle: 'Marketing',
    responsible: 'Esteban',
    users: ['esteban'],
    icon: Monitor,
    color: {
      text: 'text-blue-800',
      border: 'border-blue-200',
      soft: 'bg-blue-50',
      button: 'bg-blue-700 hover:bg-blue-800',
      ring: 'focus:ring-blue-100 focus:border-blue-500',
    },
    summary: 'Revisa las ventas y el stock, evalúa la campaña anterior y prepara la del mes siguiente.',
    attachments: ['Zoho: Informe de ventas por producto'],
    validations: [
      'Comprueba que haya stock suficiente para la campaña y que el cupón sea válido para el producto y las fechas.',
      'Al cierre, compara ventas y margen con el objetivo antes de repetir el descuento.',
    ],
  },
  estado_almacen: {
    key: 'estado_almacen',
    index: 8,
    title: 'Estado de almacén',
    shortTitle: 'Almacén',
    responsible: 'Anabela / Fernando / Itziar',
    users: ['anabela', 'anabella', 'fernando', 'fer', 'itzi', 'itziar'],
    icon: Building2,
    color: {
      text: 'text-lime-800',
      border: 'border-lime-200',
      soft: 'bg-lime-50',
      button: 'bg-lime-700 hover:bg-lime-800',
      ring: 'focus:ring-lime-100 focus:border-lime-500',
    },
    summary: 'Revisión mensual de limpieza, plagas, seguridad y estado general por almacén o inventario.',
    tables: [
      {
        id: 'estado_inventario_canet',
        title: 'Inventario Canet',
        columns: ['Correcto', 'Requiere atención', 'Incidencia'],
        rows: ['Limpieza y orden', 'Control de plagas', 'Seguridad en instalaciones', 'Estado general'],
      },
      {
        id: 'estado_inventario_huarte',
        title: 'Inventario Huarte',
        columns: ['Correcto', 'Requiere atención', 'Incidencia'],
        rows: ['Limpieza y orden', 'Control de plagas', 'Seguridad en instalaciones', 'Estado general'],
      },
    ],
    attachments: [
      'Evidencia de revisión de inventario Canet',
      'Evidencia de revisión de inventario Huarte',
    ],
    validations: [
      'Cada almacén o inventario debe quedar marcado como correcto, requiere atención o incidencia.',
      'Toda incidencia debe explicarse en observaciones y quedar registrada antes del cierre común.',
    ],
  },
  atencion_cliente: {
    key: 'atencion_cliente',
    index: 9,
    title: 'Atención al cliente',
    shortTitle: 'Atención',
    responsible: 'Itzi',
    users: ['itzi'],
    icon: Headset,
    color: {
      text: 'text-cyan-800',
      border: 'border-cyan-200',
      soft: 'bg-cyan-50',
      button: 'bg-cyan-800 hover:bg-cyan-900',
      ring: 'focus:ring-cyan-100 focus:border-cyan-500',
    },
    summary: 'Registra las incidencias frecuentes, el producto y lote afectados y las propuestas de solución para el cierre.',
    attachments: [],
    validations: [
      'Cada incidencia indica si está solucionada y, cuando se conoce, el producto y el lote afectados.',
      'Las propuestas pendientes se revisan en el cierre común.',
    ],
  },
  cierre_comun: {
    key: 'cierre_comun',
    index: 10,
    title: 'Cierre común del mes',
    shortTitle: 'Cierre',
    responsible: 'Thalia',
    users: ['thalia'],
    icon: Lock,
    color: {
      text: 'text-slate-800',
      border: 'border-slate-200',
      soft: 'bg-slate-50',
      button: 'bg-slate-900 hover:bg-slate-800',
      ring: 'focus:ring-slate-100 focus:border-slate-500',
    },
    summary: 'Resumen final visible para todos y editable solo por administración.',
    checklist: [
      'Entradas cuadran',
      'Traspasos cuadran',
      'Ensamblajes cuadran',
      'Stock cuadra',
      'Ventas cuadran',
      'Contabilidad cuadra',
      'Incidencias revisadas',
      'Incidencias abiertas registradas',
      'Compras necesarias identificadas',
      'Riesgos de stock identificados',
      'Decisiones de marketing registradas',
      'Incidencias de atención al cliente y propuestas revisadas',
      'Acciones pendientes asignadas',
    ],
    fields: [
      { id: 'estado_general_mes', label: 'Estado general del mes', type: 'status' },
      { id: 'resumen_mes', label: 'Resumen del mes', type: 'textarea' },
      { id: 'incidencias_abiertas', label: 'Incidencias abiertas', type: 'textarea' },
      { id: 'decisiones_tomadas', label: 'Decisiones tomadas', type: 'textarea' },
    ],
    tables: [
      {
        id: 'acciones_pendientes',
        title: 'Acciones pendientes',
        columns: ['Acción pendiente', 'Responsable', 'Fecha límite', 'Estado'],
        rows: ['Acción 1', 'Acción 2', 'Acción 3', 'Acción 4'],
      },
    ],
    attachments: [
      'Acta/resumen del cierre operativo mensual',
      'Listado de incidencias abiertas',
      'Plan de acciones pendientes',
    ],
    validations: [
      'Al cerrar el mes, la edición normal queda bloqueada.',
      'El mes cerrado queda disponible en lectura con sus datos y adjuntos descargables.',
      'Solo administración puede reabrir un mes cerrado.',
    ],
  },
};

const PROCESS_ORDER: ProcessKey[] = [
  'entradas_canet',
  'traspasos_huarte',
  'ensamblajes',
  'inventario_stock',
  'ventas_salidas',
  'contabilidad',
  'sistemas_analytics',
  'estado_almacen',
  'atencion_cliente',
  'cierre_comun',
];

const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: index + 1,
  label: new Intl.DateTimeFormat('es-ES', { month: 'long' }).format(new Date(2026, index, 1)),
}));

const MANUAL_OVERRIDE_KEYS_FIELD = '__manualOverrideKeys';

function createId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalize(value: string) {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

const OPERATIONAL_ALIASES = [
  ['anabela', 'anabella'],
  ['fernando', 'fer'],
  ['heidy', 'heidi'],
  ['itzi', 'itziar'],
];

function operationalAliases(label: string) {
  const name = normalize(label);
  return OPERATIONAL_ALIASES.find(group => group.includes(name)) || [name];
}

function userMatchesOperationalAlias(userName: string, alias: string) {
  return operationalAliases(alias).some(item => userName.includes(item));
}

function safeState(state: OperationalMonthlyState | undefined | null): OperationalMonthlyState {
  return {
    reports: Array.isArray(state?.reports) ? state.reports : [],
    records: Array.isArray(state?.records) ? state.records : [],
    monthClosures: Array.isArray(state?.monthClosures) ? state.monthClosures : [],
    operationalClosures: Array.isArray(state?.operationalClosures) ? state.operationalClosures : [],
  };
}

function nonBlankFieldCount(fields?: Record<string, string>) {
  return Object.values(fields || {}).filter((value) => !isBlankFieldValue(value)).length;
}

function checkedItemCount(checklist?: Record<string, boolean>) {
  return Object.values(checklist || {}).filter(Boolean).length;
}

function attachmentCount(attachments?: Record<string, Attachment[]>) {
  return Object.values(attachments || {}).reduce((total, files) => total + (Array.isArray(files) ? files.length : 0), 0);
}

function progressCount(progress?: Record<string, ParticipantProgress>) {
  return Object.values(progress || {}).filter((item) => !!item.savedAt || !!item.reviewedAt).length;
}

function recordContentStats(record: ProcessRecord | undefined) {
  return {
    fields: nonBlankFieldCount(record?.fields),
    checks: checkedItemCount(record?.checklist),
    attachments: attachmentCount(record?.attachments),
    progress: progressCount(record?.participantProgress),
  };
}

function stateContentStats(state: OperationalMonthlyState | undefined | null, year?: number, month?: number) {
  const payload = safeState(state);
  const records = payload.records.filter((record) => {
    if (year != null && record.year !== year) return false;
    if (month != null && record.month !== month) return false;
    return true;
  });
  const stats = records.reduce(
    (acc, record) => {
      const recordStats = recordContentStats(record);
      acc.fields += recordStats.fields;
      acc.checks += recordStats.checks;
      acc.attachments += recordStats.attachments;
      acc.progress += recordStats.progress;
      return acc;
    },
    { records: records.length, fields: 0, checks: 0, attachments: 0, progress: 0 },
  );
  return {
    ...stats,
    useful:
      stats.fields + stats.checks + stats.attachments + stats.progress > 0 ||
      !!payload.reports?.length ||
      payload.monthClosures.length > 0 ||
      (payload.operationalClosures || []).length > 0,
  };
}

function hasUsefulOperationalContent(state: OperationalMonthlyState | undefined | null) {
  return stateContentStats(state).useful;
}

function getRecordKey(process: ProcessKey, year: number, month: number) {
  return `${year}:${month}:${process}`;
}

function getRecord(records: ProcessRecord[], process: ProcessKey, year: number, month: number) {
  const key = getRecordKey(process, year, month);
  return records.find((record) => getRecordKey(record.process, record.year, record.month) === key);
}

function getMonthClosure(closures: MonthClosure[], year: number, month: number) {
  return closures.find((closure) => closure.year === year && closure.month === month);
}

function timestampMs(value?: string) {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

function mergeParticipantProgress(
  definition: ProcessDefinition | undefined,
  base?: Record<string, ParticipantProgress>,
  incoming?: Record<string, ParticipantProgress>,
) {
  const merged: Record<string, ParticipantProgress> = {};
  // Older saves used the account name (e.g. Anabella) instead of the card label (Anabela).
  // Resolve both sources before comparing dates so one person only counts once.
  for (const [storedKey, stored] of [...Object.entries(base || {}), ...Object.entries(incoming || {})]) {
    const label = definition && responsibleLabelFor(definition, storedKey);
    const key = label ? progressKey(label) : storedKey;
    const progress = label && label !== stored.label ? { ...stored, label } : stored;
    const current = merged[key];
    const lastSave = timestampMs(progress.savedAt) >= timestampMs(current?.savedAt) ? progress : current;
    const review = timestampMs(progress.reviewedAt) >= timestampMs(current?.reviewedAt) ? progress : current;
    // Keep an explicit removal so an older browser or draft cannot restore that signature.
    const removed = timestampMs(progress.reviewRemovedAt) >= timestampMs(current?.reviewRemovedAt)
      ? progress.reviewRemovedAt : current.reviewRemovedAt;
    const valid = timestampMs(review.reviewedAt) > timestampMs(removed);
    merged[key] = {
      ...lastSave, reviewRemovedAt: removed,
      reviewedAt: valid ? review.reviewedAt : undefined,
      reviewedBy: valid ? review.reviewedBy : undefined,
      reviewedByName: valid ? review.reviewedByName : undefined,
    };
  }
  return merged;
}

function attachmentIdentity(file: Attachment) {
  return `${file.url || ''}|${file.name || ''}|${file.size || 0}`;
}

function mergeAttachmentLists(base: Attachment[] = [], incoming: Attachment[] = []) {
  const byId = new Map<string, Attachment>();
  [...base, ...incoming].forEach((file) => {
    const id = attachmentIdentity(file);
    if (!id.trim()) return;
    byId.set(id, file);
  });
  return Array.from(byId.values());
}

function mergeAttachmentsByField(
  base?: Record<string, Attachment[]>,
  incoming?: Record<string, Attachment[]>,
) {
  const merged: Record<string, Attachment[]> = {};
  const fields = new Set([...Object.keys(base || {}), ...Object.keys(incoming || {})]);
  fields.forEach((field) => {
    merged[field] = mergeAttachmentLists(base?.[field] || [], incoming?.[field] || []);
  });
  return merged;
}

function mergeChecklist(base?: Record<string, boolean>, incoming?: Record<string, boolean>) {
  const merged: Record<string, boolean> = { ...(base || {}), ...(incoming || {}) };
  Object.entries(base || {}).forEach(([key, value]) => {
    if (value === true && incoming?.[key] !== false) merged[key] = true;
  });
  return merged;
}

function isBlankFieldValue(value: string | undefined) {
  if (value == null) return true;
  const trimmed = String(value).trim();
  return trimmed === '' || trimmed === '[]';
}

function mergeFields(base?: Record<string, string>, incoming?: Record<string, string>) {
  const merged: Record<string, string> = { ...(base || {}) };
  Object.entries(incoming || {}).forEach(([key, value]) => {
    if (!isBlankFieldValue(value) || isBlankFieldValue(merged[key])) {
      merged[key] = value;
    }
  });
  return merged;
}

// Keep each manual override independent, including when another editor refreshes suggestions.
function versionedValues(record?: ProcessRecord) {
  const { [MANUAL_OVERRIDE_KEYS_FIELD]: _keys, ...fields } = record?.fields || {};
  const overrides = Object.fromEntries([...parseManualOverrideKeys(record?.fields)].map(key => [key, fields[key]]));
  return {
    fields, overrides, checklist: record?.checklist || {},
    status: record?.status || 'pendiente', reviewed: !!record?.reviewed,
    updatedAt: record?.updatedAt || new Date(0).toISOString(),
    _fieldVersions: record?._fieldVersions, _fieldVersionBase: record?._fieldVersionBase,
  };
}

function stampProcess(previous: ProcessRecord | undefined, next: ProcessRecord): ProcessRecord {
  const { _fieldVersions, _fieldVersionBase } = stampInventoryFields(versionedValues(previous), versionedValues(next));
  return { ...next, _fieldVersions, _fieldVersionBase };
}

function mergeProcessValues(older: ProcessRecord, newer: ProcessRecord) {
  if (!older._fieldVersions && !newer._fieldVersions) {
    return { fields: mergeFields(older.fields, newer.fields), checklist: mergeChecklist(older.checklist, newer.checklist) };
  }
  const merged = mergeInventoryFields(versionedValues(older), versionedValues(newer));
  const fields = { ...merged.fields, ...merged.overrides };
  if (older.fields?.[MANUAL_OVERRIDE_KEYS_FIELD] || newer.fields?.[MANUAL_OVERRIDE_KEYS_FIELD]) {
    fields[MANUAL_OVERRIDE_KEYS_FIELD] = serializeManualOverrideKeys(new Set(Object.keys(merged.overrides)));
  }
  return {
    fields, checklist: merged.checklist, status: merged.status, reviewed: merged.reviewed,
    _fieldVersions: merged._fieldVersions, _fieldVersionBase: merged._fieldVersionBase,
  };
}

function mergeOperationalControlState(remote: OperationalMonthlyState, local: OperationalMonthlyState): OperationalMonthlyState {
  const safeRemote = safeState(remote);
  const safeLocal = safeState(local);
  const records = new Map<string, ProcessRecord>();
  const upsertRecord = (record: ProcessRecord) => {
    const key = getRecordKey(record.process, record.year, record.month);
    const current = records.get(key);
    if (!current) {
      records.set(key, record);
      return;
    }
    const keepRecord = timestampMs(record.updatedAt) >= timestampMs(current.updatedAt);
    const newer = keepRecord ? record : current;
    const older = keepRecord ? current : record;
    const merged = mergeProcessValues(older, newer);
    // A concurrent edit can bring in values that were absent when the newer PDF was prepared.
    const changed = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}) =>
      Object.keys(a).length !== Object.keys(b).length || Object.keys(a).some(k => a[k] !== b[k]);
    const reportOutdated = !!newer.reportOutdated || (older.updatedAt === newer.updatedAt && !!older.reportOutdated)
      || changed(merged.fields, newer.fields) || changed(merged.checklist, newer.checklist);
    records.set(key, {
      ...older,
      ...newer,
      ...merged,
      reportOutdated,
      attachments: mergeAttachmentsByField(older.attachments, newer.attachments),
      participantProgress: mergeParticipantProgress(PROCESS_DEFINITIONS[record.process], older.participantProgress, newer.participantProgress),
    });
  };
  safeRemote.records.forEach(upsertRecord);
  safeLocal.records.forEach(upsertRecord);

  const monthClosures = new Map<string, MonthClosure>();
  const upsertClosure = (closure: MonthClosure) => {
    const key = `${closure.year}:${closure.month}`;
    const current = monthClosures.get(key);
    if (!current) {
      monthClosures.set(key, closure);
      return;
    }
    const currentTs = Math.max(timestampMs(current.closedAt), timestampMs(current.reopenedAt));
    const nextTs = Math.max(timestampMs(closure.closedAt), timestampMs(closure.reopenedAt));
    monthClosures.set(key, nextTs >= currentTs ? { ...current, ...closure } : { ...closure, ...current });
  };
  safeRemote.monthClosures.forEach(upsertClosure);
  safeLocal.monthClosures.forEach(upsertClosure);

  const archives = new Map<string, OperationalMonthArchive>();
  const upsertArchive = (archive: OperationalMonthArchive) => {
    const key = `${archive.year}:${archive.month}`;
    const current = archives.get(key);
    if (!current || timestampMs(archive.closedAt) >= timestampMs(current.closedAt)) archives.set(key, archive);
  };
  (safeRemote.operationalClosures || []).forEach(upsertArchive);
  (safeLocal.operationalClosures || []).forEach(upsertArchive);

  return {
    reports: mergeReports(safeRemote.reports, safeLocal.reports),
    records: Array.from(records.values()),
    monthClosures: Array.from(monthClosures.values()),
    operationalClosures: Array.from(archives.values()).sort((a, b) => (a.year === b.year ? b.month - a.month : b.year - a.year)),
  };
}

function restoreOperationalSnapshot(current: OperationalMonthlyState, snapshot: OperationalMonthlyState, userName: string): OperationalMonthlyState {
  const now = new Date().toISOString();
  const touchedSnapshot = safeState(snapshot);
  return mergeOperationalControlState(current, {
    ...touchedSnapshot,
    records: touchedSnapshot.records.map((record) => {
      const existing = getRecord(current.records, record.process, record.year, record.month);
      return stampProcess(existing, {
        ...record, fields: mergeFields(existing?.fields, record.fields),
        checklist: mergeChecklist(existing?.checklist, record.checklist),
        updatedAt: now, updatedByName: userName || record.updatedByName || 'Administración',
      });
    }),
  });
}

function operationalSnapshotSignature(snapshot: OperationalHistorySnapshot) {
  const payload = safeState(snapshot.payload);
  return JSON.stringify({
    records: payload.records
      .map((record) => ({
        ...record,
        updatedAt: '',
        updatedBy: '',
        updatedByName: '',
      }))
      .sort((a, b) => getRecordKey(a.process, a.year, a.month).localeCompare(getRecordKey(b.process, b.year, b.month), 'es')),
    monthClosures: payload.monthClosures,
    operationalClosures: payload.operationalClosures || [],
  });
}

function formatDateTime(value?: string) {
  if (!value) return 'Sin guardar';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Sin guardar';
  return new Intl.DateTimeFormat('es-ES', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function attachmentKey(label: string) {
  return normalize(label).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function attachmentFolderPath(year: number, month: number, process: ProcessKey, label: string) {
  return `control-operativo-mensual/${year}/${String(month).padStart(2, '0')}/${process}/${attachmentKey(label)}`;
}

function fieldKey(sectionId: string, row: string, column: string) {
  return `${sectionId}.${row}.${column}`;
}

function tableRowsKey(tableId: string) {
  return `__tableRows.${tableId}`;
}

function parseManualOverrideKeys(fields?: Record<string, string>) {
  try {
    const raw = fields?.[MANUAL_OVERRIDE_KEYS_FIELD];
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.map((key) => String(key)).filter(Boolean) : []);
  } catch {
    return new Set<string>();
  }
}

function serializeManualOverrideKeys(keys: Set<string>) {
  return JSON.stringify(Array.from(keys).sort());
}

function shouldForceAutomaticTableValue(_tableId: string, _column: string) {
  return false;
}

const ALL_STOCK = { warehouse: '', product: '' };

function stockDifferences(balance: string, zoho: string, physical: string) {
  const readings = [
    { label: 'Zoho', value: parseControlNumber(zoho) },
    { label: 'Físico', value: parseControlNumber(physical) },
    { label: 'Lunaris', value: parseControlNumber(balance) },
  ];
  const counts = readings.map(item => item.value).filter((n): n is number => n !== null);
  const agreed = counts.find((n, i) => counts.indexOf(n) !== i);
  return readings.map(({ label, value }) => {
    const comparable = value !== null && counts.length >= 2;
    const differs = comparable && value !== agreed;
    const delta = differs && agreed !== undefined ? value - agreed : null;
    const suffix = delta !== null ? ' (' + (delta > 0 ? '+' : '') + formatControlQuantity(delta) + ')'
      : differs ? ' ≠' : comparable ? ' ✓' : '';
    return { label, comparable, differs, text: value === null ? '—' : formatControlQuantity(value) + suffix };
  });
}

function filterStockLines(lines: string[], filters: typeof ALL_STOCK, read: (row: string, column: string) => string) {
  const warehouses = new Set<string>();
  const products = new Set<string>();
  const rows = lines.filter(row => {
    // Keep zero balances available for reconciliation in the full table only.
    const stock = parseControlNumber(read(row, 'Stock Lunaris'));
    if (stock != null && stock <= 0) return !filters.warehouse && !filters.product;
    const warehouse = formatInventoryWarehouseLabel(read(row, 'Bodega'));
    const product = operationalProductCode(read(row, 'Producto'));
    const matchesWarehouse = !filters.warehouse || warehouse === filters.warehouse;
    const matchesProduct = !filters.product || product === filters.product;
    // Each selector offers the choices available under the other filter.
    if (matchesProduct && warehouse) warehouses.add(warehouse);
    if (matchesWarehouse && product) products.add(product);
    return matchesWarehouse && matchesProduct;
  });
  // Keep the selection visible if a shared edit removes the last matching line.
  if (filters.warehouse) warehouses.add(filters.warehouse);
  if (filters.product) products.add(filters.product);
  const productLabel = (code: string) => {
    const item = PRODUCT_OPTIONS.find(option => option.code === code);
    return item ? `${item.label} (${item.code})` : code;
  };
  return {
    rows,
    warehouses: [...warehouses].sort((a, b) => a.localeCompare(b, 'es')),
    products: [...products].map(code => ({ code, label: productLabel(code) })).sort((a, b) => a.label.localeCompare(b.label, 'es')),
  };
}

function parseExtraRows(value: string | undefined) {
  if (!value) return [] as string[];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => String(item || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function tableSupportsExtraRows(table: TableDefinition) {
  if (isStatusMatrix(table.columns)) return false;
  return table.columns.some((column) => {
    const normalizedColumn = normalize(column);
    return (
      normalizedColumn.includes('producto') ||
      normalizedColumn.includes('lote') ||
      normalizedColumn.includes('cantidad') ||
      normalizedColumn.includes('stock')
    );
  });
}

function tableRowHasContent(table: TableDefinition, row: string, fields: Record<string, string>) {
  return table.columns.some((column) => String(fields[fieldKey(table.id, row, column)] || '').trim());
}

function buildEntradasSummary(table: TableDefinition, rows: string[], fields: Record<string, string>) {
  const activeRows = rows.filter((row) => tableRowHasContent(table, row, fields));
  const ingresoColumn = table.columns.find((column) => normalize(column).includes('ingreso a lunaris') || normalize(column).includes('ingreso lunaris'));
  const ingresadas = ingresoColumn
    ? activeRows.filter((row) => normalize(fields[fieldKey(table.id, row, ingresoColumn)] || '') === 'ingreso').length
    : 0;
  const noIngresadas = ingresoColumn
    ? activeRows.filter((row) => normalize(fields[fieldKey(table.id, row, ingresoColumn)] || '') === 'no ingreso').length
    : 0;
  return {
    totalCompras: activeRows.length,
    ingresadas,
    noIngresadas,
    pendientes: Math.max(0, activeRows.length - ingresadas - noIngresadas),
  };
}

function canUserEditProcess(_definition: ProcessDefinition, _currentUserName: string, _isAdmin: boolean) {
  return true;
}

function splitResponsibleLabels(definition: ProcessDefinition) {
  return definition.responsible
    .split('/')
    .map((item) => item.trim())
    .filter(Boolean);
}

function progressKey(label: string) {
  return normalize(label).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'usuario';
}

function responsibleLabelFor(definition: ProcessDefinition, name: string) {
  // Use exact aliases for signatures. A partial match like "fer" in another name is unsafe.
  return splitResponsibleLabels(definition).find(label => operationalAliases(label).includes(name));
}

function progressForLabels(record: ProcessRecord | undefined, definition: ProcessDefinition) {
  const participants = mergeParticipantProgress(definition, record?.participantProgress);
  return splitResponsibleLabels(definition).map((label) => {
    const key = progressKey(label);
    return participants[key] || { label };
  });
}

function allResponsibleLabelsReviewed(record: ProcessRecord | undefined, definition: ProcessDefinition) {
  const progress = progressForLabels(record, definition);
  return progress.length > 0 && progress.every((item) => !!item.reviewedAt);
}

function hasResponsibleProgress(record: ProcessRecord | undefined) {
  return Object.values(record?.participantProgress || {}).some((item) => !!item.savedAt || !!item.reviewedAt);
}

function effectiveProcessStatus(record: ProcessRecord | undefined, definition: ProcessDefinition): StatusKey {
  if (!record) return 'pendiente';
  if (record.status === 'critica') return 'critica';
  if (allResponsibleLabelsReviewed(record, definition)) return record.status === 'revision' ? 'revision' : 'correcto';
  if (record.status === 'correcto') return hasResponsibleProgress(record) ? 'revision' : 'pendiente';
  return record.status || 'pendiente';
}

function inputType(type?: FieldType) {
  if (type === 'number' || type === 'money') return 'number';
  if (type === 'date') return 'date';
  return 'text';
}

function ProcessStatusIcon({ status }: { status: StatusKey }) {
  if (status === 'correcto') return <CheckCircle2 size={20} />;
  if (status === 'revision') return <AlertTriangle size={20} />;
  if (status === 'critica') return <AlertTriangle size={20} />;
  return <Circle size={20} />;
}

function parseControlNumber(value: string) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const compact = raw.replace(/\s/g, '');
  const hasComma = compact.includes(',');
  const hasDot = compact.includes('.');
  const normalized = hasComma && hasDot
    ? compact.replace(/\./g, '').replace(',', '.')
    : hasDot && /^\d{1,3}(?:\.\d{3})+$/.test(compact)
      ? compact.replace(/\./g, '')
      : compact.replace(',', '.');
  const numeric = normalized.replace(/[^\d.-]/g, '');
  if (!numeric) return null;
  const parsed = Number(numeric);
  return Number.isFinite(parsed) ? parsed : null;
}

// The first assembly table used to put both quantities in a single text field.
function damageVialsFromCell(value: string) {
  const match = value.trim().match(/^(\d+|\d{1,3}(?:\.\d{3})+)(?:\s+vial(?:es)?(?:\/unid\. \([\d.,]+ cajas\))?)?$/i);
  if (!match) return null;
  const count = parseControlNumber(match[1]);
  return Number.isSafeInteger(count) ? count : null;
}

function isAssemblyDamageColumn(table: string, column: string) {
  if (table === 'ensamblajes') return column === 'Cantidad dañada o perdida';
  return (table === 'danados_ensamblaje' || table === 'ensamblajes_finalizados')
    && (column.startsWith('Dañados ') || column === 'Total dañados (viales/unid.)');
}

function isStatusMatrix(columns: string[]) {
  const allowed = new Set(['correcto', 'requiere atencion', 'incidencia']);
  return columns.length > 0 && columns.every((column) => allowed.has(normalize(column)));
}

function renderCellInput(
  key: string,
  row: string,
  table: TableDefinition,
  column: string,
  value: string,
  otherValue: string,
  fields: Record<string, string>,
  lotOptionsByProduct: Map<string, string[]>,
  canEdit: boolean,
  setFieldValue: (key: string, value: string) => void,
  ringClass: string,
) {
  const normalizedColumn = normalize(column);
  if (normalizedColumn === 'producto' || normalizedColumn === 'producto ensamblado') {
    return (
      <select
        value={value}
        onChange={(event) => {
          setFieldValue(key, event.target.value);
          const lotColumn = table.columns.find((item) => normalize(item) === 'lote');
          if (lotColumn) setFieldValue(fieldKey(table.id, row, lotColumn), '');
        }}
        disabled={!canEdit}
        className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
      >
        <option value="">Producto</option>
        {PRODUCT_OPTIONS.map((product) => (
          <option key={product.code} value={product.code}>{product.label} ({product.code})</option>
        ))}
      </select>
    );
  }

  if (normalizedColumn === 'lote') {
    const productColumn = table.columns.find((item) => {
      const normalized = normalize(item);
      return normalized === 'producto' || normalized === 'producto ensamblado';
    });
    const selectedProduct = productColumn ? operationalProductCode(fields[fieldKey(table.id, row, productColumn)]) : '';
    const lotOptions = selectedProduct ? lotOptionsByProduct.get(selectedProduct) || [] : [];
    const normalizedValue = operationalLotCode(value);
    const visibleLotOptions =
      normalizedValue && !lotOptions.includes(normalizedValue) ? [normalizedValue, ...lotOptions] : lotOptions;
    return (
      <select
        value={normalizedValue}
        onChange={(event) => setFieldValue(key, event.target.value)}
        disabled={!canEdit || !selectedProduct}
        className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
      >
        <option value="">{selectedProduct ? 'Lote' : 'Selecciona producto'}</option>
        {visibleLotOptions.map((lot) => (
          <option key={lot} value={lot}>{lot}</option>
        ))}
      </select>
    );
  }

  if (normalizedColumn.includes('motivo diferencia')) {
    return (
      <div className="space-y-1">
        <select
          value={value}
          onChange={(event) => setFieldValue(key, event.target.value)}
          disabled={!canEdit}
          className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
        >
          <option value="">Seleccionar</option>
          {DIFFERENCE_REASONS.map((reason) => (
            <option key={reason} value={reason}>{reason}</option>
          ))}
        </select>
        {value === 'Otro' && (
          <input
            value={otherValue}
            onChange={(event) => setFieldValue(`${key}.otro`, event.target.value)}
            disabled={!canEdit}
            placeholder="Especificar otro motivo"
            className={`h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
          />
        )}
      </div>
    );
  }

  if (normalizedColumn.includes('ingreso a lunaris') || normalizedColumn.includes('ingreso lunaris')) {
    return (
      <select
        value={value}
        onChange={(event) => setFieldValue(key, event.target.value)}
        disabled={!canEdit}
        className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
      >
        <option value="">Pendiente</option>
        <option value="Ingresó">Ingresó</option>
        <option value="No ingresó">No ingresó</option>
      </select>
    );
  }

  if (normalizedColumn.includes('situacion del ingreso')) {
    const situationTone = normalize(value).includes('programado')
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : normalize(value).includes('retraso') || normalize(value).includes('incidencia') || normalize(value).includes('no ingreso')
        ? 'border-rose-200 bg-rose-50 text-rose-800'
        : 'border-slate-200 bg-white text-slate-800';
    return (
      <select
        value={value}
        onChange={(event) => setFieldValue(key, event.target.value)}
        disabled={!canEdit}
        className={`h-9 w-full rounded-lg border px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50 ${situationTone}`}
      >
        <option value="">Sin clasificar</option>
        <option value="Pedido programado para entrar otro mes">Pedido programado para entrar otro mes</option>
        <option value="Retraso pendiente">Retraso pendiente</option>
        <option value="No ingresó sin justificar">No ingresó sin justificar</option>
        <option value="Incidencia de entrada">Incidencia de entrada</option>
        <option value="Revisión necesaria">Revisión necesaria</option>
      </select>
    );
  }

  if (normalizedColumn.includes('revision contable')) {
    const accountingTone = normalize(value).includes('registro de pago')
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : normalize(value).includes('aun no') || normalize(value).includes('pendiente')
        ? 'border-rose-200 bg-rose-50 text-rose-800'
        : 'border-slate-200 bg-white text-slate-800';
    return (
      <select
        value={value}
        onChange={(event) => setFieldValue(key, event.target.value)}
        disabled={!canEdit}
        className={`h-9 w-full rounded-lg border px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50 ${accountingTone}`}
      >
        <option value="">Pendiente</option>
        <option value="Registro de pago en banco">Registro de pago en banco</option>
        <option value="Aún no hay registro de pago en banco">Aún no hay registro de pago en banco</option>
        <option value="No aplica este mes">No aplica este mes</option>
      </select>
    );
  }

  if (normalizedColumn.includes('validada') || normalizedColumn.includes('estado')) {
    return (
      <select
        value={value}
        onChange={(event) => setFieldValue(key, event.target.value)}
        disabled={!canEdit}
        className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
      >
        <option value="">Pendiente</option>
        <option value="Correcto">Correcto</option>
        <option value="Revisión necesaria">Revisión necesaria</option>
        <option value="Incidencia crítica">Incidencia crítica</option>
      </select>
    );
  }

  return (
    <input
      value={value}
      onChange={(event) => setFieldValue(key, event.target.value)}
      disabled={!canEdit}
      className={`h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-sm font-semibold outline-none ${ringClass} disabled:bg-slate-50`}
    />
  );
}

export default function OperationalControlPage() {
  const { currentUser } = useAuth();
  const [searchParams] = useSearchParams();
  const { createTodo } = useTodos(currentUser);
  // Reporting must not repair or reassign warehouse movements.
  const [canetMovements, , loadingCanet, canetSync] = useInventoryMovementsDB('canet', { repairWarehouses: false });
  const [huarteMovements, , loadingHuarte, huarteSync] = useInventoryMovementsDB('huarte', { repairWarehouses: false });
  const [canetProductos, , loadingProducts, productsSync] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_productos_v1',
    (canetSeed as any).productos as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
    },
  );
  const [canetLotes, , loadingLots, lotsSync] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_lotes_v1',
    (canetSeed as any).lotes as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      preferRemoteSnapshot: true,
      mergeIncomingWithLocal: false,
    },
  );
  const [huarteLotes, , loadingHLots, hLotsSync] = useSharedJsonState<GenericRow[]>(
    'inventory_huarte_lotes_v1',
    (huarteSeed as any).lotes as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
    },
  );
  const [inventoryMonthlyClosures, , loadingCloses, closesSync] = useSharedJsonState<InventoryMonthlyCloseSnapshot[]>(
    INVENTORY_MONTHLY_CLOSURES_KEY,
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      preferRemoteSnapshot: true,
      mergeIncomingWithLocal: false,
    },
  );
  const [lotAssemblyFinalizations, , loadingFinals, finalsSync] = useSharedJsonState<LotAssemblyFinalizationEntry[]>(
    INVENTORY_CANET_LOT_FINALIZATIONS_KEY,
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
    },
  );
  const [traceabilityDossier, , loadingTrace, traceSync] = useSharedJsonState<TraceabilityDossierState>(
    'traceability_dossier_v1',
    { suppliers: [], lots: [] },
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      mergeIncomingWithLocal: false,
      preferRemoteSnapshot: true,
    },
  );
  const [albaranesState, , loadingDamages, damagesSync] = useSharedJsonState<AlbaranesState>(
    'albaranes_state_v1',
    { products: [] },
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      // Read-only here. Merging the local { products: [] } can mask the entire damage history.
      mergeIncomingWithLocal: false,
      preferRemoteSnapshot: true,
    },
  );
  const [movementTypes, , loadingTypes, typesSync] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_tipos_v1', canetSeed.tipos_movimiento,
    { userId: currentUser?.id, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false },
  );
  const today = new Date();
  const currentUserName = normalize(currentUser?.name || currentUser?.email || '');
  const isAdmin = !!currentUser?.isAdmin || currentUserName.includes('thalia');
  const [shared, setShared] = useState<{ records: ProcessRecord[]; revision?: string }>();
  const onConfirmedSnapshot = useCallback((snapshot: OperationalMonthlyState, revision?: string) => {
    setShared({ records: snapshot.records, revision });
  }, []);
  const [state, setState, loading, persistence] = useSharedJsonState<OperationalMonthlyState>(
    CONTROL_KEY,
    EMPTY_STATE,
    {
      userId: currentUser?.id,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
      // Only durable drafts and in-flight writes may overlay the server document.
      preferRemoteSnapshot: true,
      mergeIncomingWithLocal: false,
      onConfirmedSnapshot,
      isCompleteSnapshot: isControlSnapshot,
      mergeStrategy: mergeOperationalControlState,
      optimisticConcurrency: true,
      initializeIfMissing: false,
      pollIntervalMs: 30000,
      enableHistory: true,
      separateHistoryRows: true,
      maxHistoryEntries: 80,
      isUsefulPayload: hasUsefulOperationalContent,
    },
  );

  const normalizedState = useMemo(() => safeState(state), [state]);
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [selectedProcess, setSelectedProcess] = useState<ProcessKey>('inventario_stock');
  const [stockFilters, setStockFilters] = useState(ALL_STOCK);
  useEffect(() => setStockFilters(ALL_STOCK), [selectedProcess, year, month]);
  const records = normalizedState.records;
  const sharedRecords = shared?.records || [];
  const sharedRecord = getRecord(sharedRecords, selectedProcess, year, month);
  const localPending = persistence.status === 'saving' || persistence.status === 'error';
  const closures = normalizedState.monthClosures;
  const monthClosure = getMonthClosure(closures, year, month);
  const isMonthClosed = !!monthClosure?.closed;
  const activeDefinition = PROCESS_DEFINITIONS[selectedProcess];
  const currentRecord = getRecord(records, selectedProcess, year, month);
  const isMarketing = selectedProcess === 'sistemas_analytics';
  const isService = selectedProcess === 'atencion_cliente';
  const hasCustomPanel = isMarketing || isService;
  const serviceRecord = getRecord(records, 'atencion_cliente', year, month);
  const previousMonth = month === 1 ? 12 : month - 1;
  const previousYear = month === 1 ? year - 1 : year;
  // Overlay only local edits. Incoming saves can update every untouched cell without erasing typing.
  const [edits, setDraftFields] = useState<Record<string, string>>({});
  const [overrideEdits, setDraftManualOverrideKeys] = useState<Set<string>>(new Set());
  const [checkEdits, setDraftChecklist] = useState<Record<string, boolean>>({});
  const [attachmentEdits, setDraftAttachments] = useState<Record<string, Attachment[]>>({});
  const [statusEdit, setDraftStatus] = useState<StatusKey>();
  const draftFields = useMemo(() => ({ ...currentRecord?.fields, ...edits }), [currentRecord?.fields, edits]);
  const incidents = useMemo(() => isService || selectedProcess === 'cierre_comun'
    ? serviceIncidents(records, year, month, isService ? draftFields : serviceRecord?.fields || {})
    : [], [records, year, month, isService, selectedProcess, draftFields, serviceRecord]);
  const draftManualOverrideKeys = useMemo(() =>
    new Set([...parseManualOverrideKeys(currentRecord?.fields), ...overrideEdits]), [currentRecord?.fields, overrideEdits]);
  const draftChecklist = { ...currentRecord?.checklist, ...checkEdits };
  const draftAttachments = mergeAttachmentsByField(currentRecord?.attachments, attachmentEdits);
  const draftStatus = statusEdit || currentRecord?.status || 'pendiente';
  const draftReviewed = !!currentRecord?.reviewed;
  const hasDraft = !!(Object.keys(edits).length || Object.keys(checkEdits).length || Object.keys(attachmentEdits).length || statusEdit);
  useEffect(() => {
    if (!hasDraft && !localPending) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDraft, localPending]);
  const draftKey = 'control:typing:' + currentUser?.id + ':' + getRecordKey(selectedProcess, year, month);
  const [typingCopy, setTypingCopy] = useState<{ key: string; available: boolean; failed?: boolean }>();
  const canLeaveSection = () => !hasDraft || window.confirm(
    typingCopy?.failed ? 'No hay copia local. ¿Descartar los cambios sin guardar?' :
    'Los cambios sin guardar se quedarán en esta pestaña. ¿Continuar sin compartirlos?'
  );
  const selectSection = (next: ProcessKey) => {
    if (next !== selectedProcess && canLeaveSection()) setSelectedProcess(next);
  };
  const [noteText, setNoteText] = useState('');
  const [noteAssigneeIds, setNoteAssigneeIds] = useState<string[]>([]);
  const [creatingNoteTask, setCreatingNoteTask] = useState(false);
  const [focusActiveCard, setFocusActiveCard] = useState(false);
  const [historySnapshots, setHistorySnapshots] = useState<OperationalHistorySnapshot[]>([]);
  const historyCards = useMemo(() => historySnapshots.slice(0, 8).map(snapshot => {
    const payload = safeState(snapshot.payload);
    return {
      snapshot, payload, stats: stateContentStats(payload, year, month),
      currentMonthRecords: payload.records.filter(record => record.year === year && record.month === month),
    };
  }), [historySnapshots, year, month]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [recoveringAttachments, setRecoveringAttachments] = useState(false);

  const monthLabel = MONTHS.find((item) => item.value === month)?.label || '';
  const stockLoading = loadingCanet || loadingHuarte || loadingCloses || loadingLots || loadingTypes;
  const stockError = canetSync.lastError || huarteSync.lastError || closesSync.syncError || lotsSync.syncError || typesSync.syncError;
  const stockUnavailable = stockLoading || !!stockError;
  const hasTypingCopy = typingCopy?.key === draftKey && typingCopy.available;
  const canEditActiveProcess = !hasTypingCopy && !!shared && !loading && !(selectedProcess === 'inventario_stock' && stockUnavailable) && canUserEditProcess(activeDefinition, currentUserName, isAdmin);
  const recordsForMonth = useMemo(
    () => PROCESS_ORDER.map((process) => getRecord(records, process, year, month)).filter(Boolean) as ProcessRecord[],
    [records, year, month],
  );
  const statusCounts = PROCESS_ORDER.reduce<Record<StatusKey, number>>(
    (acc, process) => {
      const record = getRecord(sharedRecords, process, year, month);
      const definition = PROCESS_DEFINITIONS[process];
      acc[effectiveProcessStatus(record, definition)] += 1;
      return acc;
    },
    { pendiente: 0, correcto: 0, revision: 0, critica: 0 },
  );
  // Earlier months keep the original supporting documents and closure workflow.
  const reportsEnabled = year * 100 + month >= 202612;
  const isFinal = selectedProcess === finalProcess;
  const sectionKeys = PROCESS_ORDER.filter(process => process !== finalProcess);
  const monthReports = (normalizedState.reports || []).filter(r => r.year === year && r.month === month);
  const activeReport = monthReports.find(r => r.process === selectedProcess);
  const includedReports = sectionKeys.map(process => monthReports.find(r => r.process === process))
    .filter((r): r is OperationalReport => !!r && reportIsCurrent(r, recordsForMonth));
  const needsStock = ['inventario_stock', 'sistemas_analytics'].includes(selectedProcess);
  const needsMovements = needsStock || ['ensamblajes', 'ventas_salidas', 'traspasos_huarte'].includes(selectedProcess);
  const sourcesUnavailable = (needsMovements && (loadingCanet || loadingHuarte || canetSync.lastError || huarteSync.lastError
      || loadingLots || lotsSync.syncError || loadingHLots || hLotsSync.syncError || loadingProducts || productsSync.syncError))
    || (needsStock && stockUnavailable)
    || (['entradas_canet', 'ensamblajes', 'atencion_cliente'].includes(selectedProcess) && (loadingTrace || traceSync.syncError))
    || (selectedProcess === 'ensamblajes' && (loadingDamages || damagesSync.syncError || loadingFinals || finalsSync.syncError));
  const finalFieldsMissing = isFinal && (!draftFields.estado_general_mes || !draftFields.resumen_mes?.trim());
  const draftNotice = isFinal
    ? 'Hay un borrador del cierre de ' + monthLabel + ' de ' + year + ' en esta pestaña. Recupéralo para revisar los datos antes de guardar.'
    : 'Revisa el borrador de esta tarjeta.';
  const reportBlock = hasTypingCopy ? draftNotice : !reportsEnabled ? 'Periodo anterior' : isFinal && !isAdmin ? 'Solo administración puede generar el informe final.'
    : persistence.status === 'saving' ? 'Esperando el guardado…'
    : persistence.status === 'error' || persistence.syncError ? 'Confirma la sincronización antes de generar el informe.'
    : !shared || loading ? 'Esperando los datos del equipo…'
    : sourcesUnavailable ? 'Esperando los datos de la tarjeta. Si hay un error, vuelve a cargar la página.'
    : isFinal && includedReports.length !== sectionKeys.length ? 'Genera o actualiza los informes pendientes.'
    : finalFieldsMissing ? 'Selecciona el estado general y escribe el resumen del mes.'
    : '';
  const closeBlock = !isAdmin ? 'Solo administración puede cerrar el mes.'
    : hasTypingCopy ? draftNotice
    : persistence.status === 'error' || persistence.syncError ? 'Confirma la sincronización antes de cerrar el mes.'
    : !shared || localPending ? 'Espera a que el servidor confirme los datos del cierre.'
    : hasDraft ? (reportsEnabled ? 'Genera el informe final o guarda la sección para incluir tus cambios en el cierre.' : 'Guarda la sección antes de cerrar el mes.')
    : '';
  const missingAttachments = reportsEnabled ? 0 : PROCESS_ORDER.reduce((total, process) => {
    const record = getRecord(records, process, year, month);
    const definition = PROCESS_DEFINITIONS[process];
    return total + definition.attachments.filter((item) => (record?.attachments?.[item] || []).length === 0).length;
  }, 0);
  const openIncidents = recordsForMonth.filter((record) => record.status === 'critica');
  const recordsToCorrect = recordsForMonth.filter((record) => {
    if (record.process === 'cierre_comun') return false;
    if (record.status === 'revision' || record.status === 'critica') return true;
    const definition = PROCESS_DEFINITIONS[record.process];
    return Object.entries(record.fields || {}).some(([key, value]) => (
      (definition.fields?.some(field => field.id === key) || definition.tables?.some(table => key.startsWith(table.id + '.'))) &&
      normalize(key).includes('diferencia') && !!String(value || '').trim() && String(value).trim() !== '0'
    ));
  });
  const traceabilityEntradasMonth = useMemo(() => {
    const suppliers = Array.isArray(traceabilityDossier?.suppliers) ? traceabilityDossier.suppliers : [];
    const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
    return (Array.isArray(traceabilityDossier?.lots) ? traceabilityDossier.lots : [])
      .flatMap((lot) => (Array.isArray(lot.entries) ? lot.entries : []).map((entry) => {
        const supplier = supplierById.get(entry.supplierId);
        const supplierProduct = supplier?.products?.find((product) => product.id === entry.supplierProductId);
        return {
          lot,
          entry,
          supplier,
          supplierProduct,
          productCode: operationalProductCode(lot.productName),
          files: traceabilityFilesCount(entry.attachments),
        };
      }))
      .filter(({ entry }) => traceabilityDateInMonth(entry.deliveryDate, year, month))
      .sort((a, b) => String(a.entry.deliveryDate || '').localeCompare(String(b.entry.deliveryDate || '')));
  }, [traceabilityDossier, year, month]);
  const traceabilityEntradasWithDifferences = traceabilityEntradasMonth.filter(({ entry }) => (
    entry.quantityMatchesInvoice === 'no'
    || !!String(entry.quantityDifference || '').trim()
  ));
  const productMetaByCode = useMemo(
    () => buildProductMetaByCode(canetProductos),
    [canetProductos],
  );
  const canonicalOperationalLotRows = useMemo(
    () => buildCanonicalOperationalLotRows(canetLotes),
    [canetLotes],
  );
  const assemblyAccumulatedByLot = useMemo(
    () => buildAssemblyAccumulatedByLot(canetMovements, canonicalOperationalLotRows),
    [canetMovements, canonicalOperationalLotRows],
  );
  const assemblyMovementsMonth = useMemo(() => (
    (canetMovements || [])
      .filter((movement) => isSpainAssemblyMovement(movement))
      .filter((movement) => movementDateInMonth(movement, year, month))
      .map((movement) => ({
        id: String((movement as any).id || `${movement.fecha}-${movement.producto}-${movement.lote}-${movement.bodega}`),
        date: String((movement as any).fecha || ''),
        product: operationalProductCode(movement.producto),
        lot: canonicalOperationalLotForProduct(canonicalOperationalLotRows, movement.producto, movement.lote),
        warehouse: String((movement as any).bodega || '').trim() || '-',
        type: String(movement.tipo_movimiento || '').trim(),
        quantity: Math.abs(operationalSignedQuantity(movement) || 0),
      }))
      .filter((movement) => movement.product && movement.lot && movement.quantity > 0)
  ), [canetMovements, canonicalOperationalLotRows, year, month]);
  const assemblySummaryRows = useMemo(() => {
    const map = new Map<string, { product: string; lot: string; warehouse: string; quantity: number; count: number }>();
    assemblyMovementsMonth.forEach((movement) => {
      const key = `${movement.product}::${movement.lot}::${movement.warehouse}`;
      const existing = map.get(key) || {
        product: movement.product,
        lot: movement.lot,
        warehouse: movement.warehouse,
        quantity: 0,
        count: 0,
      };
      existing.quantity += movement.quantity;
      existing.count += 1;
      map.set(key, existing);
    });
    return Array.from(map.values()).sort((a, b) => a.product.localeCompare(b.product, 'es') || a.lot.localeCompare(b.lot, 'es'));
  }, [assemblyMovementsMonth]);
  const assemblyMonthTotal = assemblySummaryRows.reduce((total, row) => total + row.quantity, 0);
  const transferSummaryRows = useMemo(() => {
    const map = new Map<string, {
      product: string;
      lot: string;
      origin: string;
      destination: string;
      sent: number;
      received: number;
      lunaris: number;
      count: number;
      sources: string[];
    }>();
    const registerTransferMovement = (movement: InventoryMovementRow, inventorySource: string) => {
      const product = operationalProductCode(movement.producto);
      const lot = operationalLotCode(movement.lote);
      if (!product || !lot) return;
      const signed = operationalSignedQuantity(movement);
      const quantity = Math.abs(signed || 0);
      if (quantity <= 0) return;
      const isIncoming = isIncomingTransferMovement(movement);
      const rawWarehouse = formatInventoryWarehouseLabel((movement as any).bodega || '').trim();
      const rawDestination = formatInventoryWarehouseLabel((movement as any).destino || '').trim();
      const rawClient = formatInventoryWarehouseLabel((movement as any).cliente || '').trim();
      const originFromNotes = transferOriginFromNotes(movement);
      const incomingOrigin =
        originFromNotes
        || (rawClient && rawClient !== rawWarehouse ? rawClient : '')
        || (rawDestination && rawDestination !== rawWarehouse ? rawDestination : '');
      const outgoingDestination =
        (rawDestination && rawDestination !== rawWarehouse ? rawDestination : '')
        || (rawClient && rawClient !== rawWarehouse ? rawClient : '');
      const origin = isIncoming ? (incomingOrigin || '-') : (rawWarehouse || inventorySource || '-');
      const destination = isIncoming ? (rawWarehouse || rawDestination || '-') : (outgoingDestination || '-');
      const key = `${product}::${lot}::${origin}::${destination}`;
      const existing = map.get(key) || {
        product,
        lot,
        origin,
        destination,
        sent: 0,
        received: 0,
        lunaris: 0,
        count: 0,
        sources: [],
      };
      if (isIncoming) {
        existing.received += quantity;
      } else {
        existing.sent += quantity;
      }
      existing.lunaris = Math.max(existing.sent, existing.received);
      existing.count += 1;
      existing.sources.push([
        `ID ${(movement as any).id || '-'}`,
        String((movement as any).fecha || '-'),
        String((movement as any).tipo_movimiento || 'Traspaso'),
        inventorySource,
        `${origin || '-'} -> ${destination || '-'}`,
      ].join(' · '));
      map.set(key, existing);
    };
    (canetMovements || [])
      .filter((movement) => isTransferOrShipmentMovement(movement))
      .filter((movement) => movementDateInMonth(movement, year, month))
      .forEach((movement) => registerTransferMovement(movement, 'Canet'));
    (huarteMovements || [])
      .filter((movement) => isTransferOrShipmentMovement(movement))
      .filter((movement) => movementDateInMonth(movement, year, month))
      .forEach((movement) => registerTransferMovement(movement, 'Huarte'));
    return Array.from(map.values()).sort((a, b) => (
      a.product.localeCompare(b.product, 'es')
      || a.lot.localeCompare(b.lot, 'es')
      || a.origin.localeCompare(b.origin, 'es')
      || a.destination.localeCompare(b.destination, 'es')
    ));
  }, [canetMovements, huarteMovements, year, month]);
  const cutoff = stockCutoff(year, month, today);
  const calculatedStock = useMemo(
    () => buildStockSummaryRows(canetMovements, canonicalOperationalLotRows, huarteMovements, inventoryMonthlyClosures, movementTypes, cutoff),
    [canetMovements, canonicalOperationalLotRows, huarteMovements, inventoryMonthlyClosures, movementTypes, cutoff],
  );
  const stockSummaryRows = useMemo(() => selectedProcess === 'inventario_stock'
    ? includeCountedStock(calculatedStock, draftFields, draftManualOverrideKeys)
    : calculatedStock, [selectedProcess, calculatedStock, draftFields, draftManualOverrideKeys]);
  const summarizeSales = React.useCallback((year: number, month: number) => {
    const map = new Map<string, {
      product: string;
      lot: string;
      inventory: string;
      quantity: number;
      documents: Set<string>;
    }>();
    const pushMovement = (movement: InventoryMovementRow, fallbackInventory: string) => {
      if (!isMonthlySaleMovement(movement, year, month)) return;
      const signed = getInventorySignedQuantity(movement as any);
      const quantity = Math.abs(signed);
      const product = operationalProductCode(movement.producto);
      const lot = canonicalOperationalLotForProduct(canonicalOperationalLotRows, product, movement.lote);
      const inventory = formatInventoryWarehouseLabel((movement as any).bodega || fallbackInventory);
      if (!product || !lot || !inventory || quantity <= 0) return;
      const key = `${product}::${lot}::${inventory}`;
      const existing = map.get(key) || {
        product,
        lot,
        inventory,
        quantity: 0,
        documents: new Set<string>(),
      };
      existing.quantity += quantity;
      const documentName = String((movement as any).factura_doc || '').trim();
      if (documentName) existing.documents.add(documentName);
      map.set(key, existing);
    };

    (canetMovements || []).forEach((movement) => pushMovement(movement, 'Canet'));
    (huarteMovements || []).forEach((movement) => pushMovement(movement, 'Huarte'));

    return Array.from(map.values()).sort((a, b) => (
      a.product.localeCompare(b.product, 'es')
      || a.lot.localeCompare(b.lot, 'es')
      || a.inventory.localeCompare(b.inventory, 'es')
    ));
  }, [canetMovements, canonicalOperationalLotRows, huarteMovements]);
  const salesExitSummaryRows = useMemo(() => summarizeSales(year, month), [summarizeSales, year, month]);
  const previousSales = useMemo(() => isMarketing ? summarizeSales(previousYear, previousMonth) : [],
    [isMarketing, summarizeSales, previousYear, previousMonth]);
  const returnSummaryRows = useMemo(() => (
    [...(canetMovements || []), ...(huarteMovements || [])]
      .filter((movement) => {
        if (!movementDateInMonth(movement, year, month)) return false;
        const haystack = normalize([
          movement.tipo_movimiento,
          (movement as any).destino,
          (movement as any).cliente,
          (movement as any).motivo,
          (movement as any).notas,
        ].filter(Boolean).join(' '));
        return haystack.includes('devolucion') || haystack.includes('rectificativa') || haystack.includes('nota credito');
      })
      .map((movement) => ({
        id: String((movement as any).id || ''),
        date: String((movement as any).fecha || ''),
        product: operationalProductCode(movement.producto),
        lot: canonicalOperationalLotForProduct(canonicalOperationalLotRows, movement.producto, movement.lote),
        inventory: formatInventoryWarehouseLabel((movement as any).bodega || ''),
        type: String(movement.tipo_movimiento || '').trim() || '-',
        quantity: Math.abs(getInventorySignedQuantity(movement as any) || 0),
        notes: String((movement as any).notas || (movement as any).motivo || '').trim(),
      }))
      .sort((a, b) => (
        a.date.localeCompare(b.date)
        || a.product.localeCompare(b.product, 'es')
        || a.lot.localeCompare(b.lot, 'es')
      ))
  ), [canetMovements, canonicalOperationalLotRows, huarteMovements, year, month]);
  const returnSummary = useMemo(() => ({
    count: returnSummaryRows.length,
    quantity: returnSummaryRows.reduce((total, movement) => total + movement.quantity, 0),
  }), [returnSummaryRows]);
  const salesTotalsByWarehouse = useMemo(() => {
    const map = new Map<string, number>();
    salesExitSummaryRows.forEach((row) => {
      map.set(row.inventory, (map.get(row.inventory) || 0) + row.quantity);
    });
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))
      .map(([warehouse, quantity]) => `${warehouse}: ${quantity}`);
  }, [salesExitSummaryRows]);
  const transferTotalsByWarehouse = useMemo(() => {
    const map = new Map<string, number>();
    transferSummaryRows.forEach((row) => {
      const quantity = row.sent;
      if (quantity <= 0) return;
      if (row.origin && row.origin !== '-') map.set(row.origin, (map.get(row.origin) || 0) + quantity);
    });
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))
      .map(([warehouse, quantity]) => `${warehouse}: ${quantity}`);
  }, [transferSummaryRows]);
  const automaticFieldValues = useMemo(() => {
    const salesTotal = salesExitSummaryRows.reduce((total, row) => total + row.quantity, 0);
    const transferTotal = transferSummaryRows.reduce((total, row) => total + row.sent, 0);
    const totalExits = salesTotal + transferTotal;
    const salesZoho = parseControlNumber(draftFields.ventas_mes_zoho || '');
    const transferZoho = parseControlNumber(draftFields.traspasos_mes_zoho || '');
    const totalZoho = parseControlNumber(draftFields.total_salidas_mes_zoho || '');
    const comparableTotalZoho = totalZoho ?? (
      salesZoho !== null && transferZoho !== null ? salesZoho + transferZoho : null
    );
    const parseReturnSummary = (value: string) => {
      const numbers = String(value || '')
        .match(/-?\d+(?:[.,]\d+)?/g)
        ?.map((item) => parseControlNumber(item))
        .filter((item): item is number => item !== null) || [];
      return { count: numbers[0] ?? null, quantity: numbers[1] ?? null };
    };
    const zohoReturns = parseReturnSummary(draftFields.devoluciones_mes_zoho || '');
    const returnDifferenceParts = [
      zohoReturns.count !== null ? `${formatControlQuantity(zohoReturns.count - returnSummary.count, 0)} mov.` : '',
      zohoReturns.quantity !== null ? `${formatControlQuantity(zohoReturns.quantity - returnSummary.quantity)} unidades` : '',
    ].filter(Boolean);
    const values: Record<string, string> = {
      ventas_mes_lunaris: String(salesTotal),
      traspasos_mes_lunaris: String(transferTotal),
      total_salidas_mes_lunaris: String(totalExits),
      devoluciones_mes_lunaris: returnSummary.count > 0 ? `${returnSummary.count} mov. / ${returnSummary.quantity} unidades` : '0',
      ventas_por_bodega_lunaris: salesTotalsByWarehouse.join('\n') || 'Sin ventas registradas.',
      traspasos_por_bodega_lunaris: transferTotalsByWarehouse.join('\n') || 'Sin traspasos o envíos registrados.',
    };
    if (salesZoho !== null) values.diferencia_ventas_mes = String(Math.round(salesZoho - salesTotal));
    if (transferZoho !== null) values.diferencia_traspasos_mes = String(Math.round(transferZoho - transferTotal));
    if (comparableTotalZoho !== null) values.diferencia_total_salidas_mes = String(Math.round(comparableTotalZoho - totalExits));
    if (returnDifferenceParts.length > 0) values.diferencia_devoluciones_mes = returnDifferenceParts.join(' / ');
    return values;
  }, [draftFields, returnSummary, salesExitSummaryRows, salesTotalsByWarehouse, transferSummaryRows, transferTotalsByWarehouse]);
  const albaranDamageEvents = useMemo(
    () => buildAlbaranDamageEvents(albaranesState, canonicalOperationalLotRows),
    [albaranesState, canonicalOperationalLotRows],
  );

  const damageSummaryRows = useMemo(() => {
    const map = new Map<string, {
      product: string;
      lot: string;
      origin: number;
      shipping: number;
      total: number;
      documents: number;
      notes: string[];
    }>();

    albaranDamageEvents.forEach((damage) => {
      if (!isoDateInMonth(damage.createdAt, year, month)) return;
      const key = `${damage.product}::${damage.lot || 'SINLOTE'}`;
      const existing = map.get(key) || {
        product: damage.product,
        lot: damage.lot || '-',
        origin: 0,
        shipping: 0,
        total: 0,
        documents: 0,
        notes: [],
      };
      if (damage.kind === 'envio') {
        existing.shipping += damage.quantity;
      } else {
        existing.origin += damage.quantity;
      }
      existing.total += damage.quantity;
      existing.documents += damage.attachments.length;
      if (damage.comment) existing.notes.push(damage.comment);
      map.set(key, existing);
    });

    return Array.from(map.values())
      .sort((a, b) => a.product.localeCompare(b.product, 'es') || a.lot.localeCompare(b.lot, 'es'));
  }, [albaranDamageEvents, year, month]);
  const monthlyDamageByProductLot = useMemo(() => {
    const map = new Map<string, number>();
    damageSummaryRows.forEach((row) => {
      const key = `${row.product}::${row.lot}`;
      map.set(key, row.total);
    });
    return map;
  }, [damageSummaryRows]);
  const damageByProductLot = useMemo(
    () => buildDamageByProductLot(albaranDamageEvents),
    [albaranDamageEvents],
  );
  const finalizedAssemblyRows = useMemo(
    () => buildFinalizedAssemblyRows(assemblyAccumulatedByLot, canetLotes, damageByProductLot, lotAssemblyFinalizations, month, productMetaByCode, traceabilityDossier, year),
    [assemblyAccumulatedByLot, canetLotes, damageByProductLot, lotAssemblyFinalizations, month, productMetaByCode, traceabilityDossier, year],
  );
  const automaticTableRows = useMemo(() => {
    const map = new Map<string, string[]>();
    if (assemblySummaryRows.length > 0) {
      map.set('ensamblajes', assemblySummaryRows.map((row) => `${row.product} · ${row.lot} · ${row.warehouse}`));
    }
    if (damageSummaryRows.length > 0) {
      map.set('danados_ensamblaje', damageSummaryRows.map((row) => `${row.product} · ${row.lot}`));
    }
    if (finalizedAssemblyRows.length > 0) {
      map.set('ensamblajes_finalizados', finalizedAssemblyRows.map((row) => `${row.product} · ${row.lot} · ${row.finalizedAt.slice(0, 10)}`));
    }
    if (transferSummaryRows.length > 0) {
      map.set('traspasos', transferSummaryRows.map((row) => `${row.product} · ${row.lot} · ${row.origin} → ${row.destination}`));
    }
    if (stockSummaryRows.length > 0) {
      map.set('stock', stockSummaryRows.map((row) => `${row.product} · ${row.lot} · ${row.warehouse}`));
    }
    if (salesExitSummaryRows.length > 0) {
      map.set('ventas_producto_lote', salesExitSummaryRows.map((row) => `${row.product} · ${row.lot} · ${row.inventory}`));
    }
    if (returnSummaryRows.length > 0) {
      map.set('devoluciones_lunaris', returnSummaryRows.map((row) => `${row.date || '-'} · ${row.product || '-'} · ${row.lot || '-'} · ${row.id || '-'}`));
    }
    return map;
  }, [assemblySummaryRows, damageSummaryRows, finalizedAssemblyRows, transferSummaryRows, stockSummaryRows, salesExitSummaryRows, returnSummaryRows]);
  const automaticTableValues = useMemo(() => {
    const values: Record<string, string> = {};
    assemblySummaryRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot} · ${row.warehouse}`;
      const monthlyDamage = monthlyDamageByProductLot.get(`${row.product}::${row.lot}`);
      values[fieldKey('ensamblajes', rowLabel, 'Producto ensamblado')] = row.product;
      values[fieldKey('ensamblajes', rowLabel, 'Lote')] = row.lot;
      values[fieldKey('ensamblajes', rowLabel, 'Cantidad ensamblada en Lunaris')] = String(row.quantity);
      values[fieldKey('ensamblajes', rowLabel, 'Cantidad dañada o perdida')] = formatControlQuantity(monthlyDamage ?? 0);
    });
    // Derive the paired box fields from the same vials and product visible in this row.
    const visibleAssemblyValue = (key: string) => selectedProcess === 'ensamblajes' && draftManualOverrideKeys.has(key) && draftFields[key] != null
      ? draftFields[key] : values[key];
    const addDamageFields = (table: string, row: string, parts: [string, number][]) => {
      const field = (column: string) => fieldKey(table, row, column);
      const factor = boxFactor(visibleAssemblyValue(field('Producto')));
      const add = (vialColumn: string, boxColumn: string, quantity: number | null) => {
        values[field(vialColumn)] = quantity == null ? '' : formatControlQuantity(quantity);
        const vials = damageVialsFromCell(visibleAssemblyValue(field(vialColumn)));
        const boxes = vials == null ? null : damageBoxCount(vials, factor);
        values[field(boxColumn)] = boxes == null ? '' : formatControlQuantity(boxes);
        return vials;
      };
      const counts = parts.map(([source, count]) =>
        add(`Dañados ${source} (viales/unid.)`, `Pérdida ${source} (cajas)`, count));
      add('Total dañados (viales/unid.)', 'Total pérdida (cajas)',
        counts.includes(null) ? null : counts.reduce((sum, n) => sum + n, 0));
    };
    damageSummaryRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot}`;
      values[fieldKey('danados_ensamblaje', rowLabel, 'Producto')] = row.product;
      values[fieldKey('danados_ensamblaje', rowLabel, 'Lote')] = row.lot;
      addDamageFields('danados_ensamblaje', rowLabel, [['origen', row.origin], ['envío', row.shipping]]);
      values[fieldKey('danados_ensamblaje', rowLabel, 'Documentos del historial')] = String(row.documents);
    });
    finalizedAssemblyRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot} · ${row.finalizedAt.slice(0, 10)}`;
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Producto')] = row.product;
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Lote')] = row.lot;
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Fecha finalización')] = row.finalizedAt.slice(0, 10);
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Cantidad albarán (viales/unid.)')] = row.albaranQuantity > 0 ? formatControlQuantity(row.albaranQuantity) : '-';
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Cantidad caja según albarán')] = row.albaranBoxes > 0 ? formatControlQuantity(row.albaranBoxes) : '-';
      values[fieldKey('ensamblajes_finalizados', rowLabel, 'Cantidad ensamblada Lunaris')] = formatControlQuantity(row.assembled);
      addDamageFields('ensamblajes_finalizados', rowLabel, [
        ['Canet origen', row.canetOrigin], ['Canet envío', row.canetShipping],
        ['Huarte origen', row.huarteOrigin], ['Huarte envío', row.huarteShipping],
      ]);
      const currentValue = (column: string) => visibleAssemblyValue(fieldKey('ensamblajes_finalizados', rowLabel, column));
      const received = parseControlNumber(currentValue('Cantidad albarán (viales/unid.)'));
      const made = parseControlNumber(currentValue('Cantidad ensamblada Lunaris'));
      const canetOrigin = damageVialsFromCell(currentValue('Dañados Canet origen (viales/unid.)'));
      const huarteOrigin = damageVialsFromCell(currentValue('Dañados Huarte origen (viales/unid.)'));
      const factor = boxFactor(currentValue('Producto'));
      // Finished boxes already passed quality control. Shipping damage comes later.
      values[fieldKey('ensamblajes_finalizados', rowLabel, RECEIPT_DIFFERENCE)] =
        received == null || made == null || canetOrigin == null || huarteOrigin == null || !factor
          ? '' : formatControlQuantity((received - canetOrigin - huarteOrigin) / factor - made);
    });
    transferSummaryRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot} · ${row.origin} → ${row.destination}`;
      values[fieldKey('traspasos', rowLabel, 'Producto')] = row.product;
      values[fieldKey('traspasos', rowLabel, 'Lote')] = row.lot;
      values[fieldKey('traspasos', rowLabel, 'Bodega origen')] = row.origin;
      values[fieldKey('traspasos', rowLabel, 'Bodega destino')] = row.destination;
      values[fieldKey('traspasos', rowLabel, 'Cantidad enviada')] = row.sent ? String(row.sent) : '';
      values[fieldKey('traspasos', rowLabel, 'Cantidad recibida')] = row.received ? String(row.received) : '';
      values[fieldKey('traspasos', rowLabel, 'Cantidad registrada en Lunaris')] = String(row.lunaris);
      values[fieldKey('traspasos', rowLabel, 'Movimiento Lunaris')] = row.sources.slice(0, 3).join(' | ');
    });
    stockSummaryRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot} · ${row.warehouse}`;
      values[fieldKey('stock', rowLabel, 'Producto')] = row.product;
      values[fieldKey('stock', rowLabel, 'Lote')] = row.lot;
      values[fieldKey('stock', rowLabel, 'Bodega')] = row.warehouse;
      values[fieldKey('stock', rowLabel, 'Stock Lunaris')] = String(row.stock);
    });
    salesExitSummaryRows.forEach((row) => {
      const rowLabel = `${row.product} · ${row.lot} · ${row.inventory}`;
      values[fieldKey('ventas_producto_lote', rowLabel, 'Producto')] = row.product;
      values[fieldKey('ventas_producto_lote', rowLabel, 'Lote')] = row.lot;
      values[fieldKey('ventas_producto_lote', rowLabel, 'Inventario')] = row.inventory;
      values[fieldKey('ventas_producto_lote', rowLabel, 'Cantidad vendida Lunaris')] = String(row.quantity);
      values[fieldKey('ventas_producto_lote', rowLabel, 'Ventas revisadas por contabilidad')] = row.documents.size > 0
        ? `Pendiente de revisar (${row.documents.size} doc(s))`
        : 'Pendiente de revisar';
    });
    returnSummaryRows.forEach((row) => {
      const rowLabel = `${row.date || '-'} · ${row.product || '-'} · ${row.lot || '-'} · ${row.id || '-'}`;
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Fecha')] = row.date || '-';
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Producto')] = row.product || '-';
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Lote')] = row.lot || '-';
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Inventario')] = row.inventory || '-';
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Tipo')] = row.type;
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Cantidad')] = String(row.quantity);
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Movimiento Lunaris')] = row.id ? `ID ${row.id}` : '-';
      values[fieldKey('devoluciones_lunaris', rowLabel, 'Observaciones')] = row.notes || '-';
    });
    return values;
  }, [selectedProcess, draftFields, draftManualOverrideKeys, assemblySummaryRows, damageSummaryRows, finalizedAssemblyRows, monthlyDamageByProductLot, transferSummaryRows, stockSummaryRows, salesExitSummaryRows, returnSummaryRows]);
  const lotOptionsByProduct = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const ensure = (product: string) => {
      const code = normalize(product).toUpperCase();
      if (!code) return null;
      if (!map.has(code)) map.set(code, new Set<string>());
      return map.get(code) || null;
    };

    for (const product of PRODUCT_OPTIONS) {
      const set = ensure(product.code);
      (BASE_LOTS_BY_PRODUCT[product.code] || []).forEach((lot) => set?.add(lot));
    }

    const pushLotRow = (row: GenericRow) => {
      const product = operationalProductCode(row?.producto || row?.product);
      const lot = operationalLotCode(row?.lote || row?.lot);
      if (!product || !lot || !isLongOperationalLot(lot) || !isActiveOperationalLot(row)) return;
      const set = ensure(product);
      set?.add(lot);
    };

    const pushMovement = (movement: InventoryMovementRow) => {
      const product = operationalProductCode(movement?.producto);
      const lot = operationalLotCode(movement?.lote);
      if (!product || !lot || !isLongOperationalLot(lot)) return;
      const set = ensure(product);
      set?.add(lot);
    };

    [...(canetLotes || []), ...(huarteLotes || [])].forEach(pushLotRow);
    [...(canetMovements || []), ...(huarteMovements || [])].forEach(pushMovement);
    return new Map(
      Array.from(map.entries()).map(([product, lots]) => [
        product,
        Array.from(lots).sort((a, b) => b.localeCompare(a, 'es')),
      ]),
    );
  }, [canetLotes, canetMovements, huarteLotes, huarteMovements]);

  const serviceLots = useMemo(() => {
    const lots = new Map(lotOptionsByProduct);
    if (!isService) return lots;
    for (const lot of traceabilityDossier?.lots || []) {
      const code = operationalProductCode(lot.productName);
      const number = String(lot.lotNumber || '').trim();
      const options = lots.get(code) || [];
      if (code && number && !options.includes(number)) lots.set(code, [number, ...options]);
    }
    return lots;
  }, [lotOptionsByProduct, traceabilityDossier, isService]);

  const suggestedNoteUsers = useMemo(() => {
    const aliases = activeDefinition.users || [];
    const suggested = USERS.filter((user) => {
      const name = normalize(user.name);
      const emailName = normalize(user.email.split('@')[0] || '');
      return aliases.some((alias) => userMatchesOperationalAlias(name, alias) || userMatchesOperationalAlias(emailName, alias));
    });
    return suggested.length > 0 ? suggested : USERS.filter((user) => !user.isRestricted);
  }, [activeDefinition.users]);

  const noteTargetUrl = getOperationalControlUrl({ process: selectedProcess, year, month });

  useEffect(() => {
    const process = searchParams.get('process');
    const nextYear = Number(searchParams.get('year'));
    const nextMonth = Number(searchParams.get('month'));

    if (process && PROCESS_DEFINITIONS[process as ProcessKey]) {
      setSelectedProcess(process as ProcessKey);
    }
    if (Number.isFinite(nextYear) && nextYear >= 2020 && nextYear <= 2100) {
      setYear(nextYear);
    }
    if (Number.isFinite(nextMonth) && nextMonth >= 1 && nextMonth <= 12) {
      setMonth(nextMonth);
    }

    if (searchParams.get('focus') === '1') {
      setFocusActiveCard(true);
      const timer = window.setTimeout(() => {
        const activeCard = document.getElementById('operational-control-active-card');
        activeCard?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 160);
      const clearTimer = window.setTimeout(() => setFocusActiveCard(false), 2600);
      return () => {
        window.clearTimeout(timer);
        window.clearTimeout(clearTimer);
      };
    }
  }, [searchParams]);

  const clearDraft = () => {
    setDraftFields({});
    setDraftManualOverrideKeys(new Set());
    setDraftChecklist({});
    setDraftAttachments({});
    setDraftStatus(undefined);
  };
  // Session storage is scoped to this tab, person and card. A typing copy is
  // never published or silently overlaid on another person's confirmed edits.
  useEffect(() => {
    clearDraft();
    try {
      setTypingCopy({ key: draftKey, available: !!sessionStorage.getItem(draftKey) });
    } catch {
      setTypingCopy({ key: draftKey, available: false, failed: true });
    }
  }, [draftKey]);

  useEffect(() => {
    if (!hasDraft || draftKey !== typingCopy?.key || typingCopy.available) return;
    try {
      sessionStorage.setItem(draftKey, JSON.stringify({
        edits, overrides: [...overrideEdits], checkEdits, attachmentEdits, statusEdit,
      }));
    } catch {
      setTypingCopy({ key: draftKey, available: false, failed: true });
    }
  }, [hasDraft, draftKey, typingCopy?.key, typingCopy?.available, edits, overrideEdits, checkEdits, attachmentEdits, statusEdit]);

  const discardTypingCopy = () => {
    try { sessionStorage.removeItem(draftKey); } catch { /* The shared draft is independent. */ }
    setTypingCopy({ key: draftKey, available: false });
  };
  const closeFields = React.useRef<HTMLElement>(null);
  const reviewCloseFields = () => {
    closeFields.current?.focus({ preventScroll: true });
    closeFields.current?.scrollIntoView({ block: 'center' });
  };
  const recoverTypingCopy = () => {
    try {
      const copy = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
      if (!copy?.edits) throw new Error();
      setDraftFields(copy.edits);
      setDraftManualOverrideKeys(new Set(copy.overrides || []));
      setDraftChecklist(copy.checkEdits || {});
      setDraftAttachments(copy.attachmentEdits || {});
      setDraftStatus(copy.statusEdit);
      setTypingCopy({ key: draftKey, available: false });
      if (isFinal) window.requestAnimationFrame(reviewCloseFields);
    } catch {
      window.alert('No se pudo leer el borrador de esta pestaña.');
    }
  };

  const recoverCloseDraft = isFinal && hasTypingCopy && isAdmin && (
    <button type="button" onClick={recoverTypingCopy}
      className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-950 hover:bg-amber-100">
      Recuperar y revisar el cierre
    </button>
  );

  const confirmSave = (message: string) => {
    // SharedSaveStatus offers a retry if the server doesn't acknowledge this write.
    void persistence.flush().then(() => emitSuccessFeedback(message), () => {});
  };

  const setFieldValue = (key: string, value: string) => {
    if (!canEditActiveProcess) return;
    // Keep an edited line in view when changing the field it was filtered by.
    if (key.startsWith('stock.')) {
      if (stockFilters.warehouse && key.endsWith('.Bodega')) setStockFilters(prev => ({ ...prev, warehouse: '' }));
      if (stockFilters.product && key.endsWith('.Producto')) setStockFilters(prev => ({ ...prev, product: '' }));
    }
    if (Object.prototype.hasOwnProperty.call(automaticFieldValues, key) || Object.prototype.hasOwnProperty.call(automaticTableValues, key)) {
      setDraftManualOverrideKeys((prev) => new Set(prev).add(key));
    }
    setDraftFields((prev) => ({ ...prev, [key]: value }));
  };

  const addTableLine = (table: TableDefinition) => {
    if (!canEditActiveProcess) return;
    if (table.id === 'stock') setStockFilters(ALL_STOCK);
    setDraftFields((prev) => {
      const key = tableRowsKey(table.id);
      const extraRows = parseExtraRows(prev[key] ?? currentRecord?.fields[key]);
      const nextNumber = table.rows.length + extraRows.length + 1;
      return {
        ...prev,
        [key]: JSON.stringify([...extraRows, `Línea ${nextNumber}`]),
      };
    });
  };

  const setChecklistValue = (item: string, checked: boolean) => {
    if (!canEditActiveProcess) return;
    setDraftChecklist((prev) => ({ ...prev, [item]: checked }));
  };

  const setAttachmentValue = (item: string, files: Attachment[]) => {
    if (!canEditActiveProcess) return;
    setDraftAttachments((prev) => ({ ...prev, [item]: files }));
    if (files.length > 0) {
      setDraftChecklist((prev) => ({ ...prev, [item]: true }));
    }
  };

  const automaticRefreshKeys = () => new Set([
    ...Object.keys(automaticFieldValues),
    ...Object.keys(automaticTableValues),
    ...Array.from(AUTOMATIC_DATA_TABLE_IDS).map((tableId) => tableRowsKey(tableId)),
  ]);

  const reloadSuggestedValues = () => {
    if (selectedProcess === 'inventario_stock') {
      // Refresh only the sources. A read must never reset manual counts or save a draft.
      canetSync.reload();
      huarteSync.reload();
      typesSync.refresh();
      closesSync.refresh();
      lotsSync.refresh();
      return;
    }
    if (!canEditActiveProcess) return;
    const suggestedKeys = automaticRefreshKeys();
    if (suggestedKeys.size === 0) {
      emitSuccessFeedback('No hay sugeridos automáticos para recargar en esta sección.');
      return;
    }
    const cleanFields = (fields: Record<string, string>, overrideKeys: Set<string>) => {
      const nextFields = { ...fields };
      const nextOverrides = new Set(overrideKeys);
      const corrections: Record<string, string> = {};
      suggestedKeys.forEach((key) => {
        const last = correctionHistory(fields, key)[0];
        if (last && !last.reversed && overrideKeys.has(key) && parseControlNumber(fields[key]) === last.after) {
          corrections[key] = fields[key];
          return;
        }
        delete nextFields[key];
        nextOverrides.delete(key);
      });
      return {
        fields: {
          ...nextFields,
          ...automaticFieldValues,
          ...automaticTableValues,
          ...corrections,
          [MANUAL_OVERRIDE_KEYS_FIELD]: serializeManualOverrideKeys(nextOverrides),
        },
        overrideKeys: nextOverrides,
      };
    };
    setDraftFields(Object.fromEntries(Object.entries(edits).filter(([key]) => !suggestedKeys.has(key))));
    setDraftManualOverrideKeys(new Set([...overrideEdits].filter(key => !suggestedKeys.has(key))));
    const now = new Date().toISOString();
    setState((prev) => {
      const base = safeState(prev);
      const existing = getRecord(base.records, selectedProcess, year, month);
      const existingOverrides = parseManualOverrideKeys(existing?.fields);
      const cleanedExisting = cleanFields(existing?.fields || {}, existingOverrides);
      const nextRecord: ProcessRecord = {
        id: existing?.id || createId(),
        process: selectedProcess,
        year,
        month,
        status: existing?.status || draftStatus,
        reviewed: existing?.reviewed ?? draftReviewed,
        fields: cleanedExisting.fields,
        checklist: mergeChecklist(existing?.checklist, checkEdits),
        attachments: mergeAttachmentsByField(existing?.attachments, draftAttachments),
        participantProgress: existing?.participantProgress || {},
        updatedAt: now,
        updatedBy: currentUser?.id || '',
        updatedByName: currentUser?.name || currentUser?.email || '',
      };
      const key = getRecordKey(selectedProcess, year, month);
      return {
        ...base,
        records: [
          ...base.records.filter((record) => getRecordKey(record.process, record.year, record.month) !== key),
          stampProcess(existing, nextRecord),
        ],
      };
    });
    confirmSave('Sugeridos recargados y guardados desde Inventario, Albaranes y movimientos.');
  };

  const toggleNoteAssignee = (userId: string) => {
    setNoteAssigneeIds((prev) => (
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    ));
  };

  const createOperationalNoteTask = async () => {
    if (!currentUser || creatingNoteTask) return;
    if (noteAssigneeIds.length === 0) {
      alert('Elige al menos una persona para asignarle la nota.');
      return;
    }
    const trimmedNote = noteText.trim();
    if (!trimmedNote) {
      alert('Escribe una nota cortita para que la persona sepa qué revisar.');
      return;
    }

    setCreatingNoteTask(true);
    try {
      const absoluteUrl = typeof window !== 'undefined'
        ? `${window.location.origin}${noteTargetUrl}`
        : noteTargetUrl;
      await createTodo({
        title: `Revisar control operativo: ${activeDefinition.title}`,
        description: [
          trimmedNote,
          '',
          `Tarjeta: ${activeDefinition.title}`,
          `Periodo: ${monthLabel} ${year}`,
          `Abrir tarjeta: ${absoluteUrl}`,
        ].join('\n'),
        assignedTo: noteAssigneeIds,
        dueDateKey: new Date().toISOString().split('T')[0],
        attachments: [],
        tags: [
          'control operativo',
          makeOperationalControlTag(selectedProcess, year, month),
        ],
      });
      setNoteText('');
      setNoteAssigneeIds([]);
      emitSuccessFeedback('Nota enviada como tarea y notificación.');
    } catch (error) {
      console.error('Error creating operational note task:', error);
      alert('No se pudo crear la tarea de control operativo.');
    } finally {
      setCreatingNoteTask(false);
    }
  };

  const customReport = React.useRef<CustomReport>(null);

  const tableLines = (table: TableDefinition) => {
    const generated = automaticTableRows.get(table.id) || [];
    const extras = parseExtraRows(draftFields[tableRowsKey(table.id)]).filter(row => !generated.includes(row));
    return [...(generated.length ? generated : AUTOMATIC_DATA_TABLE_IDS.has(table.id) ? [] : table.rows), ...extras];
  };

  const reportTables = (fields: Record<string, string>, checks: Record<string, boolean>) => {
    const tables: ReportTable[] = [];
    if (activeDefinition.fields?.length) {
      tables.push(reportFields('Campos de control', activeDefinition.fields.map(field => [field.label, fields[field.id]])));
    }
    if (activeDefinition.checklist?.length) {
      tables.push(reportFields('Checklist final', activeDefinition.checklist.map(item => [item, checks[item] ? 'Marcado' : 'Sin marcar'])));
    }
    if (selectedProcess === 'entradas_canet' && traceabilityEntradasMonth.length) {
      tables.push({
        title: 'Recepciones del dossier', columns: ['Producto', 'Lote', 'Fecha', 'Proveedor', 'Albarán', 'Factura Solaris', 'Cant. albarán', 'Recibida', 'Estado', 'Documentos'],
        rows: traceabilityEntradasMonth.map(({ lot, entry, productCode, supplier, supplierProduct, files }) => [
          productCode || lot.productName, lot.lotNumber, entry.deliveryDate, supplier?.name, entry.albaranNumber,
          entry.solarisInvoiceNumber, [entry.deliveryNoteQuantity, supplierProduct?.unit].filter(Boolean).join(' '), entry.quantity,
          entry.quantityMatchesInvoice === 'no' || String(entry.quantityDifference || '').trim() ? 'A corregir' : lot.status || 'abierto', files,
        ].map(value => String(value ?? ''))),
      });
    }
    for (const table of activeDefinition.tables || []) {
      const lines = tableLines(table);
      const matrix = isStatusMatrix(table.columns);
      const columns = matrix ? ['Control', 'Estado'] : ['Línea', ...table.columns];
      const rows = lines.map(row => {
        const value = (column: string) => fields[fieldKey(table.id, row, column)] || '';
        if (matrix) return [row, value('estado')];
        const quantity = (name: string) => parseControlNumber(value(table.columns.find(col => normalize(col).includes(name)) || ''));
        const zoho = quantity('zoho');
        const lunaris = quantity('lunaris');
        return [row, ...table.columns.map(column => {
          const raw = value(column);
          if (table.id === 'stock') {
            const balance = automaticTableValues[fieldKey('stock', row, 'Stock Lunaris')];
            if (balance !== undefined && column === 'Stock Lunaris') return balance;
            if (column === 'Diferencia') {
              return stockDifferences(balance ?? value('Stock Lunaris'), value('Stock Zoho'), value('Stock físico'))
                .map(item => item.label + ' ' + item.text).join(' · ');
            }
          }
          if (isAssemblyDamageColumn(table.id, column)) {
            const product = value(table.id === 'ensamblajes' ? 'Producto ensamblado' : 'Producto');
            const vials = damageVialsFromCell(raw);
            const boxes = vials == null ? '' : damageBoxEquivalent(vials, boxFactor(product));
            if (boxes) return formatControlQuantity(vials) + (vials === 1 ? ' vial = ' : ' viales = ') + boxes;
          }
          if (raw === 'Otro') return value(column + '.otro') || raw;
          if (!raw && column !== RECEIPT_DIFFERENCE && normalize(column).includes('diferencia') && !normalize(column).includes('motivo')
            && zoho !== null && lunaris !== null) return String(zoho - lunaris);
          return raw;
        })];
      }).filter(row => row.slice(1).some(Boolean));
      if (rows.length) tables.push({ title: table.title, columns, rows });
      else tables.push(reportFields(table.title, [['Registros', 'Sin datos registrados']]));
      if (table.id === 'entradas') {
        const totals = buildEntradasSummary(table, lines, fields);
        tables.push(reportFields('Totales de compras', [['Compras Zoho', totals.totalCompras], ['Ingresos Lunaris', totals.ingresadas],
          ['No ingresaron', totals.noIngresadas], ['Pendientes', totals.pendientes]]));
      }
    }
    if (selectedProcess === 'ensamblajes') {
      const events = albaranDamageEvents.filter(e => isoDateInMonth(e.createdAt, year, month));
      if (events.length) tables.push({ title: 'Detalle del historial de dañados', columns: ['Producto', 'Lote', 'Fecha', 'Origen', 'Unidades', 'Cajas equivalentes', 'Comentario', 'Registrado por'],
        rows: events.map(e => [e.product, e.lot, formatDateTime(e.createdAt), e.kind === 'envio' ? 'Envío' : 'Producción',
          String(e.quantity), damageBoxEquivalent(e.quantity, boxFactor(e.product)), e.comment, e.createdBy]) });
    }
    if (selectedProcess === 'inventario_stock') {
      const differences = stockSummaryRows.flatMap(row => {
        const key = fieldKey('stock', [row.product, row.lot, row.warehouse].join(' · '), 'Stock Lunaris');
        return fields[key] !== String(row.stock) ? [[row.product, row.lot, row.warehouse, fields[key], String(row.stock)]] : [];
      });
      if (differences.length) tables.push({ title: 'Cifras manuales distintas del saldo sugerido',
        columns: ['Producto', 'Lote', 'Bodega', 'Manual', 'Sugerido al generar'], rows: differences });
    }
    const history = Object.keys(fields).filter(key => key.startsWith(CORRECTION_PREFIX))
      .flatMap(key => correctionHistory(fields, key.slice(CORRECTION_PREFIX.length)));
    if (history.length) tables.push({
      title: 'Historial de correcciones desde Comparativa',
      columns: ['Lote y concepto', 'Antes', 'Después', 'Origen', 'Responsable', 'Fecha', 'Motivo'],
      rows: history.map(item => [item.description, String(item.before), String(item.after), item.source, item.author, formatDateTime(item.at), item.note]),
    });
    if (isService) {
      if (incidents.length) tables.push({ title: 'Incidencias frecuentes', columns: ['Desde', 'Incidencia', 'Producto', 'Lote', 'Estado', 'Propuesta', 'Revisión'],
        rows: incidents.map(item => [String(item.opened).replace(/(....)(..)/, '$2/$1'), item.description, item.product, item.lot,
          item.solved ? 'Solucionada' : 'Sin solucionar', item.proposal, !item.proposal ? '' : item.needsReview ? 'Pendiente' : 'Revisada']) });
      else tables.push(reportFields('Atención al cliente', [['Incidencias', 'Sin incidencias registradas']]));
      const notes = ['service.Itzi.followup', 'service.Esteban.followup', 'serviceAction', 'serviceLearning'].map(k => fields[k]).filter(Boolean);
      if (notes.length) tables.push(reportFields('Notas anteriores', notes.map(note => ['Nota', note])));
    }
    if (hasCustomPanel) tables.push(...(customReport.current?.tables || []));
    if (isFinal && recordsToCorrect.length) tables.push(reportFields('Pendiente para cierre común',
      recordsToCorrect.map(record => [PROCESS_DEFINITIONS[record.process].title, STATUS_META[record.status].label])));
    if (fields.observaciones) tables.push(reportFields('Observaciones', [['Notas', fields.observaciones]]));
    const previousFiles = Object.entries(draftAttachments).flatMap(([label, files]) => files.map(file => [label, file.name]));
    if (previousFiles.length) tables.push(reportFields('Archivos anteriores disponibles en la tarjeta', previousFiles));
    return tables;
  };


  const saveProcess = (markReviewed = false, requestedReport = false) => {
    if (!canEditActiveProcess) return;
    if (isService && incidents.some(item => !item.description.trim())) {
      window.alert('Escribe una descripción para cada incidencia o quita las fichas vacías antes de guardar.');
      return;
    }
    const reportUnavailable = reportBlock || (hasCustomPanel && (!customReport.current || customReport.current.unavailable)
      ? 'Espera a que se carguen los datos de la tarjeta y vuelve a generar el informe.' : '');
    if (requestedReport && reportUnavailable) {
      window.alert(reportUnavailable);
      return;
    }
    const generate = !reportUnavailable && (requestedReport || (markReviewed && !isFinal));
    const nextReviewed = markReviewed || draftReviewed;
    const nextStatus: StatusKey = markReviewed && draftStatus === 'pendiente' ? 'correcto' : draftStatus;
    const now = new Date().toISOString();
    const participantLabel = responsibleLabelFor(activeDefinition, currentUserName)
      || currentUser?.name || currentUser?.email || 'Usuario';
    const participantKey = progressKey(participantLabel);
    setState((prev) => {
      const base = safeState(prev);
      const existing = getRecord(base.records, selectedProcess, year, month);
      const previousProgress = mergeParticipantProgress(activeDefinition, existing?.participantProgress);
      const participantProgress: Record<string, ParticipantProgress> = {
        ...previousProgress,
        [participantKey]: {
          ...previousProgress[participantKey],
          label: participantLabel,
          savedAt: now,
          savedBy: currentUser?.id || '',
          savedByName: currentUser?.name || currentUser?.email || '',
          ...(markReviewed
            ? {
                reviewedAt: now,
                reviewedBy: currentUser?.id || '',
                reviewedByName: currentUser?.name || currentUser?.email || '',
              }
          : {}),
        },
      };
      const automaticKeys = automaticRefreshKeys();
      for (const table of activeDefinition.tables || []) automaticKeys.delete(tableRowsKey(table.id));
      const persistedOverrideKeys = new Set([...parseManualOverrideKeys(existing?.fields), ...overrideEdits]);
      const enteredFields = { ...existing?.fields, ...edits };
      // Store suggestions from this card only. Other tables would contaminate the monthly review.
      const nextFields = hasCustomPanel ? enteredFields : {
        ...Object.fromEntries(Object.entries(automaticFieldValues).filter(([id]) => activeDefinition.fields?.some(field => field.id === id))),
        ...Object.fromEntries(Object.entries(automaticTableValues).filter(([id]) => activeDefinition.tables?.some(table => id.startsWith(table.id + '.')))),
        ...Object.fromEntries(Object.entries(enteredFields).filter(([key]) => !automaticKeys.has(key) || persistedOverrideKeys.has(key))),
        [MANUAL_OVERRIDE_KEYS_FIELD]: serializeManualOverrideKeys(persistedOverrideKeys),
      };
      const nextRecord: ProcessRecord = {
        id: existing?.id || createId(),
        process: selectedProcess,
        year,
        month,
        status: nextStatus,
        reviewed: nextReviewed,
        fields: nextFields,
        checklist: mergeChecklist(existing?.checklist, checkEdits),
        attachments: mergeAttachmentsByField(existing?.attachments, draftAttachments),
        participantProgress,
        updatedAt: now,
        updatedBy: currentUser?.id || '',
        updatedByName: currentUser?.name || currentUser?.email || '',
      };
      const key = getRecordKey(selectedProcess, year, month);
      let reports = base.reports;
      if (generate) {
        const part: ReportPart = {
          process: selectedProcess, title: activeDefinition.index + '. ' + activeDefinition.title,
          author: nextRecord.updatedByName, responsible: activeDefinition.responsible, generatedAt: now,
          status: 'Revisión · ' + STATUS_META[effectiveProcessStatus(nextRecord, activeDefinition)].label,
          reviewers: Object.values(participantProgress).filter(p => p.reviewedAt).map(p => p.reviewedByName || p.label),
          tables: reportTables(nextFields, nextRecord.checklist),
        };
        const parts = isFinal ? [part, ...includedReports.flatMap(r => r.parts)] : [part];
        reports = mergeReports(reports, [{ year, month, process: selectedProcess, generatedAt: now, parts }]);
      }
      return {
        ...base,
        reports,
        records: [
          ...base.records.filter((record) => getRecordKey(record.process, record.year, record.month) !== key),
          stampProcess(existing, nextRecord),
        ],
      };
    });
    discardTypingCopy();
    clearDraft();
    if (generate) confirmSave(isFinal ? 'Informe final guardado en Informes.' : 'Informe guardado en Cierre común.');
    else if (markReviewed) confirmSave(reportsEnabled && !isFinal ? 'Revisión guardada. Falta generar el informe.' : 'Sección marcada como revisada.');
    else confirmSave('Sección guardada correctamente.');
  };

  const unreviewProcess = () => {
    if (!canEditActiveProcess) return;
    const now = new Date().toISOString();
    const nextStatus: StatusKey = draftStatus === 'correcto' ? 'revision' : draftStatus;
    setState((prev) => {
      const base = safeState(prev);
      const existing = getRecord(base.records, selectedProcess, year, month);
      const participantProgress = Object.fromEntries(
        Object.entries(existing?.participantProgress || {}).map(([key, progress]) => {
          const { reviewedAt, reviewedBy, reviewedByName, ...rest } = progress;
          return [key, reviewedAt ? { ...rest, reviewRemovedAt: now } : rest];
        }),
      );
      const nextRecord: ProcessRecord = {
        id: existing?.id || createId(),
        process: selectedProcess,
        year,
        month,
        status: nextStatus,
        reviewed: false,
        fields: existing?.fields || draftFields,
        checklist: existing?.checklist || draftChecklist,
        attachments: existing?.attachments || draftAttachments,
        participantProgress,
        updatedAt: now,
        updatedBy: currentUser?.id || '',
        updatedByName: currentUser?.name || currentUser?.email || '',
      };
      const key = getRecordKey(selectedProcess, year, month);
      return {
        ...base,
        records: [
          ...base.records.filter((record) => getRecordKey(record.process, record.year, record.month) !== key),
          stampProcess(existing, nextRecord),
        ],
      };
    });
    setDraftStatus(undefined);
    confirmSave('Se quitó el completado/revisado de esta sección.');
  };

  const closeMonth = () => {
    if (isMonthClosed || closeBlock) return;
    const confirmed = window.confirm(`¿Cerrar ${monthLabel} de ${year}? Se guardará una foto de cierre del mes.`);
    if (!confirmed) return;
    const now = new Date().toISOString();
    setState((prev) => {
      const base = safeState(prev);
      const existing = getMonthClosure(base.monthClosures, year, month);
      const recordsSnapshot = PROCESS_ORDER
        .map((process) => getRecord(base.records, process, year, month))
        .filter(Boolean) as ProcessRecord[];
      const snapshotStatusCounts = PROCESS_ORDER.reduce<Record<StatusKey, number>>(
        (acc, process) => {
          const record = getRecord(base.records, process, year, month);
          const definition = PROCESS_DEFINITIONS[process];
          acc[effectiveProcessStatus(record, definition)] += 1;
          return acc;
        },
        { pendiente: 0, correcto: 0, revision: 0, critica: 0 },
      );
      const snapshotMissingAttachments = reportsEnabled ? 0 : PROCESS_ORDER.reduce((total, process) => {
        const record = getRecord(base.records, process, year, month);
        const definition = PROCESS_DEFINITIONS[process];
        return total + definition.attachments.filter((item) => (record?.attachments?.[item] || []).length === 0).length;
      }, 0);
      const archiveId = existing?.archiveId || createId();
      const archive: OperationalMonthArchive = {
        id: archiveId,
        year,
        month,
        monthLabel,
        closedAt: now,
        closedBy: currentUser?.id || '',
        closedByName: currentUser?.name || currentUser?.email || '',
        records: recordsSnapshot,
        statusCounts: snapshotStatusCounts,
        missingAttachments: snapshotMissingAttachments,
        openIncidentCount: recordsSnapshot.filter((record) => record.status === 'critica').length,
      };
      const closure: MonthClosure = {
        id: existing?.id || createId(),
        year,
        month,
        closed: true,
        closedAt: now,
        closedBy: currentUser?.id || '',
        closedByName: currentUser?.name || currentUser?.email || '',
        archiveId,
      };
      return {
        ...base,
        monthClosures: [...base.monthClosures.filter((item) => !(item.year === year && item.month === month)), closure],
        operationalClosures: [
          ...(base.operationalClosures || []).filter((item) => !(item.year === year && item.month === month)),
          archive,
        ].sort((a, b) => (a.year === b.year ? b.month - a.month : b.year - a.year)),
      };
    });
    confirmSave('Cierre operativo guardado. Se ha archivado la copia del mes.');
  };

  const reopenMonth = () => {
    if (!isAdmin || !isMonthClosed) return;
    const confirmed = window.confirm(`¿Reabrir ${monthLabel} de ${year}? Se permitirá editar otra vez.`);
    if (!confirmed) return;
    setState((prev) => {
      const base = safeState(prev);
      const existing = getMonthClosure(base.monthClosures, year, month);
      const closure: MonthClosure = {
        ...(existing || { id: createId(), year, month }),
        closed: false,
        reopenedAt: new Date().toISOString(),
        reopenedBy: currentUser?.id || '',
        reopenedByName: currentUser?.name || '',
      };
      return {
        ...base,
        monthClosures: [...base.monthClosures.filter((item) => !(item.year === year && item.month === month)), closure],
      };
    });
    confirmSave('Mes reabierto correctamente.');
  };

  const loadHistorySnapshots = async () => {
    if (!isAdmin) return;
    setHistoryLoading(true);
    setHistoryError('');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const prefix = historySlotPrefix(CONTROL_KEY);
      const [recent, backup] = await Promise.all([
        supabase.from('shared_json_state').select('key,payload').like('key', prefix + '%')
          .order('updated_at', { ascending: false }).limit(8).abortSignal(controller.signal),
        supabase.from('shared_json_state').select('payload')
          .eq('key', 'shared_json_state_backup_non_empty:' + CONTROL_KEY).abortSignal(controller.signal).maybeSingle(),
      ]);
      let incomplete = !!recent.error || !!backup.error;
      const snapshots: OperationalHistorySnapshot[] = (recent.data || [])
        .filter(row => row.key.startsWith(prefix)).map(row => row.payload);
      const backupPayload = safeState(backup.data?.payload);
      if (snapshots.length < 8 && !controller.signal.aborted) {
        // Old clients wrote all 80 snapshots into one JSON object. Select only
        // the missing entries, without rewriting that historical document.
        const selection = Array.from({ length: 8 - snapshots.length }, (_, i) => 's' + i + ':payload->snapshots->' + i).join(',');
        const legacy = await supabase.from('shared_json_state').select(selection)
          .eq('key', sharedJsonHistoryKeyFor(CONTROL_KEY)).abortSignal(controller.signal).maybeSingle();
        if (legacy.error) incomplete = true;
        else {
          for (const entry of Object.values(legacy.data || {}) as unknown[]) {
            if (entry && typeof entry === 'object' && 'payload' in entry && isControlSnapshot(entry.payload)) {
              snapshots.push(entry as OperationalHistorySnapshot);
            }
          }
        }
      }
      if (incomplete || controller.signal.aborted) {
        setHistoryError('No se pudieron consultar todas las copias. Puedes reintentarlo sin recargar la página.');
        if (!snapshots.some(Boolean) && !backupPayload.records.length) return;
      }
      const backupUpdatedAt = [
        ...backupPayload.records.map((record) => record.updatedAt),
        ...backupPayload.monthClosures.map((closure) => closure.closedAt || closure.reopenedAt || ''),
        ...(backupPayload.operationalClosures || []).map((closure) => closure.closedAt),
      ]
        .map(timestampMs)
        .filter((value) => value > 0)
        .sort((a, b) => b - a)[0];
      const backupSnapshot: OperationalHistorySnapshot[] = backupPayload.records.length > 0
        ? [{
            id: 'backup_non_empty',
            savedAt: backupUpdatedAt ? new Date(backupUpdatedAt).toISOString() : new Date().toISOString(),
            source: 'backup_non_empty',
            updatedBy: null,
            payload: backupPayload,
          }]
        : [];
      const seenSignatures = new Set<string>();
      setHistorySnapshots(
        [...backupSnapshot, ...snapshots]
          .filter((snapshot) => snapshot?.payload && Array.isArray(snapshot.payload.records))
          .sort((a, b) => timestampMs(b.savedAt) - timestampMs(a.savedAt))
          .filter((snapshot) => {
            const signature = operationalSnapshotSignature(snapshot);
            if (seenSignatures.has(signature)) return false;
            seenSignatures.add(signature);
            return true;
          }),
      );
      setHistoryLoaded(true);
    } catch (error) {
      console.error('[operational_control] history load failed:', error);
      setHistoryError('No se pudo cargar el historial de seguridad.');
    } finally {
      window.clearTimeout(timeout);
      setHistoryLoading(false);
    }
  };

  const restoreHistorySnapshot = (snapshot: OperationalHistorySnapshot) => {
    if (!isAdmin || !snapshot?.payload) return;
    const stats = stateContentStats(snapshot.payload, year, month);
    if (!stats.useful) {
      window.alert('Esta copia no contiene campos, adjuntos, checks ni revisiones para restaurar.');
      return;
    }
    const confirmed = window.confirm(
      `¿Restaurar la copia del ${formatDateTime(snapshot.savedAt)}?\n\nSe fusionará con lo actual para recuperar datos sin borrar guardados recientes.`,
    );
    if (!confirmed) return;
    setState((prev) => restoreOperationalSnapshot(
      safeState(prev),
      safeState(snapshot.payload),
      currentUser?.name || currentUser?.email || 'Administración',
    ));
    confirmSave('Copia histórica restaurada. Revisa la información y guarda/recarga si hace falta.');
  };

  const recoverAttachmentsFromStorage = async () => {
    if (!canEditActiveProcess || recoveringAttachments) return;
    setRecoveringAttachments(true);
    try {
      const recovered: Record<string, Attachment[]> = {};
      const errors: string[] = [];

      for (const item of activeDefinition.attachments) {
        const folderPath = attachmentFolderPath(year, month, selectedProcess, item);
        const { data, error } = await supabase.storage
          .from('attachments')
          .list(folderPath, {
            limit: 100,
            sortBy: { column: 'created_at', order: 'desc' },
          });
        if (error) {
          errors.push(`${item}: ${error.message}`);
          continue;
        }
        const files = (data || [])
          .filter((file) => file.name && !file.name.startsWith('.'))
          .map((file) => {
            const path = `${folderPath}/${file.name}`;
            const { data: publicData } = supabase.storage.from('attachments').getPublicUrl(path);
            return {
              name: file.name.replace(/^[a-z0-9]+_\\d+\\./i, 'archivo.'),
              url: publicData.publicUrl,
              type: file.metadata?.mimetype || file.metadata?.mimeType || 'application/octet-stream',
              size: Number(file.metadata?.size || 0),
            };
          });
        if (files.length > 0) recovered[item] = files;
      }

      const recoveredCount = Object.values(recovered).reduce((total, files) => total + files.length, 0);
      if (recoveredCount === 0) {
        window.alert(errors.length > 0
          ? `No pude recuperar adjuntos. Detalle: ${errors.slice(0, 3).join(' | ')}`
          : 'No encontré adjuntos guardados en Storage para esta sección y mes.');
        return;
      }

      setDraftAttachments((prev) => mergeAttachmentsByField(prev, recovered));
      setDraftChecklist((prev) => {
        const next = { ...prev };
        Object.keys(recovered).forEach((item) => {
          next[item] = true;
        });
        return next;
      });
      emitSuccessFeedback(`Recuperé ${recoveredCount} adjunto(s). Revisa la sección y pulsa Guardar sección.`);
    } catch (error) {
      console.error('[operational_control] attachment recovery failed:', error);
      window.alert('No pude buscar adjuntos en Storage. Revisa conexión/permisos e inténtalo otra vez.');
    } finally {
      setRecoveringAttachments(false);
    }
  };

  const ActiveIcon = activeDefinition.icon;
  const activeDisplayStatus = effectiveProcessStatus(sharedRecord, activeDefinition);
  const activeStatusMeta = STATUS_META[activeDisplayStatus];
  const activeProgress = progressForLabels(sharedRecord, activeDefinition);
  const pendingReviews = localPending ? progressForLabels(currentRecord, activeDefinition)
    .filter((p, index) => p.reviewedAt && p.reviewedAt !== activeProgress[index].reviewedAt) : [];
  const activeReviewedCount = activeProgress.filter((item) => !!item.reviewedAt).length;
  const activeSavedCount = activeProgress.filter((item) => !!item.savedAt).length;
  const activeHasReview = !!sharedRecord?.reviewed || activeReviewedCount > 0;

  return (
    <main className="min-h-screen bg-[#f7f3ec] px-4 py-5 text-slate-900 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1760px] space-y-4">
        <section className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-[0.22em] text-teal-700">Centro de mando / Operación</p>
              <h1 className="mt-1 text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">Control Operativo Mensual Solaris</h1>
              <p className="mt-1 max-w-3xl text-sm font-semibold text-slate-600">
                Revisión mensual de Zoho, Lunaris y stock físico con informes por tarjeta y cierre común.
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">Mes</span>
                <select
                  value={month}
                  onChange={(event) => { if (canLeaveSection()) setMonth(Number(event.target.value)); }}
                  className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold capitalize"
                >
                  {MONTHS.map((item) => (
                    <option key={item.value} value={item.value}>{item.label}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">Año</span>
                <select
                  value={year}
                  onChange={(event) => { if (canLeaveSection()) setYear(Number(event.target.value)); }}
                  className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-bold"
                >
                  {[today.getFullYear() - 1, today.getFullYear(), today.getFullYear() + 1].map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </label>

              {!shared ? <span className="text-sm font-bold text-slate-500">Mes sin verificar</span> : isMonthClosed ? (
                <span className="inline-flex items-center gap-2 rounded-full bg-slate-900 px-3 py-2 text-xs font-black text-white">
                  <Lock size={14} />
                  Mes cerrado
                </span>
              ) : (
                <span className="rounded-full bg-emerald-100 px-3 py-2 text-xs font-black text-emerald-800">Mes editable</span>
              )}
            </div>
          </div>
          <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-bold ${localPending || persistence.syncError ? 'bg-amber-50 text-amber-900' : 'bg-teal-50 text-teal-900'}`}>
            <span role="status">
              {persistence.status === 'error' ? 'Guardado sin confirmar. El equipo aún puede ver la versión anterior.'
                : persistence.status === 'saving' ? 'Guardando… Las revisiones se cuentan al confirmarse.'
                : persistence.syncError ? 'Sin conexión con el control. Los datos pueden estar desactualizados.'
                : !shared ? 'Consultando el control del equipo…'
                : 'Revisiones confirmadas por el servidor'}
              {shared?.revision?.includes('T') && !Number.isNaN(Date.parse(shared.revision)) && ' · Último cambio compartido ' + new Date(shared.revision).toLocaleString('es-ES', {dateStyle:'short', timeStyle:'medium', timeZone:'Europe/Madrid'}) + ' (Madrid)'}
            </span>
            <button type="button" className="font-black underline" onClick={persistence.refresh}>Comprobar cambios</button>
          </div>
        </section>

        {isAdmin && (
          <section className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 shadow-sm">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <p className="text-xs font-black uppercase tracking-[0.16em] text-amber-700">Historial de seguridad</p>
                <p className="mt-1 text-sm font-semibold text-amber-900">
                  Consulta las últimas copias guardadas. Abrir el historial no cambia los datos del equipo.
                </p>
              </div>
              <button
                type="button"
                onClick={loadHistorySnapshots}
                disabled={historyLoading}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-white px-4 py-2 text-sm font-black text-amber-900 shadow-sm transition hover:bg-amber-100 disabled:cursor-wait disabled:opacity-60"
              >
                <RotateCcw size={17} />
                {historyLoading ? 'Cargando...' : 'Ver copias'}
              </button>
            </div>
            {historyError && <p className="mt-3 text-sm font-bold text-red-700">{historyError}</p>}
            {historyLoaded && !historyError && historySnapshots.length === 0 && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm font-bold text-amber-800">
                Todavía no hay copias históricas guardadas. Las próximas ediciones quedarán versionadas aquí.
              </p>
            )}
            {historySnapshots.length > 0 && (
              <div className="mt-3 grid gap-2 lg:grid-cols-2 xl:grid-cols-4">
                {historyCards.map(({snapshot, payload, currentMonthRecords, stats}) => {
                  const label = snapshot.source === 'backup_non_empty'
                    ? 'Última copia válida'
                    : snapshot.source === 'before_remote'
                      ? 'Antes de guardar'
                      : 'Después de guardar';
                  return (
                    <div key={snapshot.id} className="rounded-xl border border-amber-200 bg-white p-3">
                      <p className="text-xs font-black uppercase tracking-[0.12em] text-amber-700">{label}</p>
                      <p className="mt-1 text-sm font-black text-slate-950">{formatDateTime(snapshot.savedAt)}</p>
                      <p className="mt-1 text-xs font-semibold text-slate-500">
                        {currentMonthRecords.length} secciones de {monthLabel} {year} · {payload.records.length} registros totales
                      </p>
                      <p className={`mt-2 rounded-lg px-2 py-1 text-xs font-black ${stats.useful ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
                        {stats.fields} campos · {stats.attachments} adjuntos · {stats.checks} checks · {stats.progress} responsables
                      </p>
                      <button
                        type="button"
                        onClick={() => restoreHistorySnapshot(snapshot)}
                        disabled={!stats.useful || !shared || localPending || hasDraft || hasTypingCopy || !!persistence.syncError}
                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-black text-white transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700"
                      >
                        <RotateCcw size={14} />
                        {stats.useful ? 'Restaurar copia' : 'Copia vacía'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 min-[1800px]:grid-cols-10">
          {PROCESS_ORDER.map((process) => {
            const definition = PROCESS_DEFINITIONS[process];
            const record = getRecord(sharedRecords, process, year, month);
            const status = effectiveProcessStatus(record, definition);
            const meta = STATUS_META[status];
            const Icon = definition.icon;
            const canEdit = canUserEditProcess(definition, currentUserName, isAdmin);
            const progress = progressForLabels(record, definition);
            const reviewedCount = progress.filter((item) => !!item.reviewedAt).length;
            return (
              <button
                key={process}
                onClick={() => selectSection(process)}
                className={`rounded-xl border bg-white p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${
                  selectedProcess === process ? `${definition.color.border} ${definition.color.soft}` : meta.border
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span className={`rounded-full p-2 text-white ${meta.dot}`}>
                    <ProcessStatusIcon status={status} />
                  </span>
                  <Icon size={19} className={definition.color.text} />
                </div>
                <p className="mt-3 text-xs font-black uppercase tracking-[0.12em] text-slate-500">
                  {definition.index}. {definition.shortTitle}
                </p>
                <p className="mt-1 min-h-[2rem] text-sm font-black leading-tight text-slate-950">{definition.title}</p>
                <p className="mt-1 text-xs font-semibold text-slate-500">{definition.responsible}</p>
                <span className={`mt-3 inline-flex rounded-full px-2 py-1 text-[11px] font-black uppercase ${meta.badge}`}>{shared ? meta.label : 'Sin verificar'}</span>
                <p className="mt-2 text-[11px] font-black text-slate-500">
                  Revisado: {shared ? reviewedCount : '—'}/{progress.length}
                </p>
                <p className="mt-2 text-[11px] font-semibold text-slate-500">{shared ? formatDateTime(record?.updatedAt) : 'Esperando datos'}</p>
                {!canEdit && <p className="mt-1 text-[11px] font-bold text-slate-400">Solo lectura para tu usuario</p>}
              </button>
            );
          })}
        </section>

        <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
          <div className="min-w-0 space-y-4">
            <section
              id="operational-control-active-card"
              className={`rounded-xl border bg-white shadow-sm transition ${activeDefinition.color.border} ${focusActiveCard ? 'ring-4 ring-red-300 ring-offset-2' : ''}`}
            >
              <div className={`border-b px-4 py-3 ${activeDefinition.color.border} ${activeDefinition.color.soft}`}>
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex items-start gap-3">
                    <div className={`rounded-xl border bg-white p-3 ${activeDefinition.color.border} ${activeDefinition.color.text}`}>
                      <ActiveIcon size={28} />
                    </div>
                    <div>
                      <p className={`text-xs font-black uppercase tracking-[0.18em] ${activeDefinition.color.text}`}>
                        {activeDefinition.index}. {activeDefinition.title}
                      </p>
                      <h2 className="mt-1 text-2xl font-black text-slate-950">{monthLabel} {year}</h2>
                      <p className="mt-1 max-w-3xl text-sm font-semibold text-slate-600">{activeDefinition.summary}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-3 py-1.5 text-xs font-black uppercase ${activeStatusMeta.badge}`}>{shared ? activeStatusMeta.label : 'Sin verificar'}</span>
                    {!hasCustomPanel && <button
                      type="button"
                      onClick={reloadSuggestedValues}
                      disabled={selectedProcess === 'inventario_stock' ? stockLoading : !canEditActiveProcess || (Object.keys(automaticFieldValues).length === 0 && Object.keys(automaticTableValues).length === 0)}
                      className="inline-flex items-center gap-2 rounded-xl border border-teal-200 bg-white px-4 py-2 text-sm font-black text-teal-800 transition hover:bg-teal-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw size={17} />
                      Recargar sugeridos
                    </button>}
                    <button
                      type="button"
                      onClick={() => saveProcess(false)}
                      disabled={!canEditActiveProcess}
                      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-black text-white shadow-sm transition disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 ${activeDefinition.color.button}`}
                    >
                      <Save size={17} />
                      Guardar sección
                    </button>
                    <button
                      type="button"
                      onClick={() => saveProcess(true)}
                      disabled={!canEditActiveProcess}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Check size={17} />
                      Marcar revisado
                    </button>
                    {activeHasReview && (
                      <button
                        type="button"
                        onClick={unreviewProcess}
                        disabled={!canEditActiveProcess}
                        className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-white px-4 py-2 text-sm font-black text-amber-800 transition hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <RotateCcw size={17} />
                        Quitar completado
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-3 grid gap-2 text-xs font-bold text-slate-600 sm:grid-cols-2 lg:grid-cols-4">
                  <p>Responsable: <span className="text-slate-950">{activeDefinition.responsible}</span></p>
                  {activeDefinition.warehouse && <p>Bodega: <span className="text-slate-950">{activeDefinition.warehouse}</span></p>}
                  {activeDefinition.accounting && <p>Contabilidad: <span className="text-slate-950">{activeDefinition.accounting}</span></p>}
                  <p>Guardado/revisión: <span className="text-slate-950">{shared ? activeSavedCount : '—'}/{activeProgress.length} · {shared ? activeReviewedCount : '—'}/{activeProgress.length}</span></p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {activeProgress.map((item) => {
                    const tone = item.reviewedAt
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : item.savedAt
                        ? 'border-amber-200 bg-amber-50 text-amber-800'
                        : 'border-slate-200 bg-white text-slate-500';
                    const label = !shared ? 'Sin verificar' : item.reviewedAt ? 'Revisado' : item.savedAt ? 'Guardado' : 'Falta';
                    return (
                      <span key={progressKey(item.label)} className={`rounded-full border px-3 py-1 text-xs font-black ${tone}`}>
                        {item.label}: {label}
                      </span>
                    );
                  })}
                </div>
                <div className="mt-3">
                  {hasTypingCopy && (
                    <div className="mb-2 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-sm font-bold text-amber-950">
                      <span>Hay un borrador sin compartir de esta tarjeta en tu pestaña. Revísalo antes de guardar.</span>
                      <button type="button" className="underline" onClick={recoverTypingCopy}>Recuperar borrador</button>
                      <button type="button" className="underline" onClick={() => {
                        if (window.confirm('¿Descartar este borrador? Se conservará lo guardado por el equipo.')) discardTypingCopy();
                      }}>Descartar borrador</button>
                    </div>
                  )}
                  {typingCopy?.failed && hasDraft && <p role="alert">No se pudo copiar el borrador. Mantén abierta esta pestaña.</p>}
                  {pendingReviews.map(p => (
                    <p key={p.label} role="status" className="mb-2 rounded-lg bg-amber-50 p-2 text-sm font-bold text-amber-900">
                      Revisión de {p.label} pendiente de confirmación
                    </p>
                  ))}
                  {hasDraft && <p className="rounded-lg bg-amber-50 p-2 text-sm font-bold text-amber-900">Cambios sin guardar. Pulsa «Guardar sección» antes de cambiar de sección o mes.</p>}
                  {((!hasDraft && !hasTypingCopy) || localPending || persistence.syncError) &&
                    <SharedSaveStatus persistence={persistence} idleMessage="Pulsa «Guardar sección» para compartir tus cambios con el equipo." />}
                </div>
                {activeProgress.length > 1 && activeReviewedCount === activeProgress.length && (
                  <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-black text-emerald-800">
                    Todos los responsables marcaron esta sección como revisada.
                  </div>
                )}
                {isMonthClosed && (
                  <div className="mt-3 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-700">
                    Este mes está cerrado como referencia de cierre. Puedes guardar correcciones si hace falta; administración puede reabrirlo para cambiar el estado del cierre.
                  </div>
                )}
                {!isMonthClosed && (
                  <section className="mt-3 rounded-xl border border-red-200 bg-white/90 p-3 shadow-sm">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0">
                        <p className="inline-flex items-center gap-2 text-xs font-black uppercase tracking-[0.16em] text-red-700">
                          <AtSign size={14} />
                          Dejar nota y asignar revisión
                        </p>
                        <p className="mt-1 text-xs font-semibold text-slate-500">
                          Crea una tarea automática para que la persona abra esta tarjeta, revise y guarde su parte.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={createOperationalNoteTask}
                        disabled={creatingNoteTask || noteAssigneeIds.length === 0 || !noteText.trim()}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-black text-white shadow-sm transition hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700"
                      >
                        <Send size={16} />
                        {creatingNoteTask ? 'Enviando...' : 'Enviar tarea'}
                      </button>
                    </div>
                    <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(260px,380px)]">
                      <textarea
                        value={noteText}
                        onChange={(event) => setNoteText(event.target.value)}
                        rows={3}
                        placeholder="Ej. @Anabella revisa esta diferencia de stock y guarda la sección cuando esté corregida."
                        className="w-full rounded-xl border border-red-100 bg-red-50/40 px-3 py-2 text-sm font-semibold text-slate-800 outline-none focus:border-red-400 focus:ring-4 focus:ring-red-100"
                      />
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-2">
                        <p className="mb-2 text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Personas sugeridas</p>
                        <div className="flex flex-wrap gap-2">
                          {suggestedNoteUsers.map((user) => {
                            const selected = noteAssigneeIds.includes(user.id);
                            return (
                              <button
                                key={user.id}
                                type="button"
                                onClick={() => toggleNoteAssignee(user.id)}
                                className={`rounded-full border px-3 py-1.5 text-xs font-black transition ${
                                  selected
                                    ? 'border-red-500 bg-red-600 text-white'
                                    : 'border-slate-200 bg-white text-slate-700 hover:border-red-300'
                                }`}
                              >
                                @{user.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </section>
                )}
              </div>

              <div className="space-y-4 p-4">
                <section className="grid gap-3 md:grid-cols-4">
                  {(['correcto', 'revision', 'critica', 'pendiente'] as StatusKey[]).map((status) => {
                    const meta = STATUS_META[status];
                    return (
                      <button
                        key={status}
                        type="button"
                        onClick={() => canEditActiveProcess && setDraftStatus(status)}
                        disabled={!canEditActiveProcess}
                        className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                          draftStatus === status ? `${meta.border} bg-white shadow-sm ring-2 ring-slate-100` : 'border-slate-200 bg-slate-50'
                        }`}
                      >
                        <span className="text-sm font-black text-slate-800">{meta.short}</span>
                        <span className={`h-3 w-3 rounded-full ${meta.dot}`} />
                      </button>
                    );
                  })}
                </section>

                {activeDefinition.checklist && (
                  <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="mb-3 flex items-center gap-2">
                      <ClipboardCheck size={18} className="text-slate-700" />
                      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">Checklist final</h3>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                      {activeDefinition.checklist.map((item) => (
                        <label key={item} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-700">
                          <input
                            type="checkbox"
                            checked={!!draftChecklist[item]}
                            onChange={(event) => setChecklistValue(item, event.target.checked)}
                            disabled={!canEditActiveProcess}
                            className="h-4 w-4 rounded border-slate-300 text-teal-700"
                          />
                          {item}
                        </label>
                      ))}
                    </div>
                  </section>
                )}

                {selectedProcess === 'entradas_canet' && (
                  <section className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <h3 className="text-sm font-black uppercase tracking-[0.16em] text-emerald-800">Recepciones leídas del dossier</h3>
                        <p className="mt-1 text-xs font-semibold text-emerald-900/70">
                          Estas líneas vienen de Dossier trazabilidad por fecha de entrada. Sirven como base automática de Entradas del mes.
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-emerald-800">{traceabilityEntradasMonth.length} entrada(s)</span>
                        {traceabilityEntradasWithDifferences.length > 0 && (
                          <span className="rounded-full bg-red-100 px-3 py-1 text-xs font-black text-red-700">{traceabilityEntradasWithDifferences.length} con diferencia</span>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 max-h-[330px] overflow-y-auto rounded-xl border border-emerald-100 bg-white">
                      <table className="w-full min-w-[900px] text-left text-xs">
                        <thead className="sticky top-0 bg-white text-[11px] font-black uppercase tracking-widest text-slate-500">
                          <tr>
                            <th className="px-3 py-2">Fecha</th>
                            <th className="px-3 py-2">Producto</th>
                            <th className="px-3 py-2">Lote</th>
                            <th className="px-3 py-2">Proveedor</th>
                            <th className="px-3 py-2">Albarán</th>
                            <th className="px-3 py-2">Factura Solaris</th>
                            <th className="px-3 py-2">Cant. albarán</th>
                            <th className="px-3 py-2">Cant. recibida</th>
                            <th className="px-3 py-2">Estado</th>
                            <th className="px-3 py-2">Docs</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {traceabilityEntradasMonth.map(({ lot, entry, supplier, supplierProduct, productCode, files }) => {
                            const hasDifference = entry.quantityMatchesInvoice === 'no' || !!String(entry.quantityDifference || '').trim();
                            return (
                              <tr key={`${lot.id}-${entry.id}`} className={hasDifference ? 'bg-red-50/70' : 'bg-white'}>
                                <td className="px-3 py-2 font-semibold text-slate-600">{entry.deliveryDate || '-'}</td>
                                <td className="px-3 py-2 font-black text-slate-900">{productCode || lot.productName}</td>
                                <td className="px-3 py-2 font-black text-slate-900">{lot.lotNumber}</td>
                                <td className="px-3 py-2 font-semibold text-slate-600">{supplier?.name || '-'}</td>
                                <td className="px-3 py-2 font-semibold text-slate-600">{entry.albaranNumber || '-'}</td>
                                <td className="px-3 py-2 font-semibold text-slate-600">{entry.solarisInvoiceNumber || '-'}</td>
                                <td className="px-3 py-2 font-semibold text-slate-600">{entry.deliveryNoteQuantity || '-'} {supplierProduct?.unit || ''}</td>
                                <td className="px-3 py-2 font-semibold text-slate-600">{entry.quantity || '-'}</td>
                                <td className="px-3 py-2">
                                  <span className={`rounded-full px-2 py-1 font-black ${hasDifference ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-800'}`}>
                                    {hasDifference ? 'A corregir' : lot.status || 'abierto'}
                                  </span>
                                </td>
                                <td className="px-3 py-2 font-black text-slate-600">{files}</td>
                              </tr>
                            );
                          })}
                          {traceabilityEntradasMonth.length === 0 && (
                            <tr>
                              <td colSpan={10} className="px-3 py-8 text-center text-sm font-bold text-slate-400">
                                No hay recepciones del dossier para este mes.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {selectedProcess === 'cierre_comun' && (
                  <section className="rounded-xl border border-cyan-200 bg-cyan-50 p-3 text-sm font-bold text-cyan-950">
                    <button type="button" className="font-black underline" onClick={() => selectSection('atencion_cliente')}>
                      9. Atención al cliente
                    </button>
                    <p className="mt-1">Sin solucionar · {incidents.filter(item => !item.solved).length} · Propuestas por revisar · {incidents.filter(item => item.needsReview).length}</p>
                    {incidents.filter(item => !item.solved || item.needsReview).map(item => (
                      <div key={item.id} className="mt-2 space-y-1 rounded-lg bg-white p-3 break-words">
                        <p className="text-xs text-cyan-800">{[
                          item.solved ? 'Solucionada' : 'Sin solucionar',
                          PRODUCT_OPTIONS.find(product => product.code === item.product)?.label || item.product,
                          item.lot && 'Lote ' + item.lot,
                        ].filter(Boolean).join(' · ')}</p>
                        <p className="whitespace-pre-wrap">{item.description}</p>
                        {item.needsReview && <p className="whitespace-pre-wrap font-semibold">Propuesta por revisar · {item.proposal}</p>}
                      </div>
                    ))}
                  </section>
                )}

                {selectedProcess === 'cierre_comun' && (
                  <section className="rounded-xl border border-red-200 bg-red-50/60 p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <h3 className="text-sm font-black uppercase tracking-[0.16em] text-red-800">Pendiente para cierre común</h3>
                        <p className="mt-1 text-xs font-semibold text-red-900/70">
                          Aquí aparecen las secciones marcadas en revisión/incidencia o con campos de diferencia rellenos.
                        </p>
                      </div>
                      <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-red-700">{recordsToCorrect.length} punto(s)</span>
                    </div>
                    <div className="mt-3 grid gap-2">
                      {recordsToCorrect.map((record) => {
                        const definition = PROCESS_DEFINITIONS[record.process];
                        return (
                          <button
                            key={record.id}
                            type="button"
                            onClick={() => selectSection(record.process)}
                            className="rounded-xl border border-red-100 bg-white px-3 py-2 text-left text-sm font-bold text-slate-800 hover:bg-red-50"
                          >
                            {definition.title}
                            <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-black text-red-700">{STATUS_META[record.status].short}</span>
                            <span className="mt-1 block text-xs font-semibold text-slate-500">Última edición: {formatDateTime(record.updatedAt)}</span>
                          </button>
                        );
                      })}
                      {recordsToCorrect.length === 0 && (
                        <p className="rounded-xl border border-emerald-100 bg-white px-3 py-3 text-sm font-black text-emerald-800">No hay secciones marcadas para corregir.</p>
                      )}
                    </div>
                  </section>
                )}

                {isService && (
                  <OperationalCustomerService
                    reportRef={customReport}
                    userId={currentUser?.id}
                    year={year}
                    month={month}
                    fields={draftFields}
                    incidents={incidents}
                    products={PRODUCT_OPTIONS}
                    lots={serviceLots}
                    newId={() => Date.now() + '-' + createId()}
                    onChange={setFieldValue}
                    disabled={!canEditActiveProcess}
                  />
                )}

                {isMarketing && (
                  <OperationalMarketing
                    reportRef={customReport}
                    year={year}
                    month={month}
                    sales={salesExitSummaryRows}
                    previousSales={previousSales}
                    stock={stockSummaryRows}
                    products={PRODUCT_OPTIONS}
                    inventoryStatus={stockLoading ? 'Consultando ventas y stock…'
                      : stockError ? 'No se pudieron comprobar las ventas y el stock de ambas bodegas.' : ''}
                    fields={draftFields}
                    previousFields={getRecord(records, selectedProcess, previousYear, previousMonth)?.fields}
                    onChange={setFieldValue}
                    disabled={!canEditActiveProcess}
                  />
                )}

                {activeDefinition.fields && activeDefinition.fields.length > 0 && (
                  <section ref={isFinal ? closeFields : undefined} tabIndex={isFinal ? -1 : undefined}
                    className="rounded-xl border border-slate-200 bg-white p-3 focus:outline-teal-700">
                    <h3 className="mb-3 text-sm font-black uppercase tracking-[0.16em] text-slate-700">Campos de control</h3>
                    {isFinal && reportsEnabled && isAdmin && !hasTypingCopy && (
                      <p className="mb-3 text-sm font-semibold text-teal-900">
                        Revisa el estado y el resumen del mes. «Generar informe final» también guarda esta sección.
                      </p>
                    )}
                    <div className="grid gap-3 lg:grid-cols-2">
                      {activeDefinition.fields.map((field) => {
                        const autoValue = automaticFieldValues[field.id];
                        const hasStoredValue = Object.prototype.hasOwnProperty.call(draftFields, field.id);
                        const hasManualValue = autoValue !== undefined
                          ? draftManualOverrideKeys.has(field.id) && hasStoredValue
                          : hasStoredValue;
                        const fieldValue = hasManualValue ? draftFields[field.id] : autoValue ?? '';
                        const isAutomatic = autoValue !== undefined && !hasManualValue;
                        return (
                        <label key={field.id} className={field.type === 'textarea' ? 'space-y-1 lg:col-span-2' : 'space-y-1'}>
                          <span className="text-xs font-black uppercase tracking-[0.12em] text-slate-500">{field.label}</span>
                          {field.type === 'textarea' ? (
                            <textarea
                              value={fieldValue}
                              onChange={(event) => setFieldValue(field.id, event.target.value)}
                              disabled={!canEditActiveProcess}
                              rows={3}
                              className={`w-full rounded-xl border px-3 py-2 text-sm font-semibold outline-none ${isAutomatic ? 'border-teal-100 bg-teal-50 text-teal-900' : `border-slate-200 bg-white ${activeDefinition.color.ring}`} disabled:bg-slate-50`}
                            />
                          ) : field.type === 'status' ? (
                            <select
                              value={fieldValue}
                              onChange={(event) => setFieldValue(field.id, event.target.value)}
                              disabled={!canEditActiveProcess}
                              className={`h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold outline-none ${activeDefinition.color.ring} disabled:bg-slate-50`}
                            >
                              <option value="">Seleccionar estado</option>
                              <option value="Correcto">Correcto</option>
                              <option value="Revisión necesaria">Revisión necesaria</option>
                              <option value="Incidencia crítica">Incidencia crítica</option>
                            </select>
                          ) : (
                            <input
                              type={inputType(field.type)}
                              value={fieldValue}
                              onChange={(event) => setFieldValue(field.id, event.target.value)}
                              disabled={!canEditActiveProcess}
                              className={`h-10 w-full rounded-xl border px-3 text-sm font-semibold outline-none ${isAutomatic ? 'border-teal-100 bg-teal-50 text-teal-900' : `border-slate-200 bg-white ${activeDefinition.color.ring}`} disabled:bg-slate-50`}
                            />
                          )}
                          {isAutomatic ? <span className="text-xs font-semibold text-teal-600">Sugerido automáticamente. Editable si hace falta corregirlo.</span> : field.hint && <span className="text-xs font-semibold text-slate-400">{field.hint}</span>}
                        </label>
                      );
                      })}
                    </div>
                  </section>
                )}

                {activeDefinition.tables?.map((table) => {
                  const statusMatrix = isStatusMatrix(table.columns);
                  const generatedRows = automaticTableRows.get(table.id) || [];
                  const allRows = tableLines(table);
                  const generated = new Set(generatedRows);
                  const readCell = (row: string, column: string) => {
                    const key = fieldKey(table.id, row, column);
                    const autoValue = automaticTableValues[key];
                    const hasManualValue = Object.prototype.hasOwnProperty.call(draftFields, key)
                      && (autoValue === undefined || (draftManualOverrideKeys.has(key)
                        && !(generated.has(row) && shouldForceAutomaticTableValue(table.id, column))));
                    return { key, autoValue, hasManualValue, cellValue: hasManualValue ? draftFields[key] : autoValue ?? '' };
                  };
                  // Filter only the displayed rows. Saving and reporting always use the full table.
                  const stockView = table.id === 'stock'
                    ? filterStockLines(allRows, stockFilters, (row, column) => {
                      const { key, cellValue } = readCell(row, column);
                      // Don't hide the row mid-entry when someone types a zero.
                      return column === 'Stock Lunaris' && key in edits ? '' : cellValue;
                    })
                    : null;
                  const rows = stockView?.rows ?? allRows;
                  const canAddRows = tableSupportsExtraRows(table) && generatedRows.length === 0;
                  return (
                  <section key={table.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                    <div className="flex flex-col gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">{table.title}</h3>
                        {stockView && <p className="mt-1 text-sm font-bold text-teal-900">
                          Saldo de Lunaris al {new Date(cutoff).toLocaleDateString('es-ES')}
                        </p>}
                        {table.subtitle && <p className="mt-1 text-xs font-semibold text-slate-500">{table.subtitle}</p>}
                      </div>
                      {canAddRows && (
                        <button
                          type="button"
                          onClick={() => addTableLine(table)}
                          disabled={!canEditActiveProcess}
                          className="inline-flex items-center justify-center rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-black text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700"
                        >
                          + Añadir línea
                        </button>
                      )}
                    </div>
                    {stockView && stockUnavailable ? (
                      <p role="status" className="p-4 text-sm font-semibold text-amber-900">
                        {stockError ? 'No se pudo verificar el saldo. Pulsa «Recargar sugeridos» para volver a consultar el inventario.' : 'Consultando cierres y movimientos…'}
                      </p>
                    ) : <>
                    {stockView && (
                      <div role="group" aria-label="Filtros de stock" className="flex flex-wrap items-end gap-3 border-b border-slate-200 px-3 py-3">
                        <label className="min-w-0 flex-1 basis-44 text-xs font-bold text-slate-700 sm:max-w-56">
                          Bodega
                          <select aria-label="Filtrar por bodega" value={stockFilters.warehouse}
                            onChange={event => setStockFilters({ ...stockFilters, warehouse: event.target.value })}
                            className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-950 focus:ring-2 focus:ring-teal-200">
                            <option value="">Todas las bodegas</option>
                            {stockView.warehouses.map(name => <option key={name} value={name}>{name}</option>)}
                          </select>
                        </label>
                        <label className="min-w-0 flex-1 basis-52 text-xs font-bold text-slate-700 sm:max-w-64">
                          Producto
                          <select aria-label="Filtrar por producto" value={stockFilters.product}
                            onChange={event => setStockFilters({ ...stockFilters, product: event.target.value })}
                            className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-950 focus:ring-2 focus:ring-teal-200">
                            <option value="">Todos los productos</option>
                            {stockView.products.map(item => <option key={item.code} value={item.code}>{item.label}</option>)}
                          </select>
                        </label>
                        <button type="button" onClick={() => setStockFilters(ALL_STOCK)}
                          disabled={!stockFilters.warehouse && !stockFilters.product}
                          className="inline-flex h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-bold text-teal-800 hover:bg-teal-50 disabled:text-slate-400">
                          <RotateCcw size={14} /> Limpiar filtros
                        </button>
                        <span aria-live="polite" className="ml-auto py-3 text-xs font-semibold tabular-nums text-slate-600">
                          {rows.length} de {allRows.length} filas
                        </span>
                      </div>
                    )}
                    <div className="overflow-x-auto">
                      <table className={`w-full border-collapse text-sm ${statusMatrix ? 'min-w-[620px]' : 'min-w-[980px]'}`}>
                        <thead>
                          <tr className="bg-white text-xs uppercase tracking-[0.12em] text-slate-500">
                            <th className="border-b border-slate-200 px-2 py-2 text-left">Línea</th>
                            {table.columns.map((column) => (
                              <th key={column} className="border-b border-slate-200 px-2 py-2 text-left">{table.id === 'ensamblajes' && column === 'Cantidad dañada o perdida' ? 'Daños (viales)' : column}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((row) => {
                            const isGeneratedRow = generated.has(row);
                            const ledger = readCell(row, 'Stock Lunaris');
                            const comparison = stockView ? stockDifferences(ledger.autoValue ?? ledger.cellValue,
                              readCell(row, 'Stock Zoho').cellValue, readCell(row, 'Stock físico').cellValue) : null;
                            return (
                            <tr key={row} className="border-b border-slate-100 last:border-b-0">
                              <td className="w-20 px-2 py-1.5 text-xs font-black text-slate-500">{isGeneratedRow ? 'Auto' : row}</td>
                              {table.columns.map((column) => {
                                const { key, autoValue, hasManualValue, cellValue } = readCell(row, column);
                                const rowStatusKey = fieldKey(table.id, row, 'estado');
                                const normalizedColumn = normalize(column);
                                const isDifferenceColumn = normalizedColumn.includes('diferencia') && !normalizedColumn.includes('motivo');
                                const zohoColumn = table.columns.find((item) => normalize(item).includes('zoho'));
                                const lunarisColumn = table.columns.find((item) => normalize(item).includes('lunaris'));
                                const damageColumn = isAssemblyDamageColumn(table.id, column);
                                const damageVials = damageColumn ? damageVialsFromCell(cellValue) : null;
                                const damageProduct = table.id === 'ensamblajes' ? 'Producto ensamblado' : 'Producto';
                                const equivalent = damageVials == null ? '' : damageBoxEquivalent(damageVials,
                                  boxFactor(readCell(row, damageProduct).cellValue));
                                const zohoValue = zohoColumn ? parseControlNumber(readCell(row, zohoColumn).cellValue) : null;
                                const lunarisValue = lunarisColumn ? parseControlNumber(readCell(row, lunarisColumn).cellValue) : null;
                                const explicitDiff = parseControlNumber(cellValue);
                                const hasComparableValues = column !== RECEIPT_DIFFERENCE && zohoValue !== null && lunarisValue !== null;
                                const difference = explicitDiff ?? (hasComparableValues ? zohoValue - lunarisValue : null);
                                const computedDifference = explicitDiff == null && hasComparableValues ? String(difference) : cellValue;
                                const stockDelta = column === 'Diferencia' ? comparison : null;
                                const outlier = comparison?.some(item => item.differs && normalizedColumn === normalize('Stock ' + item.label));
                                const diffTone = stockDelta || !isDifferenceColumn || difference == null ? ''
                                  : difference === 0 ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700';
                                return (
                                  <td key={column} className={`${statusMatrix ? 'min-w-[130px] text-center' : 'min-w-[140px]'} px-1.5 py-1.5 ${outlier ? 'bg-red-50 text-red-700 [&_input]:border-red-300 [&_input]:text-red-700' : diffTone}`}>
                                    {stockDelta ? (
                                      <div className="space-y-1">
                                        {stockDelta.map(({label, comparable, differs, text}) => (
                                          <div key={label} className={`flex justify-between gap-2 rounded-lg px-2 py-1 text-xs font-bold whitespace-nowrap tabular-nums ${!comparable
                                            ? 'bg-slate-50 text-slate-500' : !differs ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
                                            <span>{label}</span> <span>{text}</span>
                                          </div>
                                        ))}
                                        {hasManualValue && cellValue && <p className="text-xs">Manual · {cellValue}</p>}
                                      </div>
                                    ) : statusMatrix ? (
                                      <label className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-700">
                                        <input
                                          type="radio"
                                          name={rowStatusKey}
                                          checked={draftFields[rowStatusKey] === column}
                                          onChange={() => setFieldValue(rowStatusKey, column)}
                                          disabled={!canEditActiveProcess}
                                          className="h-4 w-4"
                                        />
                                        {column}
                                      </label>
                                    ) : isDifferenceColumn && !hasManualValue && (computedDifference || autoValue !== undefined) ? (
                                      <div className={`min-h-9 rounded-lg border px-2 py-2 text-sm font-black ${diffTone}
                                        ${difference == null ? 'border-slate-200 text-slate-500' : difference === 0 ? 'border-emerald-100' : 'border-red-200'}`}>
                                        {computedDifference || '—'}
                                      </div>
                                    ) : renderCellInput(
                                      key,
                                      row,
                                      table,
                                      column,
                                      cellValue,
                                      draftFields[`${key}.otro`] || '',
                                      draftFields,
                                      lotOptionsByProduct,
                                      canEditActiveProcess,
                                      setFieldValue,
                                      activeDefinition.color.ring,
                                    )}
                                    {equivalent && <output className="mt-1 block rounded-md bg-teal-50 px-2 py-1 text-xs font-bold tabular-nums text-teal-900">
                                      {equivalent}
                                    </output>}
                                    {draftFields[correctionKey(key)] && <CorrectionHistory entries={correctionHistory(draftFields, key)}
                                      active={hasManualValue} value={parseControlNumber(cellValue)} />}
                                    {stockView && column === 'Stock Lunaris' && hasManualValue && autoValue !== undefined &&
                                      <p className={`mt-1 rounded px-2 py-1 text-xs font-semibold ${parseControlNumber(cellValue) === parseControlNumber(autoValue)
                                        ? 'text-slate-600' : 'bg-red-50 text-red-700'}`}>Manual · Calculado {autoValue}</p>}
                                  </td>
                                );
                              })}
                            </tr>
                            );
                          })}
                          {rows.length === 0 && (
                            <tr>
                              <td colSpan={table.columns.length + 1} className="px-3 py-8 text-center text-sm font-bold text-slate-400">
                                {stockView && (stockFilters.warehouse || stockFilters.product)
                                  ? 'No hay filas con estos filtros. Prueba otra selección o limpia los filtros.'
                                  : 'Sin datos automáticos para este mes. Puedes añadir una línea manual si necesitas dejar una corrección.'}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    </>}
                    {activeDefinition.key === 'entradas_canet' && table.id === 'entradas' && (() => {
                      const summary = buildEntradasSummary(table, rows, draftFields);
                      return (
                        <div className="grid gap-2 border-t border-emerald-100 bg-emerald-50/70 p-3 text-sm sm:grid-cols-4">
                          <div className="rounded-lg border border-emerald-100 bg-white p-3">
                            <p className="text-[11px] font-black uppercase tracking-[0.12em] text-emerald-700">Total compras Zoho</p>
                            <p className="mt-1 text-2xl font-black text-slate-950">{summary.totalCompras}</p>
                          </div>
                          <div className="rounded-lg border border-emerald-100 bg-white p-3">
                            <p className="text-[11px] font-black uppercase tracking-[0.12em] text-emerald-700">Ingresos Lunaris</p>
                            <p className="mt-1 text-2xl font-black text-emerald-800">{summary.ingresadas}</p>
                          </div>
                          <div className="rounded-lg border border-amber-100 bg-white p-3">
                            <p className="text-[11px] font-black uppercase tracking-[0.12em] text-amber-700">No ingresaron</p>
                            <p className="mt-1 text-2xl font-black text-amber-800">{summary.noIngresadas}</p>
                          </div>
                          <div className="rounded-lg border border-slate-200 bg-white p-3">
                            <p className="text-[11px] font-black uppercase tracking-[0.12em] text-slate-500">Pendientes</p>
                            <p className="mt-1 text-2xl font-black text-slate-800">{summary.pendientes}</p>
                          </div>
                        </div>
                      );
                    })()}
                  </section>
                  );
                })}

                {reportsEnabled && attachmentCount(draftAttachments) > 0 && (
                  <details className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-800">
                    <summary className="cursor-pointer font-bold">Archivos anteriores · {attachmentCount(draftAttachments)}</summary>
                    {Object.entries(draftAttachments).map(([label, files]) => files.length > 0 && <div key={label} className="mt-3">
                      <p className="font-bold">{label}</p>
                      {files.map(file => <a className="block break-all text-teal-800 underline" key={file.url} href={file.url} target="_blank" rel="noreferrer">{file.name}</a>)}
                    </div>)}
                  </details>
                )}
                {!reportsEnabled && (activeDefinition.attachments.length > 0 || Object.keys(draftAttachments).length > 0) && (
                <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2">
                      <FileText size={18} className="text-slate-700" />
                      <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">{isMarketing ? 'Informe de ventas y adjuntos anteriores' : 'Adjuntos requeridos con nombre exacto'}</h3>
                    </div>
                    {canEditActiveProcess && (
                      <button
                        type="button"
                        onClick={recoverAttachmentsFromStorage}
                        disabled={recoveringAttachments}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-teal-200 bg-white px-3 py-2 text-xs font-black text-teal-800 transition hover:bg-teal-50 disabled:cursor-wait disabled:opacity-60"
                      >
                        <Upload size={14} />
                        {recoveringAttachments ? 'Buscando...' : 'Buscar adjuntos guardados'}
                      </button>
                    )}
                  </div>
                  <div className="grid gap-3 lg:grid-cols-2">
                    {Array.from(new Set([...activeDefinition.attachments, ...Object.keys(draftAttachments)])).map((item) => {
                      const files = draftAttachments[item] || [];
                      return (
                        <div key={item} className="rounded-xl border border-slate-200 bg-white p-3">
                          <label className="flex items-start gap-2 text-sm font-bold text-slate-800">
                            <input
                              type="checkbox"
                              checked={!!draftChecklist[item]}
                              onChange={(event) => setChecklistValue(item, event.target.checked)}
                              disabled={!canEditActiveProcess}
                              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700"
                            />
                            <span>{item}</span>
                          </label>
                          <div className="mt-3 border-t border-slate-100 pt-3">
                            {canEditActiveProcess ? (
                              <FileUploader
                                key={`${selectedProcess}-${year}-${month}-${item}`}
                                compact
                                maxSizeMB={18}
                                acceptedTypes="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv"
                                folderPath={attachmentFolderPath(year, month, selectedProcess, item)}
                                existingFiles={files}
                                onUploadComplete={(uploadedFiles) => setAttachmentValue(item, uploadedFiles)}
                              />
                            ) : files.length > 0 ? (
                              <div className="grid gap-2">
                                {files.map((file) => (
                                  <a
                                    key={`${file.url}-${file.name}`}
                                    href={file.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-600 hover:text-teal-700"
                                  >
                                    {file.name}
                                  </a>
                                ))}
                              </div>
                            ) : (
                              <p className="text-xs font-semibold text-slate-400">Sin adjuntos.</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
                )}

                <section className="rounded-xl border border-slate-200 bg-white p-3">
                  <h3 className="mb-3 text-sm font-black uppercase tracking-[0.16em] text-slate-700">Observaciones</h3>
                  <textarea
                    value={draftFields.observaciones || ''}
                    onChange={(event) => setFieldValue('observaciones', event.target.value)}
                    disabled={!canEditActiveProcess}
                    rows={4}
                    className={`w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold outline-none ${activeDefinition.color.ring} disabled:bg-slate-50`}
                    placeholder="Notas, explicación de diferencias, decisiones o contexto del mes..."
                  />
                </section>

                {reportsEnabled && (
                  <section className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/60 p-4 text-sm text-teal-950">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 className="flex items-center gap-2 font-black"><FileText size={18} />
                        {isFinal ? 'Informes del mes' : 'Informe de la tarjeta'} · {monthLabel} {year}
                      </h3>
                      {isFinal && <span className="rounded-full bg-white px-3 py-1 text-xs font-bold">{includedReports.length} de {sectionKeys.length} al día</span>}
                    </div>
                    {isFinal && <div className="divide-y divide-teal-100 rounded-xl border border-teal-100 bg-white px-3">
                      {sectionKeys.map(process => {
                        const def = PROCESS_DEFINITIONS[process];
                        const report = monthReports.find(r => r.process === process);
                        const ready = report && reportIsCurrent(report, recordsForMonth);
                        return <div key={process} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <button type="button" className="text-left font-bold hover:underline" onClick={() => selectSection(process)}>{def.index}. {def.title}</button>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={ready ? 'text-xs text-teal-800' : 'text-xs font-bold text-amber-900'}>
                              {!report ? 'Pendiente de generar' : !ready ? 'Actualizar informe' : formatDateTime(report.generatedAt)}
                            </span>
                            {report && <OperationalReportActions report={report} label={ready ? 'Descargar PDF' : 'PDF anterior'} />}
                          </div>
                        </div>;
                      })}
                    </div>}
                    <p className="text-xs leading-5">
                      {isFinal ? 'El informe final reúne las nueve tarjetas y el cierre. Al generarlo se guarda en Informes. Espera la confirmación del servidor antes de cerrar el mes.'
                        : 'Cuando termines, genera el PDF para guardar lo que ves y enviarlo al cierre común. También se genera al marcar la tarjeta como revisada.'}
                    </p>
                    {activeReport && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-100 bg-white p-3">
                      <div>
                        <p className="font-bold">{isFinal ? 'Informe final' : 'Informe generado'} · {formatDateTime(activeReport.generatedAt)}</p>
                        <p className="text-xs">{activeReport.parts[activeReport.parts.length - 1].author} · {activeReport.parts.length} {isFinal ? 'tarjetas' : 'tarjeta'}</p>
                        {(hasDraft || !reportIsCurrent(activeReport, recordsForMonth)) &&
                          <p className="text-xs font-bold text-amber-900">Hay cambios posteriores. Vuelve a generar el informe.</p>}
                        {persistence.status === 'saving' && <p role="status">Guardando en el servidor…</p>}
                        {persistence.status === 'error' && <p role="alert">Pendiente de sincronizar. Reintenta el guardado.</p>}
                      </div>
                      <OperationalReportActions report={activeReport} />
                    </div>}
                    {(!isFinal || isAdmin) && <div className="flex flex-wrap items-center gap-3">
                      <button type="button" disabled={!canEditActiveProcess || !!reportBlock}
                        onClick={() => saveProcess(false, true)}
                        className="inline-flex items-center gap-2 rounded-xl bg-teal-800 px-4 py-2.5 font-bold text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50">
                        <FileCheck2 size={17} />{isFinal ? 'Generar informe final' : 'Generar informe'}
                      </button>
                      {reportBlock && <span className="text-xs font-semibold text-amber-900">{reportBlock}</span>}
                      {recoverCloseDraft}
                      {!hasTypingCopy && finalFieldsMissing && canEditActiveProcess && (
                        <button type="button" className="font-bold underline" onClick={reviewCloseFields}>Ir al estado y al resumen</button>
                      )}
                    </div>}
                    <p className="text-xs">El PDF conserva los datos del momento de generación. Si cambia el inventario u otra fuente, revisa y vuelve a generar la tarjeta afectada.</p>
                  </section>
                )}

                <section className="rounded-xl border border-slate-200 bg-white p-3">
                  <h3 className="mb-2 text-sm font-black uppercase tracking-[0.16em] text-slate-700">Validación esperada</h3>
                  <div className="grid gap-2">
                    {activeDefinition.validations.map((item) => (
                      <div key={item} className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-600">
                        <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-teal-700" />
                        {item}
                      </div>
                    ))}
                  </div>
                </section>

                {selectedProcess === 'cierre_comun' && (
                  <section className="rounded-xl border border-slate-300 bg-slate-50 p-4">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div>
                        <h3 className="text-lg font-black text-slate-950">Cierre operativo del mes</h3>
                        <p className="text-sm font-semibold text-slate-600">
                          {isMonthClosed
                            ? `Cerrado por ${monthClosure?.closedByName || 'administración'} el ${formatDateTime(monthClosure?.closedAt)}.`
                            : closeBlock || 'Al confirmar se archivará una copia de las secciones guardadas. El cierre no genera el informe final.'}
                        </p>
                        {!isMonthClosed && hasTypingCopy && isAdmin && <div className="mt-2">{recoverCloseDraft}</div>}
                      </div>
                      {isMonthClosed ? (
                        <button
                          type="button"
                          onClick={reopenMonth}
                          disabled={!isAdmin}
                          className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-800 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <RotateCcw size={17} />
                          Reabrir mes
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={closeMonth}
                          disabled={!!closeBlock}
                          className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-black text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700"
                        >
                          <Lock size={17} />
                          Cerrar mes
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </div>
            </section>
          </div>

          <aside className="space-y-4">
            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">Resumen general del mes</h3>
              <div className="mt-4 grid grid-cols-2 gap-2">
                {(['correcto', 'revision', 'critica', 'pendiente'] as StatusKey[]).map((status) => {
                  const meta = STATUS_META[status];
                  return (
                    <div key={status} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="flex items-center gap-2">
                        <span className={`h-3 w-3 rounded-full ${meta.dot}`} />
                        <span className="text-xs font-black uppercase text-slate-500">{meta.label}</span>
                      </div>
                      <p className="mt-2 text-2xl font-black text-slate-950">{shared ? statusCounts[status] : '—'}</p>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-900">
                {reportsEnabled ? `Informes al día · ${includedReports.length} de ${sectionKeys.length}` : `Adjuntos pendientes · ${missingAttachments}`}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">Incidencias abiertas</h3>
              <div className="mt-3 space-y-2">
                {openIncidents.length === 0 ? (
                  <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">Sin incidencias críticas marcadas.</p>
                ) : (
                  openIncidents.map((record) => (
                    <button
                      key={record.id}
                      onClick={() => selectSection(record.process)}
                      className="w-full rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-left text-sm font-bold text-red-700"
                    >
                      {PROCESS_DEFINITIONS[record.process].title}
                      <span className="block text-xs font-semibold text-red-500">{formatDateTime(record.updatedAt)}</span>
                    </button>
                  ))
                )}
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">Próximas acciones</h3>
              <div className="mt-3 space-y-2 text-sm font-semibold text-slate-600">
                <p className="rounded-lg bg-slate-50 px-3 py-2">Revisar secciones en amarillo antes de cierre.</p>
                <p className="rounded-lg bg-slate-50 px-3 py-2">{reportsEnabled ? 'Generar cada informe y revisar el cierre común.' : 'Revisar los archivos del mes.'}</p>
                <p className="rounded-lg bg-slate-50 px-3 py-2">Cerrar el mes desde Cierre común cuando todo esté validado.</p>
              </div>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-black uppercase tracking-[0.16em] text-slate-700">Comentarios generales</h3>
              <p className="mt-3 whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-600">
                {getRecord(records, 'cierre_comun', year, month)?.fields?.resumen_mes || 'Sin resumen común guardado para este mes.'}
              </p>
            </section>
          </aside>
        </section>
      </div>
    </main>
  );
}


// Informe y tarjetas comparten los cálculos, incluso cuando aún no se ha guardado la tarjeta.
function buildProductMetaByCode(
  canetProductos: GenericRow[],
) {
  const map = new Map<string, { mode: string; vialsPerBox: number }>();
  const push = (row: GenericRow) => {
    const code = operationalProductCode(row?.producto || row?.product || row?.name);
    if (!code) return;
    const mode = normalize(String(row?.modo_stock || row?.tipo_producto || row?.mode || 'DIRECTO')).includes('ensambl')
      ? 'ENSAMBLAJE'
      : String(row?.modo_stock || row?.tipo_producto || row?.mode || 'DIRECTO').toUpperCase();
    const vialsPerBox = numberFromControlValue(row?.viales_por_caja || row?.vialsPerBox);
    map.set(code, {
      mode: mode || 'DIRECTO',
      vialsPerBox: vialsPerBox > 0 ? vialsPerBox : code === 'SV' || code === 'ENT' ? 20 : 0,
    });
  };
  ((canetSeed as any).productos as GenericRow[] || []).forEach(push);
  (Array.isArray(canetProductos) ? canetProductos : []).forEach(push);
  return map;
}

function buildCanonicalOperationalLotRows(
  canetLotes: GenericRow[],
) {
  return [
    ...(Array.isArray(canetLotes) ? canetLotes : []),
    ...Object.entries(BASE_LOTS_BY_PRODUCT).flatMap(([producto, lots]) => (
      lots.map((lote) => ({ producto, lote }))
    )),
  ];
}

function buildAssemblyAccumulatedByLot(
  canetMovements: InventoryMovementRow[],
  canonicalOperationalLotRows: ReturnType<typeof buildCanonicalOperationalLotRows>,
) {
  const map = new Map<string, number>();
  (canetMovements || [])
    .filter((movement) => isSpainAssemblyMovement(movement))
    .forEach((movement) => {
      const product = operationalProductCode(movement.producto);
      const lot = canonicalOperationalLotForProduct(canonicalOperationalLotRows, product, movement.lote);
      const quantity = Math.abs(operationalSignedQuantity(movement) || 0);
      if (!product || !lot || quantity <= 0) return;
      const key = `${product}::${lot}`;
      map.set(key, (map.get(key) || 0) + quantity);
    });
  return map;
}

// The dashboard publishes the operator's filtered view, which can represent any day.
// Use the same signed movements and transfer rules as Stock, never that published view.
function buildStockSummaryRows(
  canet: InventoryMovementRow[],
  knownLots: GenericRow[],
  huarte: InventoryMovementRow[],
  closures: InventoryMonthlyCloseSnapshot[],
  types: GenericRow[],
  cutoff: number,
) {
  const signs = new Map(types.map(row => [String(row.tipo_movimiento).trim(), Number(row.signo_1_1) || 0]));
  const normalized = normalizeCanetMovements(knownLots, canet, huarte, signs);
  const rowsFor = (scope: InventoryMonthlyCloseScope, movements: Movement[]) =>
    calculateInventoryStockSnapshot(buildOperationalStockBase(movements, closures, scope, cutoff), {
      scope,
      normalizeProduct: operationalProductCode,
      normalizeLot: (value, movement) => canonicalOperationalLotForProduct(knownLots, movement.producto, value),
      normalizeWarehouse: formatInventoryWarehouseLabel,
      floorNegativeRunningBalance: scope === 'canet',
      rowFilter: row => row.stock > 0,
    }).rows;
  return [...rowsFor('canet', normalized), ...rowsFor('huarte', huarte)]
    .map(row => ({ product: row.producto, lot: row.lote, warehouse: row.bodega, stock: Math.round(row.stock) }))
    .sort((a, b) => a.product.localeCompare(b.product, 'es') || a.lot.localeCompare(b.lot, 'es')
      || a.warehouse.localeCompare(b.warehouse, 'es'));
}

// A lot can sell out while the team is counting. Preserve its existing control
// line for reconciliation, without creating inventory from an old suggestion.
function includeCountedStock(
  calculated: ReturnType<typeof buildStockSummaryRows>,
  fields: Record<string, string>,
  manual: Set<string>,
) {
  const known = new Set(calculated.map(row => [row.product, row.lot, row.warehouse].join(' · ')));
  const rows = [...calculated];
  for (const [key, value] of Object.entries(fields)) {
    if (!String(value ?? '').trim()) continue;
    const match = /^stock\.(.+ · .+ · .+)\.(Stock Zoho|Stock físico|Stock Lunaris|Observaciones|Motivo diferencia)$/.exec(key);
    if (!match || known.has(match[1]) || (match[2] === 'Stock Lunaris' && !manual.has(key))) continue;
    const [product, lot, warehouse] = match[1].split(' · ');
    rows.push({ product, lot, warehouse, stock: 0 });
    known.add(match[1]);
  }
  return rows;
}

function buildAlbaranDamageEvents(
  albaranesState: AlbaranesState,
  canonicalOperationalLotRows: ReturnType<typeof buildCanonicalOperationalLotRows>,
) {
  const rows: Array<{
    id: string;
    product: string;
    lot: string;
    quantity: number;
    kind: 'origen' | 'envio';
    createdAt: string;
    createdBy: string;
    comment: string;
    attachments: Attachment[];
  }> = [];
  const seen = new Set<string>();

  (Array.isArray(albaranesState?.products) ? albaranesState.products : []).forEach((product) => {
    const productCode = operationalProductCode(product.name);
    const productLegacyDocuments = Array.isArray((product as any).documents) ? (product as any).documents : [];
    const productLegacyDamages = Array.isArray((product as any).damageHistory) ? (product as any).damageHistory : [];
    const tags = [
      ...(Array.isArray(product.tags) ? product.tags : []),
      ...(productLegacyDocuments.length > 0 || productLegacyDamages.length > 0
        ? [{
            id: `${product.id || product.name || 'product'}-general`,
            name: 'General',
            createdAt: product.createdAt,
            documents: productLegacyDocuments,
            damageHistory: productLegacyDamages,
          }]
        : []),
    ];

    tags.forEach((tag) => {
      const tagDocuments = Array.isArray(tag.documents) ? tag.documents : [];
      const tagLot = isLikelyOperationalLotCode(tag.name) ? operationalLotCodeFromText(tag.name) : '';
      const documentLotHints = tagDocuments
        .map((document: any) => document?.title)
        .filter(Boolean);
      const pushDamage = (damage: any, document?: { id?: string; title?: string; createdAt?: string; traceLotKey?: string }) => {
        const quantity = Math.abs(numberFromControlValue(damage?.quantity ?? damage?.cantidad ?? damage?.amount ?? damage?.qty) || 0);
        if (quantity <= 0) return;
        const id = String(damage?.id || `${product.id}-${tag.id}-${document?.id || 'tag'}-${rows.length}`).trim();
        if (seen.has(id)) return;
        seen.add(id);
        const comment = String(damage?.comment ?? damage?.comentario ?? damage?.notes ?? '').trim();
        const lot = [
          damage?.lote,
          damage?.lot,
          document?.traceLotKey?.split('|')[1],
          document?.title,
          tagLot,
          comment,
          ...documentLotHints,
        ].find((candidate) => isLikelyOperationalLotCode(operationalLotCodeFromText(candidate)));
        const normalizedLot = lot
          ? canonicalOperationalLotForProduct(canonicalOperationalLotRows, productCode || product.name, operationalLotCodeFromText(lot))
          : 'SINLOTE';
        const createdAt = String(damage?.createdAt || damage?.fecha || damage?.date || damage?.updatedAt || document?.createdAt || tag.createdAt || product.createdAt || '').trim();
        rows.push({
          id,
          product: productCode || product.name,
          lot: normalizedLot,
          quantity,
          kind: damage?.kind === 'envio' ? 'envio' : 'origen',
          createdAt,
          createdBy: String(damage?.createdBy || damage?.updatedBy || '').trim(),
          comment,
          attachments: Array.isArray(damage?.attachments) ? damage.attachments : [],
        });
      };

      (Array.isArray(tag.damageHistory) ? tag.damageHistory : []).forEach((damage: any) => pushDamage(damage, tagDocuments[0]));
      tagDocuments.forEach((document: any) => {
        (document.damageHistory || []).forEach((damage: any) => pushDamage(damage, document));
      });
    });
  });

  return rows;
}

function buildDamageByProductLot(
  albaranDamageEvents: ReturnType<typeof buildAlbaranDamageEvents>,
) {
  const map = new Map<string, {
    canetOrigin: number;
    canetShipping: number;
    huarteOrigin: number;
    huarteShipping: number;
  }>();
  albaranDamageEvents.forEach((damage) => {
    const key = `${damage.product}::${damage.lot || 'SINLOTE'}`;
    const existing = map.get(key) || {
      canetOrigin: 0,
      canetShipping: 0,
      huarteOrigin: 0,
      huarteShipping: 0,
    };
    const ownerText = normalize([damage.createdBy, damage.comment].filter(Boolean).join(' '));
    const isHuarte = ownerText.includes('huarte') || ownerText.includes('guarte') || ownerText.includes('itzi') || ownerText.includes('ichi');
    const isShipping = damage.kind === 'envio';
    if (isHuarte && isShipping) existing.huarteShipping += damage.quantity;
    else if (isHuarte) existing.huarteOrigin += damage.quantity;
    else if (isShipping) existing.canetShipping += damage.quantity;
    else existing.canetOrigin += damage.quantity;
    map.set(key, existing);
  });
  return map;
}

function buildFinalizedAssemblyRows(
  assemblyAccumulatedByLot: ReturnType<typeof buildAssemblyAccumulatedByLot>,
  canetLotes: GenericRow[],
  damageByProductLot: ReturnType<typeof buildDamageByProductLot>,
  lotAssemblyFinalizations: LotAssemblyFinalizationEntry[],
  month: number,
  productMetaByCode: ReturnType<typeof buildProductMetaByCode>,
  traceabilityDossier: TraceabilityDossierState,
  year: number,
) {
  const latest = new Map<string, {
    product: string;
    lot: string;
    finalizedAt: string;
    finalizedBy: string;
    goodBoxes?: number;
  }>();
  const upsert = (productRaw: unknown, lotRaw: unknown, finalizedRaw: unknown, finalizedAtRaw: unknown, finalizedByRaw: unknown, goodBoxes?: number) => {
    if (!normalizeAssemblyFinalized(finalizedRaw)) return;
    const product = operationalProductCode(productRaw);
    const lot = operationalLotCode(lotRaw);
    const finalizedAt = String(finalizedAtRaw || '').trim();
    if (!product || !lot || !traceabilityDateInMonth(finalizedAt, year, month)) return;
    const key = `${product}::${lot}`;
    const prev = latest.get(key);
    if (!prev || new Date(finalizedAt).getTime() >= new Date(prev.finalizedAt).getTime()) {
      latest.set(key, {
        product,
        lot,
        finalizedAt,
        goodBoxes,
        finalizedBy: String(finalizedByRaw || '').trim(),
      });
    }
  };
  (Array.isArray(lotAssemblyFinalizations) ? lotAssemblyFinalizations : []).forEach((entry) => {
    upsert(entry.producto, entry.lote, entry.ensamblaje_finalizado, entry.updatedAt, entry.updatedBy, entry.cajas_buenas);
  });
  (Array.isArray(canetLotes) ? canetLotes : []).forEach((lot) => {
    if (lotAssemblyFinalizations.some(entry => operationalProductCode(entry.producto) === operationalProductCode(lot.producto)
      && operationalLotCode(entry.lote) === operationalLotCode(lot.lote))) return;
    upsert(
      lot.producto,
      lot.lote,
      (lot as any).ensamblaje_finalizado,
      (lot as any).ensamblaje_finalizado_at || (lot as any).ensamblajeFinalizadoAt || (lot as any).assemblyFinalizedAt,
      (lot as any).updated_by || (lot as any).updatedBy,
    );
  });

  const traceLots = Array.isArray(traceabilityDossier?.lots) ? traceabilityDossier.lots : [];
  const masterLots = Array.isArray(canetLotes) ? canetLotes : [];
  const findMatchingTraceLot = (product: string, lot: string) => (
    traceLots.find((item) => operationalProductCode(item.productName) === product && operationalLotMatches(item.lotNumber, lot))
    || null
  );
  const findMatchingMasterLot = (product: string, lot: string) => (
    masterLots.find((item) => operationalProductCode(item.producto) === product && operationalLotMatches(item.lote, lot))
    || null
  );
  const findDamage = (product: string, lot: string) => {
    const exact = damageByProductLot.get(`${product}::${lot}`);
    if (exact) return exact;
    for (const [key, value] of damageByProductLot.entries()) {
      const [keyProduct, keyLot] = key.split('::');
      if (keyProduct === product && operationalLotMatches(keyLot, lot)) return value;
    }
    return { canetOrigin: 0, canetShipping: 0, huarteOrigin: 0, huarteShipping: 0 };
  };
  const accumulatedFor = (product: string, lot: string) => {
    const exact = assemblyAccumulatedByLot.get(`${product}::${lot}`);
    if (exact !== undefined) return exact;
    for (const [key, value] of assemblyAccumulatedByLot.entries()) {
      const [keyProduct, keyLot] = key.split('::');
      if (keyProduct === product && operationalLotMatches(keyLot, lot)) return value;
    }
    return 0;
  };

  return Array.from(latest.values())
    .map((finalized) => {
      const meta = productMetaByCode.get(finalized.product) || { mode: 'DIRECTO', vialsPerBox: 0 };
      const traceLot = findMatchingTraceLot(finalized.product, finalized.lot);
      const masterLot = findMatchingMasterLot(finalized.product, finalized.lot);
      const albaranQuantity = vialCount(
        traceLot?.deliveryNoteQuantity
        || traceLot?.quantity
        || traceLot?.entries?.find((entry) => entry.deliveryNoteQuantity)?.deliveryNoteQuantity
        || (masterLot as any)?.viales_recibidos,
      );
      const damageDivisor = boxFactor(finalized.product, meta.vialsPerBox) || 1;
      const albaranBoxes = Math.floor(albaranQuantity / damageDivisor);
      const assembled = finalized.goodBoxes ?? accumulatedFor(finalized.product, finalized.lot);
      const damage = findDamage(finalized.product, finalized.lot);
      return {
        ...finalized,
        albaranQuantity,
        albaranBoxes,
        assembled,
        canetOrigin: damage.canetOrigin,
        canetShipping: damage.canetShipping,
        huarteOrigin: damage.huarteOrigin,
        huarteShipping: damage.huarteShipping,
      };
    })
    .sort((a, b) => a.finalizedAt.localeCompare(b.finalizedAt) || a.product.localeCompare(b.product, 'es') || a.lot.localeCompare(b.lot, 'es'));
}

export function operationalLotValues({
  canetProductos, canetLotes, canetMovements, huarteMovements, inventoryMonthlyClosures, lotAssemblyFinalizations, traceabilityDossier, albaranesState, movementTypes, asOf, year, month, records,
}: {
  canetProductos: GenericRow[];
  canetLotes: GenericRow[];
  canetMovements: InventoryMovementRow[];
  huarteMovements: InventoryMovementRow[];
  inventoryMonthlyClosures: InventoryMonthlyCloseSnapshot[];
  lotAssemblyFinalizations: LotAssemblyFinalizationEntry[];
  traceabilityDossier: TraceabilityDossierState;
  albaranesState: AlbaranesState;
  movementTypes: GenericRow[];
  asOf: Date;
  year: number;
  month: number;
  records: OperationalMonthlyState['records'];
}) {
  const productMetaByCode = buildProductMetaByCode(canetProductos);
  const canonicalOperationalLotRows = buildCanonicalOperationalLotRows(canetLotes);
  const assemblyAccumulatedByLot = buildAssemblyAccumulatedByLot(canetMovements, canonicalOperationalLotRows);
  const stockFields = getRecord(records, 'inventario_stock', year, month)?.fields || {};
  const stockSummaryRows = includeCountedStock(
    buildStockSummaryRows(canetMovements, canonicalOperationalLotRows, huarteMovements, inventoryMonthlyClosures, movementTypes, stockCutoff(year, month, asOf)),
    stockFields, parseManualOverrideKeys(stockFields),
  );
  const albaranDamageEvents = buildAlbaranDamageEvents(albaranesState, canonicalOperationalLotRows);
  const damageByProductLot = buildDamageByProductLot(albaranDamageEvents);
  const finalizedAssemblyRows = buildFinalizedAssemblyRows(assemblyAccumulatedByLot, canetLotes, damageByProductLot, lotAssemblyFinalizations, month, productMetaByCode, traceabilityDossier, year);
  function reader(process: CorrectionTarget['process']) {
    const record = getRecord(records, process, year, month);
    const fields = record?.fields || {};
    const manual = parseManualOverrideKeys(fields);
    return (key: string, suggested: number): CorrectionTarget => ({
      process, key, suggested, manual: manual.has(key),
      value: manual.has(key) ? parseControlNumber(fields[key]) : suggested,
      history: correctionHistory(fields, key),
    });
  }
  const stock = reader('inventario_stock');
  const assembly = reader('ensamblajes');
  return {
    stock: stockSummaryRows.map(row => {
      const key = fieldKey('stock', [row.product, row.lot, row.warehouse].join(' · '), 'Stock Lunaris');
      const target = stock(key, row.stock);
      return { ...row, suggested: row.stock, stock: target.value, target };
    }),
    finalized: finalizedAssemblyRows.map(row => {
      const label = [row.product, row.lot, row.finalizedAt.slice(0, 10)].join(' · ');
      const read = (column: string, value: number) => assembly(fieldKey('ensamblajes_finalizados', label, column), value);
      const damages = (kind: string, canet: number, huarte: number) => {
        const a = read('Dañados Canet ' + kind + ' (viales/unid.)', canet).value;
        const b = read('Dañados Huarte ' + kind + ' (viales/unid.)', huarte).value;
        return a == null || b == null ? null : a + b;
      };
      return {
        product: row.product, lot: row.lot,
        assembled: read('Cantidad ensamblada Lunaris', row.assembled),
        vials: read('Cantidad albarán (viales/unid.)', row.albaranQuantity || null),
        boxes: read('Cantidad caja según albarán', row.albaranBoxes || null),
        production: damages('origen', row.canetOrigin, row.huarteOrigin),
        shipping: damages('envío', row.canetShipping, row.huarteShipping),
      };
    }),
  };
}

type OperationalCorrection = {
  id: string;
  description: string;
  author: string;
  authorId: string;
  at: string;
  before: number;
  after: number;
  wasManual: boolean;
  source: string;
  note: string;
  reversed?: string;
};
export type CorrectionTarget = {
  process: 'inventario_stock' | 'ensamblajes';
  key: string;
  suggested: number;
  value: number;
  manual: boolean;
  history: OperationalCorrection[];
};
const CORRECTION_PREFIX = '__comparisonHistory.';
const correctionKey = (key: string) => CORRECTION_PREFIX + key;
function correctionHistory(fields: Record<string, string>, key: string): OperationalCorrection[] {
  const raw = fields[correctionKey(key)];
  if (!raw) return [];
  try {
    const entries = JSON.parse(raw);
    if (Array.isArray(entries) && entries.every(item => item?.id && Number.isFinite(item.after))) return entries;
  } catch { /* Older records may have invalid metadata. Never replace it on a correction. */ }
  return [];
}

function CorrectionHistory({entries, active, value}: {entries: OperationalCorrection[]; active: boolean; value: number}) {
  const last = entries[0];
  if (!last) return null;
  return <details className="mt-1 rounded-lg bg-sky-50 px-2 py-1 text-xs text-sky-950">
    <summary className="cursor-pointer font-bold">{active && !last.reversed && last.after === value
      ? 'Corregido desde Comparativa' : 'Historial de Comparativa'}</summary>
    {entries.map(item => <div key={item.id} className="mt-1 space-y-1 break-words border-t border-sky-200 pt-1">
      <strong>{item.before} → {item.after} · {item.source}</strong>
      <p>{item.author} · {formatDateTime(item.at)}</p>
      {item.note && <p>{item.note}</p>}
    </div>)}
  </details>;
}

// Only an exact, generated cell can be corrected. Keep the audit trail in the
// same versioned record so the value and its provenance are saved atomically.
export function correctOperationalCell(
  state: OperationalMonthlyState | undefined, target: CorrectionTarget, day: string, description: string,
  choice: { value: number; source: string; note: string }, actor: { id: string; name: string; isAdmin?: boolean },
  reverse: boolean,
): OperationalMonthlyState {
  const [year, month] = day.split('-').map(Number);
  const base = state ?? { records: [], monthClosures: [] };
  const { key, process, value, manual, history } = target;
  if (!actor?.isAdmin || getMonthClosure(base.monthClosures || [], year, month)?.closed
    || !Number.isFinite(value) || !Number.isFinite(choice.value) || choice.value < 0 || choice.value === value
    || (process === 'inventario_stock' && !Number.isSafeInteger(choice.value))
    || !(process === 'inventario_stock' ? /^stock\..+\.Stock Lunaris$/ : /^ensamblajes_finalizados\..+\.Cantidad (ensamblada Lunaris|albarán \(viales\/unid\.\)|caja según albarán)$/).test(key)) {
    throw new Error('La casilla no admite esta corrección.');
  }
  const last = history[0];
  if (reverse && (!last || last.reversed || !manual || last.after !== value ||
      choice.value !== (last.wasManual ? last.before : target.suggested))) throw new Error('Ya no se puede deshacer ese cambio.');
  const record = getRecord(base.records, process, year, month);
  if (record?.fields?.[correctionKey(key)] && !history.length) throw new Error('No se pudo verificar el historial de la casilla.');
  const now = new Date(Math.max(Date.now(), timestampMs(record?.updatedAt) + 1)).toISOString();
  const overrides = parseManualOverrideKeys(record?.fields);
  const fields = { ...record?.fields };
  if (reverse && !last.wasManual) {
    overrides.delete(key);
    delete fields[key];
  } else {
    overrides.add(key);
    fields[key] = String(choice.value).replace('.', ',');
  }
  const change: OperationalCorrection = {
    id: crypto.randomUUID(), at: now, description, author: actor.name, authorId: actor.id,
    before: value, after: choice.value, source: choice.source, note: choice.note.trim(), wasManual: manual,
    reversed: reverse ? last.id : undefined,
  };
  fields[correctionKey(key)] = JSON.stringify([change, ...history]);
  fields[MANUAL_OVERRIDE_KEYS_FIELD] = serializeManualOverrideKeys(overrides);
  const next = stampProcess(record, {
    ...record, id: record?.id || createId(), process, year, month, fields,
    status: record?.status || 'pendiente', reviewed: record?.reviewed ?? false,
    checklist: record?.checklist || {}, attachments: record?.attachments || {},
    reportOutdated: true, updatedAt: now, updatedBy: actor.id, updatedByName: actor.name,
  });
  return { ...base, records: [...base.records.filter(r => r !== record), next] };
}
