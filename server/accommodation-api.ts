import { isDeepStrictEqual } from 'node:util';
import { NkerpClient } from './nkerp-sync/nkerpClient.js';
import { credentialStatus, MissingCredentials } from './nkerp-sync/credentials.js';
import { norm, familyNo, joinTarget, personKey } from './nkerp-sync/util.js';
import { checkAccess, dispatch, json, type HandlerDeps } from './nkerp-sync/handlers.js';
import { photoIndex, photoResponse } from './nkerp-photos.js';
import { createPull, explainTour, removalKey, type HiddenStay, type StoredReservation } from './nkerp-pull.js';
import { expiry, guests, localHistory, prune, read, removals, rooms, stayDates, transaction, write } from './accommodation-store.js';
import { normalizeRules } from '../src/services/allocationRules.js';
import { settleRooms, stayRooms } from '../src/services/roomPeriods.js';
import { generateSaifeeBurhani114Rooms, generateBadriRooms, reconcileOfficialSaifeeBurhaniRooms, pruneLegacyBadriRooms, deduplicateRooms } from '../src/services/storage.js';
import type { Room } from '../src/types/index.js';
import { applicantChoice, ApprovalError, approvalClient, approvedList, approvedOpen, approveTour, createApprovalRefresh, openApproved, reapproveApproved,
  records as approvalRecords, reloadChat, saveAccommodation, saveEdit, saveReview, saveRemarks, searchApproved, sendChat, sendForReapproval,
  settings as approvalSettings, snapshot as approvalSnapshot, tourPassengers } from './nkerp-approvals.js';
import { normalizeApprovalSettings } from '../src/services/approvalPlanner.js';
import { recordSlip, SlipError, slips } from './slips.js';
import { refreshReshuffle, ReshuffleError, reshuffleRunning, reshuffleSettings, reshuffleSnapshot, saveReshuffleSettings } from './reshuffle.js';
import { OverrideError, overrides, recordOverrides } from './allocation-overrides.js';
import { createHash } from 'node:crypto';
import { EMPTY_DRAFTS, normalizeRoomDraftSettings, type RoomDrafts, updateDrafts } from '../src/services/roomDrafts.js';
import { todayBaghdad } from '../src/services/approvalPlanner.js';

/** Room drafts for approved Najaf stays arriving soon, refreshed only when their inputs changed. */
function roomDrafts(force = false): RoomDrafts {
  const saved = read<{ plannerRules?: unknown; roomDrafts?: unknown }>('settings', {});
  const settings = normalizeRoomDraftSettings(saved.roomDrafts);
  const rules = normalizeRules(saved.plannerRules);
  const reservations = guests();
  const inventory = rooms();
  const today = todayBaghdad();
  const signature = createHash('sha1').update(JSON.stringify([today, settings, rules, inventory, reservations])).digest('hex');
  const previous = read<RoomDrafts>('room-drafts', EMPTY_DRAFTS);
  if (!force && previous.signature === signature) return previous;
  const next = { ...updateDrafts(previous, { reservations, rooms: inventory, rules, settings, today }), signature };
  write('room-drafts', next);
  return next;
}

interface RecordChange {
  id:string;
  before:Record<string,unknown> | null;
  after:Record<string,unknown> | null;
}
class SaveConflict extends Error {}
class InvalidChanges extends Error {}
function saveChanges(input: unknown) {
  const { collection, changes } = (input ?? {}) as {collection:'rooms'|'reservations'; changes:RecordChange[]};
  if (!['rooms','reservations'].includes(collection) || !Array.isArray(changes) ||
      changes.some(c => !c || typeof c.id !== 'string' || ![c.before,c.after].every(x => x === null || (x && typeof x === 'object' && !Array.isArray(x))))) {
    throw new InvalidChanges('Invalid changes.');
  }
  return transaction(() => {
      const current = new Map<string, StoredReservation|Room>((collection === 'rooms' ? rooms() : guests() as StoredReservation[]).map(r => [r.id,r]));
      const deleted = removals();
      for (const {id,before,after} of changes) {
        const row = current.get(id);
        if (!after) {
          if (!row) continue;
          if (before?.updatedAt && 'updatedAt' in row && before.updatedAt !== row.updatedAt) {
            throw new SaveConflict('A reservation changed before it could be deleted. Reload and try again.');
          }
          current.delete(id);
          if (collection === 'reservations') {
            const stay = row as StoredReservation;
            const until = expiry(stay);
            // Hide only this stay, with the dates NKERP gave it. If NKERP later moves it, it comes back. A stay
            // already gone from NKERP needs no hiding: if NKERP lists it again, it is imported again.
            if (Number.isFinite(until) && !stay.nkerpDeletedAt) deleted[removalKey(stay)] = { until, dates: stay.nkerpDates ?? stayDates(stay),
              its: stay.itsId, name: stay.applicantName, tour: stay.tourRefNo,
              arrival: stay.arrivalDateTime || stay.arrivalDate, departure: stay.departureDateTime || stay.departureDate,
              deletedAt: new Date().toISOString() };
          }
          continue;
        }
        if (!row && before) throw new SaveConflict('A record was removed before it could be saved.');
        if (row && !before && !isDeepStrictEqual(row,after)) throw new SaveConflict('A record with that ID already exists.');
        const existing = row as unknown as Record<string,unknown> | undefined;
        const next = {...row};
        for (const [key,value] of Object.entries(after)) {
          if (['id','localFields','nkerpBaseline','nkerpDates','nkerpDeletedAt','arrivalTravel','departureTravel','createdAt','updatedAt','__proto__','constructor','prototype'].includes(key)) continue;
          if (existing && !isDeepStrictEqual(existing[key] ?? null,before?.[key] ?? null) &&
              !isDeepStrictEqual(existing[key] ?? null,value)) throw new SaveConflict('This record changed. Reload the latest values and retry.');
          Object.assign(next,{[key]:value === null ? undefined : value});
        }
        if (collection === 'reservations') {
          const stay = next as StoredReservation;
          // A page opened before room dates existed sets only the room: that still means the whole stay.
          stay.roomPeriods = settleRooms(row as StoredReservation | undefined, stay).roomPeriods;
          if ('building' in after || 'roomNumber' in after || 'roomPeriods' in after) stay.allocationObservedOnly = false;
          stay.localFields = [...new Set([...(stay.localFields || []), ...Object.keys(after).filter(k=>k !== 'id')])];
          stay.updatedAt = new Date().toISOString();
          stay.createdAt ||= stay.updatedAt;
          if (expiry(stay) <= Date.now()) throw new SaveConflict('This stay has passed the three-day retention window.');
          if (!stay.itsId || !stay.tourRefNo) {
            if (typeof stay.itsId !== 'string' || typeof stay.tourRefNo !== 'string') throw new Error('Invalid reservation identity.');
          }
          delete deleted[removalKey(stay)];
        }
        current.set(id,{...next,id} as StoredReservation|Room);
      }
      const list = [...current.values()];
      const saved = collection === 'rooms' ? deduplicateRooms(list as Room[]) : list;
      write(collection,saved);
      if (collection === 'reservations') write('removed-stays',deleted);
      return saved;
    });
}

export function accommodationApi(onChange: () => void = () => {}) {
  const invalidate = () => {
    write('revision', read('revision', 0) + 1);
    onChange();
  };
  const pull = createPull(invalidate);
  const approvals = createApprovalRefresh();
  const approvalState = () => ({ snapshot: approvalSnapshot(), records: approvalRecords(), settings: approvalSettings(),
    refresh: { ...approvals.status }, approved: { ...approvedList(), open: approvedOpen() } });
  const reshuffleState = () => ({ snapshot: reshuffleSnapshot(), settings: reshuffleSettings(), running: reshuffleRunning() });
  const deps: HandlerDeps = {
    credentials: credentialStatus,
    readHistory: localHistory.read,
    depsFactory: (apply,progress,signal) => ({
      nkerp: new NkerpClient({ allowWrite: apply, signal }),
      readSheet: async () => (guests() as StoredReservation[]).filter(r => !r.allocationObservedOnly).map((r,i) => {
        const [building, room] = joinTarget(stayRooms(r));
        return {
        // A zair without an ITS is matched to NKERP by name.
        row: i+1, its: personKey(r.itsId, r.applicantName), name:r.applicantName, family:familyNo(r.family), ref:norm(r.tourRefNo),
        building, room, arrival:r.arrivalDate || null, arrival_text:r.rawArrivalStr || r.arrivalDate,
        };
      }),
      history: localHistory, progress, signal, concurrency:6,
    }),
  };

  async function tick() {
    if (transaction(() => prune())) invalidate();
    if (process.env.NAJAF_AUTO_PULL !== 'false') {
      // The approval queues refresh every 15 minutes alongside the minute pull.
      await Promise.all([refresh().catch(() => {}),
        approvals.due() ? approvals.refresh().then(invalidate, () => {}) : Promise.resolve()]);
    }
    // After the pull, so drafts follow NKERP's latest dates.
    try { roomDrafts(); } catch { console.error('Room drafts could not be refreshed.'); }
  }

  async function refresh() {
    const result = await pull.pull();
    write('last-pull', pull.status.lastSyncedAt);
    return result;
  }

  async function fetch(req: Request, hosted = false, waitUntil?: HandlerDeps['waitUntil']): Promise<Response> {
    const route = new URL(req.url).pathname;
    const sync = /^\/api\/nkerp-sync\/([a-z-]+)\/?$/.exec(route);
    if (sync) return dispatch(sync[1], req, {...deps,waitUntil});
    if (req.method === 'GET') {
      if (route === '/api/status') return json({
        status:'ok', liveBackend:true, reservationsCount:guests().length, roomsCount:rooms().length,
        revision:read('revision',0), events:!hosted, hiddenStays:read<HiddenStay[]>('hidden-stays',[]).length,
        pull:{ ...pull.status, lastSyncedAt:pull.status.lastSyncedAt ?? read('last-pull',null) },
      });
      if (route === '/api/reservations') return json(guests());
      if (route === '/api/rooms') return json(rooms());
      if (route === '/api/photos') return json(photoIndex());
      const photo = /^\/api\/photos\/([0-9A-Za-z_-]+)$/.exec(route);
      if (photo) return photoResponse(photo[1]);
      if (route === '/api/settings') return json(read('settings',{}));
      if (route === '/api/approvals') return json(approvalState());
      if (route === '/api/reshuffle') return json(reshuffleState());
      if (route === '/api/slips') return json(slips());
      if (route === '/api/allocation-overrides') return json(overrides());
      if (route === '/api/room-drafts') return json(roomDrafts());
      // Stays NKERP still lists that the app hides because they were deleted here.
      if (route === '/api/hidden-stays') return json(read<HiddenStay[]>('hidden-stays',[]));
      if (route === '/api/nkerp/tour') {
        const ref = new URL(req.url).searchParams.get('ref') || '';
        if (!ref.trim()) return json({error:'Add ?ref=<tour reference>.'},400);
        try { return json(await explainTour(ref)); }
        catch (err) { return json({error:err instanceof Error ? err.message : 'NKERP read failed.'}, err instanceof MissingCredentials ? 503 : 502); }
      }
    }
    if (req.method === 'POST') {
      if (route === '/api/nkerp/pull') {
        try { return json(await refresh()); }
        catch (err) { return json({error:pull.status.error}, err instanceof MissingCredentials ? 503 : 502); }
      }
      if (route.startsWith('/api/room-drafts/')) {
        const action = route.slice('/api/room-drafts/'.length);
        const body = await req.json().catch(() => ({})) as { tourRef?: unknown; basis?: unknown; enabled?: unknown; daysAhead?: unknown };
        if (action === 'refresh') return json(roomDrafts(true));
        if (action === 'settings') {
          write('settings', {...read('settings',{}), roomDrafts: normalizeRoomDraftSettings(body)});
          invalidate();
          return json(roomDrafts(true));
        }
        if (action === 'dismiss' || action === 'restore') {
          const ref = String(body.tourRef ?? '').trim().toUpperCase();
          if (!ref) return json({error:'Choose a tour.'},400);
          transaction(() => {
            const drafts = read<RoomDrafts>('room-drafts', EMPTY_DRAFTS);
            const dismissed = {...drafts.dismissed};
            if (action === 'dismiss') dismissed[ref] = String(body.basis ?? drafts.tours[ref]?.basis ?? '');
            else delete dismissed[ref];
            write('room-drafts', {...drafts, dismissed, signature: undefined});
          });
          return json(roomDrafts(true));
        }
        return json({error:'API route unavailable.'},404);
      }
      if (route === '/api/allocation-overrides') {
        try {
          const records = recordOverrides(await req.json().catch(() => null));
          invalidate();
          return json(records);
        } catch (err) {
          if (err instanceof OverrideError) return json({error:err.message},400);
          throw err;
        }
      }
      if (route === '/api/slips') {
        try {
          const record = recordSlip(await req.json().catch(() => null));
          invalidate();
          return json(record);
        } catch (err) {
          if (err instanceof SlipError) return json({error:err.message},400);
          throw err;
        }
      }
      if (route.startsWith('/api/approvals/')) {
        const action = route.slice('/api/approvals/'.length);
        const body = await req.json().catch(() => ({})) as Record<string, any>;
        try {
          if (action === 'refresh') {
            await approvals.refresh();
            invalidate();
            return json(approvalState());
          }
          if (action === 'edit') { saveEdit(body as never); invalidate(); return json(approvalState()); }
          if (action === 'accommodation') { saveAccommodation(body as never); invalidate(); return json(approvalState()); }
          if (action === 'passengers') {
            // The app has no login, so passport details need the access key; without one set they are never sent.
            const passports = !process.env.NKERP_SYNC_ACCESS_KEY?.trim() ? 'no-key' : checkAccess(req) ? 'locked' : 'shown';
            return json({ passports, passengers: await tourPassengers(approvalClient(false, AbortSignal.timeout(60_000)), Number(body.id), passports === 'shown') });
          }
          if (action === 'applicants') {
            return json(await applicantChoice(approvalClient(false, AbortSignal.timeout(60_000)), body as never));
          }
          if (action === 'approved/search') {
            await searchApproved(approvalClient(false, AbortSignal.timeout(110_000)), body as never);
            invalidate();
            return json(approvalState());
          }
          if (action === 'approved/open') {
            await openApproved(approvalClient(false, AbortSignal.timeout(60_000)), body as never);
            invalidate();
            return json(approvalState());
          }
          if (action === 'approved/send-back') {
            if (body.confirm !== true) return json({error:'Confirm sending it for re-approval first.'},400);
            const record = await sendForReapproval(approvalClient(true), body as never);
            invalidate();
            return json({ record, ...approvalState() });
          }
          if (action === 'approved/reapprove') {
            if (body.confirm !== true) return json({error:'Confirm the re-approval first.'},400);
            const record = await reapproveApproved(approvalClient(true), body as never);
            invalidate();
            return json({ record, ...approvalState() });
          }
          if (action === 'review') { saveReview(body as never); invalidate(); return json(approvalState()); }
          if (action === 'remarks') { saveRemarks(body as never); invalidate(); return json(approvalState()); }
          if (action === 'settings') {
            const saved = {...read('settings',{}), approvalSettings: normalizeApprovalSettings(body)};
            write('settings', saved);
            invalidate();
            return json(approvalState());
          }
          if (action === 'chat') {
            if (body.confirm !== true) return json({error:'Confirm the message first.'},400);
            const sent = await sendChat(approvalClient(true), body as never);
            invalidate();
            return json({ ...sent, ...approvalState() });
          }
          if (action === 'chat-read') {
            await reloadChat(approvalClient(false, AbortSignal.timeout(60_000)), Number(body.id));
            invalidate();
            return json(approvalState());
          }
          if (action === 'approve') {
            if (body.confirm !== true) return json({error:'Confirm the approval first.'},400);
            const record = await approveTour(approvalClient(true), body as never);
            invalidate();
            return json({ record, ...approvalState() });
          }
        } catch (err) {
          if (err instanceof ApprovalError) return json({error:err.message}, err.status);
          if (err instanceof MissingCredentials) return json({error:err.message}, 503);
          return json({error: err instanceof Error ? err.message : 'NKERP approval request failed.'}, 502);
        }
        return json({error:'API route unavailable.'},404);
      }
      if (route.startsWith('/api/reshuffle/')) {
        const action = route.slice('/api/reshuffle/'.length);
        const body = await req.json().catch(() => ({})) as Record<string, unknown>;
        try {
          // Read only: NKERP's Approved list, chats and dashboard. Nothing is written to NKERP.
          if (action === 'refresh') {
            if (body.settings) saveReshuffleSettings(body.settings);
            await refreshReshuffle(() => approvalClient(false, AbortSignal.timeout(170_000)), body.settings as { from?: unknown; to?: unknown } ?? {});
            return json(reshuffleState());
          }
          if (action === 'settings') { saveReshuffleSettings(body.settings ?? body); return json(reshuffleState()); }
        } catch (err) {
          if (err instanceof ReshuffleError) return json({error:err.message}, err.status);
          if (err instanceof MissingCredentials) return json({error:err.message}, 503);
          return json({error: err instanceof Error ? `NKERP could not be read: ${err.message}` : 'NKERP could not be read.'}, 502);
        }
        return json({error:'API route unavailable.'},404);
      }
      if (route === '/api/changes') {
        try {
          const output = saveChanges(await req.json());
          invalidate();
          return json(output);
        } catch (err) {
          if (err instanceof InvalidChanges || err instanceof SyntaxError) return json({error:err.message},400);
          if (err instanceof SaveConflict) return json({error:err.message},409);
          console.error('Could not save app changes');
          return json({error:'Changes could not be saved to the app database.'},500);
        }
      }
      if (route === '/api/hidden-stays/restore') {
        const { keys } = await req.json().catch(() => ({})) as { keys?: unknown };
        if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k !== 'string')) return json({error:'Choose the stays to restore.'},400);
        const restored = transaction(() => {
          const deleted = removals();
          const wanted = new Set(keys as string[]);
          let count = 0;
          for (const key of wanted) if (key in deleted) { delete deleted[key]; count++; }
          write('removed-stays', deleted);
          write('hidden-stays', read<HiddenStay[]>('hidden-stays',[]).filter(h => !wanted.has(h.key)));
          return count;
        });
        invalidate();
        // The next pull adds them back; start one now rather than waiting for the minute timer.
        const pulling = refresh().catch(() => {});
        if (waitUntil) waitUntil(pulling); else await pulling;
        return json({restored});
      }
      if (route === '/api/rooms/reset') {
        const fresh = reconcileOfficialSaifeeBurhaniRooms(pruneLegacyBadriRooms(deduplicateRooms([
          ...generateSaifeeBurhani114Rooms(), ...generateBadriRooms(),
        ])));
        write('rooms',fresh);
        invalidate();
        return json({rooms:fresh});
      }
      if (route === '/api/settings') {
        const { categories, adminPin, plannerRules } = await req.json() as {categories?:unknown[]; adminPin?:string; plannerRules?:unknown};
        const saved = {...read('settings',{}),
          ...(Array.isArray(categories) ? {categories:categories.filter(c=>typeof c==='string')} : {}),
          ...(typeof adminPin === 'string' && adminPin.length >= 4 ? {adminPin} : {}),
          // AI Planner rules and chat-box instructions, shared by everyone using the app.
          ...(plannerRules && typeof plannerRules === 'object' && JSON.stringify(plannerRules).length < 100_000 ? {plannerRules:normalizeRules(plannerRules)} : {}),
        };
        write('settings',saved);
        invalidate();
        return json({success:true,config:saved});
      }
    }
    return json({error:'API route unavailable.'},404);
  }
  return { fetch, tick };
}
