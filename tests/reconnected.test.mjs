// Interrupted messages have a second way into the room. A later reading
// belongs to the same occurrence on both paths, even on a successful retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createOrderStore } from '../server/orders.mjs';
import { withEndings } from '../server/room.mjs';
import { noteWriter } from '../server/feedback.mjs';
import { createThinkServer } from '../server/app.mjs';

function setup(t) {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'wand-return-'));
  const orders = createOrderStore({stateDir});
  const writer = noteWriter(stateDir);
  t.after(() => { writer.close(); orders.close(); rmSync(stateDir,{recursive:true,force:true}); });
  let time = Date.now()-6000;
  const sessionId = randomUUID();
  const stamp = at => new Date(at).toISOString();
  const prompt = 'Please try again\n\n(';
  function request({ engine='raw', failed=true, words=prompt, ephemeral=false, folder=stateDir }={}) {
    const castID = randomUUID();
    const run={engine, sessionId, runId:randomUUID(), prompt:words, cwd:folder, options:{ephemeral},
      metadata:{castID}, startedAt:stamp(time), finishedAtMs:time+200, opensRoom:time===first};
    orders.record(run, words, run.metadata);
    if (failed) orders.cutOff(run,{error:'No return',said:'Part way'});
    time+=700;
    return {castID, text:words, role:'user', ts:stamp(run.finishedAtMs)};
  }
  const first=time;
  function mark(r, note) {
    writer.mark(writer.find({castID:r.castID}), r.text, {kind:'repeat',phrase:'try',note});
  }
  function history(messages=[],engine='raw') {
    const restored=orders.restore(engine,sessionId,messages);
    return withEndings(restored,orders.endings(engine,sessionId),{complete:engine==='raw'});
  }
  return {orders,writer,sessionId,stateDir,request,mark,history};
}

for (const engine of ['raw','codex','claude','antigravity']) {
  test(engine+' shows a reading added after the run broke off and its later revision', t=>{
    const {request,mark,history}=setup(t);
    const first=request({engine});
    const second=request({engine});
    mark(first,'earlier'); mark(second,'later');
    const read=()=>history([],engine).filter(r=>r.role==='user').map(r=>[r.castID,r.feedback?.tokens[0]?.note]);
    assert.deepEqual(read(),[[first.castID,'earlier'],[second.castID,'later']]);
    mark(first,'reconsidered');
    assert.deepEqual(read(),[[first.castID,'reconsidered'],[second.castID,'later']]);
  });
}
for(const fails of [[true,false],[false,true],[true,false,true],[false,true,false]]) {
  test('Raw keeps each occurrence and the right answer on reopening '+fails.join('/'),t=>{
    const {request,history,mark}=setup(t);
    const saved=[], expected=[];
    for (const [i, failed] of fails.entries()) {
      const item=request({failed});
      mark(item,'order '+i);
      if(!failed) saved.push({role:'user',text:item.text,ts:item.ts},{role:'assistant',text:'Got it',ts:item.ts});
      expected.push([item.castID,'order '+i],[undefined,failed?'Part way':'Got it']);
    }
    for(let attempt=0;attempt<2;attempt++)
      assert.deepEqual(history(saved).map(m=>[m.castID,m.role==='user'?m.feedback?.tokens[0]?.note:m.text]),expected);
  });
}
test('no migration of marks when the ending does not verify',t=>{
  const {request,history,mark,stateDir}=setup(t);
  const item=request();
  mark(item,'should not appear');
  const db=new DatabaseSync(path.join(stateDir,'orders.sqlite'));
  db.exec("UPDATE endings SET prompt='other'"); db.close();
  assert.equal(history()[0].feedback,undefined);
});
test('a Raw room with no saved answer can be opened from the Desk, archived and restored without a replay',async t=>{
  const {request,sessionId,stateDir,mark}=setup(t);
  const r=request(); mark(r,'seen again');
  const raw={id:'raw',listSessions:async()=>[],getSessionMessages:async()=>[],startTurn:()=>assert.fail('replayed')};
  const app=createThinkServer({rootDir:stateDir,stateDir,port:0,engines:[raw]});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+app.server.address().port;
  const get=async (op,post=false)=>{
    const res=await fetch(origin+'/api/sessions'+op,post?{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'}:{});
    assert.ok(res.ok);return res.json();
  };
  try {
    const list=async()=> (await get('?engine=raw')).sessions.map(x=>[x.id,x.unfinished]);
    const detail='/raw/'+sessionId;
    assert.deepEqual(await list(),[[sessionId,true]]);
    assert.equal((await get(detail)).messages[0].feedback.tokens[0].note,'seen again');
    await get(detail+'/archive',true);
    assert.deepEqual(await list(),[]);
    await get(detail+'/unarchive',true);
    assert.deepEqual(await list(),[[sessionId,true]]);
  } finally {await app.close();}
});

test('only interrupted, persistent Raw rooms with no saved turns need a Desk entry', t=>{
  const a=setup(t);
  a.request({ephemeral:true});
  assert.deepEqual(a.orders.interruptedRawRooms(),[]);
  const b=setup(t);
  b.request({engine:'claude'});
  assert.deepEqual(b.orders.interruptedRawRooms(),[]);
  const c=setup(t);
  c.request(); c.request();
  assert.deepEqual(c.orders.interruptedRawRooms().map(x=>x.cwd),[c.stateDir]);
  assert.ok(!('rawFolder' in c.history()[0]));
  c.request({failed:false});
  assert.deepEqual(c.orders.interruptedRawRooms(),[]);
  c.request();
  assert.deepEqual(c.orders.interruptedRawRooms(),[]);
});

test('later Raw answers can keep their own identity even in a short excerpt',t=>{
  const {request,history,mark}=setup(t);
  const first=request({failed:false}),second=request({failed:false});
  mark(first,'this one');mark(second,'that one');
  const messages=history([{text:first.text,ts:first.ts,role:'user',clientId:first.castID}]);
  assert.equal(messages[0].feedback.tokens[0].note,'this one');
  assert.equal(messages[0].clientId,undefined);
});

test('a reader still serving the old room gets later markings and their removal, even after a race at the end',t=>{
  const {request,mark,writer,stateDir}=setup(t);
  const r=request();
  const db=new DatabaseSync(path.join(stateDir,'orders.sqlite'));
  t.after(()=>db.close());
  const snapshot=()=>JSON.parse(db.prepare('SELECT metadata FROM endings').get().metadata);
  const saved=snapshot();
  mark(r,'added after the interruption');
  assert.equal(snapshot().feedback.tokens[0].note,'added after the interruption');
  db.prepare('UPDATE endings SET metadata=?').run(JSON.stringify(saved));
  const cast=writer.find({castID:r.castID});
  assert.ok(writer.refresh(cast,r.text));
  assert.equal(snapshot().feedback.tokens[0].note,'added after the interruption');
  assert.equal(writer.refresh(cast,r.text),false);
  writer.mark(cast,r.text,{kind:'clear',phrase:'try'});
  assert.deepEqual(snapshot(),saved);
  db.exec("UPDATE endings SET prompt='something else'");
  mark(r,'the wrong copy');
  assert.deepEqual(snapshot(),saved);
});
