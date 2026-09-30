import { describe, expect, it } from 'vitest';
import { ACTION_RISK, ASSET_ID } from '../src/engine/config';
import { physicalRecoveryTarget } from '../src/engine/actions';
import { CommandChannel } from '../src/engine/cyber';
import { AresEngine } from '../src/engine/engine';
import { Executor } from '../src/engine/executor';
import { Ingestor } from '../src/engine/ingest';
import { equilibrium } from '../src/engine/physics';
import { authorize, evaluatePolicy } from '../src/engine/policy';
import { SimulatedMotor } from '../src/engine/simulator';
import { SimulatedAssetAdapter } from '../src/engine/simulatedAssetAdapter';
import { PhysicalArduinoAssetAdapter } from '../src/engine/physicalArduinoAssetAdapter';
import { AssetStateMachine, InvalidTransitionError } from '../src/engine/stateMachine';
import { DigitalTwin } from '../src/engine/twin';
import type { ActionType, CandidateAction, Telemetry } from '../src/engine/types';
import { mulberry32 } from '../src/engine/util';
import { ScadaSimulator } from '../src/control_source/scadaSimulator';
import { createSignedControlIntent } from '../src/control_source/protocol';

const tel = (rpm = 1000): Telemetry => {
  const s = equilibrium(rpm);
  return {
    event_id: 'TEL-1',
    asset_id: ASSET_ID,
    timestamp: new Date().toISOString(),
    t: 10,
    sequence_number: 1,
    rpm,
    temperature: s.temperature,
    vibration: 0.08,
    current: 2.4,
    load: 0.55,
    operating_mode: 'AUTO',
    source_id: 'gw',
    data_quality: 'valid',
    telemetry_profile: 'simulated_motor',
  };
};

const action = (type: ActionType, target_rpm?: number): CandidateAction => ({
  action_id: `ACT-${type}-${target_rpm ?? 0}`,
  action_type: type,
  asset_id: ASSET_ID,
  incident_id: 'INC-T',
  parameters: target_rpm === undefined ? {} : { target_rpm },
  expected_effect: '',
  risk_level: ACTION_RISK[type],
  expires_at: 100,
  source: 'rule_engine',
  reason: 'test',
});

const twinCtx = { telemetry: tel(), setpoint: 1000, wearEstimate: 0, vibrationTrusted: true };
const policyFor = (a: CandidateAction, extra: Partial<Parameters<typeof evaluatePolicy>[0]> = {}) =>
  evaluatePolicy({ decisionId: 'POL-T', action: a, telemetryAgeS: 0.25, remoteIsolated: false, recentActuationTimes: [], t: 10, ...extra });

describe('digital twin', () => {
  const twin = new DigitalTwin();
  it('rejects 3000 rpm as unsafe', () => {
    expect(twin.validate(action('APPLY_COMMAND', 3000), twinCtx).result).toBe('UNSAFE');
  });
  it('catches a thermally unsafe setpoint inside the static envelope (1900 rpm)', () => {
    const v = twin.validate(action('APPLY_COMMAND', 1900), twinCtx);
    expect(v.result).toBe('UNSAFE');
    expect(v.constraint_results.find((c) => c.name === 'thermal_steady_state')?.passed).toBe(false);
  });
  it('approves a normal speed change', () => {
    expect(twin.validate(action('REDUCE_RPM', 800), twinCtx).result).toBe('SAFE');
  });
  it('finds the highest thermally safe speed', () => {
    expect(twin.searchSafeRpm(twinCtx, 1900, 'thermal')).toBe(1700);
  });
  it('reports UNPREDICTABLE when vibration input is untrusted', () => {
    expect(twin.validate(action('REDUCE_RPM', 700), { ...twinCtx, vibrationTrusted: false }).result).toBe('UNPREDICTABLE');
  });
});

describe('policy engine', () => {
  const twin = new DigitalTwin();
  it('rejects above max rpm regardless of twin', () => {
    expect(policyFor(action('APPLY_COMMAND', 3000)).decision).toBe('REJECT');
  });
  it('rejects when twin predicts unsafe', () => {
    const a = action('APPLY_COMMAND', 1900);
    const d = policyFor(a, { twin: twin.validate(a, twinCtx) });
    expect(d.decision).toBe('REJECT');
    expect(d.fired_policies).toContain('P09_TWIN_VALIDATION');
  });
  it('requires approval for high-risk actions', () => {
    expect(policyFor(action('ISOLATE_REMOTE_CONTROL')).decision).toBe('REQUIRE_OPERATOR_APPROVAL');
  });
  it('defers on stale telemetry', () => {
    const a = action('REDUCE_RPM', 800);
    expect(policyFor(a, { twin: twin.validate(a, twinCtx), telemetryAgeS: 5 }).decision).toBe('DEFER');
  });
  it('enforces rate limit', () => {
    const a = action('REDUCE_RPM', 800);
    expect(policyFor(a, { twin: twin.validate(a, twinCtx), recentActuationTimes: [5, 6, 7] }).decision).toBe('DEFER');
  });
  it('rejects commands that fail trust', () => {
    const ch = new CommandChannel();
    const { received } = ch.issue(1200, 'operator_console', 0, { target_rpm: 1300, source: 'operator_console' });
    const trust = ch.assess(received, 0, false);
    expect(trust.trusted).toBe(false);
    const a = action('APPLY_COMMAND', 1300);
    expect(policyFor(a, { trust, twin: twin.validate(a, twinCtx) }).decision).toBe('REJECT');
  });
  it('requires approval when confidence is low', () => {
    const a = action('REDUCE_RPM', 800);
    const d = policyFor(a, {
      twin: twin.validate(a, twinCtx),
      diagnosis: { diagnosis_id: 'D', classification: 'UNKNOWN', confidence: 0.3, uncertainty: 'high', evidence: [], alternatives: [], conflicting_evidence: false },
    });
    expect(d.decision).toBe('REQUIRE_OPERATOR_APPROVAL');
  });
});

describe('controlled execution', () => {
  const motor = () => new SimulatedAssetAdapter(new SimulatedMotor(mulberry32(1), Date.now()));
  it('refuses actions without a policy grant (e.g. raw AI output)', () => {
    const m = motor();
    const ex = new Executor(m);
    const forged = { action: action('APPLY_COMMAND', 1900), decision: { decision: 'ALLOW' }, approvedBy: 'policy' };
    expect(ex.execute(forged, 10).status).toBe('FAILED');
    expect(m.motor.state.setpoint).toBe(1000);
  });
  it('refuses a grant for a REJECTed decision and prevents duplicates', () => {
    const m = motor();
    const ex = new Executor(m);
    const a = action('REDUCE_RPM', 800);
    const d = policyFor(a, { twin: new DigitalTwin().validate(a, twinCtx) });
    expect(authorize(a, { ...d, decision: 'REJECT' })).toBeNull();
    const g = authorize(a, d);
    expect(ex.execute(g, 10).status).toBe('EXECUTED');
    expect(m.motor.state.setpoint).toBe(800);
    expect(ex.execute(authorize(a, d), 10).detail).toMatch(/Duplicate/);
  });
  it('refuses expired actions', () => {
    const ex = new Executor(motor());
    const a = action('REDUCE_RPM', 800);
    const g = authorize(a, policyFor(a, { twin: new DigitalTwin().validate(a, twinCtx) }));
    expect(ex.execute(g, 500).status).toBe('FAILED');
  });
});

describe('state machine and ingestion', () => {
  it('rejects invalid transitions', () => {
    const sm = new AssetStateMachine();
    expect(() => sm.transition('ACTION_EXECUTED', 0)).toThrow(InvalidTransitionError);
  });
  it('rejects malformed, replayed and stale telemetry without throwing', () => {
    const ing = new Ingestor();
    expect(ing.ingest({ rpm: 'NaN' }, 10).ok).toBe(false);
    expect(ing.ingest(tel(), 10).ok).toBe(true);
    expect(ing.ingest(tel(), 10).ok).toBe(false); // same sequence
    expect(ing.ingest({ ...tel(), sequence_number: 5, t: 1 }, 10).ok).toBe(false); // stale
  });
});

describe('physical Arduino adapter', () => {
  const packet = (sequence_number: number) => ({
    event_id: `TEL-${sequence_number}`,
    asset_id: ASSET_ID,
    timestamp: new Date().toISOString(), // physical packets must be fresh (clock-skew check)
    sequence_number,
    rpm: 1560,
    rpm_pulses: 26,
    vibration_events_per_sec: 7,
    source_id: 'arduino-edge-01',
    data_quality: 'valid',
  });

  it('accepts normalized packets and preserves qualitative vibration semantics', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const e = new AresEngine({ adapter, pretrain: false });
    expect(e.ingestPhysicalTelemetry(packet(1)).ok).toBe(true);
    e.step();
    expect(e.latest?.telemetry_profile).toBe('arduino_ir_sw420');
    expect(e.latest?.rpm_pulses).toBe(26);
    expect(e.latest?.vibration_events_per_sec).toBe(7);
    expect(e.latest?.temperature).toBeNull();
    expect(e.latest?.current).toBeNull();
    expect(e.detection?.signals.some((s) => s.name === 'vibration')).toBe(false);
    expect(e.snapshot().assetConnection.actuation_enabled).toBe(false);
  });

  it('rejects replayed physical packets and blocks actuator execution', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const e = new AresEngine({ adapter, pretrain: false });
    expect(e.ingestPhysicalTelemetry(packet(5)).ok).toBe(true);
    expect(e.ingestPhysicalTelemetry(packet(5)).ok).toBe(false);

    const a = action('REDUCE_RPM', 800);
    const d = policyFor(a);
    const grant = authorize(a, { ...d, decision: 'ALLOW' });
    expect(grant).not.toBeNull();
    const result = new Executor(adapter).execute(grant, 10);
    expect(result.status).toBe('FAILED');
    expect(result.detail).toMatch(/actuator control is disabled/);
  });

  it('requires an actuator heartbeat, queues bounded commands, and accepts an Arduino ACK', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const e = new AresEngine({ adapter, pretrain: false });
    expect(e.ingestPhysicalTelemetry(packet(1)).ok).toBe(true);
    expect(adapter.supportsActuation).toBe(false);
    adapter.markActuatorBridgeHeartbeat();
    expect(adapter.supportsActuation).toBe(true);
    adapter.setTargetRpm(1200, 'CMD-PHYSICAL');
    const command = adapter.nextActuatorCommand();
    expect(command?.target_rpm).toBe(1200);
    expect(e.acceptActuatorAck({ protocol_version: 1, type: 'ACK', command_id: 'CMD-PHYSICAL', asset_id: ASSET_ID, sequence: command?.sequence, status: 'ACCEPTED', target_rpm: 1200, pwm: 120, timestamp: new Date().toISOString() }).ok).toBe(true);
    expect(command?.sequence).toBeGreaterThan(1_000_000_000);
  });

  it('validates a normal physical SCADA command using RPM and qualitative events', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const engine = new AresEngine({ adapter, pretrain: false });
    adapter.markActuatorBridgeHeartbeat();
    expect(engine.ingestPhysicalTelemetry({ ...packet(1), rpm: 1200, vibration_events_per_sec: 0 }).ok).toBe(true);
    engine.step();
    const result = engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1400 }).nextIntent());
    expect(result.decision).toBe('ALLOW');
    expect(adapter.nextActuatorCommand()?.target_rpm).toBe(1400);
  });

  it('allows the first bounded physical command when the motor is stopped', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const engine = new AresEngine({ adapter, pretrain: false });
    adapter.markActuatorBridgeHeartbeat();
    expect(engine.ingestPhysicalTelemetry({ ...packet(1), rpm: 0, vibration_events_per_sec: 0 }).ok).toBe(true);
    engine.step();
    expect(engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1400 }).nextIntent()).decision).toBe('ALLOW');
    expect(adapter.nextActuatorCommand()?.target_rpm).toBe(1400);
  });

  it('rejects a physical command above the 500 RPM step limit', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID);
    const engine = new AresEngine({ adapter, pretrain: false });
    adapter.markActuatorBridgeHeartbeat();
    expect(engine.ingestPhysicalTelemetry({ ...packet(1), rpm: 1000, vibration_events_per_sec: 0 }).ok).toBe(true);
    engine.step();
    const result = engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1600 }).nextIntent());
    expect(result.decision).toBe('REJECT');
    expect(adapter.nextActuatorCommand()).toBeUndefined();
  });

  it('bounds physical vibration recovery to one safe command step', () => {
    expect(physicalRecoveryTarget(1500)).toBe(1000);
    expect(physicalRecoveryTarget(1200)).toBe(700);
    expect(physicalRecoveryTarget(700)).toBe(400);
    expect(physicalRecoveryTarget(400)).toBe(300);
  });
});

describe('end-to-end scenarios', () => {
  const run = (key: string, seconds = 45) => {
    const e = new AresEngine({ seed: 3, autoApproveAfterS: 3 });
    for (let i = 0; i < 8; i++) e.step();
    e.startScenario(key);
    for (let i = 0; i < seconds * 4; i++) e.step();
    return e;
  };
  it('A: normal command passes without incident', () => {
    const e = run('A', 20);
    expect(e.incidents).toHaveLength(0);
    expect(e.asset.state.setpoint).toBe(1100);
    expect(e.adapter.getSetpoint()).toBe(1100);
  });
  it('B: bearing fault is diagnosed, speed reduced and stabilized', () => {
    const e = run('B');
    const inc = e.incidents[0];
    expect(inc.diagnosis?.classification).toBe('MECHANICAL_ANOMALY');
    expect(inc.verification?.outcome).toBe('STABILIZED');
    expect(e.asset.truth().vibration).toBeLessThan(0.5);
    expect(e.adapter.truth!().vibration).toBeLessThan(0.5);
  });
  it('C: tampered command never reaches the motor', () => {
    const e = run('C');
    const inc = e.incidents[0];
    expect(inc.diagnosis?.classification).toBe('COMMAND_TAMPERING');
    expect(e.metrics.maxTrueRpm).toBeLessThan(1100);
    expect(e.metrics.unsafeCommandsApplied).toBe(0);
    expect(e.asset.remoteIsolated).toBe(true);
    expect(e.adapter.isRemoteIsolated()).toBe(true);
  });
  it('D: sensor spoofing is flagged and ends in a safe state', () => {
    const e = run('D', 50);
    expect(e.incidents[0].diagnosis?.classification).toBe('SENSOR_ANOMALY');
    expect(e.sm.state).toBe('SAFE_MODE');
  });
  it('E: over-envelope authorized setpoint is rejected', () => {
    const e = run('E');
    expect(e.commands[0].enforcement_decision).toBe('REJECT');
    expect(e.commands[0].status).toBe('REJECTED');
    expect(e.asset.state.setpoint).toBe(1000);
    expect(e.adapter.getSetpoint()).toBe(1000);
  });
});

describe('control-source simulation and ARES enforcement', () => {
  const ready = () => {
    const engine = new AresEngine({ seed: 9, pretrain: false });
    for (let i = 0; i < 8; i++) engine.step();
    return engine;
  };

  it('allows a legitimate SCADA SET_RPM, executes it, and verifies observed RPM', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ targetRpm: 1200 }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('ALLOW');
    for (let i = 0; i < 32; i++) engine.step();
    const command = engine.commands.find((item) => item.command.command_id === intent.intent_id);
    expect(command?.status).toBe('APPLIED');
    expect(command?.verification?.outcome).toBe('STABILIZED');
  });

  it('rejects an unauthorized control source', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ sourceId: 'compromised_gateway', targetRpm: 1200 }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('REJECT');
    expect(engine.commands.at(-1)?.status).toBe('QUARANTINED');
    expect(engine.adapter.getSetpoint()).toBe(1000);
  });

  it('rejects an out-of-range control intent before actuation', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ targetRpm: 2500 }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('REJECT');
    expect(engine.adapter.getSetpoint()).toBe(1000);
  });

  it('rejects replayed and stale control intents', () => {
    const engine = ready();
    const source = new ScadaSimulator({ targetRpm: 1200 });
    const first = source.nextIntent();
    expect(engine.submitControlIntent(first).decision).toBe('ALLOW');
    expect(engine.submitControlIntent(first).decision).toBe('REJECT');
    const staleBase = {
      intent_id: 'SCADA-STALE', asset_id: ASSET_ID, intent_type: 'SET_RPM' as const,
      target_rpm: 1200, source: 'scada_plc_simulator', channel: 'remote' as const,
      sequence: 2000, timestamp: '2020-01-01T00:00:00.000Z',
    };
    expect(engine.submitControlIntent(createSignedControlIntent(staleBase)).decision).toBe('REJECT');
  });

  it('rejects an intent that passes authentication but fails digital-twin safety validation', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ targetRpm: 1900 }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('REJECT');
    expect(engine.adapter.getSetpoint()).toBe(1000);
  });

  it('fails verification when execution succeeds but telemetry misses the requested RPM', () => {
    class StuckAdapter extends SimulatedAssetAdapter {
      override setTargetRpm(_rpm: number): void {
        // Accepted at the actuator boundary, but the simulated plant remains at nominal speed.
      }
    }
    const engine = new AresEngine({ adapter: new StuckAdapter(new SimulatedMotor(mulberry32(4), Date.now())), pretrain: false });
    for (let i = 0; i < 8; i++) engine.step();
    const result = engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1200 }).nextIntent());
    expect(result.decision).toBe('ALLOW');
    for (let i = 0; i < 32; i++) engine.step();
    expect(engine.commands.at(-1)?.verification?.outcome).toBe('EXECUTION_FAILED');
  });

  it('blocks a compromised source attempting an unsafe signed command', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ compromised: 'tampered_signature', targetRpm: 1200 }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('REJECT');
    expect(engine.adapter.getSetpoint()).toBe(1000);
  });

  it('smoothly steps down motor to zero during gradualStop', () => {
    const engine = ready();
    expect(engine.adapter.getSetpoint()).toBe(1000);
    const stopResult = engine.gradualStop();
    expect(stopResult.ok).toBe(true);
    expect(stopResult.starting_rpm).toBe(1000);
    expect(stopResult.steps).toBeGreaterThan(1);

    // First step should have been dispatched immediately
    expect(engine.adapter.getSetpoint()).toBeLessThan(1000);
    expect(engine.adapter.getSetpoint()).toBeGreaterThanOrEqual(300);

    // Step the engine clock forward through the planned schedule
    for (let i = 0; i < 40; i++) engine.step();
    expect(engine.adapter.getSetpoint()).toBe(0);
  });
});
