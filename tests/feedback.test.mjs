import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createBook } from '../server/book.mjs';
import { createOrderStore } from '../server/orders.mjs';
import { locate, noteWriter } from '../server/feedback.mjs';

test('a reading attaches to an occurrence in prose, never a quotation, example, broken character or tangent', () => {
  const text = '> for both\n\n`for both`\n\n~~~\nfor both\n~~~\n📚 for both and for both\n\n(';
  assert.throws(() => locate(text, 'for both'), /Repeated/);
  assert.throws(() => locate(text, 'for both', 3), /No such/);
  assert.throws(() => locate(text, '('), /No such/);
  assert.throws(() => locate(text, '\udcda'), /whole character/);
  assert.throws(() => locate('a\u0301','a'), /whole character/);
  assert.throws(() => locate('This order\n\n(\nmore', 'order\n\n(\nmore'), /No such/);
  for (const line of ['‘for both’', '“for both”', '"for both"', "'for both'", '~~for both~~']) {
    assert.throws(() => locate(line, 'for both'), /No such/);
  }
  assert.equal(locate("I’m ready for both", 'for both').start, 10);
  const start = text.lastIndexOf('for both');
  assert.deepEqual(locate(text, 'for both', 2), { start, end: start + 8 });
});

test('an explicitly selected literal can be the entire line Derek sent', () => {
  const line = '`fdb === fbd`';
  assert.deepEqual(locate(line+'\n\n(', line), {start:0, end:line.length});
  for (const text of ['> '+line, 'Try '+line, line+' here', '~~~\n'+line+'\n~~~', '~~'+line+'~~']) {
    assert.throws(() => locate(text, line), /No such/);
  }
  assert.throws(() => locate(line, 'fdb'), /No such/);
  assert.throws(() => locate(line, 'fdb === fbd'), /No such/);
  assert.equal(locate(line+'\n'+line, line, 2).start, line.length + 1);
});

test('a definition that already supplies an aside works without a command-specific text match', t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(rootDir,'terms.md'),'## drift\n\n**Do** · Follow the current. Keep a lookout.\n\n**Where** · “Today drift” and “Today drift (down the coast)” mean the same thing. “Today drift” and “Today drift (until dusk)” do not mean the same thing.\n');
  const book = createBook({stateDir:rootDir,rootDir,profile:{books:[{path:'terms.md'}]}});
  const read = (text, spans) => book.analyze({text,spans}).tokens.filter(t => t.kind === 'implicit');
  assert.equal(read('Today drift (down the coast)').length,1);
  assert.deepEqual(read('Today drift (until dusk)'),[]);
  assert.deepEqual(read('Tomorrow drift (down the coast)'),[]);
  const text = '🌊 drift (Follow the current)';
  const [mark] = read(text);
  assert.equal(text.slice(mark.start,mark.end), '(Follow the current)');
  assert.match(mark.note,/drift/);
  assert.deepEqual(read(text,[{start:3,end:text.length,origin:'transcribed'}]),[]);
  for (const line of ['drift (stay for 2 hours)', 'drift ((Follow the current))', '“drift” (Follow the current)',
      '> drift (Follow the current)', 'drift (Follow the current', '~~drift (Follow the current)~~',
      'drift (Follow the current until dusk)', 'drift (Follow the current!)', 'Books have arrived please open a window']) {
    assert.deepEqual(read(line),[],line);
  }
});

test('notes persist by cast, can be corrected and never migrate to repeated text', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-'));
  const orders = createOrderStore({stateDir});
  const writer = noteWriter(stateDir);
  t.after(() => { writer.close(); orders.close(); fs.rmSync(stateDir, {recursive:true,force:true}); });
  const text = 'Please bring the books\n\n(';
  const messages = [];
  const engine = 'codex', sessionId = 'books', runId = 'r';
  for (let i = 0; i < 2; i++) {
    const castID = randomUUID();
    orders.record({engine,sessionId,runId,startedAt:new Date().toISOString()},text,{castID});
    messages.push({role:'user',text,clientId:castID});
  }
  const cast = writer.find({castID:messages[0].clientId});
  const note = { kind:'implicit', phrase:'the books', note:'We had just picked out two titles.' };
  writer.mark(cast,text,note);
  assert.throws(()=>writer.mark(cast,text,{...note, phrase:'books'}),/overlaps/);
  assert.throws(()=>writer.mark(cast,text+'!',note),/changed/);
  const [a,b] = orders.restore(engine,sessionId,messages);
  assert.equal(a.feedback.tokens[0].note,note.note);
  assert.equal(b.feedback,undefined);
  assert.equal(orders.restore(engine,sessionId,[{...messages[0],text:'Another order'}])[0].feedback,undefined);
  const [before] = orders.changes(runId,0);
  writer.mark(cast,text,{...note,kind:'keep',note:'We mentioned two boxes too.'});
  const [after] = orders.changes(runId,before.id);
  assert.equal(after.feedback.tokens[0].kind,'keep');
  assert.equal(after.castID,messages[0].clientId);
  writer.mark(cast,text,{...note,kind:'clear'});
  assert.equal(orders.restore(engine,sessionId,messages)[0].feedback,undefined);
});

test('a close in rambling keeps both the fixed boundary and the drop question, in stored readings too', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-'));
  const book = createBook({ stateDir, rootDir: stateDir, profile: { syntax: 'derek', books: [] } });
  const orders = createOrderStore({ stateDir });
  const writer = noteWriter(stateDir, book);
  t.after(() => { writer.close(); orders.close(); fs.rmSync(stateDir, { recursive:true, force:true }); });
  const text = 'Keep (for me) ...\n\n(\nthese too) please proceed';
  const start = text.lastIndexOf('(');
  const reading = book.analyze({ text });
  assert.equal(reading.tokens.filter(t => t.kind === 'aside').length, 2);
  assert.deepEqual(reading.tokens.filter(t => t.kind === 'boundary'), [{ kind:'boundary', start, end:start + 1 }]);
  assert.deepEqual(reading.warnings, []);
  for (const input of ['(for me)', 'See\n(aside)', '> (\n> quoted)', '~~~\n(\n~~~', '(\x60aside\x60)']) {
    assert.equal(book.analyze({ text:input }).tokens.some(t => t.kind === 'boundary'), false, input);
  }
  const castID = randomUUID();
  const feedback = { tokens: reading.tokens.filter(t => t.kind !== 'boundary'),
    warnings: [{ start:14, end:17, code:'W205' }] };
  orders.record({ engine:'codex', sessionId:'room', runId:'r' }, text, { castID, feedback });
  const cast = writer.find({castID});
  const check = reader => {
    const [msg] = orders.restore('codex', 'room', [{role:'user',text,clientId:castID}], reader);
    assert.equal(msg.text, text);
    assert.equal(msg.feedback.tokens.filter(t => t.kind === 'boundary').length, 1);
    assert.equal(msg.feedback.tokens.filter(t => t.kind === 'aside').length, 2);
    assert.deepEqual(msg.feedback.warnings, []);
  };
  check(book);
  assert.ok(writer.refresh(cast, text));
  check();
  assert.equal(writer.refresh(cast, text), false);
});

test('a stored order that incorrectly ran through the rest of the message is repaired on return', t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-aside-'));
  const book = createBook({ stateDir, rootDir: stateDir, profile: { syntax:'derek', books: [] } });
  const orders = createOrderStore({ stateDir });
  const writer = noteWriter(stateDir, book);
  t.after(() => { writer.close(); orders.close(); fs.rmSync(stateDir, { recursive:true, force:true }); });
  const text = 'dis(((RE))gard((FOR)))connect\n\n(\nSo try.';
  const castID = randomUUID();
  const saved = {start:22, end:29, kind:'charm', word:'connect'};
  const pause = {start:33, end:35, code:'W205'};
  const feedback = {tokens: [{start:3, end:text.length, kind:'persistent'}, {start:5, end:9, kind:'aside'},
    {start:14,end:21,kind:'persistent'}, saved, {start:31,end:32,kind:'boundary'}],
    warnings: [{start:9,end:10,code:'E102'},{start:21,end:22,code:'E102'},pause]};
  orders.record({ engine:'codex', sessionId:'room', runId:'r' }, text, {castID, feedback});
  const cast = writer.find({castID});
  const check = reader => {
    const [msg] = orders.restore('codex', 'room', [{role:'user',text,clientId:castID}], reader);
    assert.equal(msg.text, text);
    assert.deepEqual(msg.feedback.warnings, [pause]);
    assert.deepEqual(msg.feedback.tokens.map(t => [t.kind, text.slice(t.start,t.end)]), [
      ['aside','(((RE))gard((FOR)))'],['persistent','((RE))'],['persistent','((FOR))'],['charm','connect'],['boundary','(']]);
  };
  check(book);
  assert.ok(writer.refresh(cast, text));
  check();
  assert.equal(writer.refresh(cast, text), false);
});
