import type { ApprovalPlan, ApprovalSnapshot } from './approvalPlanner';
import type { Arrangement, WhatIfItem } from './approvalWhatIf';
import type { ReshuffleReport, ReshuffleSettings, ReshuffleSnapshot } from './reshuffle';

export class PlanStopped extends Error {
  constructor() { super('Stopped'); }
}

/**
 * Plans a reshuffle, or arranges a What-If approval plan, in a Web Worker (reshuffle.worker.ts), so the page stays responsive while the solver runs.
 * One plan at a time: a new plan, or `stop()`, ends the one running. The worker is kept between plans, so the solver
 * loads once.
 */
export function reshufflePlanner() {
  let worker: Worker | null = null;
  let pending: { id: number; resolve: (r: any) => void; reject: (e: Error) => void } | null = null;
  let next = 0;
  const fail = (e: Error) => { const p = pending; pending = null; p?.reject(e); };
  const stop = () => {
    worker?.terminate();
    worker = null;
    fail(new PlanStopped());
  };
  const start = () => {
    const w = new Worker(new URL('./reshuffle.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; report?: unknown; error?: string }>) => {
      if (!pending || e.data.id !== pending.id) return;
      const p = pending;
      pending = null;
      if (e.data.report) p.resolve(e.data.report);
      else p.reject(new Error(e.data.error || 'The plan could not be worked out.'));
    };
    w.onerror = e => {
      w.terminate();
      if (worker === w) worker = null;
      fail(new Error(e.message || 'The planner could not start.'));
    };
    return w;
  };
  const send = <T>(request: object) => new Promise<T>((resolve, reject) => {
    if (pending) stop();
    worker ??= start();
    const id = ++next;
    pending = { id, resolve, reject };
    worker.postMessage({ id, ...request });
  });
  const plan = (snapshot: ReshuffleSnapshot, settings: ReshuffleSettings) => send<ReshuffleReport>({ snapshot, settings });
  const arrange = (snapshot: ApprovalSnapshot, proposal: ApprovalPlan, items: WhatIfItem[]) => send<Arrangement[]>({ whatIf: { snapshot, proposal, items } });
  return { plan, arrange, stop };
}
