'use client';

import type { EngineSnapshot } from '@/engine/engine';
import { pretty } from './api';

export default function AssetCards({ snap }: { snap: EngineSnapshot }) {
  const a = snap.asset;
  const physical = a.telemetry?.telemetry_profile === 'arduino_ir_sw420';
  const vibrationEvents = a.telemetry?.vibration_events_per_sec;
  const vibration = a.telemetry?.vibration;
  return (
    <div className="asset-cards" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
      <div className="ac-card" style={{ borderRadius: '2px' }}><div className="ac-lbl">System State</div><div className={`ac-val ac-${a.severity}`}>{pretty(a.state)}</div></div>
      <div className="ac-card" style={{ borderRadius: '2px' }}><div className="ac-lbl">Speed</div><div className="ac-val mono">{a.telemetry?.rpm.toFixed(0) ?? '-'} <span className="ac-unit">rpm</span></div><div className="ac-sub">Target / Baseline: {a.setpoint}</div></div>
      <div className="ac-card" style={{ borderRadius: '2px' }}>
        <div className="ac-lbl">{physical ? 'Vibration Events' : 'Vibration'}</div>
        <div className={`ac-val mono ${physical && vibrationEvents && vibrationEvents > 0 ? 'warnc' : !physical && vibration !== null && vibration !== undefined && vibration > 0.5 ? 'bad' : !physical && vibration !== null && vibration !== undefined && vibration > 0.2 ? 'warnc' : ''}`}>
          {physical ? (vibrationEvents?.toFixed(0) ?? '-') : vibration?.toFixed(3) ?? '-'} <span className="ac-unit">{physical ? '/sec' : 'mm/s'}</span>
        </div>
        <div className="ac-sub">{physical ? 'Qualitative SW-420' : a.vibration_sensor_trusted ? 'Sensor trusted' : <span className="bad">Untrusted</span>}</div>
      </div>
      <div className="ac-card" style={{ borderRadius: '2px' }}><div className="ac-lbl">Edge Connection</div><div className={`ac-val ${snap.assetConnection.connected ? 'good' : 'bad'}`}>{snap.assetConnection.connected ? 'ONLINE' : 'OFFLINE'}</div><div className="ac-sub mono">{snap.assetMode} mode</div></div>
    </div>
  );
}
