import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { digest } from '../server/orders.mjs';
import { YOU_STOPPED } from '../server/engines/user-text.mjs';
import { rawTurns } from '../scripts/order-sources.mjs';
import { collect } from '../scripts/spells.mjs';
import { writePage } from '../scripts/spell-page.mjs';

function fixture(t) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(),'order-sources-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const index = path.join(state, 'index.db');
  const db = new DatabaseSync(index);
  db.exec('CREATE TABLE sessions(session_key,session_id,is_subagent);CREATE TABLE turns(session_key,seq,role,origin,timestamp,text);CREATE INDEX idx_turns_timestamp ON turns(timestamp)');
  db.close();
  const orders = new DatabaseSync(path.join(state, 'orders.sqlite'));
  orders.exec('CREATE TABLE casts(id,run,engine,session,created,wire,prompt,metadata); CREATE TABLE failed_starts(cast,queue); CREATE TABLE endings(run,engine,session,note,error,prompt,metadata)');
  const add = (i,run,words) => orders.prepare("INSERT INTO casts VALUES(?,?,'raw','room',?,?,'',?)")
    .run(i,run,Date.now()+i,digest(words),JSON.stringify({castID:String(i)}));
  const end = (i,run,words,room='room',note='cut off') => orders.prepare("INSERT INTO endings VALUES(?,'raw',?,?,?,?,?)")
    .run(run,room,note,note===YOU_STOPPED ? '' : 'error',words,JSON.stringify({castID:String(i)}));
  fs.mkdirSync(path.join(state,'raw-sessions'));
  const file = path.join(state,'raw-sessions','room.json');
  const save = (id, ...words) => fs.writeFileSync(file,JSON.stringify({id,messages:words.map((text,i) =>
    ({role:i%2?'assistant':'user',text,ts:new Date().toISOString(),thinking:'NEVER SHOW THIS'}))}));
  return {state,index,reviews:{},add,end,save,orders};
}

test('interrupted originals stay separate from starts, different steers, stops, other rooms and a successful repeat', t => {
  const f=fixture(t);
  f.add(1,'a','same'); f.end(1,'a','same');
  f.add(2,'a','steer');
  f.add(3,'b','same'); f.save('room','same','reply');
  f.add(4,'c','changed'); f.end(4,'c','different');
  f.add(5,'d','room'); f.end(5,'d','room','other');
  f.add(6,'e','paused'); f.end(6,'e','paused','room',YOU_STOPPED);
  f.add(7,'f','duplicate'); f.end(8,'f','duplicate');
  f.orders.close();
  const rows=collect(f);
  assert.deepEqual(rows.map(r=>r.kind),['open','missing','open','missing','missing','open','missing']);
  assert.deepEqual(rows.filter(r=>!r.missing).map(r=>r.text),['same','same','paused']);
  assert.equal(rows[0].interrupted,true);
  assert.equal(rows[0].failed,false);
  assert.equal(rows[0].turn,undefined);
  assert.equal(rows[2].turn,1);
  assert.equal(rows[5].stopped,true);
  const html=fs.readFileSync(writePage(rows,{state:f.state,dir:path.join(f.state,'page')}),'utf8');
  assert.doesNotMatch(html,/NEVER SHOW THIS/);
});

test('outside the index both readers use only visible messages in the right room',t=>{
  const f=fixture(t);
  f.add(1,'a','the missing text'); f.add(2,'b','the missing text'); f.end(1,'a','the missing text');
  f.orders.close();
  f.save('other','the missing text','answer');
  assert.deepEqual(rawTurns(f.state,'room'),[]);
  assert.deepEqual(rawTurns(f.state,'../room'),[]);
  f.save('room','the missing text','the finished answer');
  fs.writeFileSync(path.join(f.state,'active-runs.json'),'{"runs":[]}');
  const text=execFileSync(process.execPath,['scripts/recall.mjs','--room','room','--json','--all'],{
    encoding:'utf8',cwd:new URL('..',import.meta.url),
    env:{...process.env,THINK_STATE_DIR:f.state,THINK_TRANSCRIPT_INDEX:f.index,NODE_NO_WARNINGS:'1'}});
  assert.doesNotMatch(text,/NEVER SHOW THIS/);
  const r=JSON.parse(text);
  assert.equal(r.summary.raw,2);
  assert.equal(r.candidates.length,1);
  assert.match(text,/the finished answer/);
  assert.deepEqual(r.incomplete.map(i=>i.cast),[1]);
  assert.equal(r.incomplete[0].seq,undefined);
});

test('an identified Raw message cannot stand in for an earlier order with the same words', t=>{
  const f=fixture(t);
  f.add(1,'early','same'); f.add(2,'late','same');
  f.orders.close();
  fs.writeFileSync(path.join(f.state,'raw-sessions','room.json'),JSON.stringify({
    id:'room',messages:[{ role:'user',clientId:'2',text:'same',ts:new Date().toISOString()}],
  }));
  const [a,b]=collect(f);
  assert.ok(a.missing);
  assert.equal(b.turn,1);
  assert.equal(b.text,'same');
});
