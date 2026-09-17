# ARES: Autonomous Rugged Edge Sentinel

Tata Technologies InnoVent-27 · Stage 2 Virtual POC · Category 3.2.2.5 (Edge AI for connected, secure and intelligent industrial systems)

ARES is an edge-native decision layer. It turns motor telemetry and cyber-physical events into **policy-gated, digital-twin-validated, auditable actions**. The AI can detect, diagnose and explain. It can never drive the actuator directly.

```
SENSE -> REASON -> VALIDATE -> ACT -> VERIFY -> LEARN
```

## Quick start

Requirements: Node.js 20+ (tested on Node 22, Windows 11).

```bash
npm install
npm run demo          # production build + server on http://localhost:3210
```

Other commands:

```bash
npm run dev           # dev server on :3210
npm test              # 22 unit + end-to-end scenario tests
npm run scenario -- C # headless run of scenario C, prints full audit timeline
npm run evaluate      # baseline comparison, 150 seeded runs, writes data/evaluation.json
```

Optional AI explanations: create `.env.local` with `ANTHROPIC_API_KEY=...`. Without a key ARES uses a deterministic template, which is the intended offline/edge behaviour.

## What is in the demo

| Key | Scenario | What ARES does |
|---|---|---|
| A | Normal operation | Trusted 1100 rpm command passes trust, policy and twin. No incident. |
| B | Bearing degradation | Detects vibration, diagnoses mechanical fault, twin sizes a speed cut, executes, verifies STABILIZED. |
| C | MITM command tampering | 1200 rpm rewritten to 3000 rpm in transit. Signature and journal mismatch. Command rejected, remote isolation needs operator approval. Motor never sees 3000. |
| D | Vibration sensor spoofing | Sensor reports healthy, but heat and current disagree with physics. Low-confidence diagnosis, human approval, then fail-safe SAFE_MODE when recovery cannot be verified. |
| E | Unsafe authorized setpoint | Trusted operator asks for 1900 rpm, inside the static 2000 limit. Twin predicts overheating, so ARES clamps to 1700 rpm. |

## Project layout

```
src/engine/      ARES core, framework-free TypeScript (portable to an edge gateway)
  physics.ts       Level-2 motor model shared by simulator and twin
  simulator.ts     the "real" asset, with hidden faults and noise
  ingest.ts        schema, sequence and freshness validation
  detection.ts     rules + twin residuals + Mahalanobis residual model
  cyber.ts         HMAC-signed commands, operator journal, deterministic MITM simulator
  diagnosis.ts     evidence fusion with uncertainty and alternatives
  actions.ts       bounded candidate generation
  policy.ts        12 deterministic policies + execution grants
  twin.ts          counterfactual rollout and safe-speed search
  executor.ts      only accepts policy-minted grants
  verification.ts  observed vs predicted outcome
  learning.ts      outcome memory
  audit.ts         append-only log, also written to data/audit.jsonl
  engine.ts        orchestrator and state machine wiring
  explain.ts       read-only LLM explanation with template fallback
  baseline.ts      alert-only and rules-only comparison
src/app/         Next.js dashboard and API routes (SSE stream at /api/stream)
src/components/  dashboard panels
tests/           vitest suite
scripts/         headless scenario runner and evaluation
docs/            DEMO_SCRIPT.md, architecture.md, evaluation.md
```

See `docs/DEMO_SCRIPT.md` before presenting.
