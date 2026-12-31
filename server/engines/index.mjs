import * as antigravity from './antigravity.mjs';
import * as claude from './claude.mjs';
import * as codex from './codex.mjs';
import * as raw from './raw.mjs';

export const ENGINES = {
  antigravity,
  claude,
  codex,
  raw,
};

export const ENGINE_LIST = [antigravity, claude, codex, raw];

export function getEngine(id) {
  return ENGINES[id] || null;
}

export function disposeEngines() {
  if (typeof codex.closeServer === 'function') {
    codex.closeServer();
  }
}
