import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobStatus, SSEEvent } from '@arcadeforge/contracts';
import { api, problem } from './api.js';
import { CrewFilm } from './crew-film.js';
import { crewTimeline } from './crew-state.js';

export function CrewDialog({ jobId, status, close }: { jobId: string; status: JobStatus; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [events, setEvents] = useState<SSEEvent[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const openedAt = useRef(Date.now());
  const running = status === 'pending' || status === 'running';

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let stream: EventSource | undefined;
    const controller = new AbortController();
    let cursor = 0;
    const add = (batch: SSEEvent[]) => {
      if (controller.signal.aborted) return;
      const incoming = batch.filter(item => item.jobId === jobId && Number.isSafeInteger(item.seq) && item.seq > cursor);
      if (!incoming.length) return;
      cursor = incoming[incoming.length - 1].seq;
      setEvents(previous => [...previous.filter(item => item.seq < incoming[0].seq), ...incoming]);
    };
    async function load() {
      setError('');
      setLoading(true);
      while (!controller.signal.aborted) {
        const result = await api<{ events: SSEEvent[] }>(`/jobs/${jobId}/events?afterSeq=${cursor}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const previous = cursor;
        add(result.events);
        if (result.events.length < 100 || previous === cursor) break;
      }
      setLoading(false);
      if (!running || controller.signal.aborted) return;
      stream = new EventSource(`/api/jobs/${jobId}/stream?afterSeq=${cursor}`);
      stream.addEventListener('agent_event', event => {
        try {
          const item = JSON.parse(event.data) as SSEEvent;
          add([item]);
          if (item.jobId === jobId && ['job_succeeded', 'job_failed', 'job_canceled'].includes(item.kind)) stream?.close();
        } catch { /* Ignore malformed messages. */ }
      });
      stream.onopen = () => { if (!controller.signal.aborted) setError(''); };
      stream.onerror = () => { if (!controller.signal.aborted) setError('正在重新连接协作记录…'); };
    }
    void load().catch(failure => {
      if (controller.signal.aborted) return;
      setError(problem(failure));
      setLoading(false);
    });
    return () => { controller.abort(); stream?.close(); };
  }, [jobId, running, retry]);

  const timeline = useMemo(() => crewTimeline(events, status, openedAt.current), [events, status]);
  const current = timeline.frames.at(-1)!.current;

  return <dialog ref={dialog} className="crew-dialog" aria-labelledby="crew-heading" onClose={close}>
    <header className="crew-header">
      <div><h2 id="crew-heading">创作现场</h2><p>跟随创意，看游戏一步步成形</p></div>
      <button type="button" className="button subtle" onClick={() => dialog.current?.close()}>关闭</button>
    </header>
    {loading && !events.length ? <p className="crew-empty crew-loading">正在读取协作记录…</p>
      : <CrewFilm key={jobId} jobId={jobId} events={events} timeline={timeline} connection={error} />}
    {error && !events.length && <p className="crew-empty crew-loading">{error}
      <button type="button" className="button text-button" onClick={() => setRetry(value => value + 1)}>重试</button></p>}
    <span className="sr-only" role="status">{current.headline}</span>
  </dialog>;
}
