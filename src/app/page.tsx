'use client';

import { useEffect, useRef, useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';
import AssetCards from '@/components/AssetCards';
import AssetStatus from '@/components/AssetStatus';
import AuditTimeline from '@/components/AuditTimeline';
import BaselinePanel from '@/components/BaselinePanel';
import CommandPanel from '@/components/CommandPanel';
import CyberAttackPanel from '@/components/CyberAttackPanel';
import DecisionCard from '@/components/DecisionCard';
import ExecutionTimeline from '@/components/ExecutionTimeline';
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

  const [showDrawer, setShowDrawer] = useState(false);
  const inc = snap?.active ?? snap?.lastIncident;

  return (
    <main className="shell">
      <header className="header">
        <div className="brand">
          <h1>
            AR<span>E</span>S
          </h1>
          <small>Deterministic modular orchestration for cyber-physical decision systems</small>
        </div>
        <span className="spacer" />
        {msg && <span className="chip" style={{ color: 'var(--accent)', borderColor: 'var(--accent)' }}>{msg}</span>}
        <span className="chip">
          <span className={`dot ${connected ? 'live' : ''}`} /> {connected ? 'Engine ONLINE' : 'Connecting…'}
        </span>
        {snap && (
          <>
            <span className="chip">Asset ID: <b>{snap.asset.id}</b></span>
            <span className="chip"><span className={`dot ${snap.assetConnection.connected ? 'live' : ''}`} /> Edge {snap.assetConnection.connected ? 'ONLINE' : 'OFFLINE'}</span>
            <span className="chip" style={{color: 'var(--text)', backgroundColor: '#3b82f640'}}>
              Mode: <b>{snap.assetRuntimeMode === 'physical' ? 'Physical' : 'Simulated'}</b>
            </span>
          </>
        )}
      </header>

      {snap && <ScenarioBar snap={snap} onBusy={toast} />}
      {!snap && <div className="panel empty" style={{marginTop: 16}}>Connecting to the ARES edge engine…</div>}

      {snap && (
        <>
          <AssetCards snap={snap} />
          
          <div className="layout-split">
            <div className="layout-left stack">
              <PipelineStrip snap={snap} />
              <TelemetryCharts snap={snap} />
              <div className="panel">
                <div className="panel-title">Execution & Verification Timeline</div>
                {inc ? <ExecutionTimeline incident={inc} /> : <div className="empty">No recent incidents</div>}
              </div>
            </div>
            
            <div className="layout-right stack">
              <DecisionCard inc={inc} pending={!!snap.pendingApproval} onMsg={toast} />
              <CommandPanel snap={snap} />
            </div>
          </div>

          <CyberAttackPanel snap={snap} />

          <div className="drawer-container">
            <button className="drawer-header" onClick={() => setShowDrawer(!showDrawer)}>
              <span>{showDrawer ? '▼' : '▶'} Advanced Diagnostics & Evaluation Modules</span>
              {snap.diagnostics && <span className="muted small">Heap: {snap.diagnostics.heap_mb}MB · Tick p95: {snap.diagnostics.tick_p95_ms}ms · Twin: {snap.diagnostics.twin_p50_ms}ms</span>}
            </button>
            {showDrawer && (
              <div className="drawer-content stack">
                <div className="grid-main">
                  <AssetStatus snap={snap} />
                </div>
                <div className="grid-main" style={{gridTemplateColumns: '1fr 1fr'}}>
                  <IncidentPanel inc={inc} live={!!snap.active} />
                  <AuditTimeline inc={inc} snap={snap} />
                </div>
                <BaselinePanel />
              </div>
            )}
          </div>

          <div className="footer">
            Deterministic modular orchestration · Policy-gated, twin-validated, auditable decisions · Asset mode: {snap.assetRuntimeMode}
          </div>
        </>
      )}
    </main>
  );
}
