import { useSearchParams } from 'react-router-dom';
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Beaker,
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  Edit2,
  FileText,
  Link as LinkIcon,
  Package,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Tags,
  Trash2,
  UserRound,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useAuth } from '../context/AuthContext';
import { FileUploader, type Attachment } from '../components/FileUploader';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import { SharedSaveStatus } from '../components/SharedSaveStatus';
import { mergeInventoryFields, stampInventoryFields } from '../utils/inventoryDailyMerge';
import { emitSuccessFeedback } from '../utils/uiFeedback';
import { MonthlyLotReports } from './AlbaranesPage';
import { TraceabilityLotControl } from '../components/TraceabilityLotControl';
import { useAlbaranes } from '../hooks/useAlbaranes';
import { useTraceabilityStock } from '../hooks/useTraceabilityStock';
import { boxFactor, canetLots, damageBoxEquivalent, finishedBoxes, isArchived, linkedDocuments, lotFromTitle, masterDate, masterLotKey, productKey, vialCount } from '../utils/traceability';
import canetSeed from '../data/inventory_seed.json';

type GenericRow = Record<string, any>;

type SupplierCategory =
  | 'materia_prima'
  | 'producto_intermedio'
  | 'fabricacion'
  | 'envasado_primario'
  | 'etiquetado'
  | 'cartonaje'
  | 'acondicionamiento'
  | 'logistica'
  | 'otros';

type FinalLotStatus = 'abierto' | 'completo' | 'revision';

type DocumentGroupKey =
  | 'albaran'
  | 'factura_solaris'
  | 'microbiologia'
  | 'identificacion_envase'
  | 'ficha_tecnica'
  | 'certificado_analisis'
  | 'incidencia'
  | 'otros';

type SupplierProduct = {
  id: string;
  name: string;
  reference: string;
  category: SupplierCategory;
  unit: string;
  notes: string;
  finalProductCodes: string[];
  technicalSheets: Attachment[];
  certificates: Attachment[];
};

type Supplier = {
  id: string;
  name: string;
  fiscalName: string;
  taxId: string;
  sanitaryRegister: string;
  address: string;
  contactName: string;
  phone: string;
  email: string;
  categories: SupplierCategory[];
  notes: string;
  contracts: Attachment[];
  products: SupplierProduct[];
  createdAt: string;
  updatedAt: string;
};

type TraceabilityEntry = {
  id: string;
  supplierId: string;
  supplierProductId: string;
  stage: SupplierCategory;
  deliveryDate: string;
  albaranNumber: string;
  solarisInvoiceNumber: string;
  deliveryNoteQuantity: string;
  quantity: string;
  quantityMatchesInvoice: string;
  quantityDifference: string;
  quantityCheckNotes: string;
  supplierLot: string;
  finalLotId: string;
  expiryDate: string;
  bestBeforeDate: string;
  notes: string;
  attachments: Record<DocumentGroupKey, Attachment[]>;
  createdAt: string;
  updatedAt: string;
};

type LotAnalysis = {
  id: string;
  title: string;
  date: string;
  result: string;
  notes: string;
  attachments: Attachment[];
  createdAt: string;
};

type FinalLot = {
  id: string;
  productName: string;
  lotNumber: string;
  quantity: string;
  quantityUnit: string;
  deliveryDate: string;
  albaranNumber: string;
  zohoPurchaseOrder: string;
  zohoInvoiceNumber: string;
  deliveryNoteQuantity: string;
  calculatedBoxes: string;
  status: FinalLotStatus;
  manufactureDate: string;
  expiryDate: string;
  processNotes: string;
  processSteps: SupplierCategory[];
  attachments: Record<DocumentGroupKey, Attachment[]>;
  entries: TraceabilityEntry[];
  analyses: LotAnalysis[];
  createdAt: string;
  updatedAt: string;
};

type TraceabilityState = {
  suppliers: Supplier[];
  lots: FinalLot[];
};

type SupplierLotDraft = {
  finalProductName: string;
  lotNumber: string;
  deliveryDate: string;
  albaranNumber: string;
  solarisInvoiceNumber: string;
  deliveryNoteQuantity: string;
  receivedQuantity: string;
  quantityMatchesInvoice: string;
  quantityDifference: string;
  quantityCheckNotes: string;
  manufactureDate: string;
  expiryDate: string;
  notes: string;
  attachments: Record<DocumentGroupKey, Attachment[]>;
};

type GuidedLotProviderDraft = {
  supplierId: string;
  suppliedName: string;
  reference: string;
  category: SupplierCategory;
  unit: string;
  notes: string;
};

const TRACEABILITY_STATE_KEY = 'traceability_dossier_v1';
const EMPTY_STATE: TraceabilityState = { suppliers: [], lots: [] };

const CATEGORY_OPTIONS: Array<{ key: SupplierCategory; label: string; description: string }> = [
  { key: 'materia_prima', label: 'Materia prima', description: 'Ingrediente o componente antes de mezclar.' },
  { key: 'producto_intermedio', label: 'Producto intermedio', description: 'Mezcla o granel sin producto terminado.' },
  { key: 'fabricacion', label: 'Fabricación', description: 'Servicio o etapa que transforma el producto.' },
  { key: 'envasado_primario', label: 'Envasado primario', description: 'Envase en contacto directo con el producto.' },
  { key: 'etiquetado', label: 'Etiquetado', description: 'Etiqueta, arte legal o aplicación de etiquetas.' },
  { key: 'cartonaje', label: 'Cartonaje', description: 'Caja, estuche o embalaje secundario.' },
  { key: 'acondicionamiento', label: 'Acondicionamiento', description: 'Montaje final interno o externo.' },
  { key: 'logistica', label: 'Logística', description: 'Movimiento entre etapas o almacenes.' },
  { key: 'otros', label: 'Otros', description: 'Documento o proveedor auxiliar.' },
];

const DOCUMENT_GROUPS: Array<{ key: DocumentGroupKey; label: string; hint: string }> = [
  { key: 'albaran', label: 'Albarán', hint: 'Entrega, factura o documento de compra.' },
  { key: 'factura_solaris', label: 'Factura Solaris', hint: 'Factura emitida por Solaris relacionada con este lote o entrega.' },
  { key: 'microbiologia', label: 'Microbiología', hint: 'Análisis microbiológico o control sanitario del lote.' },
  { key: 'identificacion_envase', label: 'Identificación física', hint: 'Foto/PDF de etiqueta de pallet, caja, saco o envase recibido.' },
  { key: 'ficha_tecnica', label: 'Ficha técnica', hint: 'Especificaciones pactadas del producto o material.' },
  { key: 'certificado_analisis', label: 'Certificado proveedor', hint: 'Conformidad, calidad u otro certificado del proveedor para esa entrega.' },
  { key: 'incidencia', label: 'Incidencias', hint: 'Daños, diferencias, observaciones o no conformidades.' },
  { key: 'otros', label: 'Otros', hint: 'Cualquier soporte adicional.' },
];

const DEFAULT_PROCESS: SupplierCategory[] = [
  'materia_prima',
  'producto_intermedio',
  'envasado_primario',
  'etiquetado',
  'cartonaje',
  'acondicionamiento',
];

const PRODUCT_LABELS_BY_CODE: Record<string, string> = {
  SV: 'Solar Vital',
  ENT: 'Enterovital',
  AV: 'Aviro Vital',
  RG: 'Regenerium',
  ISO: 'Isotónico',
  KL: 'Khala',
};

function clean(value: unknown) {
  return String(value ?? '').trim();
}

function rowTimestampMs(row: GenericRow) {
  const candidates = [
    clean(row?.lastChangedAt),
    clean(row?.updatedAt),
    clean(row?.updated_at),
    clean(row?.createdAt),
    clean(row?.created_at),
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const ts = new Date(raw).getTime();
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

function mergeLotActions(remote: GenericRow[], local: GenericRow[]) {
  const rows = new Map<string, GenericRow>();
  for (const row of [...remote, ...local]) {
    const current = rows.get(row.id);
    const time = (item: GenericRow) => Math.max(rowTimestampMs(item), Date.parse(item.archivedAt) || 0, Date.parse(item.restoredAt) || 0);
    if (!current || time(row) >= time(current)) rows.set(row.id, row);
  }
  return [...rows.values()];
}

function mergeCanetLotRows(base: GenericRow, incoming: GenericRow) {
  const baseTs = rowTimestampMs(base);
  const incomingTs = rowTimestampMs(incoming);
  const merged = incomingTs >= baseTs ? { ...base, ...incoming } : { ...incoming, ...base };
  const keepRichField = (field: string) => {
    if (!clean(merged[field]) && clean(base[field])) merged[field] = base[field];
    if (!clean(merged[field]) && clean(incoming[field])) merged[field] = incoming[field];
  };
  keepRichField('fecha_alta');
  keepRichField('fecha_caducidad');
  keepRichField('dias_restantes');
  keepRichField('semaforo_caducidad');
  keepRichField('notas');
  keepRichField('viales_recibidos');
  // Editing notes from an older tab must not reactivate an exhausted lot.
  for (const [field, stamp] of [['estado', 'estado_actualizado_at'], ['ensamblaje_finalizado', 'ensamblaje_finalizado_at']]) {
    const baseTime = Date.parse(base[stamp]) || 0;
    const incomingTime = Date.parse(incoming[stamp]) || 0;
    if (baseTime === incomingTime) continue;
    const action = baseTime > incomingTime ? base : incoming;
    merged[field] = action[field];
    merged[stamp] = action[stamp];
  }
  keepRichField('estado');
  keepRichField('ensamblaje_finalizado');
  return merged;
}

function mergeCanetLotesForDossier(remotePayload: any, localPayload: any) {
  if (!Array.isArray(remotePayload) || !Array.isArray(localPayload)) return localPayload;

  const byKey = new Map<string, GenericRow>();
  const order: string[] = [];
  const upsert = (row: GenericRow) => {
    if (!row || typeof row !== 'object') return;
    const producto = clean(row.producto);
    const lote = clean(row.lote);
    if (!producto || !lote) return;
    // Aliases are unified for display only. Preserve historical rows in the source.
    const key = JSON.stringify([producto, lote]);
    if (!order.includes(key)) order.push(key);
    const normalized = { ...row, producto, lote };
    const previous = byKey.get(key);
    byKey.set(key, previous ? mergeCanetLotRows(previous, normalized) : normalized);
  };

  remotePayload.forEach(upsert);
  localPayload.forEach(upsert);

  return order.map((key) => byKey.get(key)).filter((row): row is GenericRow => !!row);
}

function uid(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function labelForCategory(category: SupplierCategory) {
  return CATEGORY_OPTIONS.find((option) => option.key === category)?.label || category;
}

function labelForQuantityMatch(value: string) {
  if (value === 'si') return 'Sí';
  if (value === 'no') return 'No';
  return '-';
}

function emptyAttachments(): Record<DocumentGroupKey, Attachment[]> {
  return {
    albaran: [],
    factura_solaris: [],
    microbiologia: [],
    identificacion_envase: [],
    ficha_tecnica: [],
    certificado_analisis: [],
    incidencia: [],
    otros: [],
  };
}

function emptySupplierLotDraft(productName = ''): SupplierLotDraft {
  return {
    finalProductName: productName,
    lotNumber: '',
    deliveryDate: '',
    albaranNumber: '',
    solarisInvoiceNumber: '',
    deliveryNoteQuantity: '',
    receivedQuantity: '',
    quantityMatchesInvoice: '',
    quantityDifference: '',
    quantityCheckNotes: '',
    manufactureDate: '',
    expiryDate: '',
    notes: '',
    attachments: emptyAttachments(),
  };
}

function emptySupplierFormDraft() {
  return {
    name: '',
    fiscalName: '',
    taxId: '',
    sanitaryRegister: '',
    address: '',
    contactName: '',
    phone: '',
    email: '',
    notes: '',
    contracts: [] as Attachment[],
  };
}

function emptyLotFormDraft(productName = '') {
  return {
    productName,
    lotNumber: '',
    quantity: '',
    quantityUnit: '',
    deliveryDate: '',
    albaranNumber: '',
    zohoPurchaseOrder: '',
    zohoInvoiceNumber: '',
    deliveryNoteQuantity: '',
    calculatedBoxes: '',
    manufactureDate: '',
    expiryDate: '',
    processNotes: '',
    attachments: emptyAttachments(),
  };
}

function emptyGuidedLotProviderDraft(): GuidedLotProviderDraft {
  return {
    supplierId: '',
    suppliedName: '',
    reference: '',
    category: 'materia_prima',
    unit: '',
    notes: '',
  };
}

function emptyProductFormDraft() {
  return {
    name: '',
    reference: '',
    category: 'materia_prima' as SupplierCategory,
    unit: '',
    notes: '',
    finalProductCodes: [] as string[],
    technicalSheets: [] as Attachment[],
    certificates: [] as Attachment[],
  };
}

function normalizeAttachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((file: any) => ({
      name: clean(file?.name),
      url: clean(file?.url),
      type: clean(file?.type) || 'application/octet-stream',
      size: Number(file?.size) || 0,
    }))
    .filter((file) => file.name && file.url);
}

function normalizeDocumentGroups(value: any): Record<DocumentGroupKey, Attachment[]> {
  const base = emptyAttachments();
  DOCUMENT_GROUPS.forEach((group) => {
    base[group.key] = normalizeAttachments(value?.[group.key]);
  });
  return base;
}

function normalizeState(value: any): TraceabilityState {
  const suppliers = Array.isArray(value?.suppliers) ? value.suppliers : [];
  const lots = Array.isArray(value?.lots) ? value.lots : [];
  return {
    suppliers: suppliers.map((supplier: any) => ({
      id: clean(supplier?.id) || uid('sup'),
      name: clean(supplier?.name) || 'Proveedor',
      fiscalName: clean(supplier?.fiscalName),
      taxId: clean(supplier?.taxId),
      sanitaryRegister: clean(supplier?.sanitaryRegister),
      address: clean(supplier?.address),
      contactName: clean(supplier?.contactName),
      phone: clean(supplier?.phone),
      email: clean(supplier?.email),
      categories: Array.isArray(supplier?.categories) ? supplier.categories.filter((item: string) => CATEGORY_OPTIONS.some((option) => option.key === item)) : [],
      notes: clean(supplier?.notes),
      contracts: normalizeAttachments(supplier?.contracts),
      products: Array.isArray(supplier?.products) ? supplier.products.map((product: any) => ({
        id: clean(product?.id) || uid('spr'),
        name: clean(product?.name) || 'Producto suministrado',
        reference: clean(product?.reference),
        category: CATEGORY_OPTIONS.some((option) => option.key === product?.category) ? product.category : 'otros',
        unit: clean(product?.unit),
        notes: clean(product?.notes),
        finalProductCodes: Array.isArray(product?.finalProductCodes)
          ? product.finalProductCodes.map(productKey).filter(Boolean)
          : [],
        technicalSheets: normalizeAttachments(product?.technicalSheets),
        certificates: normalizeAttachments(product?.certificates),
      })) : [],
      createdAt: clean(supplier?.createdAt) || new Date().toISOString(),
      updatedAt: clean(supplier?.updatedAt) || new Date().toISOString(),
    })),
    lots: lots.map((lot: any) => ({
      id: clean(lot?.id) || uid('lot'),
      productName: clean(lot?.productName) || 'Producto',
      lotNumber: clean(lot?.lotNumber) || 'Sin lote',
      quantity: clean(lot?.quantity),
      quantityUnit: clean(lot?.quantityUnit),
      deliveryDate: clean(lot?.deliveryDate),
      albaranNumber: clean(lot?.albaranNumber),
      zohoPurchaseOrder: clean(lot?.zohoPurchaseOrder),
      zohoInvoiceNumber: clean(lot?.zohoInvoiceNumber),
      deliveryNoteQuantity: clean(lot?.deliveryNoteQuantity),
      calculatedBoxes: clean(lot?.calculatedBoxes),
      status: lot?.status === 'completo' || lot?.status === 'revision' ? lot.status : 'abierto',
      manufactureDate: clean(lot?.manufactureDate),
      expiryDate: clean(lot?.expiryDate),
      processNotes: clean(lot?.processNotes),
      processSteps: Array.isArray(lot?.processSteps) && lot.processSteps.length > 0 ? lot.processSteps.filter((item: string) => CATEGORY_OPTIONS.some((option) => option.key === item)) : DEFAULT_PROCESS,
      attachments: normalizeDocumentGroups(lot?.attachments),
      entries: Array.isArray(lot?.entries) ? lot.entries.map((entry: any) => ({
        id: clean(entry?.id) || uid('ent'),
        supplierId: clean(entry?.supplierId),
        supplierProductId: clean(entry?.supplierProductId),
        stage: CATEGORY_OPTIONS.some((option) => option.key === entry?.stage) ? entry.stage : 'otros',
        deliveryDate: clean(entry?.deliveryDate),
        albaranNumber: clean(entry?.albaranNumber),
        solarisInvoiceNumber: clean(entry?.solarisInvoiceNumber),
        deliveryNoteQuantity: clean(entry?.deliveryNoteQuantity),
        quantity: clean(entry?.quantity),
        quantityMatchesInvoice: clean(entry?.quantityMatchesInvoice),
        quantityDifference: clean(entry?.quantityDifference),
        quantityCheckNotes: clean(entry?.quantityCheckNotes),
        supplierLot: clean(entry?.supplierLot),
        finalLotId: clean(entry?.finalLotId),
        expiryDate: clean(entry?.expiryDate),
        bestBeforeDate: clean(entry?.bestBeforeDate),
        notes: clean(entry?.notes),
        attachments: normalizeDocumentGroups(entry?.attachments),
        createdAt: clean(entry?.createdAt) || new Date().toISOString(),
        updatedAt: clean(entry?.updatedAt) || new Date().toISOString(),
      })) : [],
      analyses: Array.isArray(lot?.analyses) ? lot.analyses.map((analysis: any) => ({
        id: clean(analysis?.id) || uid('ana'),
        title: clean(analysis?.title) || 'Análisis de lote',
        date: clean(analysis?.date),
        result: clean(analysis?.result),
        notes: clean(analysis?.notes),
        attachments: normalizeAttachments(analysis?.attachments),
        createdAt: clean(analysis?.createdAt) || new Date().toISOString(),
      })) : [],
      createdAt: clean(lot?.createdAt) || new Date().toISOString(),
      updatedAt: clean(lot?.updatedAt) || new Date().toISOString(),
    })),
  };
}

function fileCount(entry: TraceabilityEntry) {
  return DOCUMENT_GROUPS.reduce((total, group) => total + (entry.attachments[group.key]?.length || 0), 0);
}

function safePdfText(value: unknown) {
  return clean(value).replace(/\s+/g, ' ');
}

export default function TraceabilityDossierPage() {
  const { currentUser } = useAuth();
  const [params, setParams] = useSearchParams();
  const [state, updateDossier, loading, dossierSave] = useSharedJsonState<TraceabilityState>(
    TRACEABILITY_STATE_KEY,
    EMPTY_STATE,
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      pollIntervalMs: 4000,
      protectFromEmptyOverwrite: true,
      preferRemoteSnapshot: true,
      optimisticConcurrency: true,
      mergeIncomingWithLocal: true,
      mergeStrategy: mergeInventoryFields,
    },
  );
  const [canetProductos, , productsLoading, productsRead] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_productos_v1',
    (canetSeed as any).productos as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
      preferRemoteSnapshot: true,
    },
  );
  const [canetLotes, setCanetLotes, canetLotesLoading, canetSave] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_lotes_v1',
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      protectFromEmptyOverwrite: true,
      optimisticConcurrency: true,
      mergeIncomingWithLocal: false,
      preferRemoteSnapshot: true,
      mergeStrategy: mergeCanetLotesForDossier,
    },
  );

  const sharedOptions = {
    userId: currentUser?.id, initializeIfMissing: false, preferRemoteSnapshot: true,
    optimisticConcurrency: true, protectFromEmptyOverwrite: true, mergeIncomingWithLocal: false,
    mergeStrategy: mergeLotActions,
  };
  const [archives, setArchives, loadingArchives, archiveSave] = useSharedJsonState<GenericRow[]>('inventory_canet_lot_archives_v1', [], sharedOptions);
  const [closures, setClosures, loadingClosures, closureSave] = useSharedJsonState<GenericRow[]>('inventory_canet_lot_finalizations_v1', [], sharedOptions);
  const [deleted, , loadingDeleted, deletedSave] = useSharedJsonState<string[]>('inventory_canet_deleted_lot_keys_v1', [], {
    userId: currentUser?.id, initializeIfMissing: false, preferRemoteSnapshot: true, mergeIncomingWithLocal: false,
  });
  const albaranes = useAlbaranes(currentUser?.id);
  const documents = useMemo(() => linkedDocuments(albaranes.products), [albaranes.products]);
  const [showArchived, setShowArchived] = useState(false);
  const actor = currentUser?.name || currentUser?.email || 'Lunaris';
  const unavailable = productsLoading || loading || canetLotesLoading || loadingArchives || loadingClosures || loadingDeleted || albaranes.loading
    || !![productsRead, dossierSave, canetSave, closureSave, archiveSave, deletedSave, albaranes.save].some(save => save.syncError);
  const keyOf = (lot: FinalLot) => masterLotKey(lot.productName, lot.lotNumber);
  const master = useMemo(() => canetLots(canetLotes, state.lots || [], deleted), [canetLotes, state, deleted]);
  const stock = useTraceabilityStock(currentUser?.id, master, archives);
  const imported = useMemo(() => {
    const existing = new Set((state.lots || []).map(keyOf));
    const extra = Array.from(master).filter(([id]) => !existing.has(id)).map(([id, row]) => ({
      id: 'canet_' + id.replace('|', '_'), productName: PRODUCT_LABELS_BY_CODE[row.producto] || row.producto, lotNumber: row.lote,
      deliveryDate: masterDate(row.fecha_alta), expiryDate: masterDate(row.fecha_caducidad),
      quantity: row.viales_recibidos, deliveryNoteQuantity: row.viales_recibidos, processNotes: row.notas,
      createdAt: row.lastChangedAt || new Date(0).toISOString(), updatedAt: row.lastChangedAt || new Date(0).toISOString(),
    }));
    return normalizeState({ suppliers: [], lots: extra }).lots;
  }, [master, state]);
  const setState = (edit: (previous: TraceabilityState) => TraceabilityState) => {
    updateDossier((previous) => {
      // Unversioned dossiers share one baseline, even if two users open them
      // before either has saved. Only the edited fields get a new timestamp.
      const base = { _fieldVersionBase: new Date(0).toISOString(), ...previous };
      // Include Canet rows while editing, but only persist rows the user actually touched.
      const existing = new Set(previous.lots.map(keyOf));
      const extra = imported.filter(lot => !existing.has(keyOf(lot)));
      const projected = { ...base, lots: [...previous.lots, ...extra] };
      const next = edit(projected);
      const unchanged = new Map(extra.map(lot => [lot.id, JSON.stringify(lot)]));
      next.lots = next.lots.filter(lot => unchanged.get(lot.id) !== JSON.stringify(lot));
      const materialized = new Set(next.lots.map(lot => lot.id));
      return stampInventoryFields({ ...base, lots: projected.lots.filter(lot => materialized.has(lot.id) || !unchanged.has(lot.id)) }, next);
    });
  };

  const confirmSave = async (message: string) => {
    try {
      await Promise.all([dossierSave.flush(), canetSave.flush()]);
    } catch {
      // SharedSaveStatus shows which save failed and offers a retry.
      return;
    }
    emitSuccessFeedback(message);
  };

  const normalized = useMemo(() => normalizeState(state), [state]);
  const [query, setQuery] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [selectedLotId, setSelectedLotId] = useState('');
  const [supplierDraft, setSupplierDraft] = useState(emptySupplierFormDraft());
  const [productDraft, setProductDraft] = useState(emptyProductFormDraft());
  const [lotDraft, setLotDraft] = useState(emptyLotFormDraft());
  const [entryDraft, setEntryDraft] = useState({
    supplierId: '',
    supplierProductId: '',
    stage: 'materia_prima' as SupplierCategory,
    deliveryDate: '',
    albaranNumber: '',
    solarisInvoiceNumber: '',
    deliveryNoteQuantity: '',
    quantity: '',
    quantityMatchesInvoice: '',
    quantityDifference: '',
    quantityCheckNotes: '',
    supplierLot: '',
    expiryDate: '',
    bestBeforeDate: '',
    notes: '',
    attachments: emptyAttachments(),
  });
  const [analysisDraft, setAnalysisDraft] = useState({
    title: '',
    date: '',
    result: '',
    notes: '',
    attachments: [] as Attachment[],
  });
  const [supplierLotDrafts, setSupplierLotDrafts] = useState<Record<string, SupplierLotDraft>>({});
  const [expandedSupplierIds, setExpandedSupplierIds] = useState<string[]>([]);
  const [expandedProductIds, setExpandedProductIds] = useState<string[]>([]);
  const [expandedLotIds, setExpandedLotIds] = useState<string[]>([]);
  const [expandedDocumentBlockIds, setExpandedDocumentBlockIds] = useState<string[]>([]);
  const [expandedCreateBlockIds, setExpandedCreateBlockIds] = useState<string[]>([]);
  const [editingSupplierId, setEditingSupplierId] = useState('');
  const [supplierEditDraft, setSupplierEditDraft] = useState(emptySupplierFormDraft());
  const [editingProductKey, setEditingProductKey] = useState('');
  const [productEditDraft, setProductEditDraft] = useState(emptyProductFormDraft());
  const [editingLotId, setEditingLotId] = useState('');
  const [lotEditContext, setLotEditContext] = useState<{ supplierId: string; productId: string } | null>(null);
  const [lotEditDraft, setLotEditDraft] = useState(emptySupplierLotDraft());
  const [editingLotProviderEntryId, setEditingLotProviderEntryId] = useState('');
  const [lotProviderEditDraft, setLotProviderEditDraft] = useState(emptyGuidedLotProviderDraft());
  const [selectedProductKey, setSelectedProductKey] = useState('');
  const [showGuidedProviderPanel, setShowGuidedProviderPanel] = useState(false);
  const [showGuidedLotPanel, setShowGuidedLotPanel] = useState(false);
  const [selectedGuidedLotId, setSelectedGuidedLotId] = useState('');
  const [guidedLotProviderDraft, setGuidedLotProviderDraft] = useState(emptyGuidedLotProviderDraft());
  const [lotProviderDrafts, setLotProviderDrafts] = useState<GuidedLotProviderDraft[]>([emptyGuidedLotProviderDraft()]);

  const suppliers = normalized.suppliers;
  const allLots = [...normalized.lots, ...imported].filter(lot => !deleted.includes(keyOf(lot)));
  const archiveFor = (lot: FinalLot) => archives.find(entry => entry.id === keyOf(lot));
  const lots = allLots.filter(lot => showArchived || !isArchived(archiveFor(lot)));
  const productCards = useMemo(() => {
    const map = new Map<string, {
      key: string;
      label: string;
      mode: string;
      vialsPerBox: number;
      active: boolean;
      color: string;
    }>();

    const productRows = Array.isArray(canetProductos) && canetProductos.length > 0
      ? canetProductos
      : ((canetSeed as any).productos as GenericRow[] || []);

    productRows.forEach((row) => {
      const key = productKey(row.producto);
      if (!key) return;
      map.set(key, {
        key,
        label: PRODUCT_LABELS_BY_CODE[key] || clean(row.nombre || row.producto),
        mode: clean(row.modo_stock || row.tipo_producto || 'DIRECTO').toUpperCase() || 'DIRECTO',
        vialsPerBox: boxFactor(key, row.viales_por_caja),
        active: clean(row.activo_si_no).toUpperCase() !== 'NO',
        color: clean(row.color_hex_opcional),
      });
    });

    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, 'es'));
  }, [canetProductos]);
  const selectedProduct = productCards.find((product) => product.key === selectedProductKey) || productCards[0] || null;
  const activeProductKey = selectedProduct?.key || '';
  useEffect(() => {
    if (unavailable || !selectedProduct) return;
    if (params.get('alta')) {
      setLotDraft(emptyLotFormDraft(selectedProduct.label));
      setShowGuidedLotPanel(true);
    } else if (params.get('lote')) {
      const match = allLots.find(lot => keyOf(lot) === masterLotKey(params.get('producto'), params.get('lote')));
      if (!match) return;
      setShowArchived(isArchived(archiveFor(match)));
      setSelectedProductKey(productKey(match.productName));
      setSelectedGuidedLotId(match.id);
      setSelectedLotId(match.id);
    } else return;
    setParams({}, { replace: true });
  }, [unavailable, params, selectedProduct, allLots, setParams]);
  const selectedSupplier = suppliers.find((supplier) => supplier.id === selectedSupplierId) || suppliers[0] || null;
  const selectedLot = lots.find((lot) => lot.id === selectedLotId) || lots[0] || null;
  const entrySupplier = suppliers.find((supplier) => supplier.id === entryDraft.supplierId) || null;
  const entrySupplierProducts = entrySupplier?.products || [];
  const filteredLots = lots.filter((lot) => {
    const needle = `${lot.productName} ${lot.lotNumber}`.toLowerCase();
    return !query || needle.includes(query.toLowerCase());
  });
  const filteredSuppliers = suppliers.filter((supplier) => {
    if (!query) return true;
    const needle = [
      supplier.name,
      supplier.fiscalName,
      supplier.sanitaryRegister,
      ...supplier.products.flatMap((product) => [product.name, product.reference, labelForCategory(product.category)]),
      ...lots
        .filter((lot) => lot.entries.some((entry) => entry.supplierId === supplier.id))
        .flatMap((lot) => [
          lot.productName,
          lot.lotNumber,
          ...lot.entries.map((entry) => entry.albaranNumber),
        ]),
    ].join(' ').toLowerCase();
    return needle.includes(query.toLowerCase());
  });
  const selectedProductLots = lots.filter((lot) => productKey(lot.productName) === activeProductKey)
    .sort((a, b) => b.lotNumber.localeCompare(a.lotNumber, 'es', { numeric: true }));
  const unmatchedDocuments = Array.from(documents).filter(([id]) =>
    id.startsWith(activeProductKey + '|') && !master.has(id) && !deleted.includes(id));
  const selectedProductQuantityUnit = selectedProduct?.vialsPerBox > 0
    ? 'viales'
    : selectedProduct?.mode === 'KIT'
      ? 'kits'
      : 'unidades';
  const selectedProductModeLabel = selectedProduct
    ? `${selectedProduct.vialsPerBox ? selectedProduct.vialsPerBox + (selectedProduct.vialsPerBox === 1 ? ' vial por caja' : ' viales por caja') : selectedProduct.mode}`
    : '-';

  const updateSupplierDraft = (key: keyof typeof supplierDraft, value: string) => {
    setSupplierDraft((prev) => ({ ...prev, [key]: value }));
  };

  const draftKeyFor = (supplierId: string, productId: string) => `${supplierId}::${productId}`;
  const productKeyFor = (supplierId: string, productId: string) => `${supplierId}::${productId}`;
  const documentBlockKeyFor = (...parts: string[]) => parts.join('::');

  const toggleExpanded = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string,
  ) => {
    setter((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const expandAllDossier = () => {
    setExpandedSupplierIds(suppliers.map((supplier) => supplier.id));
    setExpandedProductIds(suppliers.flatMap((supplier) => supplier.products.map((product) => productKeyFor(supplier.id, product.id))));
    setExpandedLotIds(lots.map((lot) => lot.id));
  };

  const collapseAllDossier = () => {
    setExpandedSupplierIds([]);
    setExpandedProductIds([]);
    setExpandedLotIds([]);
    setExpandedDocumentBlockIds([]);
    setExpandedCreateBlockIds([]);
  };

  const lotDraftFor = (supplier: Supplier, product: SupplierProduct) => {
    const key = draftKeyFor(supplier.id, product.id);
    const associatedProductKey = product.finalProductCodes[0] || activeProductKey;
    const defaultProductName = productCards.find((item) => item.key === associatedProductKey)?.label || selectedProduct?.label || product.name;
    return supplierLotDrafts[key] || emptySupplierLotDraft(defaultProductName);
  };

  const updateSupplierLotDraft = (
    supplier: Supplier,
    product: SupplierProduct,
    patch: Partial<SupplierLotDraft>,
  ) => {
    const key = draftKeyFor(supplier.id, product.id);
    setSupplierLotDrafts((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] || emptySupplierLotDraft(product.name)),
        ...patch,
      },
    }));
  };

  const supplierProductLots = (supplier: Supplier, product: SupplierProduct) => (
    lots.filter((lot) => lot.entries.some((entry) => entry.supplierId === supplier.id && entry.supplierProductId === product.id))
  );

  const selectedGuidedLot = lots.find((lot) => lot.id === selectedGuidedLotId)
    || selectedProductLots[0]
    || null;

  const lotProductMetaFor = (productName: string) => (
    productCards.find((product) => product.key === productKey(productName))
    || null
  );

  const boxCountFor = (productName: string, quantity: string) => {
    const meta = lotProductMetaFor(productName);
    const factor = boxFactor(productName, meta?.vialsPerBox);
    return factor && clean(quantity) ? String(Math.floor(vialCount(quantity) / factor)) : '';
  };

  const updateMaster = (lot: FinalLot, patch: GenericRow) => {
    const key = keyOf(lot);
    const now = new Date().toISOString();
    setCanetLotes(prev => {
      const matches = prev.filter(row => masterLotKey(row.producto, row.lote) === key);
      const current = matches.find(row => row.producto === productKey(lot.productName)) || matches[0];
      const row = {
        estado: 'ACTIVO', ensamblaje_finalizado: 'NO', ...master.get(key), ...current,
        producto: current?.producto || productKey(lot.productName), lote: current?.lote || lot.lotNumber,
        ...patch, lastChangedAt: now,
      };
      return [row, ...prev.filter(item => item !== current)];
    });
  };

  const lotControl = (lot: FinalLot) => {
    const id = keyOf(lot);
    const row = master.get(id);
    const identity = { id, producto: productKey(lot.productName), lote: lot.lotNumber };
    const closure = closures.find(entry => entry.id === id);
    const archived = isArchived(archiveFor(lot));
    const exhausted = row?.estado === 'AGOTADO';
    const factor = boxFactor(lot.productName, lotProductMetaFor(lot.productName)?.vialsPerBox);
    const quantity = lot.deliveryNoteQuantity || lot.quantity;
    const assembled = stock.movements?.reduce((sum, movement) => masterLotKey(movement.producto, movement.lote) === id
      ? sum + finishedBoxes(movement, factor) : sum, 0);
    return <TraceabilityLotControl key={id} lot={lot} actor={actor} docs={documents.get(id) || []}
      update={albaranes.updateState} factor={factor} received={quantity ? vialCount(quantity) : null}
      assembled={assembled ?? null} sellable={stock.sellable ? stock.sellable.get(id) ?? 0 : null}
      stockError={!!stock.error} refreshStock={stock.refresh}
      confirmed={closure?.cajas_buenas} finished={(closure?.ensamblaje_finalizado ?? row?.ensamblaje_finalizado) === 'SI'}
      exhausted={exhausted} archived={archived}
      onFinish={boxes => {
        const updatedAt = new Date().toISOString();
        const value = boxes == null ? 'NO' : 'SI';
        setClosures(prev => [{ ...identity, ensamblaje_finalizado: value, cajas_buenas: boxes, updatedAt, updatedBy: actor },
          ...prev.filter(entry => entry.id !== id)]);
        updateMaster(lot, { ensamblaje_finalizado: value, ensamblaje_finalizado_at: updatedAt });
      }}
      onExhaust={() => updateMaster(lot, { estado: exhausted ? 'ACTIVO' : 'AGOTADO', estado_actualizado_at: new Date().toISOString() })}
      onArchive={() => {
        const now = new Date().toISOString();
        const action = archived ? { restoredAt: now, restoredBy: actor } : { archivedAt: now, archivedBy: actor };
        setArchives(prev => [{ ...prev.find(entry => entry.id === id), ...identity, ...action, updatedAt: now }, ...prev.filter(entry => entry.id !== id)]);
        setSelectedGuidedLotId('');
      }} />;
  };

  const scrollToDossierBlock = (id: string) => {
    if (typeof document === 'undefined') return;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const selectSupplierForProduct = (supplierId: string) => {
    setSelectedSupplierId(supplierId);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplierId])));
    window.setTimeout(() => scrollToDossierBlock(`traceability-supplier-${supplierId}`), 50);
  };

  const selectSupplierForEntry = (supplier: Supplier, product?: SupplierProduct) => {
    setSelectedSupplierId(supplier.id);
    setEntryDraft((prev) => ({
      ...prev,
      supplierId: supplier.id,
      supplierProductId: product?.id || prev.supplierProductId,
      stage: product?.category || prev.stage,
    }));
    window.setTimeout(() => scrollToDossierBlock('traceability-lot-workspace'), 50);
  };

  const buildLinkedProductForActiveProduct = (): SupplierProduct => ({
    id: uid('spr'),
    name: clean(productDraft.name) || selectedProduct?.label || 'Suministro',
    reference: clean(productDraft.reference),
    category: productDraft.category || 'otros',
    unit: clean(productDraft.unit) || selectedProductQuantityUnit,
    notes: clean(productDraft.notes),
    finalProductCodes: activeProductKey ? [activeProductKey] : [],
    technicalSheets: productDraft.technicalSheets,
    certificates: productDraft.certificates,
  });

  const associateExistingSupplierToProduct = (supplierId: string) => {
    if (!activeProductKey || !selectedProduct) return;
    const supplier = suppliers.find((item) => item.id === supplierId);
    if (!supplier) return;
    const alreadyLinked = supplier.products.some((product) => product.finalProductCodes.includes(activeProductKey));
    if (alreadyLinked) {
      setSelectedSupplierId(supplier.id);
      setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
      emitSuccessFeedback('Este proveedor ya estaba asociado al producto.');
      return;
    }
    const now = new Date().toISOString();
    const linkedProduct = buildLinkedProductForActiveProduct();
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => item.id === supplier.id
          ? {
              ...item,
              categories: Array.from(new Set([...item.categories, linkedProduct.category])),
              products: [linkedProduct, ...item.products],
              updatedAt: now,
            }
          : item),
      };
    });
    setSelectedSupplierId(supplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
    setExpandedProductIds((prev) => Array.from(new Set([...prev, productKeyFor(supplier.id, linkedProduct.id)])));
    setProductDraft(emptyProductFormDraft());
    confirmSave('Proveedor asociado al producto.');
  };

  const addSupplier = () => {
    if (!clean(supplierDraft.name)) {
      alert('Pon al menos el nombre del proveedor.');
      return;
    }
    const now = new Date().toISOString();
    const nextSupplier: Supplier = {
      id: uid('sup'),
      ...supplierDraft,
      categories: [],
      products: [],
      createdAt: now,
      updatedAt: now,
    };
    setState((prev) => {
      const base = normalizeState(prev);
      return { ...base, suppliers: [nextSupplier, ...base.suppliers] };
    });
    setSelectedSupplierId(nextSupplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, nextSupplier.id])));
    setEntryDraft((prev) => ({ ...prev, supplierId: nextSupplier.id }));
    setSupplierDraft(emptySupplierFormDraft());
    confirmSave('Proveedor creado.');
  };

  const addInternalSupplier = () => {
    const existing = suppliers.find((supplier) => supplier.name.toLowerCase() === 'solaris interno');
    if (existing) {
      const alreadyLinked = existing.products.some((product) => activeProductKey && product.finalProductCodes.includes(activeProductKey));
      if (activeProductKey && !alreadyLinked) {
        const now = new Date().toISOString();
        const internalProduct: SupplierProduct = {
          id: uid('spr'),
          name: 'Acondicionamiento interno',
          reference: 'SOLARIS-INTERNO',
          category: 'acondicionamiento',
          unit: 'Servicio interno',
          notes: 'Usar cuando el acondicionamiento o montaje final lo realiza Solaris.',
          finalProductCodes: [activeProductKey],
          technicalSheets: [],
          certificates: [],
        };
        setState((prev) => {
          const base = normalizeState(prev);
          return {
            ...base,
            suppliers: base.suppliers.map((supplier) => supplier.id === existing.id
              ? {
                  ...supplier,
                  categories: Array.from(new Set([...supplier.categories, 'acondicionamiento'])),
                  products: [internalProduct, ...supplier.products],
                  updatedAt: now,
                }
              : supplier),
          };
        });
        setExpandedProductIds((prev) => Array.from(new Set([...prev, productKeyFor(existing.id, internalProduct.id)])));
      }
      setSelectedSupplierId(existing.id);
      setExpandedSupplierIds((prev) => Array.from(new Set([...prev, existing.id])));
      setEntryDraft((prev) => ({ ...prev, supplierId: existing.id }));
      confirmSave('Solaris interno asociado.');
      return;
    }
    const now = new Date().toISOString();
    const internalSupplier: Supplier = {
      id: uid('sup'),
      name: 'Solaris interno',
      fiscalName: 'Solaris',
      taxId: '',
      sanitaryRegister: '',
      address: '',
      contactName: '',
      phone: '',
      email: '',
      categories: ['fabricacion', 'acondicionamiento'],
      notes: 'Responsable interno para fabricación, montaje o acondicionamiento realizados por Solaris.',
      contracts: [],
      products: [
        {
          id: uid('spr'),
          name: 'Acondicionamiento interno',
          reference: 'SOLARIS-INTERNO',
          category: 'acondicionamiento',
          unit: 'Servicio interno',
          notes: 'Usar cuando el acondicionamiento o montaje final lo realiza Solaris.',
          finalProductCodes: activeProductKey ? [activeProductKey] : [],
          technicalSheets: [],
          certificates: [],
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    setState((prev) => {
      const base = normalizeState(prev);
      return { ...base, suppliers: [internalSupplier, ...base.suppliers] };
    });
    setSelectedSupplierId(internalSupplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, internalSupplier.id])));
    setExpandedProductIds((prev) => Array.from(new Set([...prev, productKeyFor(internalSupplier.id, internalSupplier.products[0].id)])));
    setEntryDraft((prev) => ({
      ...prev,
      supplierId: internalSupplier.id,
      supplierProductId: internalSupplier.products[0].id,
      stage: 'acondicionamiento',
    }));
    confirmSave('Solaris interno añadido como responsable.');
  };

  const addSupplierProduct = (supplierOverride?: Supplier) => {
    const supplier = supplierOverride || selectedSupplier;
    if (!supplier) {
      alert('Crea o selecciona un proveedor primero.');
      return;
    }
    if (!clean(productDraft.name)) {
      alert('Pon el nombre del producto o material suministrado.');
      return;
    }
    const now = new Date().toISOString();
    const nextProduct: SupplierProduct = {
      id: uid('spr'),
      ...productDraft,
      finalProductCodes: Array.from(new Set([
        ...productDraft.finalProductCodes.map(productKey).filter(Boolean),
        activeProductKey,
      ].filter(Boolean))),
    };
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => item.id === supplier.id
          ? {
              ...item,
              categories: Array.from(new Set([...item.categories, productDraft.category])),
              products: [nextProduct, ...item.products],
              updatedAt: now,
            }
          : item),
      };
    });
    setEntryDraft((prev) => ({
      ...prev,
      supplierId: supplier.id,
      supplierProductId: nextProduct.id,
      stage: productDraft.category,
    }));
    setSelectedSupplierId(supplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
    setExpandedProductIds((prev) => Array.from(new Set([...prev, productKeyFor(supplier.id, nextProduct.id)])));
    setExpandedCreateBlockIds((prev) => prev.filter((id) => id !== documentBlockKeyFor('create-product', supplier.id)));
    setProductDraft(emptyProductFormDraft());
    confirmSave('Producto del proveedor guardado.');
  };

  const addLot = () => {
    if (!clean(lotDraft.productName) || !clean(lotDraft.lotNumber)) {
      alert('Pon el producto final y el número de lote.');
      return;
    }
    const id = masterLotKey(lotDraft.productName, lotDraft.lotNumber);
    if (id.endsWith('|')) return alert('Introduce un número de lote válido.');
    const alreadyExists = allLots.some(lot => keyOf(lot) === id) || deleted.includes(id);
    if (alreadyExists) {
      alert('Ese lote ya existe para este producto. Ábrelo y asocia los proveedores ahí.');
      return;
    }
    const now = new Date().toISOString();
    const meta = lotProductMetaFor(lotDraft.productName);
    const primaryQuantity = clean(lotDraft.deliveryNoteQuantity) || clean(lotDraft.quantity);
    const calculatedBoxes = boxCountFor(lotDraft.productName, primaryQuantity);
    const nextLot: FinalLot = {
      id: 'canet_' + id.replace('|', '_'),
      ...lotDraft,
      productName: PRODUCT_LABELS_BY_CODE[productKey(lotDraft.productName)] || lotDraft.productName,
      quantity: primaryQuantity,
      deliveryNoteQuantity: clean(lotDraft.deliveryNoteQuantity) || primaryQuantity,
      quantityUnit: lotDraft.quantityUnit || (meta?.vialsPerBox > 0 ? 'viales' : meta?.mode === 'KIT' ? 'kits' : 'unidades'),
      calculatedBoxes,
      status: 'abierto',
      processSteps: DEFAULT_PROCESS,
      entries: [],
      analyses: [],
      createdAt: now,
      updatedAt: now,
    };
    setState((prev) => {
      const base = normalizeState(prev);
      let nextSuppliers = base.suppliers;
      let lotWithProviders = nextLot;
      const finalProductCode = productKey(nextLot.productName);

      lotProviderDrafts
        .filter((draft) => !!clean(draft.supplierId))
        .forEach((draft) => {
          const supplier = nextSuppliers.find((item) => item.id === draft.supplierId);
          if (!supplier) return;
          const existingProduct = supplier.products.find((product) => (
            product.finalProductCodes.includes(finalProductCode)
            && (!draft.category || product.category === draft.category)
          )) || supplier.products.find((product) => product.finalProductCodes.includes(finalProductCode));
          const supplierProduct: SupplierProduct = existingProduct || {
            id: uid('spr'),
            name: clean(draft.suppliedName) || `Aporte para ${nextLot.productName}`,
            reference: clean(draft.reference),
            category: draft.category,
            unit: clean(draft.unit) || nextLot.quantityUnit || 'unidades',
            notes: clean(draft.notes),
            finalProductCodes: [finalProductCode],
            technicalSheets: [],
            certificates: [],
          };
          const nextEntry: TraceabilityEntry = {
            id: uid('ent'),
            supplierId: supplier.id,
            supplierProductId: supplierProduct.id,
            stage: supplierProduct.category,
            deliveryDate: nextLot.deliveryDate,
            albaranNumber: nextLot.albaranNumber,
            solarisInvoiceNumber: nextLot.zohoInvoiceNumber,
            deliveryNoteQuantity: nextLot.deliveryNoteQuantity,
            quantity: nextLot.quantity,
            quantityMatchesInvoice: '',
            quantityDifference: '',
            quantityCheckNotes: '',
            supplierLot: nextLot.lotNumber,
            finalLotId: nextLot.id,
            expiryDate: nextLot.expiryDate,
            bestBeforeDate: nextLot.expiryDate,
            notes: clean(draft.notes),
            attachments: emptyAttachments(),
            createdAt: now,
            updatedAt: now,
          };

          lotWithProviders = {
            ...lotWithProviders,
            processSteps: Array.from(new Set([...lotWithProviders.processSteps, supplierProduct.category])),
            entries: [nextEntry, ...lotWithProviders.entries],
          };

          if (!existingProduct) {
            nextSuppliers = nextSuppliers.map((item) => item.id === supplier.id
              ? {
                  ...item,
                  categories: Array.from(new Set([...item.categories, supplierProduct.category])),
                  products: [supplierProduct, ...item.products],
                  updatedAt: now,
                }
              : item);
          }
        });

      return { ...base, suppliers: nextSuppliers, lots: [lotWithProviders, ...base.lots] };
    });
    updateMaster(nextLot, {
      fecha_alta: nextLot.deliveryDate, fecha_caducidad: nextLot.expiryDate, notas: nextLot.processNotes,
      viales_recibidos: primaryQuantity, origen_dossier_trazabilidad: 'SI',
    });
    setSelectedLotId(nextLot.id);
    setSelectedGuidedLotId(nextLot.id);
    setExpandedLotIds((prev) => Array.from(new Set([...prev, nextLot.id])));
    setLotDraft(emptyLotFormDraft(selectedProduct?.label || ''));
    setShowGuidedLotPanel(false);
    setLotProviderDrafts([emptyGuidedLotProviderDraft()]);
    confirmSave('Lote final creado.');
  };

  const addProviderToGuidedLot = () => {
    const lot = selectedGuidedLot;
    const supplier = suppliers.find((item) => item.id === guidedLotProviderDraft.supplierId);
    if (!lot || !supplier) {
      alert('Selecciona un lote y un proveedor.');
      return;
    }
    const now = new Date().toISOString();
    const finalProductCode = productKey(lot.productName);
    const existingProduct = supplier.products.find((product) => (
      product.finalProductCodes.includes(finalProductCode)
      && (!guidedLotProviderDraft.category || product.category === guidedLotProviderDraft.category)
    )) || supplier.products.find((product) => product.finalProductCodes.includes(finalProductCode));
    const supplierProduct: SupplierProduct = existingProduct || {
      id: uid('spr'),
      name: clean(guidedLotProviderDraft.suppliedName) || `Aporte para ${lot.productName}`,
      reference: clean(guidedLotProviderDraft.reference),
      category: guidedLotProviderDraft.category,
      unit: clean(guidedLotProviderDraft.unit) || lot.quantityUnit || 'unidades',
      notes: clean(guidedLotProviderDraft.notes),
      finalProductCodes: [finalProductCode],
      technicalSheets: [],
      certificates: [],
    };
    const nextEntry: TraceabilityEntry = {
      id: uid('ent'),
      supplierId: supplier.id,
      supplierProductId: supplierProduct.id,
      stage: supplierProduct.category,
      deliveryDate: lot.deliveryDate,
      albaranNumber: lot.albaranNumber,
      solarisInvoiceNumber: lot.zohoInvoiceNumber,
      deliveryNoteQuantity: lot.deliveryNoteQuantity,
      quantity: lot.quantity,
      quantityMatchesInvoice: '',
      quantityDifference: '',
      quantityCheckNotes: '',
      supplierLot: lot.lotNumber,
      finalLotId: lot.id,
      expiryDate: lot.expiryDate,
      bestBeforeDate: lot.expiryDate,
      notes: clean(guidedLotProviderDraft.notes),
      attachments: emptyAttachments(),
      createdAt: now,
      updatedAt: now,
    };

    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => {
          if (item.id !== supplier.id) return item;
          const products = existingProduct
            ? item.products
            : [supplierProduct, ...item.products];
          return {
            ...item,
            categories: Array.from(new Set([...item.categories, supplierProduct.category])),
            products,
            updatedAt: now,
          };
        }),
        lots: base.lots.map((item) => item.id === lot.id
          ? {
              ...item,
              processSteps: Array.from(new Set([...item.processSteps, supplierProduct.category])),
              entries: [nextEntry, ...item.entries],
              updatedAt: now,
            }
          : item),
      };
    });
    setGuidedLotProviderDraft(emptyGuidedLotProviderDraft());
    setSelectedSupplierId(supplier.id);
    confirmSave('Proveedor asociado al lote.');
  };

  const addSupplierProductLot = (supplier: Supplier, product: SupplierProduct) => {
    const draft = lotDraftFor(supplier, product);
    if (!clean(draft.lotNumber)) {
      alert('Pon el número de lote.');
      return;
    }
    const now = new Date().toISOString();
    const productName = clean(draft.finalProductName) || product.name;
    const quantityLine = [
      clean(draft.deliveryNoteQuantity) ? `Cantidad en albarán: ${clean(draft.deliveryNoteQuantity)}` : '',
      clean(draft.receivedQuantity) ? `Cantidad entregada: ${clean(draft.receivedQuantity)}` : '',
    ].filter(Boolean).join(' · ');
    const processNotes = [quantityLine, clean(draft.notes)].filter(Boolean).join('\n');
    const id = masterLotKey(productName, draft.lotNumber);
    const existingLot = allLots.find(lot => keyOf(lot) === id);
    const nextLotId = existingLot?.id || 'canet_' + id.replace('|', '_');
    const nextEntry: TraceabilityEntry = {
      id: uid('ent'),
      supplierId: supplier.id,
      supplierProductId: product.id,
      stage: product.category,
      deliveryDate: clean(draft.deliveryDate),
      albaranNumber: clean(draft.albaranNumber),
      solarisInvoiceNumber: clean(draft.solarisInvoiceNumber),
      deliveryNoteQuantity: clean(draft.deliveryNoteQuantity),
      quantity: clean(draft.receivedQuantity),
      quantityMatchesInvoice: clean(draft.quantityMatchesInvoice),
      quantityDifference: clean(draft.quantityDifference),
      quantityCheckNotes: clean(draft.quantityCheckNotes),
      supplierLot: clean(draft.lotNumber),
      finalLotId: nextLotId,
      expiryDate: clean(draft.expiryDate),
      bestBeforeDate: clean(draft.expiryDate),
      notes: processNotes,
      attachments: draft.attachments,
      createdAt: now,
      updatedAt: now,
    };

    setState((prev) => {
      const base = normalizeState(prev);
      const match = base.lots.find((lot) => (
        productKey(lot.productName) === productKey(productName)
        && clean(lot.lotNumber).toLowerCase() === clean(draft.lotNumber).toLowerCase()
      ));
      if (match) {
        return {
          ...base,
          lots: base.lots.map((lot) => lot.id === match.id
            ? {
                ...lot,
                productName,
                quantity: clean(draft.receivedQuantity) || lot.quantity,
                manufactureDate: clean(draft.manufactureDate) || lot.manufactureDate,
                expiryDate: clean(draft.expiryDate) || lot.expiryDate,
                processNotes: [lot.processNotes, processNotes].filter(Boolean).join('\n'),
                processSteps: Array.from(new Set([...lot.processSteps, product.category])),
                entries: [nextEntry, ...lot.entries],
                updatedAt: now,
              }
            : lot),
        };
      }
      const nextLot: FinalLot = {
        id: nextLotId,
        productName,
        lotNumber: clean(draft.lotNumber),
        quantity: clean(draft.receivedQuantity),
        quantityUnit: product.unit || selectedProductQuantityUnit,
        deliveryDate: clean(draft.deliveryDate),
        albaranNumber: clean(draft.albaranNumber),
        zohoPurchaseOrder: '',
        zohoInvoiceNumber: clean(draft.solarisInvoiceNumber),
        deliveryNoteQuantity: clean(draft.deliveryNoteQuantity),
        calculatedBoxes: boxCountFor(productName, clean(draft.receivedQuantity)),
        status: 'abierto',
        manufactureDate: clean(draft.manufactureDate),
        expiryDate: clean(draft.expiryDate),
        processNotes,
        processSteps: [product.category],
        attachments: draft.attachments,
        entries: [nextEntry],
        analyses: [],
        createdAt: now,
        updatedAt: now,
      };
      return { ...base, lots: [nextLot, ...base.lots] };
    });
    setSelectedSupplierId(supplier.id);
    setSelectedLotId(nextLotId);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
    setExpandedProductIds((prev) => Array.from(new Set([...prev, productKeyFor(supplier.id, product.id)])));
    setExpandedLotIds((prev) => Array.from(new Set([...prev, nextLotId])));
    setExpandedCreateBlockIds((prev) => prev.filter((id) => id !== documentBlockKeyFor('create-lot', supplier.id, product.id)));
    setSupplierLotDrafts((prev) => ({
      ...prev,
      [draftKeyFor(supplier.id, product.id)]: emptySupplierLotDraft(product.name),
    }));
    setSelectedGuidedLotId(nextLotId);
    confirmSave(existingLot ? 'Entrada añadida al lote existente.' : 'Lote final creado.');
  };

  const addEntry = () => {
    const lot = selectedLot;
    if (!lot) {
      alert('Crea o selecciona un lote final primero.');
      return;
    }
    if (!clean(entryDraft.supplierId) || !clean(entryDraft.supplierProductId)) {
      alert('Selecciona proveedor y producto/material suministrado.');
      return;
    }
    const now = new Date().toISOString();
    const nextEntry: TraceabilityEntry = {
      id: uid('ent'),
      ...entryDraft,
      finalLotId: lot.id,
      createdAt: now,
      updatedAt: now,
    };
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((item) => item.id === lot.id
          ? { ...item, entries: [nextEntry, ...item.entries], updatedAt: now }
          : item),
      };
    });
    setEntryDraft({
      supplierId: entryDraft.supplierId,
      supplierProductId: '',
      stage: entryDraft.stage,
      deliveryDate: '',
      albaranNumber: '',
      solarisInvoiceNumber: '',
      deliveryNoteQuantity: '',
      quantity: '',
      quantityMatchesInvoice: '',
      quantityDifference: '',
      quantityCheckNotes: '',
      supplierLot: '',
      expiryDate: '',
      bestBeforeDate: '',
      notes: '',
      attachments: emptyAttachments(),
    });
    confirmSave('Entrada documental añadida al lote.');
  };

  const addAnalysis = () => {
    const lot = selectedLot;
    if (!lot) {
      alert('Selecciona un lote final primero.');
      return;
    }
    if (!clean(analysisDraft.title) && analysisDraft.attachments.length === 0) {
      alert('Añade un título o un archivo de análisis.');
      return;
    }
    const now = new Date().toISOString();
    const nextAnalysis: LotAnalysis = {
      id: uid('ana'),
      title: clean(analysisDraft.title) || 'Análisis de lote',
      date: analysisDraft.date,
      result: analysisDraft.result,
      notes: analysisDraft.notes,
      attachments: analysisDraft.attachments,
      createdAt: now,
    };
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((item) => item.id === lot.id
          ? { ...item, analyses: [nextAnalysis, ...item.analyses], updatedAt: now }
          : item),
      };
    });
    setAnalysisDraft({ title: '', date: '', result: '', notes: '', attachments: [] });
    confirmSave('Análisis del lote adjuntado.');
  };

  const deleteEntry = (entryId: string) => {
    if (!selectedLot || !window.confirm('¿Eliminar esta entrada documental?')) return;
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((lot) => lot.id === selectedLot.id
          ? { ...lot, entries: lot.entries.filter((entry) => entry.id !== entryId), updatedAt: new Date().toISOString() }
          : lot),
      };
    });
  };

  const editSupplier = (supplier: Supplier) => {
    setEditingSupplierId(supplier.id);
    setSupplierEditDraft({
      name: supplier.name,
      fiscalName: supplier.fiscalName,
      taxId: supplier.taxId,
      sanitaryRegister: supplier.sanitaryRegister,
      address: supplier.address,
      contactName: supplier.contactName,
      phone: supplier.phone,
      email: supplier.email,
      notes: supplier.notes,
      contracts: supplier.contracts,
    });
    setSelectedSupplierId(supplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
  };

  const saveSupplierEdit = () => {
    if (!editingSupplierId) return;
    if (!clean(supplierEditDraft.name)) {
      alert('El proveedor necesita nombre.');
      return;
    }
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => item.id === editingSupplierId
          ? {
              ...item,
              name: clean(supplierEditDraft.name),
              fiscalName: clean(supplierEditDraft.fiscalName),
              taxId: clean(supplierEditDraft.taxId),
              sanitaryRegister: clean(supplierEditDraft.sanitaryRegister),
              address: clean(supplierEditDraft.address),
              contactName: clean(supplierEditDraft.contactName),
              phone: clean(supplierEditDraft.phone),
              email: clean(supplierEditDraft.email),
              notes: clean(supplierEditDraft.notes),
              contracts: supplierEditDraft.contracts,
              updatedAt: new Date().toISOString(),
            }
          : item),
      };
    });
    setEditingSupplierId('');
    setSupplierEditDraft(emptySupplierFormDraft());
    confirmSave('Proveedor editado.');
  };

  const deleteSupplier = (supplier: Supplier) => {
    const usedEntries = lots.reduce((total, lot) => total + lot.entries.filter((entry) => entry.supplierId === supplier.id).length, 0);
    const message = usedEntries > 0
      ? `¿Eliminar ${supplier.name}? También se eliminarán ${usedEntries} entradas asociadas en lotes.`
      : `¿Eliminar ${supplier.name}?`;
    if (!window.confirm(message)) return;
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.filter((item) => item.id !== supplier.id),
        lots: base.lots.map((lot) => ({
          ...lot,
          entries: lot.entries.filter((entry) => entry.supplierId !== supplier.id),
          updatedAt: new Date().toISOString(),
        })),
      };
    });
    if (selectedSupplierId === supplier.id) setSelectedSupplierId('');
    confirmSave('Proveedor eliminado.');
  };

  const editSupplierProduct = (supplier: Supplier, product: SupplierProduct) => {
    const key = productKeyFor(supplier.id, product.id);
    setEditingProductKey(key);
    setProductEditDraft({
      name: product.name,
      reference: product.reference,
      category: product.category,
      unit: product.unit,
      notes: product.notes,
      finalProductCodes: product.finalProductCodes,
      technicalSheets: product.technicalSheets,
      certificates: product.certificates,
    });
    setSelectedSupplierId(supplier.id);
    setExpandedSupplierIds((prev) => Array.from(new Set([...prev, supplier.id])));
    setExpandedProductIds((prev) => Array.from(new Set([...prev, key])));
  };

  const saveSupplierProductEdit = (supplier: Supplier, product: SupplierProduct) => {
    if (!clean(productEditDraft.name)) {
      alert('El producto suministrado necesita nombre.');
      return;
    }
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => {
          if (item.id !== supplier.id) return item;
          const products = item.products.map((supplierProduct) => supplierProduct.id === product.id
            ? {
                ...supplierProduct,
                name: clean(productEditDraft.name),
                reference: clean(productEditDraft.reference),
                unit: clean(productEditDraft.unit),
                category: productEditDraft.category,
                notes: clean(productEditDraft.notes),
                finalProductCodes: productEditDraft.finalProductCodes.map(productKey).filter(Boolean),
                technicalSheets: productEditDraft.technicalSheets,
                certificates: productEditDraft.certificates,
              }
            : supplierProduct);
          return {
            ...item,
            products,
            categories: Array.from(new Set(products.map((supplierProduct) => supplierProduct.category))),
            updatedAt: new Date().toISOString(),
          };
        }),
      };
    });
    setEditingProductKey('');
    setProductEditDraft(emptyProductFormDraft());
    confirmSave('Suministro editado.');
  };

  const deleteSupplierProduct = (supplier: Supplier, product: SupplierProduct) => {
    const usedEntries = lots.reduce((total, lot) => total + lot.entries.filter((entry) => entry.supplierProductId === product.id).length, 0);
    const message = usedEntries > 0
      ? `¿Eliminar ${product.name}? También se eliminarán ${usedEntries} entradas asociadas en lotes.`
      : `¿Eliminar ${product.name}?`;
    if (!window.confirm(message)) return;
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => {
          if (item.id !== supplier.id) return item;
          const products = item.products.filter((supplierProduct) => supplierProduct.id !== product.id);
          return {
            ...item,
            products,
            categories: Array.from(new Set(products.map((supplierProduct) => supplierProduct.category))),
            updatedAt: new Date().toISOString(),
          };
        }),
        lots: base.lots.map((lot) => ({
          ...lot,
          entries: lot.entries.filter((entry) => entry.supplierProductId !== product.id),
          updatedAt: new Date().toISOString(),
        })),
      };
    });
    confirmSave('Suministro eliminado.');
  };

  const editLot = (lot: FinalLot, supplier: Supplier, product: SupplierProduct, entry?: TraceabilityEntry) => {
    setEditingLotId(lot.id);
    setLotEditContext({ supplierId: supplier.id, productId: product.id });
    setLotEditDraft({
      finalProductName: lot.productName,
      lotNumber: entry?.supplierLot || lot.lotNumber,
      deliveryDate: entry?.deliveryDate || '',
      albaranNumber: entry?.albaranNumber || '',
      solarisInvoiceNumber: entry?.solarisInvoiceNumber || '',
      deliveryNoteQuantity: entry?.deliveryNoteQuantity || '',
      receivedQuantity: entry?.quantity || lot.quantity,
      quantityMatchesInvoice: entry?.quantityMatchesInvoice || '',
      quantityDifference: entry?.quantityDifference || '',
      quantityCheckNotes: entry?.quantityCheckNotes || '',
      manufactureDate: lot.manufactureDate,
      expiryDate: entry?.expiryDate || entry?.bestBeforeDate || lot.expiryDate,
      notes: entry?.notes || lot.processNotes,
      attachments: entry?.attachments || emptyAttachments(),
    });
    setSelectedLotId(lot.id);
    setExpandedLotIds((prev) => Array.from(new Set([...prev, lot.id])));
  };

  const saveLotEdit = () => {
    if (!editingLotId || !lotEditContext) return;
    if (!clean(lotEditDraft.lotNumber)) {
      alert('El lote necesita número.');
      return;
    }
    const now = new Date().toISOString();
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((item) => {
          if (item.id !== editingLotId) return item;
          const supplier = base.suppliers.find((candidate) => candidate.id === lotEditContext.supplierId);
          const product = supplier?.products.find((candidate) => candidate.id === lotEditContext.productId);
          const quantityLine = [
            clean(lotEditDraft.deliveryNoteQuantity) ? `Cantidad en albarán: ${clean(lotEditDraft.deliveryNoteQuantity)}` : '',
            clean(lotEditDraft.receivedQuantity) ? `Cantidad entregada: ${clean(lotEditDraft.receivedQuantity)}` : '',
          ].filter(Boolean).join(' · ');
          const processNotes = [quantityLine, clean(lotEditDraft.notes)].filter(Boolean).join('\n');
          return {
            ...item,
            productName: clean(lotEditDraft.finalProductName) || item.productName,
            lotNumber: clean(lotEditDraft.lotNumber) || item.lotNumber,
            quantity: clean(lotEditDraft.receivedQuantity),
            manufactureDate: clean(lotEditDraft.manufactureDate),
            expiryDate: clean(lotEditDraft.expiryDate),
            processNotes,
            processSteps: product ? Array.from(new Set([...item.processSteps, product.category])) : item.processSteps,
            entries: item.entries.map((entry) => (
              entry.supplierId === lotEditContext.supplierId && entry.supplierProductId === lotEditContext.productId
                ? {
                    ...entry,
                    stage: product?.category || entry.stage,
                    deliveryDate: clean(lotEditDraft.deliveryDate),
                    albaranNumber: clean(lotEditDraft.albaranNumber),
                    solarisInvoiceNumber: clean(lotEditDraft.solarisInvoiceNumber),
                    deliveryNoteQuantity: clean(lotEditDraft.deliveryNoteQuantity),
                    quantity: clean(lotEditDraft.receivedQuantity),
                    quantityMatchesInvoice: clean(lotEditDraft.quantityMatchesInvoice),
                    quantityDifference: clean(lotEditDraft.quantityDifference),
                    quantityCheckNotes: clean(lotEditDraft.quantityCheckNotes),
                    supplierLot: clean(lotEditDraft.lotNumber),
                    expiryDate: clean(lotEditDraft.expiryDate),
                    bestBeforeDate: clean(lotEditDraft.expiryDate),
                    notes: processNotes,
                    attachments: lotEditDraft.attachments,
                    updatedAt: now,
                  }
                : entry
            )),
            updatedAt: now,
          };
        }),
      };
    });
    setEditingLotId('');
    setLotEditContext(null);
    setLotEditDraft(emptySupplierLotDraft());
    confirmSave('Lote editado.');
  };

  const startGuidedLotEdit = (lot: FinalLot) => {
    setEditingLotId(lot.id);
    setLotEditContext(null);
    setSelectedLotId(lot.id);
    setSelectedGuidedLotId(lot.id);
  };

  const editGuided = (lot: FinalLot, patch: Partial<FinalLot>, group?: DocumentGroupKey) => {
    setState(previous => ({
      ...previous,
      lots: previous.lots.map(item => {
        if (item.id !== lot.id) return item;
        const attachments = group ? { ...item.attachments, [group]: patch.attachments[group] } : item.attachments;
        return { ...item, ...patch, attachments, updatedAt: new Date().toISOString() };
      }),
    }));
  };

  const saveGuidedLotEdit = (lot: FinalLot) => {
    updateMaster(lot, {
      fecha_alta: lot.deliveryDate, fecha_caducidad: lot.expiryDate, notas: lot.processNotes,
      viales_recibidos: lot.deliveryNoteQuantity || lot.quantity, origen_dossier_trazabilidad: 'SI',
    });
    setEditingLotId('');
    confirmSave('Lote editado.');
  };

  const startLotProviderEntryEdit = (entry: TraceabilityEntry) => {
    const supplier = suppliers.find((item) => item.id === entry.supplierId);
    const product = supplier?.products.find((item) => item.id === entry.supplierProductId);
    setEditingLotProviderEntryId(entry.id);
    setLotProviderEditDraft({
      supplierId: entry.supplierId,
      suppliedName: product?.name || entry.notes,
      reference: product?.reference || '',
      category: product?.category || entry.stage,
      unit: product?.unit || '',
      notes: entry.notes,
    });
  };

  const saveLotProviderEntryEdit = (lot: FinalLot, entry: TraceabilityEntry) => {
    const supplier = suppliers.find((item) => item.id === lotProviderEditDraft.supplierId);
    if (!supplier) {
      alert('Selecciona un proveedor.');
      return;
    }
    const now = new Date().toISOString();
    const finalProductCode = productKey(lot.productName);
    const existingProduct = supplier.products.find((product) => (
      product.id === entry.supplierProductId
      || (
        product.finalProductCodes.includes(finalProductCode)
        && product.category === lotProviderEditDraft.category
        && clean(product.name).toLowerCase() === clean(lotProviderEditDraft.suppliedName).toLowerCase()
      )
    ));
    const supplierProduct: SupplierProduct = existingProduct || {
      id: uid('spr'),
      name: clean(lotProviderEditDraft.suppliedName) || `Aporte para ${lot.productName}`,
      reference: clean(lotProviderEditDraft.reference),
      category: lotProviderEditDraft.category,
      unit: clean(lotProviderEditDraft.unit) || lot.quantityUnit || 'unidades',
      notes: clean(lotProviderEditDraft.notes),
      finalProductCodes: [finalProductCode],
      technicalSheets: [],
      certificates: [],
    };

    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        suppliers: base.suppliers.map((item) => {
          if (item.id !== supplier.id) return item;
          const products = existingProduct
            ? item.products.map((product) => product.id === existingProduct.id
              ? {
                  ...product,
                  name: clean(lotProviderEditDraft.suppliedName) || product.name,
                  reference: clean(lotProviderEditDraft.reference),
                  category: lotProviderEditDraft.category,
                  unit: clean(lotProviderEditDraft.unit) || product.unit,
                  notes: clean(lotProviderEditDraft.notes),
                  finalProductCodes: Array.from(new Set([...product.finalProductCodes, finalProductCode])),
                }
              : product)
            : [supplierProduct, ...item.products];
          return {
            ...item,
            categories: Array.from(new Set([...item.categories, supplierProduct.category])),
            products,
            updatedAt: now,
          };
        }),
        lots: base.lots.map((item) => item.id === lot.id
          ? {
              ...item,
              processSteps: Array.from(new Set([...item.processSteps, supplierProduct.category])),
              entries: item.entries.map((candidate) => candidate.id === entry.id
                ? {
                    ...candidate,
                    supplierId: supplier.id,
                    supplierProductId: supplierProduct.id,
                    stage: supplierProduct.category,
                    notes: clean(lotProviderEditDraft.notes),
                    updatedAt: now,
                  }
                : candidate),
              updatedAt: now,
            }
          : item),
      };
    });
    setEditingLotProviderEntryId('');
    setLotProviderEditDraft(emptyGuidedLotProviderDraft());
    confirmSave('Proveedor del lote editado.');
  };

  const deleteLotProviderEntry = (lot: FinalLot, entry: TraceabilityEntry) => {
    if (!window.confirm('¿Quitar este proveedor de este lote?')) return;
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((item) => item.id === lot.id
          ? {
              ...item,
              entries: item.entries.filter((candidate) => candidate.id !== entry.id),
              updatedAt: new Date().toISOString(),
            }
          : item),
      };
    });
    confirmSave('Proveedor quitado del lote.');
  };

  const deleteAnalysis = (analysisId: string) => {
    if (!selectedLot || !window.confirm('¿Eliminar este análisis del lote?')) return;
    setState((prev) => {
      const base = normalizeState(prev);
      return {
        ...base,
        lots: base.lots.map((lot) => lot.id === selectedLot.id
          ? { ...lot, analyses: lot.analyses.filter((analysis) => analysis.id !== analysisId), updatedAt: new Date().toISOString() }
          : lot),
      };
    });
  };

  const downloadLotPdf = (lot: FinalLot) => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const margin = 36;
    const entryDetails = lot.entries.map((entry) => {
      const supplier = suppliers.find((item) => item.id === entry.supplierId);
      const product = supplier?.products.find((item) => item.id === entry.supplierProductId);
      return {
        entry,
        supplier,
        product,
        stage: product?.category || entry.stage,
        unit: clean(product?.unit),
      };
    });
    const deliveryNoteQuantities = entryDetails
      .map(({ entry, unit }) => [entry.deliveryNoteQuantity || '-', unit].filter(Boolean).join(' '))
      .join('\n') || [lot.deliveryNoteQuantity || '-', lot.quantityUnit].filter(Boolean).join(' ');
    const deliveredQuantities = entryDetails
      .map(({ entry, unit }) => [entry.quantity || lot.quantity || '-', unit].filter(Boolean).join(' '))
      .join('\n') || [lot.quantity || '-', lot.quantityUnit].filter(Boolean).join(' ');
    const receptionFormats = Array.from(new Set([...entryDetails.map((detail) => detail.unit), lot.quantityUnit].filter(Boolean))).join(', ') || '-';

    doc.setFontSize(18);
    doc.text('Dossier de trazabilidad', margin, 42);
    doc.setFontSize(10);
    doc.text(`Producto: ${safePdfText(lot.productName)} · Lote: ${safePdfText(lot.lotNumber)}`, margin, 62);
    doc.text(`Generado: ${new Date().toLocaleString('es-ES')}`, margin, 78);

    autoTable(doc, {
      startY: 98,
      head: [['Campo', 'Valor']],
      body: [
        ['Producto final', safePdfText(lot.productName)],
        ['Lote final', safePdfText(lot.lotNumber)],
        ['Cantidades en albarán', safePdfText(deliveryNoteQuantities) || '-'],
        ['Cantidades entregadas', safePdfText(deliveredQuantities) || '-'],
        ['Albarán', safePdfText(lot.albaranNumber) || '-'],
        ['Orden de compra Zoho', safePdfText(lot.zohoPurchaseOrder) || '-'],
        ['Factura Zoho / Solaris', safePdfText(lot.zohoInvoiceNumber) || '-'],
        ['Cajas calculadas', boxCountFor(lot.productName, lot.deliveryNoteQuantity || lot.quantity) || '-'],
        ['Formato de recepción', safePdfText(receptionFormats) || '-'],
        ['Fecha montaje/fabricación', safePdfText(lot.manufactureDate) || '-'],
        ['Caducidad / consumo preferente final', safePdfText(lot.expiryDate) || '-'],
      ],
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 5 },
      headStyles: { fillColor: [15, 118, 110] },
    });

    autoTable(doc, {
      startY: (doc as any).lastAutoTable.finalY + 18,
      head: [['Proveedor', 'Registro sanitario', 'Producto suministrado', 'Referencia', 'Tipo', 'Unidad/formato']],
      body: entryDetails.map(({ supplier, product, stage }) => [
        supplier?.name || '-',
        supplier?.sanitaryRegister || '-',
        product?.name || '-',
        product?.reference || '-',
        labelForCategory(stage),
        product?.unit || '-',
      ]),
      theme: 'grid',
      styles: { fontSize: 7, cellPadding: 4 },
      headStyles: { fillColor: [15, 118, 110] },
    });

    autoTable(doc, {
      startY: (doc as any).lastAutoTable.finalY + 18,
      head: [['Etapa', 'Albarán', 'Lote proveedor', 'Fecha entrega', 'Cantidad en albarán', 'Cantidad entregada', 'Cad./cons.', 'Factura Solaris', 'Corresponde', 'Diferencia', 'Observación', 'Adjuntos']],
      body: entryDetails.map(({ entry, stage, unit }) => [
        labelForCategory(stage),
        entry.albaranNumber || '-',
        entry.supplierLot || '-',
        entry.deliveryDate || '-',
        [entry.deliveryNoteQuantity || '-', unit].filter(Boolean).join(' '),
        [entry.quantity || '-', unit].filter(Boolean).join(' '),
        entry.expiryDate || entry.bestBeforeDate || '-',
        entry.solarisInvoiceNumber || '-',
        labelForQuantityMatch(entry.quantityMatchesInvoice),
        entry.quantityDifference || '-',
        safePdfText(entry.quantityCheckNotes) || '-',
        String(fileCount(entry)),
      ]),
      theme: 'grid',
      styles: { fontSize: 6, cellPadding: 3, overflow: 'linebreak' },
      headStyles: { fillColor: [31, 41, 55] },
      columnStyles: { 10: { cellWidth: 115 } },
    });

    const lotBaseFiles = DOCUMENT_GROUPS.flatMap((group) => (lot.attachments[group.key] || []).map((file) => [
      'Lote base',
      group.label,
      file.name,
      file.url,
    ]));
    const entryFiles = lot.entries.flatMap((entry) => {
      const supplier = suppliers.find((item) => item.id === entry.supplierId);
      const product = supplier?.products.find((item) => item.id === entry.supplierProductId);
      const title = `${supplier?.name || '-'} / ${product?.name || '-'} / ${entry.supplierLot || '-'}`;
      return DOCUMENT_GROUPS.flatMap((group) => (entry.attachments[group.key] || []).map((file) => [
        title,
        group.label,
        file.name,
        file.url,
      ]));
    });

    if (lotBaseFiles.length > 0 || entryFiles.length > 0) {
      autoTable(doc, {
        startY: (doc as any).lastAutoTable.finalY + 18,
        head: [['Entrada', 'Tipo documental', 'Archivo adjunto', 'URL']],
        body: [...lotBaseFiles, ...entryFiles],
        theme: 'striped',
        styles: { fontSize: 6, cellPadding: 3, overflow: 'linebreak' },
        headStyles: { fillColor: [15, 118, 110] },
        columnStyles: { 3: { cellWidth: 230 } },
      });
    }

    if (lot.analyses.length > 0) {
      autoTable(doc, {
        startY: (doc as any).lastAutoTable.finalY + 18,
        head: [['Análisis lote final', 'Fecha', 'Resultado', 'Archivos']],
        body: lot.analyses.map((analysis) => [
          analysis.title,
          analysis.date || '-',
          analysis.result || '-',
          analysis.attachments.map((file) => file.name).join(', ') || '-',
        ]),
        theme: 'grid',
        styles: { fontSize: 7, cellPadding: 4 },
        headStyles: { fillColor: [124, 45, 18] },
      });
    }

    const linked = documents.get(keyOf(lot)) || [];
    const history = linked.flatMap(document => document.damageHistory);
    if (history.length) {
      const factor = boxFactor(lot.productName);
      autoTable(doc, {
        head: [['Fecha', 'Tipo de daño', 'Viales', 'Equivalencia', 'Comentario', 'Registrado por']],
        body: history.map(entry => [new Date(entry.createdAt).toLocaleDateString('es-ES'),
          entry.kind === 'envio' ? 'Envío' : 'Producción', entry.quantity, damageBoxEquivalent(entry.quantity, factor) || '—', entry.comment, entry.createdBy]),
        styles: { fontSize: 8, cellPadding: 5 },
      });
    }
    doc.save(`dossier-trazabilidad-${lot.productName}-${lot.lotNumber}.pdf`.replace(/[^\w.-]+/g, '-').toLowerCase());
  };

  const downloadSupplierPdf = (supplier: Supplier) => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const margin = 36;
    doc.setFontSize(18);
    doc.text(`Carpeta proveedor: ${safePdfText(supplier.name)}`, margin, 42);
    doc.setFontSize(10);
    doc.text(`Generado: ${new Date().toLocaleString('es-ES')}`, margin, 60);

    autoTable(doc, {
      startY: 82,
      head: [['Campo', 'Valor']],
      body: [
        ['Proveedor', safePdfText(supplier.name)],
        ['Razón social', safePdfText(supplier.fiscalName) || '-'],
        ['NIF/CIF', safePdfText(supplier.taxId) || '-'],
        ['Registro sanitario', safePdfText(supplier.sanitaryRegister) || '-'],
        ['Dirección', safePdfText(supplier.address) || '-'],
        ['Teléfono', safePdfText(supplier.phone) || '-'],
        ['Email', safePdfText(supplier.email) || '-'],
        ['Contratos adjuntos', String(supplier.contracts.length)],
      ],
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 5 },
      headStyles: { fillColor: [15, 118, 110] },
    });

    if (supplier.contracts.length > 0) {
      autoTable(doc, {
        startY: (doc as any).lastAutoTable.finalY + 16,
        head: [['Contrato / documento proveedor', 'URL']],
        body: supplier.contracts.map((file) => [file.name, file.url]),
        theme: 'striped',
        styles: { fontSize: 7, cellPadding: 4, overflow: 'linebreak' },
        headStyles: { fillColor: [15, 118, 110] },
        columnStyles: { 1: { cellWidth: 330 } },
      });
    }

    doc.save(`carpeta-proveedor-${supplier.name}.pdf`.replace(/[^\w.-]+/g, '-').toLowerCase());
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 md:px-6">
        {unavailable && <p role="status">Esperando los datos de Trazabilidad, Canet y Albaranes para habilitar la edición…</p>}
        <div className="sticky top-2 z-20 grid gap-2 empty:hidden md:grid-cols-2">
          {[
            { label: 'Productos', save: productsRead },
            { label: 'Dossier de trazabilidad', save: dossierSave },
            { label: 'Lotes de Canet', save: canetSave },
            { label: 'Historial de dañados', save: albaranes.save },
            { label: 'Ensamblaje', save: closureSave },
            { label: 'Archivo', save: archiveSave },
            { label: 'Bajas', save: deletedSave },
          ].map(({ label, save }) => (
            (['error', 'saving'].includes(save.status) || save.syncError) && (
              <section key={label} aria-label={label} className="rounded-xl border bg-white p-2 shadow-sm">
                <h2 className="mb-1 text-xs font-bold text-slate-800">{label}</h2>
                <SharedSaveStatus persistence={save} />
              </section>
            )
          ))}
        </div>
        {[dossierSave, canetSave, closureSave, archiveSave, albaranes.save].some(save => save.status === 'saved') &&
          [dossierSave, canetSave, closureSave, archiveSave, albaranes.save].every(save => !save.syncError && ['idle', 'saved'].includes(save.status)) &&
          <p role="status" className="text-sm font-bold text-teal-800">Cambios guardados en el servidor.</p>}
        <div className="rounded-2xl border border-teal-100 bg-white p-5 shadow-sm">
          <h1 className="text-2xl font-black text-slate-950">Trazabilidad</h1>
          <p className="mt-1 text-sm font-medium text-slate-600">Elige un producto y abre su lote para registrar daños, consultar documentos o finalizar el ensamblaje.</p>
          <details className="mt-3 rounded-xl border border-slate-200">
            <summary className="cursor-pointer px-4 py-3 text-sm font-bold text-teal-800">Informes mensuales de albaranes y daños · PDF y Excel</summary>
            {unavailable ? <p className="px-4 pb-3">Esperando los datos del informe…</p> :
              <MonthlyLotReports products={albaranes.products} lots={allLots} />}
          </details>
        </div>

        <section className="rounded-2xl border border-teal-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <h2 className="text-xl font-black text-slate-950">Productos y lotes</h2>
            </div>
            {selectedProduct && (
              <div className="rounded-xl border border-teal-100 bg-teal-50 px-3 py-2 text-right">
                <p className="text-[11px] font-black uppercase tracking-widest text-teal-700">Presentación</p>
                <p className="text-sm font-black text-teal-950">{selectedProductModeLabel}</p>
              </div>
            )}
          </div>

          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {productCards.map((product) => {
              const isActive = product.key === activeProductKey;
              const productLots = lots.filter((lot) => productKey(lot.productName) === product.key);
              const lotCount = productLots.length;
              const supplierCount = new Set(productLots.flatMap((lot) => lot.entries.map((entry) => entry.supplierId).filter(Boolean))).size;
              const validColor = /^#[0-9a-f]{6}$/i.test(product.color);
              return (
                <button
                  key={product.key}
                  type="button"
                  onClick={() => {
                    setSelectedProductKey(product.key);
                    setSelectedGuidedLotId('');
                    setShowGuidedLotPanel(false);
                    setLotDraft((prev) => ({
                      ...prev,
                      productName: product.label,
                      quantityUnit: product.vialsPerBox > 0 ? 'viales' : product.mode === 'KIT' ? 'kits' : 'unidades',
                      calculatedBoxes: boxCountFor(product.label, prev.deliveryNoteQuantity || prev.quantity),
                    }));
                  }}
                  style={validColor ? { borderColor: product.color } : undefined}
                  className={`min-h-[96px] rounded-2xl border p-3 text-left transition ${isActive ? 'bg-slate-950 text-white shadow-md' : 'bg-slate-50 text-slate-800 hover:bg-white'}`}
                >
                  <span className={`block text-[11px] font-black uppercase tracking-widest ${isActive ? 'text-teal-100' : 'text-slate-500'}`}>{product.mode}</span>
                  <span className="mt-1 block text-lg font-black">{product.label}</span>
                  <span className={`mt-1 block text-xs font-bold ${isActive ? 'text-slate-200' : 'text-slate-500'}`}>
                    {supplierCount} proveedor(es) · {lotCount} lote(s)
                  </span>
                </button>
              );
            })}
          </div>

          {selectedProduct && (
            <div className="mt-3 space-y-3">
              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowGuidedLotPanel((prev) => !prev);
                    setLotDraft((prev) => ({
                      ...prev,
                      productName: selectedProduct.label,
                      quantityUnit: prev.quantityUnit || selectedProductQuantityUnit,
                      calculatedBoxes: prev.calculatedBoxes || boxCountFor(selectedProduct.label, prev.deliveryNoteQuantity || prev.quantity),
                    }));
                  }}
                  className="inline-flex items-center justify-between rounded-2xl border border-slate-900 bg-slate-950 px-4 py-3 text-left text-sm font-black text-white shadow-sm hover:bg-slate-800"
                >
                  <span className="inline-flex items-center gap-2">
                    <Package size={18} />
                    Crear nuevo lote
                  </span>
                  {showGuidedLotPanel ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                </button>
              </div>

              <fieldset disabled={unavailable} className="min-w-0">
                {showGuidedLotPanel && (
                  <div className="rounded-2xl border border-slate-200 bg-white p-3">
                    <p className="text-xs font-black uppercase tracking-widest text-slate-500">Datos del nuevo lote</p>
                    <div className="mt-3 grid gap-2 md:grid-cols-4">
                      <label className="grid gap-1">
                        <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Producto maestro</span>
                        <select
                          value={activeProductKey}
                          onChange={(event) => {
                            const next = productCards.find((product) => product.key === event.target.value);
                            if (!next) return;
                            setSelectedProductKey(next.key);
                            setLotDraft((prev) => ({
                              ...prev,
                              productName: next.label,
                              quantityUnit: next.vialsPerBox > 0 ? 'viales' : next.mode === 'KIT' ? 'kits' : 'unidades',
                              calculatedBoxes: boxCountFor(next.label, prev.deliveryNoteQuantity || prev.quantity),
                            }));
                          }}
                          className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-teal-400"
                        >
                          {productCards.map((product) => <option key={product.key} value={product.key}>{product.label}</option>)}
                        </select>
                      </label>
                      <input
                        value={lotDraft.lotNumber}
                        onChange={(e) => setLotDraft((prev) => ({ ...prev, lotNumber: e.target.value }))}
                        id="new-trace-lot" placeholder="Nº lote"
                        className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                      />
                      <input
                        value={lotDraft.albaranNumber}
                        onChange={(e) => setLotDraft((prev) => ({ ...prev, albaranNumber: e.target.value }))}
                        placeholder="Nº albarán"
                        className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                      />
                      <label className="grid gap-1">
                        <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Fecha entrada</span>
                        <input
                          type="date"
                          value={lotDraft.deliveryDate}
                          onChange={(e) => setLotDraft((prev) => ({ ...prev, deliveryDate: e.target.value }))}
                          className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                        />
                      </label>
                      <input
                        value={lotDraft.zohoPurchaseOrder}
                        onChange={(e) => setLotDraft((prev) => ({ ...prev, zohoPurchaseOrder: e.target.value }))}
                        placeholder="Orden de compra Zoho"
                        className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                      />
                      <input
                        value={lotDraft.zohoInvoiceNumber}
                        onChange={(e) => setLotDraft((prev) => ({ ...prev, zohoInvoiceNumber: e.target.value }))}
                        placeholder="Factura Zoho / Solaris"
                        className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                      />
                      <label className="grid gap-1">
                        <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Cantidad según albarán ({selectedProductQuantityUnit})</span>
                        <input
                          value={lotDraft.deliveryNoteQuantity}
                          onChange={(e) => {
                            const quantity = e.target.value;
                            setLotDraft((prev) => ({
                              ...prev,
                              deliveryNoteQuantity: quantity,
                              quantity,
                              quantityUnit: selectedProductQuantityUnit,
                              calculatedBoxes: boxCountFor(selectedProduct.label, quantity),
                            }));
                          }}
                          placeholder={`En ${selectedProductQuantityUnit}`}
                          className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                        />
                      </label>
                      <label className="grid gap-1">
                        <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Cajas calculadas</span>
                        <input
                          value={boxCountFor(selectedProduct.label, lotDraft.deliveryNoteQuantity || lotDraft.quantity)}
                          readOnly
                          placeholder="Automático si aplica"
                          className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                        />
                      </label>
                      <label className="grid gap-1">
                        <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Caducidad/consumo pref.</span>
                        <input
                          type="date"
                          value={lotDraft.expiryDate}
                          onChange={(e) => setLotDraft((prev) => ({ ...prev, expiryDate: e.target.value }))}
                          className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                        />
                      </label>
                      <textarea
                        value={lotDraft.processNotes}
                        onChange={(e) => setLotDraft((prev) => ({ ...prev, processNotes: e.target.value }))}
                        placeholder="Notas del lote"
                        className="min-h-[70px] rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold outline-none focus:border-teal-400 md:col-span-3"
                      />
                    </div>
                    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <p className="text-xs font-black uppercase tracking-widest text-slate-600">Proveedores asociados a este lote</p>
                          <p className="text-xs font-semibold text-slate-500">Puedes asociar uno o varios proveedores ya dados de alta.</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setLotProviderDrafts((prev) => [...prev, emptyGuidedLotProviderDraft()])}
                          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:bg-slate-100"
                        >
                          <Plus size={14} />
                          Añadir proveedor
                        </button>
                      </div>
                      <div className="mt-3 grid gap-2">
                        {lotProviderDrafts.map((draft, index) => (
                          <div key={`new-lot-provider-${index}`} className="grid gap-2 rounded-xl border border-white bg-white p-2 md:grid-cols-[1.2fr_1fr_1fr_auto]">
                            <label className="grid gap-1">
                              <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Proveedor</span>
                              <select
                                value={draft.supplierId}
                                onChange={(event) => setLotProviderDrafts((prev) => prev.map((item, itemIndex) => (
                                  itemIndex === index ? { ...item, supplierId: event.target.value } : item
                                )))}
                                className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-teal-400"
                              >
                                <option value="">Elegir proveedor...</option>
                                {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                              </select>
                            </label>
                            <label className="grid gap-1">
                              <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Qué aporta</span>
                              <input
                                value={draft.suppliedName}
                                onChange={(event) => setLotProviderDrafts((prev) => prev.map((item, itemIndex) => (
                                  itemIndex === index ? { ...item, suppliedName: event.target.value } : item
                                )))}
                                placeholder="Viales, mezcla, cartonaje..."
                                className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400"
                              />
                            </label>
                            <label className="grid gap-1">
                              <span className="text-[11px] font-black uppercase tracking-widest text-slate-500">Tipo de aporte</span>
                              <select
                                value={draft.category}
                                onChange={(event) => setLotProviderDrafts((prev) => prev.map((item, itemIndex) => (
                                  itemIndex === index ? { ...item, category: event.target.value as SupplierCategory } : item
                                )))}
                                className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-teal-400"
                              >
                                {CATEGORY_OPTIONS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                              </select>
                            </label>
                            <button
                              type="button"
                              onClick={() => setLotProviderDrafts((prev) => prev.length <= 1 ? [emptyGuidedLotProviderDraft()] : prev.filter((_, itemIndex) => itemIndex !== index))}
                              className="mt-5 inline-flex h-10 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-3 text-rose-700 hover:bg-rose-100"
                              aria-label="Quitar proveedor"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="mt-3 rounded-xl border border-teal-100 bg-teal-50/50 p-2">
                      <button
                        type="button"
                        onClick={() => toggleExpanded(setExpandedDocumentBlockIds, documentBlockKeyFor('new-lot-docs', activeProductKey))}
                        className="inline-flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-xs font-black uppercase tracking-widest text-teal-800 hover:bg-white"
                      >
                        <span className="inline-flex items-center gap-2">
                          {expandedDocumentBlockIds.includes(documentBlockKeyFor('new-lot-docs', activeProductKey)) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          Documentos del lote
                        </span>
                        <span>{DOCUMENT_GROUPS.reduce((total, group) => total + (lotDraft.attachments[group.key]?.length || 0), 0)} adjunto(s)</span>
                      </button>
                      {expandedDocumentBlockIds.includes(documentBlockKeyFor('new-lot-docs', activeProductKey)) && (
                        <div className="mt-2 grid gap-2 md:grid-cols-3">
                          {DOCUMENT_GROUPS.map((group) => (
                            <div key={`lot-base-${group.key}`} className="rounded-xl border border-slate-100 bg-white p-3">
                              <p className="text-xs font-black uppercase tracking-widest text-slate-600">{group.label}</p>
                              <p className="mb-2 text-xs font-semibold text-slate-500">{group.hint}</p>
                              <FileUploader
                                folderPath={`traceability/lots/${activeProductKey}/${group.key}`}
                                existingFiles={lotDraft.attachments[group.key]}
                                onUploadComplete={(files) => setLotDraft((prev) => ({ ...prev, attachments: { ...prev.attachments, [group.key]: files } }))}
                                compact
                                maxSizeMB={20}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <button type="button" onClick={addLot} disabled={unavailable} className="disabled:opacity-50 mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 py-2 text-sm font-black text-white hover:bg-slate-800">
                      <Plus size={16} />
                      Crear lote
                    </button>
                  </div>

                )}
                  <div className="mt-3 rounded-2xl border border-teal-200 bg-white p-3">
                    <label className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-800">
                      <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
                      Incluir lotes archivados
                    </label>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-black uppercase tracking-widest text-teal-700">Lotes de {selectedProduct.label}</p>
                        <p className="text-sm font-semibold text-slate-600">Abre el lote y elige «Registrar daño de producción» o «Registrar daño de envío».</p>
                      </div>
                      <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-black text-teal-800">{selectedProductLots.length} lote(s)</span>
                    </div>
                    <div className="mt-3 grid gap-2">
                      {selectedProductLots.map((lot) => {
                        const draft = { ...lot, ...state.lots.find(raw => raw.id === lot.id) };
                        const isLotSelected = selectedGuidedLotId === lot.id;
                        const supplierNames = Array.from(new Set(lot.entries.map((entry) => suppliers.find((supplier) => supplier.id === entry.supplierId)?.name).filter(Boolean)));
                        return (
                          <div key={`guided-lot-${lot.id}`} className={`rounded-xl border p-3 ${isLotSelected ? 'border-teal-300 bg-teal-50/80' : 'border-slate-200 bg-slate-50'}`}>
                            <button
                              type="button"
                              onClick={() => setSelectedGuidedLotId(isLotSelected ? '' : lot.id)}
                              className="flex w-full items-start justify-between gap-3 text-left"
                            >
	                              <span>
	                                <span className="flex items-center gap-2 text-sm font-black text-slate-950">
	                                  {isLotSelected ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
	                                  Lote {lot.lotNumber}
	                                </span>
	                                <span className="mt-1 block text-xs font-semibold text-slate-600">
	                                  Albarán {lot.albaranNumber || '-'} · {lot.quantity || '-'} {lot.quantityUnit || selectedProductQuantityUnit} · {supplierNames.length} proveedor(es)
	                                </span>
	                              </span>
	                              <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-slate-600">{isArchived(archiveFor(lot)) ? 'Archivado' : master.get(keyOf(lot))?.estado === 'AGOTADO' ? 'Agotado' : lot.status}</span>
	                            </button>
	                            {isLotSelected && (
	                              <div className="mt-3 space-y-3">
	                                <div className="flex flex-wrap gap-2">
	                                  <button
	                                    type="button"
	                                    onClick={() => startGuidedLotEdit(lot)}
	                                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-black text-amber-800 hover:bg-amber-100"
	                                  >
	                                    <Edit2 size={14} />
	                                    Editar lote
                                    </button>
                                    <button type="button" onClick={() => downloadLotPdf(lot)}
                                      className="inline-flex items-center gap-2 rounded-xl border border-teal-200 bg-white px-3 py-2 text-xs font-bold text-teal-800 hover:bg-teal-50">
                                      <Download size={14} /> Descargar ficha del lote
                                    </button>

	                                </div>
	                                {editingLotId === lot.id && !lotEditContext && (
	                                  <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3">
	                                    <p className="text-xs font-black uppercase tracking-widest text-amber-800">Editar datos del lote · Guardado automático</p>
                                      <p className="mt-1 text-xs text-slate-700">El producto y el número de lote identifican sus movimientos y albaranes.</p>
                                      <div className="mt-3 grid gap-2 text-xs font-semibold text-slate-700 md:grid-cols-3">
                                        {([
                                          ['albaranNumber', 'Nº albarán'], ['zohoPurchaseOrder', 'Orden de compra Zoho'],
                                          ['zohoInvoiceNumber', 'Factura Zoho / Solaris'], ['deliveryDate', 'Fecha de entrega'],
                                          ['manufactureDate', 'Fecha de fabricación'], ['expiryDate', 'Caducidad / consumo preferente'],
                                        ] as const).map(([field, title]) => (
                                          <label key={field}>{title}
                                            <input type={field.endsWith('Date') ? 'date' : 'text'} placeholder={title}
                                              className="mt-1 block w-full rounded-lg border p-2 text-sm text-slate-950"
                                              value={draft[field] ?? ''} onChange={e => editGuided(lot, { [field]: e.target.value })} />
                                          </label>
                                        ))}
                                        <label>Cantidad según albarán ({selectedProductQuantityUnit})
                                          <input className="mt-1 block w-full rounded-lg border p-2 text-sm text-slate-950"
                                            value={draft.deliveryNoteQuantity || draft.quantity || ''} onChange={e => {
                                              const quantity = e.target.value;
                                              editGuided(lot, { deliveryNoteQuantity: quantity, quantity, quantityUnit: selectedProductQuantityUnit,
                                                calculatedBoxes: boxCountFor(lot.productName, quantity) });
                                            }} />
                                        </label>
                                        <label>Cajas calculadas
                                          <input readOnly className="mt-1 block w-full rounded-lg border p-2 text-sm text-slate-950"
                                            value={boxCountFor(lot.productName, lot.deliveryNoteQuantity || lot.quantity)} />
                                        </label>
                                        <label className="md:col-span-3">Notas del lote
                                          <textarea value={draft.processNotes || ''} onChange={e => editGuided(lot, { processNotes: e.target.value })}
                                            placeholder="Notas del lote" className="mt-1 block w-full rounded-lg border p-2 text-sm text-slate-950" />
                                        </label>
                                      </div>
                                      <div className="mt-3 rounded-xl border border-amber-100 bg-white p-2">
	                                      <button
	                                        type="button"
	                                        onClick={() => toggleExpanded(setExpandedDocumentBlockIds, documentBlockKeyFor('edit-lot-docs', lot.id))}
	                                        className="inline-flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-xs font-black uppercase tracking-widest text-amber-800 hover:bg-amber-50"
	                                      >
	                                        <span className="inline-flex items-center gap-2">
	                                          {expandedDocumentBlockIds.includes(documentBlockKeyFor('edit-lot-docs', lot.id)) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
	                                          Documentos del lote
	                                        </span>
	                                        <span>{DOCUMENT_GROUPS.reduce((total, group) => total + (lot.attachments[group.key]?.length || 0), 0)} adjunto(s)</span>
	                                      </button>
	                                      {expandedDocumentBlockIds.includes(documentBlockKeyFor('edit-lot-docs', lot.id)) && (
	                                        <div className="mt-2 grid gap-2 md:grid-cols-3">
	                                          {DOCUMENT_GROUPS.map((group) => (
	                                            <div key={`edit-lot-${lot.id}-${group.key}`} className="rounded-xl border border-slate-100 bg-white p-3">
	                                              <p className="text-xs font-black uppercase tracking-widest text-slate-600">{group.label}</p>
	                                              <p className="mb-2 text-xs font-semibold text-slate-500">{group.hint}</p>
	                                              <FileUploader
	                                                folderPath={`traceability/lots/${productKey(lot.productName) || activeProductKey}/${lot.id}/${group.key}`}
	                                                existingFiles={lot.attachments[group.key]}
	                                                onUploadComplete={(files) => editGuided(lot, { attachments: { ...lot.attachments, [group.key]: files } }, group.key)}
	                                                compact
	                                                maxSizeMB={20}
	                                              />
	                                            </div>
	                                          ))}
	                                        </div>
	                                      )}
	                                    </div>
	                                    <div className="mt-3 flex flex-wrap gap-2">
	                                      <button type="button" onClick={() => saveGuidedLotEdit(lot)} className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-sm font-black text-white hover:bg-amber-700">
	                                        <Save size={16} />
	                                        Guardar lote
	                                      </button>
	                                      <button type="button" onClick={() => setEditingLotId('')} className="rounded-xl border border-amber-200 bg-white px-4 py-2 text-sm font-black text-amber-800 hover:bg-amber-50">
	                                        Cerrar
	                                      </button>
	                                    </div>
	                                  </div>
	                                )}
	                                {lotControl(lot)}
                                <div className="grid gap-2 md:grid-cols-4">
	                                  <p className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-slate-600">Orden Zoho: {lot.zohoPurchaseOrder || '-'}</p>
                                  <p className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-slate-600">Factura: {lot.zohoInvoiceNumber || lot.entries.map(entry => entry.solarisInvoiceNumber).filter(Boolean).join(', ') || 'Sin número'}</p>
                                  <p className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-slate-600">Fecha de entrega: {lot.deliveryDate || '-'}</p>
                                  <p className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-slate-600">Caducidad: {lot.expiryDate || '-'}</p>
                                </div>
                                {DOCUMENT_GROUPS.map(group => [...lot.attachments[group.key], ...lot.entries.flatMap(entry => entry.attachments[group.key])].map(file =>
                                  <a key={group.key + file.url} href={file.url} target="_blank" rel="noreferrer" className="block text-sm font-semibold text-teal-800 underline">{group.label} · {file.name}</a>))}
                                {lot.processNotes && <p className="whitespace-pre-wrap text-sm text-slate-800">{lot.processNotes}</p>}
                                <details className="rounded-xl border border-slate-200 bg-white p-3">
                                  <summary className="cursor-pointer text-sm font-bold text-slate-800">Proveedores del lote ({supplierNames.length}) · Ver o asociar</summary>
                                  <div className="mt-2 grid gap-2 md:grid-cols-2">
	                                    {lot.entries.map((entry) => {
	                                      const supplier = suppliers.find((item) => item.id === entry.supplierId);
	                                      const product = supplier?.products.find((item) => item.id === entry.supplierProductId);
	                                      return (
	                                        <div key={entry.id} className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
	                                          {editingLotProviderEntryId === entry.id ? (
	                                            <div className="space-y-2">
	                                              <select
	                                                value={lotProviderEditDraft.supplierId}
	                                                onChange={(e) => setLotProviderEditDraft((prev) => ({ ...prev, supplierId: e.target.value }))}
	                                                className="h-9 w-full rounded-lg border border-amber-100 bg-white px-2 text-xs font-bold outline-none focus:border-amber-400"
	                                              >
	                                                <option value="">Elegir proveedor...</option>
	                                                {suppliers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
	                                              </select>
	                                              <div className="grid gap-2 sm:grid-cols-2">
	                                                <input value={lotProviderEditDraft.suppliedName} onChange={(e) => setLotProviderEditDraft((prev) => ({ ...prev, suppliedName: e.target.value }))} placeholder="Qué aporta" className="h-9 rounded-lg border border-amber-100 px-2 text-xs font-semibold outline-none focus:border-amber-400" />
	                                                <select value={lotProviderEditDraft.category} onChange={(e) => setLotProviderEditDraft((prev) => ({ ...prev, category: e.target.value as SupplierCategory }))} className="h-9 rounded-lg border border-amber-100 bg-white px-2 text-xs font-bold outline-none focus:border-amber-400">
	                                                  {CATEGORY_OPTIONS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
	                                                </select>
	                                              </div>
	                                              <textarea value={lotProviderEditDraft.notes} onChange={(e) => setLotProviderEditDraft((prev) => ({ ...prev, notes: e.target.value }))} placeholder="Notas de este proveedor en el lote" className="min-h-[52px] w-full rounded-lg border border-amber-100 px-2 py-2 text-xs font-semibold outline-none focus:border-amber-400" />
	                                              <div className="flex flex-wrap gap-2">
	                                                <button type="button" onClick={() => saveLotProviderEntryEdit(lot, entry)} className="inline-flex items-center justify-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-black text-white hover:bg-amber-700">
	                                                  <Save size={13} />
	                                                  Guardar
	                                                </button>
	                                                <button type="button" onClick={() => setEditingLotProviderEntryId('')} className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-xs font-black text-amber-800 hover:bg-amber-50">
	                                                  Cancelar
	                                                </button>
	                                              </div>
	                                            </div>
	                                          ) : (
	                                            <div className="flex items-start justify-between gap-2">
	                                              <div>
	                                                <p className="text-sm font-black text-slate-950">{supplier?.name || 'Proveedor'}</p>
                                                  {supplier && <button type="button" className="text-xs font-bold text-teal-800 underline" onClick={() => selectSupplierForProduct(supplier.id)}>Ver ficha del proveedor</button>}
	                                                <p className="text-xs font-semibold text-slate-500">{product?.name || entry.notes || '-'} · {labelForCategory(entry.stage)}</p>
	                                              </div>
	                                              <div className="flex shrink-0 items-center gap-1">
	                                                <button type="button" onClick={() => startLotProviderEntryEdit(entry)} className="rounded-lg border border-amber-200 bg-white p-1.5 text-amber-700 hover:bg-amber-50" title="Editar proveedor del lote">
	                                                  <Edit2 size={13} />
	                                                </button>
	                                                <button type="button" onClick={() => deleteLotProviderEntry(lot, entry)} className="rounded-lg border border-rose-200 bg-white p-1.5 text-rose-700 hover:bg-rose-50" title="Quitar proveedor del lote">
	                                                  <Trash2 size={13} />
	                                                </button>
	                                              </div>
	                                            </div>
	                                          )}
	                                        </div>
	                                      );
	                                    })}
                                    {lot.entries.length === 0 && (
                                      <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center text-sm font-bold text-slate-500 md:col-span-2">Sin proveedores asociados todavía.</p>
                                    )}
                                  </div>
                                <div className="mt-3 border-t border-teal-100 pt-3">
                                  <p className="text-xs font-black uppercase tracking-widest text-teal-700">Asociar proveedor a este lote</p>
                                  <div className="mt-2 grid gap-2 md:grid-cols-4">
                                    <select
                                      value={guidedLotProviderDraft.supplierId}
                                      onChange={(e) => setGuidedLotProviderDraft((prev) => ({ ...prev, supplierId: e.target.value }))}
                                      className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-teal-400"
                                    >
                                      <option value="">Elegir proveedor...</option>
                                      {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                                    </select>
                                    <input value={guidedLotProviderDraft.suppliedName} onChange={(e) => setGuidedLotProviderDraft((prev) => ({ ...prev, suppliedName: e.target.value }))} placeholder="Qué aporta" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                                    <select value={guidedLotProviderDraft.category} onChange={(e) => setGuidedLotProviderDraft((prev) => ({ ...prev, category: e.target.value as SupplierCategory }))} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-teal-400">
                                      {CATEGORY_OPTIONS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                                    </select>
                                    <button type="button" onClick={addProviderToGuidedLot} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 text-sm font-black text-white hover:bg-teal-700">
                                      <Plus size={15} />
                                      Asociar
                                    </button>
                                  </div>
                                </div>
                                </details>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {selectedProductLots.length === 0 && unmatchedDocuments.length === 0 && (
                        <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center text-sm font-bold text-slate-500">Todavía no hay lotes de este producto.</p>
                      )}
                    </div>
                  </div>
                {!unavailable && unmatchedDocuments.map(([id, docs]) => {
                  const reference = lotFromTitle(docs[0].title);
                  const lotNumber = masterLotKey(activeProductKey, reference) === id ? reference : id.split('|')[1];
                  const albaranNumber = docs.length === 1
                    ? docs[0].title.match(/\bal(?:a)?bar[aá]n\s+([0-9][0-9/-]*)\s*$/i)?.[1] || ''
                    : '';
                  return (
                    <details key={id} className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900">
                      <summary className="cursor-pointer font-bold">
                        Lote {lotNumber} · Solo historial
                      </summary>
                      <p className="my-3 text-slate-600">
                        Tenemos el albarán de este lote, pero el lote no figura en Canet. Puedes consultar los archivos y registrar daños aquí sin cambiar el stock.
                      </p>
                      <TraceabilityLotControl historical lot={{ productName: selectedProduct.label, lotNumber, albaranNumber }}
                        actor={actor} docs={docs} update={albaranes.updateState} factor={selectedProduct.vialsPerBox}
                        received={null} assembled={null} finished={false} exhausted={false} archived={false} />
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <button type="button" className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold" onClick={() => {
                          if (showGuidedLotPanel && !window.confirm('¿Reemplazar los datos del formulario abierto por los de este lote?')) return;
                          setLotDraft({ ...emptyLotFormDraft(selectedProduct.label), lotNumber, albaranNumber });
                          setLotProviderDrafts([emptyGuidedLotProviderDraft()]);
                          setShowGuidedLotPanel(true);
                          requestAnimationFrame(() => document.getElementById('new-trace-lot')?.scrollIntoView({ block: 'center' }));
                        }}>Abrir formulario para crear el lote en Canet</button>
                        <span className="text-xs text-slate-600">Solo se registrará cuando pulses «Crear lote».</span>
                      </div>
                    </details>
                  );
                })}
              </fieldset>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-500">Proveedores</p>
              <h2 className="mt-1 text-xl font-black text-slate-950">Crear un proveedor</h2>
              <p className="mt-1 text-sm font-semibold text-slate-600">
                Da de alta proveedores una vez. Luego podrás asociarlos a uno o varios lotes dentro de cualquier producto.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowGuidedProviderPanel((prev) => !prev)}
              className="inline-flex items-center justify-between gap-3 rounded-2xl border border-teal-200 bg-teal-50 px-4 py-3 text-left text-sm font-black text-teal-950 shadow-sm hover:bg-teal-100"
            >
              <span className="inline-flex items-center gap-2">
                <Building2 size={18} />
                Crear proveedor
              </span>
              {showGuidedProviderPanel ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
            </button>
          </div>

          {showGuidedProviderPanel && (
            <div className="mt-3 rounded-2xl border border-teal-200 bg-teal-50/60 p-3">
              <p className="text-xs font-black uppercase tracking-widest text-teal-700">Datos del proveedor</p>
              <div className="mt-2 grid gap-2 md:grid-cols-4">
                <input value={supplierDraft.name} onChange={(e) => updateSupplierDraft('name', e.target.value)} placeholder="Nombre proveedor" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <input value={supplierDraft.fiscalName} onChange={(e) => updateSupplierDraft('fiscalName', e.target.value)} placeholder="Razón social" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <input value={supplierDraft.taxId} onChange={(e) => updateSupplierDraft('taxId', e.target.value)} placeholder="NIF/CIF" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <input value={supplierDraft.sanitaryRegister} onChange={(e) => updateSupplierDraft('sanitaryRegister', e.target.value)} placeholder="Registro sanitario" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <input value={supplierDraft.phone} onChange={(e) => updateSupplierDraft('phone', e.target.value)} placeholder="Teléfono" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <input value={supplierDraft.email} onChange={(e) => updateSupplierDraft('email', e.target.value)} placeholder="Email" className="h-10 rounded-xl border border-slate-200 px-3 text-sm font-semibold outline-none focus:border-teal-400" />
                <textarea value={supplierDraft.address} onChange={(e) => updateSupplierDraft('address', e.target.value)} placeholder="Dirección" className="min-h-[40px] rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold outline-none focus:border-teal-400 md:col-span-2" />
                <textarea value={supplierDraft.notes} onChange={(e) => updateSupplierDraft('notes', e.target.value)} placeholder="Notas del proveedor" className="min-h-[58px] rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold outline-none focus:border-teal-400 md:col-span-4" />
                <div className="rounded-xl border border-slate-100 bg-white p-3 md:col-span-4">
                  <p className="mb-2 text-xs font-black uppercase tracking-widest text-slate-500">Contrato Solaris con proveedor</p>
                  <FileUploader
                    folderPath="traceability/supplier-contracts"
                    existingFiles={supplierDraft.contracts}
                    onUploadComplete={(files) => setSupplierDraft((prev) => ({ ...prev, contracts: files }))}
                    compact
                    maxSizeMB={20}
                  />
                </div>
              </div>
              <button type="button" onClick={addSupplier} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-950 px-4 py-2 text-sm font-black text-white hover:bg-slate-800">
                <Plus size={16} />
                Crear proveedor
              </button>
            </div>
          )}
        </section>

        {suppliers.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={expandAllDossier} className="rounded-xl border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-black text-teal-800 hover:bg-teal-100">
              Desplegar todo
            </button>
            <button type="button" onClick={collapseAllDossier} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:bg-slate-50">
              Plegar todo
            </button>
          </div>
        )}

        <main className="grid gap-4">
          <div className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-500">Carpetas editables por proveedor</p>
              <p className="text-sm font-semibold text-slate-600">Aquí editas datos legales, contacto, notas y contratos generales.</p>
            </div>
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <Search size={15} className="text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Buscar proveedor"
                className="h-8 w-48 bg-transparent text-sm font-semibold outline-none"
              />
            </div>
          </div>
          {filteredSuppliers.map((supplier) => {
            const isOpen = expandedSupplierIds.includes(supplier.id);
            const relatedLots = lots.filter((lot) => lot.entries.some((entry) => entry.supplierId === supplier.id));
            return (
              <section id={`traceability-supplier-${supplier.id}`} key={supplier.id} className={`rounded-2xl border bg-white p-4 shadow-sm transition ${isOpen ? 'border-teal-300 ring-2 ring-teal-100' : 'border-slate-200'}`}>
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSupplierId(supplier.id);
                      toggleExpanded(setExpandedSupplierIds, supplier.id);
                    }}
                    className="flex min-w-0 flex-1 items-start gap-3 text-left"
                  >
                    <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-teal-100 bg-teal-50 text-teal-700">
                      <UserRound size={24} />
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 text-lg font-black text-slate-950">
                        {isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                        {supplier.name}
                      </span>
                      <span className="mt-1 block text-xs font-semibold text-slate-500">{supplier.sanitaryRegister || 'Sin registro sanitario'} · {supplier.contracts.length} contrato(s) · usado en {relatedLots.length} lote(s)</span>
                      <span className="mt-1 block text-xs font-semibold text-slate-500">{supplier.phone || 'Sin teléfono'} · {supplier.email || 'Sin email'}</span>
                    </span>
                  </button>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <button type="button" onClick={() => downloadSupplierPdf(supplier)} className="rounded-lg border border-teal-200 bg-teal-50 p-1.5 text-teal-700 hover:bg-teal-100" title="Descargar carpeta proveedor">
                      <Download size={14} />
                    </button>
                    <button type="button" onClick={() => editSupplier(supplier)} className="rounded-lg border border-teal-200 bg-white p-1.5 text-teal-700 hover:bg-teal-50" title="Editar proveedor">
                      <Edit2 size={14} />
                    </button>
                    <button type="button" onClick={() => deleteSupplier(supplier)} className="rounded-lg border border-rose-200 bg-white p-1.5 text-rose-700 hover:bg-rose-50" title="Eliminar proveedor">
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="mt-4 space-y-4">
                    {editingSupplierId === supplier.id && (
                      <div className="grid gap-2 rounded-2xl border border-amber-200 bg-amber-50/70 p-3 md:grid-cols-4">
                        <p className="text-xs font-black uppercase tracking-widest text-amber-800 md:col-span-4">Editar proveedor</p>
                        <input value={supplierEditDraft.name} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, name: e.target.value }))} placeholder="Nombre proveedor" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.fiscalName} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, fiscalName: e.target.value }))} placeholder="Razón social" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.taxId} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, taxId: e.target.value }))} placeholder="NIF/CIF" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.sanitaryRegister} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, sanitaryRegister: e.target.value }))} placeholder="Registro sanitario" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.contactName} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, contactName: e.target.value }))} placeholder="Contacto" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.phone} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, phone: e.target.value }))} placeholder="Teléfono" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <input value={supplierEditDraft.email} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, email: e.target.value }))} placeholder="Email" className="h-10 rounded-xl border border-amber-100 px-3 text-sm font-semibold outline-none focus:border-amber-400" />
                        <textarea value={supplierEditDraft.address} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, address: e.target.value }))} placeholder="Dirección" className="min-h-[40px] rounded-xl border border-amber-100 px-3 py-2 text-sm font-semibold outline-none focus:border-amber-400" />
                        <textarea value={supplierEditDraft.notes} onChange={(e) => setSupplierEditDraft((prev) => ({ ...prev, notes: e.target.value }))} placeholder="Notas del proveedor" className="min-h-[64px] rounded-xl border border-amber-100 px-3 py-2 text-sm font-semibold outline-none focus:border-amber-400 md:col-span-4" />
                        <div className="rounded-xl border border-white bg-white p-3 md:col-span-4">
                          <p className="mb-2 text-xs font-black uppercase tracking-widest text-slate-500">Contrato Solaris con proveedor</p>
                          <FileUploader
                            folderPath={`traceability/suppliers/${supplier.id}/contracts`}
                            existingFiles={supplierEditDraft.contracts}
                            onUploadComplete={(files) => setSupplierEditDraft((prev) => ({ ...prev, contracts: files }))}
                            compact
                            maxSizeMB={20}
                          />
                        </div>
                        <div className="flex flex-wrap gap-2 md:col-span-4">
                          <button type="button" onClick={saveSupplierEdit} className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-sm font-black text-white hover:bg-amber-700">
                            <Save size={16} />
                            Guardar cambios
                          </button>
                          <button type="button" onClick={() => setEditingSupplierId('')} className="rounded-xl border border-amber-200 bg-white px-4 py-2 text-sm font-black text-amber-800 hover:bg-amber-50">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-black uppercase tracking-widest text-slate-500">Contratos del proveedor</p>
                          <p className="text-sm font-semibold text-slate-600">Contrato Solaris/proveedor y documentos generales de homologación.</p>
                        </div>
                        <span className="rounded-full bg-white px-3 py-1 text-xs font-black text-slate-600">{supplier.contracts.length} archivo(s)</span>
                      </div>
                      {supplier.contracts.length === 0 ? (
                        <p className="mt-2 rounded-xl border border-dashed border-slate-300 bg-white px-3 py-3 text-sm font-bold text-slate-500">
                          Sin contratos adjuntos. Usa editar proveedor para subirlos.
                        </p>
                      ) : (
                        <div className="mt-2 grid gap-2 md:grid-cols-2">
                          {supplier.contracts.map((file) => (
                            <a key={file.url} href={file.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 truncate rounded-xl border border-white bg-white px-3 py-2 text-xs font-bold text-teal-700 hover:text-teal-900">
                              <LinkIcon size={13} />
                              {file.name}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>

                  </div>
                )}
              </section>
            );
          })}

          {suppliers.length === 0 && (
            <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Building2 size={28} className="mx-auto text-teal-700" />
              <p className="mt-3 text-sm font-bold text-slate-600">Crea un proveedor y aquí aparecerá su carpeta.</p>
            </section>
          )}
          {suppliers.length > 0 && filteredSuppliers.length === 0 && (
            <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
              <Search size={28} className="mx-auto text-slate-400" />
              <p className="mt-3 text-sm font-bold text-slate-600">No encontré carpetas con esa búsqueda.</p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
