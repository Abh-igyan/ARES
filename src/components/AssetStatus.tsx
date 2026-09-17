'use client';

import type { EngineSnapshot } from '@/engine/engine';
import { fmt, pretty } from './api';

function Gauge({ value, label }: { value: number; label: string }) {
  const color = value >= 0.6 ? 'var(--crit)' : value >= 0.35 ? 'var(--warn)' : 'var(--ok)';
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', fontSize: 12 }}>
        <span className="muted">{label}</span>
        <span className="mono" style={{ marginLeft: 'auto', color }}>
          {value.toFixed(2)}
        </span>
      </div>
      <div className="gauge">
        <div style={{ width: `${Math.min(100, value * 100)}%`, background: color }} />
      </div>
    </div>
  );
}

export default function AssetStatus({ snap }: { snap: EngineSnapshot }) {
  const a = snap.asset;
  const d = snap.detection;
  return (
    <div className="panel">
      <div className="panel-title">
        Asset state <span className="tag observed">observed</span>
      </div>
      <div className={`state-big sev-${a.severity}`}>{pretty(a.state)}</div>
      {d && (
        <>
          <Gauge value={d.score} label="Anomaly score (fused)" />
          <Gauge value={d.rule_score} label="Rules + physics residuals" />
          <Gauge value={d.ml_score} label="Statistical residual model" />
        </>
      )}
      <dl className="kv">
        <dt>Setpoint</dt>
        <dd>{a.setpoint} rpm</dd>
        <dt>Operating mode</dt>
        <dd className={a.operating_mode === 'SAFE_MODE' ? 'bad' : ''}>{a.operating_mode}</dd>
        <dt>Remote control</dt>
        <dd className={a.remote_isolated ? 'warnc' : 'good'}>{a.remote_isolated ? 'ISOLATED' : 'enabled'}</dd>
        <dt>Vibration sensor</dt>
        <dd className={a.vibration_sensor_trusted ? 'good' : 'bad'}>{a.vibration_sensor_trusted ? 'trusted' : 'UNTRUSTED'}</dd>
        <dt>Data freshness</dt>
        <dd className={a.freshness_s > 1.5 ? 'bad' : 'good'}>{fmt(a.freshness_s * 1000)} ms</dd>
        <dt>Bearing wear est.</dt>
        <dd>{d ? d.wear_estimate.toFixed(2) : '-'}</dd>
        <dt>Residual temp / current</dt>
        <dd>
          {d ? `${d.residuals.temperature.toFixed(1)} °C / ${d.residuals.current.toFixed(2)} A` : '-'}
        </dd>
        <dt>Last telemetry</dt>
        <dd className="small">{a.telemetry ? `${a.telemetry.event_id} · ${a.telemetry.timestamp.slice(11, 23)}` : '-'}</dd>
      </dl>
    </div>
  );
}
