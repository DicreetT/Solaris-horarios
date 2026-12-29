import { useMemo } from 'react';
import type { Attachment } from '../components/FileUploader';
import { useSharedJsonState } from './useSharedJsonState';
import { mergeInventoryFields, stampInventoryFields } from '../utils/inventoryDailyMerge';

export type AlbaranDamageKind = 'origen' | 'envio';

export type AlbaranDocument = {
  traceLotKey?: string;
  id: string;
  title: string;
  attachment?: Attachment;
  attachments: Attachment[];
  note: string;
  active?: boolean;
  createdAt: string;
  updatedAt: string;
  activeAt?: string;
  exhaustedAt?: string;
  createdBy: string;
  updatedBy?: string;
  damageHistory: AlbaranDamageEntry[];
};

export type AlbaranDamageEntry = {
  id: string;
  documentId?: string;
  quantity: number;
  comment: string;
  attachments: Attachment[];
  kind: AlbaranDamageKind;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy?: string;
};

export type AlbaranTag = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  documents: AlbaranDocument[];
  damageHistory: AlbaranDamageEntry[];
};

export type AlbaranProduct = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  tags: AlbaranTag[];
};

export type AlbaranesState = {
  products: AlbaranProduct[];
};

const ALBARANES_STATE_KEY = 'albaranes_state_v1';

const emptyState: AlbaranesState = { products: [] };

export function clean(value: unknown) {
  return String(value ?? '').trim();
}

export function normalizeAttachment(attachment: any): Attachment | null {
  const name = clean(attachment?.name);
  const url = clean(attachment?.url);
  if (!name || !url) return null;
  return {
    name,
    url,
    type: clean(attachment?.type) || 'application/octet-stream',
    size: Number(attachment?.size) || 0,
  };
}

export function normalizeAttachments(value: any): Attachment[] {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  return raw.map(normalizeAttachment).filter(Boolean) as Attachment[];
}

export function uid(prefix = 'alb') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getDocumentAttachments(document: AlbaranDocument) {
  return Array.isArray(document.attachments) && document.attachments.length > 0
    ? document.attachments
    : document.attachment
      ? [document.attachment]
      : [];
}

export function getDocumentPrimaryAttachment(document: AlbaranDocument) {
  return getDocumentAttachments(document)[0] || null;
}

export function getDocumentTitle(document: AlbaranDocument) {
  return clean(document.title) || getDocumentPrimaryAttachment(document)?.name || 'Albarán';
}

export function compareDocumentLotTitlesDesc(a: AlbaranDocument, b: AlbaranDocument) {
  return getDocumentTitle(b).localeCompare(getDocumentTitle(a), 'es', {
    numeric: true,
    sensitivity: 'base',
  });
}

export function normalizeTag(tag: Partial<AlbaranTag> | any, fallbackName = 'General'): AlbaranTag {
  const now = new Date().toISOString();
  const rawDocuments = Array.isArray(tag?.documents) ? tag.documents : [];
  const rawLegacyDamages = Array.isArray(tag?.damageHistory) ? tag.damageHistory : [];
  const normalizedDocuments = rawDocuments.map((doc: any) => ({
    id: clean(doc?.id) || uid('doc'),
    traceLotKey: clean(doc?.traceLotKey) || undefined,
    title: clean(doc?.title) || clean(doc?.attachment?.name) || 'Albarán',
    attachment: normalizeAttachment(doc?.attachment) || undefined,
    attachments: normalizeAttachments(doc?.attachments || doc?.attachment),
    note: clean(doc?.note),
    active: doc?.active !== false,
    createdAt: clean(doc?.createdAt) || now,
    updatedAt: clean(doc?.updatedAt) || clean(doc?.createdAt) || now,
    activeAt: clean(doc?.activeAt) || (doc?.active === false ? '' : clean(doc?.createdAt) || now),
    exhaustedAt: clean(doc?.exhaustedAt) || '',
    createdBy: clean(doc?.createdBy) || 'Sistema',
    updatedBy: clean(doc?.updatedBy) || '',
    damageHistory: Array.isArray(doc?.damageHistory) ? doc.damageHistory.map((entry: any) => ({
      id: clean(entry?.id) || uid('dam'),
      documentId: clean(entry?.documentId) || clean(doc?.id) || '',
      quantity: Math.abs(Number(entry?.quantity) || 0),
      comment: clean(entry?.comment),
      attachments: normalizeAttachments(entry?.attachments),
      kind: entry?.kind === 'envio' ? 'envio' : 'origen',
      createdAt: clean(entry?.createdAt) || now,
      updatedAt: clean(entry?.updatedAt) || clean(entry?.createdAt) || now,
      createdBy: clean(entry?.createdBy) || 'Sistema',
      updatedBy: clean(entry?.updatedBy) || '',
    })) : [],
  }));

  normalizedDocuments.sort(compareDocumentLotTitlesDesc);

  if (normalizedDocuments.length > 0 && rawLegacyDamages.length > 0) {
    normalizedDocuments[0] = {
      ...normalizedDocuments[0],
      damageHistory: [...rawLegacyDamages.map((entry: any) => ({
        id: clean(entry?.id) || uid('dam'),
        quantity: Math.abs(Number(entry?.quantity) || 0),
        comment: clean(entry?.comment),
        attachments: normalizeAttachments(entry?.attachments),
        kind: entry?.kind === 'envio' ? 'envio' : 'origen',
        documentId: clean(entry?.documentId) || '',
        createdAt: clean(entry?.createdAt) || now,
        updatedAt: clean(entry?.updatedAt) || clean(entry?.createdAt) || now,
        createdBy: clean(entry?.createdBy) || 'Sistema',
        updatedBy: clean(entry?.updatedBy) || '',
      })), ...normalizedDocuments[0].damageHistory],
    };
  }

  return {
    id: clean(tag?.id) || uid('tag'),
    name: clean(tag?.name) || fallbackName,
    active: tag?.active !== false,
    createdAt: clean(tag?.createdAt) || now,
    updatedAt: clean(tag?.updatedAt) || clean(tag?.createdAt) || now,
    deletedAt: clean(tag?.deletedAt) || '',
    documents: normalizedDocuments,
    damageHistory: [],
  };
}

export function normalizeProduct(product: any): AlbaranProduct {
  const now = new Date().toISOString();
  const legacyDocuments = Array.isArray(product?.documents) ? product.documents : [];
  const legacyDamages = Array.isArray(product?.damageHistory) ? product.damageHistory : [];
  const normalizedTags = Array.isArray(product?.tags) && product.tags.length > 0
    ? product.tags.map((tag: any) => normalizeTag(tag, 'General')).filter((tag: AlbaranTag) => !tag.deletedAt)
    : legacyDocuments.length > 0 || legacyDamages.length > 0
      ? [normalizeTag({
          id: uid('tag'),
          name: 'General',
          active: true,
          createdAt: now,
          updatedAt: now,
          documents: legacyDocuments,
          damageHistory: legacyDamages,
        }, 'General')]
      : [];

  return {
    id: clean(product?.id) || uid('prod'),
    name: clean(product?.name) || 'Producto',
    createdAt: clean(product?.createdAt) || now,
    updatedAt: clean(product?.updatedAt) || now,
    tags: normalizedTags,
  };
}

export function useAlbaranes(userId?: string) {
  const [state, setState, loading, save] = useSharedJsonState<AlbaranesState>(
    ALBARANES_STATE_KEY,
    emptyState,
    {
      userId,
      initializeIfMissing: false,
      pollIntervalMs: 2000,
      protectFromEmptyOverwrite: true,
      preferRemoteSnapshot: true,
      optimisticConcurrency: true,
      mergeStrategy: mergeInventoryFields,
      mergeIncomingWithLocal: true,
    },
  );

  const products = useMemo(
    () => (Array.isArray(state?.products) ? state.products.map((product: any) => normalizeProduct(product)) : []),
    [state],
  );
  const updateState = (updater: (prev: AlbaranesState) => AlbaranesState) => {
    setState((prev) => {
      const current = Array.isArray((prev as any)?.products)
        ? { products: (prev as any).products.map((product: any) => normalizeProduct(product)) }
        : emptyState;
      return stampInventoryFields({ _fieldVersionBase: new Date(0).toISOString(), ...prev }, updater({
        products: Array.isArray(current.products) ? current.products : [],
      }));
    });
  };

  return { products, loading, updateState, save };
}
