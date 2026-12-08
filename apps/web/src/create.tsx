import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { ChatAttachment, ChatMessage, CreateJobRequest, CreateJobResponse, GameSpec, HistoryStart, JobStage, PreviewAccess, SSEEvent } from '@arcadeforge/contracts';
import { api, ApiError, post, problem } from './api.js';
import type { Game } from './api.js';
import { Scene } from './scene.js';
import { CrewDialog } from './crew.js';
import { createJobPath, draftKey, readCreateEntry, readSession, rememberCreateEntry, writeSession } from './create-session.js';

type Attachment = ChatAttachment;
interface DraftContent { message: string; attachments: Attachment[]; usage: string }
interface ComposerDraft extends DraftContent {
  history?: HistoryStart & { baseVersionId: string | null; baseVersionNo: number | null; sourceVersionNo: number | null; excerpt: string };
  beforeHistory?: DraftContent & { versionId: string };
}
const emptyDraft: ComposerDraft = { message: '', attachments: [], usage: '参考素材' };
interface Version { id: string; versionNo: number; status: 'ready' | 'building' | 'failed'; baseVersionId: string | null; gameSpec: GameSpec | null; provenanceKind: string }
interface Job extends CreateJobResponse { stage: JobStage | null; cancelRequested: boolean; errorCode?: string | null; versionNo?: number;
  baseVersionId?: string | null; baseVersionNo?: number | null; historyFrom?: HistoryStart | null; gameTitle?: string; requestExcerpt?: string; createdAt?: string }
const jobText = { pending: '等待创作', running: '创作中', succeeded: '草稿可试玩', failed: '生成失败', canceled: '已停止' };
const milestones = ['正在构思玩法', '正在制作游戏', '正在准备试玩'];
const ideas = ['做一个躲陨石的太空游戏', '做一个翻转花灯的解谜游戏', '做一个靠跳跃收集星星的游戏'];
const stageMilestone: Record<JobStage, number> = { ingesting: 0, planning: 0, building: 1, static_check: 2,
  browser_check: 2, visual_review: 2, repairing: 2, uploading: 2, finalizing: 2 };
const completed: Partial<Record<SSEEvent['kind'], Job['status']>> = {
  job_succeeded: 'succeeded', job_failed: 'failed', job_canceled: 'canceled',
};
const active = (job?: Pick<Job, 'status'>) => job?.status === 'pending' || job?.status === 'running';

async function readPages<T>(path: string, field: 'jobs' | 'messages' | 'versions', current: () => boolean) {
  const items: T[] = [];
  let offset = 0;
  do {
    const page = await api<Partial<Record<typeof field, T[]>> & { nextOffset?: number | null }>(`${path}${offset ? `${path.includes('?') ? '&' : '?'}offset=${offset}` : ''}`);
    if (!current()) return [];
    items.push(...(page[field] ?? []));
    if (page.nextOffset == null || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  } while (current());
  return items;
}

async function upload(file: File, usage: string) {
  const form = new FormData();
  form.set('usage', usage);
  form.set('file', file);
  return api<Attachment>('/assets', { method: 'POST', body: form });
}

const historyTime = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function CreateHistory({ jobs, selectedJobId, onSelect }: { jobs: Job[]; selectedJobId?: string; onSelect: () => void }) {
  const details = useRef<HTMLDetailsElement>(null);
  if (!jobs.length) return null;
  return <details className="history" ref={details}>
    <summary className="button subtle">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 12a9 9 0 1 1 2.6 6.4M3 12V6m0 6h6m3-4v5l3 2"/>
      </svg>
      任务历史
    </summary>
    <ul>{jobs.map(job => <li key={job.jobId}>
      <Link to={createJobPath(job.gameId, job.jobId)} aria-current={job.jobId === selectedJobId ? 'page' : undefined}
        onClick={() => { onSelect(); if (details.current) details.current.open = false; }}>
        <span className="history-identity">
          {job.versionNo !== undefined && <strong>v{job.versionNo}</strong>}
          <span className="history-title">{job.gameTitle || '未命名游戏'}</span>
          <span className="history-state" data-state={job.status}>{job.cancelRequested && active(job) ? '正在停止' : jobText[job.status]}</span>
        </span>
        {job.requestExcerpt && <span className="history-request">{job.requestExcerpt}</span>}
        {job.historyFrom && <span className="history-branch">{job.historyFrom.mode === 'edit' ? '改写分支' : '继续分支'} · {job.baseVersionNo ? `基于 v${job.baseVersionNo}` : '从最初开始'}</span>}
        {job.createdAt && <time dateTime={job.createdAt}>{historyTime.format(new Date(job.createdAt))}</time>}
      </Link>
    </li>)}</ul>
  </details>;
}

function JobProgress({ job, reconnecting, submitting, stop, retry }: {
  job: Job; reconnecting: boolean; submitting: boolean; stop: () => void; retry: () => void;
}) {
  const running = active(job);
  const title = running && job.cancelRequested ? '正在停止'
    : job.status === 'running' ? milestones[job.stage ? stageMilestone[job.stage] : 0] : jobText[job.status];
  const detail = job.status === 'failed' ? (job.errorCode === 'job_expired' ? '这次创作超时了。' : '这次未能生成可试玩的草稿。') : '';
  return <div className="job-progress" data-state={job.status}>
    <div className="job-progress-status" role="status" aria-atomic="true">
      {running && <span className="job-progress-dot" aria-hidden="true" />}
      <span className="job-progress-text" key={title}>{title}</span>
      {running && reconnecting && <span className="job-progress-detail">正在重连…</span>}
      {detail && <span className="job-progress-detail">{detail}</span>}
    </div>
    {running && <button className="button text-button" disabled={job.cancelRequested} onClick={stop}>停止</button>}
    {(job.status === 'failed' || job.status === 'canceled') && <button className="button text-button" disabled={submitting} onClick={retry}>重试</button>}
  </div>;
}

export function CreateWorkspace({ userId }: { userId: string }) {
  const { gameId } = useParams();
  const [query] = useSearchParams();
  const requestedJob = query.get('job');
  const newGame = !gameId && query.get('new') === '1';
  const entering = !gameId && !newGame;
  const composerKey = draftKey(userId, gameId);
  const versionKey = `${composerKey}:version:${requestedJob ?? ''}`;
  const [composer, setComposer] = useState(() => readSession<ComposerDraft>(composerKey) ?? emptyDraft);
  const { message, attachments, usage } = composer;
  const composerRef = useRef(composer);
  const navigate = useNavigate();
  const [game, setGame] = useState<Game>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [selected, setSelected] = useState('');
  const [job, setJob] = useState<Job>();
  const [crewOpen, setCrewOpen] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [preview, setPreview] = useState<{ versionId: string; access: PreviewAccess }>();
  const [previewError, setPreviewError] = useState('');
  const [previewReload, setPreviewReload] = useState(0);
  const [createEnabled, setCreateEnabled] = useState<boolean>();
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [publication, setPublication] = useState(false);
  const [published, setPublished] = useState('');
  const lastRequest = useRef<{ text: string; id: string } | undefined>(undefined);
  const loadGeneration = useRef(0);
  const mounted = useRef(false);
  const stagePanel = useRef<HTMLElement>(null);
  const composeInput = useRef<HTMLTextAreaElement>(null);
  const ready = versions.find(item => item.id === selected && item.status === 'ready');

  const refresh = useCallback(async (preferredVersion?: string) => {
    const generation = ++loadGeneration.current;
    const route = gameId ? `/jobs?gameId=${gameId}` : '/jobs';
    try {
      if (entering) {
        const saved = readCreateEntry(userId);
        if (saved) {
          navigate(saved, { replace: true });
          return;
        }
      }
      const latest = await readPages<Job>(route, 'jobs', () => generation === loadGeneration.current);
      if (generation !== loadGeneration.current) return;
      if (entering) {
        const newest = latest.find(item => active(item)) ?? latest[0];
        navigate(newest ? createJobPath(newest.gameId, newest.jobId) : '/create?new=1', { replace: true });
        return;
      }
      setJobs(latest);
      let currentJob = gameId ? latest.find(item => item.jobId === requestedJob) : undefined;
      if (gameId && requestedJob && !currentJob) {
        const requested = await api<Job>(`/jobs/${requestedJob}`).catch(error => {
          if (error instanceof ApiError && (error.status === 400 || error.status === 404)) return undefined;
          throw error;
        });
        if (generation !== loadGeneration.current) return;
        if (requested?.gameId === gameId) currentJob = requested;
      }
      if (gameId) currentJob ??= latest[0];
      setJob(currentJob);
      if (!gameId) return;
      const current = () => generation === loadGeneration.current;
      const [info, chat, history] = await Promise.all([api<Game>(`/games/${gameId}`),
        readPages<ChatMessage>(`/games/${gameId}/chat${currentJob ? `?jobId=${currentJob.jobId}` : ''}`, 'messages', current),
        readPages<Version>(`/games/${gameId}/versions`, 'versions', current)]);
      if (generation !== loadGeneration.current) return;
      setGame(info);
      setMessages(chat);
      setVersions(history);
      rememberCreateEntry(userId, gameId, currentJob?.jobId);
      if (preferredVersion) writeSession(versionKey, preferredVersion);
      setSelected(value => composerRef.current.history ? composerRef.current.history.baseVersionId ?? ''
        : [preferredVersion, value, readSession<string>(versionKey), currentJob?.versionId, currentJob?.baseVersionId]
          .find(id => history.some(item => item.id === id && item.status === 'ready'))
          ?? (currentJob && currentJob.baseVersionId !== undefined ? '' : history.find(item => item.status === 'ready')?.id ?? ''));
    } catch (error) { if (generation === loadGeneration.current) setError(problem(error)); }
  }, [entering, gameId, navigate, requestedJob, userId, versionKey]);

  useEffect(() => {
    setGame(undefined); setMessages([]); setVersions([]); setSelected(''); setJob(undefined); setCrewOpen(false); setPublished('');
    setPublication(false); setError('');
    if (newGame) rememberCreateEntry(userId);
    void refresh();
    return () => { loadGeneration.current++; };
  }, [refresh, newGame, userId]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    void api<{ createEnabled: boolean }>('/config').then(data => { if (current) setCreateEnabled(data.createEnabled); }).catch(error => { if (current) setError(problem(error)); });
    return () => { current = false; };
  }, []);

  const currentJobId = job?.jobId;
  const running = active(job);
  const otherActiveJob = jobs.find(item => active(item) && item.jobId !== currentJobId);
  const busy = running || Boolean(otherActiveJob);
  useEffect(() => {
    if (!otherActiveJob) return;
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [otherActiveJob?.jobId, refresh]);
  useEffect(() => {
    setReconnecting(false);
    if (!currentJobId || !running) return;
    const stream = new EventSource(`/api/jobs/${currentJobId}/stream`);
    let seen = 0;
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    stream.addEventListener('agent_event', event => {
      if (disposed) return;
      const item = JSON.parse(event.data) as SSEEvent;
      if (item.jobId !== currentJobId || !Number.isSafeInteger(item.seq) || item.seq <= seen) return;
      seen = item.seq;
      const status = completed[item.kind];
      if (status) {
        stream.close();
        clearTimeout(reconnectTimer);
        setReconnecting(false);
        setJob(previous => previous?.jobId === currentJobId ? { ...previous, status,
          errorCode: typeof item.payload?.code === 'string' ? item.payload.code : null } : previous);
        void refresh(status === 'succeeded' && typeof item.payload?.versionId === 'string' ? item.payload.versionId : undefined);
        return;
      }
      const stage = item.stage;
      if (item.kind === 'stage_started' && stage) setJob(previous => {
        if (!previous || previous.jobId !== currentJobId || !active(previous)) return previous;
        if (previous.stage && stageMilestone[stage] <= stageMilestone[previous.stage]) return previous;
        return { ...previous, stage, status: 'running' };
      });
    });
    stream.onopen = () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (!disposed) setReconnecting(false);
    };
    stream.onerror = () => {
      if (disposed || reconnectTimer) return;
      reconnectTimer = setTimeout(() => setReconnecting(true), 4000);
    };
    return () => { disposed = true; clearTimeout(reconnectTimer); stream.close(); };
  }, [currentJobId, running, refresh]);

  async function stopJob(jobId: string) {
    try {
      const stopped = await post<CreateJobResponse & { cancelRequested: boolean }>(`/jobs/${jobId}/cancel`);
      setJob(previous => previous?.jobId === jobId && active(previous) ? { ...previous, ...stopped } : previous);
      if (!active(stopped)) void refresh();
    } catch (error) { setError(problem(error)); }
  }

  function selectVersion(versionId: string) {
    if (composerRef.current.history) return;
    writeSession(versionKey, versionId);
    setSelected(versionId);
    setPublication(false);
  }

  function showDraft(versionId: string) {
    selectVersion(versionId);
    stagePanel.current?.focus({ preventScroll: true });
    stagePanel.current?.scrollIntoView({ block: 'nearest' });
  }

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

  function updateComposer(update: (previous: ComposerDraft) => ComposerDraft) {
    const next = update(readSession<ComposerDraft>(composerKey) ?? composerRef.current);
    composerRef.current = next;
    writeSession(composerKey, next);
    if (mounted.current) setComposer(next);
  }

  function startHistory(item: ChatMessage, mode: HistoryStart['mode']) {
    if (submitting || uploading) return;
    if (composerRef.current.history?.messageId === item.id && composerRef.current.history.mode === mode) {
      composeInput.current?.focus();
      return;
    }
    const baseVersionId = (mode === 'edit' ? item.baseVersionId : item.versionId) ?? null;
    const base = versions.find(version => version.id === baseVersionId && version.status === 'ready');
    if (baseVersionId && !base) return;
    updateComposer(previous => ({
      message: mode === 'edit' ? item.text : '', attachments: mode === 'edit' ? item.attachments : [], usage: previous.usage,
      history: { messageId: item.id, mode, baseVersionId, baseVersionNo: base?.versionNo ?? null, sourceVersionNo: item.versionNo, excerpt: item.text.slice(0, 120) },
      beforeHistory: previous.beforeHistory ?? { message: previous.message, attachments: previous.attachments, usage: previous.usage, versionId: selected },
    }));
    setSelected(baseVersionId ?? '');
    setPublication(false);
    setError('');
    composeInput.current?.focus();
  }

  function cancelHistory() {
    const previous = composerRef.current.beforeHistory;
    if (!composerRef.current.history) return;
    updateComposer(current => previous ? { message: previous.message, attachments: previous.attachments, usage: previous.usage }
      : { ...emptyDraft, usage: current.usage });
    const versionId = previous?.versionId ?? '';
    writeSession(versionKey, versionId);
    setSelected(versionId);
    setError('');
  }

  async function uploadSelected(files: FileList | File[]) {
    if (uploading || submitting || !files.length) return;
    setError('');
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, 8 - attachments.length)) {
        const attachment = await upload(file, /\.(md|txt|json)$/i.test(file.name) ? '玩法规则' : usage);
        updateComposer(previous => ({ ...previous, attachments: [...previous.attachments, attachment].slice(0, 8) }));
      }
    } catch (error) { setError(problem(error)); }
    finally { setUploading(false); }
  }

  async function send(retryOfJobId?: string) {
    if (submitting || uploading || busy) return;
    setError('');
    setSubmitting(true);
    const entryBeforeSubmit = gameId ? createJobPath(gameId, requestedJob || job?.jobId) : '/create?new=1';
    const draftBeforeSubmit = JSON.stringify(composerRef.current);
    const input: Omit<CreateJobRequest, 'clientRequestId'> = retryOfJobId ? { gameId, message: '', assets: [], retryOfJobId }
      : { gameId, ...(composer.history ? { historyFrom: { messageId: composer.history.messageId, mode: composer.history.mode } } : { baseVersionId: readyId }),
        message: message.trim(), assets: attachments.map(({ assetId, usage }) => ({ assetId, usage })) };
    const text = JSON.stringify(input);
    if (lastRequest.current?.text !== text) lastRequest.current = { text, id: crypto.randomUUID() };
    try {
      const data = await post<CreateJobResponse>('/jobs', { ...input, clientRequestId: lastRequest.current.id });
      lastRequest.current = undefined;
      if (!retryOfJobId) updateComposer(previous => JSON.stringify(previous) === draftBeforeSubmit
        ? { ...emptyDraft, usage: previous.usage } : previous);
      const entry = readCreateEntry(userId);
      if (mounted.current || entry === entryBeforeSubmit) {
        rememberCreateEntry(userId, data.gameId, data.jobId);
      }
      if (mounted.current) {
        navigate(createJobPath(data.gameId, data.jobId));
      }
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

  if (entering) return <main className="shell create-page">
    {error ? <div className="notice" role="alert"><p>{error}</p><button className="button subtle" onClick={() => { setError(''); void refresh(); }}>重试</button></div>
      : <div className="notice" role="status">正在打开创作台…</div>}
  </main>;

  const jobMessage = job && messages.find(item => item.role === 'user' && item.jobId === job.jobId);
  const progress = job && (job.status !== 'succeeded' || !messages.some(item => item.role === 'assistant' && item.jobId === job.jobId))
    ? <JobProgress job={job} reconnecting={reconnecting} submitting={submitting || !createEnabled || Boolean(composer.history) || Boolean(otherActiveJob)}
      stop={() => void stopJob(job.jobId)} retry={() => void send(job.jobId)} /> : null;

  return <main className="shell create-page">
    <header className="create-heading"><h1>{game?.status === 'published' ? game.title : '创作台'}</h1>
      {gameId && <Link className="button subtle" to="/create?new=1">新建游戏</Link>}
    </header>
    {createEnabled === false && <div className="notice">本环境的创作模型尚未配置。已发布游戏仍可试玩。</div>}
    {error && <div className="notice error-inline" role="alert">{error}</div>}
    {crewOpen && job && <CrewDialog key={job.jobId} jobId={job.jobId} status={job.status} close={() => setCrewOpen(false)} />}
    <div className="studio">
      <section className="conversation" aria-label="创作对话">
        <header className="studio-panel-header">
          <h2>主创对话</h2>
          <div className="crew-tools">
            {job && <button type="button" className="button subtle crew-open" onClick={() => setCrewOpen(true)}>创作现场</button>}
            <CreateHistory jobs={jobs} selectedJobId={currentJobId} onSelect={cancelHistory} />
          </div>
        </header>
        <div className="chat-log" aria-label="聊天记录">
          {messages.length === 0 && <div className="chat-empty"><span aria-hidden="true">✦</span><strong>想做什么游戏？</strong><p>说一个点子，主创会安排团队把它变成可玩的游戏。</p>
            {!gameId && !message.trim() && <div className="idea-starters">{ideas.map(idea =>
              <button key={idea} type="button" className="button subtle" onClick={() => {
                updateComposer(previous => ({ ...previous, message: idea }));
                composeInput.current?.focus();
              }}>{idea}</button>)}</div>}
          </div>}
          {messages.map(item => <Fragment key={item.id}><article className={`chat-message ${item.role}`} data-history-selected={composer.history?.messageId === item.id || undefined}
            aria-label={`${item.role === 'user' ? '你的要求' : '主创回复'}${item.versionNo ? ` · v${item.versionNo}` : ''}`}>
            <div className="chat-message-heading"><strong>{item.role === 'user' ? '你' : '主创'}</strong>
              {item.versionNo && <span className="chat-version">v{item.versionNo}</span>}
              {item.historyFrom && <span className="chat-branch">{item.historyFrom.mode === 'edit' ? '改写的要求' : '从历史继续'}</span>}
            </div>
            <p>{item.role === 'assistant' ? item.text.split(/\n修复 \d+[：:]/, 1)[0] : item.text}</p>
            {item.attachments.length > 0 && <ul>{item.attachments.map(attachment => <li key={attachment.assetId}><a href={`/api/assets/${attachment.assetId}/content`} target="_blank" rel="noreferrer">{attachment.originalName}</a> · {attachment.usage}</li>)}</ul>}
            <div className="chat-actions">
              {item.role === 'user' && <button type="button" className="button text-button" disabled={submitting || uploading || Boolean(item.baseVersionId && !versions.some(version => version.id === item.baseVersionId && version.status === 'ready'))}
                aria-pressed={composer.history?.messageId === item.id} onClick={() => startHistory(item, 'edit')}>编辑</button>}
              {item.role === 'assistant' && item.versionId && versions.some(version => version.id === item.versionId && version.status === 'ready') && <>
                <button type="button" className="button text-button" disabled={submitting || uploading} aria-pressed={composer.history?.messageId === item.id}
                  onClick={() => startHistory(item, 'continue')}>从这里继续</button>
                <button type="button" className="button text-button chat-preview" disabled={Boolean(composer.history)} onClick={() => showDraft(item.versionId!)}>试玩此版本 <span aria-hidden="true">↗</span></button>
              </>}
            </div>
          </article>{item.id === jobMessage?.id && progress}</Fragment>)}
          {!jobMessage && progress}
        </div>
        <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }} onDragOver={event => event.preventDefault()}
          onDrop={event => { event.preventDefault(); if (createEnabled && !busy) void uploadSelected(event.dataTransfer.files); }}>
          {composer.history ? <section className="composer-history" aria-label="历史创作起点">
            <div><strong>{composer.history.mode === 'edit' ? '编辑历史要求' : '从这次回复继续'}{composer.history.sourceVersionNo ? ` · v${composer.history.sourceVersionNo}` : ''}</strong></div>
            <p className="history-excerpt">{composer.history.excerpt}</p>
            <p>{composer.history.baseVersionNo ? `基于 v${composer.history.baseVersionNo}` : '从最初的创意开始'} · 提交后创建新分支，原记录保留</p>
          </section> : ready && <p className="composer-base">基于 v{ready.versionNo} · {ready.gameSpec?.title || game?.title}
            {versions.some(version => version.status === 'ready' && version.versionNo > ready.versionNo) && <button type="button" className="button text-button"
              onClick={() => selectVersion(versions.filter(version => version.status === 'ready').sort((a, b) => b.versionNo - a.versionNo)[0].id)}>使用最新草稿</button>}</p>}
          <label className="composer-field">玩法说明<textarea ref={composeInput} value={message} onChange={event => updateComposer(previous => ({ ...previous, message: event.target.value }))} maxLength={12000} placeholder="你想玩一款什么样的游戏？" rows={4} required/></label>
          {otherActiveJob && <p className="composer-base">创作任务正在进行，完成后可提交。<Link to={createJobPath(otherActiveJob.gameId, otherActiveJob.jobId)}>查看进度 ↗</Link></p>}
          {attachments.length > 0 && <ul className="attachment-list">{attachments.map(attachment => <li key={attachment.assetId}>
            <span>{attachment.originalName}</span><button type="button" className="button text-button" onClick={() => updateComposer(previous => ({ ...previous, attachments: previous.attachments.filter(item => item.assetId !== attachment.assetId) }))}>移除</button>
          </li>)}</ul>}
          <div className="composer-tools"><label className="file-picker button subtle">{uploading ? '上传中…' : '添加附件'}
            <input type="file" multiple disabled={!createEnabled || uploading || submitting || busy || attachments.length >= 8}
              accept=".png,.jpeg,.jpg,.webp,.md,.txt,.json" onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void uploadSelected(files); }} />
          </label><select aria-label="图片用途" title="图片用途" value={usage} onChange={event => updateComposer(previous => ({ ...previous, usage: event.target.value }))}>
            <option>参考素材</option><option>作为游戏内贴图</option><option>风格参考</option>
          </select>
            <div className="composer-actions">
              {composer.history && <button type="button" className="button subtle" disabled={submitting || uploading} onClick={cancelHistory}>取消</button>}
              <button className="button primary" disabled={!createEnabled || !message.trim() || busy || submitting || uploading}>{submitting ? '正在发送…'
                : composer.history?.mode === 'edit' ? '保存并重新生成' : composer.history ? '继续创作' : '发送创作'}</button>
            </div></div>
        </form>
      </section>
      <section className="studio-stage" ref={stagePanel} tabIndex={-1} aria-label="草稿舞台">
        <header className="studio-panel-header"><h2>草稿舞台</h2>{versions.length > 0 && <label>版本 <select value={selected} disabled={Boolean(composer.history)} onChange={event => selectVersion(event.target.value)}>
          <option value="" disabled>选择可玩版本</option>{versions.map(version => <option value={version.id} key={version.id} disabled={version.status !== 'ready'}>
            {`v${version.versionNo} · ${version.id === game?.publishedVersionId ? '已发布' : version.status === 'ready' ? '草稿' : version.status === 'failed' ? '失败' : '生成中'}`}
          </option>)}
        </select></label>}</header>
        <div className="studio-stage-body">
          {gameId && preview && preview.versionId === selected ? <Scene key={selected} gameId={gameId} access={preview.access} />
            : <div className="studio-empty"><p>{previewError || (ready ? '加载当前草稿…' : composer.history && !composer.history.baseVersionId ? '这次从最初的创意开始，生成后在这里试玩。' : '草稿完成后可在这里试玩。')}</p>
              {previewError && <button className="button subtle" onClick={() => setPreviewReload(value => value + 1)}>重试预览</button>}</div>}
          {ready && <div className="publish-tools"><button className="button primary" onClick={() => setPublication(value => !value)}>
            {publication ? '关闭发布表单' : '发布此版本'}</button>{published && <Link to={published} className="button subtle">打开已发布游戏 ↗</Link>}</div>}
          {publication && ready && <form key={ready.id} className="publication" onSubmit={event => void publish(event)}>
            <label>游戏标题<input name="title" required maxLength={100} defaultValue={ready.gameSpec?.title ?? game?.title} /></label>
            <label>简介<textarea name="description" required maxLength={500} defaultValue={ready.gameSpec?.summary ?? game?.description} /></label>
            <label>标签（用逗号分隔）<input name="tags" defaultValue={game?.tags.join(', ') || ready.gameSpec?.genre} /></label>
            <button className="button primary" disabled={submitting}>确认公开发布</button>
          </form>}
        </div>
      </section>
    </div>
  </main>;
}
