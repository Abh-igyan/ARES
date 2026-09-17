'use client';

import { useEffect, useState } from 'react';
import type { Incident } from '@/engine/types';
import { control, pretty } from './api';

interface Exp {
  text: string;
  source: 'llm' | 'template';
  model?: string;
  latency_ms: number;
  note?: string;
}

export default function DecisionCard({ inc, pending, onMsg }: { inc?: Incident; pending: boolean; onMsg: (m: string) => void }) {
  const [exp, setExp] = useState<Exp | undefined>();
  const [loading, setLoading] = useState(false);
  const id = inc?.incident_id;
  useEffect(() => setExp(undefined), [id]);

  const explain = async () => {
    if (!inc) return;
    setLoading(true);
    try {
      const r = await fetch('/api/explain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ incidentId: inc.incident_id }) }).then((x) => x.json());
      if (r.ok) setExp(r);
      else onMsg(`Explain failed: ${r.error}`);
    } finally {
      setLoading(false);
    }
  };

  const decide = async (action: 'approve' | 'reject') => {
    if (!inc) return;
    const r = await control({ action, incidentId: inc.incident_id });
    onMsg(r.ok ? `Operator ${action}d pending action` : `Error: ${r.error}`);
  };

  const pendingActions = inc?.candidates.filter((c) => c.policy?.decision === 'REQUIRE_OPERATOR_APPROVAL' && !c.operator) ?? [];

  return (
    <div className="panel">
      <div className="panel-title">
        Decision record
        <span className="tag policy">policy</span>
        <span className="tag predicted">twin</span>
        <span className="tag sim">simulated execution</span>
      </div>
      {!inc && <div className="empty">Candidate actions, policy results and twin validations appear here.</div>}
      {inc && pending && pendingActions.length > 0 && (
        <div className="approval">
          <div className="t">
            <b className="warnc">Operator approval required</b>
            <div className="small">
              {pendingActions.map((p) => `${pretty(p.action.action_type)}: ${p.policy.reasons.join('; ')}`).join(' · ')}
            </div>
          </div>
          <button className="btn primary" onClick={() => decide('approve')}>
            Approve
          </button>
          <button className="btn danger" onClick={() => decide('reject')}>
            Reject
          </button>
        </div>
      )}
      {inc && inc.candidates.length === 0 && <div className="empty">Generating bounded candidate actions…</div>}
      <div className="cands">
        {inc?.candidates.map((c) => (
          <div className="cand" key={c.action.action_id}>
            <div className="cand-top">
              <span className="cand-name">{c.action.action_type}</span>
              {c.action.parameters.target_rpm !== undefined && <span className="chip">{c.action.parameters.target_rpm} rpm</span>}
              <span className="chip">risk {c.action.risk_level}</span>
              <span className="muted small" style={{ marginLeft: 'auto' }}>
                {c.action.action_id} · {pretty(c.action.source)}
              </span>
            </div>
            <div className="cand-flow">
              <span className="lbl">intent</span>
              <span>{c.action.expected_effect}</span>
              {c.twin && (
                <>
                  <span className="lbl">twin</span>
                  <span>
                    <span className={`verdict v-${c.twin.result}`}>{c.twin.result}</span>
                    {c.twin.explanation} <span className="muted mono small">({c.twin.latency_ms.toFixed(2)} ms)</span>
                  </span>
                </>
              )}
              <span className="lbl">policy</span>
              <span>
                {c.policy ? (
                  <>
                    <span className={`verdict v-${c.policy.decision}`}>{c.policy.decision}</span>
                    {c.policy.reasons.join('; ')}
                    {c.policy.fired_policies.length > 0 && <span className="muted mono small"> [{c.policy.fired_policies.join(', ')}]</span>}
                  </>
                ) : (
                  <span className="muted">validating…</span>
                )}
              </span>
              {c.operator && (
                <>
                  <span className="lbl">operator</span>
                  <span className={c.operator.decision === 'approved' ? 'good' : 'bad'}>{c.operator.decision}</span>
                </>
              )}
              {c.execution && (
                <>
                  <span className="lbl">execution</span>
                  <span>
                    <span className={`verdict v-${c.execution.status}`}>{c.execution.status}</span>
                    {c.execution.detail}
                  </span>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {inc?.verification && (
        <div className="cand" style={{ marginTop: 8 }}>
          <div className="cand-top">
            <span className="cand-name">VERIFICATION</span>
            <span className={`verdict v-${inc.verification.outcome}`}>{inc.verification.outcome}</span>
            <span className="muted small" style={{ marginLeft: 'auto' }}>
              {inc.verification.verification_id}
            </span>
          </div>
          <ul className="evidence">
            {inc.verification.details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        </div>
      )}
      {inc?.disposition && (
        <div className="small" style={{ marginTop: 8 }}>
          <span className="muted">Disposition:</span> <b>{inc.disposition}</b>
          {inc.decision_latency_ms !== undefined && <span className="muted mono"> · decision compute {inc.decision_latency_ms.toFixed(2)} ms</span>}
        </div>
      )}
      {inc && (
        <div className="explain">
          <div className="panel-title" style={{ marginBottom: 4 }}>
            Operator explanation <span className="tag ai">AI generated · read-only</span>
            <span className="spacer" />
            <button className="btn" onClick={explain} disabled={loading}>
              {loading ? 'Explaining…' : exp ? 'Refresh' : 'Explain with AI'}
            </button>
          </div>
          {exp && (
            <>
              <div className="small muted">
                source: <b className={exp.source === 'llm' ? 'good' : 'warnc'}>{exp.source === 'llm' ? `LLM (${exp.model})` : 'deterministic template'}</b> · {exp.latency_ms} ms
                {exp.note ? ` · ${exp.note}` : ''}
              </div>
              <p>{exp.text}</p>
              <div className="small muted">The explanation layer has no path to the policy engine or executor. It cannot trigger actions.</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
