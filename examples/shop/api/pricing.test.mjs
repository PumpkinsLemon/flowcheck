import test from 'node:test';
import assert from 'node:assert/strict';
import { quote } from './pricing.mjs';
test('discount starts at 100', () => {
  assert.equal(quote(1), 50);
  assert.equal(quote(2), 80);
  assert.equal(quote(3), 130);
  assert.equal(quote(0), null);
});
