// These paths are a reader’s choices. They may show why to read two
// originals together. They cannot supply a missing original or cast a word.
export function connectReadings(record, paths = {}) {
  const verified = new Map(record.filter(r => !r.missing).map(r => [r.key, r]));
  for (const [id, { keys, title, story, why }] of Object.entries(paths)) {
    if (!/^[a-z0-9-]+$/.test(id) || !/^[a-z0-9-]+$/.test(story)
      || !title || !why || keys.length < 2 || new Set(keys).size !== keys.length)
      throw Error('Check the reading path ' + id);
    // In particular, a query with a cutoff before the correction cannot
    // silently tell a story using that correction.
    if (!keys.every(k => verified.has(k))) continue;
    for (const k of keys) (verified.get(k).together ??= []).push({ id, title, story, why });
  }
  for (const item of verified.values()) {
    for (const [field, label] of [['follows','What followed'], ['correctedBy','What changed'], ['escapedBy','Earlier spell']]) {
      const other = verified.get(item[field]);
      if (!other || [other.follows,other.correctedBy,other.escapedBy].includes(item.key)) continue;
      (other.returns ??= []).push({ label, key: item.key });
    }
  }
  return record;
}
