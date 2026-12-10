import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, getPoll } from '../server.mjs';

test('the first poll has three options', () => {
  assert.equal(getPoll(openDb(), 1).options.length, 3);
});
