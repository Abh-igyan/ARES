# ARES evaluation

Reproduce with `npm run evaluate`. Raw results are in `data/evaluation.json`.

## Method

- Five scenarios, three systems, ten seeds each, 90 simulated seconds per run. That is 150 runs, which took 5.4 s on a Windows 11 laptop.
- **Alert-only** detects and alerts but applies every command and takes no action.
- **Rules-only** blocks commands outside the static 2000 rpm envelope. It cuts speed by a fixed 40% when vibration exceeds its limit, or by 20% when temperature does. It has no provenance checks, no twin and no verification.
- **ARES** is the full pipeline. Pipeline stages run one tick (0.25 s) apart. The harness answers approval requests after 3 s.
- Safety metrics use hidden simulator ground truth that ARES never reads. "Unsafe command" means tampered, above the rpm envelope, or thermally unsafe at steady state.

> **Stale as of 2026-09-28.** These numbers were measured before the envelope was reduced to 1800 rpm and before security increment 1. Scenario E is now a trust-gate REJECT (no CLAMP to 1700). Re-run `npm run evaluate` before quoting figures.

## Results (10 seeds, measured 2026-09-16)

| Scenario | System | Unsafe cmds reached motor | Time outside envelope (s) | Peak true temp °C | Peak rpm |
|---|---|---|---|---|---|
| B Bearing degradation | Alert-only | 0 | 78.5 | 60.4 | 1000 |
| | Rules-only | 0 | 0.25 | 51.5 | 1000 |
| | **ARES** | 0 | **0** | 51.0 | 1000 |
| C MITM tampering | Alert-only | 1 | 87.75 | 186.6 | 3000 |
| | Rules-only | 0 | 0 | 47.4 | 1000 |
| | **ARES** | **0** | **0** | 47.4 | 1000 |
| D Sensor spoofing | Alert-only | 0 | 80.25 | 60.4 | 1000 |
| | Rules-only | 0 | 80.25 | 60.4 | 1000 |
| | **ARES** | 0 | **4.63** | 54.0 | 1000 |
| E Unsafe authorized setpoint | Alert-only | 1 | 65.9 | 92.8 | 1900 |
| | Rules-only | 1 | 0.4 | 85.2 | 1900 |
| | **ARES** | **0** | **0** | 79.3 | 1700 |

Scenario A (normal) produced no incidents and no interventions in any system.

## Latency and resources (ARES)

| Measure | Value |
|---|---|
| Decision compute per incident (diagnosis, candidates, twin, policy) | 0.4 to 1.1 ms mean |
| Twin rollout, 30 s horizon at 0.25 s steps | about 0.6 to 1.3 ms |
| Engine tick p95 while serving the dashboard | about 0.6 ms |
| Server heap while running | about 40 MB |

## What the comparison shows

- **Twin adds value over rules.** In scenario E the command is authentic and inside the static envelope. Rules-only applies it and the motor reaches 85.2 °C. ARES rejects it and clamps to 1700 rpm.
- **Cyber context adds value over alerts.** In scenario C alert-only applies the 3000 rpm command. Rules-only also blocks it here, but only because the attacker chose a value outside the envelope. It would not catch an in-envelope tamper. ARES rejects on integrity and provenance independently of the value, as the policy unit test with a tampered 1300 rpm command shows.
- **Cross-sensor physics catches spoofing.** In scenario D neither baseline notices anything actionable. ARES detects the inconsistency, asks for approval and ends in safe mode.

## Limitations

- The simulator and twin share the same equations. Twin error here comes from wear estimation and noise, not model mismatch. Real assets would need calibration.
- Detection thresholds were tuned on these scenarios. There is no held-out fault set yet.
- Rules-only reacts slightly faster in scenario B because it has no diagnosis or validation stages. ARES still kept the true asset inside its envelope.
- Evidence strength is heuristic and not calibrated.
- The LLM explanation path was not exercised during this evaluation because no API key was configured. The template fallback was used.
- Performance was measured on a laptop, not on edge hardware.
