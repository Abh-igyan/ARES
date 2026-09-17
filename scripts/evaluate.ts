// Baseline comparison (PRD 19-20). Writes data/evaluation.json and prints a markdown table.
import { mkdirSync, writeFileSync } from 'node:fs';
import { runBaselines } from '../src/engine/baseline';

const started = Date.now();
const rows = runBaselines({ seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], seconds: 90 });
mkdirSync('data', { recursive: true });
writeFileSync('data/evaluation.json', JSON.stringify({ generated_at: new Date().toISOString(), seeds: 10, seconds_per_run: 90, rows }, null, 2));

const f = (x: number | undefined) => (x === undefined ? '-' : String(x));
console.log('| Scenario | Mode | Detected | Unsafe cmds applied | Envelope violation (s) | Max true temp °C | Max true rpm | Actions | Approvals | Detect (s) | Stabilize (s) | Decision ms |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  console.log(
    `| ${r.scenario} ${r.scenarioName} | ${r.mode} | ${r.detected * 100}% | ${r.unsafeCommandsApplied} | ${r.violationSeconds} | ${r.maxTrueTemperature} | ${r.maxTrueRpm} | ${r.actionsExecuted} | ${r.approvalsRequested} | ${f(r.timeToDetectS)} | ${f(r.timeToStabilizeS)} | ${f(r.decisionLatencyMs)} |`,
  );
}
console.log(`\n${rows.length * 10} runs in ${((Date.now() - started) / 1000).toFixed(1)} s. Written to data/evaluation.json`);
