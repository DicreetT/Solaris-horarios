import type { SharedJsonPersistence } from '../hooks/useSharedJsonState';

export function SharedSaveStatus({ persistence }: { persistence: SharedJsonPersistence }) {
  const failed = persistence.status === 'error';
  return (
    <div className={`rounded-xl border px-3 py-2 text-sm font-semibold ${failed ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
      <p role={failed ? 'alert' : 'status'} aria-live="polite">
        {failed ? (persistence.localDraftSaved ? 'No se pudo confirmar el guardado. Tus cambios se conservan en este dispositivo.' : 'No se pudo confirmar el guardado ni guardar una copia local. No cierres esta pantalla; reintenta el guardado.')
          : persistence.status === 'saving' ? 'Guardando cambios… No cierres esta pantalla todavía.'
          : persistence.status === 'saved' ? 'Cambios guardados en el servidor.'
          : 'Las filas se guardan al editarlas. Usa Guardar para las notas y revisiones.'}
      </p>
      {failed && <button type="button" onClick={persistence.retry} className="mt-2 rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-bold text-amber-950">Reintentar guardado</button>}
    </div>
  );
}
