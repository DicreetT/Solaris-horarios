// Field-level versions keep a review or a stale tab from replacing another
// person's notes, table rows, or physical/Zoho counts.
type RecordValue = Record<string, any>;
const object = (value: any): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);
const time = (value: any) => Date.parse(String(value || '')) || 0;
const meta = new Set(['_fieldVersions', '_fieldVersionBase', 'updatedAt', 'updatedBy', 'savedAt', 'savedBy']);
const key = (path: string[]) => JSON.stringify(path);
const keyed = (value: any) => Array.isArray(value) && value.every((row) => object(row) && typeof row.id === 'string');

function version(report: RecordValue, path: string[]) {
  let explicit = 0;
  for (let length = path.length; length > 0; length--) {
    explicit = Math.max(explicit, time(report._fieldVersions?.[key(path.slice(0, length))]));
  }
  return explicit || time(report._fieldVersionBase || report.updatedAt || report.createdAt);
}

function subtreeVersion(report: RecordValue, path: string[]) {
  const prefix = key(path).slice(0, -1) + ',';
  return Object.entries(report._fieldVersions || {}).reduce((latest, [field, stamp]) => (
    field.startsWith(prefix) ? Math.max(latest, time(stamp)) : latest
  ), version(report, path));
}

function stampReport<T extends RecordValue>(previous: RecordValue | undefined, next: T) {
  const previousVersion = Object.values(previous?._fieldVersions || {}).reduce<number>((latest, value) => Math.max(latest, time(value)), time(previous?.updatedAt));
  const stamp = new Date(Math.max(time(next.updatedAt) || Date.now(), previousVersion + 1)).toISOString();
  const versions = { ...(next._fieldVersions || {}), ...(previous?._fieldVersions || {}) };
  const visit = (before: any, after: any, path: string[]) => {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (keyed(before) && keyed(after)) {
      const a = new Map(before.map((row: any) => [row.id, row]));
      const b = new Map(after.map((row: any) => [row.id, row]));
      new Set([...a.keys(), ...b.keys()]).forEach((id: string) => visit(a.get(id), b.get(id), [...path, id]));
    } else if (object(before) && object(after)) {
      new Set([...Object.keys(before), ...Object.keys(after)]).forEach((field) => {
        if (path.length || !meta.has(field)) visit(before[field], after[field], [...path, field]);
      });
    } else {
      versions[key(path)] = stamp;
    }
  };
  visit(previous || {}, next, []);
  return { ...next, _fieldVersionBase: previous?._fieldVersionBase || previous?.updatedAt || previous?.createdAt || stamp, _fieldVersions: versions };
}

export function stampInventoryDailyChanges<T extends { reports: any[] }>(previous: T, next: T): T {
  return { ...next, reports: next.reports.map((report) => {
    const before = previous.reports.find((item) => item.id === report.id);
    return before === report ? report : stampReport(before, report);
  }) };
}

function mergeReport(remote: RecordValue, local: RecordValue): RecordValue {
  const baseline = Math.min(version(remote, []), version(local, []));
  const versions: Record<string, string> = { ...(remote._fieldVersions || {}) };
  Object.entries(local._fieldVersions || {}).forEach(([path, stamp]) => {
    if (time(stamp) >= time(versions[path])) versions[path] = String(stamp);
  });
  const visit = (a: any, b: any, path: string[]): any => {
    if (a === undefined || b === undefined) {
      if (a === undefined && b === undefined) return undefined;
      const absent = a === undefined ? remote : local;
      const present = a === undefined ? local : remote;
      // Absence is only a deletion if an explicit edit recorded it.
      const deletion = absent._fieldVersions?.[key(path)];
      return deletion && time(deletion) >= subtreeVersion(present, path) ? undefined : (a === undefined ? b : a);
    }
    if (keyed(a) && keyed(b)) {
      const left = new Map(a.map((row: any) => [row.id, row]));
      const right = new Map(b.map((row: any) => [row.id, row]));
      return Array.from(new Set([...left.keys(), ...right.keys()]))
        .map((id: string) => visit(left.get(id), right.get(id), [...path, id]))
        .filter((row) => row !== undefined);
    }
    if (object(a) && object(b)) {
      const result: RecordValue = {};
      new Set([...Object.keys(a), ...Object.keys(b)]).forEach((field) => {
        if (!path.length && meta.has(field)) return;
        const value = visit(a[field], b[field], [...path, field]);
        if (value !== undefined) result[field] = value;
      });
      return result;
    }
    const left = version(remote, path);
    const right = version(local, path);
    const chosen = right > left || (right === left && JSON.stringify(b) >= JSON.stringify(a)) ? local : remote;
    if (version(chosen, path) > baseline) versions[key(path)] = new Date(version(chosen, path)).toISOString();
    return chosen === local ? b : a;
  };
  const newest = time(local.updatedAt) >= time(remote.updatedAt) ? local : remote;
  const saved = time(local.savedAt) >= time(remote.savedAt) ? local : remote;
  const result = visit(remote, local, []);
  return { ...result, updatedAt: newest.updatedAt, updatedBy: newest.updatedBy, savedAt: saved.savedAt, savedBy: saved.savedBy,
    _fieldVersionBase: new Date(baseline).toISOString(), _fieldVersions: versions };
}

// The dossier also uses keyed rows and field versions, without grouping by day.
export { stampReport as stampInventoryFields, mergeReport as mergeInventoryFields };

export function mergeInventoryDailyStates(remoteValue: any, localValue: any): any {
  const remote = remoteValue || {};
  const local = localValue || {};
  const deletedReportIds = [...new Set([...(remote.deletedReportIds || []), ...(local.deletedReportIds || [])])];
  const deletedEventIds = [...new Set([...(remote.deletedEventIds || []), ...(local.deletedEventIds || [])])];
  const reports = new Map<string, RecordValue>();
  [...(remote.reports || []), ...(local.reports || [])].forEach((report) => {
    if (!report.dateKey || deletedReportIds.includes(report.id) || (report.eventId && deletedEventIds.includes(report.eventId))) return;
    const previous = reports.get(report.dateKey);
    reports.set(report.dateKey, previous ? mergeReport(previous, report) : report);
  });
  return { ...remote, ...local, deletedReportIds, deletedEventIds, reports: [...reports.values()].sort((a, b) => b.dateKey.localeCompare(a.dateKey)) };
}
