'use client';

import type { EngineSnapshot } from '@/engine/engine';

import { useState } from 'react';

export default function CommandPanel({ snap }: { snap: EngineSnapshot }) {
  const [expandedCmd, setExpandedCmd] = useState<string | null>(null);

  return (
    <div className="panel">
      <div className="panel-title">
        Command provenance <span className="tag policy">trust checks</span>
      </div>
      {snap.commands.length === 0 && <div className="empty">No commands yet</div>}
      <div className="cands">
        {snap.commands.slice(0, 3).map((c) => {
          const tampered = c.issued && (c.issued.target_rpm !== c.command.target_rpm || c.issued.source !== c.command.source);
          const expanded = expandedCmd === c.command.command_id;
          
          return (
            <div className="cand" key={c.command.command_id} onClick={() => setExpandedCmd(expanded ? null : c.command.command_id)} style={{cursor: 'pointer'}}>
              <div className="cand-top">
                <span className="cand-name">{c.command.command_id}</span>
                <span className={`status-pill status-${c.status}`}>{c.status}</span>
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
                <span className="muted">applied</span>
                <span>{c.applied_rpm !== undefined ? `${c.applied_rpm} rpm` : '-'}</span>
              </div>
              {expanded && (
                <div className="checks" style={{marginTop: 8}}>
                  {c.trust.checks.map((ch) => (
                    <span key={ch.name} className={`check ${ch.passed ? 'ok' : 'no'}`} title={ch.detail}>
                      {ch.passed ? '✓' : '✗'} {ch.name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
