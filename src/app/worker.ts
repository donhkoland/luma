/** Runs jobs.ts off the interface thread. */
import { runJob, type WorkerJob } from './jobs.ts';
self.onmessage = (e: MessageEvent<WorkerJob>) => { const { n } = e.data; try { const [r, t] = runJob(e.data); (self as any).postMessage({ n, r }, t); } catch (err) { (self as any).postMessage({ n, error: (err as Error).message }); } };
