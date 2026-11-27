/**
 * QCA LLM provider — dashboard chat -> cloud coordinator template.
 * Auth: QODER_PAT server-side only. Session reuse = conversation memory.
 * A reply is complete only after the top-level session becomes idle. Interim
 * coordinator progress messages are never presented as the final answer.
 */
import { store } from '../store';
import { selectCompletedReply } from './qca-events';
import { TRADING_POLICY } from '../risk/position-plan.ts';

const BASE = 'https://api.qoder.com/api/v1/forward';
const TEMPLATE_ID = process.env.QCA_TEMPLATE_ID?.trim();
const IDENTITY_ID = process.env.QCA_IDENTITY_ID?.trim();
const POLL_MS = 2500;

function pat(): string | null {
  const t = process.env.QODER_PAT?.trim();
  return t || null;
}

export function llmEnabled(): boolean {
  return !!(pat() && TEMPLATE_ID && IDENTITY_ID);
}

function qcaConfigError(): string | null {
  if (!pat()) return 'QODER_PAT is not configured';
  if (!TEMPLATE_ID) return 'QCA_TEMPLATE_ID is not configured';
  if (!IDENTITY_ID) return 'QCA_IDENTITY_ID is not configured';
  return null;
}

async function api(method: string, path: string, body?: any): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${pat()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) {
    throw new Error(`QCA ${res.status}: ${data?.error?.message || data?.message || text.slice(0, 200)}`);
  }
  return data;
}

let sessionInFlight: Promise<string> | null = null;
let chatInFlight = false;

async function ensureSession(): Promise<string> {
  if (sessionInFlight) return sessionInFlight;
  sessionInFlight = (async () => {
    const g = store as any;
    if (g.qcaSessionId) {
      try {
        const s = await api('GET', `/sessions/${g.qcaSessionId}`);
        if (s.status !== 'terminated' && !s.archived_at) return g.qcaSessionId;
      } catch { /* recreate */ }
    }
    const s = await api('POST', '/sessions', {
      identity_id: IDENTITY_ID,
      template_id: TEMPLATE_ID,
      title: 'Dashboard Advisor conversation',
      metadata: { source: 'strategist-ai-v2.4', account: TRADING_POLICY.account_id, policy_version: TRADING_POLICY.version },
    });
    g.qcaSessionId = s.id;
    return s.id;
  })();
  try {
    return await sessionInFlight;
  } finally {
    sessionInFlight = null;
  }
}

export async function askStrategist(message: string, timeoutMs = 150000): Promise<{ text: string; sessionId: string }> {
  const configError = qcaConfigError();
  if (configError) throw new Error(configError);
  if (chatInFlight) throw new Error('The previous cloud Advisor turn is still running; please wait before asking again');
  chatInFlight = true;
  try {
    const sessionId = await ensureSession();
    const requestStartedAt = new Date().toISOString();
    const sent = await api('POST', `/sessions/${sessionId}/events`, {
      events: [{ type: 'user.message', content: [{ type: 'text', text: message }] }],
    });
    const baseline = sent?.data?.[0]?.processed_at || requestStartedAt;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, POLL_MS));
      let ev: any;
      try { ev = await api('GET', `/sessions/${sessionId}/events?order=desc&limit=100`); } catch { continue; }
      const result = selectCompletedReply(ev?.data || ev?.events || [], baseline);
      if (result.error) throw new Error(result.error);
      if (result.text) return { text: result.text, sessionId };
    }
    throw new Error(`Cloud Advisor timed out after ${timeoutMs / 1000}s; session ${sessionId} is still running`);
  } finally {
    chatInFlight = false;
  }
}
