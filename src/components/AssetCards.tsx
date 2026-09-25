'use client';

import type { EngineSnapshot } from '@/engine/engine';
import { fmt, pretty } from './api';

export default function AssetCards({ snap }: { snap: EngineSnapshot }) {
  const a = snap.asset;
  const d = snap.detection;
  const physical = a.telemetry?.telemetry_profile === 'arduino_ir_sw420';
  const vibrationEvents = a.telemetry?.vibration_events_per_sec;

  return (
    <div className="asset-cards">
      <div className="ac-card">
        <div className="ac-lbl">State</div>
        <div className={`ac-val ac-${a.severity}`}>{pretty(a.state)}</div>
      </div>
      <div className="ac-card">
        <div className="ac-lbl">Speed</div>
        <div className="ac-val mono">
          {a.telemetry ? a.telemetry.rpm.toFixed(0) : '-'} <span className="ac-unit">rpm</span>
        </div>
        <div className="ac-sub">target: {a.setpoint}</div>
      </div>
      <div className="ac-card">
        <div className="ac-lbl">{physical ? 'Vibration events' : 'Vibration'}</div>
        <div className={`ac-val mono ${physical && vibrationEvents && vibrationEvents > 0 ? 'warnc' : !physical && a.telemetry && a.telemetry.vibration > 0.5 ? 'bad' : !physical && a.telemetry && a.telemetry.vibration > 0.2 ? 'warnc' : ''}`}>
          {physical ? (vibrationEvents?.toFixed(0) ?? '-') : a.telemetry ? a.telemetry.vibration.toFixed(3) : '-'} <span className="ac-unit">{physical ? '/sec' : 'mm/s'}</span>
        </div>
        <div className="ac-sub">{physical ? 'qualitative SW-420 count' : a.vibration_sensor_trusted ? 'sensor trusted' : <span className="bad">untrusted</span>}</div>
      </div>
      <div className="ac-card">
        <div className="ac-lbl">Temperature</div>
        <div className={`ac-val mono ${a.telemetry && a.telemetry.temperature > 85 ? 'bad' : a.telemetry && a.telemetry.temperature > 70 ? 'warnc' : ''}`}>
          {physical ? '-' : a.telemetry ? a.telemetry.temperature.toFixed(1) : '-'} <span className="ac-unit">{physical ? 'unavailable' : '°C'}</span>
        </div>
        <div className="ac-sub">{physical ? 'not measured by prototype' : `current: ${a.telemetry ? a.telemetry.current.toFixed(2) : '-'} A`}</div>
      </div>
      <div className="ac-card">
        <div className="ac-lbl">Connection</div>
        <div className={`ac-val ${snap.assetConnection.connected ? 'good' : 'bad'}`}>
          {snap.assetConnection.connected ? 'ONLINE' : 'OFFLINE'}
        </div>
        <div className="ac-sub mono">{snap.assetMode}</div>
      </div>
    </div>
  );
}
