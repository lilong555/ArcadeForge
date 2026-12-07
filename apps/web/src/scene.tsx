import { useEffect, useRef, useState } from 'react';
import { limits, manifestSchema, runtimeMessageSchema } from '@arcadeforge/contracts';
import type { PlayAccess, PlayEvent, PlayEventType, PreviewAccess } from '@arcadeforge/contracts';

interface Trace { type: PlayEventType; elapsed: number; details: string }
interface Stage { url?: string; phase: 'manifest' | 'files' | 'initializing' | 'ready' | 'failed'; aspect?: string; error?: string }
const stateLabel = { manifest: '读取版本信息', files: '加载游戏文件', initializing: '初始化舞台', ready: '可玩', failed: '加载失败' };
const eventLabel: Record<PlayEventType, string> = { load_started: '开始加载', ready: '首帧就绪', load_failed: '加载失败',
  runtime_error: '游戏异常', score: '分数', game_over: '结算', exit: '退出' };

type Access = PlayAccess | PreviewAccess;
type Telemetry = (type: PlayEventType, elapsed: number, payload?: PlayEvent['payload']) => void;

export function Scene({ access, gameId }: { access: Access; gameId: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [restart, setRestart] = useState(0);
  const [stage, setStage] = useState<Stage>({ phase: 'manifest' });
  const [score, setScore] = useState<number>();
  const [result, setResult] = useState<'win' | 'lose'>();
  const [firstFrame, setFirstFrame] = useState<number>();
  const [events, setEvents] = useState<Trace[]>([]);
  const session = 'playSessionId' in access ? access : null;
  const telemetry = useRef<{ sessionId: string; seq: number; pending: PlayEvent[]; busy: boolean }>({ sessionId: '', seq: 0, pending: [], busy: false });
  if (session && telemetry.current.sessionId !== session.playSessionId) {
    telemetry.current = { sessionId: session.playSessionId, seq: 0, pending: [], busy: false };
  }

  useEffect(() => {
    let disposed = false;
    let ready = false;
    let scoreTime = -Infinity;
    let failed = false;
    const started = performance.now();
    const loadId = crypto.randomUUID();
    const controller = new AbortController();
    const finish = telemetry.current;
    const elapsed = () => Math.round(performance.now() - started);
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function flush(keepalive = false) {
      if (!session || (finish.busy && !keepalive) || !finish.pending.length) return;
      finish.busy = true;
      const batch = finish.pending.slice(0, 20);
      try {
        const response = await fetch(`/api/play-sessions/${session.playSessionId}/events`, { method: 'POST', keepalive,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.clientToken}` }, body: JSON.stringify(batch),
          signal: AbortSignal.timeout(6000),
        });
        if (response.ok) {
          const ids = new Set(batch.map(item => item.seq));
          finish.pending = finish.pending.filter(item => !ids.has(item.seq));
        }
      } catch { /* The next flush retries the same sequence numbers. */ }
      finally { finish.busy = false; }
    }

    const track: Telemetry = (type, time, payload = {}) => {
      const details = Object.values(payload).filter(value => ['string', 'number'].includes(typeof value)).join(' · ');
      if (!disposed) setEvents(previous => [...previous.slice(-29), { type, elapsed: time, details }]);
      if (session && (finish.pending.length < 160 || type !== 'score')) {
        finish.pending.push({ seq: ++finish.seq, eventType: type, elapsedMs: time, payload });
        void flush(type === 'exit');
      }
    };

    function failure(code: string, message: string, runtime = false) {
      if (disposed || failed) return;
      failed = true;
      clearTimeout(timer);
      track(runtime ? 'runtime_error' : 'load_failed', elapsed(), { code });
      setStage(previous => ({ ...previous, url: undefined, phase: 'failed', error: message }));
    }

    const onMessage = (event: MessageEvent) => {
      if (disposed || failed || !frame.current || event.source !== frame.current.contentWindow || event.origin !== 'null') return;
      const parsed = runtimeMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.loadId !== loadId || message.gameId !== gameId || message.versionId !== access.versionId) return;
      if (message.type === 'READY' && !ready) {
        ready = true;
        clearTimeout(timer);
        const duration = elapsed();
        setFirstFrame(duration);
        setStage(previous => ({ ...previous, phase: 'ready' }));
        track('ready', duration);
      }
      if (message.type === 'SCORE' && ready && performance.now() - scoreTime > 125) {
        scoreTime = performance.now();
        setScore(message.payload.score);
        track('score', elapsed(), message.payload);
      }
      if (message.type === 'GAME_OVER') {
        setResult(message.payload.outcome);
        if (message.payload.score !== undefined) setScore(message.payload.score);
        track('game_over', elapsed(), message.payload);
      }
      if (message.type === 'ERROR') failure(message.payload.code, message.payload.message, ready);
    };

    async function load() {
      setStage({ phase: 'manifest' });
      setScore(undefined);
      setResult(undefined);
      setFirstFrame(undefined);
      setEvents([]);
      track('load_started', 0);
      let step = 'manifest';
      try {
        const address = new URL(access.manifestUrl);
        const entry = new URL(access.runtimeUrl);
        if (!['http:', 'https:'].includes(address.protocol) || entry.href !== new URL('index.html', address).href) throw new Error('游戏入口与清单地址不一致');
        const options = { credentials: 'omit' as const, mode: 'cors' as const, redirect: 'error' as const,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        };
        const response = await fetch(address, options);
        if (!response.ok) throw new Error(`版本清单加载失败（${response.status}）`);
        const contents = await response.arrayBuffer();
        if (contents.byteLength > limits.manifestBytes) throw new Error('版本清单过大');
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', contents));
        if ([...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('') !== access.manifestSha256) throw new Error('版本清单摘要校验失败');
        const manifest = manifestSchema.parse(JSON.parse(new TextDecoder().decode(contents)));
        if (manifest.gameId !== gameId || manifest.versionId !== access.versionId) throw new Error('版本清单与所选游戏不匹配');
        if (disposed) return;
        const aspect = `${manifest.viewport.width} / ${manifest.viewport.height}`;
        step = 'resources';
        setStage({ phase: 'files', aspect });
        const resources = ['game.js', ...manifest.assets.map(asset => asset.path)];
        await Promise.all(resources.map(async path => {
          const resource = await fetch(new URL(path, address), options);
          if (!resource.ok) throw new Error(`游戏文件加载失败（${path}）`);
          await resource.arrayBuffer();
        }));
        if (disposed) return;
        entry.hash = new URLSearchParams({ loadId, host: location.origin }).toString();
        setStage({ phase: 'initializing', aspect, url: entry.href });
        timer = setTimeout(() => failure('ready_timeout', '游戏初始化超时，请重试'), 8000);
      } catch (error) {
        if (!disposed) failure(`${step}_failed`, error instanceof Error ? error.message : '无法加载游戏');
      }
    }

    let exited = false;
    const onExit = () => {
      if (exited) return;
      exited = true;
      track('exit', elapsed());
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', onExit);
    const flushTimer = setInterval(() => { void flush(); }, 1000);
    void load();
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(flushTimer);
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      window.removeEventListener('pagehide', onExit);
      onExit();
    };
  }, [access, gameId, restart, session]);

  return <div className="stage-block">
    <div className="stage" style={{ aspectRatio: stage.aspect ?? '8 / 5' }}>
      {stage.url && <iframe key={stage.url} ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer" title="游戏舞台" src={stage.url} />}
      {stage.phase !== 'ready' && <div className="stage-status" role="status">
        <span className={`status-light ${stage.phase === 'failed' ? 'failed' : ''}`} />
        <strong>{stateLabel[stage.phase]}</strong>{stage.error && <span>{stage.error}</span>}
        {stage.phase === 'failed' && <button className="button primary" onClick={() => setRestart(value => value + 1)}>重试</button>}
      </div>}
    </div>
    <div className="stage-toolbar">
      <span>{result ? result === 'win' ? '挑战成功' : '挑战结束' : stateLabel[stage.phase]}{score !== undefined && ` · 分数 ${score}`}</span>
      <div className="actions"><button className="button subtle" disabled={stage.phase !== 'ready'} onClick={() => frame.current?.focus()}>聚焦舞台</button>
        <button className="button subtle" onClick={() => setRestart(value => value + 1)}>重新开始</button></div>
    </div>
    <details className="diagnostics">
      <summary>运行诊断</summary>
      <dl><dt>版本</dt><dd><code>{access.versionId}</code></dd><dt>首帧</dt><dd>{firstFrame === undefined ? '等待首帧' : `${firstFrame} ms`}</dd>
        {session && <><dt>远端清单</dt><dd><a href={session.manifestUrl} target="_blank" rel="noreferrer">查看 manifest.json</a></dd></>}
      </dl>
      <ol>{events.map((event, index) => <li key={index}><code>{event.elapsed} ms</code> {eventLabel[event.type]}{event.details && ` · ${event.details}`}</li>)}</ol>
    </details>
  </div>;
}
