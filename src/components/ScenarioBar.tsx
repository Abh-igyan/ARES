'use client';

import { useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';
import { control } from './api';

const PRIMARY_SCENARIOS = [
  { id: 'normal', k: 'A', n: 'Normal operation' },
  { id: 'bearing', k: 'B', n: 'Physical Fault (Bearing)' },
  { id: 'tamper', k: 'C', n: 'Command tampering (simulated in-transit modification)' },
];

const ADVANCED_SCENARIOS = [
  { id: 'spoof', k: 'D', n: 'Sensor spoofing' },
  { id: 'overspeed', k: 'E', n: 'Unsafe setpoint' },
];

export default function ScenarioBar({ snap, onBusy }: { snap?: EngineSnapshot; onBusy?: (msg: string) => void }) {
  const [rpm, setRpm] = useState(1200);
  const [tamper, setTamper] = useState(false);
  const [selectedScenario, setSelectedScenario] = useState('normal');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const run = async (body: Record<string, unknown>, label: string) => {
    const r = await control(body);
    onBusy?.(r.ok ? label : `Error: ${r.error}`);
  };

  const runScada = async (target: number, compromised: 'none' | 'unsafe' = 'none') => {
    const response = await fetch('/api/control-source', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target_rpm: target, compromised }) });
    const body = await response.json() as { ok?: boolean; error?: string; decision?: string; status?: string };
    onBusy?.(body.ok ? `SCADA ${target} rpm: ${body.decision ?? 'submitted'} (${body.status ?? ''})` : `Error: ${body.error ?? 'SCADA request failed'}`);
  };

  const handleRunScenario = () => {
    const s = [...PRIMARY_SCENARIOS, ...ADVANCED_SCENARIOS].find(x => x.id === selectedScenario);
    if (s) run({ action: 'scenario', id: s.id }, `Scenario ${s.k} started`);
  };

  return (
    <div className="panel scenario-compact">
      <div className="sc-main-row">
        <div className="sc-group">
          <span className="sc-label">Scenario:</span>
          <select 
            className="input" 
            value={selectedScenario} 
            onChange={(e) => setSelectedScenario(e.target.value)}
          >
            <optgroup label="Primary Demos">
              {PRIMARY_SCENARIOS.map(s => <option key={s.id} value={s.id}>{s.k} - {s.n}</option>)}
            </optgroup>
            <optgroup label="Advanced">
              {ADVANCED_SCENARIOS.map(s => <option key={s.id} value={s.id}>{s.k} - {s.n}</option>)}
            </optgroup>
          </select>
          <button className="btn primary" onClick={handleRunScenario}>Run Scenario</button>
        </div>

        <div className="sc-divider" />

        <div className="sc-group">
          <span className="sc-label">Cmd:</span>
          <input className="input" type="number" value={rpm} min={300} max={1800} step={100} onChange={(e) => setRpm(Number(e.target.value))} style={{ width: '80px' }} />
          <span className="sc-label">rpm</span>
          <button className="btn" onClick={() => run({ action: 'command', rpm, tamper }, `Command ${rpm} rpm sent`)}>Send</button>
          <button className="btn warning" onClick={() => run({ action: 'gradual_stop' }, 'Gradual stop initiated: ramping down to 0 rpm')} title="Smoothly ramp down motor to 0 RPM">Gradual Stop</button>
        </div>

        <div style={{ flex: 1 }} />
        
        <button className="btn ghost drawer-toggle" onClick={() => setShowAdvanced(!showAdvanced)}>
          {showAdvanced ? 'Hide Advanced Controls' : 'Advanced Controls'}
        </button>
        <button className="btn ghost" onClick={() => void runScada(1400)}>SCADA 1400</button>
        <button className="btn ghost" onClick={() => void runScada(3000, 'unsafe')}>SCADA unsafe</button>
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

      {showAdvanced && (
        <div className="sc-advanced-row">
          <label>
            <input type="checkbox" checked={tamper} onChange={(e) => setTamper(e.target.checked)} /> MITM rewrites to 3000
          </label>
          <button className="btn ghost" onClick={() => run({ action: 'malformed' }, 'Malformed packet injected')}>Inject malformed packet</button>
          <button className="btn ghost" onClick={() => run({ action: 'healthy' }, 'Healthy asset restored')}>Restore healthy asset</button>
          {snap?.asset.state === 'SAFE_MODE' && (
            <button className="btn primary" onClick={() => run({ action: 'resume' }, 'Resumed normal operation')}>Resume from safe mode</button>
          )}
          <button className="btn danger" onClick={() => run({ action: 'reset' }, 'Engine reset')}>Reset engine</button>
        </div>
      )}
    </div>
  );
}
