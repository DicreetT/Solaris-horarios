import type { Attachment, User } from '../types';

export type LaborDocumentSection = 'contract' | 'medical' | 'payroll';
export type UserLaborDocumentProfile = Record<LaborDocumentSection, Attachment[]> & {
    updatedAt?: string;
    removedUrls?: Partial<Record<LaborDocumentSection, string[]>>;
};
export type UserLaborDocumentsState = { profiles: Record<string, UserLaborDocumentProfile> };
export const EMPTY_LABOR_DOCUMENT_PROFILE: UserLaborDocumentProfile = { contract: [], medical: [], payroll: [] };
const sections: LaborDocumentSection[] = ['contract', 'medical', 'payroll'];

// Use the configured account key even when its Auth UUID is assigned at first login.
export function laborDocumentUserId(user: User, directory: User[]): string {
    return directory.find(candidate => candidate.id === user.id || candidate.email.toLowerCase() === user.email.toLowerCase())?.id || user.id;
}

export function mergeLaborProfiles(remote = EMPTY_LABOR_DOCUMENT_PROFILE, local = EMPTY_LABOR_DOCUMENT_PROFILE): UserLaborDocumentProfile {
    const result: UserLaborDocumentProfile = { ...EMPTY_LABOR_DOCUMENT_PROFILE, removedUrls: {}, updatedAt: [remote.updatedAt || '', local.updatedAt || ''].sort().pop() };
    for (const section of sections) {
        const removed = new Set([...(remote.removedUrls?.[section] || []), ...(local.removedUrls?.[section] || [])]);
        result.removedUrls[section] = [...removed].sort();
        result[section] = [...new Map([...(remote[section] || []), ...(local[section] || [])].map(file => [file.url, file])).values()]
            .filter(file => !removed.has(file.url)).sort((a, b) => a.url.localeCompare(b.url));
    }
    return result;
}

export function mergeLaborDocuments(remote: UserLaborDocumentsState, local: UserLaborDocumentsState): UserLaborDocumentsState {
    const profiles: UserLaborDocumentsState['profiles'] = {};
    for (const id of new Set([...Object.keys(remote?.profiles || {}), ...Object.keys(local?.profiles || {})])) {
        profiles[id] = mergeLaborProfiles(remote?.profiles?.[id], local?.profiles?.[id]);
    }
    return { profiles };
}

export function getLaborProfile(state: UserLaborDocumentsState, id: string, legacyId = id): UserLaborDocumentProfile {
    return mergeLaborProfiles(state?.profiles?.[legacyId], state?.profiles?.[id]);
}

// Apply only this uploader's changes. Another tab may have added files since it opened.
export function updateLaborFiles(state: UserLaborDocumentsState, id: string, section: LaborDocumentSection, before: Attachment[], after: Attachment[], legacyId = id): UserLaborDocumentsState {
    const profile = getLaborProfile(state, id, legacyId);
    const afterUrls = new Set(after.map(file => file.url));
    const removed = before.filter(file => !afterUrls.has(file.url)).map(file => file.url);
    const next = mergeLaborProfiles(profile, {
        ...EMPTY_LABOR_DOCUMENT_PROFILE,
        [section]: after,
        removedUrls: { [section]: removed },
        updatedAt: new Date().toISOString(),
    });
    return { ...state, profiles: { ...state.profiles, [id]: next } };
}
