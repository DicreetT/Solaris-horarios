import { useState } from 'react';
import { Briefcase, CalendarClock, Clock, FileText } from 'lucide-react';
import type { Attachment, User } from '../types';
import { USERS } from '../constants';
import { useSharedJsonState } from '../hooks/useSharedJsonState';
import { formatHours } from '../utils/timeUtils';
import { getLaborProfile, laborDocumentUserId, mergeLaborDocuments, updateLaborFiles, type LaborDocumentSection, type UserLaborDocumentsState } from '../utils/laborDocuments';
import { FileUploader } from './FileUploader';

export function LaborDocumentsPanel({ currentUser, monthHours, monthStart }: { currentUser: User; monthHours: number; monthStart: Date }) {
    const [view, setView] = useState<'own' | 'team'>('own');
    const [selectedId, setSelectedId] = useState('');
    const [documents, setDocuments, loading, persistence] = useSharedJsonState<UserLaborDocumentsState>(
        'user_labor_documents_v1',
        { profiles: {} },
        { userId: currentUser.id, initializeIfMissing: false, optimisticConcurrency: true, mergeBeforePersist: true, mergeStrategy: mergeLaborDocuments, protectFromEmptyOverwrite: true, pollIntervalMs: 60000 },
    );
    const managingTeam = currentUser.isAdmin && view === 'team';
    const target = managingTeam ? USERS.find(user => user.id === selectedId) : currentUser;
    const targetId = target ? laborDocumentUserId(target, USERS) : '';
    const profile = getLaborProfile(documents, targetId, target?.id);

    const update = (section: LaborDocumentSection, files: Attachment[]) => {
        if (!target || (target.id !== currentUser.id && !currentUser.isAdmin)) return;
        // Capture the recipient and displayed files for this upload, even if the selector changes while uploading.
        setDocuments(previous => updateLaborFiles(previous, targetId, section, profile[section], files, target.id));
    };

    const documentSection = (section: LaborDocumentSection, title: string, Icon: typeof Briefcase) => (
        <section key={`${targetId}/${section}`} aria-label={title} className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-gray-700 dark:bg-gray-800">
            <div className="mb-2 flex items-center gap-2">
                <Icon size={16} className="text-teal-700" />
                <h3 className="text-sm font-black text-slate-900 dark:text-white">{title}</h3>
            </div>
            <FileUploader
                folderPath={`user-labor-documents/${targetId}/${section}`}
                existingFiles={profile[section]}
                onUploadComplete={files => update(section, files)}
                compact
                maxSizeMB={20}
                acceptedTypes={managingTeam ? "image/*,.pdf,.doc,.docx,.xls,.xlsx" : undefined}
            />
        </section>
    );

    return (
        <div className="min-w-0 space-y-4 text-slate-900 dark:text-white">
            {currentUser.isAdmin && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Vista de documentos laborales">
                    {([{ id: 'own', label: 'Mi ficha laboral' }, { id: 'team', label: 'Documentos de mis trabajadores' }] as const).map(tab => (
                        <button key={tab.id} type="button" aria-pressed={view === tab.id} onClick={() => setView(tab.id)}
                            className={`rounded-xl border px-3 py-2 text-sm font-bold ${view === tab.id ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 bg-white text-slate-700 dark:border-gray-600 dark:bg-gray-800 dark:text-white'}`}>
                            {tab.label}
                        </button>
                    ))}
                </div>
            )}
            {managingTeam && (
                <div className="space-y-2 rounded-2xl border border-teal-200 bg-teal-50 p-4 dark:border-teal-900 dark:bg-teal-950/30">
                    <label htmlFor="labor-document-worker" className="block text-sm font-bold">Selecciona un trabajador</label>
                    <select id="labor-document-worker" value={selectedId} onChange={event => setSelectedId(event.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white p-3 text-sm text-slate-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white">
                        <option value="">Elige a quién adjuntar los documentos</option>
                        {USERS.map(user => <option key={user.id} value={user.id}>{user.name} · {user.email}</option>)}
                    </select>
                    <p className="text-sm text-slate-600 dark:text-gray-300">
                        {target ? `Los archivos se guardarán en la ficha laboral de ${target.name}. Podrá verlos al entrar en su perfil.` : 'Puedes adjuntar contratos, nóminas y comprobantes para cada persona.'}
                    </p>
                </div>
            )}
            {loading ? <p role="status" className="text-sm text-slate-600 dark:text-gray-300">Cargando documentos…</p> : target && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {documentSection('contract', 'Contrato de trabajo', Briefcase)}
                    {!managingTeam && documentSection('medical', 'Citas médicas empresa', CalendarClock)}
                    {documentSection('payroll', 'Nóminas y comprobantes', FileText)}
                    {!managingTeam && (
                        <section className="rounded-2xl border border-teal-200 bg-teal-50 p-3 dark:border-teal-900/60 dark:bg-teal-950/30">
                            <div className="mb-3 flex items-center gap-2">
                                <Clock size={16} className="text-teal-700" />
                                <h3 className="text-sm font-black">Resumen jornada del mes</h3>
                            </div>
                            <div className="rounded-2xl bg-white p-4 text-center shadow-sm dark:bg-gray-900">
                                <p className="text-xs font-black uppercase tracking-widest text-slate-500">Horas registradas</p>
                                <p className="mt-1 text-3xl font-black text-teal-700">{formatHours(monthHours)}</p>
                                <p className="mt-2 text-xs font-semibold text-slate-500">{monthStart.toLocaleDateString('es-ES', { month: 'long', year: 'numeric' })}</p>
                            </div>
                        </section>
                    )}
                </div>
            )}
            {persistence.status !== 'idle' && (
                <div role={persistence.status === 'error' ? 'alert' : 'status'} className={`rounded-xl p-3 text-sm ${persistence.status === 'error' ? 'bg-amber-50 text-amber-900' : 'bg-slate-100 text-slate-700 dark:bg-gray-800 dark:text-gray-200'}`}>
                    {persistence.status === 'saving' && 'Guardando documentos…'}
                    {persistence.status === 'saved' && 'Documentos guardados.'}
                    {persistence.status === 'error' && <>
                        <p>No se pudo confirmar el guardado. {persistence.localDraftSaved ? 'Hay una copia pendiente en este navegador.' : 'Mantén esta ventana abierta para reintentar.'}</p>
                        <button type="button" onClick={persistence.retry} className="mt-2 rounded-lg border border-amber-600 px-3 py-1 font-bold">Reintentar guardado</button>
                    </>}
                </div>
            )}
        </div>
    );
}
