import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { receiptGaps } from '../scripts/accepted.mjs';

function fixture(t) {
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'accepted-'));
  const db=new DatabaseSync(path.join(state,'attention.sqlite'));
  t.after(()=>{ db.close(); fs.rmSync(state,{recursive:true,force:true}); });
  // No body column. These checks must not inspect any uncast wording.
  db.exec('CREATE TABLE events(seq INTEGER PRIMARY KEY,app,at,client,engine,session,kind,target,detail)');
  const add=db.prepare('INSERT INTO events VALUES(NULL,?,?,?,?,?,?,?,?)');
  let at=100;
  function emit(id,kind='cast',session='room',client='mac',app='wand') {
    add.run(app,++at,client,'raw',session,kind,kind==='cast'?'default':'Cast accepted',JSON.stringify({castID:id}));
  }
  const pair=id=>{emit(id);emit(id,'action')};
  return { emit, pair, check:(options={})=>receiptGaps(state,{since:0,runs:[],casts:[],...options}) };
}

test('a receipt survives the window of running turns, keeps the room at send, and stays distinct from the order',t=>{
  const {emit,pair,check}=fixture(t);
  pair('first'); emit('second'); emit('SECOND','action','moved');
  pair('third'); pair('fourth');
  const casts=[{castID:'FIRST'},{castID:'third'}];
  const gaps=check({casts,room:'room'});
  assert.deepEqual(gaps.map(g=>g.castID),['second','fourth']);
  assert.equal(gaps[0].room,'raw:room');
  assert.deepEqual(check({room:'moved'}),[]);
  assert.equal(gaps[0].at,103); assert.equal(gaps[0].accepted,104);
  assert.equal(check({casts,since:105}).length,1);
  assert.deepEqual(check({casts,runs:[{castID:'second',queue:[{metadata:{castID:'fourth'}}]}]}),[]);
  assert.deepEqual(check({casts:[...casts,{pending:'[{"castID":"second"}]',waiting:'[{"castID":"fourth"}]'}]}),[]);
});

test('uncertain acknowledgement, missing acceptance, duplicates and another app do not establish a send',t=>{
  const {emit,pair,check}=fixture(t);
  emit('no answer'); emit('unsolicited','action');
  emit('other'); emit('other','action','room','phone');
  pair('repeated'); emit('repeated');
  pair('again'); emit('again','action');
  emit('outside','cast','room','mac','other'); emit('outside','action');
  emit('early','action'); emit('early');
  assert.deepEqual(check(),[]);
});
