import { supabase } from '../lib/supabase';
import { persistSharedJsonWithCas } from './sharedJsonConcurrency';
import type { Comparison, ComparisonRow } from './lotComparison';

export type ReferenceChoice = { source: string; value: number; note: string };
export type LotReview = {
  id: string;
  lotId: string;
  concept: string;
  values: ComparisonRow['cells'];
  choice: ReferenceChoice | null;
  author: string;
  authorId: string;
  date: string;
};

// A review is an annotation on a comparison, never a movement or a stock override.
type ReviewLog = { entries: LotReview[] };
const storageKey = (day: string) => 'lot_comparison_reviews_v1:' + day.slice(0, 7);
const lastReview = (log: ReviewLog, lotId: string, name: string) =>
  log.entries.find(entry => entry.lotId === lotId && entry.concept === name);

export function matchesValues(values: ComparisonRow['cells'], row: ComparisonRow) {
  return values.length === row.cells.length && values.every((v, i) => v === row.cells[i]);
}

export function isConfirmed(row: ComparisonRow) {
  return row.status === 'Difiere' && !!row.lastReview?.choice && matchesValues(row.lastReview.values, row);
}

export const needsReview = (row: ComparisonRow) =>
  row.status === 'Falta dato' || (row.status === 'Difiere' && !isConfirmed(row));

function attachReviews(report: Comparison, log: ReviewLog): Comparison {
  return { ...report, lots: report.lots.map(lot => {
    const rows = lot.rows.map(row => ({ ...row, lastReview: lastReview(log, lot.id, row.name) }));
    return { ...lot, rows, review: rows.some(needsReview) };
  }) };
}

export async function loadReviews(report: Comparison, signal: AbortSignal) {
  const { data, error } = await supabase.from('shared_json_state').select('payload')
    .eq('key', storageKey(report.day)).abortSignal(signal).maybeSingle();
  if (error || (data && !Array.isArray(data.payload?.entries))) {
    throw new Error('No se pudieron leer las referencias guardadas. Vuelve a intentarlo.');
  }
  return attachReviews(report, data?.payload ?? { entries: [] });
}

export class ReviewConflict extends Error {
  constructor() {
    super('Las cantidades o la revisión han cambiado. Cierra esta ficha y pulsa «Actualizar» antes de volver a decidir.');
  }
}

export async function saveReview(
  report: Comparison, lotId: string, row: ComparisonRow, choice: ReferenceChoice | null,
  actor: { id: string; name: string; isAdmin?: boolean },
) {
  if (!actor?.isAdmin || row.status !== 'Difiere') throw new Error('No se puede revisar esta fila.');
  if (choice && (!Number.isFinite(choice.value) || choice.value < 0)) throw new Error('Cantidad no válida.');
  const entry: LotReview = {
    id: crypto.randomUUID(), lotId, concept: row.name, values: row.cells, choice,
    author: actor.name, authorId: actor.id, date: new Date().toISOString(),
  };
  const expected = row.lastReview?.id;
  const { stored } = await persistSharedJsonWithCas<ReviewLog>(
    supabase, storageKey(report.day), { entries: [entry] },
    remote => {
      if (lastReview(remote, lotId, row.name)?.id !== expected) throw new ReviewConflict();
      return { entries: [entry, ...remote.entries] };
    }, actor.id,
  );
  return attachReviews(report, stored);
}
