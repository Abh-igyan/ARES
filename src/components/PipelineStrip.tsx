'use client';

import type { EngineSnapshot } from '@/engine/engine';

const DISPLAY_STAGES = ['Sense', 'Diagnose', 'Validate', 'Approve', 'Execute', 'Verify'];

/**
 * Lights the enforcement stage the engine actually reached. For an incident
 * this is the incident stage; for a direct command (the normal SCADA path) it
 * is the last stage recorded by the engine, so the strip is never cosmetic.
 */
export default function PipelineStrip({ snap }: { snap: EngineSnapshot }) {
  let activeDisplayIndex = 0;
  let detail = 'idle: sensing telemetry';
  const recentDirect = snap.lastPipeline && snap.t - snap.lastPipeline.t < 12;
  if (snap.active) {
    switch (snap.stage) {
      case 'SENSE': activeDisplayIndex = 0; break;
      case 'REASON': activeDisplayIndex = 1; break;
      case 'VALIDATE': activeDisplayIndex = 2; break;
      case 'APPROVE': activeDisplayIndex = 3; break;
      case 'ACT': activeDisplayIndex = snap.pendingApproval ? 3 : 4; break;
      case 'VERIFY': activeDisplayIndex = 5; break;
      default: activeDisplayIndex = 5;
    }
    detail = `${snap.active.incident_id}: ${snap.active.phase.toLowerCase()}`;
  } else if (recentDirect && snap.lastPipeline) {
    switch (snap.lastPipeline.stage) {
      case 'SENSE': activeDisplayIndex = 0; break;
      case 'VALIDATE': activeDisplayIndex = 2; break;
      case 'APPROVE': activeDisplayIndex = 3; break;
      case 'ACT': activeDisplayIndex = 4; break;
      case 'VERIFY': activeDisplayIndex = 5; break;
      default: activeDisplayIndex = 0;
    }
    detail = snap.lastPipeline.detail;
  }

  return (
    <div className="pipeline-compact" title={detail}>
      {DISPLAY_STAGES.map((label, i) => {
        const stateClass = i === activeDisplayIndex ? 'pl-active' : i < activeDisplayIndex ? 'pl-done' : 'pl-pending';
        return (
          <div key={label} className={`pl-stage ${stateClass}`}>
            <span className="pl-label">{label}</span>
            {i < DISPLAY_STAGES.length - 1 && <span className="pl-chevron">›</span>}
          </div>
        );
      })}
      <span className="pl-detail mono">{detail}</span>
    </div>
  );
}
