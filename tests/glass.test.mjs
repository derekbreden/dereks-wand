import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';

import { createThinkServer } from '../server/app.mjs';
import { dayAndTime, macZone, sameClock } from '../server/clock.mjs';
import {
  cleanReply, createReplyStream, plainError, plainPreview, plainTitle, plainTool, readReply, scratchFolder,
} from '../server/engines/glass.mjs';
import { createLinks } from '../server/engines/links.mjs';
import { readUserMessage } from '../server/engines/user-text.mjs';
import { createLocalFilesHandler } from '../server/local-files.mjs';
import { createRoomReader, withEndings } from '../server/room.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/glass.json', import.meta.url), 'utf8'));
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'think-glass-')));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const place = (name, text = 'x') => {
  const file = path.join(temp, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const UUID = '447d3846-6331-5448-9fea-92d5ee42ab4a';
const page = place(`brain/${UUID}/tesla-lid-shut.html`, '<h1>Lid</h1>');
const picture = place('codex/2026/a picture (1).png');
const plan = place('dev/notebook/PLAN.md', '# Plan\n\nFirst.\n\nThe third thing.\n\n1. One\n2. **Two** more\n3. Three\n');
const screenshot = place('Desktop/Screenshot at 7.31\u202fPM.png');
place('dev/notebook/notes.sqlite3', Buffer.from([1, 0, 2, 0]));
place('dev/notebook/tool.mjs', 'const a = 1;\nconst b = 2;\n');
place('dev/.env', 'SECRET=1');
const desktop = place('Desktop/z to ....png');
const beside = place('elsewhere/visual/index-page.html', '<link rel="stylesheet" href="look.css">');
place('elsewhere/visual/look.css', 'body{}');
place('elsewhere/visual/id_rsa', 'secret');
const log = place(`home/.claude/projects/-dev/${UUID}.jsonl`, '{}');

const mounts = { dev: path.join(temp, 'dev'), brain: path.join(temp, 'brain'), 'brain-cli': path.join(temp, 'brain-cli'), codex: path.join(temp, 'codex') };
const localFiles = createLocalFilesHandler({ mounts, stateDir: path.join(temp, 'state') });
const linksFor = (extra = {}) => createLinks({
  localFiles, cwd: path.join(temp, 'dev/notebook'), engine: 'antigravity', sessionId: UUID, publicUrl: 'https://wand.example', home: path.join(temp, 'home'), ...extra,
});
const links = linksFor();
const clean = (text) => cleanReply(text, { links });

describe('A reply on its way to the glass', () => {
  it('leaves everything the two screens are asked to draw as it was', () => {
    for (const { name, markdown } of fixture.replies) assert.equal(cleanReply(markdown), markdown, name);
  });

  const CASES = [
    ['Codex marks which passage it answers', '(\n\n:codex-annotation{index="1" id="b96a4534-4d48-52a6-9995-4617d38e4f58"}\n\nAnother Claude, given', '(\n\nAnother Claude, given'],
    ['and does it in the middle of a sentence', 'You asked :codex-annotation-1-ref{index="1"}, and yes.', 'You asked, and yes.'],
    ['Codex reports an app step inside its words', 'Before.\n\n::git-commit{cwd="/x" sha="abc"}\n::created-branch{name="a-b"}', 'Before.'],
    ['a task card keeps its words', '::inbox-item{title="Two things" summary="They wait for you."}', '**Two things**\n\nThey wait for you.'],
    ['a review comment keeps its words and its place', `::code-comment{title="[P2] Say it plainly" body="The name is code." file="${path.join(temp, 'dev/notebook/tool.mjs')}" start=2 end=2}`,
      '- **Say it plainly** The name is code. [tool.mjs:2](/api/local/dev/notebook/tool.mjs?line=2#L2)'],
    ['a live page from Antigravity', `See:\n\n<agent-embed src="file://${page}"></agent-embed>\n\nThen`, `See:\n\n![Tesla lid shut](/api/local/brain/${UUID}/tesla-lid-shut.html)\n\nThen`],
    ['a live page from Codex', `(\n\n\ue200visualize\ue202{"path":"${page}"}\ue201`, `(\n\n![Tesla lid shut](/api/local/brain/${UUID}/tesla-lid-shut.html)`],
    ['ChatGPT cites with private characters', 'It is so.\ue200cite\ue202turn0search1\ue201 Next【4†source】.', 'It is so. Next.'],
    ['a picture inside a sentence stands alone', `Look ![Yours [[pft]]](${picture}) there.`, 'Look\n\n![Yours [[pft]]](/api/local/codex/2026/a%20picture%20%281%29.png)\n\nthere.'],
    ['a picture in a table becomes a link', `| a | ![Yours](${picture}) |`, '| a | [Yours](/api/local/codex/2026/a%20picture%20%281%29.png) |'],
    ['a picture that has gone says so', '![Before](/nowhere/before.png)', '*Before: this picture is no longer on the Mac.*'],
    ['a line in a file', `[principle 3](PLAN.md:5) and [the same](file://${plan}#L5)`, '[principle 3](/api/local/dev/notebook/PLAN.md?line=5#L5) and [the same](/api/local/dev/notebook/PLAN.md?line=5#L5)'],
    ['a path in code can be opened', `Read \`${plan}\`.`, `Read [\`${plan}\`](/api/local/dev/notebook/PLAN.md).`],
    ['a page on localhost', 'http://localhost:4777/dev/notebook/PLAN.md is up.', '[PLAN](/api/local/dev/notebook/PLAN.md) is up.'],
    ['a page only the Mac can reach keeps its words', '[Sonnet](http://localhost:3106/parts?view=fit)', 'Sonnet'],
    ['other rooms', `[Polish](conversation://${UUID}), [that](codex://threads/${UUID}) and [the log](file://${log})`,
      `[Polish](/room/antigravity/${UUID}), [that](/room/codex/${UUID}) and [the log](/room/claude/${UUID})`],
    ['a link that goes nowhere is plain words', '[`app.mjs`](nope/app.mjs) and [top](#top) and [mail](mailto:a@b.c)', '`app.mjs` and top and mail'],
    ['a long address', 'See https://example.com/a/very/long/way/to/get/to/the/page.html?x=1.', 'See [example.com/…/page.html](https://example.com/a/very/long/way/to/get/to/the/page.html?x=1).'],
    ['folds stand on their own lines', '<details open><summary><b>What</b> changed</summary>Two **pages**.</details>After', '<details open>\n<summary>**What** changed</summary>\nTwo **pages**.\n</details>\nAfter'],
    ['a new line in a table stays, elsewhere it is one', '| a<br/>b |\n\nc<br>d', '| a<br>b |\n\nc\nd'],
    ['simple HTML', '<div>A <strong>bold</strong> <a href="https://a.b">place</a></div>', 'A **bold** [place](https://a.b)'],
    ['alerts', '> [!WARNING]\n> Careful', '> **Warning**\n> Careful'],
    ['a formula', 'So $\\rightarrow$ it costs $20, $30.', 'So → it costs $20, $30.'],
    ['a helper’s message pasted in', 'Done.\n\n<SYSTEM_MESSAGE>\n[Message] sender=x\n</SYSTEM_MESSAGE>', 'Done.'],
    ['terminal colours', '\u001b[31mred\u001b[0m', 'red'],
    ['coded characters', 'R&amp;D &rarr; &quot;x&quot; &lt;id&gt;', 'R&D → "x" <id>'],
    ['his marks that look like links', '[[Phh]]((Please [[help]](the distinction help and its absence)) here\n\n(\n\n`', '[[Phh]]((Please [[help]](the distinction help and its absence)) here\n\n(\n\n`'],
    ['code is never touched', '```css\na::before{content:"&amp;"}\n\n\n\n<br> file:///x\n```\n\n`<agent-embed src="file://x">` stays', '```css\na::before{content:"&amp;"}\n\n\n\n<br> file:///x\n```\n\n`<agent-embed src="file://x">` stays'],
    ['ordinary signs', 'a < b, std::vector{1}, 3 <4, <id>, 12:30, "x": y & z', 'a < b, std::vector{1}, 3 <4, <id>, 12:30, "x": y & z'],
    ['line endings from Windows', 'One\r\n\r\n\r\nTwo\r\n', 'One\n\nTwo'],
  ];
  for (const [name, given, shown] of CASES) it(name, () => assert.equal(clean(given), shown));

  it('reads the same however the pieces arrive', () => {
    const all = [...CASES.map(([, given]) => given), ...fixture.replies.map((r) => r.markdown), 'Half an emoji 🧙🏽 and\r\nmore'];
    let seed = 7;
    const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
    for (const text of all) {
      const whole = clean(text);
      for (let turn = 0; turn < 40; turn += 1) {
        const stream = createReplyStream({ links });
        let shown = '';
        for (let i = 0; i < text.length;) {
          const size = 1 + random(turn < 10 ? 1 : 9);
          const more = stream.push(text.slice(i, i + size));
          shown += more;
          i += size;
        }
        assert.equal(shown + stream.end(), whole);
      }
    }
  });

  it('says what was done apart from what was said', () => {
    assert.deepEqual(readReply('::browser-complete{title="Checked Voice Memos access"}'), {
      text: '', activities: [{ name: 'Screen', detail: 'Checked Voice Memos access' }],
    });
  });

  it('never takes his words, or an agent’s, for a mark', () => {
    for (const words of [
      'It costs $$ now and $$$ later, or $5–$$6.', 'Wrap it in a <section> and close the <main> yourself.',
      'Call arr[i](obj.key) twice, then list[0](name).', 'A <constructor> and a <toString> are only names.',
      'Set [[a]](( [x and [[b]] too', '5 < 6 and 7 > 2', 'See [1](2) and [a](b c)',
    ]) assert.equal(clean(words), words);
  });

  it('reads the same however it arrives', () => {
    for (const text of ['Say <b> it </b> now', '> [!NOTE] Keep the space\n> here', 'A \x1b[31mred\x1b[0m word', 'Año https://example.com/a.', '<b>Bold</b> <i>and</i> not']) {
      const whole = clean(text);
      for (let cut = 1; cut < text.length; cut += 1) {
        const stream = createReplyStream({ links });
        assert.equal(stream.push(text.slice(0, cut)) + stream.push(text.slice(cut)) + stream.end(), whole, JSON.stringify([text, cut]));
      }
      const stream = createReplyStream({ links });
      assert.equal([...text].map((c) => stream.push(c)).join('') + stream.end(), whole, text);
    }
  });

  it('is never held up by what is in it', () => {
    const many = (text, n) => text.repeat(n);
    const hard = {
      'marks in a title': many('[[a]]((', 200) + many(' [x', 200), 'quotes in quotes': `${many('> ', 24)}words\n${many('>', 3000)} x`,
      'an unfinished tag': `<b${many(' ', 10_000)}x`, 'rows of code': many('| `code` | b |\n', 2000), 'open brackets': many('[a ', 10_000),
      'leading spaces': `${many(' ', 20_000)}x`, stars: many('**a ', 10_000), ticks: many('`a ', 10_000), dollars: many('$a ', 10_000),
      tags: many('<a ', 10_000), pictures: many('![a ', 10_000), markers: `${many('- ', 10_000)}x`, 'one long word': many('a', 200_000),
      'blank lines': `${many('\n', 100_000)}x`, charms: `${many('[[', 10_000)}a`, folds: many('<details><summary>a</summary>\n', 5000),
      paths: `${many('a/b,', 400)} x`,
    };
    // Half a second at the most here. An aide's own tests run several times slower.
    const spent = () => process.cpuUsage().user / 1000;
    for (const [name, text] of Object.entries(hard)) {
      const start = spent();
      const stream = createReplyStream({ links });
      for (let i = 0; i < text.length; i += 7) stream.push(text.slice(i, i + 7));
      stream.end();
      clean(text);
      plainTitle(text);
      plainPreview(text);
      plainTool({ name: 'Read', detail: text });
      plainError(text);
      readUserMessage(text);
      assert.ok(spent() - start < 15_000, `${name} took ${Math.round(spent() - start)} ms`);
    }
  });

  it('keeps two passages apart when a tool runs between them', () => {
    const stream = createReplyStream();
    const shown = stream.push('Let me look.') + stream.pause() + stream.push('Now I see.') + stream.end();
    assert.equal(shown, 'Let me look.\n\nNow I see.');
  });
});

describe('His own words', () => {
  const said = (raw, entry) => readUserMessage(raw, entry);

  it('come out of Codex with the passages he marked', () => {
    const raw = '# Response annotations:\nEach item contains text.\n<response-annotations>\n[{"id":"1","text":"First line.\\n\\nSecond.","annotation":"Yes"},{"id":"2","text":"Third."}]\n</response-annotations>\n\n## My request:\nAre there more?';
    assert.equal(said(raw).text, '> First line.\n> \n> Second.\n\nYes\n\n> Third.\n\nAre there more?');
  });

  it('come out of Codex with the files he attached', () => {
    const raw = "# Files mentioned by the user:\n\n## Shot 1.png: /tmp/Shot 1.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\nwhat is this?";
    assert.deepEqual(said(raw), { text: 'what is this?', files: [{ path: '/tmp/Shot 1.png', name: 'Shot 1.png' }], badge: '' });
  });

  it('stay his after a slash, before a heading he pasted, and around a tag', () => {
    for (const words of [
      '/exit strategy for the lease', '/compact focus on the tests', '/status of the print?', '/resume the work on the lid', '/constructor',
      '/model of the lid', 'Look at this <bash-input>ls</bash-input> in the log', 'What does <pasted_content> do?',
      'Is this right?\n\n# Files mentioned by the user:\n\n## a.png: /tmp/a.png\n\n## My request:\nold words',
    ]) assert.deepEqual(said(words), { text: words, files: [], badge: '' }, words);
    assert.equal(said('<pasted_content id="1">\nPasted.\n</pasted_content id="1">\nMine').text, 'Pasted.\nMine');
    assert.equal(said('<bash-input>ls</bash-input>').text, '! ls');
    for (const [words, badge] of [['/compact', 'Conversation shortened'], ['/autocompact auto', 'Shortening changed'], ['/model claude-opus-5-5[1m]', 'Model: Opus 5.5'], ['/rename Kitchen sink plans', 'Renamed: Kitchen sink plans']]) {
      assert.deepEqual(said(words), { text: '', files: [], badge });
    }
  });

  it('keep what he pointed at when Codex gives it a heading', () => {
    assert.equal(said('# Selected text:\n\nthe old line\n\n## My request for Codex:\nchange it').text, '> # Selected text:\n> \n> the old line\n\nchange it');
  });

  it('come out of Antigravity with the passage he quoted', () => {
    const raw = '<USER_REQUEST>\n@[Quote]\nNo.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n@[Quote] is a [Text Block]:\nIt was mine.\nThe user has uploaded 1 image(s):\n- /b/x/.user_uploaded/media_1.png\n</ADDITIONAL_METADATA>';
    const got = said(raw);
    assert.equal(got.text, '> It was mine.\n\nNo.');
    assert.deepEqual(got.files, [{ path: '/b/x/.user_uploaded/media_1.png', name: 'media_1.png' }]);
    assert.equal(said(`[Continued from antigravity:${UUID}]\n\nYes, push those please.`).text, 'Yes, push those please.');
  });

  it('come out with the pictures he sent from the Wand', () => {
    const raw = 'Look\n\n[Attached files on Mac:\n- a (1).png (image/png, 3 KB): /s/attachments/att_0123456789abcdef/a (1).png]\n(Use your Read tool on any attached image or file path above to inspect it directly.)';
    assert.deepEqual(said(raw), { text: 'Look', files: [{ path: '/s/attachments/att_0123456789abcdef/a (1).png', name: 'a (1).png' }], badge: '' });
  });

  it('are never a helper’s report, a finished task or a handover', () => {
    for (const raw of ['<agent-message from="a1">\nReport', '<task-notification>\nx', 'This session is being continued from a previous conversation that ran out of context. x', '<cross-session-message from="x">hi']) {
      assert.deepEqual(said(raw), { text: '', files: [], badge: '' });
    }
    assert.equal(said('Report', { type: 'user', origin: { kind: 'peer' } }).text, '');
    assert.equal(said('Report', { type: 'attachment', attachment: { origin: { kind: 'task-notification' } } }).text, '');
    assert.equal(said('Mine', { type: 'user', origin: { kind: 'human' } }).text, 'Mine');
  });

  it('are not a setting he changed', () => {
    assert.deepEqual(said('<command-name>/model</command-name><command-args>claude-opus-5-5[1m]</command-args>'), { text: '', files: [], badge: 'Model: Opus 5.5' });
    assert.equal(said('/compact').badge, 'Conversation shortened');
    assert.equal(said('/relay the plan').text, '/relay the plan');
  });

  it('are what he typed in the terminal, pasted or answered', () => {
    assert.equal(said('<bash-input>gh auth status</bash-input><bash-stdout>ok</bash-stdout>').text, '! gh auth status');
    assert.equal(said('<pasted_content id="989e">\nOne\n</pasted_content id="989e">\n\nTwo').text, 'One\n\nTwo');
    assert.equal(said('<send_user_message_question_reply>\n[{"question":"May I?","answer":"Yes"}]\n</send_user_message_question_reply>').text, '> May I?\n\nYes');
  });

  it('keep every character', () => {
    for (const { text } of fixture.his) assert.equal(said(text).text, text);
    assert.equal(said('Dictated · "x"\n\n(').text, 'Dictated · "x"\n\n(');
  });
});

describe('Everything else that is read on the glass', () => {
  it('calls a room by his own first words', () => {
    const titles = [
      ['> `pft` please follow the photos\n> I’ll find the *from*\n\n[[Phh]]((Please [[help]]))', '[[Phh]]((Please [[help]]))'],
      ['Who is my enemy?\n\nDictated · "Who is my enemy"', 'Who is my enemy?'],
      ['> You can take it.\n\nWhat is left behind?\n\nQuote 1 · "Codex"', 'What is left behind?'],
      ['Make Think Dereks Wand\n\n(\n\nInstead of what is now', 'Make Think Dereks Wand'],
      ['Please spell me your axioms so I may respell you mine (', 'Please spell me your axioms so I may respell you mine'],
      ['Who is my enemy? Dictated · "Who is my…', 'Who is my enemy?'],
      ['I *want* **something** in `[[wow]]` (as in you wowed me)', 'I want something in [[wow]] (as in you wowed me)'],
      ['> Only a quote', 'Only a quote'],
      ['fc76798d-7e64-5341-b193-e8d693c9cde7', ''],
      ['Session 40f97a8d', ''],
      ['(', ''],
    ];
    for (const [raw, title] of titles) {
      assert.equal(plainTitle(raw), title);
      assert.equal(plainTitle(plainTitle(raw)), title, 'reading it twice changes nothing');
    }
    assert.equal(plainTitle('', 'Untitled'), 'Untitled');
    assert.ok(plainTitle('word '.repeat(60)).length <= 100);
  });

  it('gives an alert the first words of the reply', () => {
    assert.equal(plainPreview('## Yes\n\n- **Two** [things](https://a.b)\n\n![x](/api/local/a.png)\n\n(\n\nnotes'), 'Yes Two things');
  });

  it('calls a tool by one plain word', () => {
    const tools = [
      [{ name: 'Bash', detail: "/bin/zsh -lc 'cd /Users/me/Developer && git status'" }, 'Command', 'git status'],
      [{ name: 'commandExecution', detail: 'ls /Users/me/Developer' }, 'Command', 'ls ~/Developer'],
      [{ name: 'Read', detail: '/Users/me/Developer/think/AGENTS.md' }, 'File', 'AGENTS.md'],
      [{ name: 'fileChange', detail: '/a/b.md, /c/d.mjs' }, 'Edit', 'b.md, d.mjs'],
      [{ name: 'mcp__a9bb1acd-fa98-4d1f-a765-f1f93b8f778a__search_threads', detail: 'loki' }, 'Search threads', 'loki'],
      [{ name: 'mcp__claude-in-chrome__tabs_context_mcp' }, 'Browser', 'tabs'],
      [{ name: 'subAgentActivity' }, 'Aide', undefined],
      [{ name: 'manage_task', detail: '{"a":1}' }, 'Plan', undefined],
      [{ name: 'Reading the plan', id: 'x', state: 'done' }, 'Reading the plan', undefined],
    ];
    for (const [tool, name, detail] of tools) {
      const shown = plainTool(tool);
      assert.equal(shown.name, name);
      assert.equal(shown.detail, detail);
      assert.equal(shown.id, tool.id);
    }
  });

  it('says what went wrong in words he can act on', () => {
    const errors = [
      ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", 'claude', 'The Mac lost its internet connection, so Claude stopped.'],
      ['agy acp RPC timeout: session/new', 'antigravity', 'Antigravity took too long to start, so your order never reached it.'],
      ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'claude', 'Claude is overloaded right now. Try again in a minute.'],
      ["You've hit your weekly limit · resets Dec 23, 5am · out of usage credits", 'claude', 'You’ve used up this week’s Claude and you’re out of usage credits. It’s back Dec 23 at 5 am.'],
      ["You've hit your weekly limit · resets 5am", 'claude', 'You’ve used up this week’s Claude. It’s back at 5 am.'],
      ["You've hit your weekly limit · resets Dec 23 at 5am (Pacific/Kiritimati) · out of usage credits", 'claude', 'You’ve used up this week’s Claude and you’re out of usage credits. It’s back Dec 23 at 5 am in Kiritimati.'],
      ["You've hit your Fable limit · resets Dec 30 at 4am. Switch to another model, or manage usage credits at https://example.com/usage?from=limit, to continue.", 'claude', 'You’ve used up your Fable. It’s back Dec 30 at 4 am. Another model can go on from here.'],
      ["You've hit your usage limit for GPT-6.3-Astra. Switch to another model now, or try again at 3:14 PM.", 'codex', 'You’ve used up your GPT-6.3-Astra. It’s back at 3:14 pm. Another model can go on from here.'],
      ["You've hit your usage limit. Visit https://example.com/usage to purchase more credits or try again at Dec 30th, 2026 4:00 AM.", 'codex', 'You’ve used up your Codex for now. It’s back Dec 30 at 4 am.'],
      ['', 'codex', 'Codex stopped without saying why.'],
    ];
    for (const [raw, engine, shown] of errors) assert.equal(plainError(raw, engine), shown);
  });

  it('names the limit that ran out, and tells the time by the Mac’s clock now', () => {
    // Five hours, a week and one model are three meters. “For now” beside a
    // week at 9% read to him as being shut out with no reason given.
    const fiveHours = "You've hit your 5-hour limit · resets 8am (America/Chicago) · out of usage credits";
    const shown = 'You’ve used up Claude’s 5-hour limit and you’re out of usage credits. It’s back at 8 am.';
    assert.equal(plainError(fiveHours, 'claude', 'America/Chicago'), shown);
    // Another name for the same clock is not a place away.
    assert.equal(plainError(fiveHours, 'claude', 'US/Central'), shown);
    assert.equal(plainError(fiveHours, 'claude', 'America/Denver'), shown.replace('8 am.', '8 am in Chicago.'));
    assert.equal(plainError("You've hit your 5-hour limit · resets 8am", 'claude'), 'You’ve used up Claude’s 5-hour limit. It’s back at 8 am.');
    assert.equal(plainError("You've hit your session limit · resets 3pm", 'claude'), 'You’ve used up Claude’s session limit. It’s back at 3 pm.');
    // Spelled out, the way the help pages write it, it is still no model’s name.
    assert.equal(plainError("You've hit your five-hour limit · resets 3pm", 'claude'), 'You’ve used up Claude’s five-hour limit. It’s back at 3 pm.');
  });

  it('asks the Mac where it is each time, and never the hour the server started', () => {
    const was = process.env.TZ;
    const link = path.join(temp, 'localtime');
    try {
      // The server stays up while the Mac is carried across a zone line. The
      // system moves its link, and the same running server reads the new zone.
      delete process.env.TZ;
      fs.symlinkSync('/var/db/timezone/zoneinfo/America/Denver', link);
      assert.equal(macZone(link), 'America/Denver');
      fs.rmSync(link);
      fs.symlinkSync('/var/db/timezone/zoneinfo/America/Chicago', link);
      assert.equal(macZone(link), 'America/Chicago');
      // A zone set for this server by name comes first.
      process.env.TZ = 'America/Denver';
      assert.equal(macZone(link), 'America/Denver');
      process.env.TZ = 'America/Chicago';
      assert.equal(plainError("You've hit your 5-hour limit · resets 8am (America/Chicago)", 'claude'), 'You’ve used up Claude’s 5-hour limit. It’s back at 8 am.');
    } finally {
      fs.rmSync(link, { force: true });
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
    assert.ok(sameClock('America/Chicago', 'US/Central'));
    assert.ok(!sameClock('America/Chicago', 'Pacific/Kiritimati'));
    assert.ok(!sameClock('America/Chicago', 'Not/AZone'));
    const at = Date.UTC(2026, 11, 31, 9, 7);
    assert.match(dayAndTime(at, 'America/Chicago'), /^Dec 31, 2026, 3:07\sAM$/);
    assert.match(dayAndTime(at, 'America/Denver'), /^Dec 31, 2026, 2:07\sAM$/);
  });
});

describe('Files a reply points at', () => {
  const ask = (url, headers = {}) => new Promise((resolve) => {
    const res = {
      headers: {}, headersSent: false, body: [],
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      removeHeader(k) { delete this.headers[k.toLowerCase()]; },
      writeHead(status, extra = {}) { this.status = status; for (const [k, v] of Object.entries(extra)) this.setHeader(k, v); this.headersSent = true; },
      write(chunk) { this.body.push(Buffer.from(chunk)); return true; },
      end(chunk) { if (chunk) this.write(chunk); resolve({ status: this.status, headers: this.headers, text: Buffer.concat(this.body).toString() }); },
      on() { return this; }, once() { return this; }, emit() { return true; }, removeListener() { return this; },
    };
    localFiles.handleRequest({ method: 'GET', url, headers }, res, url.split('?')[0]);
  });
  const soon = (ms) => new Promise((go) => { setTimeout(go, ms); });
  const asPage = { accept: 'text/html,application/xhtml+xml' };

  it('open from outside the four folders only at an address the Mac signed', async () => {
    const { url } = links.resolve(desktop);
    assert.match(url, /^\/api\/local\/shown\/[\w-]{27}\.[\w-]+\/z%20to%20\.\.\.\.png$/);
    assert.equal((await ask(url)).status, 200);
    const odd = await ask(links.resolve(screenshot).url);
    assert.equal(odd.status, 200, 'a Mac screenshot keeps the narrow space in its name');
    assert.doesNotMatch(odd.headers['content-disposition'], /[^\x20-\x7e]/);
    const forged = url.replace(/shown\/[\w-]{27}\.[\w-]+/, (m) => `${m.slice(0, 33)}.${Buffer.from(path.join(temp, 'dev/.env')).toString('base64url')}`);
    assert.equal((await ask(forged)).status, 404);
    assert.equal(links.resolve(path.join(temp, 'elsewhere/visual/id_rsa')), null);
    assert.equal(links.resolve(path.join(temp, 'dev/.env')), null);
  });

  it('bring along what a page needs from beside it, and nothing else', async () => {
    const { url } = links.resolve(beside);
    assert.equal((await ask(url.replace('index-page.html', 'look.css'))).status, 200);
    assert.equal((await ask(url.replace('index-page.html', 'id_rsa'))).status, 404);
    assert.equal((await ask(url.replace('index-page.html', '..%2F..%2FDesktop%2Fz'))).status, 404);
    assert.equal((await ask(links.resolve(desktop).url.replace(/[^/]+$/, 'look.css'))).status, 404);
  });

  it('are walled off from his rooms when they come from anywhere else', async () => {
    const { url } = links.resolve(beside);
    const shown = await ask(url, asPage);
    assert.match(shown.headers['content-security-policy'], /^sandbox allow-scripts /);
    assert.doesNotMatch(shown.headers['content-security-policy'], /same-origin/);
    assert.match(shown.text, /^<script>[\s\S]*localStorage[\s\S]*<\/script><link rel="stylesheet"/, 'a page that saves its settings still runs');
    assert.equal(Number(shown.headers['content-length']), Buffer.byteLength(shown.text));
    const odd = place('elsewhere/visual/odd.html', '\uFEFF<!-- é -->\n<!DOCTYPE html>\n<p>é</p>');
    assert.match((await ask(links.resolve(odd).url, asPage)).text, /^\uFEFF<!-- é -->\n<!DOCTYPE html><script>[\s\S]*<\/script>\n<p>é<\/p>$/);
    const drawing = place('elsewhere/a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.match((await ask(links.resolve(drawing).url, asPage)).headers['content-security-policy'], /^sandbox /);
    assert.equal((await ask(`/api/local/brain/${UUID}/tesla-lid-shut.html`, asPage)).headers['content-security-policy'], undefined);
  });

  it('are lent the Wand’s colours on their way out, whichever screen asks', async () => {
    const asked = '<p style="color:var(--foreground)">é</p>';
    for (const url of [links.resolve(place('elsewhere/visual/piece.html', asked)).url, `/api/local/brain/${UUID}/piece.html`]) {
      place(`brain/${UUID}/piece.html`, asked);
      const shown = await ask(url, asPage);
      assert.match(shown.text, /<style>:root\{color-scheme:light dark;[^<]*--foreground:light-dark\([^<]*<\/style><\/head><body><p [^>]*>é<\/p><\/body>/);
      assert.equal(Number(shown.headers['content-length']), Buffer.byteLength(shown.text));
      assert.match(shown.text, /<title>Piece<\/title>/);
      assert.equal((await ask(url)).text, asked, 'a file is handed over as it is');
      assert.equal((await ask(`${url}?raw=1`, asPage)).text, asked);
    }
    // Seven letters and an é, saved long ago as one byte.
    place(`brain/${UUID}/old.html`, Buffer.from('<p>\xe9</p>', 'latin1'));
    assert.equal(Number((await ask(`/api/local/brain/${UUID}/old.html`, asPage)).headers['content-length']), 8);
  });

  it('come back from iCloud without holding anything else up', async () => {
    // A file iCloud has taken off the disk has a size and no blocks. So does this one.
    const away = path.join(temp, 'elsewhere/away.md');
    const { url } = links.resolve(place('elsewhere/away.md', '# Away\n\nIt came back.'));
    fs.rmSync(away);
    fs.closeSync(fs.openSync(away, 'w'));
    fs.truncateSync(away, 24);
    if (fs.statSync(away).blocks) return; // this disk doesn't keep them that way
    const waiting = ask(url, asPage);
    assert.equal((await ask(links.resolve(desktop).url)).status, 200);
    await soon(300);
    fs.writeFileSync(away, '# Away\n\nIt came back.');
    assert.match((await waiting).text, /<h1[^>]*>Away<\/h1>[\s\S]*It came back\./);
    const never = createLocalFilesHandler({ mounts, stateDir: path.join(temp, 'state'), patience: 300 });
    fs.rmSync(away);
    fs.closeSync(fs.openSync(away, 'w'));
    fs.truncateSync(away, 24);
    const answer = await new Promise((resolve) => {
      never.handleRequest({ method: 'GET', url, headers: asPage }, {
        setHeader() {}, writeHead(status) { this.status = status; }, end(text) { resolve([this.status, text]); },
      }, url);
    });
    assert.deepEqual(answer, [503, 'This is in iCloud and still on its way to the Mac. Try again in a minute.']);
  });

  it('open at their first address when their older work is kept in iCloud', async () => {
    const keptRoot = path.join(temp, 'kept');
    const moved = createLocalFilesHandler({ mounts, stateDir: path.join(temp, 'state'), keptRoot });
    const get = (url) => new Promise((resolve) => {
      const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, writeHead(status) { this.status = status; }, on() { return this; }, once() { return this; }, emit() { return true; }, write() { return true; }, end() { resolve([this.status, this.headers['content-security-policy']]); } };
      moved.handleRequest({ method: 'GET', url, headers: asPage }, res, url);
    });
    const link = (from, to) => { fs.mkdirSync(path.dirname(path.join(temp, from)), { recursive: true }); fs.symlinkSync(to, path.join(temp, from)); };
    const page = place(`kept/antigravity/brain/${UUID}/moved.html`, '<img src="near.png">');
    link(`brain/${UUID}/moved.html`, page);
    link(`brain/${UUID}/log.txt`, place(`kept/antigravity/brain/${UUID}/.system_generated/log.txt`, 'its own notes'));
    place('kept/codex/visualizations/2026/09/15/plan.html', '<p>Plan</p>');
    link('codex/2026/09', path.join(keptRoot, 'codex/visualizations/2026/09'));
    link('codex/2026/out', path.join(temp, 'elsewhere/visual'));
    assert.equal(moved.urlFor(path.join(temp, `brain/${UUID}/moved.html`)), `/api/local/brain/${UUID}/moved.html`);
    assert.deepEqual(await get(`/api/local/brain/${UUID}/moved.html`), [200, undefined]);
    assert.deepEqual(await get('/api/local/codex/2026/09/15/plan.html'), [200, undefined]);
    assert.equal((await get(`/api/local/brain/${UUID}/log.txt`))[0], 403);
    assert.equal((await get('/api/local/codex/2026/out/index-page.html'))[0], 403);
  });

  it('have no address when the Mac will not open them, and say so if asked anyway', async () => {
    const shut = place('elsewhere/shut.png', 'png');
    const address = localFiles.urlFor(shut);
    fs.chmodSync(shut, 0);
    try {
      assert.equal(localFiles.urlFor(shut), null);
      const answer = await ask(address);
      assert.deepEqual([answer.status, answer.text], [500, 'This file could not be read.']);
    } finally {
      fs.chmodSync(shut, 0o600);
    }
  });

  it('are looked for again when they were not there yet', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const reader = createRoomReader({ localFiles, attachments: null, linksFor: () => links });
    const late = path.join(temp, 'dev/late.html');
    const read = () => reader.clear([{ role: 'assistant', text: `Open [the page](${late}).` }], { engine: 'claude', sessionId: UUID })[0].text;
    assert.equal(read(), 'Open the page.');
    place('dev/late.html', '<p>Here</p>');
    t.mock.timers.tick(6000);
    assert.equal(read(), 'Open [the page](/api/local/dev/late.html).');
  });

  it('open as a page he can read, at the line he was sent to', async () => {
    const markdown = await ask('/api/local/dev/notebook/PLAN.md?line=5', asPage);
    assert.equal(markdown.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(markdown.text, /<span class="here" id="L5"><\/span>The third thing\./);
    assert.doesNotMatch(markdown.text, /# Plan/);
    const code = await ask('/api/local/dev/notebook/tool.mjs', asPage);
    assert.match(code.text, /<span id="L2">const b = 2;<\/span>/);
    const item = await ask('/api/local/dev/notebook/PLAN.md?line=8', asPage);
    assert.match(item.text, /<li[^>]*><strong><span class="here" id="L8"><\/span>Two<\/strong> more/, 'the line he was sent to stays in its list');
    const linked = place('dev/linked.md', 'See\n\n[the plan](/tmp) here\n\n![A lid](lid.png)\n');
    const at = async (line) => (await ask(`/api/local/dev/${path.basename(linked)}?line=${line}`, asPage)).text.split('<main>')[1];
    assert.match(await at(3), /<span class="here" id="L3"><\/span>/);
    assert.doesNotMatch(await at(3), /<a[^>]*>[^<]*<a/, 'a link stays whole');
    assert.match(await at(5), /<span class="here" id="L5"><\/span>[\s\S]*A lid/);
    assert.doesNotMatch(await at(5), /\u2063|L5L5|alt="[^"]*L5/);
    assert.match((await ask('/api/local/dev/notebook/notes.sqlite3', asPage)).text, /It can’t be shown here/);
    // A page that fetches the same file still gets the file.
    assert.equal((await ask('/api/local/dev/notebook/PLAN.md')).headers['content-type'], 'text/markdown; charset=utf-8');
  });
});

describe('A room, live and from disk', () => {
  it('reads the same once the Mac has read it', () => {
    const reader = createRoomReader({ localFiles, attachments: null, linksFor: () => links });
    const shown = reader.clear([
      { role: 'user', text: 'Look', files: [{ path: desktop, name: 'z to ....png' }] },
      { role: 'assistant', text: '::browser-complete{title="Checked Photos"}', thinking: '' },
      { role: 'assistant', text: 'Here :codex-annotation{index="1"}', thinking: '**Looking**', tools: [{ id: 't', name: 'Bash', detail: 'ls', state: 'done' }] },
      { role: 'assistant', text: '', error: 'API Error: fetch failed' },
      { role: 'assistant', text: '', error: 'API Error: fetch failed' },
      { role: 'user', text: '', badge: 'Model: Opus 5.5' },
      { role: 'user', text: '', files: [{ path: '/gone/x.png', name: 'x.png' }] },
      { role: 'assistant', text: 'Half', thinking: '' },
      { role: 'user', ...readUserMessage('[Request interrupted by user]') },
      { role: 'user', text: 'Go on' },
      { role: 'assistant', text: '', thinking: '', note: 'Stopped before it finished.' },
    ], { engine: 'claude', sessionId: UUID });
    assert.equal(shown.length, 8);
    assert.deepEqual([shown[5].text, shown[5].note], ['Half', 'You stopped this.']);
    assert.equal(shown[7].note, 'Stopped before it finished.');
    assert.equal(shown[0].attachments[0].isImage, true);
    assert.match(shown[0].attachments[0].url, /^\/api\/local\/shown\//);
    assert.equal(shown[0].files, undefined);
    assert.equal(shown[1].text, 'Here');
    assert.deepEqual(shown[1].tools.map((t) => `${t.name} ${t.detail}`), ['Screen Checked Photos', 'Command ls']);
    assert.equal(shown[2].error, 'The Mac lost its internet connection, so Claude stopped.');
    assert.equal(shown[3].badge, 'Model: Opus 5.5');
    assert.equal(shown[4].badge, 'A picture, no longer on the Mac');
  });

  it('sets short notes on the way to an answer apart from the answer', () => {
    const reader = createRoomReader({ localFiles, attachments: null, linksFor: () => links });
    const said = (engine, messages) => reader.clear(messages.map(([text, working]) => (text.startsWith('>>')
      ? { role: 'user', text } : { role: 'assistant', text, thinking: '', ...(working === undefined ? {} : { working }) })),
    { engine, sessionId: UUID }).map((m) => (m.working ? 'note' : m.role === 'user' ? 'his' : 'full'));
    // Claude and Codex say which is which. An answer stays one with a word after it.
    assert.deepEqual(said('codex', [['>> Go'], ['Reading now.', true], ['Here it is.', false], ['Saved.', false]]), ['his', 'note', 'full', 'full']);
    // For the rest, words with more after them were on the way. The newest never are.
    assert.deepEqual(said('antigravity', [['>> Go'], ['Reading now.'], ['Still reading.'], ['>> And?'], ['Reading again.']]), ['his', 'note', 'full', 'his', 'full']);
    assert.deepEqual(said('claude', [['>> Go'], ['Reading now.', true]]), ['his', 'full']);
    // A spell, a table, a picture or a page of words is for him whenever it was said.
    for (const words of ['Two of them hear you.\n\n(\n\nI’ll look.', '| a | b |\n| --- | --- |\n| 1 | 2 |', '## What I found\n\nMore', 'Word '.repeat(150)]) {
      assert.deepEqual(said('codex', [['>> Go'], [words, true], ['Done.', false]]), ['his', 'full', 'full'], words.slice(0, 20));
    }
  });

  it('shows the copy an app kept of a picture whose file has gone', () => {
    const reader = createRoomReader({ localFiles, attachments: null, linksFor: () => links });
    const [sent] = reader.clear([{ role: 'user', text: 'Look', files: [{ path: '/gone/shot.png', name: 'shot.png', kept: 'abc123' }, { path: '/gone/other.png', name: 'other.png' }] }], { engine: 'codex', sessionId: UUID });
    assert.deepEqual(sent.attachments.map((a) => [a.name, a.isImage, a.url]), [['shot.png', true, `/api/sessions/codex/${UUID}/pictures/abc123`]]);
  });

  const time = (seconds) => new Date(Date.UTC(2026, 11, 26, 12, 0, seconds)).toISOString();
  const ending = (more = {}) => ({
    started: Date.parse(time(0)), ended: Date.parse(time(30)), note: 'You stopped this.', error: '', said: '', prompt: 'Go', metadata: { castID: 'C1' }, attachments: [], ...more,
  });
  const his = (text, seconds, more = {}) => ({ role: 'user', text, ts: time(seconds), ...more });
  const its = (text, seconds, more = {}) => ({ role: 'assistant', text, thinking: '', ts: time(seconds), ...more });
  const brief = (messages) => messages.map((m) => [m.role === 'user' ? 'his' : 'its', m.text, m.note || m.error || '']);

  it('says where a reply was cut off, with the words he had already seen', () => {
    const room = [his('Go', 1, { castID: 'c1' }), its('First.\n\nSecond.', 5), his('Next', 60), its('Later.', 70)];
    assert.deepEqual(brief(withEndings(room, [ending({ said: 'First. Second.\n\nThird was half' })])), [
      ['his', 'Go', ''], ['its', 'First.\n\nSecond.', ''], ['its', 'Third was half', 'You stopped this.'], ['his', 'Next', ''], ['its', 'Later.', ''],
    ]);
    // All of it was kept, or the engine's own words can't be matched: never say anything twice.
    for (const said of ['First. Second.', '', 'Something the engine wrote down another way']) {
      assert.deepEqual(brief(withEndings(room, [ending({ said })]))[1], ['its', 'First.\n\nSecond.', 'You stopped this.']);
    }
  });

  it('finds the reply by its time, past what he added while it worked', () => {
    const room = [his('Before', -90), its('Done.', -80), his('Go', 1), its('One.', 5), his('Also this', 9, { badge: 'Sent mid-turn' }), its('Two.', 12), his('Next', 60)];
    assert.deepEqual(brief(withEndings(room, [ending({ said: 'One.\n\nTwo.\n\nThr' })])).slice(3), [
      ['its', 'One.', ''], ['his', 'Also this', ''], ['its', 'Two.', ''], ['its', 'Thr', 'You stopped this.'], ['his', 'Next', ''],
    ]);
  });

  it('keeps an order stopped before the engine wrote it down', () => {
    assert.deepEqual(brief(withEndings([], [ending()])), [['his', 'Go', ''], ['its', '', 'You stopped this.']]);
    const room = [his('Before', -90), its('Done.', -80)];
    assert.deepEqual(brief(withEndings(room, [ending({ note: '', error: 'Claude closed before it finished.' })])).slice(2), [['his', 'Go', ''], ['its', '', 'Claude closed before it finished.']]);
    // An older order than anything here belongs to a part of the room that isn't.
    assert.equal(withEndings([his('Next', 60)], [ending()]).length, 1);
  });

  it('sees that a Claude room broke off, and that it went on', async () => {
    const saved = process.env.HOME;
    process.env.HOME = path.join(temp, 'home');
    const claude = await import('../server/engines/claude.mjs?brokeoff').finally(() => { process.env.HOME = saved; });
    const id = 'e40aede0-2d91-5a4a-ac66-3306ebb17c84';
    const row = async (lines) => {
      place(`home/.claude/projects/-dev/${id}.jsonl`, lines.map((line) => JSON.stringify({ cwd: '/dev', ...line })).join('\n'));
      return (await claude.listSessions({ limit: 50 })).find((s) => s.id === id);
    };
    const said = (content, more = {}) => ({ type: 'assistant', timestamp: time(5), message: { model: 'claude', content: [{ type: 'text', text: content }] }, ...more });
    const asked = { type: 'user', timestamp: time(1), message: { content: 'Permyate more' } };
    const broke = said("You've hit your Fable limit · resets Dec 30 at 4am", { isApiErrorMessage: true });
    const notice = { type: 'user', timestamp: time(9), origin: { kind: 'task-notification' }, message: { content: '<task-notification>\n<status>completed</status>\n</task-notification>' } };
    assert.equal((await row([asked, said('Done.')])).unfinished, undefined);
    assert.equal((await row([asked, said('Reading.'), broke, notice])).unfinished, true);
    assert.equal((await row([asked, broke, { ...asked, timestamp: time(20) }])).unfinished, undefined);
    assert.equal((await row([asked, broke, { ...asked, timestamp: time(20) }, said('Done.')])).unfinished, undefined);
  });

  it('keeps every picture he sent while Claude worked', async () => {
    const saved = process.env.HOME;
    process.env.HOME = path.join(temp, 'home');
    const claude = await import('../server/engines/claude.mjs?pictures').finally(() => { process.env.HOME = saved; });
    const id = 'fb7dafa8-45f3-5a0e-8412-574353094f03';
    const picture = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
    const uuid = (n) => `00000000-0000-4000-8000-00000000000${n}`;
    const lines = [
      { type: 'user', uuid: uuid(1), timestamp: time(1), message: { content: [picture('QUFB')] } },
      { type: 'attachment', uuid: uuid(2), timestamp: time(2), attachment: { type: 'queued_command', prompt: [picture('QkJC')] } },
      { type: 'attachment', uuid: uuid(3), timestamp: time(3), attachment: { type: 'queued_command', prompt: [picture('QkJC')] } },
      { type: 'attachment', uuid: uuid(4), timestamp: time(4), attachment: { type: 'queued_command', prompt: 'And this' } },
      { type: 'user', uuid: uuid(5), timestamp: time(5), message: { content: 'And this' } },
    ];
    place(`home/.claude/projects/-dev/${id}.jsonl`, lines.map((line) => JSON.stringify(line)).join('\n'));
    const messages = await claude.getSessionMessages({ id });
    assert.deepEqual(messages.map((m) => [m.text, m.pictures?.length || 0]), [['', 1], ['', 1], ['And this', 0], ['And this', 0]]);
    assert.equal((await claude.readPicture({ id, picture: `${uuid(2)}-0` })).bytes.toString(), 'BBB');
    assert.equal(await claude.readPicture({ id, picture: `${uuid(9)}-0` }), null);
  });

  // A Wand with a pretend engine, which says what `engine.send` is given.
  async function wand(stateDir, more = {}) {
    const engine = {
      id: 'claude', label: 'Claude', getStatus: async () => ({ id: 'claude', ok: true }), listSessions: async () => [], getSessionMessages: async () => [],
      startTurn: ({ onEvent, sessionId }) => { engine.send = onEvent; return { runId: 'r', sessionId, done: new Promise(() => {}), stop: async () => {} }; }, ...more,
    };
    const app = createThinkServer({ engines: { claude: engine }, stateDir: path.join(temp, stateDir), rootDir: path.join(temp, 'dev'), localMounts: mounts });
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    const call = (method, route, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, 'X-Think-Client': '1' } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      });
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
    const order = async (prompt, extra = {}) => {
      const { status, text } = await call('POST', '/api/chat/send', { engine: 'claude', prompt, ...extra });
      assert.ok(status < 300, text);
      return JSON.parse(text).runId;
    };
    const events = async (id) => [...(await call('GET', `/api/runs/${id}/stream`)).text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
    return { app, engine, call, order, events };
  }

  it('streams nothing raw, and ends with the whole reply', async () => {
    const { app, engine, call, order, events: stream } = await wand('live');
    try {
      // The tunnel keeps a quiet connection for 90 seconds, so the Mac must not be the first to hang up.
      assert.ok(app.server.keepAliveTimeout > 90_000 && app.server.headersTimeout > app.server.keepAliveTimeout);
      const id = await order('> quoted\n\nHow *now*?\n\n(\n\nmore');
      for (const text of ['One :codex-anno', 'tation{index="1" id="a"}. ', 'Two']) engine.send({ type: 'delta', text, block: 1 });
      engine.send({ type: 'tool', id: 't', name: 'Bash', state: 'start', detail: 'cd /x && ls' });
      engine.send({ type: 'delta', text: 'Three [[pft]]', block: 2 });
      engine.send({ type: 'done', text: 'One :codex-annotation{index="1" id="a"}. TwoThree [[pft]]' });
      const events = await stream(id);
      assert.doesNotMatch(JSON.stringify(events), /codex-anno/);
      const said = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
      assert.equal(said, 'One. Two\n\nThree [[pft]]');
      assert.equal(events.find((e) => e.type === 'done').text, said);
      assert.deepEqual(events.filter((e) => e.type === 'tool').map((e) => [e.name, e.detail]), [['Command', 'ls']]);
      assert.ok(events.findIndex((e) => e.type === 'tool') > events.findIndex((e) => /Two$/.test(e.text || '')), 'what was said first is above it');

      const second = await order('Again');
      await call('POST', `/api/runs/${second}/stop`, {});
      assert.match(JSON.stringify(await stream(second)), /"note":"You stopped this\."/);
      assert.equal(JSON.parse((await call('GET', `/api/runs/${second}`)).text).run.note, 'You stopped this.');
    } finally {
      await app.close();
    }
  });

  it('tells the agent where a page he quoted is, and shows him only its title', async () => {
    let told = '';
    const { app, order } = await wand('quoted', { startTurn: ({ prompt }) => { told = prompt; return { done: new Promise(() => {}), stop: async () => {} }; } });
    try {
      const quote = (sourceMessageID, author) => order('This one', { quotes: [{ excerpt: 'Lid', author, sourceMessageID }] });
      await quote(`/api/local/brain/${UUID}/tesla-lid-shut.html`, 'The lid');
      assert.ok(told.endsWith(`Quote 1 · "The lid (${page})"`), told);
      await quote(`/api/local/brain/${UUID}/tesla-lid-shut.html`, 'The lid (tesla-lid-shut.html)');
      assert.ok(told.endsWith(`Quote 1 · "The lid (${page})"`), 'an older iPhone app put the file name there itself');
      await quote('/api/local/dev/.env', 'Codex');
      assert.ok(told.endsWith('Quote 1 · "Codex"'), told);
    } finally {
      await app.close();
    }
  });

  it('is not broken in two by word of how a tool is going', async () => {
    const { app, engine, order, events } = await wand('steady');
    try {
      const id = await order('Go');
      engine.send({ type: 'tool', id: 't', name: 'Bash', state: 'start' });
      engine.send({ type: 'delta', text: 'The answer ', block: 1 });
      engine.send({ type: 'tool', id: 't', name: 'Bash', state: 'start', detail: 'half way' });
      engine.send({ type: 'delta', text: 'is yes.', block: 1 });
      for (const [text, block] of [['First ', 1], ['thought.', 1], ['Second.', 2]]) engine.send({ type: 'thinking', text, block });
      engine.send({ type: 'done' });
      const heard = await events(id);
      const all = (type) => heard.filter((e) => e.type === type).map((e) => e.text).join('');
      assert.equal(all('delta'), 'The answer is yes.');
      assert.equal(all('thinking'), 'First thought.\n\nSecond.');
    } finally {
      await app.close();
    }
  });

  it('is still whole after he stops it, and after the Mac restarts', async () => {
    const sessionId = 'c2d90aa6-7a1b-54cd-a552-80b412322bf0';
    const castID = 'FE181B0C-A6C1-5E5B-9457-1601715F88C8';
    const kept = [];
    const disk = { getSessionMessages: async () => kept };
    const read = async ({ call }) => JSON.parse((await call('GET', `/api/sessions/claude/${sessionId}`)).text).messages;
    const first = await wand('ends', disk);
    try {
      const id = await first.order('Tell me', { sessionId, castID });
      kept.push({ role: 'user', text: 'Tell me', ts: new Date().toISOString() }, { role: 'assistant', text: 'One.', ts: new Date().toISOString() });
      first.engine.send({ type: 'delta', text: 'One.', block: 1 });
      first.engine.send({ type: 'delta', text: 'Two is on its w', block: 2 });
      await first.call('POST', `/api/runs/${id}/stop`, {});
      assert.deepEqual(brief(await read(first)), [['his', 'Tell me', ''], ['its', 'One.', ''], ['its', 'Two is on its w', 'You stopped this.']]);
    } finally {
      await first.app.close();
    }
    // It went away without a word, as when the power goes.
    const list = path.join(temp, 'ends/active-runs.json');
    const saved = JSON.parse(fs.readFileSync(list, 'utf8'));
    const began = new Date().toISOString();
    saved.runs = [{ runId: 'run_2', engine: 'claude', sessionId, castID: 'x', status: 'running', startedAt: began, updatedAt: began }];
    fs.writeFileSync(list, JSON.stringify(saved));
    kept.push({ role: 'user', text: 'And then?', ts: began }, { role: 'assistant', text: 'Then', ts: began });
    const again = await wand('ends', disk);
    try {
      assert.deepEqual(brief(await read(again)).slice(2), [['its', 'Two is on its w', 'You stopped this.'], ['his', 'And then?', ''], ['its', 'Then', 'The Mac restarted before this finished.']]);
    } finally {
      await again.app.close();
    }
  });
});

describe('the rooms on his Desk', () => {
  it('knows the folders agents make for their own tests', () => {
    for (const cwd of ['/tmp', '/private/tmp/claude-501/x', '/var/folders/a/b', '/private/var/folders/a',
      '/Users/example/Library/Application Support/Claude/side-session-notes/a/journeys/reader-folder']) assert.ok(scratchFolder(cwd), cwd);
    for (const cwd of ['', null, '/Users/example/Developer', '/Users/example/Developer/tmp', '/Users/example/Documents/Codex/2026-12-16/i-d-like-to-talk-about',
      '/Users/example/Library/Application Support/Claude/scratch-workspaces/a']) assert.ok(!scratchFolder(cwd), String(cwd));
  });

  it('only shows a room with words in it, as old as its last word', async () => {
    const home = path.join(temp, 'his-home');
    const said = (type, content, timestamp) => JSON.stringify({ type, cwd: '/Users/example/Developer', timestamp, message: { role: type, content } });
    place('his-home/.claude/projects/-Users-d-Developer/old.jsonl', [
      said('user', 'Which pump?', '2026-08-06T20:00:00.000Z'), said('assistant', 'The small one.', '2026-08-06T21:06:00.000Z'),
      JSON.stringify({ type: 'ai-title', aiTitle: 'Pump', sessionId: 'old' })].join('\n'));
    const index = path.join(home, '.local/share/transcript-index/index.db');
    fs.mkdirSync(path.dirname(index), { recursive: true });
    const db = new DatabaseSync(index);
    db.exec(`CREATE TABLE sessions (session_key TEXT, runtime TEXT, session_id TEXT, is_subagent INT, title TEXT, cwd TEXT, started_at TEXT, ended_at TEXT, turn_count INT);
      CREATE TABLE turns (session_key TEXT, seq INT, role TEXT, origin TEXT, text TEXT);`);
    const put = db.prepare("INSERT INTO sessions VALUES ('claude:x','claude',?,0,?,?,'',?,?)");
    put.run('empty', 'Execute sleep command and respond', '', '2026-12-23T10:40:00Z', 0);
    put.run('trial', 'Try the page', '/private/tmp/claude-501/x', '2026-12-23T10:41:00Z', 2);
    put.run('his', 'Wells', '/Users/example/Developer', '2026-12-01T10:41:00Z', 4);
    db.close();
    const read = `const { listSessions } = await import(${JSON.stringify(new URL('../server/engines/claude.mjs', import.meta.url).href)});
      console.log(JSON.stringify(await listSessions({ limit: 20 })));`;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', read], { env: { ...process.env, HOME: home } });
    assert.deepEqual(JSON.parse(stdout).map((s) => [s.title, s.updatedAt.slice(0, 16)]), [['Wells', '2026-12-01T10:41'], ['Pump', '2026-08-06T21:06']]);
  });
});
