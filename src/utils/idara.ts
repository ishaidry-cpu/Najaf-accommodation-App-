import type { Reservation } from '../types';

type Marked = Pick<Reservation, 'idara' | 'isSpecialGuest' | 'specialRemarks'>;

// Worked out from the Idara each time and never saved, so the star and remark follow it when it is added, changed or cleared.
export const idaraRemark = (r: Pick<Reservation, 'idara'>) => {
  const idara = r.idara?.trim();
  return idara ? `Belongs to ${idara} – Allocate in Burhani.` : '';
};

/** Starred by an admin, or because they belong to an Idara. */
export const isStarred = (r: Marked) => Boolean(r.isSpecialGuest || idaraRemark(r));

/** The Idara remark, then what an admin wrote. */
export const starRemarks = (r: Marked) => [idaraRemark(r), r.specialRemarks?.trim()].filter(Boolean).join(' ');
