'use client';

import type { EngineSnapshot } from '@/engine/engine';

const STAGES = [
  { s: 'SENSE', x: 'telemetry · commands · trust' },
  { s: 'REASON', x: 'detection · diagnosis' },
  { s: 'VALIDATE', x: 'policy · digital twin' },
  { s: 'ACT', x: 'bounded execution' },
  { s: 'VERIFY', x: 'observed vs predicted' },
  { s: 'LEARN', x: 'outcome memory · audit' },
];
const DISPLAY_STAGES = ['Sense', 'Diagnose', 'Validate', 'Approve', 'Execute', 'Verify'];

export default function PipelineStrip({ snap }: { snap: EngineSnapshot }) {
  const idx = snap.active ? STAGES.findIndex((x) => x.s === snap.stage) : -1;
  let activeDisplayIndex = -1;
  if (!snap.active) {
    activeDisplayIndex = 0; // Sense
  } else {
    switch (snap.stage) {
      case 'SENSE': activeDisplayIndex = 0; break;
      case 'REASON': activeDisplayIndex = 1; break; // Diagnose
      case 'VALIDATE': activeDisplayIndex = 2; break;
      case 'APPROVE': activeDisplayIndex = 3; break;
      case 'ACT': activeDisplayIndex = snap.pendingApproval ? 3 : 4; break;
      case 'VERIFY': activeDisplayIndex = 5; break;
      default: activeDisplayIndex = 5;
    }
  }

  return (
    <div className="pipeline-compact">
      {DISPLAY_STAGES.map((label, i) => {
        const stateClass = i === activeDisplayIndex ? 'pl-active' : i < activeDisplayIndex ? 'pl-done' : 'pl-pending';
        return (
          <div key={label} className={`pl-stage ${stateClass}`}>
            <span className="pl-label">{label}</span>
            {i < DISPLAY_STAGES.length - 1 && <span className="pl-chevron">›</span>}
          </div>
        );
      })}
    </div>
  );
}
