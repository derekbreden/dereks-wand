const EXCLUDED_DEFAULT_EFFORTS = new Set(['ultra', 'persistent']);
const DEFAULT_EFFORT_PRIORITY = ['max', 'xhigh', 'high', 'medium', 'low'];

/**
 * Pick the default thinking effort for a model:
 * - Never defaults to `ultra` or `persistent`.
 * - If the model ID itself encodes a specific tier suffix (e.g. `gemini-4-neon-xhigh`,
 *   `gemini-4-neon-high`), honors that suffix when present in `efforts`.
 * - Otherwise picks `max` or the highest available effort below `ultra`.
 */
export function pickDefaultEffort(efforts, modelId = '') {
  const list = Array.isArray(efforts)
    ? efforts.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (list.length === 0) return null;

  const lowerId = String(modelId || '').trim().toLowerCase();
  if (lowerId) {
    const suffixMatch = list.find(
      (ef) => !EXCLUDED_DEFAULT_EFFORTS.has(ef) && lowerId.endsWith(`-${ef}`),
    );
    if (suffixMatch) return suffixMatch;
  }

  for (const candidate of DEFAULT_EFFORT_PRIORITY) {
    if (list.includes(candidate)) return candidate;
  }

  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!EXCLUDED_DEFAULT_EFFORTS.has(list[i])) return list[i];
  }

  return list[0];
}

export function withDefaultEffort(model) {
  if (!model || typeof model !== 'object') return model;
  const efforts = Array.isArray(model.efforts) ? model.efforts : [];
  const defaultEffort = model.defaultEffort || pickDefaultEffort(efforts, model.id);
  return {
    ...model,
    efforts,
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}
