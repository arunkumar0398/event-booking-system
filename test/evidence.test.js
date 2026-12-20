import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>JSON.parse(readFileSync(new URL('../benchmarks/'+name+'.json',import.meta.url),'utf8'));
const sum=(rows,fn)=>rows.reduce((total,row)=>total+fn(row),0);
const total=counts=>Object.values(counts).reduce((a,b)=>a+b,0);
const success=c=>(c[200]||0)+(c[201]||0);
function trial(name,length){
  const data=read('render-'+name);
  assert.equal(data.exit,0);
  assert.equal(data.cleaned,true);
  assert.equal(data.rows.length,length);
  assert.equal(new Set(data.rows.map(r=>[r.mode,r.round,r.size,r.metrics?.gate].join('/'))).size,length);
  for(const r of data.rows){
    assert.equal(r.ok,true);
    assert.equal(total(r.first||r.counts),r.size);
    if(!r.first) assert.equal(r.settled,success(r.counts)+r.failedButCommitted);
  }
  return data.rows;
}

test('historical public responses differ from observed sales',()=>{
  const rows=read('render-extended');
  for(const r of [...read('render-comparison'),...rows]){
    assert.equal(total(r.counts),r.users);
    assert.equal(Number(r.inventory.sold)+r.inventory.remaining,r.users);
  }
  assert.deepEqual(rows.map(r=>[r.users,r.mode,success(r.counts),Number(r.inventory.sold)]),
    [[300,'baseline',81,291],[300,'optimized',300,300],[500,'baseline',86,491],[500,'optimized',0,0]]);
});
test('paired trial and overload rejection accounts balance',()=>{
  const early=trial('bursts',10);
  assert.equal(sum(early,r=>r.counts[500]||0),188);
  const pairs=trial('admission',6);
  for(const gate of ['control','bounded']){
    const rows=pairs.filter(r=>r.metrics.gate===gate);
    assert.equal(rows.length,3);
    assert.equal(sum(rows,r=>success(r.counts)),gate==='control'?622:750);
    for(const r of rows) assert.equal(r.counts[500]||0,r.metrics.reasons.pool_timeout||0);
  }
  const over=trial('overload',9);
  for(const r of over){
    assert.equal(r.counts[503],r.retryAfter2);
    assert.equal(r.metrics.reasons.full,r.counts[503]);
    assert.equal(r.failedButCommitted,0);
  }
  assert.equal(sum(over,r=>r.retryAfter2),1124);
  assert.equal(sum(over,r=>success(r.counts)),2476);
});
test('retry totals count logical purchases separately from HTTP traffic',()=>{
  const rows=trial('retry',9);
  for(const r of rows){
    assert.equal(total(r.last),r.size);
    assert.equal(r.successes,success(r.last));
    assert.equal(r.booked,r.successes);
    assert.equal(r.remaining+r.booked,r.size);
    assert.ok(total(r.counts)>=r.size && total(r.counts)<=4*r.size);
  }
  assert.deepEqual([300,400,500].map(size=>{
    const stages=rows.filter(r=>r.size===size);
    return [sum(stages,r=>success(r.first)),sum(stages,r=>r.successes),sum(stages,r=>total(r.counts)-size)];
  }),[[797,900,103],[819,1200,451],[765,1498,1289]]);
});
