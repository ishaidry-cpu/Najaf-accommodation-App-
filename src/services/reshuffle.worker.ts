/**
 * Works out a reshuffle plan off the page's main thread, so the Reshuffle tab stays responsive while HiGHS solves.
 * The page posts `{ id, snapshot, settings }` and gets back `{ id, report }` or `{ id, error }`. With `{ id, whatIf }` it
 * works out the other ways to arrange a What-If approval plan instead.
 */
import highsLoader from 'highs';
import wasmUrl from 'highs/runtime?url';
import type { ApprovalPlan, ApprovalSnapshot } from './approvalPlanner';
import { whatIfArrangements, type WhatIfItem } from './approvalWhatIf';
import { planReshuffle, type ReshuffleSettings, type ReshuffleSnapshot } from './reshuffle';

let highs: ReturnType<typeof highsLoader> | null = null;
const load = () => (highs ??= highsLoader({ locateFile: () => wasmUrl }));

type Request = { id: number } & ({ whatIf: { snapshot: ApprovalSnapshot; proposal: ApprovalPlan; items: WhatIfItem[] } }
  | { whatIf?: undefined; snapshot: ReshuffleSnapshot; settings: ReshuffleSettings });

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, whatIf } = e.data;
  try {
    const solver = await load();
    self.postMessage({ id, report: whatIf ? whatIfArrangements(whatIf.snapshot, whatIf.proposal, whatIf.items, solver as never)
      : planReshuffle(e.data.snapshot, e.data.settings, solver as never) });
  } catch (err) {
    highs = null;
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
