import test from 'node:test';
import assert from 'node:assert/strict';
import {limit} from '../src/limits.js';

test('fixed windows isolate customers and expire', t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const check=limit(2,req=>req.id);
  let delay;
  const res={set:(_,n)=>{delay=n;},status:n=>({json:()=>n})};
  const run=id=>check({id},res,()=>200);
  assert.deepEqual(['a','a','a','b'].map(run),[200,200,429,200]);
  assert.equal(delay,'60');
  t.mock.timers.tick(60000);
  assert.equal(run('a'),200);
});
