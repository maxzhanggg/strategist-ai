/** Pure QCA event selection: no I/O, credentials, or store dependencies. */
function timestamp(value: any): number {
  const t = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(t) ? t : 0;
}

export interface CompletedReply {
  text?: string;
  error?: string;
}

/**
 * A reply is complete only after the top-level session becomes idle. Sub-agent
 * thread idle events and coordinator progress messages are not final answers.
 */
export function selectCompletedReply(events: any[], baseline: string): CompletedReply {
  const baselineMs = timestamp(baseline);
  const recent = events
    .filter(e => timestamp(e?.processed_at) > baselineMs)
    .sort((a, b) => timestamp(a.processed_at) - timestamp(b.processed_at));
  const failure = recent.find(e => e.type === 'session.error');
  if (failure) {
    const err = failure.error || {};
    const detail = err.message || failure.message || 'unknown cloud error';
    return { error: err.type === 'billing_error'
      ? `QCA credit/billing error: ${detail}`
      : `QCA session error: ${detail}` };
  }
  const idle = recent.some(e => e.type === 'session.status_idle');
  if (!idle) return {};
  const messages = recent.filter(e => e.type === 'agent.message');
  const last = messages[messages.length - 1];
  const text = (last?.content || [])
    .filter((c: any) => c.type === 'text')
    .map((c: any) => c.text).join('\n').trim();
  return text ? { text } : { error: 'Cloud session ended without a complete Advisor reply' };
}
