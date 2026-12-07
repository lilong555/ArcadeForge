import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { CreateJobRequest, CreateJobResponse, GameSpec, PreviewAccess, SSEEvent } from '@arcadeforge/contracts';
import { api, post, problem } from './api.js';
import type { Game } from './api.js';
import { Scene } from './scene.js';

interface Attachment { assetId: string; usage: string; kind: 'image' | 'document'; originalName: string }
interface Version { id: string; versionNo: number; status: 'ready' | 'building' | 'failed'; baseVersionId: string | null; gameSpec: GameSpec | null; provenanceKind: string }
interface Job extends CreateJobResponse { stage: string | null; modelCalls: number; repairCount: number; cancelRequested: boolean; errorSummary: string | null }
interface Chat { id: string; role: 'user' | 'assistant'; text: string; attachments: Attachment[]; jobId: string; versionId: string }
const jobText = { pending: '等待执行', running: '生成中', succeeded: '草稿就绪', failed: '生成失败', canceled: '已取消' };
const stageText: Record<string, string> = { ingesting: '读取输入', planning: '玩法规划', building: '编写游戏', static_check: '检查源码',
  browser_check: '浏览器验证', visual_review: '视觉检查', repairing: '修复候选', uploading: '上传游戏', finalizing: '提交草稿' };
const active = (job?: Job) => job?.status === 'pending' || job?.status === 'running';
const terminal = (event: SSEEvent) => ['job_succeeded', 'job_failed', 'job_canceled'].includes(event.kind);

async function upload(file: File, usage: string) {
  const form = new FormData();
  form.set('usage', usage);
  form.set('file', file);
  return api<Attachment>('/assets', { method: 'POST', body: form });
}

function CreateHistory({ jobs }: { jobs: Job[] }) {
  if (!jobs.length) return null;
  return <details className="history"><summary>任务历史</summary><ul>{jobs.map(job => <li key={job.jobId}>
    <Link to={`/create/${job.gameId}?job=${job.jobId}`}>{jobText[job.status]} · {job.stage ? stageText[job.stage] : '对话创作'}</Link>
  </li>)}</ul></details>;
}

function EventTrail({ job, events, reconnecting, cancel, retry }: { job: Job; events: SSEEvent[]; reconnecting: boolean; cancel: () => void; retry: () => void }) {
  return <details className="trail" open><summary>{job.cancelRequested && active(job) ? '正在取消' : jobText[job.status]}{job.stage && ` · ${stageText[job.stage]}`}</summary>
    {reconnecting && <p role="status">正在重连实时进度</p>}
    {job.errorSummary && <p role="alert" className="error-inline">{job.errorSummary}</p>}
    <div className="timeline-meta"><span>模型请求 {job.modelCalls}</span><span>修复 {job.repairCount}</span>
      {active(job) && <button className="button subtle" disabled={job.cancelRequested} onClick={cancel}>取消任务</button>}
      {['failed', 'canceled'].includes(job.status) && <button className="button subtle" onClick={retry}>重试任务</button>}
    </div>
    <ul className="timeline">{events.map(event => {
      const first = event.payload?.firstEvidenceId;
      const after = event.payload?.afterEvidenceId;
      const diagnostic = event.payload?.errors;
      return <li key={event.seq}><span className="timeline-dot" aria-hidden="true"/><div><span>{event.summary}</span>
        {typeof event.payload?.path === 'string' && <code>{event.payload.path}</code>}
        {Array.isArray(diagnostic) && diagnostic.length > 0 && <details><summary>检查详情</summary><ul>{diagnostic.slice(0, 6).map((item, index) => <li key={index}>{String(item?.message ?? '')}</li>)}</ul></details>}
        {(typeof first === 'string' || typeof after === 'string') && <div className="evidence-frames">
          {[['首帧', first], ['操作后', after]].filter((entry): entry is [string, string] => typeof entry[1] === 'string').map(([label, id]) => <figure key={id}>
            <img src={`/api/jobs/${job.jobId}/evidence/${id}`} alt={`${label}验证截图`} loading="lazy"/><figcaption>{label}</figcaption></figure>)}
        </div>}
      </div></li>;
    })}</ul>
  </details>;
}

export function CreateWorkspace() {
  const { gameId } = useParams();
  const [query] = useSearchParams();
  const requestedJob = query.get('job');
  const navigate = useNavigate();
  const [game, setGame] = useState<Game>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [messages, setMessages] = useState<Chat[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [selected, setSelected] = useState('');
  const [job, setJob] = useState<Job>();
  const [events, setEvents] = useState<SSEEvent[]>([]);
  const [reconnecting, setReconnecting] = useState(false);
  const [preview, setPreview] = useState<{ versionId: string; access: PreviewAccess }>();
  const [previewError, setPreviewError] = useState('');
  const [previewReload, setPreviewReload] = useState(0);
  const [createEnabled, setCreateEnabled] = useState<boolean>();
  const [message, setMessage] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [usage, setUsage] = useState('参考素材');
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [publication, setPublication] = useState(false);
  const [published, setPublished] = useState('');
  const lastRequest = useRef<{ text: string; id: string } | undefined>(undefined);
  const loadGeneration = useRef(0);
  const ready = versions.find(item => item.id === selected && item.status === 'ready');

  const refresh = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const route = gameId ? `/jobs?gameId=${gameId}` : '/jobs';
    try {
      const latest = await api<{ jobs: Job[] }>(route);
      if (generation !== loadGeneration.current) return;
      setJobs(latest.jobs);
      setJob(gameId ? latest.jobs.find(item => item.jobId === requestedJob) ?? latest.jobs[0] : undefined);
      if (!gameId) return;
      const [info, chat, history] = await Promise.all([api<Game>(`/games/${gameId}`), api<{ messages: Chat[] }>(`/games/${gameId}/chat`),
        api<{ versions: Version[] }>(`/games/${gameId}/versions`)]);
      if (generation !== loadGeneration.current) return;
      setGame(info);
      setMessages(chat.messages);
      setVersions(history.versions);
      setSelected(value => history.versions.some(item => item.id === value && item.status === 'ready') ? value
        : history.versions.find(item => item.status === 'ready')?.id ?? '');
    } catch (error) { if (generation === loadGeneration.current) setError(problem(error)); }
  }, [gameId, requestedJob]);

  useEffect(() => {
    setGame(undefined); setMessages([]); setVersions([]); setSelected(''); setJob(undefined); setPublished('');
    setPublication(false); setAttachments([]); setError('');
    void refresh();
    return () => { loadGeneration.current++; };
  }, [refresh]);
  useEffect(() => {
    let current = true;
    void api<{ createEnabled: boolean }>('/config').then(data => { if (current) setCreateEnabled(data.createEnabled); }).catch(error => { if (current) setError(problem(error)); });
    return () => { current = false; };
  }, []);

  const currentJobId = job?.jobId;
  const running = active(job);
  useEffect(() => {
    setEvents([]);
    setReconnecting(false);
    if (!currentJobId) return;
    let disposed = false;
    let stream: EventSource | undefined;
    let cursor = 0;
    function add(incoming: SSEEvent[]) {
      if (disposed || !incoming.length) return;
      cursor = Math.max(cursor, incoming.at(-1)!.seq);
      setEvents(previous => {
        const bySeq = new Map(previous.map(event => [event.seq, event]));
        for (const event of incoming) bySeq.set(event.seq, event);
        return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
      });
    }
    async function start() {
      while (!disposed) {
        const snapshot = await api<{ events: SSEEvent[]; nextAfterSeq: number }>(`/jobs/${currentJobId}/events?afterSeq=${cursor}`);
        add(snapshot.events);
        if (running && snapshot.events.some(terminal)) {
          void refresh();
          return;
        }
        if (snapshot.events.length < 100) break;
      }
      if (disposed || !running) return;
      stream = new EventSource(`/api/jobs/${currentJobId}/stream?afterSeq=${cursor}`);
      stream.addEventListener('agent_event', event => {
        if (disposed) return;
        const item = JSON.parse(event.data) as SSEEvent;
        if (item.jobId !== currentJobId || !Number.isSafeInteger(item.seq)) return;
        add([item]);
        if (terminal(item)) {
          stream?.close();
          if (item.kind === 'job_succeeded' && typeof item.payload?.versionId === 'string') setSelected(item.payload.versionId);
          void refresh();
        } else {
          void api<Job>(`/jobs/${currentJobId}`).then(snapshot => { if (!disposed && active(snapshot)) setJob(snapshot); }).catch(() => undefined);
        }
      });
      stream.onopen = () => { if (!disposed) setReconnecting(false); };
      stream.onerror = () => { if (!disposed) setReconnecting(true); };
    }
    void start().catch(error => { if (!disposed) setError(problem(error)); });
    return () => { disposed = true; stream?.close(); };
  }, [currentJobId, running, refresh]);

  const readyId = ready?.id;
  useEffect(() => {
    let current = true;
    setPreview(undefined);
    setPreviewError('');
    if (gameId && readyId) void post<PreviewAccess>(`/games/${gameId}/versions/${readyId}/preview-token`).then(access => {
      if (current) setPreview({ versionId: readyId, access });
    }).catch(error => { if (current) setPreviewError(problem(error)); });
    return () => { current = false; };
  }, [gameId, readyId, previewReload]);

  async function uploadSelected(files: FileList | File[]) {
    if (uploading || !files.length) return;
    setError('');
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, 8 - attachments.length)) {
        const attachment = await upload(file, /\.(md|txt|json)$/i.test(file.name) ? '玩法规则' : usage);
        setAttachments(previous => [...previous, attachment].slice(0, 8));
      }
    } catch (error) { setError(problem(error)); }
    finally { setUploading(false); }
  }

  async function send(retryOfJobId?: string) {
    setError('');
    setSubmitting(true);
    const input: Omit<CreateJobRequest, 'clientRequestId'> = retryOfJobId ? { gameId, message: '', assets: [], retryOfJobId }
      : { gameId, baseVersionId: readyId, message: message.trim(), assets: attachments.map(({ assetId, usage }) => ({ assetId, usage })) };
    const text = JSON.stringify(input);
    if (lastRequest.current?.text !== text) lastRequest.current = { text, id: crypto.randomUUID() };
    try {
      const data = await post<CreateJobResponse>('/jobs', { ...input, clientRequestId: lastRequest.current.id });
      lastRequest.current = undefined;
      setMessage(''); setAttachments([]);
      navigate(`/create/${data.gameId}?job=${data.jobId}`);
    } catch (error) { setError(problem(error)); }
    finally { setSubmitting(false); }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!gameId || !game || !ready) return;
    const fields = new FormData(event.currentTarget);
    setSubmitting(true);
    setError('');
    try {
      const result = await post<{ playUrl: string }>(`/games/${gameId}/publish`, { versionId: ready.id, expectedRevision: game.revision,
        title: fields.get('title'), description: fields.get('description'), tags: String(fields.get('tags') ?? '').split(/[，,]/).map(value => value.trim()).filter(Boolean),
      });
      setPublished(result.playUrl);
      setPublication(false);
      void refresh();
    } catch (error) { setError(problem(error)); }
    finally { setSubmitting(false); }
  }

  return <main className="shell create-page">
    <header className="create-heading"><div><h1>{game?.status === 'published' ? game.title : '创作台'}</h1><p>从玩法构思到可玩草稿，在对话中连续修改。</p></div>
      {gameId && <Link className="button subtle" to="/create">新建游戏</Link>}
    </header>
    {createEnabled === false && <div className="notice">本环境的创作模型尚未配置。已发布游戏仍可试玩。</div>}
    {error && <div className="notice error-inline" role="alert">{error}</div>}
    <div className="studio">
      <section className="conversation" aria-label="创作对话">
        <CreateHistory jobs={jobs} />
        <div className="chat-log" aria-label="聊天记录">
          {messages.length === 0 && <div className="chat-empty"><span aria-hidden="true">✦</span><strong>想做什么游戏？</strong><p>写下玩法、目标和控制方式。你也可以上传参考图或一份规则文档。</p></div>}
          {messages.map(item => <article key={item.id} className={`chat-message ${item.role}`}><strong>{item.role === 'user' ? '你' : 'ArcadeForge'}</strong><p>{item.text}</p>
            {item.attachments.length > 0 && <ul>{item.attachments.map(attachment => <li key={attachment.assetId}><a href={`/api/assets/${attachment.assetId}/content`} target="_blank" rel="noreferrer">{attachment.originalName}</a> · {attachment.usage}</li>)}</ul>}
          </article>)}
          {job && <EventTrail job={job} events={events} reconnecting={reconnecting}
            cancel={() => { void post(`/jobs/${job.jobId}/cancel`).then(refresh).catch(error => setError(problem(error))); }}
            retry={() => void send(job.jobId)} />}
        </div>
        <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => event.preventDefault()}
          onDrop={event => { event.preventDefault(); if (createEnabled && !running) void uploadSelected(event.dataTransfer.files); }}>
          <label>玩法说明<textarea value={message} onChange={event => setMessage(event.target.value)} maxLength={12000} placeholder="例如：做一个方向键控制的太空躲避游戏…" rows={4} required/></label>
          {attachments.length > 0 && <ul className="attachment-list">{attachments.map(attachment => <li key={attachment.assetId}>
            <span>{attachment.originalName}</span><button type="button" className="button text-button" onClick={() => setAttachments(previous => previous.filter(item => item.assetId !== attachment.assetId))}>移除</button>
          </li>)}</ul>}
          <div className="composer-tools"><label className="file-picker button subtle">{uploading ? '上传中…' : '添加附件'}
            <input type="file" multiple disabled={!createEnabled || uploading || running || attachments.length >= 8}
              accept=".png,.jpeg,.jpg,.webp,.md,.txt,.json" onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void uploadSelected(files); }} />
          </label><label>图片用途<select value={usage} onChange={event => setUsage(event.target.value)}><option>参考素材</option><option>作为游戏内贴图</option><option>风格参考</option></select></label>
            <button className="button primary" disabled={!createEnabled || !message.trim() || running || submitting || uploading}>发送创作</button></div>
        </form>
      </section>
      <section className="studio-stage" aria-label="草稿舞台">
        <div className="studio-stage-header"><h2>草稿舞台</h2>{versions.length > 0 && <label>版本 <select value={selected} onChange={event => { setSelected(event.target.value); setPublication(false); }}>
          <option value="" disabled>选择可玩版本</option>{versions.map(version => <option value={version.id} key={version.id} disabled={version.status !== 'ready'}>
            {`v${version.versionNo} · ${version.id === game?.publishedVersionId ? '已发布' : version.status === 'ready' ? '草稿' : version.status === 'failed' ? '失败' : '生成中'}`}
          </option>)}
        </select></label>}</div>
        {gameId && preview && preview.versionId === selected ? <Scene key={selected} gameId={gameId} access={preview.access} />
          : <div className="studio-empty"><p>{previewError || (ready ? '加载当前草稿…' : '通过验证的版本将在这里试玩。')}</p>
            {previewError && <button className="button subtle" onClick={() => setPreviewReload(value => value + 1)}>重试预览</button>}</div>}
        {ready && <div className="publish-tools"><button className="button primary" onClick={() => setPublication(value => !value)}>
          {publication ? '关闭发布表单' : '发布此版本'}</button>{published && <Link to={published} className="button subtle">打开已发布游戏 ↗</Link>}</div>}
        {publication && ready && <form key={ready.id} className="publication" onSubmit={event => void publish(event)}>
          <label>游戏标题<input name="title" required maxLength={100} defaultValue={ready.gameSpec?.title ?? game?.title} /></label>
          <label>简介<textarea name="description" required maxLength={500} defaultValue={ready.gameSpec?.summary ?? game?.description} /></label>
          <label>标签（用逗号分隔）<input name="tags" defaultValue={game?.tags.join(', ') || ready.gameSpec?.genre} /></label>
          <button className="button primary" disabled={submitting}>确认公开发布</button>
        </form>}
      </section>
    </div>
  </main>;
}
