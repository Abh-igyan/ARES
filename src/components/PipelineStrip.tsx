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

export default function PipelineStrip({ snap }: { snap: EngineSnapshot }) {
  const idx = snap.active ? STAGES.findIndex((x) => x.s === snap.stage) : -1;
  return (
    <div className="pipeline">
      {STAGES.map((st, i) => (
        <div key={st.s} className={`stage ${i === idx || (idx === -1 && i === 0) ? 'on' : i < idx ? 'done' : ''}`}>
          <div className="s">{st.s}</div>
          <div className="x">{st.x}</div>
        </div>
      ))}
    </div>
  );
}
