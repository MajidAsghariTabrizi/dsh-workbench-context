// Quota / provider throttling detection. Tested only against structured failure fields
// (turn/end reason, llm/retry failure) and the CLI's stderr — never against tool output inside
// the session, which may legitimately quote "429" or "rate limit" from task content.
export const QUOTA_RE = /\b429\b|rate[\s_-]*limit|too\s+many\s+requests|insufficient_quota|\bquota\b/i;
export const detectQuota = (text) => QUOTA_RE.test(String(text ?? ''));

// Pick the first quota-looking signal from the parsed session's failure records, then stderr.
export function quotaSignal(session, stderrTail = '') {
  for (const s of [...(session.errorSignals ?? []), session.lastTurnEnd].filter(Boolean)) {
    const text = `${s.code ?? ''} ${s.message ?? ''}`;
    if (detectQuota(text)) return { source: s.source ?? 'turn/end', code: s.code ?? null, message: String(s.message ?? '').slice(0, 300) };
  }
  if (detectQuota(stderrTail)) return { source: 'stderr', code: null, message: stderrTail.slice(-300) };
  return null;
}
