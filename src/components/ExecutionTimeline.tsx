'use client';

import type { Incident } from '@/engine/types';
import { pretty } from './api';

export default function ExecutionTimeline({ incident }: { incident: Incident }) {
  if (!incident || incident.timeline.length === 0) {
    return <div className="pnl-body empty">No execution timeline available</div>;
  }

  return (
    <div className="exec-timeline">
      {incident.timeline.map((ev, i) => {
        const isVerified = ev.stage === 'VERIFY' && ev.result.includes('verified');
        const isFailed = ev.stage === 'VERIFY' && ev.result.includes('failed');
        const icon = isVerified ? '✅' : isFailed ? '❌' : ev.stage === 'ACT' || ev.stage === 'COMMAND_APPLIED' ? '⚡' : '🔹';
        
        return (
          <div key={i} className={`ext-item ext-${ev.stage.toLowerCase()} ${isVerified ? 'ext-verified' : ''} ${isFailed ? 'ext-failed' : ''}`}>
            <div className="ext-icon">{icon}</div>
            <div className="ext-content">
              <div className="ext-stage">{pretty(ev.stage)} <span className="ext-time">{ev.t.toFixed(1)}s</span></div>
              <div className="ext-desc">{ev.result}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

