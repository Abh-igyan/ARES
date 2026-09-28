# ARES architecture

## Shape

A modular monolith (PRD 15.2). One Node.js process runs the engine at 4 Hz and serves the dashboard. The engine in `src/engine` has no web-framework imports, so the same code runs in tests, in the headless scripts and in the server.

```mermaid
flowchart TD
  SIM[Simulated motor<br/>hidden wear, noise, spoofing] -->|telemetry| ADAPTER[Asset adapter]
  ARD[Arduino + Python edge bridge<br/>USB serial -> HTTP] -->|normalized telemetry| ADAPTER
  ADAPTER --> ING[Ingest<br/>schema, sequence, freshness]
  OPS[Operator console] -->|signed command| MITM[Cyber-event simulator]
  MITM --> TRUST[Trust assessment<br/>HMAC, journal, source, sequence, freshness, remote access]
  ING --> DET[Detection<br/>rules + twin residuals + residual model]
  DET --> DIAG[Diagnosis / evidence fusion]
  TRUST --> DIAG
  DIAG --> CAND[Bounded candidate actions]
  CAND --> TWIN[Digital-twin validator<br/>30 s counterfactual rollout]
  TWIN --> POL[Policy engine<br/>12 deterministic rules]
  POL -->|ALLOW| GRANT[Execution grant]
  POL -->|REQUIRE APPROVAL| OPGATE[Operator gate]
  OPGATE -->|approved| GRANT
  GRANT --> EXEC[Executor<br/>allowlist, bounds, expiry, dedupe]
  EXEC --> SIM
  EXEC -->|signed SET_RPM / SAFE_STATE queue| ARD
  ARD -->|signed ACK/NACK, bearer token| EXEC
  EXEC --> VER[Verification<br/>observed vs predicted]
  VER -->|failed| SAFE[Fail-safe SAFE_MODE]
  VER --> LEARN[Outcome memory]
  DIAG -.read-only.-> LLM[LLM explanation]
  POL --> AUD[(Append-only audit<br/>data/audit.jsonl)]
  EXEC --> AUD
  VER --> AUD
```

## Safety authority

The order follows PRD 13.1. Evidence feeds candidates. Candidates go through trust, twin and policy. Only the policy engine can mint an `ExecutionGrant`, and grants are tracked in a module-private `WeakSet`. The executor refuses any object that is not in that set. A forged grant is refused in the test suite. The LLM module imports only types and the SDK.

## Motor model (`physics.ts`)

With reference speed 1200 rpm and speed factor f = (rpm / 1200)²:

| Quantity | Model |
|---|---|
| Speed | first-order lag to setpoint, time constant 1 s |
| Temperature | first-order lag, time constant 12 s, towards 30 + 25·f·(load/0.55) + 25·wear·f °C |
| Vibration | f · (0.12 + 0.9·wear) mm/s |
| Current | 1.0 + 3.0·load·(rpm/1200) + 0.8·wear·load A |

The simulator adds sensor noise and hidden faults. The twin uses the same equations but initialises from observed telemetry and estimates wear from vibration. When the vibration sensor is untrusted, or the physical Arduino profile lacks thermal/current/load/amplitude channels, the twin reports UNPREDICTABLE.

## Detection

- Threshold scores for vibration, temperature, current and speed envelope.
- A shadow twin tracks expected temperature and current. Residuals above tolerance raise the score.
- A 2-D Mahalanobis model over the residuals, fitted on 710 samples of synthetic normal operation at 10 different speeds with a separate seed.
- Anomaly requires score ≥ 0.6 for 4 consecutive ticks. Warning at 0.35.

## Policies (`policy.ts`)

| ID | Rule | Effect |
|---|---|---|
| P01 | Action type not allowlisted | REJECT |
| P02 | Setpoint above 1800 rpm | REJECT |
| P03 | Setpoint below 300 rpm | REJECT |
| P04 | Telemetry older than 1.5 s | DEFER |
| P05 | Command failed trust | REJECT |
| P06 | Remote command while remote isolated | REJECT |
| P07 | More than 3 actuations in 10 s | DEFER |
| P08 | High-risk action | REQUIRE_OPERATOR_APPROVAL |
| P09 | Twin UNSAFE / UNPREDICTABLE / SAFE_WITH_CONSTRAINTS | REJECT / APPROVAL / ALLOW_WITH_CONSTRAINTS |
| P10 | Diagnosis confidence below 0.6 | REQUIRE_OPERATOR_APPROVAL |
| P11 | Conflicting evidence on a non-low-risk actuation | REQUIRE_OPERATOR_APPROVAL |
| P12 | Safe-mode transition after failed verification | pre-authorized ALLOW |

The most restrictive effect wins.

## State machine

The FR-02 states and allowed transitions are in `stateMachine.ts`. Invalid transitions throw, and that is tested.

## Physical mode

The physical mode is selected with `ASSET_MODE=physical`. The Python bridge reads the Arduino USB serial port and posts to `/api/telemetry`; the backend never opens the serial port. The `PhysicalArduinoAssetAdapter` exposes the newest accepted packet to the same engine tick used by simulation and queues only policy-approved signed actuator commands. ARES, the bridge, and Arduino enforce 300-1800 RPM; ARES and the bridge enforce a 500 RPM command step; Arduino enforces PWM <= 200, gradual ramping, and a watchdog.

The Arduino packet contains RPM, one-second IR pulse count, and qualitative SW-420 vibration events/sec. It does not contain temperature, current, load, or calibrated vibration amplitude. Profile-aware detection skips simulator-only physics residuals, while RPM envelope checks and all existing provenance, policy, audit, and dashboard paths remain active.

Command lifecycle in physical mode: `DISPATCHED` (queued, signed, expires in 3 s) -> `ACKED` (Arduino accepted; bridge-signed ACK) -> `APPLIED` (telemetry verification confirmed the target) or `REJECTED` (bridge/Arduino NACK) or `EXPIRED`. Fail-safe uses `SAFE_STATE` (0 rpm), which the physical twin always accepts as the safe direction; `SAFE_MODE` is declared only after telemetry shows the motor below the envelope, otherwise the incident escalates with `SAFE_STATE_UNCONFIRMED`. The edge routes require the bridge bearer token, physical telemetry is accepted only from the registered `EDGE_SOURCE_ID` within a clock-skew window, and the audit log is a SHA-256 hash chain. See `docs/security_review_2026-09-28.md`.

## What is simulated

The motor, its faults, the sensor spoofing and the man-in-the-middle are all simulated and deterministic per seed. No real network traffic is intercepted. The dashboard tags simulated content, twin predictions, deterministic policy output and AI text separately (FR-12).
