import { deflateSync } from 'node:zlib';

const { LLM_BASE_URL: baseUrl, LLM_API_KEY: key, LLM_MODEL: model = 'gpt-6.2-sol' } = process.env;
if (!baseUrl || !key) {
  console.error('需要配置 LLM_BASE_URL 和 LLM_API_KEY');
  process.exit(1);
}

const endpoint = new URL(`${baseUrl.replace(/\/$/, '')}/responses`);
if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  throw new Error('LLM_BASE_URL 必须是服务商给出的 HTTP(S) API 基础地址');
}

async function probe(label, body, expectedStatus) {
  const start = performance.now();
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_output_tokens: 384, store: false, ...body }),
    signal: AbortSignal.timeout(90_000),
  });
  const value = await response.json().catch(() => null);
  const errorCode = value?.error?.code ?? value?.error?.type;
  console.log(JSON.stringify({
    probe: label, status: response.status, durationMs: Math.round(performance.now() - start),
    requestId: response.headers.get('x-request-id') ?? value?.id ?? null,
    errorCode: typeof errorCode === 'string' && /^[a-z0-9_-]{1,80}$/i.test(errorCode) ? errorCode : undefined,
  }));
  if (expectedStatus) {
    if (!expectedStatus.includes(response.status) || typeof value?.error?.message !== 'string') {
      throw new Error(`${label} 未返回可识别的错误对象`);
    }
  } else if (!response.ok || !Array.isArray(value?.output)) {
    throw new Error(`${label} 未返回 Responses 输出`);
  }
  return value;
}

function responseText(value) {
  return value.output.flatMap(item => item.type === 'message' ? item.content : [])
    .filter(item => item.type === 'output_text').map(item => item.text).join('').trim();
}

function check(condition, label) {
  if (!condition) throw new Error(`${label} 的返回内容未满足探针条件`);
  console.log(JSON.stringify({ result: label, passed: true }));
}

function twoColorPng() {
  const width = 96;
  const height = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const scanlines = Buffer.alloc(height * (1 + width * 3));
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const offset = row * (1 + width * 3) + 1 + column * 3;
      scanlines.set(column < width / 2 ? [20, 70, 230] : [250, 225, 20], offset);
    }
  }
  function chunk(name, data) {
    const content = Buffer.concat([Buffer.from(name), data]);
    const output = Buffer.alloc(12 + data.length);
    output.writeUInt32BE(data.length, 0);
    content.copy(output, 4);
    let crc = 0xffffffff;
    for (const byte of content) {
      crc ^= byte;
      for (let shift = 0; shift < 8; shift++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4);
    return output;
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

try {
  const text = await probe('text', { input: 'Reply with exactly ARCADE_READY.' });
  check(responseText(text) === 'ARCADE_READY', 'text');

  const tools = [{
    type: 'function', name: 'probe_value', description: 'Look up a value.', strict: true,
    parameters: {
      type: 'object', properties: { name: { type: 'string', enum: ['arcade'] } },
      required: ['name'], additionalProperties: false,
    },
  }];
  const input = [{ role: 'user', content: 'Call probe_value with name arcade. Then reply with the value it returns.' }];
  const called = await probe('function_call', {
    input, tools, tool_choice: { type: 'function', name: 'probe_value' }, parallel_tool_calls: false,
    include: ['reasoning.encrypted_content'],
  });
  const call = called.output.find(item => item.type === 'function_call' && item.name === 'probe_value');
  check(call?.call_id && JSON.parse(call.arguments).name === 'arcade', 'function_call');
  const continuation = await probe('function_call_output', {
    input: [...input, ...called.output, {
      type: 'function_call_output', call_id: call.call_id, output: JSON.stringify({ value: 'ARCADE_TOOL_OK' }),
    }], tools, tool_choice: 'none', parallel_tool_calls: false, include: ['reasoning.encrypted_content'],
  });
  check(responseText(continuation).includes('ARCADE_TOOL_OK'), 'function_call_output');

  const vision = await probe('vision', {
    input: [{ role: 'user', content: [
      { type: 'input_text', text: 'Identify the dominant colors from left to right. Reply as two English color names.' },
      { type: 'input_image', image_url: `data:image/png;base64,${twoColorPng()}`, detail: 'low' },
    ] }],
  });
  check(/blue[\s\S]*yellow/i.test(responseText(vision)), 'vision');

  const structured = await probe('structured_output', {
    input: 'Set ready to true.',
    text: { format: { type: 'json_schema', name: 'probe', strict: true, schema: {
      type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false,
    } } },
  });
  check(JSON.parse(responseText(structured)).ready === true, 'structured_output');
  await probe('error_shape', { input: { invalid: true } }, [400, 422]);
  check(true, 'error_shape');
} catch (error) {
  console.error(JSON.stringify({ failure: error instanceof TypeError ? error.cause?.code ?? error.name : error.name,
    ...(/^\w+ (?:未返回|的返回内容)/u.test(error.message) ? { message: error.message } : {}) }));
  process.exitCode = 1;
}
