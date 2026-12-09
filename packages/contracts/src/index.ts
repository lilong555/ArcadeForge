/** ArcadeForge shared implementation contracts. Runtime JSON validation is mandatory. */
export type UUID = string;
export type JobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'canceled';
export type JobStage = 'ingesting' | 'planning' | 'building' | 'static_check' |
  'browser_check' | 'visual_review' | 'repairing' | 'uploading' | 'finalizing';
export type AgentRole = 'coordinator' | 'architect' | 'builder' | 'visual_critic' | 'repairer';
export type CrewMember = AgentRole | 'verifier' | 'creator' | `agent-${number}`;
export interface CrewAgent {
  id: `agent-${number}`;
  name: string;
  mission: string;
  acceptance: string;
  capability: 'analysis' | 'design' | 'code' | 'review';
  inputsFrom: string[];
}
export interface CrewHandoff {
  from: CrewMember;
  to: CrewMember;
  artifact: string;
  detail: string;
  evidence?: { id: string; label: string }[];
}
export type VersionStatus = 'building' | 'ready' | 'failed';
export type ProvenanceKind = 'fixture' | 'live' | 'imported_live' | 'mock';
export interface Viewport { width: number; height: number }
export interface ControlHint { kind: 'keyboard' | 'pointer'; keys?: string[]; hint: string }
export interface AssetBinding { assetId: UUID; targetPath: string; usage: string }
export type TestAction =
  | { kind: 'key_press'; key: string }
  | { kind: 'key_hold'; key: string; durationMs: number }
  | { kind: 'pointer_click'; x: number; y: number }
  | { kind: 'wait'; durationMs: number }
  | { kind: 'expect_score'; minimum: number }
  | { kind: 'expect_game_over'; outcome: 'win' | 'lose' };
export interface GameSpec {
  title: string; summary: string; genre: string; viewport: Viewport;
  gameplayLoop: string; objective: string; winCondition: string; loseCondition: string;
  artDirection: string; palette: string[]; controls: ControlHint[];
  assetBindings: AssetBinding[]; testActions: TestAction[];
}
export interface GameFile {
  path: string; bytes: number;
  mime: 'text/html' | 'text/javascript' | 'text/css' | 'image/png';
  sha256: string;
}
export interface GameManifest {
  schemaVersion: 1; runtimeContract: 'arcadeforge.canvas2d.v1';
  gameId: UUID; versionId: UUID; entrypoint: 'index.html'; cover: 'cover.png';
  viewport: Viewport; controls: ControlHint[];
  assets: Array<{ id: UUID; sourceAssetId: UUID; path: string }>;
  files: GameFile[]; totalBytes: number; bundleSha256: string;
}
export type RuntimeMessage = {
  protocol: 'arcadeforge-runtime'; schemaVersion: 1;
  gameId: UUID; versionId: UUID; loadId: string;
} & (
  | { type: 'READY'; payload: Record<string, never> }
  | { type: 'RESTART'; payload: Record<string, never> }
  | { type: 'SCORE'; payload: { score: number } }
  | { type: 'GAME_OVER'; payload: { outcome: 'win' | 'lose'; score?: number } }
  | { type: 'ERROR'; payload: { code: string; message: string } }
);
export interface InputSnapshot {
  keysDown: ReadonlySet<string>; keysPressed: ReadonlySet<string>;
  pointer: { x: number; y: number; down: boolean; clicked: boolean };
}
export interface GameSDK {
  canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D;
  width: number; height: number; images: Readonly<Record<UUID, HTMLImageElement>>;
  hud: { set(value: { title?: string; body?: string; score?: number; hint?: string }): void };
  sfx: { play(name: 'jump' | 'coin' | 'hit' | 'win' | 'lose'): void; setMusic(enabled: boolean): void };
  score(value: number): void;
  gameOver(result: { outcome: 'win' | 'lose'; score?: number }): void;
}
export interface GameInstance { update(dtSeconds: number, input: InputSnapshot): void; render(): void; dispose?(): void }
export type CreateGame = (sdk: GameSDK) => GameInstance | Promise<GameInstance>;
export interface AgentToolResult<T = unknown> { ok: boolean; code: string; summary: string; data?: T; truncated?: boolean }
export interface AgentTool<Args = unknown, Result = unknown> {
  name: string; description: string; parameters: Record<string, unknown>;
  run(args: Args): Promise<AgentToolResult<Result>>;
}
export interface VisualReview {
  passed: boolean;
  defects: Array<{ severity: 'minor' | 'major'; category: 'blank' | 'asset' | 'overlap' | 'readability' | 'response' | 'other'; evidence: string; suggestion: string }>;
  summary: string;
}
export interface VerificationReport {
  candidateHash: string; passed: boolean; durationMs: number;
  checks: Array<{ name: string; passed: boolean; summary: string }>;
  errors: Array<{ code: string; message: string; stack?: string }>;
  firstFramePngBase64?: string; afterActionPngBase64?: string;
}
export type SSEKind = 'job_accepted' | 'stage_started' | 'agent_started' | 'agent_finished' | 'crew_spawned' | 'crew_handoff' | 'tool_completed' |
  'verification_failed' | 'verification_passed' | 'visual_reviewed' | 'repair_started' |
  'artifact_committed' | 'job_succeeded' | 'job_failed' | 'job_canceled';
export interface SSEEvent {
  seq: number; jobId: UUID; runId?: UUID; kind: SSEKind; stage?: JobStage;
  summary: string; payload?: Record<string, unknown>; createdAt: string;
}
export interface CreateJobRequest {
  clientRequestId: UUID; gameId?: UUID; baseVersionId?: UUID; message: string;
  assets: Array<{ assetId: UUID; usage: string }>; retryOfJobId?: UUID; historyFrom?: HistoryStart;
}
export interface HistoryStart { messageId: UUID; mode: 'edit' | 'continue' }
export interface ChatAttachment { assetId: UUID; usage: string; kind: 'image' | 'document'; originalName: string }
export interface ChatMessage {
  id: UUID; role: 'user' | 'assistant'; text: string; attachments: ChatAttachment[];
  jobId: UUID | null; versionId: UUID | null; baseVersionId: UUID | null; versionNo: number | null;
  parentMessageId: UUID | null; historyFrom: HistoryStart | null; createdAt: string;
}
export interface CreateJobResponse { jobId: UUID; gameId: UUID; versionId: UUID; status: JobStatus }
export interface PublishRequest { versionId: UUID; expectedRevision: number; title: string; description: string; tags: string[] }
export interface RuntimeAccess { runtimeUrl: string; manifestUrl: string; manifestSha256: string; versionId: UUID }
export interface PreviewAccess extends RuntimeAccess { expiresAt: string }
export interface PlayAccess extends RuntimeAccess { playSessionId: UUID; clientToken: string; controlsHint: string }
export type PlayEventType = 'load_started' | 'ready' | 'load_failed' | 'runtime_error' | 'score' | 'game_over' | 'exit';
export interface PlayEvent { seq: number; eventType: PlayEventType; elapsedMs?: number; payload: Record<string, unknown> }

export * from './schemas.js';
export * from './crew-film.js';
export * from './film-draft.js';
export * from './film-review.js';
