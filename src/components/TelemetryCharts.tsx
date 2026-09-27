'use client';

import type { EngineSnapshot } from '@/engine/engine';

type Key = 'rpm' | 'temperature' | 'vibration' | 'current' | 'vibration_events_per_sec';

type ChartSpec = { key: Key; label: string; unit: string; min: number; max: number; digits: number; limit?: number; warn?: number; color: string };

const MAIN_SPECS: ChartSpec[] = [
  { key: 'rpm', label: 'Speed', unit: 'rpm', min: 0, max: 3200, digits: 0, limit: 2000, color: '#38bdf8' },
  { key: 'temperature', label: 'Temperature', unit: '°C', min: 20, max: 120, digits: 1, limit: 85, warn: 70, color: '#fb923c' },
  { key: 'vibration', label: 'Vibration', unit: 'mm/s', min: 0, max: 0.8, digits: 3, limit: 0.5, warn: 0.2, color: '#34d399' },
  { key: 'current', label: 'Current', unit: 'A', min: 0, max: 6, digits: 2, limit: 5, color: '#facc15' },
];

const PHYSICAL_SPECS: ChartSpec[] = [
  { key: 'rpm', label: 'Speed', unit: 'rpm', min: 0, max: 3200, digits: 0, limit: 2000, color: '#38bdf8' },
  { key: 'vibration_events_per_sec', label: 'Vibration events', unit: 'events/sec', min: 0, max: 100, digits: 0, color: '#fb923c' },
];

const W = 600;
const H = 140;
const PAST = 60;
const FUTURE = 30;

function Chart({ spec, snap }: { spec: (typeof MAIN_SPECS)[number]; snap: EngineSnapshot }) {
  const t1 = snap.t;
  const t0 = t1 - PAST;
  const x = (t: number) => ((t - t0) / (PAST + FUTURE)) * W;
  const y = (v: number) => H - ((Math.min(Math.max(v, spec.min), spec.max) - spec.min) / (spec.max - spec.min)) * H;
  const pts = snap.series.filter((p) => p.t >= t0);
  const line = pts.map((p) => `${x(p.t).toFixed(1)},${y(p[spec.key]).toFixed(1)}`).join(' ');
  const overlay = snap.twinOverlay?.points.filter((p) => p.t >= t0 && p.t <= t1 + FUTURE);
  const twinLine = spec.key === 'vibration_events_per_sec'
    ? undefined
    : overlay?.map((p) => `${x(p.t).toFixed(1)},${y(p[spec.key as 'rpm' | 'temperature' | 'vibration' | 'current']).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const over = last && spec.limit !== undefined && last[spec.key] > spec.limit;
  const warn = last && spec.warn !== undefined && last[spec.key] > spec.warn;
  const twinUnsafe = snap.twinOverlay?.result === 'UNSAFE';
  
  // Target RPM line
  const hasTargetRpm = spec.key === 'rpm';
  const targetRpm = snap.asset.setpoint;

  return (
    <div className="chart chart-large">
      <div className="chart-head">
        <span className="label">{spec.label}</span>
        <span className="val" style={{ color: over ? 'var(--crit)' : warn ? 'var(--warn)' : 'var(--text)' }}>
          {last ? last[spec.key].toFixed(spec.digits) : '-'}
        </span>
        <span className="unit">{spec.unit}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${spec.label} chart`}>
        <rect x={x(t1)} y={0} width={W - x(t1)} height={H} fill="#c084fc08" />
        <line x1={x(t1)} x2={x(t1)} y1={0} y2={H} stroke="#56647a" strokeDasharray="2 3" />
        
        {/* Limit & Warn lines */}
        {spec.limit !== undefined && <line x1={0} x2={W} y1={y(spec.limit)} y2={y(spec.limit)} stroke="#f87171" strokeWidth={1} strokeDasharray="6 4" opacity={0.7} />}
        {spec.warn !== undefined && <line x1={0} x2={W} y1={y(spec.warn)} y2={y(spec.warn)} stroke="#fbbf24" strokeWidth={1} strokeDasharray="2 4" opacity={0.5} />}
        
        {/* Target RPM line */}
        {hasTargetRpm && <line x1={0} x2={W} y1={y(targetRpm)} y2={y(targetRpm)} stroke="#94a3b8" strokeWidth={1} strokeDasharray="4 2" opacity={0.6} />}
        
        {twinLine && <polyline points={twinLine} fill="none" stroke={twinUnsafe ? '#f87171' : '#c084fc'} strokeWidth={2} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
        <polyline points={line} fill="none" stroke={spec.color} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export default function TelemetryCharts({ snap }: { snap: EngineSnapshot }) {
  // Physical telemetry intentionally leaves simulator-only measurements null; this branch only renders them for simulation.
  const tel = snap.asset.telemetry as (NonNullable<typeof snap.asset.telemetry> & { temperature: number; current: number }) | undefined;
  const freshness = Number.isFinite(snap.asset.freshness_s) ? snap.asset.freshness_s : undefined;
  const physical = tel?.telemetry_profile === 'arduino_ir_sw420';
  const specs = physical ? PHYSICAL_SPECS : MAIN_SPECS;
  return (
    <div className="panel">
      <div className="panel-title">
        Live telemetry · {snap.asset.id}
        <span className="tag observed">observed</span>
        {snap.twinOverlay && <span className="tag predicted">twin predicted</span>}
        <span className="spacer" />
        <span className="muted small mono" style={{ textTransform: 'none', letterSpacing: 0 }}>
          last 60 s · next 30 s
        </span>
      </div>
      <div className="charts charts-2col">
        {specs.map((s) => (
          <Chart key={s.key} spec={s} snap={snap} />
        ))}
      </div>
      <div className="metrics-row">
        {physical ? (
          <>
            <div className="metric-chip">
              <div className="mc-lbl">Vibration events</div>
              <div className="mc-val">{tel?.vibration_events_per_sec?.toFixed(0) ?? '-'} <span className="mc-unit">/sec</span></div>
            </div>
            <div className="metric-chip">
              <div className="mc-lbl">RPM pulses</div>
              <div className="mc-val">{tel?.rpm_pulses ?? '-'} <span className="mc-unit">/sec</span></div>
            </div>
          </>
        ) : (
          <>
            <div className="metric-chip">
              <div className="mc-lbl">Temperature</div>
              <div className="mc-val">{tel ? tel.temperature.toFixed(1) : '-'} <span className="mc-unit">°C</span></div>
            </div>
            <div className="metric-chip">
              <div className="mc-lbl">Current</div>
              <div className="mc-val">{tel ? tel.current.toFixed(2) : '-'} <span className="mc-unit">A</span></div>
            </div>
          </>
        )}
        <div className="metric-chip">
          <div className="mc-lbl">Freshness</div>
          <div className="mc-val">{freshness === undefined ? '-' : freshness.toFixed(2)} <span className="mc-unit">s</span></div>
        </div>
        <div className="metric-chip">
          <div className="mc-lbl">Anomaly Score</div>
          <div className="mc-val">{snap.detection ? snap.detection.score.toFixed(3) : '-'}</div>
        </div>
      </div>

      <div className="legend compact-legend">
        <span><i style={{ borderColor: '#38bdf8' }} /> observed</span>
        {!physical && <span><i style={{ borderColor: '#94a3b8', borderTopStyle: 'dashed' }} /> target</span>}
        {!physical && <span><i style={{ borderColor: '#c084fc', borderTopStyle: 'dashed' }} /> twin predicted{snap.twinOverlay ? `: ${snap.twinOverlay.label}` : ''}</span>}
        <span><i style={{ borderColor: '#f87171', borderTopStyle: 'dashed' }} /> {physical ? 'RPM envelope' : 'unsafe limit'}</span>
      </div>
    </div>
  );
}
