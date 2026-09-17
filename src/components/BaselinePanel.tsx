'use client';

import { useState } from 'react';
import type { BaselineRow } from '@/engine/baseline';

const MODE_LABEL: Record<string, string> = { alert_only: 'Alert-only', rules_only: 'Rules-only', ares: 'ARES' };

export default function BaselinePanel() {
  const [data, setData] = useState<{ rows: BaselineRow[]; ms: number; seeds: number; seconds_per_run: number } | undefined>();
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      setData(await fetch('/api/baseline').then((r) => r.json()));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="panel">
      <div className="panel-title">
        Baseline comparison <span className="tag sim">measured on simulator ground truth</span>
        <span className="spacer" />
        <button className="btn" onClick={load} disabled={loading}>
          {loading ? 'Running…' : data ? 'Re-run' : 'Run comparison'}
        </button>
      </div>
      {!data && (
        <div className="empty">
          Runs every scenario through alert-only, rules-only and ARES on identical seeds, then counts unsafe commands that reached the motor and seconds the real asset spent outside its
          envelope.
        </div>
      )}
      {data && (
        <>
          <div className="table-wrap">
            <table className="base">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>System</th>
                  <th>Detected</th>
                  <th>Unsafe cmds reached motor</th>
                  <th>Time outside envelope (s)</th>
                  <th>Peak true temp °C</th>
                  <th>Peak rpm</th>
                  <th>Approvals</th>
                  <th>Detect (s)</th>
                  <th>Decision (ms)</th>
                </tr>
              </thead>
              <tbody>
                {data.rows
                  .filter((r) => r.scenario !== 'A')
                  .map((r) => (
                    <tr key={r.scenario + r.mode} className={r.mode === 'ares' ? 'ares' : ''}>
                      <td>{r.mode === 'alert_only' ? `${r.scenario} · ${r.scenarioName}` : ''}</td>
                      <td className="mode">{MODE_LABEL[r.mode]}</td>
                      <td>{Math.round(r.detected * 100)}%</td>
                      <td className={r.unsafeCommandsApplied > 0 ? 'bad' : 'good'}>{r.unsafeCommandsApplied}</td>
                      <td className={r.violationSeconds > 5 ? 'bad' : r.violationSeconds > 0 ? 'warnc' : 'good'}>{r.violationSeconds}</td>
                      <td className={r.maxTrueTemperature > 85 ? 'bad' : ''}>{r.maxTrueTemperature}</td>
                      <td className={r.maxTrueRpm > 2000 ? 'bad' : ''}>{r.maxTrueRpm}</td>
                      <td>{r.approvalsRequested}</td>
                      <td>{r.timeToDetectS ?? '-'}</td>
                      <td>{r.decisionLatencyMs ?? '-'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <div className="small muted" style={{ marginTop: 8 }}>
            {data.seeds} seeds × {data.seconds_per_run} s per run · computed in {data.ms} ms on this machine · approvals auto-answered after 3 s · pipeline at one tick per stage.
          </div>
        </>
      )}
    </div>
  );
}
