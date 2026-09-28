# ARES cyber-physical security review and increment 1

Reviewed 2026-09-28 against commit `7d30fb0` (tag `pre-security-increment-1`). Increment 1 is the branch `feat/security-increment-1`, merged into `main` with a no-fast-forward merge so the whole change can be reverted with one `git revert -m 1 <merge-sha>`.

## 1. Architecture as implemented (before the increment)

```
SCADA/PLC sim (scripts/run-control-source.ts) or dashboard /api/control-source
   | HMAC-SHA256 intent (64-bit tag, demo key fallback, channel NOT signed)
   v
POST /api/control {control_intent}                     (no authentication)
   v
engine.submitControlIntent -> CommandChannel.assess    source, signature, provenance, sequence, freshness, remote, envelope
   v
handleCommand -> DigitalTwin.validate (physical profile) -> evaluatePolicy -> authorize() grant -> Executor.execute
   v
PhysicalArduinoAssetAdapter.setTargetRpm -> pendingCommands[] (signed SET_RPM, expires +3 s, never pruned)
   v
GET /api/actuator/commands/next  (no auth)  <-- edge_bridge/serial_bridge.py polls 4 Hz
   bridge: version/asset/seq/HMAC/expiry/watchdog/envelope/step -> raise on failure (no NACK to ARES)
   v serial JSON
Arduino: asset == MOTOR-01, seq > last, 300..1800 rpm   (no signature, no expiry, seq lost on reset)
   -> ACK/NACK -> POST /api/actuator/ack (no auth, unsigned) -> record.status = APPLIED on status == ACCEPTED
   -> PWM ramp; KEEPALIVE 1 Hz; watchdog 3 s
   v
Arduino telemetry 1 Hz -> bridge -> POST /api/telemetry (no auth) -> adapter (schema, asset, seq) -> engine.step()
   -> Detector (SW-420 >= 10 ev/s for 3 s) -> incident pipeline -> verify() -> AuditLog (no hash chain)
/api/stream SSE (no auth) pushes the full snapshot every 250 ms
```

## 2. Six-stage audit

| Stage | Code | Implemented? | Gap found |
|---|---|---|---|
| SENSE | `engine.step` -> `adapter.acceptTelemetry` -> `Ingestor` -> `Detector` | yes | staleness used engine receive time; `source_id`, `data_quality`, timestamp never checked; route open |
| DIAGNOSE | `advance()` -> `diagnose()` | yes (incidents) | none blocking |
| VALIDATE | `DigitalTwin.validate` physical branch | yes (3 constraints, no rollout) | step check waived when rpm < 300 (spoofable); `ENTER_SAFE_MODE` failed the step check above 800 rpm |
| APPROVE | `evaluatePolicy` + `authorize` | yes | `ALLOW_WITH_CONSTRAINTS.max_rpm` not enforced by executor (unchanged, simulated only) |
| EXECUTE | `Executor.execute` -> adapter -> route -> bridge -> Arduino | yes | HIL safe-mode/stop reported `EXECUTED` when only queued; `STOP` queued 0 rpm which everything rejected |
| VERIFY | `verify()` | direct commands only | incident path threw every tick in physical mode (C1); ACK treated as `APPLIED` (C3) |

## 3. Findings

### Critical
- **C1 Physical incident path threw `InvalidTransitionError` every tick.** `executeCandidate` returned `status === 'EXECUTED'`; the HIL executor returns `QUEUED`, so the engine called `ACTION_EXECUTED -> ACTION_REJECTED`, which the state table forbids, inside an uncaught `setInterval`. A real SW-420 fault dispatched REDUCE_RPM and then never verified or closed. **Fixed** (QUEUED counts as executed; `step()` catches faults, audits `ENGINE_FAULT`, requests safe state; new test drives the whole path).
- **C2 Every API route was unauthenticated.** **Fixed for the edge surface**: `/api/telemetry` and `/api/actuator/*` require `ARES_EDGE_API_TOKEN`; failures are `UNAUTHENTICATED_REQUEST` security events. The server now binds to `127.0.0.1`. Operator authentication for `/api/control` remains roadmap (see section 7).
- **C3 ACK was treated as physical success.** **Fixed**: ACKs are schema-checked, HMAC-signed by the bridge, must match `type`/`status`, must echo the commanded target, cannot be duplicated; an ACK yields `ACKED`, only telemetry verification yields `APPLIED`; an ACKed command that misses its target requests `SAFE_STATE` via the grant path.
- **C4 Actuator queue head-of-line blocking.** **Fixed**: commands expire (`EXPIRED`), settled entries are pruned, the bridge posts signed `BRIDGE_*` NACKs instead of crash-looping, and NACKs unblock the queue.

### High
- **H1 `channel` not covered by the intent signature.** **Fixed**: canonical form now length-prefixes and signs `channel`; tags are full 64 hex; comparison is constant-time.
- **H2 Sequence poisoning without a key.** **Fixed**: anti-replay state advances only for authenticated, fresh, asset-matching intents; telemetry requires the registered `source_id` and a fresh timestamp.
- **H3 Fail-safe not deliverable in physical mode.** **Fixed**: `SAFE_STATE(0)` command type; twin, bridge and firmware accept it as the safe direction; `SAFE_MODE` is declared only after telemetry confirms rpm below the envelope, else `SAFE_STATE_UNCONFIRMED` escalation.
- **H4 Hard-coded fallback keys, 64-bit tags, non-constant-time compare.** **Partially fixed**: central `secrets.ts`, demo fallbacks flagged as `DEMO_KEY_IN_USE`, physical mode fails closed for actuation, key ids on intents. Per-source key registry and rotation remain roadmap.
- **H5 Arduino trusts the serial port.** **Mitigated, not fixed**: signature checks stay in the bridge (the Uno has no clock or SHA library in scope). Roadmap: on-device HMAC, EEPROM sequence, device identity.
- **H6 Sensor-failure runaway to MAX_PWM.** **Fixed in firmware**: `RPM_SENSOR_LOST` guard stops the motor and emits an event the bridge reports as a lost lease.

### Medium
- M1 audit log not tamper-evident -> **fixed** (SHA-256 hash chain, `verifyChain()`, chain status in the snapshot and dashboard; wall-clock timestamps).
- M2 bridge ignored keepalive NACKs -> **fixed** (`BRIDGE_LEASE_LOST`).
- M3 bridge step reference differed from the twin -> **fixed** (last measured rpm).
- M4 `/api/control-source` replayed sequence 1001 forever -> **fixed** (one simulator per process, time-based start sequence); SCADA identity no longer reuses `EDGE_SOURCE_ID`.
- M5 telemetry `timestamp`/`source_id`/`data_quality` unchecked -> **fixed**. Dashboard series still store `0` for null temperature/vibration/current (cosmetic; the adapter itself reports `null` + `unavailable_measurements`, and no acceleration/RMS/g-force field exists anywhere).
- M6 recovery target uncapped -> **fixed** (clamped to the envelope; env overrides validated).
- M7 TOCTOU between VALIDATE and EXECUTE (0.75 s, up to 60 s with operator approval) -> **open**; the executor still checks bounds and actuation availability, and telemetry verification catches a bad outcome.
- M8 sequence/audit state is in memory -> **open**; time-based start sequences reduce restart collisions; durable storage is roadmap.
- M9 boot PWM burst and DTR reset on reconnect -> **mitigated**: firmware comment corrected, bridge opens the port with DTR low (best effort, board dependent).

### Low
- L1 `ARDUINO_MAX_PWM` unused; `issued_at` now checked by the bridge; `SAFE_STATE` now used.
- L2 docs said 2000 rpm; scenario E wording; stale evaluation -> **fixed / flagged**.
- L3 `ExecutionTimeline` icon matching never matched upper-case outcomes -> open (cosmetic).
- L4 `/api/stream` exposes signatures -> **reduced** (signatures no longer written to audit data); the stream itself is localhost-only.
- L5 command id collisions within one millisecond -> **fixed** (sequence suffix).

## 4. Attack paths after the increment

| Attack | Failed check | Decision | Actuator |
|---|---|---|---|
| Unauthorized source | `source_identity` | REJECT + CYBER incident | none |
| Target rewritten after signing | `message_integrity` | REJECT | none |
| Channel flipped to local | `message_integrity` | REJECT | none |
| Replayed intent | `sequence` | REJECT | none |
| Stale intent (30 s) | `timestamp_freshness` | REJECT | none |
| Wrong asset | `asset_identity` | REJECT | none |
| Malformed intent | schema | HTTP 400 | none |
| Forged ACK / spoofed telemetry / spoofed heartbeat from a LAN client | `bearer_token` | HTTP 401, `UNAUTHENTICATED_REQUEST` | none |
| Forged ACK with the token but no bridge key | `ack_validation` (signature) | `ACK_REJECTED` | none |
| Sequence poisoning (seq 9e15, bad signature) | `message_integrity` | REJECT, replay state untouched | none |
| Serial injection on the COM port | Arduino asset/seq/range only | accepted if in range | **motor** (H5 roadmap) |
| Bridge/backend loss with motor running | keepalive stops | Arduino watchdog 3 s | stops |
| IR sensor failure with active target | `RPM_SENSOR_LOST` | Arduino stops, lease lost | stops |
| Compromised edge host with the secrets | none | trusted | **motor** (out of scope: host compromise) |

## 5. Tests

`npm test`: 54 (36 existing + 18 new in `tests/security.test.ts`). `python -m pytest edge_bridge`: 15 (4 existing + 11 new). No firmware tests (bench only).

Still missing: route-level integration tests against a running Next server; firmware-in-the-loop tests; operator-auth tests (feature not built).

## 6. Judge-facing assessment

Strengths: real hardware-in-the-loop path through one deterministic enforcement pipeline; a grant object the executor requires; honest sensor semantics; watchdog/keepalive lease; every rejection visible as a hash-chained SECURITY record; ACK and physical verification kept distinct; fail-safe that is actually deliverable to the motor; the LLM has no authority.

Position it as: *ARES is a deterministic cyber-physical enforcement layer that prevents untrusted or unsafe control intent from reaching a real motor, proves what it rejected and why, and uses physical telemetry to verify what actually happened.*

State openly what it is not: no secure boot or signed firmware, no device identity or hardware key storage, plain serial trust on the Arduino, no encrypted transport (localhost only), no operator login, no durable anti-replay state across restarts, no current/temperature/e-stop, SW-420 is qualitative only.

## 7. Roadmap (next increments)

1. Operator authentication and roles for `/api/control` (approve, reject, reset, resume).
2. Per-source key registry with key ids, rotation and revocation; durable sequence and audit storage.
3. On-device HMAC or a small authenticated MCU, EEPROM sequence, firmware/config attestation reported to ARES.
4. Hardware emergency stop, motor current and driver temperature sensing before sustained runs.
5. Re-validate the twin at execution time when the VALIDATE-to-EXECUTE gap exceeds one tick.

## 8. Where an LLM may and may not act

May: summarize an incident, explain trust flags, draft operator notes, answer questions about the audit trail. Its inputs are clipped and quoted as data; the prompt tells the model never to treat record text as instructions.

Must never: mint grants, alter telemetry or audit records, choose targets, call the adapter, bridge or Arduino, or gate policy. `explain.ts` imports only types and the SDK and its output is never parsed into actions.
