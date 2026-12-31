import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDraftManager, dressPage, folderName, newDraftFolderPath, readableLines, renderInlineMarkdown, renderMarkdown } from '../public/think-client.js';
import { renderReply, renderUserText } from '../public/wand.js';

const { replies, his, unsent } = JSON.parse(readFileSync(new URL('./fixtures/glass.json', import.meta.url), 'utf8'));

test('the Desk distinguishes new and older unsent drafts in one folder across devices', () => {
  const drafts = createDraftManager();
  drafts.mergeServer(Object.fromEntries(unsent.map(({ key, text }) => [key, { text, updatedAt: 1 }])));
  for (const { key, folder, text } of unsent) {
    assert.equal(newDraftFolderPath(key), folder);
    assert.equal(drafts.get(key).text, text);
    const fresh = drafts.newKey(folder);
    assert.equal(drafts.has(fresh), false);
    assert.notEqual(fresh, drafts.newKey(folder));
    assert.equal(newDraftFolderPath(fresh), folder);
  }
});

const TAG = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>/gy;
const VOID = new Set(['br', 'hr', 'img', 'input', 'wbr']);
const INLINE = new Set(['a', 'button', 'code', 'del', 'em', 'img', 'input', 'span', 'strong', 'wbr']);
const ENTITY = { lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };
const plain = (text) => text.replace(/&(lt|gt|quot|#39|amp);/g, (_, name) => ENTITY[name]);

// Reads the page the way eyes do: words in order, list numbers drawn, closed folds shut.
function look(html) {
  const seen = { shown: '', folded: '', tags: [] };
  const open = [];
  const write = (text) => { seen[open.some((tag) => tag.shut) ? 'folded' : 'shown'] += text; };
  for (let i = 0; i < html.length; ) {
    if (html[i] !== '<') {
      const end = html.indexOf('<', i) < 0 ? html.length : html.indexOf('<', i);
      assert.doesNotMatch(html.slice(i, end), /&(?!(?:lt|gt|quot|#39|amp);)/, 'an unescaped &');
      write(plain(html.slice(i, end)));
      i = end;
      continue;
    }
    TAG.lastIndex = i;
    const [whole, closing, name, rest] = TAG.exec(html) || assert.fail(`raw HTML at: ${html.slice(i, i + 60)}`);
    i += whole.length;
    if (closing) {
      const was = open.pop();
      assert.equal(name, was?.name, `<${was?.name}> closed by </${name}>`);
      if (!INLINE.has(name)) write('\n');
      continue;
    }
    const attributes = Object.fromEntries([...rest.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map(([, key, value = '']) => [key, plain(value)]));
    const parent = open.at(-1);
    if (!INLINE.has(name)) write('\n');
    if (parent?.name === 'ol' && name === 'li') {
      parent.number = Number(attributes.value ?? (parent.number === undefined ? attributes.value ?? parent.attributes.start ?? 1 : parent.number + 1));
      write(`${parent.number}. `);
    }
    const tag = { name, attributes, shut: parent?.name === 'details' && name !== 'summary' && !('open' in parent.attributes) };
    seen.tags.push(tag);
    if (!VOID.has(name)) open.push(tag);
  }
  assert.deepEqual(open.map((tag) => tag.name), [], 'left open');
  return seen;
}

function inOrder(text, expected, where) {
  let from = 0;
  for (const words of expected) {
    const at = text.indexOf(words, from);
    assert.ok(at >= 0, `${where}: “${words}” is missing or out of order in:\n${text}`);
    from = at + words.length;
  }
}

const has = (seen, key, value) => seen.tags.some((tag) => tag.attributes[key] === value);

for (const sample of replies) {
  test(`reply: ${sample.name}`, () => {
    const seen = look(renderMarkdown(sample.markdown));
    inOrder(seen.shown, sample.shows, 'shown');
    inOrder(seen.folded, sample.folded || [], 'inside a fold');
    for (const words of sample.folded || []) assert.ok(!seen.shown.includes(words), `“${words}” should wait inside its fold`);
    for (const words of sample.never) assert.ok(!`${seen.shown}${seen.folded}`.includes(words), `“${words}” reached the glass:\n${seen.shown}${seen.folded}`);
    if (sample.picture) assert.ok(has(seen, 'data-picture', sample.picture) && has(seen, 'src', sample.picture), 'the picture is drawn');
    if (sample.visual) assert.ok(has(seen, 'data-visual', sample.visual), 'the page itself is drawn');
    if (sample.room) assert.ok(has(seen, 'data-room', sample.room), 'the room is a place to go');
  });

  test(`while it arrives: ${sample.name}`, () => {
    for (let n = 1; n <= sample.markdown.length; n += 1) {
      const so_far = sample.markdown.slice(0, n);
      const seen = look(renderMarkdown(so_far, { live: true }));
      for (const words of sample.never) {
        assert.ok(!`${seen.shown}${seen.folded}`.includes(words), `“${words}” flashed after:\n${so_far}\n---\n${seen.shown}${seen.folded}`);
      }
    }
  });
}

for (const sample of his) {
  test(`his: ${sample.name}`, () => {
    const seen = look(renderUserText(sample.text));
    inOrder(seen.shown, sample.shows, 'shown');
    for (const words of sample.never || []) assert.ok(!seen.shown.includes(words), `“${words}” reached the glass`);
  });
}

/* ---------- Nothing but words, and only the places the contract allows ---------- */

const TAGS = new Set(('a blockquote br button code del details div em figcaption figure h1 h2 h3 h4 h5 h6 hr img input li ol p pre ' +
  'span strong summary table tbody td th thead tr ul wbr').split(' '));
const NAMES = new Set(('alt aria-label checked class data-copy-code data-picture data-room data-visual disabled href loading open rel ' +
  'src start style target type value').split(' '));
const PLACE = /^(?:https?:\/\/|\/api\/(?:local|attachments)\/|\/room\/[\w-]+\/[\w.-]+$)/;

function safe(html) {
  const seen = look(html);
  for (const { name, attributes } of seen.tags) {
    assert.ok(TAGS.has(name), `<${name}> came through`);
    for (const [key, value] of Object.entries(attributes)) {
      assert.ok(NAMES.has(key), `${key}="${value}" came through on <${name}>`);
      if (['href', 'src', 'data-picture', 'data-visual'].includes(key)) {
        assert.match(value, PLACE);
        if (value.startsWith('/')) assert.doesNotMatch(value, /\.\.\//);
      }
      if (key === 'style') assert.match(value, /^--(?:digits|columns):\d+$/);
    }
  }
  return seen;
}

const attacks = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<svg/onload=alert(1)><iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '[tap](javascript:alert(1)) [tap](JaVaScRiPt:alert(1)) [tap](data:text/html,<script>alert(1)</script>) [tap](vbscript:x)',
  '[tap](//example.com/x) [tap](/api/local/../server/app.mjs) [tap](/api/local/%2e%2e/x) [tap](/api/sessions/claude/x) [tap](/room/claude/x/../../api)',
  '[tap](https://example.com/"onmouseover="alert(1)) https://example.com/"onmouseover="alert(1)" <https://example.com/"onclick=alert(1)>',
  '[tap](<https://example.com/" onclick="alert(1)>) [a](https://example.com "x" onclick="alert(1)")',
  '![a" onerror="alert(1)](/api/local/dev/a.png)',
  '![<img src=x onerror=alert(1)>](/api/local/dev/a.png" onerror="alert(1))',
  '![page" onload="alert(1)](/api/local/dev/a.html)',
  '![x](javascript:alert(1))',
  '<details ontoggle=alert(1)>\n<summary>x</summary>\nwords\n</details>',
  '<details>\n<summary><img src=x onerror=alert(1)></summary>\n<script>alert(1)</script>\n</details>',
  '```sh" onmouseover="alert(1)\n</code></pre><script>alert(1)</script>\n```',
  '| a | b |\n| --- | --- |\n| <br onclick=alert(1)> | <b onclick=alert(1)>x</b> |',
  '- [x" onclick="alert(1)] not a box\n- [ ] <script>alert(1)</script>',
  '<agent-embed src="javascript:alert(1)"></agent-embed>',
  '<agent-embed src="/api/local/dev/a.html" onclick="alert(1)"></agent-embed>',
  '# <script>alert(1)</script>\n> <script>alert(1)</script>\n1. <script>alert(1)</script>',
  '`<script>alert(1)</script>` **<script>alert(1)</script>** ~~<script>alert(1)</script>~~',
];

test('nothing in a reply becomes the page’s own', () => {
  for (const attack of [...attacks, attacks.join('\n\n'), ...replies.map((sample) => sample.markdown)]) {
    safe(renderMarkdown(attack));
    safe(renderInlineMarkdown(attack.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])));
    for (let n = 0; n <= attack.length; n += 7) safe(renderMarkdown(attack.slice(0, n), { live: true }));
  }
  for (const attack of attacks) assert.doesNotMatch(renderReply(`A\n(\n${attack}`) + renderReply(attack) + renderUserText(attack), /<(?:script|iframe|img src=x|b )/);
});

test('a refused link keeps its words, and its words say no more than that', () => {
  const seen = safe(renderMarkdown('Read [the plan](docs/plan.md), [this](javascript:alert(1)) or [that](/api/local/dev/a.md).'));
  assert.equal(seen.shown.trim(), 'Read the plan, this or that.');
  assert.deepEqual(seen.tags.filter((tag) => tag.name === 'a').map((tag) => tag.attributes.href), ['/api/local/dev/a.md']);
});

test('a reply can’t stand in for a block drawn elsewhere in it', () => {
  const fake = '\u0000BLOCK0\u0000';
  const seen = safe(renderMarkdown(`before\n\n${fake}\n\n\u0000BLOCK1\u0000\n\n\`\`\`js\nconst once = 1;\n\`\`\`\n\n${fake}`));
  assert.equal(seen.tags.filter((tag) => tag.name === 'pre').length, 1);
  assert.equal(seen.shown.split('const once = 1;').length, 2);
  assert.equal(seen.shown.split('BLOCK0').length, 3);
});

test('names, sums and his own marks stay whole', () => {
  for (const words of ['__init__', 'snake_case_name', '2 * 3 * 4', '5*3 and 6*2', '[[word]]', '[[word]](said this way)', '((once))', 'a ` alone', 'C:\\Users', '~/Developer', 'x < y && y > z', '~5 to ~6']) {
    assert.equal(look(renderMarkdown(words)).shown.trim(), words);
  }
  assert.match(renderMarkdown('He wrote **“word.”**—and **(this)**and *once*s'), /<strong>“word.”<\/strong>—and <strong>\(this\)<\/strong>and <em>once<\/em>s/);
  assert.match(renderMarkdown('~~the impulse~~'), /<del>~~the impulse~~<\/del>/);
});

test('two or three columns fit a phone, and more can scroll', () => {
  const table = (n) => ['h', '---', 'c'].map((cell) => `| ${Array(n).fill(cell).join(' | ')} |`).join('\n');
  for (const n of [2, 3]) assert.match(renderMarkdown(table(n)), /class="md-table-wrap fits"/);
  assert.match(renderMarkdown(table(4)), /class="md-table-wrap"/);
});

test('a line to quote reads as it does on the page and points at the reply’s own line', () => {
  const reply = ['# The **plan**', '', '> 1. [first](https://example.com)', '| a | b |', '| --- | --- |', '```sh', 'npm test', '```', '<details>', '<summary>More</summary>', '![A picture](/api/local/dev/a.png)'];
  const lines = readableLines(reply.join('\n')).filter(({ html }) => html);
  assert.deepEqual(lines.map(({ at, html }) => [at, look(html).shown]),
    [[0, 'The plan'], [2, '1. first'], [3, 'a · b'], [6, 'npm test'], [9, 'More'], [10, 'A picture']]);
});

/* ---------- The spell card and his own bubble ---------- */

test('a passage he is quoted in a spell loses its mark and keeps its line', () => {
  const html = renderReply('> `pft` please\nFound.\n(\nnotes');
  assert.match(html, /class="spell-line quoted"[^>]*data-line="0"[^>]*><code>pft<\/code> please</);
  assert.match(html, /class="spell-line"[^>]*data-line="1"[^>]*>Found\.</);
});

test('while a reply arrives, a last ( waits to see whether it is alone', () => {
  assert.doesNotMatch(renderReply('Found it.\n(', '', true), /spell-card|>\(</);
  assert.match(renderReply('Found it.\n(\n', '', true), /spell-card/);
  assert.doesNotMatch(renderReply('Found it.\n((like this', '', true), /spell-card/);
});

test('his words are his exact characters', () => {
  const his = '*wow* `a` ~~b~~ [[c]](d) <e> & "f" \'g\'\n1. h\n   # i\n>j\n|k|l|\n---';
  const html = renderUserText(his);
  assert.equal(plain(html.replace(/<[^>]*>/g, '')), his);
  assert.doesNotMatch(html, /<(?:em|code|del|a|ol|h1|table|hr|blockquote)\b/);
  assert.match(renderUserText('> once\n> > twice\n\nYes.'), /<blockquote class="sent-quote first">once\n?<blockquote class="sent-quote last">twice<\/blockquote><\/blockquote>Yes\./);
});

/* ---------- Pages made for another app's chat ---------- */

test('a page that counts on another app’s colours is lent the Wand’s, once', () => {
  const whole = dressPage('<!DOCTYPE html>\n<html lang="en">\n<head>\n<style>:root{--card:gold}</style></head><body><header>Hi</header><b style="color:var(--foreground);background:var(--chart-1)">x</b></body></html>');
  assert.match(whole, /^<!DOCTYPE html>\n<html lang="en">\n<head><style>:root\{color-scheme:light dark;[^<]*--foreground:light-dark\(#\w+,#\w+\)[^<]*--chart-1:/);
  assert.ok(whole.indexOf('--card:gold') > whole.indexOf('--card:light-dark'), 'the page’s own colours win');
  const piece = dressPage('<section><button class="btn">Go</button><p style="color:var(--viz-series-1)">$& $1</p></section>');
  assert.match(piece, /^<!doctype html><html><head>.*\.btn.*<body><section>/s);
  assert.ok(piece.includes('$& $1'));
  for (const page of [whole, piece]) assert.equal(dressPage(page), page);
  for (const page of [
    '<html><style>:root{--foreground:#111}p{color:var(--foreground)}</style></html>',
    '<html><head><link rel="stylesheet" href="/site.css"></head><p style="color:var(--accent)">his own site</p></html>',
    '<p style="color:var(--accent)">x</p><script>document.body.style.setProperty("--accent", "red")</script>',
    '<p>var(--mine)</p>', '',
  ]) assert.equal(dressPage(page), page);
});

test('a folder an app made for one chat is called no folder', () => {
  assert.equal(folderName('/Users/example/Developer/example-app'), 'example-app');
  assert.equal(folderName('/Users/example/Documents/Codex/notes'), 'notes');
  assert.equal(folderName('/Users/example/Documents/Codex/2026-12-16/i-d-like-to-talk-about'), 'No folder');
  assert.equal(folderName('/Users/example/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-12-03-7cf3a2'), 'No folder');
});
