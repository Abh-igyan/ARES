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
  const [pin, setPin] = useState(() => typeof window !== 'undefined' ? localStorage.getItem('ares_pin') || '' : '');

  const handlePinChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setPin(val);
    localStorage.setItem('ares_pin', val);
  };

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
    <div className="panel operator-console" style={{ background: 'var(--panel)' }}>
      <div className="panel-title" style={{ marginBottom: 12 }}>Operator Control Console</div>
      <div className="sc-main-row" style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
        
        {/* NORMAL OPERATOR CONTROLS */}
        <div className="sc-group" style={{ display: 'flex', alignItems: 'center', gap: '10px', background: 'var(--panel-2)', padding: '8px 12px', border: '1px solid var(--border)', borderRadius: '2px' }}>
          <span className="sc-label" style={{ color: pin === '1234' ? 'var(--ok)' : 'var(--crit)', fontWeight: 700 }}>Operator PIN:</span>
          <input 
            className="input mono" 
            type="password" 
            value={pin} 
            onChange={handlePinChange} 
            placeholder="****" 
            style={{ width: '60px', background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border-strong)', padding: '4px', textAlign: 'center' }} 
          />
          <div className="sc-divider" style={{ width: '1px', height: '24px', background: 'var(--border)', margin: '0 4px' }} />
          
          <span className="sc-label">Setpoint:</span>
          <input 
            className="input mono" 
            type="number" 
            value={rpm} min={300} max={1800} step={100} 
            onChange={(e) => setRpm(Number(e.target.value))} 
            style={{ width: '70px', background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border-strong)', padding: '4px' }} 
          />
          <span className="sc-label">rpm</span>
          <button className="btn primary" onClick={() => run({ action: 'command', rpm, tamper }, `Command ${rpm} rpm sent`)}>Execute</button>
          <button className="btn warning" onClick={() => run({ action: 'gradual_stop' }, 'Gradual stop initiated: ramping down to 0 rpm')}>Gradual Stop</button>
        </div>

        <div style={{ flex: 1 }} />

        {snap?.asset.state === 'SAFE_MODE' && (
          <button className="btn primary" onClick={() => run({ action: 'resume' }, 'Resumed normal operation')}>
            Resume from Safe Mode
          </button>
        )}
        
        <button className="btn ghost drawer-toggle" onClick={() => setShowAdvanced(!showAdvanced)} style={{ border: '1px solid var(--border)' }}>
          {showAdvanced ? 'Hide Simulation Controls' : 'Show Simulation Controls'}
        </button>
      </div>

      {/* DEMO / SIMULATION CONTROLS */}
      {showAdvanced && (
        <div className="sc-advanced-row" style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px dashed var(--border-strong)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div className="panel-title" style={{ color: 'var(--warn)' }}>Simulation & Demo Inputs (Not part of normal operation)</div>
          
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="sc-label">Automated Scenarios:</span>
            <select 
              className="input mono" 
              value={selectedScenario} 
              onChange={(e) => setSelectedScenario(e.target.value)}
              style={{ background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border-strong)', padding: '4px' }}
            >
              <optgroup label="Primary Demos">
                {PRIMARY_SCENARIOS.map(s => <option key={s.id} value={s.id}>{s.k} - {s.n}</option>)}
              </optgroup>
              <optgroup label="Advanced">
                {ADVANCED_SCENARIOS.map(s => <option key={s.id} value={s.id}>{s.k} - {s.n}</option>)}
              </optgroup>
            </select>
            <button className="btn ghost" onClick={handleRunScenario}>Run Scenario</button>

            <div className="sc-divider" style={{ width: '1px', height: '24px', background: 'var(--border)' }} />
            
            <span className="sc-label">External SCADA Sim:</span>
            <button className="btn ghost" onClick={() => void runScada(1400)}>Legitimate Request (1400)</button>
            <button className="btn ghost" onClick={() => void runScada(3000, 'unsafe')}>Unsafe Request (3000)</button>

            <div style={{ flex: 1 }} />
            <button className="btn danger" onClick={() => run({ action: 'reset' }, 'Engine reset')}>Reset System</button>
          </div>
        </div>
      )}
    </div>
  );
}
