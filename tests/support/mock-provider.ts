import { createServer, type ServerResponse } from 'node:http';

export async function startMockProvider() {
  const requests: { body: Record<string, unknown>; authorization?: string }[] = [];
  const modelRequests: { authorization?: string }[] = [];
  let modelMode: 'normal' | 'error' | 'invalid' | 'redirect' | number = 'normal';
  const waiting: (() => void)[] = [];
  let usageDetails: Record<string, unknown> = {};
  let mode: 'summary-reasoning' | 'guidance-change' | 'guidance-unchanged' | 'normal' | 'refusal' | 'repair-unchanged' | 'hold' | 'hold-first-token' | 'hidden-reasoning' | 'markdown' | 'reasoning' | 'reasoning-only' | 'scroll-stream' | 'broken' | 'empty' | 'error' | 'padded' | 'whitespace' | 'placeholder' | 'no-usage' | 'bad-usage' | 'http-json-error' | 'stream-error' | number = 'normal';
  const send = (response: ServerResponse, value: unknown) => response.write(`data: ${JSON.stringify(value)}\n\n`);
  const server = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      modelRequests.push({ authorization: request.headers.authorization });
      if (typeof modelMode === 'number') { response.writeHead(modelMode).end('upstream-secret-do-not-save'); return; }
      if (modelMode === 'error') { response.writeHead(401).end('upstream-secret-do-not-save'); return; }
      if (modelMode === 'redirect') { response.writeHead(302, { Location: '/v1/redirected-models' }).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(modelMode === 'invalid'
        ? { data: [{ name: 'Invalid' }] }
        : { data: [{ id: 'synthetic-roleplay' }, { id: 'another-model', context_length: 16_384, max_output_tokens: 1_024 }, { id: 'synthetic-roleplay' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ body: JSON.parse(body), authorization: request.headers.authorization });
    const currentMode = mode;
    const usage = { prompt_tokens: 321, completion_tokens: 17, total_tokens: 338, ...usageDetails };
    if (typeof currentMode === 'number') { response.writeHead(currentMode).end('upstream-secret-do-not-save'); return; }
    if (currentMode === 'http-json-error') {
      response.writeHead(429, { 'Content-Type': 'application/json', 'X-Provider-Private': 'upstream-header-secret' });
      response.end(JSON.stringify({ error: {
        code: request.headers.authorization, type: 'insufficient_quota', message: 'upstream-secret-do-not-save',
      } }));
      return;
    }
    let repairText: string | null = null;
    try {
      const payload = JSON.parse(JSON.parse(body).messages.at(-1).content);
      if (typeof payload.previous_summary === 'string') repairText = currentMode === 'repair-unchanged' ? payload.previous_summary : `${payload.previous_summary}\nRepaired candidate ${requests.length}.`;
    } catch { /* Ordinary roleplay requests contain plain source text. */ }
    if (currentMode === 'guidance-change') repairText = '{"change":true,"guide":"Use shorter sentences."}';
    if (currentMode === 'guidance-unchanged') repairText = '{"change":false}';
    if (currentMode === 'error') { response.writeHead(401).end('upstream-secret-do-not-save'); return; }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const firstToken = () => {
      if (!response.destroyed && currentMode !== 'empty' && currentMode !== 'reasoning-only') send(response, { choices: [{ index: 0, delta: { content: currentMode === 'markdown' ? markdownReplyStart : currentMode === 'refusal' ? "I can't help with this." : currentMode === 'placeholder' ? 'placeholder' : currentMode === 'padded' ? '\r\n \nThe lantern\n\n' : currentMode === 'whitespace' ? '\n\t\n' : repairText ?? 'The lantern ' }, finish_reason: null }] });
    };
    const finish = () => {
      if (response.destroyed) return;
      if (currentMode === 'broken') { response.end(); return; }
      if (currentMode === 'stream-error') {
        send(response, { choices: [{ index: 0, delta: { reasoning: syntheticFailedReasoning }, finish_reason: null }] });
        send(response, { choices: [], usage });
        send(response, { error: { code: 'overloaded_error', message: 'upstream-secret-do-not-save' } });
        response.end();
        return;
      }
      if (!repairText && currentMode !== 'empty' && currentMode !== 'reasoning-only' && currentMode !== 'whitespace' && currentMode !== 'placeholder') send(response, { choices: [{ index: 0, delta: { content: currentMode === 'markdown' ? markdownReplyEnd : currentMode === 'padded' ? 'flickers. 🕯\r\n\r\n ' : 'flickers. 🕯' }, finish_reason: null }] });
      send(response, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      if (currentMode !== 'no-usage') send(response, { choices: [], usage: currentMode === 'bad-usage' ? { prompt_tokens: -1, completion_tokens: 'wrong', total_tokens: 19 } : usage });
      response.end('data: [DONE]\n\n');
    };
    if (currentMode === 'scroll-stream') {
      const reply = (section: string) => `\n\n${section}\n\n${'The keeper describes another room.\n\n'.repeat(30)}"Right this way."\n\n`;
      const chunks = [
        { reasoning: syntheticReasoningStart }, { reasoning: syntheticReasoningTail },
        { content: reply('First response section') }, { content: reply('Second response section') },
        { content: reply('Third response section') }, { content: reply('Fourth response section') },
      ][Symbol.iterator]();
      const advance = () => {
        if (response.destroyed) return;
        const chunk = chunks.next();
        if (chunk.done) { finish(); return; }
        send(response, { choices: [{ index: 0, delta: chunk.value, finish_reason: null }] });
        waiting.push(advance);
      };
      advance();
    } else if (currentMode === 'reasoning' || currentMode === 'reasoning-only') {
      response.flushHeaders();
      send(response, { choices: [{ index: 0, delta: { reasoning: syntheticReasoningStart }, finish_reason: null }] });
      waiting.push(() => {
        if (response.destroyed) return;
        send(response, { choices: [{ index: 0, delta: { reasoning_content: syntheticReasoningTail }, finish_reason: null }] });
        waiting.push(() => { firstToken(); waiting.push(finish); });
      });
    } else if (currentMode === 'hidden-reasoning') {
      waiting.push(() => {
        if (response.destroyed) return;
        response.flushHeaders();
        waiting.push(() => {
          if (response.destroyed) return;
          send(response, { choices: [{ index: 0, delta: { reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque' }] } }] });
          waiting.push(() => { firstToken(); waiting.push(finish); });
        });
      });
    } else if (currentMode === 'hold-first-token') {
      response.flushHeaders();
      waiting.push(() => { firstToken(); waiting.push(finish); });
    } else {
      if (currentMode === 'guidance-change') send(response, { choices: [{ index: 0, delta: { reasoning: 'Reviewing the edit.' }, finish_reason: null }] });
      if (currentMode === 'summary-reasoning') send(response, { choices: [{ index: 0, delta: { reasoning: 'Reviewing the source turns.' }, finish_reason: null }] });
      firstToken();
      if (currentMode === 'hold' || currentMode === 'markdown') waiting.push(finish);
      else setTimeout(finish, 20);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No mock endpoint address.');
  return {
    url: `http://127.0.0.1:${address.port}/v1`, server, requests, modelRequests,
    setMode(value: typeof mode) { mode = value; },
    setModelMode(value: typeof modelMode) { modelMode = value; },
    setUsageDetails(value: Record<string, unknown>) { usageDetails = value; },
    finishAll() { waiting.splice(0).forEach((finish) => finish()); },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}

export const syntheticFailedReasoning = 'Keep the lantern in view.\nAnswer from the ferry keeper’s perspective.';
export const syntheticReasoningStart = 'Consider the scene before answering.\n' + Array.from({ length: 80 }, (_, i) => `Reasoning line ${i + 1}: preserve the lantern and the quiet tower.\n`).join('');
export const syntheticReasoningTail = 'The newest thought: keep the reply grounded in the scene.\n';
export const markdownReplyStart = 'Mara says "*Stay';
export const markdownReplyEnd = ' close*, traveler."\n\n— Послушайте! — воскликнул Пётр, но тут же добавил тише: — Я ведь не знал.\n\n![](https://example.com/reply.png)';
