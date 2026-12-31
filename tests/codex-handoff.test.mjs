import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const binary = process.env.THINK_CODEX_BIN || '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex';

// Two real app-servers in one disposable home. Only the model is simulated.
// This exercises the installed Codex queue protocol, writer lock and SQLite
// history without using a personal room or sending an order to a provider.
test('Codex hands the original room one copy and Stop only removes the waiting cast', {
  skip: !existsSync(binary) && 'No local Codex binary', timeout: 90_000,
}, async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'wand-writers-'));
  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const model = createServer(async (req, res) => {
    req.resume();
    if (req.url !== '/v1/responses') return res.writeHead(404).end();
    const n = ++calls;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const say = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    say('response.created', { response: { id: 'resp_' + n, status: 'in_progress', output: [] } });
    if (n === 1) {
      first.resolve();
      await release.promise;
    }
    const text = 'Answer ' + n;
    const item = { type: 'message', id: 'msg_' + n, role: 'assistant', phase: 'final_answer',
      content: [{ type: 'output_text', text }] };
    say('response.output_item.added', { item: { ...item, content: [] }, output_index: 0 });
    say('response.output_text.delta', { item_id: item.id, delta: text, content_index: 0, output_index: 0 });
    say('response.output_item.done', { item, output_index: 0 });
    say('response.completed', { response: { id: 'resp_' + n, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = process.env.CODEX_HOME = home;
  const owner = await import('../server/engines/codex.mjs?owner');
  const wand = await import('../server/engines/codex.mjs?wand');
  t.after(async () => {
    release.resolve();
    await Promise.all([owner.closeServer(), wand.closeServer()]);
    model.closeAllConnections();
    model.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  writeFileSync(path.join(home, 'config.toml'), `model_provider = "stub"
model = "test"
[model_providers.stub]
name = "Local test"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
`);
  let id;
  const initial = owner.startTurn({ cwd: home, prompt: 'first', onEvent: e => { if (e.type === 'init') id = e.sessionId; } });
  assert.equal((await initial.acceptance).ok, true);
  await first.promise;
  assert.ok(id);
  const pending = castID => wand.startTurn({ cwd: home, sessionId: id, prompt: 'again', castID });
  const cancelled = pending(randomUUID());
  assert.equal((await cancelled.acceptance).delivery, 'queued');
  await cancelled.stop();
  assert.equal((await cancelled.done).stopped, true);
  const castID = randomUUID();
  const cast = pending(castID);
  assert.equal((await cast.acceptance).delivery, 'queued');
  const room = () => wand.getSessionMessages({ id });
  const queued = (await room()).filter(m => m.text === 'again');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].clientId, castID);
  assert.equal(calls, 1);
  release.resolve();
  assert.equal((await initial.done).text, 'Answer 1');
  assert.equal((await cast.done).text, 'Answer 2');
  assert.equal(calls, 2);
  const delivered = (await room()).filter(m => m.text === 'again');
  assert.deepEqual(delivered.map(m => m.clientId), [castID]);
});
