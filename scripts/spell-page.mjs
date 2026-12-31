// A private, static reading copy. The source recordings never enter the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function writePage(record, {
  state = process.env.THINK_STATE_DIR || path.join(os.homedir(), '.local/state/think'),
  dir = path.join(state, 'true-spells'),
} = {}) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const media = [];
  const source = fs.readFileSync(new URL('./spell-page.html', import.meta.url), 'utf8');
  const data = JSON.stringify({record,media}).replaceAll('<', '\\u003c');
  const target = path.join(dir, 'index.html');
  fs.writeFileSync(target + '.new', source.replace('<!--DATA-->', () => data), { mode: 0o600 });
  fs.renameSync(target + '.new', target);
  return target;
}
