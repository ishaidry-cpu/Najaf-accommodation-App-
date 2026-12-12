/**
 * Works out a reshuffle plan off the page's main thread, so the Reshuffle tab stays responsive while HiGHS solves.
 * The page posts `{ id, snapshot, settings }` and gets back `{ id, report }` or `{ id, error }`.
 */
import highsLoader from 'highs';
import wasmUrl from 'highs/runtime?url';
import { planReshuffle, type ReshuffleSettings, type ReshuffleSnapshot } from './reshuffle';

let highs: ReturnType<typeof highsLoader> | null = null;
const load = () => (highs ??= highsLoader({ locateFile: () => wasmUrl }));

self.onmessage = async (e: MessageEvent<{ id: number; snapshot: ReshuffleSnapshot; settings: ReshuffleSettings }>) => {
  const { id, snapshot, settings } = e.data;
  try {
    const solver = await load();
    self.postMessage({ id, report: planReshuffle(snapshot, settings, solver as never) });
  } catch (err) {
    highs = null;
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
