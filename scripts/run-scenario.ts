// Headless, reproducible scenario runner.
// Usage: npm run scenario -- C            (ARES mode)
//        npm run scenario -- C rules_only (baseline)
import { AresEngine } from '../src/engine/engine';
import { scenarioById } from '../src/engine/scenarios';
import type { EngineMode } from '../src/engine/types';

const key = process.argv[2] ?? 'B';
const mode = (process.argv[3] ?? 'ares') as EngineMode;
const seconds = Number(process.argv[4] ?? 60);
const sc = scenarioById(key);
if (!sc) {
  console.error(`Unknown scenario ${key}. Use A-E.`);
  process.exit(1);
}

const e = new AresEngine({ mode, seed: 7, autoApproveAfterS: 3 });
for (let i = 0; i < 12; i++) e.step(); // settle
e.startScenario(sc.id);
const verbose = process.env.VERBOSE === '1';
for (let i = 0; i < seconds / 0.25; i++) {
  e.step();
  if (verbose && i % 4 === 0) {
    const tr = e.asset.truth();
    const d = e.detection!;
    console.log(
      `t=${e.t.toFixed(1)} state=${e.sm.state.padEnd(18)} rpm=${e.latest!.rpm.toFixed(0)} T=${e.latest!.temperature?.toFixed(1) ?? '-'} vib=${e.latest!.vibration?.toFixed(3) ?? '-'} (true ${tr.vibration.toFixed(3)}) I=${e.latest!.current?.toFixed(2) ?? '-'} score=${d.score} ml=${d.ml_score} resT=${d.residuals.temperature} resI=${d.residuals.current} wear=${d.wear_estimate}`,
    );
  }
}

console.log(`\n=== Scenario ${sc.key}: ${sc.name} [${mode}] ===`);
console.log(`Expected: ${sc.expected}\n`);
for (const inc of e.incidents) {
  console.log(`--- ${inc.incident_id} ${inc.diagnosis?.classification ?? ''} -> ${inc.disposition}`);
  for (const tl of inc.timeline) console.log(`  t=${tl.t.toFixed(2).padStart(6)}  ${tl.stage.padEnd(18)} ${tl.result}`);
  if (inc.decision_latency_ms !== undefined) console.log(`  decision compute latency: ${inc.decision_latency_ms} ms`);
}
if (!e.incidents.length) {
  console.log('No incidents. Audit tail:');
  for (const a of e.audit.tail(10)) console.log(`  t=${a.t}  ${a.stage.padEnd(16)} ${a.summary}`);
}
const s = e.snapshot();
console.log('\nGround-truth metrics:', JSON.stringify(e.metrics, null, 2));
console.log('Perf:', JSON.stringify(s.perf));
