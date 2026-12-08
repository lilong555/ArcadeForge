import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { budget, createModel } from '../../apps/worker/src/model.ts';
import type { ModelRecord } from '../../apps/worker/src/model.ts';

test('未完成的模型输出整体丢弃，使用小步工具请求恢复且计入预算', async () => {
  const inputs: Array<{ input: Array<{ role: string; content: string }> }> = [];
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    inputs.push(JSON.parse(body));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(inputs.length === 1
      ? { status: 'incomplete', usage: { total_tokens: 9000 }, output: [{ type: 'function_call', arguments: '{"unfinished"' }] }
      : { status: 'completed', usage: { total_tokens: 2000 }, output: [{ type: 'function_call', name: 'patch_file', arguments: '{}' }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const records: ModelRecord[] = []; let calls = 0;
  try {
    const address = server.address() as { port: number };
    const model = createModel(`http://127.0.0.1:${address.port}`, 'local-test', 'test');
    const result = await model.call({ instructions: 'test', input: [{ role: 'user', content: '增加动效' }], tools: [], signal: new AbortController().signal,
      before: async () => ++calls, record: async entry => { records.push(entry); } });
    assert.equal(calls, 2); assert.equal(result.length, 1); assert.equal(result[0].name, 'patch_file');
    assert.equal(records[0].code, 'model_output_incomplete'); assert.equal(records.reduce((sum, row) => sum + (row.tokens ?? 0), 0), 11000);
    assert.match(inputs[1].input.at(-1)!.content, /No tool calls from that request were executed/);
    assert.match(inputs[1].input.at(-1)!.content, /small complete tool call/);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('单次模型超时后缩小请求，用户取消立即停止重发', async () => {
  const previousTimeout = budget.timeoutMs; budget.timeoutMs = 80;
  const received: string[] = []; let count = 0;
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    received.push(body); count++;
    if (count === 1) return;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ status: 'completed', output: [{ type: 'function_call', name: 'patch_file', arguments: '{}' }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const address = server.address() as { port: number }, records: ModelRecord[] = [];
    const model = createModel(`http://127.0.0.1:${address.port}`, 'local-test', 'test');
    await model.call({ instructions: 'test', input: [], tools: [], signal: new AbortController().signal,
      before: async () => records.length + 1, record: async item => { records.push(item); } });
    assert.equal(records[0].code, 'model_request_timeout'); assert.equal(count, 2);
    assert.match(JSON.parse(received[1]).input.at(-1).content, /focused patches/);
    const controller = new AbortController(); let attempts = 0;
    await assert.rejects(model.call({ instructions: 'test', input: [], tools: [], signal: controller.signal,
      before: async () => { attempts++; controller.abort(new Error('stop')); return attempts; }, record: async () => {} }), /stop/);
    assert.equal(attempts, 1);
  } finally { budget.timeoutMs = previousTimeout; server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
