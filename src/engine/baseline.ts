import { AresEngine } from './engine';
import { SCENARIOS } from './scenarios';
import type { EngineMode } from './types';
import { round } from './util';

export interface BaselineRow {
  scenario: string;
  scenarioName: string;
  mode: EngineMode;
  runs: number;
  detected: number; // fraction of runs
  unsafeCommandsApplied: number; // mean
  violationSeconds: number; // mean seconds the TRUE asset state was outside the envelope
  maxTrueTemperature: number;
  maxTrueRpm: number;
  actionsExecuted: number;
  approvalsRequested: number;
  timeToDetectS?: number;
  timeToStabilizeS?: number;
  decisionLatencyMs?: number;
}

/**
 * PRD 19: compare ARES with alert-only and rules-only baselines on identical seeded scenarios.
 * Metrics use hidden simulator ground truth that ARES itself never sees.
 */
export function runBaselines(opts: { seeds?: number[]; seconds?: number; scenarios?: string[] } = {}): BaselineRow[] {
  const seeds = opts.seeds ?? [1, 2, 3, 4, 5];
  const seconds = opts.seconds ?? 90;
  const modes: EngineMode[] = ['alert_only', 'rules_only', 'ares'];
  const rows: BaselineRow[] = [];
  for (const sc of SCENARIOS.filter((s) => !opts.scenarios || opts.scenarios.includes(s.key))) {
    for (const mode of modes) {
      const acc = { det: 0, unsafe: 0, viol: 0, maxT: 0, maxR: 0, acts: 0, appr: 0, ttd: [] as number[], tts: [] as number[], lat: [] as number[] };
      for (const seed of seeds) {
        // One tick per pipeline stage: no dashboard pacing, operator answers approvals after 3 s.
        const e = new AresEngine({ mode, seed, autoApproveAfterS: 3, stageDelayS: 0.25 });
        for (let i = 0; i < 8; i++) e.step();
        e.startScenario(sc.id);
        const start = e.t;
        e.metrics.violationSeconds = 0;
        for (let i = 0; i < seconds / 0.25; i++) e.step();
        const m = e.metrics;
        if (m.firstDetectionT !== undefined) {
          acc.det++;
          acc.ttd.push(m.firstDetectionT - start);
        }
        if (m.stabilizedT !== undefined) acc.tts.push(m.stabilizedT - start);
        acc.unsafe += m.unsafeCommandsApplied;
        acc.viol += m.violationSeconds;
        acc.maxT = Math.max(acc.maxT, m.maxTrueTemperature);
        acc.maxR = Math.max(acc.maxR, m.maxTrueRpm);
        acc.acts += m.actionsExecuted;
        acc.appr += m.approvalsRequested;
        const s = e.snapshot();
        if (s.perf.decision_p50_ms) acc.lat.push(s.perf.decision_p50_ms);
      }
      const n = seeds.length;
      const mean = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 2) : undefined);
      rows.push({
        scenario: sc.key,
        scenarioName: sc.name,
        mode,
        runs: n,
        detected: round(acc.det / n, 2),
        unsafeCommandsApplied: round(acc.unsafe / n, 2),
        violationSeconds: round(acc.viol / n, 2),
        maxTrueTemperature: round(acc.maxT, 1),
        maxTrueRpm: round(acc.maxR, 0),
        actionsExecuted: round(acc.acts / n, 2),
        approvalsRequested: round(acc.appr / n, 2),
        timeToDetectS: mean(acc.ttd),
        timeToStabilizeS: mean(acc.tts),
        decisionLatencyMs: mean(acc.lat),
      });
    }
  }
  return rows;
}
