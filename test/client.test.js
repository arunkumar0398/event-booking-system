import test from 'node:test';
import assert from 'node:assert/strict';
import {bookTickets} from '../client/book.js';

const input={base:'https://example.invalid',eventId:'event',token:'test',quantity:1,key:'same'};
test('preserves the key and payload across busy, timeout and replay',async()=>{
  const delays=[],requests=[];
  const result=await bookTickets(input,{random:()=>0.5,wait:async ms=>delays.push(ms),
    send:async(_,opts)=>{
      requests.push([opts.headers['Idempotency-Key'],opts.body]);
      if(requests.length===1) return new Response('',{status:503,headers:{'Retry-After':'2'}});
      if(requests.length===2) throw new DOMException('timeout','TimeoutError');
      return Response.json({id:'original'},{status:200});
    }});
  assert.deepEqual(result.attempts,[503,'timeout',200]);
  assert.equal(result.ok,true);
  assert.deepEqual(delays,[2500,1000]);
  assert.deepEqual(requests,Array(3).fill(['same','{"quantity":1}']));
});
test('bounds retries and stops on conflicts, excessive waits and missing keys',async()=>{
  const wait=async()=>assert.fail('unexpected retry');
  for(const status of [409,401,429]){
    const result=await bookTickets(input,{wait,send:async()=>new Response('',{status,headers:{'Retry-After':'120'}})});
    assert.deepEqual(result.attempts,[status]);
    assert.equal(result.ok,false);
  }
  await assert.rejects(bookTickets({...input,key:''}),/key required/);
  const out=await bookTickets(input,{wait:async()=>{},send:async()=>{throw new TypeError('offline');}});
  assert.deepEqual(out.attempts,Array(4).fill('network'));
});
