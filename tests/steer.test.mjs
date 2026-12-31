import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENGINES, disposeEngines } from '../server/engines/index.mjs';

const WORK_CWD = process.cwd();
const AGY_BIN = path.join(os.homedir(), '.local/bin/agy');
const STEER_PROMPT = 'Reply with the single word STEERED instead of hello.';
const INITIAL_PROMPT = 'Run the shell command `sleep 2 && echo done` and then reply with the single word hello.';

function cleanupAgyConversation(sessionId) {
  if (!sessionId) return;
  try {
    execFileSync(AGY_BIN, ['conversations', 'clean', '--yes', sessionId], {
      stdio: 'pipe',
      timeout: 60_000,
    });
  } catch (err) {
    // It would sit on his Desk, so say which one.
    console.warn(`  Left a test chat on the Desk: agy conversations clean --yes ${sessionId} (${err.code || err.message})`);
  }
}

function cleanupClaudeStub(sessionId) {
  if (!sessionId) return;
  try {
    const encoded = WORK_CWD.replace(/[^a-zA-Z0-9-]/g, '-');
    const stubPath = path.join(os.homedir(), '.claude', 'projects', encoded, `${sessionId}.jsonl`);
    if (fs.existsSync(stubPath) && fs.statSync(stubPath).size < 512) {
      fs.unlinkSync(stubPath);
    }
  } catch {
    // best-effort cleanup
  }
}

after(() => {
  disposeEngines();
});

describe('Native mid-turn steer() across all 3 harness engines', { skip: process.env.THINK_LIVE_TESTS !== '1' }, () => {
  it('antigravity (agy acp): steers mid-tool in a single turn and supports ACP session resume', { timeout: 300_000 }, async () => {
    const events = [];
    let steerPromise = null;
    let createdSessionId = null;

    const handle = ENGINES.antigravity.startTurn({
      cwd: WORK_CWD,
      prompt: INITIAL_PROMPT,
      mode: 'build',
      model: 'gemini-4-neon-low',
      effort: 'low',
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'init' && ev.sessionId) {
          createdSessionId = ev.sessionId;
        }
        if (!steerPromise && ev.type === 'tool' && ev.state === 'start') {
          steerPromise = handle.steer(STEER_PROMPT);
        }
      },
    });

    assert.equal(typeof handle.steer, 'function');
    assert.equal(typeof handle.stop, 'function');

    try {
      const result = await handle.done;
      if (result.sessionId) createdSessionId = result.sessionId;

      assert.ok(steerPromise, 'expected tool start event to trigger mid-turn steer()');
      const steerRes = await steerPromise;
      assert.deepEqual(steerRes, { ok: true, mode: 'steer' });

      assert.equal(result.stopped, false, `unexpected stop: ${JSON.stringify(result)}`);
      assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
      assert.ok(result.sessionId, 'expected Antigravity ACP sessionId');
      assert.ok(events.some((e) => e.type === 'init'), 'expected init event');
      assert.ok(events.some((e) => e.type === 'tool'), 'expected tool event');
      assert.ok(events.some((e) => e.type === 'steered' && e.text === STEER_PROMPT), 'expected steered event');
      assert.match(result.text.trim(), /STEERED/i, `expected STEERED in response, got: ${JSON.stringify(result.text)}`);

      // Calling steer() after completion cleanly signals fallbackQueue
      const postSteer = await handle.steer('after completion');
      assert.deepEqual(postSteer, { ok: false, fallbackQueue: true });

      console.log(
        `  [steer:antigravity] sessionId=${result.sessionId.slice(0, 8)} tools=${events.filter((e) => e.type === 'tool').length} text=${JSON.stringify(result.text.trim())}`,
      );

      // Verify ACP session resume works on the CLI/ACP session without replaying old deltas
      const resumeEvents = [];
      const resumeHandle = ENGINES.antigravity.startTurn({
        sessionId: createdSessionId,
        cwd: WORK_CWD,
        prompt: 'Reply with the single word RESUMED and nothing else.',
        mode: 'build',
        model: 'gemini-4-neon-low',
        effort: 'low',
        onEvent: (ev) => resumeEvents.push(ev),
      });

      const resumeRes = await resumeHandle.done;
      assert.equal(resumeRes.stopped, false);
      assert.equal(resumeRes.error, undefined, `unexpected resume error: ${resumeRes.error}`);
      assert.equal(resumeRes.sessionId, createdSessionId);
      assert.match(resumeRes.text.trim(), /RESUMED/i, `expected RESUMED, got: ${JSON.stringify(resumeRes.text)}`);
      assert.doesNotMatch(resumeRes.text, /STEERED/i, 'session resume must not replay prior turn text as deltas');
      console.log(`  [resume:antigravity] text=${JSON.stringify(resumeRes.text.trim())}`);
    } finally {
      cleanupAgyConversation(createdSessionId);
    }
  });

  it('antigravity (agy acp): stop() cancels in-flight turn cleanly via session/cancel', { timeout: 200_000 }, async () => {
    let stopCalled = false;
    let createdSessionId = null;

    const handle = ENGINES.antigravity.startTurn({
      cwd: WORK_CWD,
      prompt: 'Run the shell command `sleep 10 && echo done` and then reply with hello.',
      mode: 'build',
      model: 'gemini-4-neon-low',
      effort: 'low',
      onEvent: (ev) => {
        if (ev.type === 'init' && ev.sessionId) createdSessionId = ev.sessionId;
        if (!stopCalled && ev.type === 'tool' && ev.state === 'start') {
          stopCalled = true;
          handle.stop();
        }
      },
    });

    try {
      const result = await handle.done;
      if (result.sessionId) createdSessionId = result.sessionId;
      assert.equal(result.stopped, true, `expected stopped=true on cancel, got: ${JSON.stringify(result)}`);
      console.log(`  [stop:antigravity] stopped=${result.stopped} sessionId=${String(createdSessionId || '').slice(0, 8)}`);
    } finally {
      cleanupAgyConversation(createdSessionId);
    }
  });

  it('claude (stream-json stdin): steers mid-tool in a single turn (--no-session-persistence)', { timeout: 300_000 }, async () => {
    const events = [];
    let steerPromise = null;

    const handle = ENGINES.claude.startTurn({
      cwd: WORK_CWD,
      prompt: INITIAL_PROMPT,
      mode: 'build',
      model: 'haiku',
      effort: 'low',
      options: { ephemeral: true },
      onEvent: (ev) => {
        events.push(ev);
        if (!steerPromise && ev.type === 'tool' && ev.state === 'start') {
          steerPromise = handle.steer(STEER_PROMPT);
        }
      },
    });

    assert.equal(typeof handle.steer, 'function');
    assert.equal(typeof handle.stop, 'function');

    const result = await handle.done;
    try {
      assert.ok(steerPromise, 'expected tool start event to trigger mid-turn steer()');
      const steerRes = await steerPromise;
      assert.deepEqual(steerRes, { ok: true, mode: 'steer' });

      assert.equal(result.stopped, false, `unexpected stop: ${JSON.stringify(result)}`);
      assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
      assert.ok(events.some((e) => e.type === 'init'), 'expected init event');
      assert.ok(events.some((e) => e.type === 'tool'), 'expected tool event');
      assert.ok(events.some((e) => e.type === 'steered' && e.text === STEER_PROMPT), 'expected steered event');
      assert.match(result.text.trim(), /STEERED/i, `expected STEERED in response, got: ${JSON.stringify(result.text)}`);
      assert.doesNotMatch(result.text, /Run the shell command/i, 'replayed user message must not leak into assistant output');

      const postSteer = await handle.steer('after completion');
      assert.deepEqual(postSteer, { ok: false, fallbackQueue: true });

      console.log(
        `  [steer:claude] sessionId=${String(result.sessionId || '').slice(0, 8)} tools=${events.filter((e) => e.type === 'tool').length} text=${JSON.stringify(result.text.trim())}`,
      );
    } finally {
      cleanupClaudeStub(result.sessionId);
    }
  });

  it('codex (app-server turn/steer): steers mid-tool in a single turn (ephemeral)', { timeout: 300_000 }, async () => {
    const events = [];
    let steerPromise = null;

    const handle = ENGINES.codex.startTurn({
      cwd: WORK_CWD,
      prompt: INITIAL_PROMPT,
      mode: 'build',
      model: 'gpt-6-luna',
      effort: 'low',
      options: { ephemeral: true },
      onEvent: (ev) => {
        events.push(ev);
        if (!steerPromise && ev.type === 'tool' && ev.state === 'start') {
          steerPromise = handle.steer(STEER_PROMPT);
        }
      },
    });

    assert.equal(typeof handle.steer, 'function');
    assert.equal(typeof handle.stop, 'function');

    const result = await handle.done;

    assert.ok(steerPromise, 'expected tool start event to trigger mid-turn steer()');
    const steerRes = await steerPromise;
    assert.deepEqual(steerRes, { ok: true, mode: 'steer' });

    assert.equal(result.stopped, false, `unexpected stop: ${JSON.stringify(result)}`);
    assert.equal(result.error, undefined, `unexpected error: ${result.error}`);
    assert.ok(result.sessionId, 'expected Codex threadId');
    assert.ok(events.some((e) => e.type === 'init'), 'expected init event');
    assert.ok(events.some((e) => e.type === 'tool'), 'expected tool event');
    assert.ok(events.some((e) => e.type === 'steered' && e.text === STEER_PROMPT), 'expected steered event');
    assert.match(result.text.trim(), /STEERED/i, `expected STEERED in response, got: ${JSON.stringify(result.text)}`);

    const postSteer = await handle.steer('after completion');
    assert.deepEqual(postSteer, { ok: false, fallbackQueue: true });

    console.log(
      `  [steer:codex] sessionId=${result.sessionId.slice(0, 8)} tools=${events.filter((e) => e.type === 'tool').length} text=${JSON.stringify(result.text.trim())}`,
    );
  });
});
