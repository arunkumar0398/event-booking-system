import test from 'node:test';
import assert from 'node:assert/strict';
import {rollbackSafely} from '../src/transaction.js';

test('rollback failure is returned for connection disposal',async()=>{
  const failure=Error('connection lost');
  assert.equal(await rollbackSafely({query:async sql=>{
    assert.equal(sql,'ROLLBACK');
    throw failure;
  }}),failure);
  assert.equal(await rollbackSafely({query:async()=>{}}),undefined);
});
