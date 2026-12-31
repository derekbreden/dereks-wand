import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { collect } from '../scripts/spells.mjs';
import { leads, matchOrders, ordersIn } from '../scripts/recall.mjs';
import { digest } from '../server/orders.mjs';
import { queueTimes, queuedAt } from '../scripts/queued-time.mjs';

const stateFor = t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(),'queued-time-'));
  t.after(() => fs.rmSync(state,{force:true,recursive:true}));
  return state;
};
const openEvents = state => {
  const db = new DatabaseSync(path.join(state,'attention.sqlite'));
  db.exec('CREATE TABLE events(seq INTEGER PRIMARY KEY,kind,app,client,engine,session,at,detail,target)');
  const put = db.prepare("INSERT INTO events(kind,app,client,engine,session,at,detail,target) VALUES(?,'wand',?,'codex',?,?,?,?)");
  return {
    send:(id,at,room='room')=>put.run('cast','Mac',room,at,JSON.stringify({castID:id}),'queue'),
    accept:(id,at,client='Mac')=>put.run('action',client,'room',at,JSON.stringify({castID:id}),'Cast accepted'),
    close:()=>db.close()
  };
};
test('only a uniquely matched, accepted queue event can advance the time of a saved order', t => {
  const state = stateFor(t);
  assert.equal(queueTimes(state).size,0);
  const events = openEvents(state);
  for(const id of ['a','b','c','d','e'])events.send(id,10);
  events.accept('A',11);
  events.accept('b',11,'iPhone');
  events.send('c',12);
  events.accept('c',13);
  events.accept('d',9);
  events.close();
  const times=queueTimes(state);
  assert.equal(times.size,1);
  const cast={engine:'codex',session:'room',created:20};
  assert.equal(queuedAt(times,cast,'a'),10);
  for(const changes of [{engine:'claude'},{session:'other'},{failed:true},{created:8}])
    assert.equal(queuedAt(times,{...cast,...changes},'a'),undefined);
});

test('a queued correction predates the answer even if the transcript puts it afterwards', t => {
  const state=stateFor(t), index=path.join(state,'index.db');
  const orders=new DatabaseSync(path.join(state,'orders.sqlite')), db=new DatabaseSync(index);
  orders.exec('CREATE TABLE casts(id,run,engine,session,created,prompt,wire,metadata);CREATE TABLE failed_starts(cast,queue)');
  db.exec('CREATE TABLE turns(session_key,seq,role,origin,timestamp,text)');
  const events=openEvents(state);
  events.send('second',20);
  events.accept('second',21);
  events.close();
  const line='Bring this whole day back into the comparison';
  const rows=[];
  const say=(seq,role,when,text,id) => {
    const timestamp=new Date(when).toISOString();
    if (id) orders.prepare("INSERT INTO casts VALUES(?,?,'codex','room',?,'',?,?)")
      .run(seq,id,when-1,digest(text),JSON.stringify({castID:id}));
    db.prepare("INSERT INTO turns VALUES('codex:room',?,?,'human',?,?)").run(seq,role,timestamp,text);
    rows.push({session_key:'codex:room',role,seq,text,timestamp});
  };
  say(1,'user',10,'First order\n\n(','first');
  say(2,'assistant',30,line);
  say(3,'user',40,line+'\n\n(','second');
  say(4,'assistant',45,'Another answer with entirely different words');
  say(5,'user',50,'Another answer with entirely different words\n\n(','third');
  orders.close();db.close();
  const before=collect({state,index,reviews:{},before:25});
  assert.deepEqual(before.map(r=>r.at),[9,20]);
  assert.equal(before[1].recordedAt,39);
  assert.equal(before[1].transcriptAt,40);
  assert.equal(collect({state,index,reviews:{},before:20}).length,1);
  const {casts}=ordersIn(state,0);
  matchOrders(casts,rows,[]);
  const [later,first]=leads(rows,[],{all:true});
  assert.equal(first.later,'');
  assert.ok(first.sentBeforeAnswer.includes(line));
  assert.equal(first.passages[0].hits.length,0);
  assert.ok(later.later.includes('Another answer'));
  assert.equal(later.passages[0].hits[0].kind,'repeated in later words');
  assert.equal(leads(rows,[]).length,1);
  assert.equal(leads(rows,[])[0].seq,2);
});
