import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brokerPublicError,
  brokerRetryAfterMs,
  isBrokerRateLimit,
} from '../src/lib/moomoo/client.ts';

test('broker retry hints support seconds, milliseconds and a safe cap', () => {
  assert.equal(brokerRetryAfterMs('[RATE_LIMIT] retry after 14s'), 14_000);
  assert.equal(brokerRetryAfterMs('retrying automatically in 250ms'), 250);
  assert.equal(brokerRetryAfterMs('retry after 2 minutes'), 15_000);
  assert.equal(brokerRetryAfterMs('retry after 999s'), 60_000);
});

test('rate limits stay recognizable after conversion to a public error', () => {
  const raw = 'Command failed: C:\\private\\moomoo.exe Error: [RATE_LIMIT] retry after 14s';
  const message = brokerPublicError(raw);
  assert.equal(isBrokerRateLimit(message), true);
  assert.equal(brokerRetryAfterMs(message), 14_000);
  assert.match(message, /Retrying automatically in 14s/);
  assert.doesNotMatch(message, /private|Command failed/);
});

test('public broker errors never echo CLI paths or usage text', () => {
  const message = brokerPublicError('Command failed: C:\\private\\moomoo.exe quote Error: INVALID_SYMBOL\nUsage: moomoo quote');
  assert.equal(message, 'INVALID_SYMBOL');
  assert.match(brokerPublicError(new Error('request timed out')), /timed out/i);
  assert.match(brokerPublicError(new Error('invalid or expired state')), /authorization expired/i);
});
