import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

export const budget = { physicalCalls: 40, reportedTokens: 100000, repairRounds: 2, concurrency: 2, timeoutMs: 90_000 };
export interface NativeTool { type: 'function'; name: string; description: string; parameters: Record<string, unknown>; strict: boolean }
export interface ModelRecord { sequence: number; durationMs: number; status?: number; requestId?: string; tokens: number | null; code?: string }
export type ModelInput = Record<string, unknown>;
export class WorkError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const responseSchema = z.looseObject({ output: z.array(z.looseObject({ type: z.string() })), id: z.string().optional(),
  status: z.string().optional(), usage: z.object({ total_tokens: z.number().int().nonnegative().optional() }).nullable().optional(),
});

export function createModel(base: string, key: string, model: string,
  settings: { timeoutMs?: number; maxOutputTokens?: number; retries?: number } = {}) {
  const url = new URL(`${base.replace(/\/$/, '')}/responses`);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('LLM_BASE_URL 格式无效');
  async function call(options: {
    instructions: string; input: ModelInput[]; tools: NativeTool[]; signal: AbortSignal; before: () => Promise<number>;
    record: (record: ModelRecord) => Promise<void>;
  }) {
    let retryInput = options.input;
    for (let retry = 0; ; retry++) {
      const sequence = await options.before();
      const started = performance.now();
      const log: ModelRecord = { sequence, durationMs: 0, tokens: null };
      let output: ModelInput[] | undefined;
      let error: WorkError | undefined;
      let retryable = false;
      const requestTimeout = AbortSignal.timeout(settings.timeoutMs ?? budget.timeoutMs);
      try {
        const response = await fetch(url, { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([options.signal, requestTimeout]),
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, instructions: options.instructions, input: retryInput, tools: options.tools,
            tool_choice: 'required', parallel_tool_calls: false, reasoning: { effort: 'low' }, max_output_tokens: settings.maxOutputTokens ?? 8192, store: false, include: ['reasoning.encrypted_content'],
          }),
        });
        log.status = response.status;
        const id = response.headers.get('x-request-id');
        if (id && /^[a-z0-9._-]{1,120}$/i.test(id)) log.requestId = id;
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          retryable = response.status === 429 || response.status >= 500;
          error = new WorkError(`model_http_${response.status}`, `模型接口返回 HTTP ${response.status}`);
        } else {
          const parsed = responseSchema.safeParse(await response.json().catch(() => null));
          if (!parsed.success) throw new WorkError('invalid_model_response', '模型响应缺少有效的 Responses 输出');
          const body = parsed.data;
          if (!log.requestId && body.id && /^[a-z0-9._-]{1,120}$/i.test(body.id)) log.requestId = body.id;
          log.tokens = body.usage?.total_tokens ?? null;
          if (body.status === 'incomplete') {
            retryable = true;
            throw new WorkError('model_output_incomplete', '模型输出超出单次预算或未完成');
          }
          output = body.output.filter(item => item.type === 'function_call' || item.type === 'message'
            || (item.type === 'reasoning' && typeof item.encrypted_content === 'string'));
        }
      } catch (failure) {
        if (failure instanceof WorkError) error = failure;
        else {
          retryable = true;
          error = requestTimeout.aborted ? new WorkError('model_request_timeout', '模型单次响应超时') : new WorkError('model_network_error', '连接模型失败');
        }
      } finally {
        log.durationMs = Math.round(performance.now() - started);
        if (error) log.code = error.code;
        await options.record(log);
      }
      options.signal.throwIfAborted();
      if (output) return output;
      if (!retryable || retry >= (settings.retries ?? 2)) throw error ?? new WorkError('model_empty', '模型响应无有效内容');
      if (error?.code === 'model_request_timeout' || error?.code === 'model_output_incomplete') {
        retryInput = [...options.input, { role: 'developer', content: 'The last request did not complete. No tool calls from that request were executed. Continue from the acknowledged workspace state. Return one small complete tool call. For code changes, split the work into focused patches or a small local module, then continue in later calls. Avoid repeating completed edits.' }];
      }
      await delay(500 * 2 ** retry, undefined, { signal: options.signal });
    }
  }
  return { call, model };
}
export type Model = ReturnType<typeof createModel>;
