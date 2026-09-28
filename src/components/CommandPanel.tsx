'use client';

import type { EngineSnapshot } from '@/engine/engine';

import { useState } from 'react';

const STATUS_HINT: Record<string, string> = {
  PENDING: 'received, not yet gated',
  DISPATCHED: 'queued for the edge bridge; nothing confirmed yet',
  ACKED: 'Arduino accepted the command; motor outcome NOT yet verified',
  APPLIED: 'telemetry verification confirmed the physical outcome',
  CLAMPED: 'applied at a twin-limited target',
  REJECTED: 'blocked before the actuator, or NACKed by the edge',
  QUARANTINED: 'held in an incident for review',
  EXPIRED: 'never collected by the bridge before it expired',
};

export default function CommandPanel({ snap }: { snap: EngineSnapshot }) {
  const [expandedCmd, setExpandedCmd] = useState<string | null>(null);

  return (
    <div className="panel">
      <div className="panel-title">
        Command provenance <span className="tag policy">trust checks</span>
        <span className="spacer" />
        <span className="small muted">DISPATCHED → ACKED → APPLIED (verified)</span>
      </div>
      {snap.commands.length === 0 && <div className="empty">No commands yet</div>}
      <div className="cands">
        {snap.commands.slice(0, 3).map((c) => {
          const tampered = c.issued && (c.issued.target_rpm !== c.command.target_rpm || c.issued.source !== c.command.source);
          const expanded = expandedCmd === c.command.command_id;
          const v = c.verification;

          return (
            <div className="cand" key={c.command.command_id} onClick={() => setExpandedCmd(expanded ? null : c.command.command_id)} style={{ cursor: 'pointer' }}>
              <div className="cand-top">
                <span className="cand-name">{c.command.command_id}</span>
                <span className={`status-pill status-${c.status}`} title={STATUS_HINT[c.status]}>
                  {c.status}
                </span>
                <span className="muted small" style={{ marginLeft: 'auto' }}>
                  trust {c.trust.score.toFixed(2)} {tampered && <span className="bad">(TAMPERED)</span>}
                </span>
              </div>
              <div className="cmd-row" style={{ marginTop: 5, fontSize: '0.9rem' }}>
                <span className="muted">issued</span>
                <span>{c.issued?.target_rpm} rpm</span>
                <span className="arrow">→</span>
                <span className="muted">received</span>
                <span className={tampered ? 'bad' : ''}>{c.command.target_rpm} rpm</span>
                <span className="arrow">→</span>
                <span className="muted">edge</span>
                <span>{c.ack ? `${c.ack.type}${c.ack.reason ? ` ${c.ack.reason}` : ''}` : c.status === 'DISPATCHED' ? 'awaiting ACK' : '-'}</span>
                <span className="arrow">→</span>
                <span className="muted">verified</span>
                <span className={v ? (v.outcome === 'STABILIZED' || v.outcome === 'PARTIALLY_STABILIZED' ? 'good' : 'bad') : ''}>
                  {v ? `${v.outcome}${c.applied_rpm !== undefined ? ` (${c.applied_rpm} rpm)` : ''}` : c.status === 'ACKED' || c.status === 'DISPATCHED' ? 'observing…' : '-'}
                </span>
              </div>
              {expanded && (
                <>
                  <div className="checks" style={{ marginTop: 8 }}>
                    {c.trust.checks.map((ch) => (
                      <span key={ch.name} className={`check ${ch.passed ? 'ok' : 'no'}`} title={ch.detail}>
                        {ch.passed ? '✓' : '✗'} {ch.name}
                      </span>
                    ))}
                  </div>
                  {v && <div className="small muted" style={{ marginTop: 6 }}>{v.details.join('. ')}</div>}
                  {c.enforcement_decision && <div className="small muted mono">enforcement: {c.enforcement_decision}</div>}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
