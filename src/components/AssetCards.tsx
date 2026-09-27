'use client';

import type { EngineSnapshot } from '@/engine/engine';
import { pretty } from './api';

export default function AssetCards({ snap }: { snap: EngineSnapshot }) {
  const a = snap.asset;
  const physical = a.telemetry?.telemetry_profile === 'arduino_ir_sw420';
  const vibrationEvents = a.telemetry?.vibration_events_per_sec;
  const temperature = a.telemetry?.temperature;
  const current = a.telemetry?.current;
  const vibration = a.telemetry?.vibration;
  return (
    <div className="asset-cards">
      <div className="ac-card"><div className="ac-lbl">State</div><div className={`ac-val ac-${a.severity}`}>{pretty(a.state)}</div></div>
      <div className="ac-card"><div className="ac-lbl">Speed</div><div className="ac-val mono">{a.telemetry?.rpm.toFixed(0) ?? '-'} <span className="ac-unit">rpm</span></div><div className="ac-sub">target: {a.setpoint}</div></div>
      <div className="ac-card">
        <div className="ac-lbl">{physical ? 'Vibration events' : 'Vibration'}</div>
        <div className={`ac-val mono ${physical && vibrationEvents && vibrationEvents > 0 ? 'warnc' : !physical && vibration !== null && vibration !== undefined && vibration > 0.5 ? 'bad' : !physical && vibration !== null && vibration !== undefined && vibration > 0.2 ? 'warnc' : ''}`}>
          {physical ? (vibrationEvents?.toFixed(0) ?? '-') : vibration?.toFixed(3) ?? '-'} <span className="ac-unit">{physical ? '/sec' : 'mm/s'}</span>
        </div>
        <div className="ac-sub">{physical ? 'qualitative SW-420 count' : a.vibration_sensor_trusted ? 'sensor trusted' : <span className="bad">untrusted</span>}</div>
      </div>
      <div className="ac-card">
        <div className="ac-lbl">Temperature</div>
        <div className={`ac-val mono ${temperature !== null && temperature !== undefined && temperature > 85 ? 'bad' : temperature !== null && temperature !== undefined && temperature > 70 ? 'warnc' : ''}`}>
          {temperature?.toFixed(1) ?? '-'} <span className="ac-unit">{physical ? 'unavailable' : 'C'}</span>
        </div>
        <div className="ac-sub">{physical ? 'not measured by prototype' : `current: ${current?.toFixed(2) ?? '-'} A`}</div>
      </div>
      <div className="ac-card"><div className="ac-lbl">Connection</div><div className={`ac-val ${snap.assetConnection.connected ? 'good' : 'bad'}`}>{snap.assetConnection.connected ? 'ONLINE' : 'OFFLINE'}</div><div className="ac-sub mono">{snap.assetMode}</div></div>
    </div>
  );
}
