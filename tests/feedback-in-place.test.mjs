import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { createOrderStore, textForEngine } from '../server/orders.mjs';
import { noteWriter } from '../server/feedback.mjs';
import { renderUserText, Wand } from '../public/wand.js';

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(),'feedback-room-'));
  const store = createOrderStore({stateDir, transcriptIndex:null});
  const book = {analyze:()=>({tokens:[],warnings:[]})};
  const writer = noteWriter(stateDir, book);
  const previous = new DatabaseSync(path.join(stateDir,'orders.sqlite'),{readOnly:true});
  t.after(()=>{ previous.close();writer.close();store.close();fs.rmSync(stateDir,{recursive:true,force:true}); });
  function sent(text) {
    const castID = randomUUID(), sessionId = randomUUID();
    store.record({engine:'codex',sessionId,runId:randomUUID(),startedAt:new Date().toISOString()},text,{castID});
    const cast = writer.find({castID});
    const old = () => JSON.parse(previous.prepare('SELECT metadata FROM casts WHERE id=?').get(cast.id).metadata);
    const reopen = () => store.restore('codex',sessionId,[{role:'user', text,clientId:castID}],book)[0];
    return {cast,old,reopen};
  }
  return {sent,writer,store};
}

test('the currently serving reader sees the same exact ink as a reopened room without injecting it into his order', t=>{
  const {sent,writer} = fixture(t);
  const text = 'Send both volumes on Tuesday.';
  const {cast,old,reopen}=sent(text);
  assert.equal(old().feedback,undefined);
  writer.mark(cast,text,{kind:'implicit',phrase:'both volumes',note:'You had picked the pair.'});
  assert.match(renderUserText(text,[],[],[],old().feedback),/class="word-ink implicit"[^>]*>both volumes</);
  assert.deepEqual(old().feedback.tokens,reopen().feedback.tokens);
  assert.equal(textForEngine(text,old()),text);
  writer.mark(cast,text,{kind:'keep',phrase:'both volumes',note:'One could go alone.'});
  assert.deepEqual(reopen().feedback.tokens.map(t=>t.kind),['keep']);
  writer.mark(cast,text,{kind:'clear',phrase:'both volumes'});
  assert.equal(old().feedback, undefined);
  assert.equal(reopen().feedback,undefined);
});

test('repeated phrases are independent of a reader deciding what can go, across rooms and both directions', t=>{
  const {sent,store,writer} = fixture(t);
  const first = 'Please open the shop tomorrow';
  const earlier = sent(first);
  for (const text of ['> '+first, '“'+first+'”','`'+first+'`','~~'+first+'~~','Please close the store']) {
    assert.equal(store.read(null,text), undefined);
  }
  const later = sent('📦 Please open the shop tomorrow too');
  const repeat = later.reopen().feedback.tokens[0];
  assert.equal(repeat.repeat,true);
  assert.match(repeat.note,/also wrote/);
  assert.equal(later.reopen().text.slice(repeat.start,repeat.end),first);
  assert.equal(earlier.reopen().feedback.tokens[0].repeat,true);
  writer.refresh(earlier.cast,first);
  assert.equal(writer.refresh(earlier.cast,first),false);
  assert.equal(earlier.old().feedback.tokens.length,1);
  writer.mark(earlier.cast,first,{ kind:'repeat', phrase:'open the shop',note:'In the earlier note you asked when orders could resume.'});
  assert.equal(earlier.reopen().feedback.tokens.length,1);
  assert.match(earlier.old().feedback.tokens[0].note,/earlier note/);
  let title;
  Wand.prototype.openFeedback.call({panelFor: label=>{title=label;}}, {text:first,feedback:earlier.old().feedback},first.indexOf('shop'));
  assert.equal(title,'Your own words');
});

test('catching up while streaming redraws an earlier order in place with no scroll, duplicate or lost reply', () => {
  const js=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const names=['turnOrigins','mapServerMessages','applySessionDataWithActiveRun'];
  const parts=names.map(name=>js.match(new RegExp('^function '+name+'\\([\\s\\S]*?^}', 'm'))[0]);
  const message={role:'user',castID:'abc',text:'my words'};
  const reply={role:'assistant',text:'working',status:'streaming'};
  const state={currentSession:{id:'r'},messages:[message,reply],activeRunId:'a',lastEventId:3,streamSource:{readyState:1}};
  const calls=[];
  const apply=runInNewContext(parts.join('\n')+'\napplySessionDataWithActiveRun',{
    state, EventSource:{CLOSED:2},renderMessages:opts=>calls.push(opts.stickToBottom),updateComposerState(){},renderRoomBarAndTicker(){}
  });
  const feedback={tokens:[{kind:'keep',start:0,end:2,note:'Yours.'}],warnings:[]};
  const data={id:'r',messages:[{...message,castID:'ABC',feedback}],activeRun:{runId:'a',status:'running',lastSeq:3}};
  apply(data);
  apply(data);
  assert.deepEqual(calls,[false]);
  assert.equal(message.feedback,feedback);
  assert.equal(state.messages[1],reply);
  assert.equal(state.lastEventId,3);
});
