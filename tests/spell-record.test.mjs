import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readRecord, readParts, usesWord } from '../server/spell-record.mjs';
import { collect } from '../scripts/spells.mjs';
import { digest, textForEngine } from '../server/orders.mjs';

const row = (at, text, options) => ({ at, room:'codex:1', run:'first', key:String(at), text, ...options });
const only = r => r.parts.filter(p => p.kind === 'spell').map(p => p.text);

test('register and input vary independently. Answer a later request below a paired boundary', () => {
  const lines = ['I can’t help but feel like I’m forgetting something', 'Check the time'];
  for (const line of lines) for (const origin of ['tapped','transcribed','edited_transcript']) {
    const text = line + '\n\n(\nI am speaking fluently) please proceed';
    const [a] = readRecord([row(1, text, {spans:[{ start:0, end:text.length, origin }]})]);
    assert.deepEqual(only(a), [line]);
    assert.equal(a.parts.at(-1).kind, 'ramble');
    assert.equal(a.parts.at(-1).text, 'I am speaking fluently) please proceed');
    for (const p of a.parts) assert.equal(a.text.slice(p.start,p.end), p.text);
  }
});

test('one sentence spoken inside rambling, even if the same words came just before', () => {
  const text = '(\n🪄 Tell them. I will repeat that because that is a spell. Tell them. That was the spell, end spell. Keep going.';
  const spans = [{start:2,end:text.length,origin:'transcribed'}];
  const [a] = readRecord([row(1,text,{spans})]);
  assert.deepEqual(only(a), ['Tell them.']);
  assert.equal(a.parts.find(p => p.kind === 'spell').start, text.lastIndexOf('Tell them.'));
  for (const str of ['(\n“Begin spell. Example. End spell.”','(\nBegin spell. No end','(\n> Begin spell. Example. End spell.']) {
    assert.deepEqual(only({parts:readParts({text:str,spans})}), []);
  }
});

test('a corrected quote reply stays with the original order. The identical words elsewhere keep their own reading', () => {
  const text = '> page 10\n\nWhat edition?\n\n(';
  const card = {id:'q',excerpt:'page 10',replyText:'What edition?'};
  const review = {casts:{b:{correctedBy:'d',follows:'1'}},replies:{q:{cast:'b',kind:'ramble'}}};
  const result = readRecord([row(1,'Finish the index\n\n('),row(2,text,{cast:'b',quotes:[card]}),
    row(3,text,{cast:'c',quotes:[card],room:'codex:2'}),row(4,'please fix\n\n(\nThat was below.',{room:'codex:3',cast:'d'})],review);
  assert.deepEqual(result.map(r => r.kind), ['spell','ramble','spell','spell']);
  assert.equal(result[1].follows, '1');
  assert.equal(result[1].correctedBy, 'd');
  assert.deepEqual(only(result[2]), ['What edition?']);
  assert.equal(result[1].text,text);
});

test('the same quote twice, with a separate general spell, is three independent decisions', () => {
  const quotes = ['one','two'].map(id => ({id,excerpt:'Same',replyText:'Yes.'}));
  const text = '> Same\n\nYes.\n\n> Same\n\nYes.\n\nDo this\n\n(\nMore';
  const [a] = readRecord([row(1,text,{cast:'2',quotes})],
    {replies:{one:{cast:'2',kind:'open'},two:{cast:'2',kind:'ramble'}}});
  assert.deepEqual(a.parts.map(p => p.kind), ['quote','open','quote','ramble','spell','divider','ramble']);
  assert.deepEqual(only(a), ['Do this']);
});

test('comparing names leaves the earlier use in place and allows another order', () => {
  const sample = s => readRecord([row(1, s + '\n\n(')])[0];
  for (const text of ['fdb === fbd', 'fdb or fbd are the combination', 'fbd and fdb mean the same']) {
    assert.deepEqual(only(sample(text)), [text]);
    for (const name of ['fdb','fbd']) {
      assert.equal(usesWord(sample(text), name), false);
      assert.equal(usesWord(sample(text+'. '+name+' here'), name), true);
    }
  }
  assert.equal(usesWord(sample('fdb and fbd on these'), 'fdb'), true);
});

test('find possible calls without truncating a spell at a quoted word', () => {
  const examples = ['The word pft', 'since my last true pft', '“pft”', '"pft"', '\x60pft\x60', '~~pft~~',
    'a pft command', 'pftpmn', 'autocorrect of pft', '> pft', 'No\n\n(\npft'];
  for (const s of examples) assert.equal(usesWord(readRecord([row(1,s+'\n\n(')])[0], 'pft'), false, s);
  const [a] = readRecord([row(1,'pft since my last true pft on Tuesday\n\n(')]);
  assert.ok(usesWord(a,'pft'));
  const [b] = readRecord([row(1,'So, that \x60Thinking.\x60 was what I meant\n\n(')]);
  assert.deepEqual(only(b),['So, that \x60Thinking.\x60 was what I meant']);
  assert.equal(usesWord(b,'Thinking.'),false);
  const [c] = readRecord([row(1,'[[pft]]\n\n(')]);
  assert.ok(usesWord(c,'Pft'));
  assert.ok(!usesWord({...c,mentions:['pft']},'Pft'));
});

test('a queued or immediate Escape belongs to the active spell in one room, as of its own time', () => {
  for (const run of ['first','queued']) {
    const rows = [row(1,'pft\n\n('),row(2,'New\n\n('),row(3,'(\nmore'),row(4,'\x60',{room:'codex:other'}),
      row(5,'\x60',{run}),row(6,'Next\n\n(')];
    const r = readRecord(rows);
    assert.deepEqual(r.map(x => x.kind), ['spell','escaped','ramble','escape','escape','spell']);
    assert.equal(r[1].escapedBy,'5');
    assert.equal(r[4].follows,'2');
    assert.deepEqual(only(r[1]),[]);
    assert.equal(readRecord(rows,{},5)[1].kind,'spell');
  }
  const [first] = readRecord([row(1,'pft\n\n('),row(2,'\x60',{failed:true})]);
  assert.equal(first.kind,'spell');
});

test('no guesses for undivided, quoted, empty, synthetic or unavailable text', () => {
  const source = [row(1,'Keep it small'), row(2,'> Quote\n\n('),row(3,'('),row(4,''),
    row(5,'CREATE FUNCTION\n(\nX\n)',{external:true}),row(6,'',{missing:true})];
  assert.deepEqual(readRecord(source).map(r => r.kind), ['open','quote','other','other','open','missing']);
});

test('collect verified casts once and separate delivery from wording. Reject wrong fingerprints', t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'spell-record-'));
  t.after(() => fs.rmSync(state,{recursive:true,force:true}));
  const index = path.join(state,'index.db');
  const file = path.join(state,'orders.sqlite');
  const orders = new DatabaseSync(file), db = new DatabaseSync(index);
  orders.exec('CREATE TABLE casts(id, run, engine, session, created, prompt, wire, metadata);CREATE TABLE failed_starts(cast); INSERT INTO failed_starts VALUES(3)');
  db.exec('CREATE TABLE turns(session_key,seq,role,origin,timestamp,text)');
  const text = 'Do it\n\n(';
  db.prepare("INSERT INTO turns VALUES('codex:room',1,'user','human','2026-12-26T01:00:00Z',?)").run(text);
  for (let i=1; i<=4; i++) {
    const m = {castID:String(i)};
    if (i===3) m.spans=[{start:0,end:5,origin:'transcribed'}];
    orders.prepare("INSERT INTO casts VALUES(?,'run','codex','room',?,?,?,?)")
      .run(i,i,i<3?'':text,i===4?'bad':digest(textForEngine(text,m)),JSON.stringify(m));
  }
  orders.close(); db.close();
  const original = fs.readFileSync(file);
  const result = collect({state,index,reviews:{}});
  assert.deepEqual(result.map(r => r.kind),['spell','missing','spell','missing']);
  assert.equal(result[2].failed,true);
  assert.deepEqual(fs.readFileSync(file),original);
});

test('missing evidence for a reviewed reply leaves it open and cannot escape an older order', () => {
  const prior = row(1, 'Fix it\n\n(');
  const current = row(2, 'Question?\n\n(', {cast:'c'});
  const escape = row(3, '\x60');
  const result = readRecord([prior, current, escape], {replies:{a:{cast:'c',kind:'ramble'}}});
  assert.deepEqual(result.map(r=>r.kind), ['spell','open','escape']);
  assert.equal(result[1].parts[0].text,current.text);
  assert.match(result[1].why,/verify/);
});

test('archived readings follow the exact words across a reindex and omit changed text', t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'spell-archive-'));
  t.after(() => fs.rmSync(state,{recursive:true,force:true}));
  const index = path.join(state,'index.db');
  const orders = new DatabaseSync(path.join(state,'orders.sqlite')), db = new DatabaseSync(index);
  orders.exec('CREATE TABLE casts(id, run, engine, session, created, prompt, wire, metadata);CREATE TABLE failed_starts(cast)');
  db.exec('CREATE TABLE turns(session_key,seq,role,origin,timestamp,text)');
  const room='codex:room';
  db.prepare("INSERT INTO turns VALUES(?,2,'user','human','2026-12-26T01:00:00Z',?)").run(room,'The earlier spelling');
  orders.close(); db.close();
  const earlier = ['The earlier order','The earlier spelling'].map((s,i)=>({
    room,turn:i+4,starts:'The earlier',fingerprint:digest(s),at:i+1,whole:true,
  }));
  const rows=collect({state,index,reviews:{earlier}});
  assert.deepEqual(rows.map(r=>r.kind),['missing','spell']);
  assert.equal(rows[1].turn,2);
});

test('the reading copy treats all the original words as data, even script markup', async t => {
  const {writePage}=await import('../scripts/spell-page.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spell-copy-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const record = readRecord([row(1, 'Keep </script> $& <img src="x">\n\n(')]);
  const file = writePage(record,{dir,state:dir});
  const html = fs.readFileSync(file,'utf8');
  assert.ok(!html.includes('<img src="x">'));
  const data = JSON.parse(html.match(/id="source">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data.record,record);
  assert.deepEqual(data.media,[]);
  assert.equal(fs.statSync(file).mode & 0o077,0);
});
