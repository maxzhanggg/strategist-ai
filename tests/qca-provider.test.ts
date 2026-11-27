import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCompletedReply } from '../src/lib/strategist/qca-events.ts';

const baseline = '2026-11-25T06:18:18.000Z';
const message = (at: string, text: string) => ({
  type: 'agent.message', processed_at: at, content: [{ type: 'text', text }],
});
const idle = (at: string) => ({ type: 'session.status_idle', processed_at: at });

test('sub-agent or thread idle never completes the coordinator reply', () => {
  assert.deepEqual(selectCompletedReply([
    message('2026-11-25T06:20:00.000Z', '量化结论已到，继续等待风控'),
    { type: 'session.thread_status_idle', processed_at: '2026-11-25T06:20:01.000Z' },
  ], baseline), {});
});

test('top-level idle returns the latest complete coordinator message', () => {
  const result = selectCompletedReply([
    idle('2026-11-25T06:21:00.000Z'),
    message('2026-11-25T06:20:59.000Z', '最终结论：全部WAIT'),
    message('2026-11-25T06:20:00.000Z', '正在等待风控'),
  ], baseline);
  assert.deepEqual(result, { text: '最终结论：全部WAIT' });
});

test('billing failure after an interim message is surfaced instead of returning progress', () => {
  const result = selectCompletedReply([
    message('2026-11-25T06:20:00.000Z', '正在汇总'),
    idle('2026-11-25T06:21:00.000Z'),
    {
      type: 'session.error', processed_at: '2026-11-25T06:20:59.000Z',
      error: { type: 'billing_error', message: 'Qoder error 112' },
    },
  ], baseline);
  assert.match(result.error || '', /credit\/billing error/);
});

test('events at or before the request baseline are ignored', () => {
  assert.deepEqual(selectCompletedReply([
    message(baseline, '上一条回复'),
    idle('2026-11-25T06:17:00.000Z'),
  ], baseline), {});
});
