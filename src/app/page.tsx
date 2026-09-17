'use client';

import { useEffect, useRef, useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';
import AssetStatus from '@/components/AssetStatus';
import AuditTimeline from '@/components/AuditTimeline';
import BaselinePanel from '@/components/BaselinePanel';
import CommandPanel from '@/components/CommandPanel';
import DecisionCard from '@/components/DecisionCard';
import IncidentPanel from '@/components/IncidentPanel';
import PipelineStrip from '@/components/PipelineStrip';
import ScenarioBar from '@/components/ScenarioBar';
import TelemetryCharts from '@/components/TelemetryCharts';

export default function Dashboard() {
  const [snap, setSnap] = useState<EngineSnapshot>();
  const [connected, setConnected] = useState(false);
  const [msg, setMsg] = useState<string>();
  const msgTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (ev) => {
      try {
        setSnap(JSON.parse(ev.data));
        setConnected(true);
      } catch {
        /* ignore partial frame */
      }
    };
    return () => es.close();
  }, []);

  const toast = (m: string) => {
    setMsg(m);
    clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setMsg(undefined), 3500);
  };

  const inc = snap?.active ?? snap?.lastIncident;

  return (
    <main className="shell">
      <header className="header">
        <div className="brand">
          <h1>
            AR<span>E</span>S
          </h1>
          <small>Autonomous Rugged Edge Sentinel · policy-gated, twin-validated, auditable edge decisions</small>
        </div>
        <span className="spacer" />
        {msg && <span className="chip" style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}>{msg}</span>}
        <span className="chip">
          <span className={`dot ${connected ? 'live' : ''}`} /> {connected ? 'edge node live' : 'connecting…'}
        </span>
        {snap && (
          <>
            <span className="chip">
              t <b>{snap.t.toFixed(1)} s</b>
            </span>
            <span className="chip" title="Per-tick pipeline compute time (p95)">
              tick p95 <b>{snap.perf.tick_p95_ms} ms</b>
            </span>
            <span className="chip" title="Diagnosis + candidates + policy + twin compute time for the last incident">
              decision <b>{snap.perf.last_decision_ms ?? '-'} ms</b>
            </span>
            <span className="chip">
              heap <b>{snap.perf.heap_mb} MB</b>
            </span>
          </>
        )}
      </header>

      <ScenarioBar snap={snap} onBusy={toast} />

      {!snap && <div className="panel empty">Connecting to the ARES edge engine…</div>}

      {snap && (
        <>
          <PipelineStrip snap={snap} />
          <div className="grid-main">
            <TelemetryCharts snap={snap} />
            <div className="stack">
              <AssetStatus snap={snap} />
              <CommandPanel snap={snap} />
            </div>
          </div>
          <div className="grid-decision">
            <IncidentPanel inc={inc} live={!!snap.active} />
            <DecisionCard inc={inc} pending={!!snap.pendingApproval} onMsg={toast} />
            <AuditTimeline inc={inc} snap={snap} />
          </div>
          <BaselinePanel />
          <div className="footer">
            Simulated motor MOTOR-01 · Level-2 physics-informed twin · deterministic cyber-event simulator · residual model trained on {snap.perf.ml_model_samples} normal samples · no AI output can
            reach the actuator
          </div>
        </>
      )}
    </main>
  );
}
