import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readRecord, usesWord } from '../server/spell-record.mjs';
import { connectReadings } from '../scripts/reading-paths.mjs';
import { matchOrders } from '../scripts/recall.mjs';
import { digest } from '../server/orders.mjs';

const row = (key,text,at,room='a') => ({key,cast:key,room,text:text+'\n\n(',at});
const source=[row('a','phh',1),row('b','You have no context for phh whatsover?',2),
  row('c','What did the other person see?',3,'b'),row('other','phh',4,'b')];
const reviews={casts:{b:{follows:'a'},c:{correctedBy:'b'}}};
const path={title:'Which use?',why:'A question about the order.',story:'example',keys:['a','b','c']};

test('reach another room from the old reading and return without using a word again',()=>{
  const r=connectReadings(readRecord(source,reviews),{first:path,second:{...path,keys:['b','c']}});
  assert.deepEqual(r.map(x=>x.together?.map(p=>p.id)),[['first'],['first','second'],['first','second'],undefined]);
  assert.equal(r[0].returns[0].key,'b');
  assert.equal(r[1].returns[0].key,'c');
  assert.deepEqual(r.filter(x=>usesWord(x,'phh')).map(r=>r.key),['a','other']);
  assert.equal(r[1].kind,'spell');
  for (const question of [source[1].text.trim().split('\n')[0],'What does phh mean?', 'What is phh?']) {
    assert.equal(usesWord(readRecord([row('test',question,1)])[0],'phh'),false,question);
    assert.equal(usesWord(readRecord([row('test',question+' Phh',1)])[0],'phh'),true);
  }
});
test('a missing or future original cannot be supplied by another identical order',()=>{
  for(const record of [readRecord(source,reviews,3), readRecord(source.map(r=>r.key==='a'?{...r,missing:true}:r),reviews)]) {
    assert.ok(connectReadings(record,{first:path}).every(r=>!r.together));
  }
  assert.throws(()=>connectReadings([],{first:{...path,keys:['a','a']}}));
});
test('Raw recall uses the actual saved occurrence before matching repeated text',()=>{
  const casts=[1,2].map(id=>({id,run:String(id),castID:String(id),engine:'raw',session:'r',wire:digest('again')}));
  const rows=[{session_key:'raw:r',role:'user',text:'again',clientId:'2'}];
  assert.deepEqual([...matchOrders(casts,rows,[]).keys()],[2]);
  assert.equal(rows[0].cast,2);
});

test('a saved address for the old message leads to what came later, and back',()=>{
  const record=connectReadings(readRecord(source,reviews),{first:path});
  const template=readFileSync(new URL('../scripts/spell-page.html',import.meta.url),'utf8');
  const node=()=>({
    children:[], value:'', get hash(){return this.href;},
    setAttribute(){}, removeAttribute(){}, scrollIntoView(){},
    append(...items){this.children.push(...items);}, replaceChildren(){this.children=[];},
  });
  const nodes=new Map();
  const get=selector=>{if(!nodes.has(selector)) nodes.set(selector,node()); return nodes.get(selector);};
  get('#source').textContent=JSON.stringify({record,media:[]});
  const document={createElement:node,querySelector:get,
    querySelectorAll:selector=>selector==='#ways a'?get('#ways').children:[]};
  const location={hash:'#entry-a'};
  const window={addEventListener(event,handler){this[event]=handler;}};
  const hrefs=n=>[n.href,...n.children.flatMap(hrefs)].filter(Boolean);
  runInNewContext(template.split('<script>')[1].split('</script>')[0],{document,location,window});
  assert.deepEqual(hrefs(get('#entries')),['#entry-b','#together-first']);
  location.hash='#together-first';window.hashchange();
  assert.equal(get('#alongside').hidden,false);
  assert.deepEqual(hrefs(get('#alongside')),['#entry-a']);
  assert.deepEqual(get('#entries').children.map(n=>n.id),['entry-a','entry-b','entry-c']);
  location.hash='#entry-b';window.hashchange();
  assert.ok(get('#alongside').hidden);
  assert.ok(hrefs(get('#entries')).includes('#entry-a'));
  location.hash='';window.hashchange();
  assert.equal(get('#entries').children.length,4);
});
