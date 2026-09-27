# Control-source simulation and ARES enforcement

## Data flow

```text
SCADA/PLC simulator (separate process)
  -> signed SET_RPM ControlIntent
  -> POST /api/control { action: "control_intent", intent }
  -> AresEngine.submitControlIntent()
  -> CommandChannel.acceptExternal() / assess()
  -> DigitalTwin.validate()
  -> evaluatePolicy() / authorize()
  -> Executor.execute()
  -> AssetAdapter.setTargetRpm()
  -> telemetry and verification
```

The control source has no access to ARES policy, twin, executor, or asset adapter. Start it independently after the Next.js server:

```powershell
$env:ARES_BACKEND_URL = "http://127.0.0.1:3210"
$env:CONTROL_SOURCE_TARGET_RPM = "1200"
$env:CONTROL_SOURCE_INTERVAL_MS = "5000"
npm.cmd run control-source
```

Compromise demonstrations are available without changing ARES:

```powershell
$env:CONTROL_SOURCE_COMPROMISED = "unsafe"              # signed but unsafe target
$env:CONTROL_SOURCE_COMPROMISED = "tampered_signature"  # payload changed after signing
```

The source key is configured with `ARES_CONTROL_SIGNING_KEY`; the local demo default is `ares-demo-shared-secret`. A production deployment must provision a secret per source and replace the demo key registry with a managed key store.

## Enforcement contract

`AresEngine.submitControlIntent()` is the only backend entry point for external control intents. The engine records an explicit `enforcement_decision` on the command record:

| Decision | Meaning |
|---|---|
| `ALLOW` | Authenticated, fresh, safe and policy-authorized; executor may apply it. |
| `CONSTRAIN` | A policy/twin constraint changes the requested action to a bounded action. |
| `REJECT` | The intent is not permitted; it does not reach the actuator. |
| `SAFE_STATE` | Execution or verification failed and the asset is held or moved toward safe state. |
| `PENDING_APPROVAL` | Policy requires an approval workflow before execution. |

The trust gate checks source authorization, HMAC integrity, external provenance attestation, per-source sequence monotonicity, timestamp freshness, remote isolation, and the RPM envelope. A trusted command still requires current telemetry, digital-twin validation, policy authorization, a policy-minted executor grant, and adapter actuation support.

Verification is outcome-based. For a direct allowed setpoint, `AresEngine` records a six-second verification window and `verify()` checks both operating limits and whether the observed RPM remains within 50 RPM of the intended setpoint. An executor success alone is not considered a successful physical outcome.

## Six-stage audit

The dashboard labels are backed by these engine paths. `REASON` is the implementation label for Diagnose and `ACT` contains the final execution step.

| Stage | Exact implementation | Input/output and status |
|---|---|---|
| Sense | `AresEngine.step()` -> `adapter.readTelemetry()` -> `Ingestor.ingest()` -> `Detector.update()` | Reads adapter telemetry, validates schema/sequence/freshness, updates the latest sample and detection. Implemented. The physical bridge enters through `/api/telemetry` and `ingestPhysicalTelemetry()`. |
| Diagnose | `AresEngine.advance()` phase `DIAGNOSE` -> `diagnose()` | Consumes detection, command trust and twin context; emits a deterministic classification/evidence record. Implemented for incident workflows. Direct healthy commands do not create an incident, so they do not need a fault diagnosis. |
| Validate | `AresEngine.advance()` phase `VALIDATE` -> `DigitalTwin.validate()` | Tests proposed actuating actions against current telemetry, wear/load and physical/twin constraints. Produces `TwinValidation`; does not authorize execution. Implemented. Physical mode correctly returns insufficient/unpredictable validation when its sensors cannot support the forecast. |
| Approve | `AresEngine.advance()` phase `APPROVE` -> `evaluatePolicy()` -> `authorize()` | Applies deterministic policy to the already validated candidate, trust, telemetry age, isolation state and rate limits. `authorize()` mints the only executor grant. Implemented and separated from validation. |
| Execute | `AresEngine.advance()` phase `EXECUTE` -> `executeCandidate()` -> `Executor.execute()` -> `AssetAdapter` | Checks the policy grant, allowlist, expiry, duplicate and adapter actuation capability, then applies or queues the bounded action. Physical mode requires fresh telemetry plus an actuator-bridge heartbeat and waits for Arduino ACK. |
| Verify | incident `VERIFY` or `advanceCommandVerification()` -> `verify()` | Consumes post-action telemetry and compares limits, anomaly score, twin trajectory and commanded RPM. Emits `Verification`; a missed RPM target is `EXECUTION_FAILED`. Implemented for both incident actions and direct allowed commands. |

### Findings and remaining coupling

- Twin validation and policy approval are now separate engine phases and audit events.
- Directly allowed commands now receive a command-level verification window.
- Detection/diagnosis are incident-oriented. A normal external setpoint is intentionally handled by enforcement without manufacturing a fault incident.
- The simulator has a true actuator and ground truth. Physical mode now has a bounded actuator protocol, but sustained hardware use still requires bench validation of motor current, L298N temperature, mechanical RPM, and emergency-stop behavior.
- The Arduino profile uses a bounded physical twin based only on RPM, freshness, command step, and qualitative SW-420 events. Temperature, current, load, and calibrated vibration remain unavailable and are not inferred. A signed in-envelope normal command can therefore receive automatic `ALLOW`; sustained qualitative vibration causes a bounded reduction and telemetry-based verification.

## Test coverage

`tests/engine.test.ts` covers legitimate, unauthorized, out-of-range, replayed, stale, twin-unsafe, missed-target, and tampered-source control intents.

```powershell
npm.cmd test
npm.cmd run build
```
