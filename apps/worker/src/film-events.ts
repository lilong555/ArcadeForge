import type { SSEEvent } from '@arcadeforge/contracts';

export function filmEvents(events: SSEEvent[]) {
  // Collapse consecutive tool chatter per actor, retaining transitions, failures and
  // the final source cursor. The full original log remains available in details.
  const selected: SSEEvent[] = [], pending = new Map<string, SSEEvent>();
  const flush = () => { selected.push(...[...pending.values()].sort((a, b) => Number(a.seq) - Number(b.seq))); pending.clear(); };
  for (const event of events) {
    if (event.kind === 'tool_completed' && event.payload?.code === 'ok') pending.set(String(event.payload.agentId ?? event.payload.role), event);
    else if (['job_accepted', 'job_succeeded', 'job_failed', 'job_canceled', 'crew_spawned', 'crew_handoff', 'agent_started',
      'agent_finished', 'stage_started', 'verification_passed', 'verification_failed', 'tool_completed'].includes(event.kind)) {
      flush(); selected.push(event);
    }
  }
  flush();
  if (events.length && selected.at(-1)?.seq !== events.at(-1)!.seq) selected.push(events.at(-1)!);
  const batch = selected.length > 24 ? [...selected.slice(0, 2), ...selected.slice(-22)] : selected;
  return batch.map(event => ({ seq: Number(event.seq), kind: event.kind, stage: event.stage, summary: event.summary?.slice(0, 90),
    payload: Object.fromEntries(Object.entries(event.payload ?? {}).filter(([key]) =>
      ['id', 'name', 'role', 'agentId', 'capability', 'mission', 'acceptance', 'inputsFrom', 'from', 'to', 'artifact', 'detail', 'status', 'code', 'path', 'passed'].includes(key))
      .map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 180) : value])) }));
}
