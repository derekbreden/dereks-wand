// The sender can refer back and make another request in one sentence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBook } from '../server/book.mjs';
import { textForEngine } from '../server/orders.mjs';
import { readRecord, usesWord } from '../server/spell-record.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

test('a missing first request is not a new use, even if the next word is', t=>{
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'earlier-order-'));
  t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
  const book=createBook({stateDir});
  const command=(text,word)=>usesWord(readRecord([{text,at:1,room:'raw:a',key:'one'}])[0],word);
  for(const word of ['phh','lantern']){
    book.define({word,definition:'Please help here.'});
    for(const before of ['so you don’t ignore my first ', 'You missed my previous ', 'Why did it ignore my earlier ']){
      const reference=before+word;
      const applied=reference+'. '+word;
      assert.equal(textForEngine(reference,book.analyze({text:reference})),reference);
      assert.equal(command(reference+'\n\n(',word),false);
      assert.equal(book.analyze({text:applied}).readings.length,1);
      assert.equal(command(applied+'\n\n(',word),true);
      assert.equal(book.analyze({text:word+'\n\n('}).readings.length,1);
    }
    assert.equal(book.analyze({text:'my first '+word}).readings.length,1);
  }
});
