export const PRESETS = {
  think: {
    id: 'think',
    label: 'Dereks Wand',
    badge: 'harness',
    hint: 'Full tools · no hidden prompts',
    summary: 'Drives your local Antigravity, Claude Code, and Codex harnesses directly with zero hidden Dereks Wand prompts.',
    engines: ['antigravity', 'claude', 'codex'],
    allowWrite: true,
    defaultEngine: 'antigravity',
    systemPrompt: '',
  },

  build: {
    id: 'build',
    label: 'Dereks Wand',
    badge: 'harness',
    hint: 'Full tools · no hidden prompts',
    summary: 'Alias for Dereks Wand harness mode kept for backwards compatibility — zero hidden prompts.',
    engines: ['antigravity', 'claude', 'codex'],
    allowWrite: true,
    defaultEngine: 'antigravity',
    systemPrompt: '',
  },

  raw: {
    id: 'raw',
    label: 'Raw',
    badge: 'zero IDE',
    hint: 'Zero hidden prompt · direct API',
    summary: 'Talks straight to the frontier model via API with zero hidden IDE or Dereks Wand prompt. Optional folder & transcript lookup and 3-way parallel reading.',
    engines: ['raw'],
    allowWrite: true,
    defaultEngine: 'raw',
    systemPrompt: '',
  },
};

export const PRESET_LIST = Object.values(PRESETS);

export function getPreset(id) {
  return PRESETS[id] || PRESETS.think;
}
