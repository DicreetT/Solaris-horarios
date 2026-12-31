import { useCanetClosingStock } from '../hooks/useCanetClosingStock';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Send, ClipboardCheck, Truck, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SharedSaveStatus } from '../components/SharedSaveStatus';
import { useAuth } from '../context/AuthContext';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import { InventoryMovementRow, useInventoryMovementsDB } from '../hooks/useInventoryMovementsDB';
import canetInventorySeed from '../data/inventory_seed.json';
import huarteInventorySeed from '../data/inventory_facturacion_seed.json';
import { supabase } from '../lib/supabase';
import { CANET_MASTER_WAREHOUSES, HUARTE_STOCK_WAREHOUSES, calculateInventoryStockSnapshot, normalizeInventoryWarehouse } from '../utils/inventoryStock';
import { DEFAULT_KIT_PRODUCTS, isRetiredProductCode, normalizeKitComponents, normalizeKitUnit } from '../utils/productCatalog';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

const FACTURACION_ORDERS_KEY = 'facturacion_orders_v1';
const FACTURACION_ARCHIVE_KEY = 'facturacion_archive_v1';
const FACTURACION_LABELS_KEY = 'facturacion_labels_v1';
const FACTURACION_FILE_BLOB_PREFIX = 'facturacion_file_blob_v1:';

type BillingWarehouse = 'CANET' | 'HUARTE';
type BillingOrderStatus =
  | 'PENDIENTE_MANUAL'
  | 'PENDIENTE_BULTOS'
  | 'PENDIENTE_ETIQUETAS'
  | 'PENDIENTE_PREPARACION'
  | 'EN_PREPARACION'
  | 'DESPACHADO'
  | 'CANCELADO';
type BillingMovementType = 'venta' | 'traspaso';
type BillingDocumentType = 'FACTURA' | 'TRANSFERENCIA';
type ProductCode = string;
type GenericRow = Record<string, any>;
type InventoryBranch = 'canet' | 'huarte';
const DISPATCH_CREATE_TIMEOUT_MS = 50000;
const DISPATCH_RECOVER_ATTEMPTS = 7;
const DISPATCH_RECOVER_DELAY_MS = 1200;
const DISPATCH_RECOVER_LOOKUP_TIMEOUT_MS = 8000;
const PDF_BLOB_TIMEOUT_MS = 30000;
const INVENTORY_MOVEMENT_LOOKUP_COLUMNS = [
  'id',
  'inventory_id',
  'fecha',
  'tipo_movimiento',
  'producto',
  'lote',
  'cantidad',
  'bodega',
  'cliente',
  'destino',
  'notas',
  'afecta_stock',
  'signo',
  'cantidad_signed',
  'source',
  'origin_canet_id',
  'created_at',
  'updated_at',
  'updated_by',
].join(',');

type BillingOrderLine = {
  id: string;
  productCode: ProductCode;
  productRaw: string;
  quantity: number;
  unit: string;
  lote: string;
  lotePending: boolean;
  movementId?: number;
  notes?: string;
};

type BillingOrder = {
  id: string;
  createdAt: string;
  lastChangedAt?: string;
  requiredPackagesUpdatedAt?: string;
  shippingDetailsUpdatedAt?: string;
  dispatchManualConfirmed?: boolean;
  dispatchManualConfirmedAt?: string;
  dispatchManualConfirmedBy?: string;
  detachedLabelIds?: string[];
  createdBy: string;
  documentType: BillingDocumentType;
  movementType: BillingMovementType;
  sourceWarehouse: BillingWarehouse;
  transferOrigin?: string;
  transferDestination?: string;
  inventoryTarget: 'canet' | 'huarte';
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  customerNif: string;
  sourceFileName: string;
  sourcePdfRef?: string;
  sourcePdfDataUrl?: string;
  orderNote?: string;
  requiredPackages: number;
  shippingWeightKg?: number;
  labels: BillingLabelAttachment[];
  labelFileName?: string;
  labelPdfDataUrl?: string;
  status: BillingOrderStatus;
  extractedTextSnippet: string;
  lines: BillingOrderLine[];
};

type DispatchStockPart = {
  partKey: string;
  productCode: string;
  lote: string;
  quantity: number;
  sourceProductCode: string;
  isKitComponent: boolean;
};

type BillingLabelAttachment = {
  id: string;
  sourceFileName: string;
  sourcePdfRef?: string;
  sourcePdfDataUrl?: string;
  customerName: string;
  attachedAt: string;
};

type BillingLabelDoc = {
  id: string;
  createdAt: string;
  lastChangedAt?: string;
  consumedAt?: string;
  consumedByOrderId?: string;
  detachedAt?: string;
  cancelledAt?: string;
  sourceFileName: string;
  sourcePdfRef?: string;
  sourcePdfDataUrl?: string;
  customerName: string;
  customerKey: string;
  extractedTextSnippet: string;
};

type BillingUploadDocType = 'ORDER' | 'LABEL';

type BillingArchiveEntry = {
  dateKey: string;
  archivedAt: string;
  orders: BillingOrder[];
  totalOrders: number;
  totalLines: number;
  totalQuantity: number;
};

function calcArchiveTotals(orders: BillingOrder[]) {
  const safeOrders = Array.isArray(orders) ? orders : [];
  const totalLines = safeOrders.reduce((acc, order) => acc + ((order.lines || []).length || 0), 0);
  const totalQuantity = safeOrders.reduce(
    (acc, order) =>
      acc +
      (order.lines || []).reduce((lineAcc, line) => lineAcc + (Number(line?.quantity) || 0), 0),
    0,
  );
  return {
    totalOrders: safeOrders.length,
    totalLines,
    totalQuantity,
  };
}

function pickBestArchiveOrder(prev: BillingOrder, next: BillingOrder) {
  const prevScore =
    (clean(prev.sourcePdfRef) ? 4 : 0) +
    (clean(prev.sourcePdfDataUrl) ? 2 : 0) +
    ((prev.lines || []).length > 0 ? 1 : 0);
  const nextScore =
    (clean(next.sourcePdfRef) ? 4 : 0) +
    (clean(next.sourcePdfDataUrl) ? 2 : 0) +
    ((next.lines || []).length > 0 ? 1 : 0);
  return nextScore >= prevScore ? { ...prev, ...next } : { ...next, ...prev };
}

function mergeArchiveEntries(base: BillingArchiveEntry[], incoming: BillingArchiveEntry[]) {
  const byDay = new Map<string, BillingArchiveEntry>();

  const upsertDay = (day: BillingArchiveEntry) => {
    const key = clean(day?.dateKey);
    if (!key) return;
    const current = byDay.get(key);
    if (!current) {
      const safeOrders = Array.isArray(day.orders) ? day.orders : [];
      const totals = calcArchiveTotals(safeOrders);
      byDay.set(key, {
        ...day,
        dateKey: key,
        orders: safeOrders,
        ...totals,
      });
      return;
    }
    const orderMap = new Map<string, BillingOrder>();
    for (const order of current.orders || []) {
      const id = clean(order?.id);
      if (!id) continue;
      orderMap.set(id, order);
    }
    for (const order of day.orders || []) {
      const id = clean(order?.id);
      if (!id) continue;
      const prev = orderMap.get(id);
      orderMap.set(id, prev ? pickBestArchiveOrder(prev, order) : order);
    }
    const mergedOrders = Array.from(orderMap.values()).sort((a, b) => {
      const aDate = new Date(String(a.createdAt || '')).getTime();
      const bDate = new Date(String(b.createdAt || '')).getTime();
      if (Number.isFinite(aDate) && Number.isFinite(bDate) && aDate !== bDate) return aDate - bDate;
      return clean(a.invoiceNumber).localeCompare(clean(b.invoiceNumber));
    });
    const totals = calcArchiveTotals(mergedOrders);
    byDay.set(key, {
      ...current,
      ...day,
      dateKey: key,
      archivedAt: clean(day.archivedAt) || clean(current.archivedAt) || new Date().toISOString(),
      orders: mergedOrders,
      ...totals,
    });
  };

  (Array.isArray(base) ? base : []).forEach(upsertDay);
  (Array.isArray(incoming) ? incoming : []).forEach(upsertDay);

  return Array.from(byDay.values()).sort((a, b) => (a.dateKey < b.dateKey ? 1 : -1));
}

function archiveSignature(entries: BillingArchiveEntry[]) {
  return (Array.isArray(entries) ? entries : [])
    .map((day) => `${clean(day.dateKey)}:${(day.orders || []).map((order) => [
      clean(order.id),
      clean(order.status),
      clean(order.lastChangedAt),
      clean(order.requiredPackages),
      clean((order as any).shippingWeightKg),
      clean((order as any).dispatchManualConfirmed),
      (order.lines || []).map((line) => [
        clean(line.id),
        clean(line.productCode),
        clean(line.lote),
        clean(line.quantity),
        clean(line.lotePending),
      ].join('~')).join(';'),
    ].join('~')).join(',')}`)
    .join('|');
}

function mergeBodegaRows(remotePayload: any, localPayload: any) {
  if (!Array.isArray(remotePayload)) return localPayload;
  if (!Array.isArray(localPayload)) return remotePayload;

  const byKey = new Map<string, GenericRow>();
  const remoteOrder: string[] = [];

  const upsert = (row: GenericRow, fromRemote: boolean) => {
    if (!row || typeof row !== 'object') return;
    const bodega = clean(row.bodega).toUpperCase();
    if (!bodega) return;
    const normalizedIncoming: GenericRow = {
      ...row,
      bodega,
      activo_si_no: clean(row.activo_si_no) || 'SI',
    };
    if (fromRemote && !remoteOrder.includes(bodega)) remoteOrder.push(bodega);
    const prev = byKey.get(bodega);
    if (!prev) {
      byKey.set(bodega, normalizedIncoming);
      return;
    }
    byKey.set(bodega, {
      ...prev,
      ...normalizedIncoming,
      activo_si_no: clean(normalizedIncoming.activo_si_no || prev.activo_si_no) || 'SI',
    });
  };

  remotePayload.forEach((row: GenericRow) => upsert(row, true));
  localPayload.forEach((row: GenericRow) => upsert(row, false));

  const localOrder = localPayload
    .filter((row: GenericRow) => row && typeof row === 'object')
    .map((row: GenericRow) => clean(row.bodega).toUpperCase())
    .filter(Boolean);
  const finalOrder = Array.from(new Set([...remoteOrder, ...localOrder]));

  return finalOrder.map((bodega) => byKey.get(bodega)).filter((row): row is GenericRow => !!row);
}

type TesseractLike = {
  recognize: (
    image: HTMLCanvasElement | string,
    langs?: string,
    options?: Record<string, unknown>,
  ) => Promise<{ data?: { text?: string } }>;
};

declare global {
  interface Window {
    Tesseract?: TesseractLike;
  }
}

const PRODUCT_OPTIONS: ProductCode[] = ['AV', 'ENT', 'ISO', 'KL', 'RG', 'SV'];
const OCR_MIN_TEXT_LENGTH = 30;
const OCR_MAX_PAGES = 12;
const TESSERACT_CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

let tesseractLoaderPromise: Promise<TesseractLike | null> | null = null;

const PRODUCT_HINTS: Array<{ code: ProductCode; hints: string[] }> = [
  { code: 'KIT BELLEZA', hints: ['KIT BELLEZA', 'BELLEZA'] },
  { code: 'AV', hints: ['AVHIRO', 'AVIRO'] },
  { code: 'ENT', hints: ['ENTEROVITAL', 'ENTERO VITAL', 'ENTHEROVITAL', 'ENTHERO'] },
  { code: 'ISO', hints: ['ISOTONIC', 'ISOTONICO', 'ISOTÓNICO'] },
  { code: 'KL', hints: ['KHALA', 'KALAH', 'CALA'] },
  { code: 'RG', hints: ['REGENERIUM', 'REGENERYUM'] },
  { code: 'SV', hints: ['SOLAR VITAL', 'SOLARVITAL'] },
];

(pdfjsLib as any).GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function uid(prefix = 'id') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function clean(value: unknown) {
  return String(value ?? '').trim();
}

function toNum(value: unknown) {
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function parseSpanishNumber(value: string) {
  const norm = clean(value)
    .replace(/\./g, '')
    .replace(',', '.');
  const n = Number(norm);
  return Number.isFinite(n) ? n : 0;
}

async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });
}

function normalizeWarehouseAlias(input: string): BillingWarehouse | '' {
  const v = clean(input).toUpperCase();
  if (!v) return '';
  if (v.startsWith('CAN')) return 'CANET';
  if (v.includes('HUARTE')) return 'HUARTE';
  return '';
}

const CANET_TRANSFER_WAREHOUSE_SET = new Set(CANET_MASTER_WAREHOUSES.map((warehouse) => normalizeInventoryWarehouse(warehouse)));
const HUARTE_TRANSFER_WAREHOUSE_SET = new Set(HUARTE_STOCK_WAREHOUSES.map((warehouse) => normalizeInventoryWarehouse(warehouse)));

function normalizeTransferNode(input: string): string {
  const normalized = normalizeInventoryWarehouse(input);
  return normalized || clean(input).toUpperCase();
}

function normalizeTransferDestination(input: string): string {
  return normalizeTransferNode(input);
}

function inventoryBranchForTransferNode(input: string, fallback: InventoryBranch = 'canet'): InventoryBranch {
  const warehouse = normalizeTransferNode(input);
  if (CANET_TRANSFER_WAREHOUSE_SET.has(warehouse)) return 'canet';
  if (HUARTE_TRANSFER_WAREHOUSE_SET.has(warehouse)) return 'huarte';
  return fallback;
}

function buildPdfOpenUrl(source: string): { url: string; revoke?: () => void } {
  const raw = clean(source);
  if (!raw) return { url: '' };
  if (/^(https?:|blob:)/i.test(raw)) return { url: raw };
  if (!raw.startsWith('data:')) return { url: raw };

  const commaIdx = raw.indexOf(',');
  if (commaIdx === -1) return { url: raw };
  const header = raw.slice(0, commaIdx);
  const payload = raw.slice(commaIdx + 1);

  try {
    let bytes: Uint8Array;
    if (/;base64/i.test(header)) {
      const bin = window.atob(payload);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      const decoded = decodeURIComponent(payload);
      bytes = new TextEncoder().encode(decoded);
    }
    const mime = clean(header.match(/^data:([^;]+)/i)?.[1]) || 'application/pdf';
    const blob = new Blob([new Uint8Array(bytes)], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    return {
      url: blobUrl,
      revoke: () => URL.revokeObjectURL(blobUrl),
    };
  } catch {
    return { url: raw };
  }
}

function buildFileBlobKey(ref: string) {
  return `${FACTURACION_FILE_BLOB_PREFIX}${clean(ref)}`;
}

async function loadTesseractRuntime(): Promise<TesseractLike | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (window.Tesseract) return window.Tesseract;
  if (tesseractLoaderPromise) return tesseractLoaderPromise;

  tesseractLoaderPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-tesseract-runtime="1"]');
    if (existing) {
      if (window.Tesseract) {
        resolve(window.Tesseract);
        return;
      }
      existing.addEventListener('load', () => resolve(window.Tesseract || null), { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TESSERACT_CDN_URL;
    script.async = true;
    script.defer = true;
    script.dataset.tesseractRuntime = '1';
    script.onload = () => resolve(window.Tesseract || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return tesseractLoaderPromise;
}

async function runOcrForPdfPage(page: any, tesseract: TesseractLike): Promise<string> {
  if (typeof document === 'undefined') return '';
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  await page.render({ canvasContext: ctx, viewport }).promise;
  const result = await tesseract.recognize(canvas, 'spa+eng', {
    tessedit_pageseg_mode: '6',
  });
  const text = clean(result?.data?.text || '');
  canvas.width = 1;
  canvas.height = 1;
  return text;
}

async function extractPdfPagesTextWithOcr(pdf: any, existingPages: string[]): Promise<string[]> {
  const tesseract = await loadTesseractRuntime();
  if (!tesseract) return [];

  const mergedPages = [...existingPages];
  const pagesToRead = Math.min(Number(pdf?.numPages || 0), OCR_MAX_PAGES);
  for (let pageNum = 1; pageNum <= pagesToRead; pageNum++) {
    const current = clean(mergedPages[pageNum - 1] || '');
    if (current.length >= OCR_MIN_TEXT_LENGTH) continue;
    try {
      const page = await pdf.getPage(pageNum);
      const ocrText = await runOcrForPdfPage(page, tesseract);
      if (ocrText) mergedPages[pageNum - 1] = ocrText;
    } catch (error) {
      console.warn(`OCR failed on page ${pageNum}`, error);
    }
  }

  return mergedPages.map((p) => clean(p)).filter(Boolean);
}

function signedFromMovement(m: Partial<InventoryMovementRow>) {
  const qtySigned = toNum(m.cantidad_signed);
  if (qtySigned !== 0) return qtySigned;

  const qty = Math.abs(toNum(m.cantidad));
  const signo = toNum(m.signo);
  if (signo !== 0) return qty * signo;

  const t = clean(m.tipo_movimiento).toLowerCase();
  if (
    t.includes('venta') ||
    t.includes('envio') ||
    t.includes('traspaso') ||
    t.includes('ajuste_negativo')
  ) {
    return -qty;
  }
  return qty;
}

function decodePdfEscapes(value: string) {
  return value
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function extractPdfTextFromRawPdf(buffer: ArrayBuffer): string {
  const latin = new TextDecoder('latin1').decode(new Uint8Array(buffer));
  const chunks: string[] = [];

  const tjs = latin.matchAll(/\(([^()]*)\)\s*Tj/g);
  for (const m of tjs) {
    const value = decodePdfEscapes(clean(m[1]));
    if (value.length > 1 && /[A-Za-zÁÉÍÓÚáéíóú0-9]/.test(value)) chunks.push(value);
  }

  const tjsArray = latin.matchAll(/\[(.*?)\]\s*TJ/gs);
  for (const m of tjsArray) {
    const inner = m[1] || '';
    const parts = inner.matchAll(/\(([^()]*)\)/g);
    for (const p of parts) {
      const value = decodePdfEscapes(clean(p[1]));
      if (value.length > 1 && /[A-Za-zÁÉÍÓÚáéíóú0-9]/.test(value)) chunks.push(value);
    }
  }

  const extracted = chunks.join('\n').replace(/\u0000/g, '').trim();
  if (extracted.length > 50) return extracted;

  return latin
    .replace(/\u0000/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function toIsoDate(dateRaw: string): string {
  const v = clean(dateRaw);
  const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return new Date().toISOString().slice(0, 10);
}

function normalizeCustomerName(value: string) {
  let v = clean(value).replace(/\s{2,}/g, ' ');
  v = v.replace(/\b(S\.?\s*L\.?\s*U?\.?|S\.?\s*A\.?|INC\.?|LLC)\s*$/i, '');
  return clean(v.replace(/[,\-;\s]+$/, ''));
}

function normalizeCustomerKey(value: string) {
  return normalizeCustomerName(value)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

const CUSTOMER_STOP_WORDS = new Set([
  'DE',
  'DEL',
  'LA',
  'LAS',
  'LOS',
  'EL',
  'Y',
  'S',
  'SL',
  'SLU',
  'SA',
  'SAS',
  'SCP',
  'SOCIEDAD',
  'LIMITADA',
  'CONSULTING',
  'MEDICAL',
  'CENTER',
  'CENTRO',
  'CLINICA',
  'CLINIC',
  'HOSPITAL',
  'DESTINATARIO',
  'CLIENTE',
]);

function normalizeCustomerTokens(value: string) {
  return normalizeCustomerName(value)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((v) => clean(v))
    .filter((v) => v.length >= 3 && !CUSTOMER_STOP_WORDS.has(v));
}

function scoreCustomerMatch(orderName: string, labelName: string, labelFileName: string) {
  const orderKey = normalizeCustomerKey(orderName);
  const labelKey = normalizeCustomerKey(labelName);
  const fileNameKey = normalizeCustomerKey(inferCustomerFromFileName(labelFileName));
  if (!orderKey) return 0;

  let score = 0;
  if (labelKey) {
    if (orderKey === labelKey) score += 200;
    if (orderKey.includes(labelKey) || labelKey.includes(orderKey)) score += 120;
  }
  if (fileNameKey) {
    if (orderKey === fileNameKey) score += 160;
    if (orderKey.includes(fileNameKey) || fileNameKey.includes(orderKey)) score += 90;
  }
  const labelSignalKey = normalizeCustomerKey(`${labelName} ${labelFileName}`);
  if (/(ITZIAR|ELIZAR)/.test(labelSignalKey) && orderKey.includes('HUARTE')) {
    score += 260;
  }

  const orderTokens = normalizeCustomerTokens(orderName);
  const labelTokens = Array.from(new Set([...normalizeCustomerTokens(labelName), ...normalizeCustomerTokens(labelFileName)]));

  let exactMatches = 0;
  let fuzzyMatches = 0;
  for (const token of labelTokens) {
    if (orderTokens.includes(token)) {
      exactMatches += 1;
      continue;
    }
    const hasFuzzy = orderTokens.some((orderToken) => {
      if (token.length < 5 || orderToken.length < 5) return false;
      return orderToken.startsWith(token) || token.startsWith(orderToken);
    });
    if (hasFuzzy) fuzzyMatches += 1;
  }

  score += exactMatches * 35;
  score += fuzzyMatches * 16;

  if (labelTokens.length > 0) {
    const coverage = (exactMatches + fuzzyMatches * 0.5) / labelTokens.length;
    score += Math.round(coverage * 20);
  }

  return score;
}

function inferCustomerFromFileName(fileName: string) {
  const base = clean(fileName).replace(/\.[^.]+$/, '');
  const norm = base
    .replace(/[_-]+/g, ' ')
    .replace(/\b(ETIQUETA|LABEL|ENVIO|ENVÍO|GUIA|GU[IÍ]A|CORREOS|SEUR|MRW|DHL|UPS|PDF)\b/gi, ' ')
    .replace(/\b\d{2,}\b/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return normalizeCustomerName(norm);
}

function sanitizeLabelFileSegment(value: unknown) {
  return clean(value)
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 90)
    .trim();
}

function buildLabelDisplayFileName(fileName: string, customerName: string, pageNumber?: number) {
  const original = clean(fileName) || 'Etiqueta.pdf';
  const originalKey = normalizeCustomerKey(inferCustomerFromFileName(original));
  const customer = sanitizeLabelFileSegment(customerName);
  const customerKey = normalizeCustomerKey(customer);
  const pageSuffix = pageNumber && pageNumber > 0 ? ` · p${pageNumber}` : '';
  const dotIdx = original.lastIndexOf('.');
  let base = sanitizeLabelFileSegment(dotIdx > 0 ? original.slice(0, dotIdx) : original) || 'Etiqueta';
  const ext = dotIdx > 0 ? original.slice(dotIdx) : '';
  const baseKey = normalizeCustomerKey(base);
  const prefixedParts = base.split(/\s+-\s+/).map((part) => sanitizeLabelFileSegment(part)).filter(Boolean);
  if (customerKey && !baseKey.startsWith(customerKey) && prefixedParts.length >= 2) {
    const tail = prefixedParts[prefixedParts.length - 1];
    if (/\d{5,}|[A-Z]{1,5}\d{3,}/i.test(tail)) {
      base = tail;
    }
  }
  const baseWithPage = `${base}${pageSuffix}`;
  if (!customerKey || customerKey === normalizeCustomerKey('CLIENTE SIN DETECTAR') || originalKey === customerKey || normalizeCustomerKey(baseWithPage).startsWith(customerKey)) {
    return `${baseWithPage}${ext}`;
  }
  return `${customer} - ${baseWithPage}${ext}`;
}

function inferUploadDocType(text: string, fileName: string): BillingUploadDocType {
  const upperText = clean(text).toUpperCase();
  const upperName = clean(fileName).toUpperCase();

  const orderSignals = [
    'FACTURA',
    'ORDEN DE TRANSFERENCIA',
    'ALMACEN DE ORIGEN',
    'ALMACÉN DE ORIGEN',
    'N.º DE FACTURA',
    'N. DE FACTURA',
    'HOJA DE SEGUIMIENTO',
    'ALBARÁN DE ENTREGA',
    'ALBARAN DE ENTREGA',
    'NO PEDIDO',
    'PAGADO EN PRESCRIPCIÓN',
    'PAGADO EN PRESCRIPCION',
    'ARTÍCULO',
    'ARTICULO',
    'PRODUCTO',
    'CANTIDAD',
    'MOTIVO',
  ];
  if (orderSignals.some((sig) => upperText.includes(sig))) return 'ORDER';

  const labelSignals = [
    'DESTINATARIO',
    'ABONADO DE DESTINATARIO',
    'REMITENTE',
    'CÓDIGO POSTAL',
    'CODIGO POSTAL',
    'ENVIO',
    'ENVÍO',
    'SHIPMENT TO',
    'SHIP TO',
    'DELIVER TO',
  ];
  if (labelSignals.some((sig) => upperText.includes(sig))) return 'LABEL';

  if (/\b(ETIQUETA|LABEL|ENVIO|GUIA)\b/i.test(upperName)) return 'LABEL';
  if (/\b(FACTURA|TRANSFERENCIA|T\d{2}-\d{4,})\b/i.test(upperName)) return 'ORDER';

  if (PRODUCT_HINTS.some((entry) => entry.hints.some((hint) => upperText.includes(hint)))) return 'ORDER';
  return 'LABEL';
}

function inferProductCode(text: string): ProductCode {
  const upper = clean(text).toUpperCase();
  for (const entry of PRODUCT_HINTS) {
    if (entry.hints.some((hint) => upper.includes(hint))) {
      return entry.code;
    }
  }
  return '';
}

function normalizeTextLines(text: string) {
  return text
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => clean(line))
    .filter(Boolean);
}

function toLocalDateKey(isoOrDate: string | Date) {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function findValueAfterLabel(lines: string[], labelRegex: RegExp, maxLookAhead = 5) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!labelRegex.test(line)) continue;

    const inline = clean(line.replace(labelRegex, '').replace(/^[:\-]/, ''));
    if (inline) return inline;

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + maxLookAhead); j++) {
      if (!clean(lines[j])) continue;
      return clean(lines[j]);
    }
  }
  return '';
}

function findCustomerFromLines(lines: string[]) {
  const sanitize = (value: string) =>
    clean(
      value
        .replace(/^FACTURAR\s+A[:\-\s]*/i, '')
        .replace(/^CLIENTE[:\-\s]*/i, '')
        .replace(/^DATOS\s+CLIENTE[:\-\s]*/i, ''),
    );
  const skip = (v: string) =>
    !v ||
    /NIF|TEL|EMAIL|DIRECCI|FECHA|PEDIDO|DR:|EDAD|ESPECIALIDAD|FACTURA|DATOS|DE FACTURA/i.test(v);

  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i]);
    if (!line) continue;

    if (/^FACTURAR\s+A\b/i.test(line)) {
      const inlineCandidate = sanitize(line);
      if (!skip(inlineCandidate) && inlineCandidate.length >= 4) return inlineCandidate;
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 6); j++) {
        const candidate = sanitize(lines[j]);
        if (skip(candidate)) continue;
        if (candidate.length >= 4) return candidate;
      }
    }

    if (/^DATOS\s+CLIENTE\b/i.test(line)) {
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 5); j++) {
        const candidate = sanitize(lines[j]);
        if (skip(candidate)) continue;
        if (candidate.length >= 4) return candidate;
      }
    }

    if (/DATOS\s+CLIENTE.*DATOS\s+PRESCRIPTOR/i.test(line)) {
      const next = clean(lines[i + 1] || '');
      const m = next.match(/^([A-ZÁÉÍÓÚÑ]+(?:\s+[A-ZÁÉÍÓÚÑ]+){1,4})\b/);
      if (m?.[1]) return clean(m[1]);
    }
  }
  return '';
}

function findShipmentToCustomer(lines: string[]) {
  const shipmentLabel = /^(?:SHIP(?:MENT)?\s+TO|DELIVER\s+TO|SEND\s+TO)\b[:\-\s]*/i;
  const sanitize = (value: string) =>
    clean(
      value
        .replace(shipmentLabel, '')
        .replace(/^TO[:\-\s]*/i, '')
        .replace(/\s{2,}/g, ' '),
    );
  const invalid = (value: string) =>
    !value ||
    /^\d+$/.test(value) ||
    /(STREET|CALLE|AVENIDA|ROAD|RD\.?|CP\b|CÓDIGO POSTAL|CODIGO POSTAL|ZIP|CITY|STATE|PAIS|SPAIN|ESPAÑA)/i.test(
      value,
    );

  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i]);
    if (!shipmentLabel.test(line)) continue;

    const inline = sanitize(line);
    if (!invalid(inline) && !/\d/.test(inline) && inline.length >= 4) return inline;

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 5); j++) {
      const candidate = sanitize(lines[j]);
      if (invalid(candidate)) continue;
      if (/\d/.test(candidate)) continue;
      if (candidate.length >= 4) return candidate;
    }
  }
  return '';
}

function sanitizeRecipientCandidate(value: string) {
  return normalizeCustomerName(
    clean(value)
      .replace(
        /^(?:ABONADO\s+DE\s+DESTINATARIO|DESTINATARIO|SHIP(?:MENT)?\s+TO|SHIP\s+TO|DELIVER\s+TO|SEND\s+TO|CONSIGNEE|RECIPIENT)\b[:\-\s]*/i,
        '',
      )
      .replace(/\s{2,}/g, ' ')
      .replace(
        /\b(?:C\/|CALLE|AV\.?|AVENIDA|PLAZA|PZA|POL[ÍI]GONO|CTO\.?|OFICINA|TEL:?|CP\b|C[ÓO]DIGO POSTAL|ZIP|CITY|STATE|ESPA[ÑN]A|SPAIN)\b.*$/i,
        '',
      ),
  );
}

function isLikelyRecipient(value: string) {
  const v = clean(value);
  if (!v || v.length < 3) return false;
  const upper = v.toUpperCase();
  if ((v.match(/\d/g) || []).length >= 4) return false;
  if (
    /(REMITENTE|ORIGEN|BULTO|PAQUETE|SEGUIMIENTO|TRACKING|CODIGO|C[ÓO]DIGO|TEL|NIF|PESO|SERVICIO|EXPEDICION|ENV[IÍ]O)/i.test(
      upper,
    )
  ) {
    return false;
  }
  const letters = (v.match(/[A-ZÁÉÍÓÚÑÜ]/gi) || []).length;
  return letters >= 3;
}

function isLikelyLabelRecipientCandidate(value: string, rawValue = value) {
  const candidate = clean(value);
  const raw = clean(rawValue).toUpperCase();
  if (!isLikelyRecipient(candidate)) return false;
  if (
    /(OFICINA\s+MRW|MRW\s+ENTREGA|ENTREGA\s+TEL|BULTO|PESO|PORTES|KM\.?\s*ENT|APC|REMITENTE|EXPEDICI[OÓ]N)/i.test(raw)
  ) {
    return false;
  }
  if (
    /\b(POL[ÍI]GONO|P\.?\s*G\.?|NAVE|CALLE|C\/|PLAZA|PZA|AV\.?|AVENIDA|CARRETERA|CTRA|ENTRESUELO|BAJO|LOCAL|PUERTA|PISO)\b/i.test(raw)
  ) {
    return false;
  }
  if (/\b(VIZCAYA|BIZKAIA|VALENCIA|MADRID|BARCELONA|CUENCA|NAVARRA|GIPUZKOA|GUIPUZCOA|ARABA|ALAVA)\b/i.test(raw)) {
    return false;
  }
  if (/^[A-ZÁÉÍÓÚÑÜ\s]+,\s*(LOS|LAS|EL|LA)$/i.test(candidate)) return false;
  const tokenCount = normalizeCustomerTokens(candidate).length;
  const hasBusinessCue = /\b(SL|S\.L|S\.L\.|SA|S\.A|S\.A\.|CB|C\.B|SCP|FARMACIA|CLINICA|CLÍNICA|CENTRO|LABORATORIO|LOGISTIC|LOGISTICA|LOGÍSTICA)\b/i.test(raw);
  if (tokenCount < 2 && !hasBusinessCue) return false;
  return true;
}

function extractRecipientFromLabelText(text: string) {
  const normalized = clean(text).replace(/\r/g, '\n');
  if (!normalized) return '';
  const lines = normalizeTextLines(normalized);

  const anchorRegexes = [
    /ABONADO\s+DE\s+DESTINATARIO/i,
    /DESTINATARIO/i,
    /SHIP(?:MENT)?\s+TO/i,
    /SHIP\s+TO/i,
    /DELIVER\s+TO/i,
    /SEND\s+TO/i,
    /CONSIGNEE/i,
    /RECIPIENT/i,
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i]);
    if (!line) continue;
    if (!anchorRegexes.some((regex) => regex.test(line))) continue;

    const inline = sanitizeRecipientCandidate(line);
    if (isLikelyLabelRecipientCandidate(inline, line)) return inline;

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 12); j++) {
      const rawNext = clean(lines[j]);
      const nextCandidate = sanitizeRecipientCandidate(rawNext);
      if (!isLikelyLabelRecipientCandidate(nextCandidate, rawNext)) continue;
      return nextCandidate;
    }

    const merged = sanitizeRecipientCandidate(`${line} ${clean(lines[i + 1] || '')}`);
    if (isLikelyLabelRecipientCandidate(merged, `${line} ${clean(lines[i + 1] || '')}`)) return merged;
  }

  const compactText = clean(normalized.replace(/\s+/g, ' '));
  const recipientRegexes = [
    /(?:ABONADO\s+DE\s+DESTINATARIO|DESTINATARIO|SHIP(?:MENT)?\s+TO|SHIP\s+TO|DELIVER\s+TO|SEND\s+TO|CONSIGNEE|RECIPIENT)\s*[:\-]?\s*([A-ZÁÉÍÓÚÑÜ][A-ZÁÉÍÓÚÑÜ'.,\- ]{2,180}?)(?=\s+(?:C\/|CALLE|CARRER|AV\.?|AVENIDA|PLAZA|PZA|POL[ÍI]GONO|CTO\.?|OFICINA|TEL:?|REMITENTE|OBSERVACIONES|N[º°]\s*PEDIDO|CP\b|C[ÓO]DIGO POSTAL|ZIP|CITY|STATE|ESPA[ÑN]A|SPAIN)\b|$)/i,
    /\bABONADO\s+DE\s+DESTINATARIO\s+([A-ZÁÉÍÓÚÑÜ][A-ZÁÉÍÓÚÑÜ'.,\- ]{2,180}?)(?=\s+\d{4,}|\s+(?:CALLE|AVENIDA|PLAZA|C\/|CP\b|ZIP)\b|$)/i,
    /\bD:\s*([A-ZÁÉÍÓÚÑÜ][A-ZÁÉÍÓÚÑÜ'.,\- ]{2,120}?)(?=\s+(?:\d{4,}|ENT\.|SERVICIO|$))/i,
  ];

  for (const regex of recipientRegexes) {
    const match = compactText.match(regex);
    const candidate = sanitizeRecipientCandidate(clean(match?.[1] || ''));
    if (isLikelyLabelRecipientCandidate(candidate, clean(match?.[1] || ''))) return candidate;
  }

  const heuristicLine = lines.find((line) => /(FARMACIA|ITZIAR|ELIZAR)/i.test(line));
  if (heuristicLine) {
    const candidate = sanitizeRecipientCandidate(heuristicLine);
    if (isLikelyRecipient(candidate)) return candidate;
  }

  return '';
}

function canonicalizeKnownLabelRecipient(value: string, context = '') {
  const merged = normalizeCustomerKey(`${value} ${context}`);
  if (/(ITZIAR|ELIZAR)/.test(merged)) return 'ITZIAR ELIZARI';
  if (/FARMACIA.*MERCED/.test(merged) || /FARMACIALAMERCED/.test(merged)) return 'FARMACIA LA MERCED';
  return normalizeCustomerName(value);
}

function isNoiseLine(line: string) {
  const v = clean(line).toUpperCase();
  if (!v) return true;
  return [
    'FACTURA',
    'RESUMEN FISCAL',
    'SUBTOTAL',
    'IVA',
    'TOTAL',
    'SALDO ADEUDADO',
    'TÉRMINOS',
    'N.º DE FACTURA',
    'FECHA DE LA FACTURA',
    'N.º DE ORDEN DE COMPRA',
    'PVP',
    'TARIFA',
    'CANTIDAD',
    'CANT.',
    'NO PEDIDO',
    'ALBARÁN',
    'PORTES',
    'PAGADO EN PRESCRIPCIÓN',
    'INCIDENCIAS',
    'RESPONSABLE',
    'DÍA/HORA',
  ].some((k) => v.includes(k));
}

function isProductAnchorLine(line: string) {
  const code = inferProductCode(line);
  if (!code) return false;
  const v = clean(line).toUpperCase();
  if (
    v.includes('PORTES') ||
    v.includes('PAGADO EN PRESCRIPCIÓN') ||
    v.includes('SUBTOTAL') ||
    v.includes('TOTAL')
  ) {
    return false;
  }
  return true;
}

function isPackagingQuantityContext(value: string) {
  const context = clean(value).toLowerCase();
  if (!context) return false;
  return /\b(?:amp|ampolla|ampollas|monodosis|caps|cápsulas|capsulas|comprimidos|sobres|sticks|ml|mg|mcg|g|kg|vial|viales|dosis)\b/.test(
    context,
  );
}

function extractBestQuantity(lines: string[]) {
  const numericCandidates: Array<{ value: number; score: number }> = [];
  const qtyWithUnitRegex = /(\d{1,4}(?:[.,]\d{1,3})?)\s*(box|caja|cajas|ud|uds|unidad|unidades)\b/gi;
  const numberRegex = /(\d{1,4}(?:[.,]\d{1,3})?)/g;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = clean(lines[idx]);
    const upper = rawLine.toUpperCase();
    if (!rawLine) continue;

    const unitMatches = [...rawLine.matchAll(qtyWithUnitRegex)];
    for (const m of unitMatches) {
      const v = parseSpanishNumber(m[1]);
      if (v > 0 && v <= 5000) {
        numericCandidates.push({ value: v, score: 100 - idx * 4 });
      }
    }

    const hasCurrency = /€|¤|EUR|PVP|TARIFA|SUBTOTAL|IVA|TOTAL/i.test(rawLine);
    const matches = [...rawLine.matchAll(numberRegex)];
    for (const m of matches) {
      const token = clean(m[1]);
      const value = parseSpanishNumber(token);
      if (!Number.isFinite(value) || value <= 0 || value > 5000) continue;
      if (hasCurrency) continue;

      const contextStart = Math.max(0, (m.index || 0) - 8);
      const contextEnd = Math.min(rawLine.length, (m.index || 0) + token.length + 8);
      const context = rawLine.slice(contextStart, contextEnd).toLowerCase();
      if (/ml|vial|viales/.test(context)) continue;
      if (isPackagingQuantityContext(context)) continue;
      if (/^0\d+$/.test(token)) continue;

      let score = 50 - idx * 3;
      if (/^\d+$/.test(token)) score += 10;
      if (/,/.test(token)) score += 5;
      numericCandidates.push({ value, score });
    }
  }

  if (numericCandidates.length === 0) return 0;
  numericCandidates.sort((a, b) => b.score - a.score);
  return numericCandidates[0].value;
}

function extractLotFromSegment(lines: string[]) {
  for (const line of lines) {
    const m = clean(line).toUpperCase().match(/\b(?:\d{4}[A-Z]\d{2}|\d{6})\b/);
    if (m?.[0]) return m[0];
  }
  return '';
}

function extractQuantityFromSegment(lines: string[]) {
  for (let i = 0; i < lines.length; i++) {
    // Caso columna separada: línea con "1" y justo después importe "22,50€".
    const standaloneQty = clean(lines[i]).match(/^(\d{1,4}(?:[.,]\d{1,2})?)$/);
    if (!standaloneQty?.[1]) continue;
    const next = clean(lines[i + 1] || '');
    if (!/\d{1,4}(?:[.,]\d{2})\s*[€¤]/.test(next)) continue;
    const qty = parseSpanishNumber(standaloneQty[1]);
    if (qty > 0) return qty;
  }

  for (const line of lines) {
    // Caso frecuente en albaranes/mi médico:
    // "... PRODUCTO ... 1 22,50€ 22,50€" -> cantidad = 1
    const qtyBeforePrice = clean(line).match(
      /\b(\d{1,4}(?:[.,]\d{1,2})?)(?=\s+[-+]?\d{1,4}(?:[.,]\d{2})\s*[€¤])/,
    );
    if (qtyBeforePrice?.[1]) {
      const qty = parseSpanishNumber(qtyBeforePrice[1]);
      if (qty > 0) return qty;
    }
  }

  for (const line of lines) {
    const triple = clean(line).match(
      /(\d{1,3}(?:\.\d{3})*,\d{2})\s+(-?\d{1,3}(?:\.\d{3})*,\d{2})\s+(-?\d{1,3}(?:\.\d{3})*,\d{2})/,
    );
    if (triple?.[1]) {
      const qty = parseSpanishNumber(triple[1]);
      if (qty > 0) return qty;
    }
  }

  for (const line of lines) {
    const m = clean(line).match(/\b\d{3,}\s+(\d{1,3})\s+\d{1,3},\d{2}\s*[€¤]/);
    if (m?.[1]) {
      const qty = parseSpanishNumber(m[1]);
      if (qty > 0) return qty;
    }
  }

  for (const line of lines) {
    const withUnit = clean(line).match(/(\d{1,4}(?:[.,]\d{1,3})?)\s*(box|caja|cajas|ud|uds|unidad|unidades)\b/i);
    if (withUnit?.[1]) {
      const qty = parseSpanishNumber(withUnit[1]);
      if (qty > 0) return qty;
    }
  }

  return extractBestQuantity(lines);
}

function extractCustomerFromGreeting(text: string) {
  const normalized = clean(text.replace(/\r/g, '\n'));
  if (!normalized) return '';

  const greetingMatch = normalized.match(/(?:^|\n)\s*HOLA\s+([^,\n]{3,120})(?:,|\n)/i);
  if (greetingMatch?.[1]) {
    const candidate = normalizeCustomerName(greetingMatch[1]);
    if (candidate.length >= 3) return candidate;
  }

  return '';
}

function normalizeProductRaw(line: string) {
  return clean(line).replace(/^\d+\s+/, '');
}

function splitInvoiceTokenByProductAnchors(token: string) {
  const raw = clean(token);
  if (!raw) return [] as string[];
  if (/\bSOLAR\s*VITAL\s+ISOTONIC\b|\bSOLARVITAL\s+ISOTONIC\b|\bSOLARVITAL\s+ISOT[ÓO]NICO\b/i.test(raw)) {
    return [raw];
  }
  const anchorRegex =
    /\b(KIT\s*BELLEZA|BELLEZA|AVHIRO|AVIRO|ENTEROVITAL|ENTHEROVITAL|ENTHERO|ISOTONIC|ISOTONICO|ISOTÓNICO|SOLAR\s*VITAL|SOLARVITAL|REGENERIUM|REGENERYUM|KHALA|KALAH|CALA)\b/gi;
  const matches = Array.from(raw.matchAll(anchorRegex));
  if (matches.length <= 1) return [raw];

  const chunks: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index ?? 0;
    const end = i < matches.length - 1 ? (matches[i + 1].index ?? raw.length) : raw.length;
    const segment = clean(raw.slice(start, end));
    if (segment) chunks.push(segment);
  }
  return chunks.length > 0 ? chunks : [raw];
}

function extractInvoiceLines(text: string): BillingOrderLine[] {
  const parsed: BillingOrderLine[] = [];
  const dedupe = new Set<string>();
  const tokens = normalizeTextLines(text);
  const expandedTokens = tokens.flatMap((token) => splitInvoiceTokenByProductAnchors(token));

  const pushLine = (productRaw: string, segment: string[]) => {
    const productCode = inferProductCode(productRaw);
    if (!productCode) return;

    const quantity = extractQuantityFromSegment(segment);
    const loteFromDescription = extractLotFromSegment(segment);
    const unit = /(caja|box|ud|uds|unid)/i.test(segment.join(' ')) ? 'box' : 'box';
    const key = `${productCode}|${Math.round(quantity * 100)}|${loteFromDescription}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);

    parsed.push({
      id: uid('line'),
      productCode,
      productRaw: normalizeProductRaw(productRaw),
      quantity,
      unit,
      lote: loteFromDescription,
      lotePending: !loteFromDescription,
      notes: quantity <= 0 ? 'Cantidad pendiente de revisión manual.' : undefined,
    });
  };

  // 1) Barrido principal por anclas de producto.
  const anchors = expandedTokens
    .map((line, idx) => ({ idx, line }))
    .filter((e) => isProductAnchorLine(e.line));

  for (let i = 0; i < anchors.length; i++) {
    const start = anchors[i].idx;
    const end = i < anchors.length - 1 ? anchors[i + 1].idx - 1 : Math.min(expandedTokens.length - 1, start + 8);
    const segment = expandedTokens.slice(start, end + 1).filter((l) => !isNoiseLine(l));
    pushLine(anchors[i].line, segment);
  }

  // 2) Barrido de refuerzo: algunas facturas mezclan líneas y se escapan artículos.
  for (let i = 0; i < expandedTokens.length; i++) {
    const line = expandedTokens[i];
    if (!isProductAnchorLine(line)) continue;
    const segment = expandedTokens.slice(i, Math.min(expandedTokens.length, i + 6)).filter((l) => !isNoiseLine(l));
    pushLine(line, segment);
  }

  if (parsed.length === 0) {
    parsed.push({
      id: uid('line'),
      productCode: inferProductCode(text),
      productRaw: '',
      quantity: 0,
      unit: 'box',
      lote: '',
      lotePending: true,
      notes: 'No se pudo leer la línea automáticamente. Completar manual.',
    });
  }

  return parsed;
}

function extractTransferLines(text: string): BillingOrderLine[] {
  const tokens = normalizeTextLines(text);
  const lines: BillingOrderLine[] = [];
  const dedupe = new Set<string>();

  const isTransferRowAnchor = (line: string) => /^\d+\s+/.test(clean(line)) && isProductAnchorLine(line);
  const anchors = tokens
    .map((line, idx) => ({ line, idx }))
    .filter(({ line }) => isTransferRowAnchor(line));

  const extractTransferQuantityFromSegment = (segment: string[]) => {
    const rows = segment.map((line) => clean(line)).filter(Boolean);
    if (rows.length === 0) return 0;
    const MAX_TRANSFER_QTY = 600;

    for (let i = 0; i < rows.length; i++) {
      const valueOnly = rows[i].match(/^(\d{1,4}(?:\.\d{3})?,\d{2})$/);
      if (!valueOnly) continue;
      const next = clean(rows[i + 1] || '').toLowerCase();
      if (next.includes('box') || next.includes('caja') || next.includes('ud')) {
        const qty = parseSpanishNumber(valueOnly[1]);
        if (qty > 0 && qty <= MAX_TRANSFER_QTY) return qty;
      }
    }

    const scored: Array<{ value: number; score: number }> = [];
    for (let i = 0; i < rows.length; i++) {
      const line = rows[i];
      const lower = line.toLowerCase();

      const withUnit = line.match(/(\d{1,4}(?:\.\d{3})?,\d{2}|\d{1,4})\s*(box|caja|cajas|ud|uds|unidad|unidades)\b/i);
      if (withUnit?.[1]) {
        const qty = parseSpanishNumber(withUnit[1]);
        if (qty > 0 && qty <= MAX_TRANSFER_QTY) scored.push({ value: qty, score: 120 });
      }

      const decimalOnly = line.match(/^(\d{1,4}(?:\.\d{3})?,\d{2})$/);
      if (decimalOnly?.[1]) {
        const qty = parseSpanishNumber(decimalOnly[1]);
        if (qty > 0 && qty <= MAX_TRANSFER_QTY) {
          let score = 70;
          const prev = clean(rows[i - 1] || '').toLowerCase();
          const next = clean(rows[i + 1] || '').toLowerCase();
          if (next.includes('box') || next.includes('caja') || next.includes('ud')) score += 40;
          if (prev.includes('total') || next.includes('total') || next.includes('€') || prev.includes('€')) score -= 50;
          scored.push({ value: qty, score });
        }
      }

      if (/(€|eur|total|subtotal|tarifa|precio|iva)/i.test(lower)) continue;
    }

    if (scored.length === 0) return 0;
    scored.sort((a, b) => b.score - a.score);
    return scored[0].value;
  };

  const anchorsOrFallback = anchors.length
    ? anchors
    : tokens.map((line, idx) => ({ line, idx })).filter(({ line }) => isProductAnchorLine(line));

  for (let i = 0; i < anchorsOrFallback.length; i++) {
    const start = anchorsOrFallback[i].idx;
    const end =
      i < anchorsOrFallback.length - 1
        ? anchorsOrFallback[i + 1].idx - 1
        : Math.min(tokens.length - 1, start + 12);
    const segment = tokens.slice(start, end + 1);
    const anchorLine = clean(anchorsOrFallback[i].line);
    const productRaw = normalizeProductRaw(anchorLine.replace(/^\d+\s+/, ''));
    const productCode = inferProductCode(productRaw || anchorLine);
    if (!productCode) continue;

    const lote = extractLotFromSegment(segment);
    const anchorDecimals = [...anchorLine.matchAll(/\d{1,4}(?:\.\d{3})?,\d{2}/g)]
      .map((m) => parseSpanishNumber(m[0]))
      .filter((v) => Number.isFinite(v) && v > 0 && v <= 600);
    const quantity = anchorDecimals.length >= 2 ? anchorDecimals[0] : extractTransferQuantityFromSegment(segment);
    const key = `${productCode}|${lote}|${Math.round(quantity * 100)}`;
    if (dedupe.has(key)) continue;
    dedupe.add(key);

    lines.push({
      id: uid('line'),
      productCode,
      productRaw,
      quantity,
      unit: 'box',
      lote,
      lotePending: !lote,
      notes: quantity <= 0 ? 'Cantidad pendiente de revisión manual.' : undefined,
    });
  }

  if (lines.length > 0) return lines;
  return extractInvoiceLines(text);
}

async function extractPdfTextFromArrayBuffer(buffer: ArrayBuffer): Promise<string> {
  const pages = await extractPdfPagesTextFromArrayBuffer(buffer);
  return clean(pages.join('\n'));
}

async function extractPdfPagesTextFromArrayBuffer(buffer: ArrayBuffer): Promise<string[]> {
  try {
    const loadingTask = (pdfjsLib as any).getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    const pdf = await loadingTask.promise;
    const pagesText: string[] = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const byY = new Map<number, string[]>();

      for (const item of (textContent.items || []) as any[]) {
        const str = clean(item?.str);
        if (!str) continue;
        const yRaw = Number(item?.transform?.[5] ?? 0);
        const y = Number.isFinite(yRaw) ? Math.round(yRaw * 10) / 10 : 0;
        if (!byY.has(y)) byY.set(y, []);
        byY.get(y)!.push(str);
      }

      const pageLines = Array.from(byY.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([, parts]) => clean(parts.join(' ')))
        .filter(Boolean);

      pagesText.push(pageLines.join('\n'));
    }

    const normalizedPages = pagesText.map((p) => clean(p));
    const needsOcr = normalizedPages.some((pageText) => pageText.length < OCR_MIN_TEXT_LENGTH);
    if (!needsOcr) {
      const cleanedPages = normalizedPages.filter(Boolean);
      if (cleanedPages.length > 0 && clean(cleanedPages.join('\n')).length > OCR_MIN_TEXT_LENGTH) {
        return cleanedPages;
      }
    }

    const ocrPages = await extractPdfPagesTextWithOcr(pdf, normalizedPages);
    if (ocrPages.length > 0 && clean(ocrPages.join('\n')).length > 6) {
      return ocrPages;
    }

    const cleanedPages = normalizedPages.filter(Boolean);
    if (cleanedPages.length > 0) return cleanedPages;
  } catch (error) {
    console.warn('pdfjs extraction failed, fallback raw parser', error);
  }

  const fallback = clean(extractPdfTextFromRawPdf(buffer));
  return fallback ? [fallback] : [];
}

function isTransferDocText(text: string) {
  const upper = clean(text).toUpperCase();
  return (
    upper.includes('ORDEN DE TRANSFERENCIA') ||
    upper.includes('ALMACÉN DE ORIGEN') ||
    upper.includes('ALMACEN DE ORIGEN')
  );
}

function hasMeaningfulOrderLines(order: BillingOrder) {
  return order.lines.some((line) => {
    const code = clean(line.productCode);
    const qty = Number(line.quantity) || 0;
    return !!code && qty > 0;
  });
}

function isMimedicoDocText(text: string) {
  const upper = clean(text).toUpperCase();
  return (
    upper.includes('PACIENTES.MIMEDICO.COM') ||
    upper.includes('HOJA DE SEGUIMIENTO') ||
    upper.includes('ALBARÁN DE ENTREGA') ||
    upper.includes('ALBARAN DE ENTREGA') ||
    upper.includes('PAGADO EN PRESCRIPCIÓN') ||
    upper.includes('PAGADO EN PRESCRIPCION')
  );
}

function isMimedicoDispatchOrder(order: BillingOrder) {
  const note = clean(order.orderNote).toUpperCase();
  const snippet = clean(order.extractedTextSnippet);
  return note.includes('MIMEDICO') || isMimedicoDocText(snippet);
}

function countLikelyProductAnchors(text: string) {
  const tokens = normalizeTextLines(text);
  return tokens.filter((line) => isProductAnchorLine(line)).length;
}

function scoreOrderCandidate(order: BillingOrder, pageText: string) {
  let score = 0;
  const customer = clean(order.customerName);
  if (customer && customer !== 'CLIENTE SIN DETECTAR') score += 30;
  else score -= 25;

  const anchors = countLikelyProductAnchors(pageText);
  score += Math.min(anchors, 6) * 6;

  const validLines = order.lines.filter((line) => {
    const code = clean(line.productCode);
    const qty = Number(line.quantity) || 0;
    return !!code && qty > 0;
  }).length;
  score += validLines * 18;
  if (validLines === 0) score -= 40;

  const upper = clean(pageText).toUpperCase();
  if (upper.includes('DATOS CLIENTE')) score += 10;
  if (upper.includes('NO PEDIDO')) score += 8;
  if (upper.includes('HOJA DE SEGUIMIENTO')) score += 8;
  if (upper.includes('INCIDENCIAS') && validLines <= 1) score -= 10;
  if (upper.includes('RESUMEN FISCAL') && validLines <= 1) score -= 8;

  return score;
}

function buildOrderSignature(order: BillingOrder) {
  const customerKey = normalizeCustomerKey(order.customerName || '');
  const linesSig = order.lines
    .filter((line) => clean(line.productCode))
    .map((line) => {
      const code = clean(line.productCode);
      const qty = Math.round((Number(line.quantity) || 0) * 100);
      const lote = clean(line.lote).toUpperCase() || '-';
      return `${code}|${qty}|${lote}`;
    })
    .sort()
    .join(';');
  return `${customerKey}|${linesSig}`;
}

function extractDocumentBlocksFromText(text: string) {
  const normalized = clean(text.replace(/\r/g, '\n'));
  if (!normalized) return [] as string[];

  const markers = Array.from(
    normalized.matchAll(
      /(?=^\s*(?:N\.?\s*[º°o]?\s*de\s*factura\b|HOJA\s+DE\s+SEGUIMIENTO\s*N[º°o]?\b|ALBAR[ÁA]N\s+DE\s+ENTREGA\s*N[º°o]?\b|ORDEN\s+DE\s+TRANSFERENCIA\b))/gim,
    ),
  );

  if (markers.length <= 1) return [normalized];

  const blocks: string[] = [];
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i].index ?? 0;
    const end = i < markers.length - 1 ? (markers[i + 1].index ?? normalized.length) : normalized.length;
    const segment = clean(normalized.slice(start, end));
    if (segment) blocks.push(segment);
  }
  return blocks.length > 0 ? blocks : [normalized];
}

function extractOrderReferenceFromText(text: string) {
  const normalized = clean(text);
  if (!normalized) return '';
  return clean(
    normalized.match(/HOJA\s+DE\s+SEGUIMIENTO\s*N[º°o]?\s*[:\-]?\s*([A-Z0-9_/-]+)/i)?.[1] ||
    normalized.match(/ALBAR[ÁA]N\s+DE\s+ENTREGA\s*N[º°o]?\s*[:\-]?\s*([A-Z0-9_/-]+)/i)?.[1] ||
    normalized.match(/N[º°o]?\s*PEDIDO[:\-\s]*([A-Z0-9_/-]+)/i)?.[1] ||
    normalized.match(/N\.?\s*[º°o]?\s*DE\s*FACTURA[:\-\s]*([A-Z0-9_/-]+)/i)?.[1] ||
    normalized.match(/\b(T\d{2}-\d{4,8}|TR?26-\d{4,8}|\d{4}-\d{4,8})\b/i)?.[1],
  ).toUpperCase();
}

function mergeOrderBlocksByReference(blocks: string[]) {
  if (blocks.length <= 1) return blocks;
  const grouped: Array<{ key: string; parts: string[] }> = [];

  for (const block of blocks) {
    const key = extractOrderReferenceFromText(block) || `BLOCK_${grouped.length + 1}`;
    const existing = grouped.find((item) => item.key === key);
    if (existing) {
      existing.parts.push(block);
      continue;
    }
    grouped.push({ key, parts: [block] });
  }

  return grouped.map((item) => clean(item.parts.join('\n'))).filter(Boolean);
}

function buildOrderIdentityKey(order: BillingOrder) {
  const doc = clean(order.documentType).toUpperCase();
  const movement = clean(order.movementType).toLowerCase();
  const source = clean(order.sourceWarehouse).toUpperCase();
  const destination = clean(order.transferDestination || '').toUpperCase();
  const invoice = clean(order.invoiceNumber).toUpperCase();
  const date = clean(order.invoiceDate);
  const customer = normalizeCustomerKey(order.customerName || '');
  const lines = order.lines
    .map((line) => {
      const code = clean(line.productCode).toUpperCase();
      const lote = clean(line.lote).toUpperCase();
      const qty = Number(line.quantity) || 0;
      return `${code}|${lote}|${qty}`;
    })
    .sort()
    .join(';');
  return `${doc}|${movement}|${source}|${destination}|${invoice}|${date}|${customer}|${lines}`;
}

function scoreOrderForDedup(order: BillingOrder) {
  let score = 0;
  const labels = getOrderLabels(order);
  score += labels.length * 25;
  score += Math.max(0, getOrderRequiredPackages(order)) * 4;
  score += order.lines.filter((line) => !line.lotePending && !!clean(line.lote)).length * 6;
  score += order.lines.filter((line) => Number(line.quantity) > 0 && !!clean(line.productCode)).length * 5;
  // Nunca priorizar CANCELADO frente a un pedido activo equivalente:
  // evita que "desaparezcan" pedidos vigentes por dedupe entre clientes.
  if (order.status === 'CANCELADO') score -= 200;
  if (order.status === 'DESPACHADO') score += 60;
  if (order.status === 'EN_PREPARACION') score += 20;
  if (clean(order.sourcePdfRef)) score += 4;
  return score;
}

function dedupeOrdersPreservingBest(orders: BillingOrder[]) {
  if (!Array.isArray(orders) || orders.length <= 1) return Array.isArray(orders) ? orders : [];
  const byKey = new Map<string, BillingOrder>();
  const orderOfKeys: string[] = [];

  for (const order of orders) {
    const key = buildOrderIdentityKey(order);
    if (!byKey.has(key)) {
      byKey.set(key, order);
      orderOfKeys.push(key);
      continue;
    }
    const existing = byKey.get(key)!;
    const existingCancelled = existing.status === 'CANCELADO' || !!clean((existing as any).cancelledAt);
    const incomingCancelled = order.status === 'CANCELADO' || !!clean((order as any).cancelledAt);
    if (existingCancelled !== incomingCancelled) {
      byKey.set(key, existingCancelled ? order : existing);
      continue;
    }
    const existingScore = scoreOrderForDedup(existing);
    const incomingScore = scoreOrderForDedup(order);
    if (incomingScore > existingScore) {
      byKey.set(key, order);
    }
  }

  return orderOfKeys
    .map((key) => byKey.get(key))
    .filter((o): o is BillingOrder => !!o);
}

function parseOrdersFromExtractedPages(
  pagesText: string[],
  fileName: string,
  warehouse: BillingWarehouse,
  actor: string,
  sourcePdfRef?: string,
): BillingOrder[] {
  const normalizedPages = pagesText.map((p) => clean(p)).filter(Boolean);
  const fullText = clean(normalizedPages.join('\n'));
  if (!fullText) return [];

  if (isTransferDocText(fullText)) {
    return [parseTransferFromText(fullText, fileName, warehouse, actor, sourcePdfRef)];
  }

  const rawBlocks = normalizedPages.flatMap((pageText) => extractDocumentBlocksFromText(pageText));
  const parsingBlocks = isMimedicoDocText(fullText) ? mergeOrderBlocksByReference(rawBlocks) : rawBlocks;
  const perBlockCandidates = parsingBlocks.map((blockText) => ({
    pageText: blockText,
    order: parseOrderFromText(blockText, fileName, warehouse, actor, sourcePdfRef),
  }));

  const validPerBlock = perBlockCandidates.filter(({ order }) => hasMeaningfulOrderLines(order));
  if (validPerBlock.length === 0) {
    return [parseInvoiceFromText(fullText, fileName, warehouse, actor, sourcePdfRef)];
  }

  if (isMimedicoDocText(fullText)) {
    const directOrders = dedupeOrdersPreservingBest(validPerBlock.map((item) => item.order));
    if (directOrders.length > 0) return directOrders;
  }

  const unique = new Map<string, { order: BillingOrder; pageText: string; score: number }>();
  for (const candidate of validPerBlock) {
    const sig = buildOrderIdentityKey(candidate.order) || buildOrderSignature(candidate.order);
    if (!sig || sig.endsWith('|')) continue;
    const score = scoreOrderCandidate(candidate.order, candidate.pageText);
    const existing = unique.get(sig);
    if (!existing || score > existing.score) {
      unique.set(sig, { order: candidate.order, pageText: candidate.pageText, score });
    }
  }

  let deduped = Array.from(unique.values());
  deduped = deduped
    .filter((item) => item.score >= 20)
    .sort((a, b) => b.score - a.score);

  if (deduped.length === 0) {
    return [parseInvoiceFromText(fullText, fileName, warehouse, actor, sourcePdfRef)];
  }

  if (isMimedicoDocText(fullText)) {
    const byCustomer = new Map<string, { order: BillingOrder; score: number }>();
    for (const item of deduped) {
      const customerKey = normalizeCustomerKey(item.order.customerName || '');
      const key = customerKey || `NO_CUSTOMER_${item.order.id}`;
      const existing = byCustomer.get(key);
      if (!existing || item.score > existing.score) {
        byCustomer.set(key, { order: item.order, score: item.score });
      }
    }
    const grouped = Array.from(byCustomer.values()).map((v) => v.order);
    if (grouped.length >= 2) return grouped;
  }

  const dedupedOrders = deduped.map((d) => d.order);
  if (dedupedOrders.length >= 2) return dedupedOrders;

  return [parseInvoiceFromText(fullText, fileName, warehouse, actor, sourcePdfRef)];
}

function parseLabelsFromExtractedPages(
  pagesText: string[],
  fileName: string,
  sourcePdfRef?: string,
) {
  const normalizedPages = pagesText.map((p) => clean(p)).filter(Boolean);
  if (normalizedPages.length === 0) {
    return [parseLabelFromText(fileName || 'ETIQUETA', fileName, sourcePdfRef)];
  }

  if (normalizedPages.length === 1) {
    return [parseLabelFromText(normalizedPages[0], fileName, sourcePdfRef)];
  }

  const labels = normalizedPages
    .map((pageText, idx) => {
      const parsed = parseLabelFromText(pageText, fileName, sourcePdfRef);
      return {
        ...parsed,
        sourceFileName: buildLabelDisplayFileName(fileName, parsed.customerName, idx + 1),
      };
    });

  return labels.length > 0 ? labels : [parseLabelFromText(normalizedPages.join('\n'), fileName, sourcePdfRef)];
}

function parseInvoiceFromText(
  text: string,
  fileName: string,
  warehouse: BillingWarehouse,
  actor: string,
  sourcePdfRef?: string,
): BillingOrder {
  const normalized = text.replace(/\r/g, '\n').replace(/\n{2,}/g, '\n');
  const lines = normalizeTextLines(normalized);
  const textUpper = normalized.toUpperCase();
  const isSegLabFormat = /HOJA\s+DE\s+SEGUIMIENTO|PACIENTES\.MIMEDICO\.COM/i.test(textUpper);
  const normalizedForLines = isSegLabFormat ? normalized.split(/INCIDENCIA\s+PEDIDO/i)[0] || normalized : normalized;

  const invoiceNumber =
    findValueAfterLabel(lines, /^N\.?\s*[º°o]?\s*de\s*factura[:\-\s]*/i) ||
    findValueAfterLabel(lines, /^HOJA\s+DE\s+SEGUIMIENTO\s*N[º°o]?[:\-\s]*/i) ||
    findValueAfterLabel(lines, /^ALBAR[ÁA]N\s+DE\s+ENTREGA\s*N[º°o]?[:\-\s]*/i) ||
    findValueAfterLabel(lines, /^N[º°o]?\s*PEDIDO[:\-\s]*/i) ||
    clean(textUpper.match(/\b(\d{4}[-/]\d{4,8})\b/)?.[1]) ||
    `SIN-NUM-${uid('fac')}`;

  const dateRaw =
    findValueAfterLabel(lines, /^FECHA\s+DE\s+LA\s+FACTURA[:\-\s]*/i) ||
    clean(normalized.match(/(\d{2}\/\d{2}\/\d{4})/)?.[1]);
  const invoiceDate = toIsoDate(dateRaw);

  let customerName =
    findCustomerFromLines(lines) ||
    extractCustomerFromGreeting(normalized) ||
    findValueAfterLabel(lines, /^FACTURAR\s+A[:\-\s]*/i, 8) ||
    findValueAfterLabel(lines, /^DATOS\s+CLIENTE[:\-\s]*/i, 3) ||
    findValueAfterLabel(lines, /^CLIENTE[:\-\s]*/i, 4) ||
    clean(normalized.match(/\n([A-ZÁÉÍÓÚÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÑ]{2,}){1,5})\nTel[:\s]/i)?.[1]);
  customerName = normalizeCustomerName(customerName);
  if (/^(DATOS CLIENTE|CLIENTE)$/i.test(customerName)) {
    customerName = '';
  }
  if (isSegLabFormat) {
    if (!customerName) {
      for (let i = 0; i < lines.length; i++) {
        if (!/DATOS\s+CLIENTE.*DATOS\s+PRESCRIPTOR/i.test(lines[i])) continue;
        const next = clean(lines[i + 1] || '');
        const headerMatch = next.match(/^([A-ZÁÉÍÓÚÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÑ]{2,}){1,4})\b/);
        if (headerMatch?.[1]) {
          customerName = clean(headerMatch[1]);
          break;
        }
      }
    }
    const m = normalized.match(/\n([A-ZÁÉÍÓÚÑ]+(?:\s+[A-ZÁÉÍÓÚÑ]+){1,4})\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+/);
    if (m?.[1]) customerName = normalizeCustomerName(m[1]);
  }

  const customerNif =
    clean(normalized.match(/\bNIF\b\s*([A-Z0-9]+)/i)?.[1]) ||
    clean(normalized.match(/\b[A-Z]\d{8}\b/)?.[0]);
  const invoiceLines = extractInvoiceLines(normalizedForLines);
  const hasPending = invoiceLines.some((line) => line.lotePending || !clean(line.lote));
  const orderNote = isMimedicoDocText(normalized) ? 'Pertenece a MIMEDICO' : '';
  const createdAt = nowIso();

  const id = uid('ord');
  return {
    id,
    createdAt,
    lastChangedAt: createdAt,
    requiredPackagesUpdatedAt: createdAt,
    createdBy: actor || 'Sistema',
    documentType: 'FACTURA',
    movementType: 'venta',
    sourceWarehouse: warehouse,
    inventoryTarget: warehouse === 'CANET' ? 'canet' : 'huarte',
    invoiceNumber,
    invoiceDate,
    customerName: customerName || 'CLIENTE SIN DETECTAR',
    customerNif,
    sourceFileName: fileName,
    sourcePdfRef: clean(sourcePdfRef) || `order_${id}`,
    orderNote,
    requiredPackages: 0,
    labels: [],
    status: hasPending ? 'PENDIENTE_MANUAL' : 'PENDIENTE_BULTOS',
    extractedTextSnippet: normalized.slice(0, 600),
    lines: invoiceLines,
  };
}

function parseTransferFromText(
  text: string,
  fileName: string,
  fallbackWarehouse: BillingWarehouse,
  actor: string,
  sourcePdfRef?: string,
): BillingOrder {
  const normalized = text.replace(/\r/g, '\n').replace(/\n{2,}/g, '\n');
  const lines = normalizeTextLines(normalized);

  const transferNumber =
    findValueAfterLabel(lines, /^ORDEN\s+DE\s+TRANSFERENCIA\s*N[º°o]?[.\s:\/-]*/i) ||
    clean(normalized.match(/\bT\d{2}-\d{4,8}\b/i)?.[0]) ||
    clean(normalized.match(/\bTR?26-\d{4,8}\b/i)?.[0]) ||
    `T-${uid('ot')}`;

  const dateRaw =
    findValueAfterLabel(lines, /^FECHA[:\-\s]*/i) ||
    clean(normalized.match(/(\d{2}\/\d{2}\/\d{4})/)?.[1]);
  const invoiceDate = toIsoDate(dateRaw);

  const originRaw = findValueAfterLabel(lines, /^ALMAC[EÉ]N\s+DE\s+ORIGEN[:\-\s]*/i, 4);
  const destinationRaw = findValueAfterLabel(lines, /^ALMAC[EÉ]N\s+DE\s+DESTINO[:\-\s]*/i, 4);
  const sourceWarehouse = normalizeWarehouseAlias(originRaw) || fallbackWarehouse;
  const transferOrigin = normalizeTransferNode(originRaw) || sourceWarehouse;
  const transferDestination = normalizeTransferDestination(destinationRaw);

  const motive = findValueAfterLabel(lines, /^MOTIVO[:\-\s]*/i, 3);
  const customerName = transferDestination || 'DESTINO POR DEFINIR';
  const transferLines = extractTransferLines(normalized);
  const hasPending = transferLines.some((line) => line.lotePending || !clean(line.lote));
  const createdAt = nowIso();

  const id = uid('ord');
  return {
    id,
    createdAt,
    lastChangedAt: createdAt,
    requiredPackagesUpdatedAt: createdAt,
    createdBy: actor || 'Sistema',
    documentType: 'TRANSFERENCIA',
    movementType: 'traspaso',
    sourceWarehouse,
    transferOrigin,
    transferDestination,
    inventoryTarget: inventoryBranchForTransferNode(transferOrigin, sourceWarehouse === 'CANET' ? 'canet' : 'huarte'),
    invoiceNumber: transferNumber,
    invoiceDate,
    customerName,
    customerNif: '',
    sourceFileName: fileName,
    sourcePdfRef: clean(sourcePdfRef) || `order_${id}`,
    orderNote: motive ? `Motivo: ${motive}` : 'Solicitud de transferencia',
    requiredPackages: 0,
    labels: [],
    status: hasPending ? 'PENDIENTE_MANUAL' : 'PENDIENTE_BULTOS',
    extractedTextSnippet: normalized.slice(0, 600),
    lines: transferLines,
  };
}

function parseLabelFromText(text: string, fileName: string, sourcePdfRef?: string): BillingLabelDoc {
  const normalized = text.replace(/\r/g, '\n').replace(/\n{2,}/g, '\n');
  const lines = normalizeTextLines(normalized);
  const detectedCustomer =
    extractRecipientFromLabelText(normalized) ||
    findShipmentToCustomer(lines) ||
    findValueAfterLabel(lines, /^ABONADO\s+DE\s+DESTINATARIO[:\-\s]*/i, 6) ||
    findValueAfterLabel(lines, /^DESTINATARIO[:\-\s]*/i, 6) ||
    findValueAfterLabel(lines, /^CLIENTE[:\-\s]*/i, 6) ||
    findValueAfterLabel(lines, /^SHIP(?:MENT)?\s+TO[:\-\s]*/i, 6) ||
    findValueAfterLabel(lines, /^DELIVER\s+TO[:\-\s]*/i, 6) ||
    findCustomerFromLines(lines) ||
    inferCustomerFromFileName(fileName);
  const customerName = canonicalizeKnownLabelRecipient(
    normalizeCustomerName(detectedCustomer) || 'CLIENTE SIN DETECTAR',
    `${normalized}\n${fileName}`,
  );

  const createdAt = nowIso();
  const id = uid('lbl');
  return {
    id,
    createdAt,
    lastChangedAt: createdAt,
    sourceFileName: buildLabelDisplayFileName(fileName, customerName),
    sourcePdfRef: clean(sourcePdfRef) || `label_${id}`,
    customerName,
    customerKey: normalizeCustomerKey(customerName),
    extractedTextSnippet: normalized.slice(0, 600),
  };
}

function parseOrderFromText(
  text: string,
  fileName: string,
  warehouse: BillingWarehouse,
  actor: string,
  sourcePdfRef?: string,
): BillingOrder {
  if (isTransferDocText(text)) {
    return parseTransferFromText(text, fileName, warehouse, actor, sourcePdfRef);
  }
  return parseInvoiceFromText(text, fileName, warehouse, actor, sourcePdfRef);
}

function statusClass(status: BillingOrderStatus) {
  if (status === 'DESPACHADO') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  if (status === 'EN_PREPARACION') return 'bg-sky-100 text-sky-800 border-sky-200';
  if (status === 'PENDIENTE_ETIQUETAS') return 'bg-cyan-100 text-cyan-800 border-cyan-200';
  if (status === 'PENDIENTE_BULTOS') return 'bg-amber-100 text-amber-800 border-amber-200';
  if (status === 'PENDIENTE_PREPARACION') return 'bg-slate-100 text-slate-800 border-slate-200';
  if (status === 'PENDIENTE_MANUAL') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function getOrderLabels(order: BillingOrder): BillingLabelAttachment[] {
  const detachedIds = new Set((Array.isArray(order.detachedLabelIds) ? order.detachedLabelIds : []).map((id) => clean(id)).filter(Boolean));
  if (Array.isArray(order.labels) && order.labels.length > 0) {
    const filtered = order.labels.filter((label) => !detachedIds.has(clean(label.id)));
    if (filtered.length > 0) return filtered;
  }
  if (detachedIds.size > 0) return [];
  if (order.labelPdfDataUrl || order.labelFileName) {
    return [
      {
        id: `legacy-${order.id}`,
        sourceFileName: order.labelFileName || 'Etiqueta',
        sourcePdfRef: `legacy_label_${order.id}`,
        sourcePdfDataUrl: order.labelPdfDataUrl,
        customerName: order.customerName,
        attachedAt: order.createdAt || new Date().toISOString(),
      },
    ];
  }
  return [];
}

function getLabelDisplayFileName(label: Pick<BillingLabelDoc | BillingLabelAttachment, 'sourceFileName' | 'customerName'>) {
  return buildLabelDisplayFileName(clean(label.sourceFileName) || 'Etiqueta.pdf', clean(label.customerName));
}

function getOrderRequiredPackages(order: BillingOrder) {
  const raw = Number((order as any).requiredPackages);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.floor(raw));
}

function getOrderShippingWeightKg(order: BillingOrder) {
  const raw = Number((order as any).shippingWeightKg);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, raw);
}

function orderRequiresLabels(order: BillingOrder) {
  const dispatchTarget = clean((order as any).inventoryTarget).toLowerCase();
  if (dispatchTarget === 'canet') return true;
  if (dispatchTarget === 'huarte') return false;
  return clean(order.sourceWarehouse).toUpperCase() === 'CANET';
}

function recomputeOrderStatus(order: BillingOrder): BillingOrderStatus {
  if (clean((order as any).cancelledAt)) return 'CANCELADO';
  if (order.status === 'CANCELADO' || order.status === 'DESPACHADO') return order.status;
  const hasPendingLot = order.lines.some((line) => line.lotePending || !clean(line.lote));
  if (hasPendingLot) return 'PENDIENTE_MANUAL';
  if (order.status === 'EN_PREPARACION') return 'EN_PREPARACION';
  if (!orderRequiresLabels(order)) {
    return 'PENDIENTE_PREPARACION';
  }
  const requiredPackages = getOrderRequiredPackages(order);
  if (requiredPackages <= 0) return 'PENDIENTE_BULTOS';
  const labelsAttached = getOrderLabels(order).length;
  if (labelsAttached < 1) return 'PENDIENTE_ETIQUETAS';
  return 'PENDIENTE_PREPARACION';
}

function formatDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return clean(iso);
  return d.toLocaleDateString('es-ES');
}

function normalizeSearchValue(value: unknown) {
  return clean(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function nowIso() {
  return new Date().toISOString();
}

function isLabelDocActive(label: BillingLabelDoc) {
  return !clean(label.consumedAt) && !clean(label.cancelledAt) && !clean(label.detachedAt);
}

function isLabelDocVisibleInQueue(label: BillingLabelDoc) {
  return !clean(label.consumedAt) && !clean(label.cancelledAt);
}

function escapeForIlike(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

async function withUiTimeout<T>(
  operation: () => Promise<T>,
  label: string,
  timeoutMs = 20000,
): Promise<T> {
  let settled = false;
  return await new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      settled = true;
      reject(new Error(`${label}: Tiempo de espera agotado al conectar con base de datos.`));
    }, timeoutMs);

    operation()
      .then((result) => {
        if (settled) return;
        window.clearTimeout(timer);
        resolve(result);
      })
      .catch((error) => {
        if (settled) return;
        window.clearTimeout(timer);
        reject(error);
      });
  });
}

const waitMs = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

export default function FacturacionPage() {
  const { currentUser } = useAuth();
  const [sourceWarehouse, setSourceWarehouse] = useState<BillingWarehouse>('CANET');
  const [dispatchSearchText, setDispatchSearchText] = useState('');
  const [pendingInboxFiles, setPendingInboxFiles] = useState<File[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [pendingLabelFiles, setPendingLabelFiles] = useState<File[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [dispatchingOrderIds, setDispatchingOrderIds] = useState<string[]>([]);
  const [pendingManualAttachOps, setPendingManualAttachOps] = useState<Array<{
    id: string;
    orderId: string;
    labelId: string;
    createdAtMs: number;
  }>>([]);

  const [orders, setOrders, ordersLoading, ordersPersistence] = useSharedJsonState<BillingOrder[]>(
    FACTURACION_ORDERS_KEY,
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: true,
      pollIntervalMs: 15000,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
      mergeIncomingWithLocal: true,
    },
  );
  const [archives, setArchives, , archivesPersistence] = useSharedJsonState<BillingArchiveEntry[]>(
    FACTURACION_ARCHIVE_KEY,
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: true,
      pollIntervalMs: 30000,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
      mergeIncomingWithLocal: true,
    },
  );
  const [labelQueue, setLabelQueue, , labelsPersistence] = useSharedJsonState<BillingLabelDoc[]>(
    FACTURACION_LABELS_KEY,
    [],
    {
      userId: currentUser?.id,
      initializeIfMissing: true,
      pollIntervalMs: 15000,
      protectFromEmptyOverwrite: true,
      mergeBeforePersist: true,
      mergeIncomingWithLocal: true,
    },
  );
  const [canetBodegas] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_bodegas_v1',
    canetInventorySeed.bodegas as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      mergeIncomingWithLocal: false,
    },
  );
  const [huarteBodegas] = useSharedJsonState<GenericRow[]>(
    'inventory_huarte_bodegas_v1',
    huarteInventorySeed.bodegas as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      mergeIncomingWithLocal: false,
    },
  );
  const [canetProductos] = useSharedJsonState<GenericRow[]>(
    'inventory_canet_productos_v1',
    canetInventorySeed.productos as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      mergeIncomingWithLocal: false,
    },
  );
  const [huarteProductos] = useSharedJsonState<GenericRow[]>(
    'inventory_huarte_productos_v1',
    huarteInventorySeed.productos as GenericRow[],
    {
      userId: currentUser?.id,
      initializeIfMissing: false,
      mergeIncomingWithLocal: false,
    },
  );
  const ordersRef = useRef<BillingOrder[]>([]);
  const labelQueueRef = useRef<BillingLabelDoc[]>([]);
  const pdfBlobCacheRef = useRef<Map<string, string>>(new Map());
  const migratingPdfRefsRef = useRef(false);

  const [canetMovements, , canetLoading, canetMutations] = useInventoryMovementsDB('canet');
  const [huarteMovements, , huarteLoading, huarteMutations] = useInventoryMovementsDB('huarte');
  const closedCanet = useCanetClosingStock(canetMovements, huarteMovements);
  const canetNotReady = closedCanet.loading || !!closedCanet.error || canetLoading || huarteLoading
    || !!canetMutations.lastError || !!huarteMutations.lastError;

  const productCatalogByInventory = useMemo(() => {
  const build = (rows: GenericRow[]) => {
      const map = new Map<string, GenericRow>();
      DEFAULT_KIT_PRODUCTS.forEach((row) => {
        const code = clean(row.producto).toUpperCase();
        if (code) map.set(code, { ...row });
      });
      (rows || []).forEach((row) => {
        const code = clean(row.producto).toUpperCase();
        if (code && code !== 'PRODUCTO' && !isRetiredProductCode(code)) map.set(code, row);
      });
      return map;
    };
    return {
      canet: build(canetProductos),
      huarte: build(huarteProductos),
    };
  }, [canetProductos, huarteProductos]);

  const productOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...PRODUCT_OPTIONS,
          ...Array.from(productCatalogByInventory.canet.keys()),
          ...Array.from(productCatalogByInventory.huarte.keys()),
        ].map((code) => clean(code).toUpperCase()).filter(Boolean)),
      ).sort(),
    [productCatalogByInventory],
  );

  const resolveCatalogProductCodeFromText = useCallback(
    (inventory: 'canet' | 'huarte', textRaw: unknown) => {
      const haystack = normalizeSearchValue(textRaw);
      if (!haystack) return '';
      const rows = [
        ...Array.from(productCatalogByInventory[inventory].values()),
        ...Array.from(productCatalogByInventory.canet.values()),
        ...Array.from(productCatalogByInventory.huarte.values()),
      ];
      const seen = new Set<string>();
      const candidates = rows
        .map((row) => {
          const code = clean(row.producto).toUpperCase();
          if (!code || seen.has(code)) return null;
          seen.add(code);
          const components = normalizeKitComponents(row.kit_componentes || row.componentes_kit);
          const mode = clean(row.modo_stock || row.tipo_producto).toUpperCase();
          const isKit = mode === 'KIT' || components.length > 0;
          if (!isKit) return null;
          const labels = [
            code,
            row.nombre,
            row.descripcion,
            row.tipo_producto,
            row.producto_descripcion,
            ...(Array.isArray(row.aliases) ? row.aliases : [row.aliases]),
          ]
            .map((value) => normalizeSearchValue(value))
            .filter((value) => value.length >= 3);
          const score = labels.reduce((best, label) => {
            if (!label) return best;
            if (haystack === label) return Math.max(best, 100 + label.length);
            if (haystack.includes(label)) return Math.max(best, 80 + label.length);
            if (label.includes(haystack) && haystack.length >= 5) return Math.max(best, 60 + haystack.length);
            return best;
          }, 0);
          return score > 0 ? { code, score } : null;
        })
        .filter((item): item is { code: string; score: number } => !!item)
        .sort((a, b) => b.score - a.score);
      return candidates[0]?.code || '';
    },
    [productCatalogByInventory],
  );

  const getProductCatalogRow = useCallback(
    (inventory: 'canet' | 'huarte', codeRaw: unknown) => {
      const code = clean(codeRaw).toUpperCase();
      return productCatalogByInventory[inventory].get(code) || productCatalogByInventory.canet.get(code) || productCatalogByInventory.huarte.get(code) || null;
    },
    [productCatalogByInventory],
  );

  const getKitComponentsForProduct = useCallback(
    (inventory: 'canet' | 'huarte', codeRaw: unknown) => {
      const row = getProductCatalogRow(inventory, codeRaw);
      if (!row) return [];
      const mode = clean(row.modo_stock || row.tipo_producto).toUpperCase();
      const components = normalizeKitComponents(row.kit_componentes || row.componentes_kit);
      return mode === 'KIT' || components.length > 0 ? components : [];
    },
    [getProductCatalogRow],
  );

  const isKitProduct = useCallback(
    (inventory: 'canet' | 'huarte', codeRaw: unknown) => getKitComponentsForProduct(inventory, codeRaw).length > 0,
    [getKitComponentsForProduct],
  );

  const normalizeOrderKitLines = useCallback(
    (order: BillingOrder): BillingOrder => {
      const inventory: 'canet' | 'huarte' = order.inventoryTarget === 'canet' ? 'canet' : 'huarte';
      let changed = false;
      const lines = order.lines.map((line) => {
        const currentProduct = clean(line.productCode).toUpperCase();
        const inferredKit = resolveCatalogProductCodeFromText(
          inventory,
          `${line.productCode} ${line.productRaw} ${line.notes || ''}`,
        );
        const productCode = inferredKit || currentProduct;
        const lineIsKit = isKitProduct(inventory, productCode);
        if (!lineIsKit) return line;
        changed = changed || productCode !== currentProduct || line.lote !== 'AUTO-KIT' || line.lotePending;
        return {
          ...line,
          productCode,
          lote: 'AUTO-KIT',
          lotePending: false,
          notes: clean(line.notes)
            ? `${clean(line.notes)} · Kit: componentes automáticos`
            : 'Kit: componentes automáticos',
        };
      });
      if (!changed) return order;
      const next = { ...order, lines };
      return {
        ...next,
        status: recomputeOrderStatus(next),
      };
    },
    [isKitProduct, resolveCatalogProductCodeFromText],
  );

  const stockByWarehouseProductLot = useMemo(() => {
    const map = new Map<string, number>();

    const pushInventory = (inventory: 'canet' | 'huarte', movements: InventoryMovementRow[]) => {
      const snapshot = calculateInventoryStockSnapshot(movements, {
        scope: inventory,
        normalizeProduct: (value) => clean(value).toUpperCase(),
        normalizeLot: (value) => clean(value).toUpperCase(),
        normalizeWarehouse: (value) => normalizeInventoryWarehouse(value),
        signedQuantity: signedFromMovement,
        clampNegative: true,
      });
      snapshot.positiveRows.forEach((row) => {
        const key = `${inventory}|${normalizeInventoryWarehouse(row.bodega)}|${clean(row.producto).toUpperCase()}|${clean(row.lote).toUpperCase()}`;
        map.set(key, Math.max(0, row.stock));
      });
    };

    if (!canetNotReady) {
      if (closedCanet.rows) {
        for (const row of closedCanet.rows) {
          map.set(`canet|${row.bodega}|${row.producto.toUpperCase()}|${row.lote.toUpperCase()}`, row.stock);
        }
      } else pushInventory('canet', canetMovements);
    }
    pushInventory('huarte', huarteMovements);

    return map;
  }, [canetMovements, huarteMovements, closedCanet.rows, canetNotReady]);

  const lotOptionsByWarehouseProduct = useMemo(() => {
    const map = new Map<string, Array<{ lote: string; stock: number }>>();

    for (const [key, qty] of stockByWarehouseProductLot.entries()) {
      const [, wh, product, lote] = key.split('|');
      const safeQty = Math.max(0, Math.round(qty));
      if (safeQty <= 0) continue;
      // Lotes disponibles por bodega de ORIGEN (CANET/HUARTE), con stock > 0.
      const groupKey = `${wh}|${product}`;
      const arr = map.get(groupKey) || [];
      arr.push({ lote, stock: safeQty });
      map.set(groupKey, arr);
    }

    for (const [k, arr] of map.entries()) {
      arr.sort((a, b) => b.stock - a.stock || a.lote.localeCompare(b.lote));
      map.set(k, arr);
    }

    return map;
  }, [stockByWarehouseProductLot]);

  const getStockLots = useCallback(
    (inventory: 'canet' | 'huarte', warehouseRaw: unknown, productRaw: unknown) => {
      const warehouse = normalizeInventoryWarehouse(warehouseRaw);
      const product = clean(productRaw).toUpperCase();
      if (!warehouse || !product) return [] as Array<{ lote: string; stock: number }>;
      const rows: Array<{ lote: string; stock: number }> = [];
      for (const [key, stock] of stockByWarehouseProductLot.entries()) {
        const [rowInventory, rowWarehouse, rowProduct, rowLot] = key.split('|');
        if (rowInventory !== inventory) continue;
        if (rowWarehouse !== warehouse) continue;
        if (rowProduct !== product) continue;
        const safeStock = Math.max(0, Number(stock) || 0);
        if (safeStock > 0) rows.push({ lote: rowLot, stock: safeStock });
      }
      return rows.sort((a, b) => b.stock - a.stock || a.lote.localeCompare(b.lote));
    },
    [stockByWarehouseProductLot],
  );

  const convertKitComponentQuantity = useCallback(
    (inventory: 'canet' | 'huarte', componentProductRaw: string, componentQuantity: number, componentUnit: unknown, kitQuantity: number) => {
      const baseQuantity = Math.max(0, componentQuantity) * Math.max(0, kitQuantity);
      if (normalizeKitUnit(componentUnit) !== 'vial') return baseQuantity;
      const row = getProductCatalogRow(inventory, componentProductRaw);
      const vialesPorCaja = Math.max(0, Number(row?.viales_por_caja) || 0);
      return vialesPorCaja > 0 ? baseQuantity / vialesPorCaja : baseQuantity;
    },
    [getProductCatalogRow],
  );

  const allocateStockParts = useCallback(
    (input: {
      inventory: 'canet' | 'huarte';
      warehouse: string;
      productCode: string;
      quantity: number;
      partKeyPrefix: string;
      sourceProductCode: string;
      isKitComponent: boolean;
    }) => {
      const needed = Math.max(0, input.quantity);
      const lots = getStockLots(input.inventory, input.warehouse, input.productCode);
      const parts: DispatchStockPart[] = [];
      let remaining = needed;
      lots.forEach((lot, index) => {
        if (remaining <= 0) return;
        const take = Math.min(remaining, lot.stock);
        if (take <= 0) return;
        parts.push({
          partKey: `${input.partKeyPrefix}:LOT:${lot.lote}:N:${index + 1}`,
          productCode: input.productCode,
          lote: lot.lote,
          quantity: Number(take.toFixed(6)),
          sourceProductCode: input.sourceProductCode,
          isKitComponent: input.isKitComponent,
        });
        remaining = Number((remaining - take).toFixed(6));
      });
      return {
        parts,
        missing: Math.max(0, remaining),
        available: lots.reduce((acc, lot) => acc + Math.max(0, lot.stock), 0),
      };
    },
    [getStockLots],
  );

  const expandLineForDispatch = useCallback(
    (order: BillingOrder, line: BillingOrderLine, sourceInventory: 'canet' | 'huarte', dispatchWarehouse: string) => {
      const productCode = clean(line.productCode).toUpperCase();
      const qty = Math.max(0, parseSpanishNumber(String(line.quantity)));
      const kitComponents = getKitComponentsForProduct(sourceInventory, productCode);
      const errors: string[] = [];

      if (!productCode) return { parts: [] as DispatchStockPart[], errors: [`${line.productRaw || 'Línea'}: falta producto.`] };
      if (qty <= 0) return { parts: [] as DispatchStockPart[], errors: [`${productCode}: cantidad inválida (${line.quantity}).`] };

      if (kitComponents.length === 0) {
        const lote = clean(line.lote).toUpperCase();
        if (!lote) return { parts: [] as DispatchStockPart[], errors: [`${productCode}: falta lote.`] };
        return {
          parts: [{
            partKey: 'BASE',
            productCode,
            lote,
            quantity: qty,
            sourceProductCode: productCode,
            isKitComponent: false,
          }],
          errors,
        };
      }

      const parts = kitComponents.flatMap((component, index) => {
        const componentProduct = clean(component.producto).toUpperCase();
        const componentQty = convertKitComponentQuantity(sourceInventory, componentProduct, component.cantidad, component.unidad, qty);
        const allocation = allocateStockParts({
          inventory: sourceInventory,
          warehouse: dispatchWarehouse,
          productCode: componentProduct,
          quantity: componentQty,
          partKeyPrefix: `KIT:${productCode}:COMP:${componentProduct}:I:${index + 1}`,
          sourceProductCode: productCode,
          isKitComponent: true,
        });
        if (allocation.missing > 0) {
          errors.push(
            `${productCode} -> ${componentProduct}: stock insuficiente en ${normalizeInventoryWarehouse(dispatchWarehouse)} ` +
            `(necesita ${componentQty.toLocaleString('es-ES')}, disponible ${allocation.available.toLocaleString('es-ES')}).`,
          );
        }
        return allocation.parts;
      });

      return { parts, errors };
    },
    [allocateStockParts, convertKitComponentQuantity, getKitComponentsForProduct],
  );

  const attachedLabelIdSet = useMemo(() => {
    const ids = new Set<string>();
    for (const order of orders || []) {
      for (const label of getOrderLabels(order)) {
        const id = clean(label.id);
        if (id) ids.add(id);
      }
    }
    return ids;
  }, [orders]);

  const activeLabelQueue = useMemo(
    () => (labelQueue || []).filter((item) => isLabelDocVisibleInQueue(item) && !attachedLabelIdSet.has(clean(item.id))),
    [attachedLabelIdSet, labelQueue],
  );

  const transferNodeOptions = useMemo(() => {
    const blockedTransferWarehouses = new Set(['ENSAMBLAJE ESPAÑA', 'MI MEDICO']);
    const fixed = new Map<string, string>([
      ['CANET', 'Canet'],
      ['ENSAMBLAJE COLOMBIA', 'Ensamblaje Colombia'],
      ['HUARTE', 'Huarte'],
      ['BARCELONA', 'Barcelona'],
      ['BILBAO', 'Bilbao'],
      ['LOGROÑO', 'Logroño'],
      ['MAS BORRAS', 'Mas Borras'],
      ['PAMPLONA', 'Pamplona'],
      ['VALENCIA', 'Valencia'],
    ]);
    const pushRow = (row: GenericRow) => {
      const value = normalizeInventoryWarehouse(row?.bodega);
      if (!value) return;
      if (blockedTransferWarehouses.has(value)) return;
      const label = clean(row?.bodega) || value;
      if (!fixed.has(value)) fixed.set(value, label);
    };
    (Array.isArray(canetBodegas) ? canetBodegas : []).forEach(pushRow);
    (Array.isArray(huarteBodegas) ? huarteBodegas : []).forEach(pushRow);
    return Array.from(fixed.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [canetBodegas, huarteBodegas]);

  const persistPdfBlob = useCallback(
    async (ref: string, dataUrl: string, fileName: string) => {
      const safeRef = clean(ref);
      const safeUrl = clean(dataUrl);
      if (!safeRef || !safeUrl) return;
      pdfBlobCacheRef.current.set(safeRef, safeUrl);
      try {
        await withUiTimeout(
          async () =>
            await supabase
              .from('shared_json_state')
              .upsert(
                {
                  key: buildFileBlobKey(safeRef),
                  payload: {
                    dataUrl: safeUrl,
                    fileName: clean(fileName) || safeRef,
                    updatedAt: nowIso(),
                  },
                  updated_by: currentUser?.id || null,
                },
                { onConflict: 'key' },
              ),
          `persistPdfBlob(${safeRef})`,
          PDF_BLOB_TIMEOUT_MS,
        );
      } catch (error) {
        console.warn(`No se pudo persistir blob PDF ${safeRef}`, error);
      }
    },
    [currentUser?.id],
  );

  const resolvePdfDataUrl = useCallback(
    async (sourcePdfRef?: string, fallbackDataUrl?: string) => {
      const fallback = clean(fallbackDataUrl);
      if (fallback) return fallback;
      const ref = clean(sourcePdfRef);
      if (!ref) return '';
      const cached = pdfBlobCacheRef.current.get(ref);
      if (cached) return cached;
      try {
        const { data, error } = await withUiTimeout<{ data: { payload?: any } | null; error: any }>(
          async () =>
            supabase
              .from('shared_json_state')
              .select('payload')
              .eq('key', buildFileBlobKey(ref))
              .maybeSingle(),
          `resolvePdfDataUrl(${ref})`,
          PDF_BLOB_TIMEOUT_MS,
        );
        if (error) return '';
        const url = clean((data as any)?.payload?.dataUrl);
        if (url) {
          pdfBlobCacheRef.current.set(ref, url);
        }
        return url;
      } catch {
        return '';
      }
    },
    [],
  );

  useEffect(() => {
    ordersRef.current = Array.isArray(orders) ? orders : [];
  }, [orders]);

  useEffect(() => {
    labelQueueRef.current = Array.isArray(labelQueue) ? labelQueue : [];
  }, [labelQueue]);

  useEffect(() => {
    if (migratingPdfRefsRef.current) return;
    const ordersList = orders || [];
    const labelsList = labelQueue || [];
    const needsOrderMigration = ordersList.some((order) => clean(order.sourcePdfDataUrl) && !clean(order.sourcePdfRef));
    const needsLabelMigration = labelsList.some((label) => clean(label.sourcePdfDataUrl) && !clean(label.sourcePdfRef));
    const needsAttachmentCleanup = ordersList.some((order) => getOrderLabels(order).some((label) => clean(label.sourcePdfDataUrl)));
    if (!needsOrderMigration && !needsLabelMigration && !needsAttachmentCleanup) return;

    migratingPdfRefsRef.current = true;
    void (async () => {
      try {
        let orderChanged = false;
        const nextOrders: BillingOrder[] = [];
        for (const order of ordersList) {
          const nextOrder: BillingOrder = { ...order };
          const orderRef = clean(nextOrder.sourcePdfRef) || `order_${nextOrder.id}`;
          if (clean(nextOrder.sourcePdfDataUrl)) {
            await persistPdfBlob(orderRef, nextOrder.sourcePdfDataUrl || '', nextOrder.sourceFileName);
            nextOrder.sourcePdfRef = orderRef;
            delete (nextOrder as any).sourcePdfDataUrl;
            orderChanged = true;
          }
          const labels = getOrderLabels(nextOrder);
          const cleanedLabels: BillingLabelAttachment[] = [];
          for (const label of labels) {
            const labelRef = clean(label.sourcePdfRef) || `label_${label.id}`;
            const cleanedLabel: BillingLabelAttachment = {
              ...label,
              sourcePdfRef: labelRef,
            };
            if (clean((label as any).sourcePdfDataUrl)) {
              await persistPdfBlob(labelRef, (label as any).sourcePdfDataUrl || '', label.sourceFileName);
              delete (cleanedLabel as any).sourcePdfDataUrl;
              orderChanged = true;
            }
            cleanedLabels.push(cleanedLabel);
          }
          if (cleanedLabels.length > 0) {
            nextOrder.labels = cleanedLabels;
          }
          delete (nextOrder as any).labelPdfDataUrl;
          nextOrders.push(nextOrder);
        }

        let labelChanged = false;
        const nextLabelQueue: BillingLabelDoc[] = [];
        for (const label of labelsList) {
          const nextLabel: BillingLabelDoc = { ...label };
          const labelRef = clean(nextLabel.sourcePdfRef) || `label_${nextLabel.id}`;
          if (clean(nextLabel.sourcePdfDataUrl)) {
            await persistPdfBlob(labelRef, nextLabel.sourcePdfDataUrl || '', nextLabel.sourceFileName);
            nextLabel.sourcePdfRef = labelRef;
            delete (nextLabel as any).sourcePdfDataUrl;
            labelChanged = true;
          }
          nextLabelQueue.push(nextLabel);
        }

        if (orderChanged) setOrders(nextOrders);
        if (labelChanged) setLabelQueue(nextLabelQueue);
      } finally {
        migratingPdfRefsRef.current = false;
      }
    })();
  }, [labelQueue, orders, persistPdfBlob, setLabelQueue, setOrders]);

  const consumeLabelsInQueue = useCallback((labelToOrder: Map<string, string>) => {
    if (labelToOrder.size === 0) return;
    const changedAt = nowIso();
    setLabelQueue((prev) =>
      (prev || []).map((label) => {
        const orderId = labelToOrder.get(clean(label.id));
        if (!orderId) return label;
        return {
          ...label,
          consumedAt: changedAt,
          consumedByOrderId: orderId,
          detachedAt: undefined,
          cancelledAt: undefined,
          lastChangedAt: changedAt,
        };
      }),
    );
  }, [setLabelQueue]);

  const reviveLabelsInQueue = useCallback((labelIds: Set<string>) => {
    if (labelIds.size === 0) return;
    const changedAt = nowIso();
    setLabelQueue((prev) =>
      (prev || []).map((label) =>
        labelIds.has(clean(label.id))
          ? {
              ...label,
              consumedAt: undefined,
              consumedByOrderId: undefined,
              detachedAt: undefined,
              cancelledAt: undefined,
              lastChangedAt: changedAt,
            }
          : label,
      ),
    );
  }, [setLabelQueue]);

  useEffect(() => {
    if (!pendingManualAttachOps.length) return;

    const now = Date.now();
    const orderList = ordersRef.current || [];
    const resolved = new Set<string>();
    const timedOut = new Set<string>();
    const resolvedLabelToOrder = new Map<string, string>();
    const timedOutLabels = new Set<string>();

    for (const op of pendingManualAttachOps) {
      const order = orderList.find((item) => item.id === op.orderId);
      if (!order) {
        if (now - op.createdAtMs > 15000) {
          timedOut.add(op.id);
          timedOutLabels.add(clean(op.labelId));
        }
        continue;
      }
      const attached = getOrderLabels(order).some((lbl) => clean(lbl.id) === clean(op.labelId));
      if (attached) {
        resolved.add(op.id);
        resolvedLabelToOrder.set(clean(op.labelId), op.orderId);
      } else if (now - op.createdAtMs > 15000) {
        timedOut.add(op.id);
        timedOutLabels.add(clean(op.labelId));
      }
    }

    consumeLabelsInQueue(resolvedLabelToOrder);
    reviveLabelsInQueue(timedOutLabels);

    if (resolved.size > 0 || timedOut.size > 0) {
      setPendingManualAttachOps((prev) => prev.filter((op) => !resolved.has(op.id) && !timedOut.has(op.id)));
    }
  }, [consumeLabelsInQueue, orders, pendingManualAttachOps, reviveLabelsInQueue]);

  // Safety net: if a label was marked "consumed" but did not remain attached
  // in any order after sync races/timeouts, revive it back to pending queue.
  useEffect(() => {
    const orderList = orders || [];
    const labels = labelQueue || [];
    if (!orderList.length || !labels.length) return;

    const attachedLabelIds = new Set<string>();
    for (const order of orderList) {
      for (const lbl of getOrderLabels(order)) {
        const id = clean(lbl.id);
        if (id) attachedLabelIds.add(id);
      }
    }

    const now = Date.now();
    const toRevive = new Set<string>();
    for (const label of labels) {
      const id = clean(label.id);
      if (!id) continue;
      if (clean(label.cancelledAt)) continue;
      if (!clean(label.consumedAt)) continue;
      if (attachedLabelIds.has(id)) continue;
      const consumedMs = new Date(String(label.consumedAt)).getTime();
      if (!Number.isFinite(consumedMs) || now - consumedMs > 10000) {
        toRevive.add(id);
      }
    }

    if (toRevive.size > 0) {
      reviveLabelsInQueue(toRevive);
    }
  }, [labelQueue, orders, reviveLabelsInQueue]);

  const tryAttachLabels = useCallback(
    (ordersList: BillingOrder[], labelsList: BillingLabelDoc[]) => {
      if (!ordersList.length || !labelsList.length) {
        return { ordersNext: ordersList, labelsNext: labelsList, attached: 0 };
      }

      const nextOrders = [...ordersList];
      let attached = 0;
      const labelsNext: BillingLabelDoc[] = [];

      for (const label of labelsList) {
        if (!isLabelDocActive(label)) {
          labelsNext.push(label);
          continue;
        }
        const labelKey = normalizeCustomerKey(label.customerName || '');
        const fileNameKey = normalizeCustomerKey(inferCustomerFromFileName(label.sourceFileName || ''));
        if (!labelKey && !fileNameKey) {
          labelsNext.push(label);
          continue;
        }

        const candidates = nextOrders
          .map((order, idx) => ({ order, idx }))
          .filter(({ order }) => {
            if (order.status === 'DESPACHADO' || order.status === 'CANCELADO') return false;
            const orderKey = normalizeCustomerKey(order.customerName || '');
            return !!orderKey;
          })
          .map(({ order, idx }) => ({
            idx,
            score: scoreCustomerMatch(order.customerName || '', label.customerName || '', label.sourceFileName || ''),
          }))
          .filter((c) => c.score > 0)
          .sort((a, b) => b.score - a.score);

        if (candidates.length === 0) {
          labelsNext.push(label);
          continue;
        }

        const best = candidates[0];
        const second = candidates[1];
        const isAmbiguous = !!second && best.score - second.score < 25;
        const isTooWeak = best.score < 45;
        if (isAmbiguous || isTooWeak) {
          labelsNext.push(label);
          continue;
        }

        const orderIdx = best.idx;
        const currentLabels = getOrderLabels(nextOrders[orderIdx]);
        const duplicate = currentLabels.some((existing) => clean(existing.id) === clean(label.id));
        if (duplicate) {
          const changedAt = nowIso();
          labelsNext.push({
            ...label,
            consumedAt: label.consumedAt || changedAt,
            consumedByOrderId: label.consumedByOrderId || nextOrders[orderIdx].id,
            detachedAt: undefined,
            cancelledAt: undefined,
            lastChangedAt: changedAt,
          });
          continue;
        }

        const changedAt = nowIso();
        const matchedOrder = nextOrders[orderIdx];
        const attachmentCustomerName = clean(matchedOrder.customerName) || label.customerName;
        const mergedLabels: BillingLabelAttachment[] = [
          ...currentLabels,
          {
            id: label.id,
            sourceFileName: buildLabelDisplayFileName(label.sourceFileName, attachmentCustomerName),
            sourcePdfRef: clean(label.sourcePdfRef) || `label_${label.id}`,
            customerName: attachmentCustomerName,
            attachedAt: changedAt,
          },
        ];
        nextOrders[orderIdx] = {
          ...nextOrders[orderIdx],
          labels: mergedLabels,
          labelFileName: mergedLabels[0]?.sourceFileName,
          lastChangedAt: changedAt,
        };
        labelsNext.push({
          ...label,
          consumedAt: changedAt,
          consumedByOrderId: nextOrders[orderIdx].id,
          detachedAt: undefined,
          cancelledAt: undefined,
          lastChangedAt: changedAt,
        });
        attached += 1;
      }

      return { ordersNext: nextOrders, labelsNext, attached };
    },
    [],
  );

  useEffect(() => {
    const queue = labelQueue || [];
    const currentOrders = orders || [];
    if (queue.length === 0 || currentOrders.length === 0) return;

    const { ordersNext, labelsNext, attached } = tryAttachLabels(currentOrders, queue);
    if (attached <= 0) return;
    setOrders(ordersNext);
    setLabelQueue(labelsNext);
  }, [labelQueue, orders, setLabelQueue, setOrders, tryAttachLabels]);

  useEffect(() => {
    const archiveDueDays = () => {
      const queue = (orders || []).filter(
        (order) =>
          order.status !== 'DESPACHADO' &&
          order.status !== 'CANCELADO',
      );
      if (queue.length === 0) return;

      const now = new Date();
      const todayKey = toLocalDateKey(now);
      if (!todayKey) return;

      const queueDateKeys = Array.from(
        new Set(
          queue
            .map((order) => toLocalDateKey(order.createdAt))
            .filter(Boolean),
        ),
      ).sort();

      const dueKeys = queueDateKeys.filter((dateKey) => {
        if (dateKey < todayKey) return true;
        if (dateKey === todayKey && now.getHours() >= 21) return true;
        return false;
      });

      if (dueKeys.length === 0) return;

      const snapshots: BillingArchiveEntry[] = dueKeys
        .map((dateKey) => {
          const dayOrders = queue.filter((order) => toLocalDateKey(order.createdAt) === dateKey);
          if (dayOrders.length === 0) return null;

          const totalLines = dayOrders.reduce((acc, order) => acc + order.lines.length, 0);
          const totalQuantity = dayOrders.reduce(
            (acc, order) => acc + order.lines.reduce((lineAcc, line) => lineAcc + Math.max(0, Number(line.quantity) || 0), 0),
            0,
          );
          return {
            dateKey,
            archivedAt: new Date().toISOString(),
            orders: dayOrders,
            totalOrders: dayOrders.length,
            totalLines,
            totalQuantity,
          } as BillingArchiveEntry;
        })
        .filter((x): x is BillingArchiveEntry => !!x);

      if (snapshots.length === 0) return;

      setArchives((prev) => {
        const current = prev || [];
        const merged = mergeArchiveEntries(current, snapshots);
        return archiveSignature(merged) === archiveSignature(current) ? current : merged;
      });
      // No vaciar la cola automáticamente: solo generar snapshot en carpeta interna.
      // Evita que desaparezcan pedidos activos por fallos de lectura o por corte horario.
    };

    archiveDueDays();
    const id = window.setInterval(archiveDueDays, 60_000);
    return () => window.clearInterval(id);
  }, [archives, orders, setArchives]);

  const dispatchedArchiveSnapshots = useMemo(() => {
    const byDate = new Map<string, BillingOrder[]>();
    const dispatched = (orders || []).filter((order) => order.status === 'DESPACHADO');
    for (const order of dispatched) {
      const dateKey = toLocalDateKey(order.lastChangedAt || order.createdAt || order.invoiceDate);
      if (!dateKey) continue;
      const list = byDate.get(dateKey) || [];
      list.push(order);
      byDate.set(dateKey, list);
    }
    return Array.from(byDate.entries())
      .map(([dateKey, dayOrders]) => {
        const ordered = [...dayOrders].sort((a, b) => {
          const aTs = new Date(String(a.lastChangedAt || a.createdAt || '')).getTime();
          const bTs = new Date(String(b.lastChangedAt || b.createdAt || '')).getTime();
          if (Number.isFinite(aTs) && Number.isFinite(bTs) && aTs !== bTs) return bTs - aTs;
          return clean(a.invoiceNumber).localeCompare(clean(b.invoiceNumber));
        });
        const totals = calcArchiveTotals(ordered);
        const archivedAt = ordered.reduce((latest, order) => {
          const candidates = [order.lastChangedAt, order.createdAt];
          for (const candidate of candidates) {
            const ts = new Date(String(candidate || '')).getTime();
            if (Number.isFinite(ts) && ts > latest) return ts;
          }
          return latest;
        }, 0);
        return {
          dateKey,
          archivedAt: archivedAt > 0 ? new Date(archivedAt).toISOString() : new Date().toISOString(),
          orders: ordered,
          ...totals,
        } as BillingArchiveEntry;
      })
      .sort((a, b) => (a.dateKey < b.dateKey ? 1 : -1));
  }, [orders]);

  useEffect(() => {
    if (dispatchedArchiveSnapshots.length === 0) return;
    const current = Array.isArray(archives) ? archives : [];
    const merged = mergeArchiveEntries(current, dispatchedArchiveSnapshots);
    if (archiveSignature(merged) !== archiveSignature(current)) {
      setArchives(merged);
    }
  }, [archives, dispatchedArchiveSnapshots, setArchives]);

  const handleFilesSelected = (files: FileList | null) => {
    if (!files) return;
    const next = Array.from(files).filter((f) => f.type.includes('pdf') || f.name.toLowerCase().endsWith('.pdf'));
    setPendingFiles(next);
  };

  const handleInboxFilesSelected = (files: FileList | null) => {
    if (!files) return;
    const next = Array.from(files).filter((f) => f.type.includes('pdf') || f.name.toLowerCase().endsWith('.pdf'));
    setPendingInboxFiles(next);
  };

  const handleLabelFilesSelected = (files: FileList | null) => {
    if (!files) return;
    const next = Array.from(files).filter((f) => f.type.includes('pdf') || f.name.toLowerCase().endsWith('.pdf'));
    setPendingLabelFiles(next);
  };

  const removePendingFile = (index: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const removePendingInboxFile = (index: number) => {
    setPendingInboxFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const clearPendingFiles = () => {
    setPendingFiles([]);
  };

  const clearPendingInboxFiles = () => {
    setPendingInboxFiles([]);
  };

  const removePendingLabelFile = (index: number) => {
    setPendingLabelFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const clearPendingLabelFiles = () => {
    setPendingLabelFiles([]);
  };

  const processPendingFiles = async () => {
    if (pendingFiles.length === 0) {
      alert('Selecciona al menos un PDF.');
      return;
    }
    setIsProcessing(true);
    try {
      const parsedOrders: BillingOrder[] = [];
      for (const file of pendingFiles) {
        const buffer = await file.arrayBuffer();
        const extractedPages = await extractPdfPagesTextFromArrayBuffer(buffer);
        const sourcePdfDataUrl = await readFileAsDataUrl(file);
        const sourcePdfRef = `order_${uid('pdf')}`;
        await persistPdfBlob(sourcePdfRef, sourcePdfDataUrl, file.name);
        parsedOrders.push(
          ...parseOrdersFromExtractedPages(
            extractedPages,
            file.name,
            sourceWarehouse,
            currentUser?.name || 'Sistema',
            sourcePdfRef,
          ),
        );
      }

      const normalizedParsedOrders = parsedOrders.map(normalizeOrderKitLines);
      setOrders((prev) => {
        const next = Array.isArray(prev) ? [...prev] : [];
        const merged = dedupeOrdersPreservingBest([...normalizedParsedOrders, ...next.map(normalizeOrderKitLines)]);
        const attached = tryAttachLabels(merged, labelQueueRef.current || []);
        if (attached.attached > 0) {
          setLabelQueue(attached.labelsNext);
          return attached.ordersNext;
        }
        return merged;
      });
      setPendingFiles([]);
      const transferCount = normalizedParsedOrders.filter((o) => o.documentType === 'TRANSFERENCIA').length;
      const invoiceCount = normalizedParsedOrders.length - transferCount;
      alert(`${invoiceCount} factura(s) y ${transferCount} transferencia(s) cargada(s) en cola.`);
    } catch (error) {
      console.error('Error processing invoices:', error);
      alert('No se pudieron procesar las facturas. Revisa el formato PDF.');
    } finally {
      setIsProcessing(false);
    }
  };

  const processInboxFiles = async () => {
    if (pendingInboxFiles.length === 0) {
      alert('Selecciona al menos un PDF.');
      return;
    }
    setIsProcessing(true);
    try {
      const parsedOrders: BillingOrder[] = [];
      const parsedLabels: BillingLabelDoc[] = [];
      const failedFiles: string[] = [];

      for (const file of pendingInboxFiles) {
        try {
          const buffer = await file.arrayBuffer();
          let extractedPages: string[] = [];
          let extracted = '';
          try {
            extractedPages = await extractPdfPagesTextFromArrayBuffer(buffer);
            extracted = clean(extractedPages.join('\n'));
          } catch {
            extractedPages = [];
            extracted = '';
          }
          let sourcePdfDataUrl = '';
          try {
            sourcePdfDataUrl = await readFileAsDataUrl(file);
          } catch {
            sourcePdfDataUrl = '';
          }
          const sourcePdfRef = `doc_${uid('pdf')}`;
          if (sourcePdfDataUrl) {
            await persistPdfBlob(sourcePdfRef, sourcePdfDataUrl, file.name);
          }
          const docType = inferUploadDocType(extracted, file.name);
          if (docType === 'LABEL') {
            // Fallback: si el PDF no permitió extraer texto (escaneado/bloqueado),
            // intentamos crear etiqueta con el nombre del archivo para no perderla.
            const labelPages = extractedPages.length > 0 ? extractedPages : [extracted || file.name || 'ETIQUETA'];
            parsedLabels.push(
              ...parseLabelsFromExtractedPages(
                labelPages,
                file.name,
                sourcePdfRef,
              ),
            );
          } else {
            parsedOrders.push(
              ...parseOrdersFromExtractedPages(
                extractedPages.length > 0 ? extractedPages : [extracted],
                file.name,
                sourceWarehouse,
                currentUser?.name || 'Sistema',
                sourcePdfRef,
              ),
            );
          }
        } catch {
          failedFiles.push(file.name);
        }
      }

      const normalizedParsedOrders = parsedOrders.map(normalizeOrderKitLines);
      const mergedLabels = [...parsedLabels, ...(labelQueueRef.current || [])];
      setOrders((prev) => {
        const next = Array.isArray(prev) ? [...prev] : [];
        const mergedOrders = dedupeOrdersPreservingBest([...normalizedParsedOrders, ...next.map(normalizeOrderKitLines)]);
        const attached = tryAttachLabels(mergedOrders, mergedLabels);
        setLabelQueue(attached.labelsNext);
        return attached.ordersNext;
      });

      setPendingInboxFiles([]);
      const transferCount = normalizedParsedOrders.filter((o) => o.documentType === 'TRANSFERENCIA').length;
      const invoiceCount = normalizedParsedOrders.filter((o) => o.documentType === 'FACTURA').length;
      const labelCount = parsedLabels.length;
      const attachedHint =
        parsedLabels.length > 0 ? ' Las etiquetas se intentaron asociar automáticamente por cliente.' : '';
      const failedHint = failedFiles.length > 0 ? ` No se pudieron leer: ${failedFiles.join(', ')}.` : '';
      alert(
        `Carga automática completa. Facturas: ${invoiceCount}, transferencias: ${transferCount}, etiquetas: ${labelCount}.${attachedHint}${failedHint}`,
      );
    } catch (error) {
      console.error('Error processing mixed files:', error);
      alert('No se pudieron procesar los documentos. Revisa el formato PDF.');
    } finally {
      setIsProcessing(false);
    }
  };

  const processLabelFiles = async () => {
    if (pendingLabelFiles.length === 0) {
      alert('Selecciona al menos un PDF de etiqueta.');
      return;
    }
    setIsProcessing(true);
    try {
      const labels: BillingLabelDoc[] = [];
      const failedFiles: string[] = [];
      for (const file of pendingLabelFiles) {
        try {
          const buffer = await file.arrayBuffer();
          let extractedPages: string[] = [];
          let extracted = '';
          try {
            extractedPages = await extractPdfPagesTextFromArrayBuffer(buffer);
            extracted = clean(extractedPages.join('\n'));
          } catch {
            extractedPages = [];
            extracted = '';
          }
          let sourcePdfDataUrl = '';
          try {
            sourcePdfDataUrl = await readFileAsDataUrl(file);
          } catch {
            sourcePdfDataUrl = '';
          }
          const sourcePdfRef = `label_${uid('pdf')}`;
          if (sourcePdfDataUrl) {
            await persistPdfBlob(sourcePdfRef, sourcePdfDataUrl, file.name);
          }
          // Fallback: cuando no hay texto legible en etiqueta, se genera desde filename.
          const labelPages = extractedPages.length > 0 ? extractedPages : [extracted || file.name || 'ETIQUETA'];
          labels.push(
            ...parseLabelsFromExtractedPages(
              labelPages,
              file.name,
              sourcePdfRef,
            ),
          );
        } catch {
          failedFiles.push(file.name);
        }
      }

      if (labels.length === 0) {
        alert(
          `No se pudieron procesar las etiquetas.${failedFiles.length > 0 ? ` Archivos: ${failedFiles.join(', ')}` : ''}`,
        );
        return;
      }

      const mergedLabels = [...labels, ...(labelQueueRef.current || [])];
      const attached = tryAttachLabels(ordersRef.current || [], mergedLabels);
      if (attached.attached > 0) {
        setOrders(attached.ordersNext);
      }
      setLabelQueue(attached.labelsNext);
      setPendingLabelFiles([]);
      alert(
        `${labels.length} etiqueta(s) cargada(s). ${
          attached.attached > 0 ? `${attached.attached} asociada(s) automáticamente.` : 'Sin asociaciones automáticas; quedaron en cola.'
        }${failedFiles.length > 0 ? ` No se pudieron leer: ${failedFiles.join(', ')}.` : ''}`,
      );
    } catch (error) {
      console.error('Error processing labels:', error);
      alert('No se pudieron procesar las etiquetas. Revisa el formato PDF.');
    } finally {
      setIsProcessing(false);
    }
  };

  const updateOrder = (orderId: string, updater: (order: BillingOrder) => BillingOrder) => {
    setOrders((prev) =>
      (prev || []).map((order) => {
        if (order.id !== orderId) return order;
        const changedAt = nowIso();
        const updated = {
          ...updater(order),
          lastChangedAt: changedAt,
        };
        const labels = getOrderLabels(updated);
        return {
          ...updated,
          requiredPackages: getOrderRequiredPackages(updated),
          labels,
          labelFileName: labels[0] ? getLabelDisplayFileName(labels[0]) : undefined,
          status: recomputeOrderStatus({ ...updated, labels } as BillingOrder),
        };
      }),
    );
  };

  const updateLine = (orderId: string, lineId: string, patch: Partial<BillingOrderLine>) => {
    updateOrder(orderId, (order) => ({
      ...order,
      lines: order.lines.map((line) =>
        line.id === lineId
          ? {
              ...line,
              ...patch,
              lotePending:
                patch.lote !== undefined
                  ? !clean(patch.lote)
                  : patch.lotePending !== undefined
                    ? patch.lotePending
                    : line.lotePending,
            }
          : line,
      ),
    }));
  };

  const addManualLine = (orderId: string) => {
    updateOrder(orderId, (order) => ({
      ...order,
      lines: [
        ...order.lines,
        {
          id: uid('line'),
          productCode: '',
          productRaw: '',
          quantity: 0,
          unit: 'box',
          lote: '',
          lotePending: true,
          notes: 'Línea manual',
        },
      ],
    }));
  };

  const removeLine = (orderId: string, lineId: string) => {
    updateOrder(orderId, (order) => ({ ...order, lines: order.lines.filter((line) => line.id !== lineId) }));
  };

  const markInPreparation = (orderId: string) => {
    updateOrder(orderId, (order) => ({ ...order, status: 'EN_PREPARACION' }));
  };

  const cancelOrder = (orderId: string) => {
    const snapshot = (ordersRef.current || []).find((order) => order.id === orderId);
    if (!snapshot) return;
    const identityKey = buildOrderIdentityKey(snapshot);
    const changedAt = nowIso();
    setOrders((prev) =>
      (prev || []).map((order) =>
        buildOrderIdentityKey(order) === identityKey
          ? {
              ...order,
              status: 'CANCELADO',
              cancelledAt: changedAt,
              lastChangedAt: changedAt,
            }
          : order,
      ),
    );
  };

  const deleteOrder = (orderId: string) => {
    const snapshot = (ordersRef.current || []).find((order) => order.id === orderId);
    if (!snapshot) return;
    const identityKey = buildOrderIdentityKey(snapshot);
    const changedAt = nowIso();
    setOrders((prev) =>
      (prev || []).map((order) =>
        buildOrderIdentityKey(order) === identityKey
          ? {
              ...order,
              status: 'CANCELADO',
              cancelledAt: changedAt,
              lastChangedAt: changedAt,
            }
          : order,
      ),
    );
  };

  const removeQueuedLabel = (labelId: string) => {
    const changedAt = nowIso();
    setLabelQueue((prev) =>
      (prev || []).map((label) =>
        clean(label.id) === clean(labelId)
          ? {
              ...label,
              cancelledAt: changedAt,
              consumedAt: undefined,
              consumedByOrderId: undefined,
              lastChangedAt: changedAt,
            }
          : label,
      ),
    );
  };

  const setRequiredPackages = (orderId: string, value: number) => {
    const normalized = Math.max(0, Math.floor(Number(value) || 0));
    updateOrder(orderId, (order) => ({
      ...order,
      requiredPackages: normalized,
      requiredPackagesUpdatedAt: nowIso(),
      shippingDetailsUpdatedAt: nowIso(),
    }));
  };

  const setShippingWeightKg = (orderId: string, value: number) => {
    const normalized = Math.max(0, Math.round((Number(value) || 0) * 100) / 100);
    updateOrder(orderId, (order) => ({
      ...order,
      shippingWeightKg: normalized,
      shippingDetailsUpdatedAt: nowIso(),
    }));
  };

  const setDispatchManualConfirmed = (orderId: string, confirmed: boolean) => {
    const changedAt = nowIso();
    updateOrder(orderId, (order) => ({
      ...order,
      dispatchManualConfirmed: confirmed,
      dispatchManualConfirmedAt: confirmed ? changedAt : undefined,
      dispatchManualConfirmedBy: confirmed ? currentUser?.id || '' : undefined,
      shippingDetailsUpdatedAt: changedAt,
    }));
  };

  const attachQueuedLabelToOrder = (orderId: string, labelId: string) => {
    const label = activeLabelQueue.find((item) => item.id === labelId) || (labelQueueRef.current || []).find((item) => item.id === labelId);
    if (!label) return;

    const currentOrder = (ordersRef.current || []).find((order) => order.id === orderId);
    if (!currentOrder) return;

    const labels = getOrderLabels(currentOrder);
    if (labels.some((item) => clean(item.id) === clean(label.id))) {
      const changedAt = nowIso();
      setLabelQueue((prev) =>
        (prev || []).map((item) =>
          clean(item.id) === clean(labelId)
            ? {
                ...item,
                consumedAt: item.consumedAt || changedAt,
                consumedByOrderId: item.consumedByOrderId || orderId,
                detachedAt: undefined,
                cancelledAt: undefined,
                lastChangedAt: changedAt,
              }
            : item,
        ),
      );
      return;
    }

    updateOrder(orderId, (current) => {
      const currentLabels = getOrderLabels(current);
      const duplicate = currentLabels.some((item) => clean(item.id) === clean(label.id));
      if (duplicate) return current;
      const detachedIds = new Set((Array.isArray(current.detachedLabelIds) ? current.detachedLabelIds : []).map((id) => clean(id)).filter(Boolean));
      detachedIds.delete(clean(label.id));
      const attachedAt = nowIso();
      const attachmentCustomerName = clean(current.customerName) || label.customerName;
      return {
        ...current,
        detachedLabelIds: Array.from(detachedIds),
        labels: [
          ...currentLabels,
          {
            id: label.id,
            sourceFileName: buildLabelDisplayFileName(label.sourceFileName, attachmentCustomerName),
            sourcePdfRef: clean(label.sourcePdfRef) || `label_${label.id}`,
            customerName: attachmentCustomerName,
            attachedAt,
          },
        ],
      };
    });
    consumeLabelsInQueue(new Map([[clean(label.id), orderId]]));
    setPendingManualAttachOps((prev) => {
      if (prev.some((op) => op.orderId === orderId && op.labelId === labelId)) return prev;
      return [
        ...prev,
        {
          id: uid('attach'),
          orderId,
          labelId,
          createdAtMs: Date.now(),
        },
      ];
    });
  };

  const removeAttachedLabelFromOrder = (orderId: string, labelId: string) => {
    updateOrder(orderId, (order) => ({
      ...order,
      labelFileName: getOrderLabels(order)
        .filter((item) => item.id !== labelId)
        .map((item) => getLabelDisplayFileName(item))[0],
      labelPdfDataUrl: undefined,
      detachedLabelIds: Array.from(
        new Set([...(Array.isArray(order.detachedLabelIds) ? order.detachedLabelIds : []), clean(labelId)]),
      ).filter(Boolean),
      labels: getOrderLabels(order).filter((item) => item.id !== labelId),
    }));
    const changedAt = nowIso();
    setLabelQueue((prev) =>
      (prev || []).map((label) =>
        clean(label.id) === clean(labelId)
          ? {
              ...label,
              consumedAt: undefined,
              consumedByOrderId: undefined,
              detachedAt: changedAt,
              cancelledAt: undefined,
              lastChangedAt: changedAt,
            }
          : label,
      ),
    );
  };

  const finalizeLabelsForDispatchedOrder = useCallback(
    (orderId: string, labelIds: string[]) => {
      const ids = new Set(labelIds.map((id) => clean(id)).filter(Boolean));
      if (ids.size === 0) return;
      const changedAt = nowIso();
      setLabelQueue((prev) =>
        (prev || []).map((label) => {
          if (!ids.has(clean(label.id))) return label;
          return {
            ...label,
            consumedAt: label.consumedAt || changedAt,
            consumedByOrderId: label.consumedByOrderId || orderId,
            detachedAt: undefined,
            cancelledAt: changedAt,
            lastChangedAt: changedAt,
          };
        }),
      );
    },
    [setLabelQueue],
  );

  const openPdfDataUrl = (dataUrl?: string, emptyMessage = 'No hay PDF adjunto.') => {
    if (!dataUrl) {
      alert(emptyMessage);
      return;
    }
    const { url, revoke } = buildPdfOpenUrl(dataUrl);
    if (!url) {
      alert('No se pudo construir el enlace del PDF.');
      return;
    }
    if (revoke) window.setTimeout(revoke, 120000);
    try {
      // Intento directo (más compatible con Safari/Chrome para evitar about:blank).
      const win = window.open(url, '_blank');
      if (win) {
        try {
          win.focus();
        } catch {
          // noop
        }
        return;
      }
    } catch {
      // noop
    }
    try {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    } catch {
      alert('No se pudo abrir el PDF. Revisa el bloqueador de ventanas emergentes.');
    }
  };

  const printPdfDataUrl = (dataUrl?: string, emptyMessage = 'No hay PDF adjunto.') => {
    if (!dataUrl) {
      alert(emptyMessage);
      return;
    }
    const { url, revoke } = buildPdfOpenUrl(dataUrl);
    if (!url) {
      alert('No se pudo construir el enlace del PDF.');
      return;
    }
    const win = window.open(url, '_blank');
    if (revoke) window.setTimeout(revoke, 120000);
    const doPrint = (target: Window | null) => {
      if (!target) return false;
      try {
        target.focus();
        target.print();
        return true;
      } catch {
        return false;
      }
    };
    if (win) {
      const printLater = () => {
        void doPrint(win);
      };
      win.onload = printLater;
      window.setTimeout(printLater, 1200);
      return;
    }

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.src = url;
    document.body.appendChild(iframe);
    const printFromFrame = () => {
      try {
        const target = iframe.contentWindow;
        if (!doPrint(target)) throw new Error('print-failed');
      } catch {
        alert('No se pudo abrir/imprimir el PDF. Revisa el bloqueador de ventanas emergentes.');
      } finally {
        window.setTimeout(() => iframe.remove(), 5000);
      }
    };
    iframe.onload = printFromFrame;
    window.setTimeout(printFromFrame, 1500);
  };

  const openOrderPdf = useCallback(
    async (order: BillingOrder) => {
      const dataUrl = await resolvePdfDataUrl(order.sourcePdfRef, order.sourcePdfDataUrl);
      openPdfDataUrl(
        dataUrl,
        clean(order.sourcePdfRef)
          ? 'No se pudo cargar el PDF adjunto. Vuelve a intentarlo en unos segundos.'
          : 'No hay PDF adjunto en este pedido.',
      );
    },
    [resolvePdfDataUrl],
  );

  const printOrderPdf = useCallback(
    async (order: BillingOrder) => {
      const dataUrl = await resolvePdfDataUrl(order.sourcePdfRef, order.sourcePdfDataUrl);
      printPdfDataUrl(
        dataUrl,
        clean(order.sourcePdfRef)
          ? 'No se pudo cargar el PDF adjunto. Vuelve a intentarlo en unos segundos.'
          : 'No hay PDF adjunto en este pedido.',
      );
    },
    [resolvePdfDataUrl],
  );

  const openLabelPdf = useCallback(
    async (label: { sourcePdfRef?: string; sourcePdfDataUrl?: string }, emptyMessage = 'Etiqueta sin PDF adjunto.') => {
      const dataUrl = await resolvePdfDataUrl(label.sourcePdfRef, label.sourcePdfDataUrl);
      openPdfDataUrl(dataUrl, emptyMessage);
    },
    [resolvePdfDataUrl],
  );

  const printLabelPdf = useCallback(
    async (label: { sourcePdfRef?: string; sourcePdfDataUrl?: string }, emptyMessage = 'Etiqueta sin PDF adjunto.') => {
      const dataUrl = await resolvePdfDataUrl(label.sourcePdfRef, label.sourcePdfDataUrl);
      printPdfDataUrl(dataUrl, emptyMessage);
    },
    [resolvePdfDataUrl],
  );

  const findMovementByMarkerInDb = useCallback(
    async (
      inventoryId: 'canet' | 'huarte',
      markerCandidates: string[],
      timeoutMs = 12000,
    ): Promise<InventoryMovementRow | null> => {
      for (const rawMarker of markerCandidates) {
        const marker = clean(rawMarker);
        if (!marker) continue;
        const pattern = `%${escapeForIlike(marker)}%`;
        try {
          const { data, error } = await withUiTimeout<{ data: InventoryMovementRow[] | null; error: any }>(
            async () =>
              (supabase.from('inventory_movements') as any)
                .select(INVENTORY_MOVEMENT_LOOKUP_COLUMNS)
                .eq('inventory_id', inventoryId)
                .ilike('notas', pattern)
                .order('id', { ascending: false })
                .limit(1),
            `findMovementByMarkerInDb(${inventoryId})`,
            timeoutMs,
          );
          if (error) continue;
          const found = Array.isArray(data) && data.length > 0 ? (data[0] as InventoryMovementRow) : null;
          if (found) return found;
        } catch {
          // noop; fallback to local checks / normal creation path
        }
      }
      return null;
    },
    [],
  );

  const recoverMovementByMarkerWithRetry = useCallback(
    async (
      inventoryId: 'canet' | 'huarte',
      markerCandidates: string[],
      attempts = 5,
      delayMs = 1200,
      lookupTimeoutMs = 12000,
    ): Promise<InventoryMovementRow | null> => {
      for (let i = 0; i < attempts; i++) {
        const found = await findMovementByMarkerInDb(inventoryId, markerCandidates, lookupTimeoutMs);
        if (found) return found;
        if (i < attempts - 1) await waitMs(delayMs);
      }
      return null;
    },
    [findMovementByMarkerInDb],
  );

  const createMovementWithBoundedRecovery = useCallback(
    async (
      inventoryId: 'canet' | 'huarte',
      markerCandidates: string[],
      createFn: () => Promise<InventoryMovementRow | null | void>,
      label: string,
      opts?: {
        createTimeoutMs?: number;
        recoverAttempts?: number;
        recoverDelayMs?: number;
        recoverLookupTimeoutMs?: number;
      },
    ): Promise<InventoryMovementRow | null> => {
      const createTimeoutMs = Math.max(5000, Number(opts?.createTimeoutMs || DISPATCH_CREATE_TIMEOUT_MS));
      const recoverAttempts = Math.max(1, Number(opts?.recoverAttempts || 4));
      const recoverDelayMs = Math.max(200, Number(opts?.recoverDelayMs || 700));
      const recoverLookupTimeoutMs = Math.max(1200, Number(opts?.recoverLookupTimeoutMs || 2500));

      let createError: unknown = null;
      try {
        const created = await withUiTimeout(
          async () => await createFn(),
          `${label}:create`,
          createTimeoutMs,
        );
        if (created && Number.isFinite(Number((created as any).id))) {
          return created as InventoryMovementRow;
        }
      } catch (error) {
        createError = error;
      }

      const recovered = await recoverMovementByMarkerWithRetry(
        inventoryId,
        markerCandidates,
        recoverAttempts,
        recoverDelayMs,
        recoverLookupTimeoutMs,
      );
      if (recovered) return recovered;
      if (createError) throw createError;
      return null;
    },
    [recoverMovementByMarkerWithRetry],
  );

  const dispatchOrder = async (order: BillingOrder) => {
    if (order.status === 'DESPACHADO' || order.status === 'CANCELADO') return;
    if (dispatchingOrderIds.includes(order.id)) return;

    const isTransfer = order.movementType === 'traspaso';
    const isMimedicoDispatch = isMimedicoDispatchOrder(order);
    const transferOrigin = normalizeTransferNode(order.transferOrigin || order.sourceWarehouse || '');
    const transferDestination = normalizeTransferDestination(order.transferDestination || '');
    const sourceInventory: InventoryBranch = isMimedicoDispatch
      ? 'canet'
      : isTransfer
      ? inventoryBranchForTransferNode(transferOrigin, order.inventoryTarget === 'canet' ? 'canet' : 'huarte')
      : order.inventoryTarget === 'canet' ? 'canet' : 'huarte';
    const pending = order.lines.filter((line) => !isKitProduct(sourceInventory, line.productCode) && !clean(line.lote));
    if (pending.length > 0) {
      alert('Este pedido sigue pendiente manual: faltan lotes por completar.');
      return;
    }

    const requiresLabels = orderRequiresLabels(order);
    const requiredPackages = getOrderRequiredPackages(order);
    const shippingWeightKg = getOrderShippingWeightKg(order);
    const attachedLabels = getOrderLabels(order);
    if (requiredPackages <= 0) {
      alert('Completa la cantidad de bultos/paquetes antes de despachar.');
      return;
    }
    if (shippingWeightKg <= 0) {
      alert('Completa el peso del envío antes de despachar.');
      return;
    }
    if (requiresLabels && attachedLabels.length < 1) {
      alert('Asocia al menos una etiqueta antes de despachar.');
      return;
    }
    if (!order.dispatchManualConfirmed) {
      alert('Marca la revisión manual OK antes de despachar.');
      return;
    }

    if (sourceInventory === 'canet' && canetNotReady) {
      alert('Espera a que se confirme el saldo de Canet antes de despachar.');
      return;
    }
    const movementSource = sourceInventory === 'canet' ? canetMovements : huarteMovements;
    const mutation = sourceInventory === 'canet' ? canetMutations.addMovement : huarteMutations.addMovement;
    const dispatchWarehouse = isMimedicoDispatch ? 'CANET' : transferOrigin || clean(order.sourceWarehouse).toUpperCase();
    if (isTransfer && !transferOrigin) {
      alert('Este traspaso necesita una bodega origen. Selecciónala antes de despachar.');
      return;
    }
    if (isTransfer && !transferDestination) {
      alert('Este traspaso necesita una bodega destino. Selecciónala antes de despachar.');
      return;
    }
    const destinationInventory: InventoryBranch = inventoryBranchForTransferNode(transferDestination, sourceInventory);
    if (isTransfer && normalizeInventoryWarehouse(transferDestination) === normalizeInventoryWarehouse(dispatchWarehouse)) {
      alert('El origen y el destino del traspaso no pueden ser la misma bodega.');
      return;
    }
    const destinationMovements = destinationInventory === 'canet' ? canetMovements : huarteMovements;
    const destinationMutation = destinationInventory === 'canet' ? canetMutations.addMovement : huarteMutations.addMovement;

    const dispatchStartedAt = new Date();
    const dispatchDateKey = toLocalDateKey(dispatchStartedAt) || dispatchStartedAt.toISOString().slice(0, 10);

    setDispatchingOrderIds((prev) => (prev.includes(order.id) ? prev : [...prev, order.id]));
    try {
      const lineOccurrence = new Map<string, number>();
      const lineErrors: string[] = [];
      for (const line of order.lines) {
        const expanded = expandLineForDispatch(order, line, sourceInventory, dispatchWarehouse);
        if (expanded.errors.length > 0) {
          lineErrors.push(...expanded.errors);
          continue;
        }

        let firstMovementId: number | undefined;

        for (const part of expanded.parts) {
          const marker = `ORDER:${order.id}|LINE:${line.id}|PART:${part.partKey}`;
          const legacyMarker = part.partKey === 'BASE' ? `ORDER:${order.id}|LINE:${line.id}` : '';
          const lineKey = `${part.productCode}|${part.lote}|${part.quantity}|${part.partKey}`;
          const occurrence = (lineOccurrence.get(lineKey) || 0) + 1;
          lineOccurrence.set(lineKey, occurrence);
          const stableMarker = `DOC:${clean(order.invoiceNumber).toUpperCase()}|TYPE:${order.movementType}|SRC:${transferOrigin || clean(order.sourceWarehouse).toUpperCase()}|DST:${transferDestination || '-'}|CUST:${normalizeCustomerKey(order.customerName)}|LINE:${lineKey}|N:${occurrence}`;
          const stableDispatchMarker = `DOC:${clean(order.invoiceNumber).toUpperCase()}|TYPE:${order.movementType}|SRC:${dispatchWarehouse}|DST:${transferDestination || '-'}|CUST:${normalizeCustomerKey(order.customerName)}|LINE:${lineKey}|N:${occurrence}`;
          const markerCandidates = [marker, legacyMarker, stableMarker, stableDispatchMarker].filter(Boolean);

          let existing =
            markerCandidates.map((candidate) => movementSource.find((m) => clean(m.notas).includes(candidate))).find(Boolean) ||
            null;
          if (!existing) {
            existing = await findMovementByMarkerInDb(sourceInventory, markerCandidates);
          }
          if (existing) {
            firstMovementId = firstMovementId || existing.id;
          } else {
            try {
              const payload = {
                fecha: dispatchDateKey,
              tipo_movimiento: isTransfer ? 'traspaso' : 'venta',
              producto: part.productCode,
              lote: part.lote,
              cantidad: part.quantity,
              cantidad_signed: -part.quantity,
              signo: -1,
              bodega: isTransfer ? (transferOrigin || order.sourceWarehouse) : dispatchWarehouse,
              cliente: isMimedicoDispatch ? 'MIMEDICO' : isTransfer ? transferDestination || order.customerName : order.customerName,
              destino: isTransfer ? transferDestination : '',
              notas: `${marker} | ${stableMarker} | ${stableDispatchMarker} | Factura ${order.invoiceNumber}${part.isKitComponent ? ` | Kit ${part.sourceProductCode}` : ''}${order.orderNote ? ` | ${order.orderNote}` : ''}`,
              factura_doc: order.invoiceNumber,
              responsable: currentUser?.name || 'Sistema',
              source: 'facturacion_pdf',
              afecta_stock: 'SI',
            };

            const created = await createMovementWithBoundedRecovery(
              sourceInventory,
              markerCandidates,
              async () => await mutation(payload),
              `dispatchMovement(${sourceInventory})`,
              {
                createTimeoutMs: DISPATCH_CREATE_TIMEOUT_MS,
                recoverAttempts: DISPATCH_RECOVER_ATTEMPTS,
                recoverDelayMs: DISPATCH_RECOVER_DELAY_MS,
                recoverLookupTimeoutMs: DISPATCH_RECOVER_LOOKUP_TIMEOUT_MS,
              },
            );

            if (!created) {
              throw new Error('No se pudo crear/recuperar el movimiento.');
            }
            firstMovementId = firstMovementId || created.id;
          } catch (err: any) {
            lineErrors.push(`${part.productCode} ${part.lote}: ${err?.message || 'falló creación de movimiento'}`);
            continue;
          }
          }

          if (isTransfer && transferDestination && clean(transferDestination).toUpperCase() !== clean(transferOrigin || order.sourceWarehouse).toUpperCase()) {
          const autoMarker = `${marker}|AUTO_IN`;
          const autoStableMarker = `${stableMarker}|AUTO_IN`;
          const autoStableDispatchMarker = `${stableDispatchMarker}|AUTO_IN`;
          let existingAuto =
            destinationMovements.find((m) => clean(m.notas).includes(autoMarker)) ||
            destinationMovements.find((m) => clean(m.notas).includes(autoStableMarker)) ||
            destinationMovements.find((m) => clean(m.notas).includes(autoStableDispatchMarker)) ||
            null;
          if (!existingAuto) {
            existingAuto = await findMovementByMarkerInDb(destinationInventory, [autoMarker, autoStableMarker, autoStableDispatchMarker]);
          }
          if (!existingAuto) {
            try {
              const autoPayload = {
                fecha: dispatchDateKey,
                tipo_movimiento: 'entrada_traspaso',
                producto: part.productCode,
                lote: part.lote,
                cantidad: part.quantity,
                cantidad_signed: part.quantity,
                signo: 1,
                bodega: transferDestination,
                cliente: isMimedicoDispatch ? 'MIMEDICO' : transferOrigin || clean(order.sourceWarehouse),
                destino: transferDestination,
                notas: `${autoMarker} | ${autoStableMarker} | ${autoStableDispatchMarker} | Auto entrada por traspaso desde ${isMimedicoDispatch ? 'MIMEDICO' : transferOrigin || clean(order.sourceWarehouse)}`,
                factura_doc: order.invoiceNumber,
                responsable: currentUser?.name || 'Sistema',
                source: 'facturacion_pdf_auto_in',
                afecta_stock: 'SI',
              };
              await createMovementWithBoundedRecovery(
                destinationInventory,
                [autoMarker, autoStableMarker],
                async () => await destinationMutation(autoPayload),
                `dispatchAutoEntrada(${destinationInventory})`,
                {
                  createTimeoutMs: DISPATCH_CREATE_TIMEOUT_MS,
                  recoverAttempts: DISPATCH_RECOVER_ATTEMPTS,
                  recoverDelayMs: DISPATCH_RECOVER_DELAY_MS,
                  recoverLookupTimeoutMs: DISPATCH_RECOVER_LOOKUP_TIMEOUT_MS,
                },
              );
            } catch (err: any) {
              lineErrors.push(`${part.productCode} ${part.lote}: autoentrada ${transferDestination || destinationInventory.toUpperCase()} falló (${err?.message || 'error desconocido'})`);
            }
          }
        }
        }

        if (firstMovementId) {
          updateLine(order.id, line.id, { movementId: firstMovementId, lotePending: false });
        }
      }

      if (lineErrors.length > 0) {
        updateOrder(order.id, (current) => ({
          ...current,
          status: 'EN_PREPARACION',
        }));
        const sample = lineErrors.slice(0, 3).join(' | ');
        const hiddenCount = Math.max(0, lineErrors.length - 3);
        alert(
          `Despacho parcial: se crearon algunas líneas, pero hubo ${lineErrors.length} error(es). ${
            sample ? `Detalle: ${sample}` : ''
          }${hiddenCount > 0 ? ` (+${hiddenCount} más)` : ''}`,
        );
        return;
      }

      const changedAt = nowIso();
      const currentOrder = (ordersRef.current || []).find((item) => item.id === order.id) || order;
      const labelsToFinalize = getOrderLabels(currentOrder).map((label) => label.id);
      const dispatchedSnapshot: BillingOrder = {
        ...currentOrder,
        status: 'DESPACHADO',
        lastChangedAt: changedAt,
      };

      updateOrder(order.id, () => dispatchedSnapshot);
      finalizeLabelsForDispatchedOrder(order.id, labelsToFinalize);
      const dateKey = dispatchDateKey || toLocalDateKey(order.createdAt);
      if (dateKey) {
        setArchives((prev) => {
          const current = prev || [];
          const newEntry: BillingArchiveEntry = {
            dateKey,
            archivedAt: new Date().toISOString(),
            orders: [dispatchedSnapshot],
            totalOrders: 1,
            totalLines: dispatchedSnapshot.lines.length,
            totalQuantity: dispatchedSnapshot.lines.reduce((acc, line) => acc + Math.max(0, Number(line.quantity) || 0), 0),
          };
          return mergeArchiveEntries(current, [newEntry]);
        });
      }
      alert(`Pedido ${order.invoiceNumber} despachado y convertido en movimientos (${order.movementType}).`);
    } catch (error: any) {
      console.error('Dispatch order failed:', error);
      alert(`No se pudo despachar el pedido: ${error?.message || 'error desconocido'}`);
    } finally {
      setDispatchingOrderIds((prev) => prev.filter((id) => id !== order.id));
    }
  };

  const ordersVisible = useMemo(
    () =>
      (orders || [])
        .map((order) => {
          const requiredPackages = getOrderRequiredPackages(order);
          const labels = getOrderLabels(order);
          const primaryLabel = labels[0];
          const status = recomputeOrderStatus({ ...order, requiredPackages, labels } as BillingOrder);
          return {
            ...order,
            requiredPackages,
            labels,
            labelFileName: primaryLabel ? getLabelDisplayFileName(primaryLabel) : undefined,
            status,
          } as BillingOrder;
        }),
    [orders],
  );
  const ordersSorted = useMemo(
    () => [...ordersVisible].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [ordersVisible],
  );
  const activeOrders = useMemo(
    () => ordersSorted.filter((order) => order.status !== 'DESPACHADO' && order.status !== 'CANCELADO'),
    [ordersSorted],
  );
  const filteredActiveOrders = useMemo(() => {
    const query = normalizeSearchValue(dispatchSearchText);
    if (!query) return activeOrders;
    return activeOrders.filter((order) => {
      const linesText = (order.lines || [])
        .map((line) => `${line.productCode} ${line.productRaw} ${line.lote} ${line.quantity}`)
        .join(' ');
      const amountText = (order.lines || [])
        .map((line) => `${Number(line.quantity || 0).toLocaleString('es-ES')} ${Number(line.quantity || 0).toString()}`)
        .join(' ');
      const haystack = [
        order.invoiceNumber,
        order.customerName,
        order.movementType,
        order.documentType,
        order.sourceWarehouse,
        order.transferOrigin || '',
        order.transferDestination || '',
        order.sourceFileName,
        order.orderNote || '',
        order.status,
        linesText,
        amountText,
      ]
        .map((v) => normalizeSearchValue(v))
        .join(' ');
      return haystack.includes(query);
    });
  }, [activeOrders, dispatchSearchText]);

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h1 className="text-3xl font-black text-slate-950">Despachos</h1>
        <p className="mt-1 text-sm text-slate-600">
          Carga facturas PDF, revisa líneas, completa lotes pendientes y envía/despacha pedidos para Canet o Huarte.
        </p>
      </section>

      {[
        { label: 'Pedidos', persistence: ordersPersistence },
        { label: 'Archivo de despachos', persistence: archivesPersistence },
        { label: 'Etiquetas', persistence: labelsPersistence },
      ].filter(({ persistence }) => persistence.status === 'error' || persistence.syncError).map(({ label, persistence }) => (
        <section key={label} aria-label={`Estado de ${label.toLowerCase()}`}>
          <h2 className="mb-1 text-sm font-bold text-amber-950">{label}</h2>
          <SharedSaveStatus persistence={persistence} />
        </section>
      ))}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid gap-3 md:grid-cols-6">
          <label className="text-xs font-black uppercase tracking-wide text-slate-600">
            Origen del pedido
            <select
              value={sourceWarehouse}
              onChange={(e) => setSourceWarehouse(e.target.value as BillingWarehouse)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
            >
              <option value="CANET">Canet</option>
              <option value="HUARTE">Huarte</option>
            </select>
          </label>

          <label className="md:col-span-2 text-xs font-black uppercase tracking-wide text-slate-600">
            PDFs de facturas
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={(e) => handleFilesSelected(e.target.files)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
            />
            {pendingFiles.length > 0 && (
              <div className="mt-2 space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-2">
                {pendingFiles.map((file, idx) => (
                  <div key={`${file.name}-${idx}`} className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                    <span className="truncate">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => removePendingFile(idx)}
                      className="rounded-md border border-rose-200 bg-white px-2 py-0.5 font-black text-rose-700 hover:bg-rose-50"
                    >
                      Quitar
                    </button>
                  </div>
                ))}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={clearPendingFiles}
                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-black text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar carga
                  </button>
                </div>
              </div>
            )}
          </label>

          <label className="md:col-span-2 text-xs font-black uppercase tracking-wide text-slate-600">
            PDFs de etiquetas
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              onChange={(e) => handleLabelFilesSelected(e.target.files)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
            />
            {pendingLabelFiles.length > 0 && (
              <div className="mt-2 space-y-1 rounded-xl border border-sky-200 bg-sky-50/60 p-2">
                {pendingLabelFiles.map((file, idx) => (
                  <div key={`${file.name}-${idx}`} className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                    <span className="truncate">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => removePendingLabelFile(idx)}
                      className="rounded-md border border-rose-200 bg-white px-2 py-0.5 font-black text-rose-700 hover:bg-rose-50"
                    >
                      Quitar
                    </button>
                  </div>
                ))}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={clearPendingLabelFiles}
                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-black text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar carga
                  </button>
                </div>
              </div>
            )}
          </label>

          <div className="flex items-end">
            <div className="flex w-full flex-col gap-2">
              <button
                onClick={() => void processPendingFiles()}
                disabled={isProcessing || pendingFiles.length === 0}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-sm font-black text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <FileUp size={16} />
                {isProcessing ? 'Procesando...' : `Cargar pedidos (${pendingFiles.length})`}
              </button>
              <button
                onClick={() => void processLabelFiles()}
                disabled={isProcessing || pendingLabelFiles.length === 0}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-black text-sky-800 hover:bg-sky-100 disabled:opacity-50"
              >
                <FileUp size={16} />
                {isProcessing ? 'Procesando...' : `Cargar etiquetas (${pendingLabelFiles.length})`}
              </button>
            </div>
          </div>
        </div>

        <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
          <div className="grid gap-3 md:grid-cols-6">
            <label className="md:col-span-5 text-xs font-black uppercase tracking-wide text-slate-600">
              PDFs mixtos (auto: factura/transferencia/etiqueta)
              <input
                type="file"
                accept=".pdf,application/pdf"
                multiple
                onChange={(e) => handleInboxFilesSelected(e.target.files)}
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
              />
              {pendingInboxFiles.length > 0 && (
                <div className="mt-2 space-y-1 rounded-xl border border-slate-200 bg-white p-2">
                  {pendingInboxFiles.map((file, idx) => (
                    <div
                      key={`${file.name}-${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700"
                    >
                      <span className="truncate">{file.name}</span>
                      <button
                        type="button"
                        onClick={() => removePendingInboxFile(idx)}
                        className="rounded-md border border-rose-200 bg-white px-2 py-0.5 font-black text-rose-700 hover:bg-rose-50"
                      >
                        Quitar
                      </button>
                    </div>
                  ))}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={clearPendingInboxFiles}
                      className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-black text-slate-700 hover:bg-slate-50"
                    >
                      Cancelar carga
                    </button>
                  </div>
                </div>
              )}
            </label>

            <div className="flex items-end">
              <button
                onClick={() => void processInboxFiles()}
                disabled={isProcessing || pendingInboxFiles.length === 0}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-black text-emerald-900 disabled:opacity-50"
              >
                <FileUp size={16} />
                {isProcessing ? 'Procesando...' : `Cargar docs (${pendingInboxFiles.length})`}
              </button>
            </div>
          </div>
        </div>

        <p className="mt-3 text-xs font-semibold text-slate-500">
          Si el PDF no trae lote, el pedido queda en <span className="font-black">pendiente manual</span> hasta que alguien complete el lote.
          Puedes cargar separado (facturas/etiquetas) o usar carga mixta automática. Para pedidos <span className="font-black">despachados desde Canet</span> define bultos requeridos y asocia etiquetas; en <span className="font-black">Huarte</span> las etiquetas son opcionales.
        </p>
        <div className="mt-3 rounded-xl border border-sky-200 bg-sky-50/60 p-3">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-black uppercase tracking-wide text-sky-900">
              Etiquetas pendientes de asociar: {activeLabelQueue.length}
            </p>
          </div>
          {activeLabelQueue.length === 0 ? (
            <div className="rounded-lg border border-dashed border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700">
              No hay etiquetas pendientes ahora mismo.
            </div>
          ) : (
            <div className="space-y-1">
              {activeLabelQueue.slice(0, 8).map((label) => (
                <div key={label.id} className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-white px-2 py-1">
                  <div className="truncate text-xs font-semibold text-slate-700">
                    {getLabelDisplayFileName(label)}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void openLabelPdf(label, 'Etiqueta sin PDF adjunto.')}
                      className="rounded-md border border-sky-200 bg-white px-2 py-0.5 text-[11px] font-black text-sky-800 hover:bg-sky-50"
                    >
                      Abrir
                    </button>
                    <button
                      type="button"
                      onClick={() => removeQueuedLabel(label.id)}
                      className="rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-black text-rose-700 hover:bg-rose-50"
                    >
                      Eliminar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xl font-black text-slate-950">Cola de pedidos</h2>
          <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-black text-slate-700">
            {ordersPersistence.syncError
              ? 'Sin sincronizar'
              : ordersLoading && activeOrders.length === 0
              ? 'Cargando...'
              : dispatchSearchText
                ? `${filteredActiveOrders.length} de ${activeOrders.length} activo(s)`
                : `${filteredActiveOrders.length} activo(s)`}
          </span>
        </div>
        <div className="mb-3 grid gap-2 md:grid-cols-6">
          <input
            value={dispatchSearchText}
            onChange={(e) => setDispatchSearchText(e.target.value)}
            placeholder="Buscar por cliente, pedido, tipo, estado, producto, lote, cantidad..."
            className="md:col-span-5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
          />
          <button
            type="button"
            onClick={() => setDispatchSearchText('')}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-black text-slate-700 hover:bg-slate-100"
          >
            Limpiar
          </button>
        </div>
        <p className="mb-3 text-xs font-semibold text-slate-500">
          Al despachar, el pedido se convierte en movimientos de <span className="font-black">tipo venta/traspaso</span>, se oculta de esta cola y pasa a la carpeta interna de despachos.
        </p>

        {filteredActiveOrders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm font-semibold text-slate-600">
            {ordersLoading ? 'Cargando pedidos…'
              : ordersPersistence.syncError ? 'No se pudieron cargar o actualizar los pedidos. Reintenta la carga con «Actualizar ahora».'
              : dispatchSearchText ? 'No hay resultados para ese filtro.'
              : 'No hay pedidos pendientes. Los pedidos despachados o cancelados no aparecen en esta cola.'}
            <Link to="/folders" className="mt-2 block font-bold text-indigo-700 underline">
              Ver archivo de despachos en Carpetas
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredActiveOrders.map((order) => {
              const orderTransferOrigin = normalizeTransferNode(order.transferOrigin || order.sourceWarehouse || '');
              const orderInventory: InventoryBranch = order.movementType === 'traspaso'
                ? inventoryBranchForTransferNode(orderTransferOrigin, order.inventoryTarget === 'canet' ? 'canet' : 'huarte')
                : order.inventoryTarget === 'canet' ? 'canet' : 'huarte';
              const orderLotWarehouse = order.movementType === 'traspaso' ? orderTransferOrigin : normalizeInventoryWarehouse(order.sourceWarehouse);
              const lotOptionsForLine = (line: BillingOrderLine) => {
                if (isKitProduct(orderInventory, line.productCode)) return [];
                return lotOptionsByWarehouseProduct.get(
                  `${orderLotWarehouse}|${clean(line.productCode).toUpperCase()}`,
                ) || [];
              };
              const requiredPackages = getOrderRequiredPackages(order);
              const shippingWeightKg = getOrderShippingWeightKg(order);
              const attachedLabels = getOrderLabels(order);
              const requiresLabels = orderRequiresLabels(order);
              const canDispatchOrder =
                order.status !== 'DESPACHADO' &&
                order.status !== 'CANCELADO' &&
                !dispatchingOrderIds.includes(order.id);
              const dispatchChecklist = [
                requiredPackages <= 0 ? 'bultos/paquetes' : '',
                shippingWeightKg <= 0 ? 'peso' : '',
                requiresLabels && attachedLabels.length < 1 ? 'al menos una etiqueta' : '',
                !order.dispatchManualConfirmed ? 'revisión manual OK' : '',
              ].filter(Boolean);

              return (
                <article key={order.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-black text-slate-950">
                      {order.documentType === 'TRANSFERENCIA' ? 'Transferencia' : 'Factura'} {order.invoiceNumber} · {order.customerName}
                    </h3>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-black ${statusClass(order.status)}`}>
                      {order.status.replace(/_/g, ' ')}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-black text-slate-700">
                      {order.sourceWarehouse}
                    </span>
                    {order.documentType === 'TRANSFERENCIA' ? (
                      <div className="flex flex-col gap-1">
                        <label className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-black text-slate-700">
                          <span>Origen</span>
                          <select
                            value={order.transferOrigin || order.sourceWarehouse || ''}
                            onChange={(e) =>
                              updateOrder(order.id, (current) => ({
                                ...current,
                                transferOrigin: normalizeTransferNode(e.target.value),
                              }))
                            }
                            className="min-w-[150px] rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-black text-slate-900 outline-none"
                          >
                            <option value="">Seleccionar origen...</option>
                            {transferNodeOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-2 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-black text-sky-800">
                          <span>Destino</span>
                          <select
                            value={order.transferDestination || ''}
                            onChange={(e) =>
                              updateOrder(order.id, (current) => ({
                                ...current,
                                transferDestination: normalizeTransferDestination(e.target.value),
                              }))
                            }
                            className="min-w-[150px] rounded-md border border-sky-200 bg-white px-2 py-1 text-[11px] font-black text-slate-900 outline-none"
                          >
                            <option value="">Seleccionar destino...</option>
                            {transferNodeOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {!order.transferDestination && (
                          <span className="pl-2 text-[10px] font-bold text-amber-700">
                            Este traspaso necesita destino manual antes de despachar.
                          </span>
                        )}
                      </div>
                    ) : (
                      order.transferDestination && (
                        <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-black text-sky-800">
                          Destino {order.transferDestination}
                        </span>
                      )
                    )}
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-black text-slate-700">
                      {order.movementType}
                    </span>
                    <span className="text-xs font-semibold text-slate-500">
                      {formatDate(order.invoiceDate)} · {order.sourceFileName}
                    </span>
                    {order.orderNote && (
                      <span className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-black text-sky-800">
                        {order.orderNote}
                      </span>
                    )}
                    <button
                      onClick={() => void openOrderPdf(order)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-black text-slate-700 hover:bg-slate-50"
                    >
                      Abrir PDF
                    </button>
                    <button
                      onClick={() => void printOrderPdf(order)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-black text-slate-700 hover:bg-slate-50"
                    >
                      Imprimir
                    </button>
                  </div>

                  <div className="mt-2 flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 px-2 py-2">
                    <label className="text-[11px] font-black uppercase tracking-wide text-slate-600">
                      Bultos / paquetes
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={requiredPackages}
                        onChange={(e) => setRequiredPackages(order.id, Number(e.target.value || 0))}
                        className="mt-1 w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                      />
                    </label>
                    <label className="text-[11px] font-black uppercase tracking-wide text-slate-600">
                      Peso kg
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        value={shippingWeightKg || ''}
                        onChange={(e) => setShippingWeightKg(order.id, Number(e.target.value || 0))}
                        className="mt-1 w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                        placeholder="0.00"
                      />
                    </label>
                    <div className="rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-black text-sky-800">
                      Etiquetas: {attachedLabels.length} asociada(s)
                    </div>
                    <label className={`inline-flex items-center gap-2 rounded-lg border px-2 py-1 text-xs font-black ${order.dispatchManualConfirmed ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                      <input
                        type="checkbox"
                        checked={!!order.dispatchManualConfirmed}
                        onChange={(e) => setDispatchManualConfirmed(order.id, e.target.checked)}
                      />
                      Revisión manual OK
                    </label>
                    {!requiresLabels && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-black text-emerald-800">
                        Huarte: etiquetas opcionales
                      </div>
                    )}
                    <select
                      defaultValue=""
                      disabled={activeLabelQueue.length === 0}
                      onChange={(e) => {
                        const value = clean(e.target.value);
                        if (!value) return;
                        attachQueuedLabelToOrder(order.id, value);
                        e.currentTarget.value = '';
                      }}
                      className="min-w-52 rounded-lg border border-sky-200 bg-white px-2 py-1 text-xs font-semibold text-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <option value="">
                        {activeLabelQueue.length === 0 ? 'Sin etiquetas pendientes' : 'Asociar etiqueta pendiente...'}
                      </option>
                      {activeLabelQueue.map((label) => (
                        <option key={label.id} value={label.id}>
                          {getLabelDisplayFileName(label)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {attachedLabels.length > 0 && (
                    <div className="mt-2 space-y-1 rounded-xl border border-sky-200 bg-sky-50/60 p-2">
                      {attachedLabels.map((label, idx) => (
                        <div key={label.id} className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-black text-slate-700">
                            Etiqueta {idx + 1}: {buildLabelDisplayFileName(label.sourceFileName, order.customerName || label.customerName)}
                          </span>
                          <button
                            onClick={() => void openLabelPdf(label, 'No hay etiqueta asociada.')}
                            className="rounded-lg border border-sky-200 bg-white px-2 py-0.5 text-[11px] font-black text-sky-800 hover:bg-sky-50"
                          >
                            Abrir
                          </button>
                          <button
                            onClick={() => void printLabelPdf(label, 'No hay etiqueta asociada.')}
                            className="rounded-lg border border-sky-200 bg-white px-2 py-0.5 text-[11px] font-black text-sky-800 hover:bg-sky-50"
                          >
                            Imprimir
                          </button>
                          <button
                            onClick={() => removeAttachedLabelFromOrder(order.id, label.id)}
                            className="rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-black text-rose-700 hover:bg-rose-50"
                          >
                            Quitar
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 overflow-x-auto">
                    <table className="min-w-full text-sm">
                      <thead>
                        <tr className="text-left text-xs font-black uppercase tracking-wide text-slate-600">
                          <th className="px-2 py-1">Producto</th>
                          <th className="px-2 py-1">Descripción</th>
                          <th className="px-2 py-1">Cantidad</th>
                          <th className="px-2 py-1">Lote</th>
                          <th className="px-2 py-1">Acción</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.lines.map((line) => {
                          const options = lotOptionsForLine(line);
                          const lineIsKit = isKitProduct(orderInventory, line.productCode);
                          return (
                            <tr key={line.id} className="border-t border-slate-100">
                              <td className="px-2 py-2">
                                <select
                                  value={line.productCode}
                                  onChange={(e) => {
                                    const nextProduct = e.target.value as ProductCode;
                                    const nextIsKit = isKitProduct(orderInventory, nextProduct);
                                    updateLine(order.id, line.id, {
                                      productCode: nextProduct,
                                      lote: nextIsKit ? 'AUTO-KIT' : (line.lote === 'AUTO-KIT' ? '' : line.lote),
                                      lotePending: !nextIsKit && !clean(line.lote === 'AUTO-KIT' ? '' : line.lote),
                                    });
                                  }}
                                  className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                                >
                                  <option value="">-</option>
                                  {productOptions.map((p) => (
                                    <option key={p} value={p}>{p}</option>
                                  ))}
                                </select>
                                {lineIsKit && (
                                  <div className="mt-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-black uppercase text-emerald-700">
                                    Kit
                                  </div>
                                )}
                              </td>
                              <td className="px-2 py-2">
                                <input
                                  value={line.productRaw}
                                  onChange={(e) => updateLine(order.id, line.id, { productRaw: e.target.value })}
                                  className="w-full min-w-56 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-900"
                                  placeholder="Descripción factura"
                                />
                              </td>
                              <td className="px-2 py-2">
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={Number.isFinite(line.quantity) ? line.quantity : 0}
                                  onChange={(e) => updateLine(order.id, line.id, { quantity: toNum(e.target.value) })}
                                  className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                                />
                              </td>
                              <td className="px-2 py-2">
                                {lineIsKit ? (
                                  <div className="min-w-48 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-800">
                                    Auto por componentes
                                  </div>
                                ) : (
                                <div className="flex min-w-48 gap-1">
                                  <select
                                    value={line.lote}
                                    onChange={(e) => updateLine(order.id, line.id, { lote: clean(e.target.value), lotePending: !clean(e.target.value) })}
                                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                                  >
                                    <option value="">Seleccionar lote</option>
                                    {options.map((opt) => (
                                      <option key={opt.lote} value={opt.lote}>{opt.lote} ({opt.stock})</option>
                                    ))}
                                  </select>
                                  <input
                                    value={line.lote}
                                    onChange={(e) => updateLine(order.id, line.id, { lote: clean(e.target.value), lotePending: !clean(e.target.value) })}
                                    placeholder="manual"
                                    className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-black text-slate-900"
                                  />
                                </div>
                                )}
                                {!lineIsKit && !clean(line.lote) && (
                                  <div className="mt-1 text-[11px] font-black text-amber-700">Pendiente manual</div>
                                )}
                              </td>
                              <td className="px-2 py-2">
                                <button
                                  onClick={() => removeLine(order.id, line.id)}
                                  className="rounded-lg border border-rose-200 p-1 text-rose-700 hover:bg-rose-50"
                                  title="Eliminar línea"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => addManualLine(order.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-black text-slate-700 hover:bg-slate-100"
                    >
                      <Plus size={12} /> Línea manual
                    </button>

                    <button
                      onClick={() => markInPreparation(order.id)}
                      disabled={order.status === 'DESPACHADO' || order.status === 'CANCELADO'}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-black text-sky-700 disabled:opacity-50"
                    >
                      <ClipboardCheck size={12} /> En preparación
                    </button>

                    <button
                      onClick={() => void dispatchOrder(order)}
                      disabled={!canDispatchOrder}
                      title={dispatchChecklist.length > 0 ? `Falta completar: ${dispatchChecklist.join(', ')}.` : undefined}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-black text-emerald-700 disabled:opacity-50"
                    >
                      <Truck size={12} /> {dispatchingOrderIds.includes(order.id) ? 'Despachando...' : 'Despachar (crear movimientos)'}
                    </button>

                    <button
                      onClick={() => cancelOrder(order.id)}
                      disabled={order.status === 'DESPACHADO'}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-black text-slate-700 disabled:opacity-50"
                    >
                      <Send size={12} /> Cancelar
                    </button>

                    <button
                      onClick={() => deleteOrder(order.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-black text-rose-700"
                    >
                      <Trash2 size={12} /> Eliminar pedido
                    </button>
                    {dispatchChecklist.length > 0 && order.status !== 'DESPACHADO' && order.status !== 'CANCELADO' && (
                      <div className="basis-full text-[11px] font-bold text-amber-700">
                        Para despachar falta: {dispatchChecklist.join(', ')}.
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
