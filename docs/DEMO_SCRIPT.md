# ARES demo script (about 7 minutes)

## Before the judges arrive (10 minutes ahead)

1. Close anything else using port 3210.
2. Run `npm run demo` and wait for "Ready".
3. Open http://localhost:3210 in a maximised browser window. Zoom to 90% if the screen is small.
4. Click **Reset engine**. Confirm the header chip says "edge node live".
5. Click **Run comparison** at the bottom once, so the table is cached and appears instantly later.
6. Decide on the AI explanation. With `ANTHROPIC_API_KEY` in `.env.local` the badge says "LLM". Without it the badge says "deterministic template". Both are fine. Know which one you will show.
7. Open a second terminal with `npm run scenario -- C` already executed. It is your fallback if the browser fails.
8. Roles: one presenter talks, one driver clicks. The driver never talks over the presenter.

## The story in one sentence

"Detection is solved. Trustworthy response is not. ARES decides whether an action is trustworthy, proves it in a digital twin first, lets only bounded actions through, checks the result, and records every step."

## Minute by minute

### 0:00 to 0:40 · Hook

- Point at the pipeline strip: Sense, Diagnose, Validate, Approve, Execute, Verify. It lights the stage the engine actually reached, for incidents and for plain SCADA commands.
- Say: "An AI anomaly detector can tell you something is wrong. It cannot tell you whether the command it wants to send is safe, whether the data is real, or whether the fix worked. ARES is that missing layer, and it runs on the edge."
- Point at the header chips: tick p95 under 1 ms, heap about 40 MB. "This is the whole decision loop running locally."

### 0:40 to 1:10 · Scenario A, normal operation

- Click **A Normal operation**.
- The operator sends 1100 rpm. Point at **Command provenance**: every trust check is green, status APPLIED.
- Say: "Legitimate commands go through the same gate. No false alarm, no incident, no unnecessary intervention."

### 1:10 to 2:40 · Scenario B, bearing degradation

- Click **B Bearing degradation**. Narrate while vibration climbs (about 10 seconds).
- State turns WARNING, then ANOMALY DETECTED.
- **Diagnosis panel**: MECHANICAL ANOMALY, evidence strength 0.8, uncertainty medium. Read one evidence line: "temperature and current are consistent with the wear estimate, so the vibration reading is corroborated". Say: "We show uncertainty and alternatives. We never present a guess as fact."
- **Decision record**: REDUCE_RPM to 600 rpm. Say: "The speed was not hard-coded. The twin searched for the highest speed that brings vibration under target."
- Twin verdict SAFE, policy ALLOW, execution EXECUTED.
- Point at the purple dashed line on the vibration chart: "That is the twin's prediction. The green line is reality following it."
- After 6 seconds: VERIFICATION STABILIZED with the twin prediction error printed. Say: "We verify against the prediction, not just against a threshold."
- Open **Audit trail > Learn**: "REDUCE_RPM worked for this fault class. That memory ranks future candidates. It never changes safety limits."
- Optional: click **Explain with AI** and read two lines. Point at the badge "AI generated · read-only".

### 2:40 to 4:30 · Scenario C, man-in-the-middle tampering (the money shot)

- Click **C MITM tampering**.
- **Command provenance**: "The operator sent 1200 rpm. The motor received 3000 rpm from unknown_gateway." Red checks: message_integrity, provenance_journal, source_identity.
- **Decision record**, three candidates:
  - APPLY_COMMAND 3000 rpm: twin UNSAFE, "exceeds 85 °C after 5 s, settles at 186 °C". Policy REJECT with three independent reasons. Execution SKIPPED.
  - REJECT_COMMAND: ALLOW, EXECUTED.
  - ISOLATE_REMOTE_CONTROL: REQUIRE OPERATOR APPROVAL because it is high risk.
- Point at the red dashed lines on the charts: "This is what would have happened. It is a prediction, clearly labelled. The actual speed line never moved."
- Click **Approve**. Remote control becomes ISOLATED. After 6 seconds VERIFICATION STABILIZED.
- **Audit trail > Incident**: scroll the timeline. "One incident ID, every stage, every reason, timestamped. Click export record and you get the JSON."

### 4:30 to 5:20 · Scenario E, the case rules cannot catch

- Click **E Unsafe setpoint**.
- "This time the command is genuine and signed, but 1900 rpm is above the 1800 rpm physical envelope of this motor."
- Trust check `operating_envelope` fails, the command is rejected before actuation and the asset stays at its current speed.
- Say: "Authenticated is not the same as safe. The envelope is enforced at the trust gate, the policy engine, the executor, the bridge and the Arduino, independently."

### Cyber attack demonstrations (any time, 60 seconds)

- Scroll to **Cyber attack demonstrations**. Each button sends the exact message a specific attacker would send.
- Click **Tampered channel**: a validly signed intent whose `channel` was flipped to `local` to dodge remote isolation. `message_integrity` fails because the channel is signed.
- Click **Forged ACK (no token)**: HTTP 401, `UNAUTHENTICATED_REQUEST` in the list, actuator outcome `none`.
- Click **Replayed sequence** then **Stale intent**. Point at the counters and the audit event ids.
- Say: "Every rejection is a SECURITY audit record in a hash chain. The chain status is on the right; if a record is edited it says BROKEN."

### 5:20 to 6:00 · Scenario D, sensor spoofing (only if time allows)

- Click **D Sensor spoofing**. It takes about 12 seconds to detect.
- "Vibration says everything is perfect. Temperature and current disagree with the physics model."
- Diagnosis SENSOR ANOMALY with uncertainty HIGH and conflicting evidence. The speed cut needs approval. Click **Approve**.
- Verification cannot confirm recovery because the sensor is untrusted, so ARES moves to SAFE MODE. Say: "When we cannot verify, we fail safe." Click **Resume from safe mode** afterwards.

### 6:00 to 6:40 · Baseline comparison

- Scroll to **Baseline comparison** (already cached).
- Read three rows:
  - C alert-only: 1 unsafe command reached the motor, peak rpm 3000, peak temp about 186 °C.
  - E rules-only: 1 unsafe command reached the motor, peak temp 85.2 °C.
  - ARES: 0 unsafe commands in every scenario, decision compute under 1.1 ms.
- Say: "These numbers come from 150 seeded runs against simulator ground truth that ARES itself never sees."

### 6:40 to 7:00 · Close

- "No AI output can reach the actuator. The executor only accepts grants minted by the deterministic policy engine, and we test that a forged grant is refused."
- "Honest limits: simulated motor, a Level-2 physics twin, and simulated cyber events. The architecture is modular and the engine has no framework dependencies, so it can move to an industrial PC or a Jetson-class gateway."

## Judge Q&A

**Is the digital twin real?** It is a Level-2 physics-informed model of a motor. Speed follows a first-order lag. Temperature follows a thermal time constant towards a steady state that depends on speed squared, load and bearing wear. Vibration and current are functions of speed, load and wear. The twin uses estimated wear from observed data and its own separate state. See `src/engine/physics.ts` and `docs/architecture.md`.

**Where is the AI?** Three places. A statistical residual model (Mahalanobis distance, trained on 710 normal samples) catches cross-sensor inconsistency. Evidence fusion produces diagnoses with uncertainty. The LLM writes operator explanations. None of them can execute anything.

**What if the LLM hallucinates or is offline?** It is read-only and has no import path to the policy engine or executor. Offline, a deterministic template is used and the badge says so.

**Why not real ARP spoofing?** PRD section 10.2. A deterministic simulator is safer, reproducible and demonstrates the response logic, which is the contribution.

**Is the confidence a probability?** No. It is labelled evidence strength and is not calibrated. The UI says this.

**How fast is it?** Measured on this laptop: tick p95 under 1 ms, twin rollout about 1 ms, full decision compute 0.4 to 1.1 ms. Stages are paced at 0.75 s in the dashboard only so humans can follow them.

**What does LEARN actually learn?** Outcome memory per fault class and action. It ranks candidates and is visible. It cannot change limits or policies, by design.

**What happens if the network or twin is unavailable?** Stale telemetry defers actuating actions (policy P04). Missing twin validation defers actuating actions (P09). Malformed packets are rejected without stopping the pipeline. Try the "Inject malformed packet" button.

**Is this novel?** We do not claim each component is new. The contribution is integrating cyber context, policy gating, twin pre-validation, post-action verification and audit in one edge loop, and measuring it against baselines.

## If something breaks live

- Charts frozen: refresh the page. The engine keeps running on the server.
- Weird state after many clicks: click **Reset engine**, then rerun the scenario.
- Browser dead: switch to the terminal and run `npm run scenario -- C`. It prints the same incident timeline.
- Port in use: run `npx next start -p 3300` and open that port.
