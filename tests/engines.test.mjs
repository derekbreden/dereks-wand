import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, getPreset } from '../server/presets.mjs';
import { ENGINES, getEngine, disposeEngines } from '../server/engines/index.mjs';

const DEV_CWD = process.cwd();

after(() => {
  disposeEngines();
});

describe('Presets & Registry', () => {
  it('exports think, build, and raw presets with zero hidden system prompts', () => {
    assert.deepEqual(Object.keys(PRESETS), ['think', 'build', 'raw']);
    assert.equal(PRESETS.think.allowWrite, true);
    assert.equal(PRESETS.think.systemPrompt, '');
    assert.equal(PRESETS.build.allowWrite, true);
    assert.equal(PRESETS.build.systemPrompt, '');
    assert.equal(PRESETS.raw.label, 'Raw');
    assert.equal(PRESETS.raw.allowWrite, true);
    assert.equal(PRESETS.raw.badge, 'zero IDE');
    assert.equal(PRESETS.raw.defaultEngine, 'raw');
    assert.equal(PRESETS.raw.systemPrompt, '');
    assert.deepEqual(PRESETS.raw.engines, ['raw']);
    assert.equal(getPreset('think').id, 'think');
    assert.equal(getPreset('unknown').id, 'think');
  });

  it('exports all 4 engines from registry', () => {
    assert.deepEqual(Object.keys(ENGINES), ['antigravity', 'claude', 'codex', 'raw']);
    for (const key of Object.keys(ENGINES)) {
      const eng = getEngine(key);
      assert.ok(eng, `missing engine ${key}`);
      assert.equal(eng.id, key);
      assert.equal(typeof eng.label, 'string');
      assert.equal(typeof eng.getStatus, 'function');
      assert.equal(typeof eng.listSessions, 'function');
      assert.equal(typeof eng.getSessionMessages, 'function');
      assert.equal(typeof eng.startTurn, 'function');
    }
    assert.equal(getEngine('nope'), null);
  });
});

describe('Engine getStatus() across all 4 engines', { skip: process.env.THINK_LIVE_TESTS !== '1' }, () => {
  for (const engineId of ['antigravity', 'claude', 'codex', 'raw']) {
    it(`${engineId}.getStatus() returns valid status & models`, async () => {
      const st = await ENGINES[engineId].getStatus();
      assert.equal(st.id, engineId);
      assert.equal(typeof st.label, 'string');
      assert.equal(st.ok, true, `${engineId} expected ok=true, got: ${JSON.stringify(st)}`);
      assert.equal(typeof st.authMode, 'string');
      assert.equal(typeof st.detail, 'string');
      assert.ok(Array.isArray(st.models) && st.models.length > 0, `${engineId} returned no models`);
      for (const m of st.models) {
        assert.equal(typeof m.id, 'string');
        assert.equal(typeof m.label, 'string');
        assert.ok(Array.isArray(m.efforts));
      }
      console.log(`  [status:${engineId}] authMode=${st.authMode} models=${st.models.length} (${st.detail})`);
    });
  }
});

describe('Engine listSessions() & getSessionMessages() across all 4 engines', { skip: process.env.THINK_LIVE_TESTS !== '1' }, () => {
  it('antigravity lists real recent sessions and loads messages', async () => {
    const sessions = await ENGINES.antigravity.listSessions({ limit: 10 });
    assert.ok(sessions.length > 0, 'expected real Antigravity sessions');
    const first = sessions[0];
    assert.equal(first.engine, 'antigravity');
    assert.ok(first.id && first.title && first.updatedAt);

    const msgs = await ENGINES.antigravity.getSessionMessages({ id: first.id });
    assert.ok(Array.isArray(msgs), 'messages should be an array');
    console.log(`  [sessions:antigravity] found=${sessions.length} top="${first.title.slice(0, 40)}" msgs=${msgs.length}`);
  });

  it('claude lists real recent sessions without hydrating iCloud stubs and loads messages', async () => {
    const sessions = await ENGINES.claude.listSessions({ limit: 10 });
    assert.ok(sessions.length > 0, 'expected real Claude sessions');
    const first = sessions[0];
    assert.equal(first.engine, 'claude');
    assert.ok(first.id && first.title && first.updatedAt);

    const msgs = await ENGINES.claude.getSessionMessages({ id: first.id, cwd: first.cwd });
    assert.ok(Array.isArray(msgs) && msgs.length > 0, 'expected messages from top Claude session');
    console.log(`  [sessions:claude] found=${sessions.length} top="${first.title.slice(0, 40)}" msgs=${msgs.length}`);
  });

  it('codex lists real recent sessions via app-server and loads messages', async () => {
    const sessions = await ENGINES.codex.listSessions({ limit: 10 });
    assert.ok(sessions.length > 0, 'expected real Codex sessions');
    const first = sessions[0];
    assert.equal(first.engine, 'codex');
    assert.ok(first.id && first.title && first.updatedAt);

    const msgs = await ENGINES.codex.getSessionMessages({ id: first.id });
    assert.ok(Array.isArray(msgs) && msgs.length > 0, 'expected messages from top Codex session');
    console.log(`  [sessions:codex] found=${sessions.length} top="${first.title.slice(0, 40)}" msgs=${msgs.length}`);
  });

  it('raw lists local sessions cleanly (empty or populated)', async () => {
    const sessions = await ENGINES.raw.listSessions({ limit: 10 });
    assert.ok(Array.isArray(sessions));
    console.log(`  [sessions:raw] found=${sessions.length}`);
  });
});

describe('Live smoke turns & clean stop()', { skip: process.env.THINK_LIVE_TESTS !== '1' }, () => {
  it('raw: Anthropic streaming turn, session persistence, readback, and cleanup', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Reply with exactly the single word PONG and nothing else.',
      mode: 'raw',
      model: 'anthropic/claude-haiku-5-5',
      effort: 'low',
      options: { tools: false },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    try {
      assert.equal(result.stopped, false);
      assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
      assert.ok(result.sessionId, 'expected sessionId');
      assert.match(result.text.trim(), /PONG/i);
      assert.ok(events.some((e) => e.type === 'init'));
      assert.ok(events.some((e) => e.type === 'delta'));
      assert.ok(events.some((e) => e.type === 'done'));

      const listed = await ENGINES.raw.listSessions({ cwd: DEV_CWD, limit: 25 });
      assert.ok(listed.some((s) => s.id === result.sessionId), 'raw session should appear in listSessions');

      const msgs = await ENGINES.raw.getSessionMessages({ id: result.sessionId });
      assert.equal(msgs.length, 2);
      assert.equal(msgs[0].role, 'user');
      assert.equal(msgs[1].role, 'assistant');
      console.log(`  [smoke:raw:anthropic] text="${result.text.trim()}" deltas=${events.filter((e) => e.type === 'delta').length}`);
    } finally {
      if (result.sessionId) ENGINES.raw.deleteSession(result.sessionId);
    }
  });

  it('raw: OpenAI Responses API streaming turn (ephemeral)', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Reply with exactly OK and nothing else.',
      mode: 'raw',
      model: 'openai/gpt-6-luna',
      effort: 'low',
      options: { tools: false, ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    assert.match(result.text.trim(), /OK/i);
    console.log(`  [smoke:raw:openai] text="${result.text.trim()}"`);
  });

  it('raw: Gemini SSE streaming turn (ephemeral)', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Reply with exactly GEMINI_OK and nothing else.',
      mode: 'raw',
      model: 'gemini/gemini-3.1-flash-lite',
      effort: 'low',
      options: { tools: false, ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    assert.match(result.text.trim(), /GEMINI_OK/i);
    console.log(`  [smoke:raw:gemini] text="${result.text.trim()}"`);
  });

  it('raw: Thinking Machines Inkling-2-Mini streaming + thinking (ephemeral)', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Reply with just OK.',
      mode: 'raw',
      model: 'tinker/thinkingmachines/Inkling-2-Mini',
      effort: 'low',
      options: { tools: false, ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    assert.ok(result.text.trim().length > 0, 'expected Inkling text response');
    console.log(`  [smoke:raw:tinker] text="${result.text.trim().slice(0, 40)}" thinkingChars=${result.thinking.length}`);
  });

  it('raw: read-only tool loop (list_files) works cleanly (ephemeral)', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: process.cwd(),
      prompt: 'Use list_files on "." and name one file you see.',
      mode: 'raw',
      model: 'anthropic/claude-haiku-5-5',
      effort: 'low',
      options: { tools: true, ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    assert.ok(events.some((e) => e.type === 'tool' && e.name === 'list_files'), 'expected list_files tool event');
    assert.ok(result.text.length > 0);
    console.log(`  [smoke:raw:tools] toolEvents=${events.filter((e) => e.type === 'tool').length} text="${result.text.trim().slice(0, 60)}"`);
  });

  it('raw: multiReading / 3-way parallel synthesis streams lanes cleanly (ephemeral)', async () => {
    const events = [];
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Should a personal workbench default to read-only thinking mode?',
      mode: 'raw',
      model: 'anthropic/claude-haiku-5-5',
      effort: 'low',
      options: { tools: false, multiReading: true, ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    const lanes = new Set(events.filter((e) => e.type === 'delta' && e.lane).map((e) => e.lane));
    assert.ok(lanes.has('1 · Direct'), 'expected Direct lane');
    assert.ok(lanes.has('2 · Structural'), 'expected Structural lane');
    assert.ok(lanes.has('3 · Contrarian'), 'expected Contrarian lane');
    assert.ok(lanes.has('Synthesis'), 'expected Synthesis lane');
    assert.ok(result.text.trim().length > 20, 'expected synthesized text');
    console.log(`  [smoke:raw:multiReading] lanes=[${Array.from(lanes).join(', ')}] synthChars=${result.text.length}`);
  });

  it('raw: stop() aborts stream cleanly with stopped=true (ephemeral)', async () => {
    let stoppedTriggered = false;
    const run = ENGINES.raw.startTurn({
      cwd: DEV_CWD,
      prompt: 'Write a 400-word essay about ocean tides, one detailed paragraph after another.',
      mode: 'raw',
      model: 'anthropic/claude-haiku-5-5',
      effort: 'low',
      options: { tools: false, ephemeral: true },
      onEvent: (e) => {
        if (!stoppedTriggered && e.type === 'delta') {
          stoppedTriggered = true;
          run.stop();
        }
      },
    });

    const result = await run.done;
    assert.equal(result.stopped, true, 'expected stopped=true after stop()');
    console.log(`  [stop:raw] stopped=${result.stopped} partialChars=${result.text.length}`);
  });

  it('codex: ephemeral read-only think smoke turn streams cleanly', async () => {
    const events = [];
    const run = ENGINES.codex.startTurn({
      cwd: DEV_CWD,
      prompt: 'Reply with exactly CODEX_OK and nothing else. Do not run any commands.',
      mode: 'think',
      model: 'gpt-6-luna',
      effort: 'low',
      options: { ephemeral: true },
      onEvent: (e) => events.push(e),
    });

    const result = await run.done;
    assert.equal(result.stopped, false);
    assert.equal(result.error, undefined, `unexpected codex error: ${result.error}`);
    assert.ok(result.sessionId, 'expected codex threadId');
    assert.match(result.text.trim(), /CODEX_OK/i);
    assert.ok(events.some((e) => e.type === 'init'));
    assert.ok(events.some((e) => e.type === 'delta'));
    console.log(`  [smoke:codex] text="${result.text.trim()}" deltas=${events.filter((e) => e.type === 'delta').length}`);
  });

  it('codex: stop() interrupts an in-flight ephemeral turn cleanly', async () => {
    let stopCalled = false;
    const run = ENGINES.codex.startTurn({
      cwd: DEV_CWD,
      prompt: 'Write a detailed 500-word essay about how sailing ships navigate trade winds. Do not run any tools.',
      mode: 'think',
      model: 'gpt-6-luna',
      effort: 'low',
      options: { ephemeral: true },
      onEvent: (e) => {
        if (!stopCalled && (e.type === 'delta' || e.type === 'thinking')) {
          stopCalled = true;
          run.stop();
        }
      },
    });

    const result = await run.done;
    assert.equal(result.stopped, true, `expected stopped=true on codex interrupt, got ${JSON.stringify(result)}`);
    console.log(`  [stop:codex] stopped=${result.stopped} partialChars=${result.text.length}`);
  });
});
