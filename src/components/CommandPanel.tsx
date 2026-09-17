'use client';

import type { EngineSnapshot } from '@/engine/engine';

export default function CommandPanel({ snap }: { snap: EngineSnapshot }) {
  return (
    <div className="panel">
      <div className="panel-title">
        Command provenance <span className="tag policy">trust checks</span>
      </div>
      {snap.commands.length === 0 && <div className="empty">No commands yet</div>}
      {snap.commands.slice(0, 3).map((c) => {
        const tampered = c.issued && (c.issued.target_rpm !== c.command.target_rpm || c.issued.source !== c.command.source);
        return (
          <div className="cmd" key={c.command.command_id}>
            <div className="cmd-row">
              <b>{c.command.command_id}</b>
              <span className="muted">trust {c.trust.score.toFixed(2)}</span>
              <span className={`status-pill status-${c.status}`}>{c.status}</span>
            </div>
            <div className="cmd-row" style={{ marginTop: 5 }}>
              <span className="muted">issued</span>
              <span>
                {c.issued?.target_rpm} rpm · {c.issued?.source}
              </span>
              <span className="arrow">→</span>
              <span className="muted">received</span>
              <span className={tampered ? 'bad' : ''}>
                {c.command.target_rpm} rpm · {c.command.source}
              </span>
              {c.applied_rpm !== undefined && c.applied_rpm !== c.command.target_rpm && <span className="warnc">applied {c.applied_rpm} rpm</span>}
            </div>
            <div className="checks">
              {c.trust.checks.map((ch) => (
                <span key={ch.name} className={`check ${ch.passed ? 'ok' : 'no'}`} title={ch.detail}>
                  {ch.passed ? '✓' : '✗'} {ch.name}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
