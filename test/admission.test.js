import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createGate,acquireBooking} from '../src/admission.js';

test('FIFO admission rejects overflow and removes disconnected requests', async()=>{
  const enter=createGate(1,2,1000);
  const release=await enter(new EventEmitter());
  const gone=new EventEmitter();
  const first=enter(new EventEmitter());
  const pending=assert.rejects(enter(gone),{reason:'disconnected'});
  await assert.rejects(enter(new EventEmitter()),{status:503,reason:'full'});
  gone.emit('close');
  await pending;
  const second=enter(new EventEmitter());
  release();
  release();
  const finish=await first;
  finish();
  (await second)();
});
test('expired waiters cannot start work',async()=>{
  const enter=createGate(1,1,20);
  const done=await enter(new EventEmitter());
  await assert.rejects(enter(new EventEmitter()),{status:503,reason:'expired'});
  done();
  (await enter(new EventEmitter()))();
});
test('pool timeout yields retry header and returns permits',async()=>{
  const pool={waitingCount:2,connect:async()=>{throw Error('timeout exceeded when trying to connect');}};
  for(let i=0;i<12;i++){
    const res=Object.assign(new EventEmitter(),{locals:{},app:{locals:{}},set(k,v){this[k]=v;}});
    await assert.rejects(acquireBooking(pool,res),{status:503});
    assert.equal(res['Retry-After'],'2');
    assert.equal(res.locals.booking.reason,'pool_timeout');
  }
});
test('default limits allow eight active and 256 waiting',async()=>{
  const gate=createGate();
  const running=await Promise.all(Array.from({length:8},()=>gate(new EventEmitter())));
  const order=[];
  const pending=Array.from({length:256},(_,i)=>gate(new EventEmitter()).then(done=>{
    order.push(i);
    done();
  }));
  await assert.rejects(gate(new EventEmitter()),{reason:'full'});
  running.forEach(done=>done());
  await Promise.all(pending);
  assert.deepEqual(order,Array.from({length:256},(_,i)=>i));
});

test('overflow returns Retry-After before DB access and permits a later retry',async()=>{
  const response=()=>Object.assign(new EventEmitter(),{
    locals:{},app:{locals:{}},set(key,value){this[key]=value;}
  });
  let connections=0;
  const pool={waitingCount:0,async connect(){
    connections++;
    return {release(){}};
  }};
  const active=await Promise.all(Array.from({length:8},()=>acquireBooking(pool,response())));
  const waiting=Array.from({length:256},()=>acquireBooking(pool,response()).then(h=>h.done()));
  const busy=response();
  await assert.rejects(acquireBooking(pool,busy),{status:503,reason:'full'});
  assert.equal(busy['Retry-After'],'2');
  assert.equal(connections,8);
  active.forEach(h=>h.done());
  await Promise.all(waiting);
  const retry=await acquireBooking(pool,response());
  retry.done();
  assert.equal(connections,265);
});
