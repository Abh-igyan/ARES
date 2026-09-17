'use client';

import { useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';
import { control } from './api';

const SCENARIOS = [
  { id: 'normal', k: 'A', n: 'Normal operation', d: 'Trusted command 1100 rpm passes all gates' },
  { id: 'bearing', k: 'B', n: 'Bearing degradation', d: 'Vibration rises, twin-sized speed cut' },
  { id: 'tamper', k: 'C', n: 'MITM tampering', d: '1200 rpm rewritten to 3000 in transit' },
  { id: 'spoof', k: 'D', n: 'Sensor spoofing', d: 'Vibration faked healthy, physics disagree' },
  { id: 'overspeed', k: 'E', n: 'Unsafe setpoint', d: 'Trusted 1900 rpm overheats per twin' },
];

export default function ScenarioBar({ snap, onBusy }: { snap?: EngineSnapshot; onBusy?: (msg: string) => void }) {
  const [rpm, setRpm] = useState(1200);
  const [tamper, setTamper] = useState(false);
  const run = async (body: Record<string, unknown>, label: string) => {
    const r = await control(body);
    onBusy?.(r.ok ? label : `Error: ${r.error}`);
  };
  return (
    <div className="panel">
      <div className="panel-title">
        Scenarios <span className="tag sim">simulated asset & cyber events</span>
      </div>
      <div className="scenarios">
        {SCENARIOS.map((s) => (
          <button key={s.id} className={`sc-btn ${snap?.scenario?.id === s.id ? 'active' : ''}`} onClick={() => run({ action: 'scenario', id: s.id }, `Scenario ${s.k} started`)}>
            <span className="k">{s.k}</span>
            <span className="n">{s.n}</span>
            <span className="d">{s.d}</span>
          </button>
        ))}
      </div>
      <div className="controls">
        <label>
          Operator command
          <input className="input" type="number" value={rpm} min={0} max={5000} step={100} onChange={(e) => setRpm(Number(e.target.value))} />
          rpm
        </label>
        <label>
          <input type="checkbox" checked={tamper} onChange={(e) => setTamper(e.target.checked)} /> MITM rewrites to 3000
        </label>
        <button className="btn" onClick={() => run({ action: 'command', rpm, tamper }, `Command ${rpm} rpm sent`)}>
          Send command
        </button>
        <span className="spacer" style={{ flex: 1 }} />
        <button className="btn ghost" onClick={() => run({ action: 'malformed' }, 'Malformed packet injected')}>
          Inject malformed packet
        </button>
        <button className="btn ghost" onClick={() => run({ action: 'healthy' }, 'Healthy asset restored')}>
          Restore healthy asset
        </button>
        {snap?.asset.state === 'SAFE_MODE' && (
          <button className="btn primary" onClick={() => run({ action: 'resume' }, 'Resumed normal operation')}>
            Resume from safe mode
          </button>
        )}
        <button className="btn danger" onClick={() => run({ action: 'reset' }, 'Engine reset')}>
          Reset engine
        </button>
      </div>
    </div>
  );
}
