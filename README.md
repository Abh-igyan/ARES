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
npm test              # unit + end-to-end scenario tests
npm run control-source # separate simulated SCADA/PLC SET_RPM source
npm run scenario -- C # headless run of scenario C, prints full audit timeline
npm run evaluate      # baseline comparison, 150 seeded runs, writes data/evaluation.json
```

## Physical Arduino mode

ARES can consume the existing Arduino Uno motor prototype without replacing the simulator. Set `ASSET_MODE=physical` for the Next.js process and run the separate Python bridge described in [`edge_bridge/README.md`](edge_bridge/README.md). The bridge reads the Arduino at 115200 baud, parses RPM, IR pulse count, and SW-420 vibration events/sec, then posts to `POST /api/telemetry`.

Physical control uses the same signed SCADA intent boundary as simulation. The dashboard convenience actions `SCADA 1400` and `SCADA unsafe` never access the executor or serial port directly. Physical commands are bounded to 300-1800 RPM with a 500 RPM step limit. Arduino starts at PWM 120, caps PWM at 200, ramps gradually, and remains running while the bridge refreshes the accepted command lease. If refreshes stop, the Arduino watchdog stops the motor after three seconds.

Physical telemetry continues through ARES ingestion, deterministic detection and diagnosis, digital-twin validation, policy, provenance, execution gating, verification, learning, and audit. Phase 4 adds a signed, safety-bounded actuator queue and Arduino ACK path; the simulator remains the default when `ASSET_MODE` is unset or `simulated`.

The SW-420 value is a qualitative transition count only. It is shown as `vibration events/sec` and is never treated as acceleration, RMS, g-force, or simulator `mm/s` vibration.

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
  physicalArduinoAssetAdapter.ts  HTTP-fed Arduino telemetry and actuator queue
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
  api/telemetry/  normalized external edge telemetry ingress
src/components/  dashboard panels
tests/           vitest suite
scripts/         headless scenario runner and evaluation
edge_bridge/     Python pyserial bridge for the Arduino USB serial link
docs/            DEMO_SCRIPT.md, architecture.md, evaluation.md
```

See `docs/DEMO_SCRIPT.md` before presenting. See [`docs/control_source_enforcement.md`](docs/control_source_enforcement.md) for the control-source contract and six-stage audit.
