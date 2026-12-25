import type { Reservation } from '../types';

/** Where an entry comes from: listed in NKERP, deleted from NKERP since, or made in this portal. */
export type EntryOrigin = 'nkerp' | 'deleted' | 'manual';
export const entryOrigin = (r: Pick<Reservation, 'nkerpBaseline' | 'nkerpDeletedAt'>): EntryOrigin =>
  !r.nkerpBaseline ? 'manual' : r.nkerpDeletedAt ? 'deleted' : 'nkerp';

const MARKS: Record<EntryOrigin, { tint: string; title?: string }> = {
  nkerp: { tint: '' },
  deleted: { tint: 'bg-entry-deleted', title: 'Deleted from NKERP. It stays here until you delete it.' },
  manual: { tint: 'bg-entry-manual', title: 'Made in this portal, not in NKERP.' },
};
/** The background and hover text that identify an entry's origin. Identification only: it changes nothing else. */
export const entryMark = (r: Parameters<typeof entryOrigin>[0]) => MARKS[entryOrigin(r)];
