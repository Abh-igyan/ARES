'use client';

import type { Incident } from '@/engine/types';
import { pretty } from './api';

export default function IncidentPanel({ inc, live }: { inc?: Incident; live: boolean }) {
  return (
    <div className="panel">
      <div className="panel-title">
        Diagnosis & evidence <span className="tag policy">deterministic fusion</span>
      </div>
      {!inc && <div className="empty">No incidents. Start a scenario to see ARES reason about it.</div>}
      {inc && (
        <>
          <div className="inc-head">
            <span className="inc-id">{inc.incident_id}</span>
            <span className={`verdict ${inc.severity === 'critical' || inc.severity === 'high' ? 'v-REJECT' : 'v-DEFER'}`}>{inc.severity}</span>
            <span className="chip">{pretty(inc.trigger_type)}</span>
            <span className="chip">{live ? <b>LIVE</b> : 'closed'}</span>
            <a className="chip" href={`/api/incident/${inc.incident_id}`} style={{ marginLeft: 'auto', textDecoration: 'none' }}>
              export record ↓
            </a>
          </div>
          {inc.detection && (
            <div className="small muted">
              Trigger at t={inc.created_t.toFixed(1)} s · anomaly score {inc.detection.score} · rules {inc.detection.rule_score} · statistical {inc.detection.ml_score}
            </div>
          )}
          {!inc.diagnosis && <div className="empty">Diagnosing…</div>}
          {inc.diagnosis && (
            <>
              <div className="classification">{pretty(inc.diagnosis.classification)}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="chip">
                  evidence strength <b>{inc.diagnosis.confidence.toFixed(2)}</b>
                </span>
                <span className="chip">
                  uncertainty <b className={inc.diagnosis.uncertainty === 'high' ? 'bad' : inc.diagnosis.uncertainty === 'medium' ? 'warnc' : 'good'}>{inc.diagnosis.uncertainty}</b>
                </span>
                {inc.diagnosis.conflicting_evidence && <span className="chip bad">conflicting evidence</span>}
              </div>
              <ul className="evidence">
                {inc.diagnosis.evidence.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
              {inc.diagnosis.alternatives.length > 0 && (
                <>
                  <div className="small muted" style={{ marginTop: 8 }}>
                    Alternative explanations considered
                  </div>
                  <ul className="evidence muted">
                    {inc.diagnosis.alternatives.map((a, i) => (
                      <li key={i}>
                        <span className="mono">{pretty(a.classification)}</span>: {a.note}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="small muted" style={{ marginTop: 8 }}>
                Evidence strength is a heuristic score, not a calibrated probability.
              </div>
            </>
          )}
          {inc.command && (
            <div className="cmd" style={{ marginTop: 10 }}>
              <div className="cmd-row">
                <span className="muted">operator issued</span>
                <b>{inc.command.issued?.target_rpm} rpm</b>
                <span className="arrow">→</span>
                <span className="muted">asset received</span>
                <b className={inc.command.trust.trusted ? '' : 'bad'}>{inc.command.command.target_rpm} rpm</b>
                <span className={`status-pill status-${inc.command.status}`}>{inc.command.status}</span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
