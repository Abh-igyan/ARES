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
  const primaryCandidate = inc?.candidates.find(c => c.policy?.decision === 'ALLOW' || c.policy?.decision === 'ALLOW_WITH_CONSTRAINTS' || c.policy?.decision === 'REQUIRE_OPERATOR_APPROVAL') || inc?.candidates[0];
  const [showDetails, setShowDetails] = useState(false);

  return (
    <div className="panel decision-active">
      <div className="panel-title">
        Active Decision Panel
        <span className="tag policy">deterministic logic</span>
        {primaryCandidate?.twin && <span className="tag predicted">twin validated</span>}
      </div>
      
      {!inc ? (
        <div className="empty">No active incidents. System operating within normal parameters.</div>
      ) : (
        <div className="da-body">
          <div className="da-header">
            <div className="da-title">{pretty(inc.trigger_type)} Incident</div>
            <div className={`da-severity da-${inc.severity}`}>{inc.severity}</div>
            <div className={`da-status da-${inc.status.toLowerCase()}`}>{inc.status}</div>
          </div>
          
          <div className="da-diagnosis">
            <strong>Diagnosis:</strong> {inc.diagnosis?.classification ? pretty(inc.diagnosis.classification) : 'Analyzing...'}
            {inc.diagnosis?.evidence && (
              <ul className="da-evidence">
                {inc.diagnosis.evidence.slice(0, 2).map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
          </div>
          
          {primaryCandidate && (
            <div className="da-action">
              <strong>Proposed Action:</strong> 
              <span className="da-action-name">
                {pretty(primaryCandidate.action.action_type)}
                {primaryCandidate.action.parameters.target_rpm !== undefined ? ` to ${primaryCandidate.action.parameters.target_rpm} rpm` : ''}
              </span>
              <div className="da-reason">{primaryCandidate.action.reason}</div>
              
              <div className="da-gates">
                {primaryCandidate.twin && (
                  <div className="da-gate">
                    <span className="lbl">Twin Result:</span>
                    <span className={`verdict v-${primaryCandidate.twin.result}`}>{primaryCandidate.twin.result}</span>
                    <span className="da-detail">{primaryCandidate.twin.explanation}</span>
                  </div>
                )}
                {primaryCandidate.policy && (
                  <div className="da-gate">
                    <span className="lbl">Policy Engine:</span>
                    <span className={`verdict v-${primaryCandidate.policy.decision}`}>{primaryCandidate.policy.decision}</span>
                    <span className="da-detail">{primaryCandidate.policy.reasons[0]}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {pending && pendingActions.length > 0 && (
            <div className="approval">
              <div className="t">
                <b className="warnc">Operator approval required</b>
              </div>
              <button className="btn primary" onClick={() => decide('approve')}>Approve Action</button>
              <button className="btn danger" onClick={() => decide('reject')}>Reject</button>
            </div>
          )}
          
          {inc.disposition && (
            <div className="da-disposition">
              <strong>Outcome:</strong> {inc.disposition}
            </div>
          )}

          <div className="da-toggle">
            <button className="btn ghost drawer-toggle" onClick={() => setShowDetails(!showDetails)}>
              {showDetails ? 'Hide technical details' : 'Show technical evaluation & AI analysis'}
            </button>
          </div>
          
          {showDetails && (
            <div className="da-details-drawer">
              <div className="cands">
                {inc.candidates.map((c) => (
                  <div className="cand" key={c.action.action_id}>
                    <div className="cand-top">
                      <span className="cand-name">{c.action.action_type}</span>
                      {c.action.parameters.target_rpm !== undefined && <span className="chip">{c.action.parameters.target_rpm} rpm</span>}
                      <span className="muted small" style={{ marginLeft: 'auto' }}>{c.action.action_id}</span>
                    </div>
                    <div className="cand-flow">
                      <span className="lbl">policy</span>
                      <span>
                        {c.policy ? (
                          <>
                            <span className={`verdict v-${c.policy.decision}`}>{c.policy.decision}</span>
                            {c.policy.fired_policies.length > 0 && <span className="muted mono small"> [{c.policy.fired_policies.join(', ')}]</span>}
                          </>
                        ) : <span className="muted">validating…</span>}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              
              <div className="explain" style={{ borderTop: '1px solid var(--border)', paddingTop: 12, marginTop: 12 }}>
                <div className="panel-title" style={{ marginBottom: 8 }}>
                  Incident Report <span className="tag ai">LLM Assisted</span>
                  <span className="spacer" />
                  <button className="btn ghost" onClick={explain} disabled={loading} style={{ border: '1px solid var(--border)' }}>
                    {loading ? 'Generating...' : exp ? 'Refresh Report' : 'Generate Report'}
                  </button>
                </div>
                {exp && (
                  <div style={{ background: 'var(--bg)', padding: '8px 12px', borderLeft: '2px solid var(--ai)' }}>
                    <div className="small muted">
                      Source: <b className={exp.source === 'llm' ? 'good' : 'warnc'}>{exp.source === 'llm' ? `LLM (${exp.model})` : 'Fallback template'}</b>
                    </div>
                    <p style={{ marginTop: 6, fontSize: '12px', lineHeight: 1.5, color: 'var(--text)' }}>{exp.text}</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
