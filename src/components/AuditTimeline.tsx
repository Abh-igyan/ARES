'use client';

import { useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';
import type { Incident } from '@/engine/types';

export default function AuditTimeline({ inc, snap }: { inc?: Incident; snap: EngineSnapshot }) {
  const [tab, setTab] = useState<'incident' | 'log' | 'learn'>('incident');
  return (
    <div className="panel">
      <div className="panel-title">
        Audit trail
        <span className="spacer" />
        <div className="tabs">
          <button className={`tab ${tab === 'incident' ? 'on' : ''}`} onClick={() => setTab('incident')}>
            Incident
          </button>
          <button className={`tab ${tab === 'log' ? 'on' : ''}`} onClick={() => setTab('log')}>
            Log ({snap.auditTotal})
          </button>
          <button className={`tab ${tab === 'learn' ? 'on' : ''}`} onClick={() => setTab('learn')}>
            Learn
          </button>
        </div>
      </div>
      {tab === 'incident' &&
        (inc ? (
          <ul className="timeline">
            {inc.timeline.map((e, i) => (
              <li key={i}>
                <span className="tt">{e.t.toFixed(2)}s</span>
                <span className="st">{e.stage}</span>
                <span>{e.result}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty">Every stage of an incident is recorded here with one incident ID.</div>
        ))}
      {tab === 'log' && (
        <div className="audit">
          {snap.audit.map((a) => (
            <div key={a.event_id}>
              <span className="muted">{a.t.toFixed(2)}</span>
              <span className="st">
                {a.stage}
                {a.incident_id ? ` ${a.incident_id}` : ''}
              </span>
              <span>{a.summary}</span>
            </div>
          ))}
        </div>
      )}
      {tab === 'learn' && (
        <>
          {snap.learning.length === 0 && <div className="empty">No verified outcomes yet.</div>}
          {snap.learning.length > 0 && (
            <div className="table-wrap">
              <table className="base">
                <thead>
                  <tr>
                    <th>Fault class</th>
                    <th>Action</th>
                    <th>Success</th>
                    <th>Failure</th>
                    <th>Last</th>
                  </tr>
                </thead>
                <tbody>
                  {snap.learning.map((l) => (
                    <tr key={l.classification + l.action_type}>
                      <td className="mono">{l.classification}</td>
                      <td className="mono">{l.action_type}</td>
                      <td className="good">{l.successes}</td>
                      <td className={l.failures ? 'bad' : ''}>{l.failures}</td>
                      <td className="mono">{l.last_outcome}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="small muted" style={{ marginTop: 8 }}>
            Outcome memory ranks future candidates. It never changes safety limits or policies.
          </div>
        </>
      )}
    </div>
  );
}
