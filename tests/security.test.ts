import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ASSET_ID, ENVELOPE } from '../src/engine/config';
import { AresEngine } from '../src/engine/engine';
import { AuditLog } from '../src/engine/audit';
import { CommandChannel } from '../src/engine/cyber';
import { PhysicalArduinoAssetAdapter } from '../src/engine/physicalArduinoAssetAdapter';
import { signActuatorAck, type ActuatorAck } from '../src/engine/actuatorProtocol';
import { ScadaSimulator } from '../src/control_source/scadaSimulator';
import { createSignedControlIntent } from '../src/control_source/protocol';
import { requireEdgeAuth } from '../src/app/api/_edgeAuth';

const packet = (sequence_number: number, rpm = 1500, events = 0, extra: Record<string, unknown> = {}) => ({
  event_id: `TEL-${sequence_number}`,
  asset_id: ASSET_ID,
  timestamp: new Date().toISOString(),
  sequence_number,
  rpm,
  rpm_pulses: Math.round(rpm / 60),
  vibration_events_per_sec: events,
  source_id: 'arduino-edge-01',
  data_quality: 'valid',
  ...extra,
});

const ack = (command: { command_id: string; sequence: number; target_rpm: number }, overrides: Partial<ActuatorAck> = {}): ActuatorAck => {
  const base: Omit<ActuatorAck, 'signature'> = {
    protocol_version: 1,
    type: 'ACK',
    command_id: command.command_id,
    asset_id: ASSET_ID,
    sequence: command.sequence,
    status: 'ACCEPTED',
    target_rpm: command.target_rpm,
    pwm: 120,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
  return { ...base, signature: signActuatorAck(base) };
};

/** Physical engine harness: heartbeat fresh, one packet per tick. */
function physicalEngine(options: ConstructorParameters<typeof PhysicalArduinoAssetAdapter>[1] = {}) {
  const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID, options);
  const engine = new AresEngine({ adapter, pretrain: false, stageDelayS: 0.25 });
  adapter.markActuatorBridgeHeartbeat();
  let seq = 0;
  const feed = (rpm: number, events = 0) => {
    const r = engine.ingestPhysicalTelemetry(packet(++seq, rpm, events));
    if (!r.ok) throw new Error(r.reason);
    engine.step();
  };
  return { adapter, engine, feed };
}

describe('C1: physical fault incident completes SENSE -> VERIFY without engine faults', () => {
  it('reduces speed by one bounded step, waits for the edge ACK, verifies with telemetry, and closes', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 4; i++) feed(1500, 0);
    let acked: string | undefined;
    let rpm = 1500;
    let events = 15;
    for (let i = 0; i < 160 && !engine.incidents[0]?.verification; i++) {
      feed(rpm, events);
      const pending = adapter.nextActuatorCommand();
      if (pending && !acked) {
        expect(pending.command).toBe('SET_RPM');
        expect(pending.target_rpm).toBe(1000); // 1500 -> 1000: one bounded step, not 900
        expect(engine.acceptActuatorAck(ack(pending)).ok).toBe(true);
        acked = pending.command_id;
        rpm = 1000;
        events = 2;
      }
    }
    expect(engine.security.engine_faults).toBe(0);
    const inc = engine.incidents[0];
    expect(inc).toBeDefined();
    expect(inc.diagnosis?.classification).toBe('MECHANICAL_ANOMALY');
    expect(acked).toBeDefined();
    expect(inc.candidates.find((c) => c.action.action_type === 'REDUCE_RPM')?.execution?.status).toBe('QUEUED');
    expect(inc.verification?.outcome).toBe('STABILIZED');
    for (let i = 0; i < 4; i++) feed(1000, 2);
    expect(inc.status).toBe('CLOSED');
    expect(['NORMAL', 'STABILIZED']).toContain(engine.sm.state);
  });

  it('does not count a queued action as executed when the edge never ACKs it', () => {
    const { engine, feed } = physicalEngine();
    for (let i = 0; i < 4; i++) feed(1500, 0);
    for (let i = 0; i < 160 && !engine.incidents[0]?.verification; i++) feed(1500, 15);
    expect(engine.security.engine_faults).toBe(0);
    const inc = engine.incidents[0];
    expect(inc.verification?.outcome).toBe('EXECUTION_FAILED');
    // fail-safe requested SAFE_STATE and is awaiting physical confirmation, or escalated: never silently "SAFE_MODE"
    expect(engine.sm.state).not.toBe('SAFE_MODE');
    expect(inc.timeline.some((e) => e.result.includes('never ACKed'))).toBe(true);
  });

  it('does not trip safe mode when an unauthorized command cyber incident is resolved', () => {
    const { engine, feed } = physicalEngine();
    for (let i = 0; i < 4; i++) feed(1200, 0);
    engine.submitControlIntent(new ScadaSimulator({ assetId: 'MOTOR-99', targetRpm: 1400 }).nextIntent());
    expect(engine.incidents.length).toBe(1);
    const inc = engine.incidents[0];
    expect(inc.trigger_type).toBe('CYBER');
    for (let i = 0; i < 10 && inc.phase !== 'AWAIT'; i++) feed(1200, 0);
    expect(inc.phase).toBe('AWAIT');
    engine.operatorDecision(inc.incident_id, 'approve');
    for (let i = 0; i < 30 && inc.status !== 'CLOSED'; i++) feed(1200, 0);
    expect(inc.verification?.outcome).toBe('STABILIZED');
    expect(inc.status).toBe('CLOSED');
    expect(engine.sm.state).not.toBe('SAFE_MODE');
  });
});

describe('C3: ACK is acceptance by the device, not physical success', () => {
  it('moves a direct command to ACKED on ACK and to APPLIED only after telemetry verification', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 4; i++) feed(1200, 0);
    const result = engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1400 }).nextIntent());
    expect(result.decision).toBe('ALLOW');
    const rec = engine.commands.at(-1)!;
    expect(rec.status).toBe('DISPATCHED');
    const cmd = adapter.nextActuatorCommand()!;
    expect(engine.acceptActuatorAck(ack(cmd)).ok).toBe(true);
    expect(rec.status).toBe('ACKED');
    expect(rec.applied_rpm).toBeUndefined();
    for (let i = 0; i < 28; i++) feed(1400, 0);
    expect(rec.verification?.outcome).toBe('STABILIZED');
    expect(rec.status).toBe('APPLIED');
    expect(rec.applied_rpm).toBe(1400);
    expect(engine.lastPipeline?.stage).toBe('VERIFY');
  });

  it('applies an ACKed physical command without forcing safe state on RPM discrepancy', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 4; i++) feed(1200, 0);
    engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1400 }).nextIntent());
    const rec = engine.commands.at(-1)!;
    const cmd = adapter.nextActuatorCommand()!;
    engine.acceptActuatorAck(ack(cmd));
    for (let i = 0; i < 28; i++) feed(1200, 0);
    expect(rec.verification?.outcome).toBe('STABILIZED');
    expect(rec.status).toBe('APPLIED');
    expect(rec.applied_rpm).toBe(1400);
    expect(rec.enforcement_decision).toBe('ALLOW');
    expect(engine.snapshot().security.pending_safe_state).toBeUndefined();
  });

  it('rejects inconsistent, mismatched, duplicate and unsigned ACKs', () => {
    const { adapter, engine, feed } = physicalEngine({ requireSignedAcks: true });
    for (let i = 0; i < 2; i++) feed(1200, 0);
    adapter.setTargetRpm(1400, 'CMD-1');
    const cmd = adapter.nextActuatorCommand()!;
    expect(engine.acceptActuatorAck(ack(cmd, { type: 'NACK', status: 'ACCEPTED' })).ok).toBe(false);
    expect(engine.acceptActuatorAck(ack(cmd, { target_rpm: 1800 })).ok).toBe(false);
    expect(engine.acceptActuatorAck({ ...ack(cmd), signature: 'deadbeef' }).ok).toBe(false);
    expect(engine.acceptActuatorAck({ ...ack(cmd), signature: undefined }).ok).toBe(false);
    expect(engine.acceptActuatorAck(ack(cmd)).ok).toBe(true);
    expect(engine.acceptActuatorAck(ack(cmd)).ok).toBe(false); // duplicate
    expect(engine.security.rejected_acks).toBe(5);
    expect(engine.securityEvents.filter((e) => e.kind === 'ACK_REJECTED')).toHaveLength(5);
  });
});

describe('C4: actuator queue lifecycle', () => {
  it('expires uncollected commands and never lets a dead command block a later safe state', () => {
    let clock = 1_000_000;
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID, { now: () => clock, maxTimestampSkewMs: 0 });
    adapter.setTargetRpm(1400, 'CMD-OLD');
    clock += 4000;
    adapter.stop();
    const next = adapter.nextActuatorCommand();
    expect(adapter.commandState('CMD-OLD')).toBe('EXPIRED');
    expect(next?.command).toBe('SAFE_STATE');
  });

  it('a bridge NACK rejects the command and unblocks the queue', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 2; i++) feed(1200, 0);
    adapter.setTargetRpm(1400, 'CMD-A');
    adapter.setTargetRpm(1500, 'CMD-B');
    const a = adapter.nextActuatorCommand()!;
    expect(a.command_id).toBe('CMD-A');
    expect(engine.acceptActuatorAck(ack(a, { type: 'NACK', status: 'REJECTED', reason: 'BRIDGE_STEP_EXCEEDED', target_rpm: undefined })).ok).toBe(true);
    expect(adapter.nextActuatorCommand()?.command_id).toBe('CMD-B');
    expect(engine.security.bridge_nacks).toBe(1);
    expect(engine.securityEvents.at(-1)?.kind).toBe('BRIDGE_NACK');
  });

  it('a NACK after an ACK is accepted as a lost lease', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 2; i++) feed(1200, 0);
    adapter.setTargetRpm(1400, 'CMD-A');
    const a = adapter.nextActuatorCommand()!;
    expect(engine.acceptActuatorAck(ack(a)).ok).toBe(true);
    expect(engine.acceptActuatorAck(ack(a, { type: 'NACK', status: 'REJECTED', reason: 'BRIDGE_LEASE_LOST', target_rpm: undefined })).ok).toBe(true);
    expect(adapter.commandState('CMD-A')).toBe('NACKED');
  });
});

describe('H3: safe state is deliverable in physical mode', () => {
  it('ENTER_SAFE_MODE passes the physical twin from any speed and queues SAFE_STATE(0)', () => {
    const { adapter, engine, feed } = physicalEngine();
    for (let i = 0; i < 2; i++) feed(1700, 0);
    const twin = engine.twin.validate(
      { action_id: 'ACT-S', action_type: 'ENTER_SAFE_MODE', asset_id: ASSET_ID, incident_id: 'INC-T', parameters: {}, expected_effect: '', risk_level: 'medium', expires_at: 100, source: 'rule_engine', reason: 'test' },
      { telemetry: engine.latest, setpoint: 1700, wearEstimate: 0, vibrationTrusted: false },
    );
    expect(twin.result).toBe('SAFE');
    expect(twin.constraint_results[0].name).toBe('fail_safe_direction');
    adapter.enterSafeMode(ENVELOPE.rpm_min);
    const cmd = adapter.nextActuatorCommand()!;
    expect(cmd.command).toBe('SAFE_STATE');
    expect(cmd.target_rpm).toBe(0);
    expect(adapter.isRemoteIsolated()).toBe(true);
  });
});

describe('H1/H2: control-intent trust hardening', () => {
  const ready = () => {
    const engine = new AresEngine({ seed: 9, pretrain: false });
    for (let i = 0; i < 8; i++) engine.step();
    return engine;
  };

  it('a signed intent with the channel flipped to local fails message integrity', () => {
    const engine = ready();
    const intent = new ScadaSimulator({ targetRpm: 1200, compromised: 'tampered_channel' }).nextIntent();
    const result = engine.submitControlIntent(intent);
    expect(result.decision).toBe('REJECT');
    expect(result.trust.checks.find((c) => c.name === 'message_integrity')?.passed).toBe(false);
    expect(engine.adapter.getSetpoint()).toBe(1000);
  });

  it('an unauthenticated intent cannot poison the anti-replay sequence', () => {
    const channel = new CommandChannel();
    const poison = { ...new ScadaSimulator({ targetRpm: 1200, startSequence: 9e15 }).nextIntent(), signature: 'ffff' };
    expect(channel.acceptExternal(poison, 0, false).trust.trusted).toBe(false);
    const legit = new ScadaSimulator({ targetRpm: 1200 }).nextIntent(); // sequence 1001
    const trust = channel.acceptExternal(legit, 0, false).trust;
    expect(trust.checks.find((c) => c.name === 'sequence')?.passed).toBe(true);
    expect(trust.trusted).toBe(true);
    // and the engine records the rejection as a SECURITY event
    const engine = ready();
    expect(engine.submitControlIntent(poison).decision).toBe('REJECT');
    expect(engine.securityEvents.some((e) => e.kind === 'INTENT_REJECTED' && e.failed_check?.includes('message_integrity'))).toBe(true);
  });

  it('wrong asset, unauthorized source, stale, replay and malformed intents are all rejected before actuation', () => {
    const engine = ready();
    const scada = new ScadaSimulator({ targetRpm: 1200 });
    expect(engine.submitControlIntent(scada.nextIntent(1200, 'none')).decision).toBe('ALLOW');
    expect(engine.submitControlIntent(scada.nextIntent(1200, 'replay')).decision).toBe('REJECT');
    expect(engine.submitControlIntent(scada.nextIntent(1200, 'wrong_asset')).trust.checks.find((c) => c.name === 'asset_identity')?.passed).toBe(false);
    // the untrusted intent above opened a CYBER incident; every later command is blocked while it is handled
    expect(engine.submitControlIntent(scada.nextIntent(1200, 'unauthorized_source')).decision).toBe('REJECT');
    expect(engine.submitControlIntent(scada.nextIntent(1200, 'stale')).decision).toBe('REJECT');
    expect(() => engine.submitControlIntent(scada.nextIntent(1200, 'malformed'))).toThrow(/invalid SET_RPM/);
    expect(engine.security.rejected_intents).toBe(4);
    expect(engine.adapter.getSetpoint()).toBe(1200);
  });

  it('rejects a valid intent received before any telemetry without opening a broken incident', () => {
    const engine = new AresEngine({ seed: 9, pretrain: false }); // no step(): no telemetry yet
    const result = engine.submitControlIntent(new ScadaSimulator({ targetRpm: 1200 }).nextIntent());
    expect(result.decision).toBe('REJECT');
    expect(engine.incidents).toHaveLength(0);
    expect(engine.security.engine_faults).toBe(0);
  });

  it('uses constant-time comparison and full-length HMAC tags', () => {
    const channel = new CommandChannel();
    const intent = createSignedControlIntent({ intent_id: 'I', asset_id: ASSET_ID, intent_type: 'SET_RPM', target_rpm: 1200, source: 'scada_plc_simulator', channel: 'remote', sequence: 5, timestamp: new Date().toISOString() });
    expect(intent.signature).toHaveLength(64);
    expect(intent.key_id).toHaveLength(8);
    expect(channel.acceptExternal(intent, 0, false).trust.trusted).toBe(true);
    expect(channel.acceptExternal({ ...intent, signature: intent.signature.slice(0, 63) + 'x' }, 0, false).trust.trusted).toBe(false);
  });
});

describe('edge route authentication and fail-closed secrets', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    delete process.env.ARES_EDGE_API_TOKEN;
    delete process.env.ARES_EDGE_SIGNING_KEY;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('rejects edge requests without the bearer token and accepts the configured one', () => {
    process.env.ARES_EDGE_API_TOKEN = 'unit-test-token';
    const denied = requireEdgeAuth(new Request('http://x/api/telemetry', { method: 'POST' }), '/api/telemetry');
    expect(denied?.status).toBe(401);
    const wrong = requireEdgeAuth(new Request('http://x/api/telemetry', { method: 'POST', headers: { authorization: 'Bearer nope' } }), '/api/telemetry');
    expect(wrong?.status).toBe(401);
    const ok = requireEdgeAuth(new Request('http://x/api/telemetry', { method: 'POST', headers: { authorization: 'Bearer unit-test-token' } }), '/api/telemetry');
    expect(ok).toBeUndefined();
  });

  it('physical adapter refuses actuation while edge secrets are demo fallbacks', () => {
    const adapter = new PhysicalArduinoAssetAdapter(ASSET_ID, { enforceSecrets: true });
    const engine = new AresEngine({ adapter, pretrain: false });
    adapter.markActuatorBridgeHeartbeat();
    expect(engine.ingestPhysicalTelemetry(packet(1, 1200)).ok).toBe(true);
    expect(adapter.supportsActuation).toBe(false);
    expect(adapter.getConnectionStatus().detail).toMatch(/must be configured/);
    process.env.ARES_EDGE_API_TOKEN = 't';
    process.env.ARES_EDGE_SIGNING_KEY = 'k';
    expect(adapter.supportsActuation).toBe(true);
  });

  it('rejects telemetry from an unregistered source, stale timestamps and invalid quality', () => {
    const { engine } = physicalEngine();
    expect(engine.ingestPhysicalTelemetry(packet(1, 1200, 0, { source_id: 'attacker' })).ok).toBe(false);
    expect(engine.ingestPhysicalTelemetry(packet(2, 1200, 0, { timestamp: '2020-01-01T00:00:00.000Z' })).ok).toBe(false);
    expect(engine.ingestPhysicalTelemetry(packet(3, 1200, 0, { data_quality: 'invalid' })).ok).toBe(false);
    expect(engine.ingestPhysicalTelemetry(packet(4, 1200, 0)).ok).toBe(true);
    expect(engine.security.rejected_telemetry).toBe(3);
  });
});

describe('M1: tamper-evident audit chain', () => {
  it('verifies an intact chain and detects a modified record', () => {
    const audit = new AuditLog(Date.now());
    audit.append(0, 'SYSTEM', 'one');
    audit.append(0.25, 'DETECT', 'two');
    audit.append(0.5, 'VERIFY', 'three');
    expect(audit.verifyChain()).toEqual({ ok: true, checked: 3 });
    const events = (audit as unknown as { events: Record<string, unknown>[] }).events;
    events[1] = { ...events[1], summary: 'two (edited)' };
    expect(audit.verifyChain().ok).toBe(false);
    expect(audit.verifyChain().broken_at).toBe('AUD-00002');
  });

  it('is exposed in the engine snapshot', () => {
    const engine = new AresEngine({ pretrain: false });
    engine.step();
    const snap = engine.snapshot();
    expect(snap.security.audit_chain.ok).toBe(true);
    expect(snap.security.secrets.map((s) => s.name)).toContain('ARES_EDGE_API_TOKEN');
    expect(snap.security.events.some((e) => e.kind === 'DEMO_KEY_IN_USE')).toBe(true);
  });
});
