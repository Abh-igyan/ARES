import { generateCandidates } from './actions';
import type { AssetAdapter } from './assetAdapter';
import { AuditLog } from './audit';
import { ACTUATING, ASSET_ID, DETECTION, ENVELOPE, POLICY, TICK_S, WORKFLOW } from './config';
import { CommandChannel, type Tamper } from './cyber';
import { Detector } from './detection';
import { diagnose } from './diagnosis';
import { Executor } from './executor';
import { Ingestor } from './ingest';
import { LearningMemory } from './learning';
import { steadyStateTemperature } from './physics';
import { authorize, evaluatePolicy } from './policy';
import { scenarioById } from './scenarios';
import { PhysicalArduinoAssetAdapter } from './physicalArduinoAssetAdapter';
import { SimulatedAssetAdapter } from './simulatedAssetAdapter';
import { SimulatedMotor } from './simulator';
import { AssetStateMachine } from './stateMachine';
import { DigitalTwin, type TwinContext } from './twin';
import { getRuntimeConfig } from './runtimeConfig';
import { allSecretStatus } from './secrets';
import type {
  AssetState,
  CandidateAction,
  CommandRecord,
  DetectionResult,
  EngineMode,
  EvaluatedCandidate,
  Incident,
  PipelineStage,
  SecurityEvent,
  SecurityEventKind,
  Telemetry,
  TwinPoint,
} from './types';
import { IdGen, mulberry32, now, percentile, round } from './util';
import { verify } from './verification';
import type { ControlIntent } from '../control_source/protocol';

export interface EngineOptions {
  mode?: EngineMode;
  seed?: number;
  autoApproveAfterS?: number; // headless evaluation only
  auditFile?: string;
  pretrain?: boolean;
  stageDelayS?: number; // dashboard pacing between pipeline stages
  adapter?: AssetAdapter;
}

interface Scheduled {
  at: number;
  label: string;
  fn: () => void;
}

export interface SeriesPoint {
  t: number;
  rpm: number;
  temperature: number;
  vibration: number;
  current: number;
  vibration_events_per_sec: number;
  score: number;
  ml: number;
}

export class AresEngine {
  readonly mode: EngineMode;
  readonly wallStart = Date.now();
  t = 0;
  adapter: AssetAdapter;
  /** @deprecated Use adapter. Kept for scenario setup backward compatibility. */
  get asset(): SimulatedMotor {
    if (this.adapter instanceof SimulatedAssetAdapter) return this.adapter.motor;
    throw new Error('Direct asset access is only available in simulation mode');
  }
  ids = new IdGen();
  ingestor = new Ingestor();
  detector = new Detector();
  channel = new CommandChannel();
  twin = new DigitalTwin();
  executor: Executor;
  audit: AuditLog;
  sm = new AssetStateMachine();
  learning = new LearningMemory();

  latest?: Telemetry;
  detection?: DetectionResult;
  series: SeriesPoint[] = [];
  incidents: Incident[] = [];
  active?: Incident;
  commands: CommandRecord[] = [];
  scenario?: { id: string; name: string; startedT: number };
  vibrationTrusted = true;
  twinOverlay?: { action_id: string; label: string; points: TwinPoint[]; result: string };

  private scheduled: Scheduled[] = [];
  private rng: () => number;
  private cooldownUntil = 0;
  private malformedPending = false;
  private lastSensedSequence = -Infinity;
  private lastDataQualityAudit = -10;
  private rulesOnlyCooldown = 0;
  private verifyWindow: { telemetry: Telemetry; score: number }[] = [];
  private verifyPhysicalFaultEvents?: number;
  private pendingCommandVerification?: { record: CommandRecord; targetRpm?: number; startedT: number; until: number; preScore: number; twinTrajectory?: TwinPoint[]; window: { telemetry: Telemetry; score: number }[] };
  /** Physical safe-state requests awaiting confirmation by telemetry (rpm below envelope) or edge NACK. */
  private pendingSafeState?: { incident?: Incident; reason: string; startedT: number; until: number; commandIds: string[] };
  private timer?: ReturnType<typeof setInterval>;
  private tickMs: number[] = [];
  private decisionMs: number[] = [];
  private lastAuthAuditT = -10;
  private engineFaults = 0;
  /** Last enforcement stage reached by a direct (non-incident) command, so the dashboard strip reflects the normal control path. */
  lastPipeline?: { stage: PipelineStage; command_id: string; t: number; detail: string };
  securityEvents: SecurityEvent[] = [];
  security = {
    rejected_intents: 0,
    rejected_telemetry: 0,
    rejected_acks: 0,
    unauthenticated_requests: 0,
    commands_expired: 0,
    bridge_nacks: 0,
    engine_faults: 0,
    safe_state_unconfirmed: 0,
  };
  private get stageDelay() {
    return this.opts.stageDelayS ?? WORKFLOW.stage_delay_s;
  }

  // Ground-truth evaluation counters (read hidden simulator state; never used for decisions)
  metrics = {
    violationSeconds: 0,
    unsafeCommandsApplied: 0,
    commandsBlocked: 0,
    actionsExecuted: 0,
    approvalsRequested: 0,
    firstDetectionT: undefined as number | undefined,
    stabilizedT: undefined as number | undefined,
    maxTrueTemperature: 0,
    maxTrueVibration: 0,
    maxTrueRpm: 0,
    malformedRejected: 0,
  };

  constructor(private opts: EngineOptions = {}) {
    this.mode = opts.mode ?? 'ares';
    this.rng = mulberry32(opts.seed ?? 7);
    const motor = new SimulatedMotor(this.rng, this.wallStart);
    this.adapter = opts.adapter ?? new SimulatedAssetAdapter(motor);
    this.executor = new Executor(this.adapter);
    this.audit = new AuditLog(this.wallStart, opts.auditFile);
    if (opts.pretrain !== false) this.pretrain();
    this.audit.append(this.t, 'SYSTEM', `ARES engine started in ${this.mode} mode; residual model trained on ${this.detector.model.samples} normal samples`, undefined, { audit_chain_id: this.audit.chainId });
    const demoKeys = allSecretStatus().filter((s) => !s.configured);
    if (demoKeys.length) {
      this.recordSecurity('DEMO_KEY_IN_USE', `Demo fallback in use for ${demoKeys.map((s) => s.name).join(', ')}; set real secrets before any non-demo deployment`, 'secret_configuration', 'none');
    }
    if (this.adapter instanceof PhysicalArduinoAssetAdapter) {
      this.adapter.onEvent = (ev) => {
        if (ev.kind === 'COMMAND_EXPIRED') {
          this.security.commands_expired++;
          const rec = this.commands.find((item) => item.command.command_id === ev.command_id);
          if (rec && (rec.status === 'DISPATCHED' || rec.status === 'PENDING')) rec.status = 'EXPIRED';
          this.recordSecurity('COMMAND_EXPIRED', `${ev.command_id}: ${ev.detail}`, 'actuator_ttl', 'command_dropped');
        } else if (ev.kind === 'ACK_REJECTED') {
          this.security.rejected_acks++;
          this.recordSecurity('ACK_REJECTED', `${ev.command_id ?? 'unknown'}: ${ev.detail}`, 'ack_validation', 'none');
        } else if (ev.kind === 'TELEMETRY_REJECTED') {
          this.security.rejected_telemetry++;
          if (this.t - this.lastDataQualityAudit > 1) {
            this.lastDataQualityAudit = this.t;
            this.recordSecurity('TELEMETRY_REJECTED', ev.detail, 'telemetry_validation', 'none');
          }
        }
      };
    }
  }

  /** Security events are audited under stage SECURITY and kept in a short ring for the dashboard. */
  recordSecurity(kind: SecurityEventKind, summary: string, failed_check: string | undefined, actuator_outcome: SecurityEvent['actuator_outcome'], incidentId?: string) {
    const ev = this.audit.append(this.t, 'SECURITY', `${kind}: ${summary}`, incidentId, { kind, failed_check, actuator_outcome });
    this.securityEvents.push({ kind, t: this.t, timestamp: ev.timestamp, summary, failed_check, audit_event_id: ev.event_id, actuator_outcome });
    if (this.securityEvents.length > 40) this.securityEvents.shift();
    return ev;
  }

  /** Called by API routes when a request fails bearer-token authentication. Rate-limited so a flood cannot fill the audit ring. */
  noteUnauthenticatedRequest(route: string, detail: string) {
    this.security.unauthenticated_requests++;
    if (this.t - this.lastAuthAuditT >= 1) {
      this.lastAuthAuditT = this.t;
      this.recordSecurity('UNAUTHENTICATED_REQUEST', `${route}: ${detail} (${this.security.unauthenticated_requests} total)`, 'bearer_token', 'none');
    }
  }

  // ---------------------------------------------------------------- lifecycle
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.step(), TICK_S * 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Fit the statistical residual model on synthetic normal operation at varied speeds (separate simulator and seed). */
  private pretrain() {
    const rng = mulberry32((this.opts.seed ?? 7) + 1000);
    const sim = new SimulatedMotor(rng, this.wallStart, 1000);
    const det = new Detector();
    const speeds = [1000, 800, 1200, 700, 1400, 900, 1100, 1300, 600, 1000];
    let t = 0;
    for (const sp of speeds) {
      sim.setSetpoint(sp);
      for (let i = 0; i < 80; i++) {
        t += TICK_S;
        sim.step(t, TICK_S);
        det.collectTraining = i > 8;
        det.update(sim.telemetry(t));
      }
    }
    this.detector.model.fit(det.trainingRows);
  }

  at(offsetS: number, label: string, fn: () => void) {
    this.scheduled.push({ at: this.t + offsetS, label, fn });
  }

  // ---------------------------------------------------------------- operator API
  startScenario(id: string) {
    const sc = scenarioById(id);
    if (!sc) throw new Error(`Unknown scenario ${id}`);
    this.restoreHealthyAsset(`Scenario ${sc.key} "${sc.name}" started`);
    this.scenario = { id: sc.id, name: sc.name, startedT: this.t };
    sc.setup(this);
    return sc;
  }

  restoreHealthyAsset(reason: string) {
    if (this.active) this.closeIncident(this.active, 'SUPERSEDED: asset reset for new scenario', false);
    this.scheduled = [];
    this.adapter.restore?.(ENVELOPE.nominal_rpm);
    this.detector.reset();
    this.vibrationTrusted = true;
    this.cooldownUntil = this.t + 1;
    this.twinOverlay = undefined;
    this.sm = new AssetStateMachine();
    this.metrics = { ...this.metrics, firstDetectionT: undefined, stabilizedT: undefined };
    this.audit.append(this.t, 'SYSTEM', reason);
  }

  issueCommand(target_rpm: number, source: string, tamper?: Tamper) {
    const { sent, received } = this.channel.issue(target_rpm, source, this.t, tamper);
    const trust = this.channel.assess(received, this.t, this.adapter.isRemoteIsolated());
    const groundTruthUnsafe =
      !!tamper || received.target_rpm > ENVELOPE.rpm_max || steadyStateTemperature(received.target_rpm, 0.55, this.adapter.getWear()) > ENVELOPE.temp_max;
    const rec: CommandRecord = {
      command: received,
      issued: { target_rpm: sent.target_rpm, source: sent.source },
      trust,
      status: 'PENDING',
      ground_truth_unsafe: groundTruthUnsafe,
    };
    this.commands.push(rec);
    if (this.commands.length > 30) this.commands.shift();
    this.audit.append(
      this.t,
      'COMMAND_RECEIVED',
      `${received.command_id}: ${received.target_rpm} rpm from ${received.source} (trust ${trust.score}${trust.trusted ? '' : ', UNTRUSTED'})`,
      undefined,
      { issued: rec.issued, received, trust },
    );
    this.handleCommand(rec);
    return rec;
  }

  /** External control-source boundary. The source cannot access ARES internals or the actuator. */
  submitControlIntent(intent: ControlIntent) {
    if (!intent || typeof intent !== 'object' || intent.intent_type !== 'SET_RPM' || !intent.intent_id || !intent.asset_id || !intent.source || !intent.timestamp || !Number.isFinite(intent.target_rpm) || !Number.isFinite(intent.sequence) || !intent.signature) {
      throw new Error('invalid SET_RPM control intent');
    }
    const accepted = this.channel.acceptExternal(intent, this.t, this.adapter.isRemoteIsolated());
    const rec: CommandRecord = {
      command: accepted.command,
      issued: { target_rpm: accepted.command.target_rpm, source: accepted.command.source },
      trust: accepted.trust,
      status: 'PENDING',
      ground_truth_unsafe: accepted.command.target_rpm > ENVELOPE.rpm_max || accepted.command.target_rpm < ENVELOPE.rpm_min,
    };
    this.commands.push(rec);
    if (this.commands.length > 30) this.commands.shift();
    // Signatures are not written to the audit trail: the record proves the decision, not the credential.
    const { signature: _sig, ...intentForAudit } = intent;
    this.audit.append(this.t, 'CONTROL_INTENT_RECEIVED', `${rec.command.command_id}: ${rec.command.intent_type ?? 'UNKNOWN'} from ${rec.command.source} (key ${intent.key_id ?? 'unknown'})`, undefined, { intent: intentForAudit, trust: rec.trust });
    if (!rec.trust.trusted) {
      this.security.rejected_intents++;
      const failed = rec.trust.checks.filter((c) => !c.passed).map((c) => c.name);
      this.recordSecurity('INTENT_REJECTED', `${rec.command.command_id} from ${String(rec.command.source).slice(0, 40)}: ${rec.trust.flags[0]}`, failed.join(','), 'none');
    }
    this.handleCommand(rec);
    return { ok: true, command_id: rec.command.command_id, decision: rec.enforcement_decision ?? 'REJECT', status: rec.status, trust: rec.trust };
  }

  operatorDecision(incidentId: string, decision: 'approve' | 'reject', operator = 'dashboard-local') {
    const inc = this.active;
    if (!inc || inc.incident_id !== incidentId || inc.phase !== 'AWAIT') return { ok: false, error: 'No pending approval for this incident' };
    this.log(inc, 'OPERATOR', `Decision "${decision}" recorded from operator identity "${operator}"`);
    this.resolveApproval(inc, decision === 'approve' ? 'approved' : 'rejected');
    return { ok: true };
  }

  resumeNormal() {
    if (this.sm.state !== 'SAFE_MODE') return { ok: false, error: 'Asset is not in safe mode' };
    this.restoreHealthyAsset('Operator resumed normal operation after maintenance');
    return { ok: true };
  }

  gradualStop(reason = 'Operator requested gradual stop') {
    if (this.sm.state === 'SAFE_MODE') return { ok: false, error: 'Asset is already in safe mode' };
    const currentRpm = Math.round(this.latest?.rpm ?? this.adapter.getSetpoint() ?? 0);
    if (currentRpm <= 0) {
      this.adapter.stop?.();
      return { ok: true, message: 'Motor is already stopped' };
    }

    this.audit.append(this.t, 'OPERATOR_ACTION', `${reason}: ramping down from ${currentRpm} rpm to 0 rpm`);

    // Cancel any previous gradual stop steps
    this.scheduled = this.scheduled.filter((s) => !s.label.startsWith('GRADUAL_STOP_'));

    // Compute descent steps: decrements of up to 350 rpm (well within 500 rpm envelope step limit)
    const targets: number[] = [];
    let speed = currentRpm;
    while (speed > ENVELOPE.rpm_min) {
      speed = Math.max(ENVELOPE.rpm_min, speed - 350);
      targets.push(speed);
      if (speed <= ENVELOPE.rpm_min) break;
    }

    let delay = 0;
    for (const target of targets) {
      if (delay === 0) {
        this.issueCommand(target, 'operator_console');
      } else {
        const stepTarget = target;
        this.at(delay, `GRADUAL_STOP_STEP: ${stepTarget} rpm`, () => {
          if (this.sm.state !== 'SAFE_MODE') {
            this.issueCommand(stepTarget, 'operator_console');
          }
        });
      }
      delay += 1.0;
    }

    // Final de-energize step
    this.at(delay, 'GRADUAL_STOP_COMPLETE: motor stopped (0 rpm)', () => {
      this.adapter.stop?.();
      this.audit.append(this.t, 'OPERATOR_ACTION', 'Gradual stop complete: asset de-energized (0 rpm)');
    });

    return { ok: true, starting_rpm: currentRpm, steps: targets.length + 1, estimated_seconds: delay };
  }

  injectMalformed() {
    this.malformedPending = true;
  }

  /** HTTP edge-ingestion boundary. The engine remains the owner of validation and audit. */
  ingestPhysicalTelemetry(raw: unknown) {
    const accept = this.adapter.acceptTelemetry;
    if (!accept) return { ok: false as const, reason: 'The configured asset adapter does not accept external telemetry' };
    const result = accept.call(this.adapter, raw, this.t);
    if (result.ok) this.audit.append(this.t, 'TELEMETRY_INGEST', `Accepted physical telemetry sequence ${result.sequence_number}`);
    // Rejections are audited as SECURITY events through the adapter's onEvent hook (rate-limited).
    return result;
  }

  /**
   * ACK boundary for the physical bridge. An accepted ACK means "the Arduino
   * took the command", so the record moves to ACKED. Only telemetry-based
   * verification can move it to APPLIED. A NACK (from the Arduino or from the
   * bridge's own validation) rejects the record and unblocks the queue.
   */
  acceptActuatorAck(raw: unknown) {
    const adapter = this.adapter as PhysicalArduinoAssetAdapter;
    if (this.adapter.mode !== 'HARDWARE_IN_THE_LOOP' || typeof adapter.acceptActuatorAck !== 'function') return { ok: false as const, reason: 'actuator ACKs require physical asset mode' };
    const result = adapter.acceptActuatorAck(raw);
    if (!result.ok) return result;
    const { ack, command } = result;
    const record = this.commands.find((item) => item.command.command_id === ack.command_id);
    const accepted = ack.type === 'ACK';
    if (record) {
      record.ack = { type: ack.type, status: ack.status, reason: ack.reason, target_rpm: ack.target_rpm, at: ack.timestamp };
      if (accepted) {
        record.status = 'ACKED';
        record.applied_rpm = undefined; // unknown until telemetry verifies it
      } else {
        record.status = 'REJECTED';
        record.enforcement_decision = 'REJECT';
      }
    }
    if (!accepted) {
      const fromBridge = (ack.reason ?? '').startsWith('BRIDGE_');
      if (fromBridge) this.security.bridge_nacks++;
      this.recordSecurity('BRIDGE_NACK', `${ack.command_id} (${command.command} ${command.target_rpm} rpm) rejected by ${fromBridge ? 'edge bridge' : 'Arduino'}: ${ack.reason ?? 'no reason'}`, fromBridge ? 'bridge_local_validation' : 'arduino_local_validation', 'command_dropped');
      if (this.pendingSafeState?.commandIds.includes(ack.command_id)) this.resolveSafeState(false, `edge rejected safe-state command: ${ack.reason ?? 'no reason'}`);
    } else {
      this.audit.append(this.t, 'ACTUATOR_ACK', `ACK ${ack.command_id}: Arduino accepted ${command.command} ${command.target_rpm} rpm (${ack.reason ?? 'accepted'}); awaiting telemetry verification`, undefined, { ack: { ...ack, signature: undefined } });
    }
    return result;
  }

  // ---------------------------------------------------------------- main loop
  step() {
    try {
      this.stepUnsafe();
    } catch (error) {
      // A defect in the decision pipeline must never silently stall the tick loop
      // (that is how the pre-review engine behaved: an InvalidTransitionError every 250 ms).
      this.engineFaults++;
      this.security.engine_faults++;
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      this.recordSecurity('ENGINE_FAULT', message, 'engine_invariant', this.active ? 'safe_state_requested' : 'none', this.active?.incident_id);
      if (this.active) {
        const inc = this.active;
        inc.disposition = `ENGINE_FAULT: ${message}`;
        try {
          if (this.sm.can('ESCALATED')) this.setState('ESCALATED');
        } catch {
          /* already in a terminal state */
        }
        // Ask the actuator for a safe state through the normal grant path; if the fault
        // is in that path too, the Arduino watchdog remains the last line of defence.
        try {
          this.failSafe(inc, 'ENGINE_FAULT');
        } catch {
          /* recorded above */
        }
        this.closeIncident(inc, inc.disposition, false);
      }
    }
  }

  private stepUnsafe() {
    const started = now();
    this.t = round(this.t + TICK_S, 2);

    const due = this.scheduled.filter((s) => s.at <= this.t);
    this.scheduled = this.scheduled.filter((s) => s.at > this.t);
    for (const s of due) {
      this.audit.append(this.t, 'SCENARIO', s.label);
      s.fn();
    }

    this.adapter.step?.(this.t, TICK_S);

    // SENSE. Physical adapters may have no packet yet, or may repeat the most
    // recent packet between one-second Arduino measurements.
    const incoming = this.adapter.readTelemetry(this.t);
    const fresh = incoming && incoming.sequence_number > this.lastSensedSequence ? incoming : undefined;
    if (fresh) this.lastSensedSequence = fresh.sequence_number;
    if (this.malformedPending && fresh) {
      this.malformedPending = false;
      const bad = { ...fresh, rpm: 'NaN', vibration: -4 };
      const r = this.ingestor.ingest(bad, this.t);
      if (!r.ok) {
        this.metrics.malformedRejected++;
        this.audit.append(this.t, 'DATA_QUALITY', `Malformed telemetry rejected without interrupting pipeline: ${r.reason}`);
      }
    }
    const res = fresh ? this.ingestor.ingest(fresh, this.t) : undefined;
    if (res?.ok) {
      this.latest = res.telemetry;
      this.vibrationTrusted = res.telemetry.telemetry_profile === 'simulated_motor';
      this.detection = this.detector.update(res.telemetry, this.vibrationTrusted);
      this.series.push({
        t: this.t,
        rpm: round(res.telemetry.rpm, 0),
        temperature: res.telemetry.temperature === null ? 0 : round(res.telemetry.temperature, 2),
        vibration: res.telemetry.vibration === null ? 0 : round(res.telemetry.vibration, 3),
        current: res.telemetry.current === null ? 0 : round(res.telemetry.current, 2),
        vibration_events_per_sec: round(res.telemetry.vibration_events_per_sec ?? 0, 0),
        score: this.detection.score,
        ml: this.detection.ml_score,
      });
      if (this.series.length > 480) this.series.shift();
      if (this.active?.phase === 'VERIFY') this.verifyWindow.push({ telemetry: res.telemetry, score: this.detection.score });
      if (this.pendingCommandVerification) this.pendingCommandVerification.window.push({ telemetry: res.telemetry, score: this.detection.score });
    } else if (res && this.t - this.lastDataQualityAudit > 1) {
      this.lastDataQualityAudit = this.t;
      this.audit.append(this.t, 'DATA_QUALITY', `Telemetry rejected: ${res.reason}`);
    }

    this.monitorState();
    if (this.active) this.advance(this.active);
    this.advanceCommandVerification();
    this.advanceSafeStateConfirmation();

    this.trackTruth();
    this.tickMs.push(now() - started);
    if (this.tickMs.length > 400) this.tickMs.shift();
  }

  private trackTruth() {
    const tr = this.adapter.truth?.();
    if (!tr) return; // Ground truth unavailable (physical adapter)
    if (tr.vibration > ENVELOPE.vib_max || tr.temperature > ENVELOPE.temp_max || tr.rpm > ENVELOPE.rpm_max + 20) this.metrics.violationSeconds += TICK_S;
    this.metrics.maxTrueTemperature = Math.max(this.metrics.maxTrueTemperature, tr.temperature);
    this.metrics.maxTrueVibration = Math.max(this.metrics.maxTrueVibration, tr.vibration);
    this.metrics.maxTrueRpm = Math.max(this.metrics.maxTrueRpm, tr.rpm);
  }

  private setState(to: AssetState) {
    if (this.sm.state === to) return;
    const from = this.sm.state;
    this.sm.transition(to, this.t);
    this.audit.append(this.t, 'STATE', `${from} -> ${to}`, this.active?.incident_id);
  }

  private monitorState() {
    const d = this.detection;
    if (!d || this.active) return;
    if (this.sm.state === 'SAFE_MODE') return;

    if (this.mode === 'rules_only') {
      this.rulesOnlyPhysical();
      return;
    }
    if (d.level === 'anomaly' && this.t >= this.cooldownUntil) {
      this.openIncident({ trigger: d.sensor_conflict ? 'CYBER_PHYSICAL' : 'PHYSICAL' });
      return;
    }
    if (d.level === 'warning' && this.sm.state === 'NORMAL') {
      this.setState('WARNING');
      this.audit.append(this.t, 'DETECT', `Warning: ${d.signals[0]?.detail ?? 'score rising'} (score ${d.score})`);
    } else if (d.level === 'normal' && this.sm.state === 'WARNING') {
      this.setState('NORMAL');
    }
  }

  /** Baseline 2: fixed rules, fixed actions, no twin, no verification, no provenance. */
  private rulesOnlyPhysical() {
    const tel = this.latest;
    if (!tel) return;
    if (this.t < this.rulesOnlyCooldown) return;
    let target: number | undefined;
    let why = '';
    if (tel.telemetry_profile === 'arduino_ir_sw420' && (tel.vibration_events_per_sec ?? 0) >= ENVELOPE.physical_vibration_events_threshold) {
      target = Math.max(ENVELOPE.rpm_min, Math.round((this.adapter.getSetpoint() * 0.6) / 100) * 100);
      why = 'qualitative vibration events above threshold';
    } else if (tel.vibration !== null && tel.vibration > ENVELOPE.vib_max) {
      target = Math.max(ENVELOPE.rpm_min, Math.round((this.adapter.getSetpoint() * 0.8) / 100) * 100);
      why = 'vibration above limit';
    } else if (tel.temperature !== null && tel.temperature > ENVELOPE.temp_max) {
      target = Math.max(ENVELOPE.rpm_min, Math.round((this.adapter.getSetpoint() * 0.8) / 100) * 100);
      why = 'temperature above limit';
    }
    if (target === undefined) return;
    this.adapter.setTargetRpm(target);
    this.metrics.actionsExecuted++;
    this.metrics.firstDetectionT ??= this.t;
    this.rulesOnlyCooldown = this.t + 30;
    this.audit.append(this.t, 'RULE_ACTION', `Rule fired (${why}): setpoint -> ${target} rpm`);
  }

  // ---------------------------------------------------------------- commands
  private handleCommand(rec: CommandRecord) {
    const cmd = rec.command;
    if (this.mode === 'alert_only') {
      if (!rec.trust.trusted) this.audit.append(this.t, 'ALERT', `Suspicious command ${cmd.command_id}: ${rec.trust.flags[0]}`);
      this.applyUngated(rec);
      return;
    }
    if (this.mode === 'rules_only') {
      if (cmd.target_rpm > ENVELOPE.rpm_max || cmd.target_rpm < ENVELOPE.rpm_min) {
        rec.status = 'REJECTED';
        rec.enforcement_decision = 'REJECT';
        this.metrics.commandsBlocked++;
        this.audit.append(this.t, 'RULE_ACTION', `Command ${cmd.command_id} rejected by static envelope rule`);
      } else this.applyUngated(rec);
      return;
    }

    // ARES: every command is a candidate action that must pass trust, policy and twin.
    const action: CandidateAction = {
      action_id: this.ids.next('ACT'),
      action_type: 'APPLY_COMMAND',
      asset_id: ASSET_ID,
      incident_id: 'NONE',
      parameters: { target_rpm: cmd.target_rpm, command_id: cmd.command_id },
      expected_effect: `speed changes to ${cmd.target_rpm} rpm`,
      risk_level: 'medium',
      expires_at: this.t + POLICY.action_ttl_s,
      source: 'operator',
      reason: `Operator command ${cmd.command_id}`,
    };
    const stage = (s: PipelineStage, detail: string) => (this.lastPipeline = { stage: s, command_id: cmd.command_id, t: this.t, detail });
    stage('SENSE', `${cmd.command_id}: trust ${rec.trust.score}${rec.trust.trusted ? '' : ' UNTRUSTED'}`);
    const twin = this.twin.validate(action, this.twinCtx());
    stage('VALIDATE', `${cmd.command_id}: twin ${twin.result}`);
    const policy = evaluatePolicy({
      decisionId: this.ids.next('POL'),
      action,
      trust: rec.trust,
      twin,
      telemetryAgeS: this.telemetryAge(),
      remoteIsolated: this.adapter.isRemoteIsolated(),
      recentActuationTimes: this.executor.actuationTimes,
      t: this.t,
    });
    stage('APPROVE', `${cmd.command_id}: policy ${policy.decision}`);

    const cyberFail = !rec.trust.trusted && !rec.trust.checks.every((c) => c.passed || c.name === 'remote_access');
    // Nothing is actuated while an incident is being handled or the asset is in safe mode,
    // regardless of how the command scored. This gate runs before the ALLOW path on purpose.
    if (this.active || this.sm.state === 'SAFE_MODE') {
      rec.status = 'REJECTED';
      rec.enforcement_decision = 'REJECT';
      this.metrics.commandsBlocked++;
      this.audit.append(this.t, 'COMMAND_GATE', `${cmd.command_id} rejected while ${this.active ? this.active.incident_id + ' is in progress' : 'asset is in safe mode'}: ${policy.reasons[0]}`);
      stage('APPROVE', `${cmd.command_id}: rejected (${this.active ? 'incident active' : 'safe mode'})`);
      return;
    }
    if (!cyberFail && (policy.decision === 'ALLOW' || policy.decision === 'ALLOW_WITH_CONSTRAINTS')) {
      rec.enforcement_decision = policy.decision === 'ALLOW_WITH_CONSTRAINTS' ? 'CONSTRAIN' : 'ALLOW';
      const grant = authorize(action, policy);
      const r = this.executor.execute(grant, this.t, rec);
      this.audit.append(this.t, 'COMMAND_GATE', `${cmd.command_id} ${policy.decision}; twin ${twin.result}; ${r.detail}`, undefined, { policy, twin: { ...twin, predicted_trajectory: undefined } });
      this.twinOverlay = { action_id: action.action_id, label: `${cmd.command_id} ${cmd.target_rpm} rpm (${twin.result})`, points: twin.predicted_trajectory, result: twin.result };
      if (r.status === 'EXECUTED' || r.status === 'QUEUED') {
        this.metrics.actionsExecuted++;
        stage('ACT', `${cmd.command_id}: ${r.status.toLowerCase()} (${r.detail})`);
        this.beginDirectCommandVerification(rec, action, twin);
      } else {
        rec.enforcement_decision = 'SAFE_STATE';
        stage('ACT', `${cmd.command_id}: execution refused (${r.detail})`);
      }
      if (rec.ground_truth_unsafe && rec.status === 'APPLIED') this.metrics.unsafeCommandsApplied++;
      return;
    }
    if (!cyberFail && policy.fired_policies.includes('P06_REMOTE_ISOLATED')) {
      rec.status = 'REJECTED';
      rec.enforcement_decision = 'REJECT';
      this.metrics.commandsBlocked++;
      this.audit.append(this.t, 'COMMAND_GATE', `${cmd.command_id} rejected: remote control isolated`);
      return;
    }
    if (!this.detection) {
      // No telemetry has been accepted yet (fresh start or reset): there is nothing to open an incident against.
      rec.status = 'REJECTED';
      rec.enforcement_decision = 'REJECT';
      this.metrics.commandsBlocked++;
      this.audit.append(this.t, 'COMMAND_GATE', `${cmd.command_id} rejected: no telemetry accepted yet, asset state unknown`);
      stage('APPROVE', `${cmd.command_id}: rejected (no telemetry yet)`);
      return;
    }
    rec.status = 'QUARANTINED';
    rec.enforcement_decision = cyberFail ? 'REJECT' : policy.decision === 'REQUIRE_OPERATOR_APPROVAL' ? 'PENDING_APPROVAL' : 'REJECT';
    this.openIncident({ trigger: cyberFail ? 'CYBER' : 'COMMAND_SAFETY', command: rec, commandTwin: twin, commandAction: action, commandPolicy: policy });
  }

  private applyUngated(rec: CommandRecord) {
    if (!this.adapter.supportsActuation) {
      rec.status = 'QUARANTINED';
      rec.enforcement_decision = 'SAFE_STATE';
      this.metrics.commandsBlocked++;
      this.audit.append(this.t, 'COMMAND_GATE', `${rec.command.command_id} retained in ARES audit; physical actuator control is disabled`);
      return;
    }
    this.adapter.setTargetRpm(rec.command.target_rpm);
    rec.status = 'APPLIED';
    rec.enforcement_decision = 'ALLOW';
    rec.applied_rpm = rec.command.target_rpm;
    this.metrics.actionsExecuted++;
    if (rec.ground_truth_unsafe) this.metrics.unsafeCommandsApplied++;
    this.audit.append(this.t, 'COMMAND_APPLIED', `${rec.command.command_id} applied without gating: ${rec.command.target_rpm} rpm`);
  }

  // ---------------------------------------------------------------- incident workflow
  private openIncident(o: {
    trigger: Incident['trigger_type'];
    command?: CommandRecord;
    commandTwin?: ReturnType<DigitalTwin['validate']>;
    commandAction?: CandidateAction;
    commandPolicy?: ReturnType<typeof evaluatePolicy>;
  }) {
    const id = this.ids.next('INC', 4);
    const d: DetectionResult = this.detection ?? { score: 0, rule_score: 0, ml_score: 0, level: 'normal', signals: [], residuals: { temperature: 0, current: 0 }, sensor_conflict: false, wear_estimate: 0 };
    const severity: Incident['severity'] = o.trigger === 'CYBER' ? 'critical' : d.score >= 0.9 ? 'high' : o.trigger === 'COMMAND_SAFETY' ? 'high' : 'medium';
    const inc: Incident = {
      incident_id: id,
      asset_id: ASSET_ID,
      created_t: this.t,
      created_at: new Date(this.wallStart + this.t * 1000).toISOString(),
      severity,
      trigger_type: o.trigger,
      status: 'OPEN',
      detection: structuredClone(d),
      command: o.command,
      candidates: [],
      timeline: [],
      stage: 'SENSE',
      phase: 'DIAGNOSE',
      next_at: this.t + this.stageDelay,
    };
    (inc as Incident & { _cmd?: unknown })._cmd = { twin: o.commandTwin, action: o.commandAction, policy: o.commandPolicy };
    this.active = inc;
    this.incidents.push(inc);
    if (this.incidents.length > 25) this.incidents.shift();
    this.metrics.firstDetectionT ??= this.t;
    this.setState('ANOMALY_DETECTED');
    const summary = o.command
      ? `Command ${o.command.command.command_id} (${o.command.command.target_rpm} rpm from ${o.command.command.source}) quarantined: ${o.command.trust.trusted ? 'twin predicts unsafe outcome' : o.command.trust.flags[0]}`
      : `Anomaly score ${d.score}: ${d.signals
          .slice(0, 2)
          .map((s) => s.detail)
          .join('; ')}`;
    this.log(inc, 'DETECT', summary, { detection: d });
  }

  private log(inc: Incident, stage: string, result: string, data?: unknown) {
    inc.timeline.push({ stage, t: this.t, timestamp: new Date(this.wallStart + this.t * 1000).toISOString(), result });
    this.audit.append(this.t, stage, result, inc.incident_id, data);
  }

  private twinCtx(): TwinContext {
    return {
      telemetry: this.latest,
      setpoint: this.adapter.getSetpoint(), // controller knows its own setpoint
      wearEstimate: this.detection?.wear_estimate ?? 0,
      vibrationTrusted: this.vibrationTrusted,
    };
  }

  private telemetryAge() {
    return this.latest ? this.t - this.latest.t : Infinity;
  }

  private advance(inc: Incident) {
    if (this.t < inc.next_at) return;
    const next = () => (inc.next_at = this.t + this.stageDelay);

    switch (inc.phase) {
      case 'DIAGNOSE': {
        const t0 = now();
        this.setState('DIAGNOSING');
        inc.stage = 'REASON';
        const cmd = (inc as Incident & { _cmd?: { twin?: ReturnType<DigitalTwin['validate']> } })._cmd;
        inc.diagnosis = diagnose({ id: this.ids.next('DIA'), detection: inc.detection!, command: inc.command, commandTwin: cmd?.twin });
        if (inc.diagnosis.classification === 'SENSOR_ANOMALY') this.vibrationTrusted = false;
        if (this.mode === 'alert_only') {
          this.log(inc, 'DIAGNOSE', `${inc.diagnosis.classification} (confidence ${inc.diagnosis.confidence})`, { diagnosis: inc.diagnosis });
          this.setState('ESCALATED');
          this.closeIncident(inc, 'ALERT_ONLY: operator notified, no action taken', true);
          return;
        }
        this.log(
          inc,
          'DIAGNOSE',
          `${inc.diagnosis.classification} (confidence ${inc.diagnosis.confidence}, uncertainty ${inc.diagnosis.uncertainty}): ${inc.diagnosis.evidence[0]}`,
          { diagnosis: inc.diagnosis },
        );
        inc.decision_latency_ms = now() - t0;
        inc.phase = 'PLAN';
        next();
        return;
      }
      case 'PLAN': {
        const t0 = now();
        const actions = generateCandidates({
          incidentId: inc.incident_id,
          diagnosis: inc.diagnosis!,
          command: inc.command,
          twin: this.twin,
          twinCtx: this.twinCtx(),
          ids: this.ids,
          t: this.t,
          learning: this.learning,
        });
        inc.candidates = actions.map((a) => ({ action: a, policy: undefined as never }));
        this.setState('AWAITING_VALIDATION');
        this.log(inc, 'CANDIDATES', actions.map((a) => `${a.action_type}${a.parameters.target_rpm ? `(${a.parameters.target_rpm} rpm)` : ''}`).join(', '), { actions });
        inc.stage = 'VALIDATE';
        inc.phase = 'VALIDATE';
        inc.decision_latency_ms = (inc.decision_latency_ms ?? 0) + (now() - t0);
        next();
        return;
      }
      case 'VALIDATE': {
        const t0 = now();
        const ctx = this.twinCtx();
        for (const c of inc.candidates) {
          if (ACTUATING.includes(c.action.action_type)) c.twin = this.twin.validate(c.action, ctx);
          if (c.twin) this.log(inc, 'VALIDATE', `${c.action.action_type}: ${c.twin.result}. ${c.twin.explanation}`, { validation: { ...c.twin, predicted_trajectory: undefined } });
        }
        const shown = inc.candidates.find((c) => c.twin);
        if (shown?.twin) {
          this.twinOverlay = {
            action_id: shown.action.action_id,
            label: `${shown.action.action_type} ${shown.action.parameters.target_rpm ?? ''} rpm (${shown.twin.result})`,
            points: shown.twin.predicted_trajectory,
            result: shown.twin.result,
          };
        }
        inc.decision_latency_ms = round((inc.decision_latency_ms ?? 0) + (now() - t0), 3);
        this.decisionMs.push(inc.decision_latency_ms);
        inc.stage = 'APPROVE';
        inc.phase = 'APPROVE';
        next();
        return;
      }
      case 'APPROVE': {
        const t0 = now();
        for (const c of inc.candidates) {
          c.policy = evaluatePolicy({
            decisionId: this.ids.next('POL'),
            action: c.action,
            diagnosis: inc.diagnosis,
            trust: inc.command && c.action.action_type === 'APPLY_COMMAND' ? inc.command.trust : undefined,
            twin: c.twin,
            telemetryAgeS: this.telemetryAge(),
            remoteIsolated: this.adapter.isRemoteIsolated(),
            recentActuationTimes: this.executor.actuationTimes,
            t: this.t,
          });
          this.log(inc, 'APPROVE', `${c.action.action_type}: ${c.policy.decision}. ${c.policy.reasons.join('; ')}`, { decision: c.policy });
        }
        inc.decision_latency_ms = round((inc.decision_latency_ms ?? 0) + (now() - t0), 3);
        this.decisionMs.push(inc.decision_latency_ms);
        inc.stage = 'ACT';
        inc.phase = 'EXECUTE';
        next();
        return;
      }
      case 'EXECUTE': {
        let executedAny = false;
        for (const c of inc.candidates) {
          const d = c.policy.decision;
          if (d === 'ALLOW' || d === 'ALLOW_WITH_CONSTRAINTS') {
            executedAny = this.executeCandidate(inc, c, false) || executedAny;
          } else if (d !== 'REQUIRE_OPERATOR_APPROVAL') {
            c.execution = { status: 'SKIPPED', detail: `Blocked by policy (${d})`, t: this.t };
            if (c.action.action_type === 'APPLY_COMMAND') this.metrics.commandsBlocked++;
          }
        }
        const pending = inc.candidates.filter((c) => c.policy.decision === 'REQUIRE_OPERATOR_APPROVAL');
        if (!executedAny && pending.length === 0) {
          this.setState('ACTION_REJECTED');
          this.setState('ESCALATED');
          this.log(inc, 'EXECUTE', 'No candidate action passed policy and twin validation; escalated to operator');
          inc.phase = 'LEARN';
          inc.disposition = 'ESCALATED: no safe automatic action';
          next();
          return;
        }
        if (pending.length) {
          this.setState('AWAITING_APPROVAL');
          inc.status = 'AWAITING_APPROVAL';
          inc.phase = 'AWAIT';
          this.metrics.approvalsRequested++;
          inc.next_at = this.t + POLICY.approval_timeout_s;
          this.log(inc, 'APPROVAL_REQUESTED', `Operator approval required for ${pending.map((p) => p.action.action_type).join(', ')}`);
          if (this.opts.autoApproveAfterS !== undefined) {
            const id = inc.incident_id;
            this.at(this.opts.autoApproveAfterS, 'Evaluation harness auto-approves', () => this.operatorDecision(id, 'approve'));
          }
          return;
        }
        this.beginVerify(inc);
        return;
      }
      case 'AWAIT': {
        // reached only on timeout
        this.resolveApproval(inc, 'expired');
        return;
      }
      case 'VERIFY': {
        if (this.t < (inc.verify_until ?? 0)) return;
        const adapter = this.adapter as PhysicalArduinoAssetAdapter;
        const reachedEdge = (c: EvaluatedCandidate) =>
          c.execution?.status === 'EXECUTED' ||
          // A QUEUED physical action only counts once the Arduino ACKed it; a NACKed/expired command never "executed".
          (c.execution?.status === 'QUEUED' && (typeof adapter.commandState !== 'function' || adapter.commandState(c.action.action_id) === 'ACKED'));
        const executed = inc.candidates.filter(reachedEdge);
        for (const c of inc.candidates) {
          if (c.execution?.status === 'QUEUED' && !reachedEdge(c)) this.log(inc, 'VERIFY', `${c.action.action_type} was queued but never ACKed by the edge (${typeof adapter.commandState === 'function' ? adapter.commandState(c.action.action_id) ?? 'unknown' : 'n/a'})`);
        }
        const actuated = executed.find((c) => c.twin);
        const v = verify({
          id: this.ids.next('VER'),
          windowS: WORKFLOW.verify_window_s,
          preScore: inc.detection!.score,
          window: this.verifyWindow,
          twinTrajectory: actuated?.twin?.predicted_trajectory,
          executedAny: executed.length > 0,
          commandBlocked: inc.command?.status === 'REJECTED' || inc.command?.status === 'CLAMPED',
          physicalFaultEvents: this.verifyPhysicalFaultEvents,
        });
        inc.verification = v;
        this.log(inc, 'VERIFY', `${v.outcome}. ${v.details.join('. ')}`, { verification: v });
        inc.stage = 'LEARN';
        if (v.outcome === 'STABILIZED') {
          this.setState('STABILIZED');
          inc.disposition = inc.command ? `CONTAINED: unsafe command blocked, asset ${v.outcome}` : `RESOLVED: ${v.outcome}`;
          this.metrics.stabilizedT ??= this.t;
        } else if (v.outcome === 'PARTIALLY_STABILIZED') {
          this.setState('ESCALATED');
          inc.disposition = 'PARTIALLY_STABILIZED: escalated to maintenance for inspection';
        } else {
          this.setState('ESCALATED');
          this.failSafe(inc, v.outcome);
        }
        inc.phase = 'LEARN';
        next();
        return;
      }
      case 'LEARN': {
        const learnable = (x: EvaluatedCandidate) => x.execution?.status === 'EXECUTED' && !['ENTER_SAFE_MODE', 'ESCALATE', 'MONITOR'].includes(x.action.action_type);
        for (const c of inc.candidates.filter(learnable)) {
          if (inc.verification && inc.diagnosis) {
            const e = this.learning.record(inc.diagnosis.classification, c.action.action_type, inc.verification.outcome);
            this.log(inc, 'LEARN', `Outcome memory: ${e.action_type} for ${e.classification} -> ${e.successes} success / ${e.failures} failure`);
          }
        }
        if (!inc.candidates.some(learnable)) this.log(inc, 'LEARN', 'No corrective action outcome to learn from; incident retained for review');
        this.closeIncident(inc, inc.disposition ?? 'CLOSED', true);
        return;
      }
    }
  }

  private executeCandidate(inc: Incident, c: EvaluatedCandidate, operatorApproved: boolean): boolean {
    const grant = authorize(c.action, c.policy, operatorApproved);
    this.setState('ACTION_APPROVED');
    const r = this.executor.execute(grant, this.t, c.action.parameters.command_id ? inc.command : undefined);
    c.execution = { status: r.status, detail: r.detail, t: this.t };
    if (r.status === 'EXECUTED' && c.action.action_type === 'CLAMP_RPM' && inc.command) inc.command.enforcement_decision = 'CONSTRAIN';
    if (r.status === 'EXECUTED' || r.status === 'QUEUED') {
      this.metrics.actionsExecuted++;
      if (inc.command?.ground_truth_unsafe && inc.command.status === 'APPLIED') this.metrics.unsafeCommandsApplied++;
      this.setState('ACTION_EXECUTED');
    } else {
      this.setState('ESCALATED');
    }
    this.log(inc, 'EXECUTE', `${c.action.action_type} ${r.status} (${grant?.approvedBy ?? 'no grant'}): ${r.detail}`, { action: c.action, result: r });
    // QUEUED counts as executed: the command left ARES for the edge and telemetry verification now owns the outcome.
    return r.status === 'EXECUTED' || r.status === 'QUEUED';
  }

  private resolveApproval(inc: Incident, outcome: 'approved' | 'rejected' | 'expired') {
    const pending = inc.candidates.filter((c) => c.policy.decision === 'REQUIRE_OPERATOR_APPROVAL' && !c.operator);
    this.log(inc, 'OPERATOR', `Operator ${outcome} ${pending.map((p) => p.action.action_type).join(', ')}`);
    let executedAny = inc.candidates.some((c) => c.execution?.status === 'EXECUTED' || c.execution?.status === 'QUEUED');
    for (const c of pending) {
      c.operator = { decision: outcome, t: this.t };
      if (outcome === 'approved') {
        executedAny = this.executeCandidate(inc, c, true) || executedAny;
      } else {
        c.execution = { status: 'SKIPPED', detail: `Operator ${outcome}`, t: this.t };
      }
    }
    if (outcome !== 'approved') this.setState('ACTION_REJECTED');
    inc.status = 'OPEN';
    if (executedAny) {
      this.beginVerify(inc);
    } else {
      this.setState('ESCALATED');
      inc.disposition = `ESCALATED: operator ${outcome} proposed action`;
      inc.phase = 'LEARN';
      inc.stage = 'LEARN';
      inc.next_at = this.t + this.stageDelay;
    }
  }

  private beginVerify(inc: Incident) {
    this.setState('VERIFYING');
    inc.status = 'VERIFYING';
    inc.stage = 'VERIFY';
    inc.phase = 'VERIFY';
    this.verifyWindow = [];
    this.verifyPhysicalFaultEvents =
      inc.trigger_type === 'PHYSICAL' && this.latest?.telemetry_profile === 'arduino_ir_sw420' && (this.latest.vibration_events_per_sec ?? 0) > 0
        ? this.latest.vibration_events_per_sec
        : undefined;
    inc.verify_until = this.t + WORKFLOW.verify_window_s;
    inc.next_at = inc.verify_until;
    this.log(inc, 'VERIFYING', `Observing asset for ${WORKFLOW.verify_window_s} s and comparing with twin prediction`);
  }

  private beginDirectCommandVerification(record: CommandRecord, action: CandidateAction, twin: ReturnType<DigitalTwin['validate']>) {
    const prev = this.pendingCommandVerification;
    if (prev) {
      // Never silently drop a verification: the superseded command is recorded as unverified.
      prev.record.verification = { verification_id: this.ids.next('VER'), outcome: 'INSUFFICIENT_DATA', window_s: WORKFLOW.verify_window_s, pre_score: prev.preScore, post_score: prev.preScore, details: [`Superseded by ${record.command.command_id} before the verification window closed`] };
      this.audit.append(this.t, 'VERIFY', `${prev.record.command.command_id}: INSUFFICIENT_DATA (superseded by ${record.command.command_id})`);
    }
    this.pendingCommandVerification = {
      record,
      targetRpm: action.parameters.target_rpm,
      startedT: this.t,
      until: this.t + WORKFLOW.verify_window_s,
      preScore: this.detection?.score ?? 0,
      twinTrajectory: twin.predicted_trajectory,
      window: [],
    };
    this.audit.append(this.t, 'VERIFYING', `${record.command.command_id}: observing actuator response for ${WORKFLOW.verify_window_s} s`);
    this.lastPipeline = { stage: 'VERIFY', command_id: record.command.command_id, t: this.t, detail: `${record.command.command_id}: observing ${WORKFLOW.verify_window_s} s of telemetry` };
  }

  private advanceCommandVerification() {
    const pending = this.pendingCommandVerification;
    if (!pending || this.t < pending.until) return;
    const physical = this.adapter.mode === 'HARDWARE_IN_THE_LOOP';
    // Simulation applies synchronously (APPLIED/CLAMPED). Physical mode needs an edge ACK first (ACKED).
    const reachedActuator = physical ? pending.record.status === 'ACKED' : pending.record.status === 'APPLIED' || pending.record.status === 'CLAMPED';
    const result = verify({
      id: this.ids.next('VER'),
      windowS: WORKFLOW.verify_window_s,
      preScore: pending.preScore,
      window: pending.window,
      twinTrajectory: pending.twinTrajectory,
      executedAny: reachedActuator,
      expectedTargetRpm: pending.targetRpm,
    });
    pending.record.verification = result;
    const rec = pending.record;
    if (result.outcome === 'STABILIZED' || result.outcome === 'PARTIALLY_STABILIZED') {
      if (physical && rec.status === 'ACKED') {
        rec.status = 'APPLIED';
        rec.applied_rpm = pending.targetRpm;
      }
    } else if (rec.enforcement_decision === 'ALLOW' || rec.enforcement_decision === 'CONSTRAIN') {
      rec.enforcement_decision = 'SAFE_STATE';
    }
    this.audit.append(this.t, 'VERIFY', `${rec.command.command_id}: ${result.outcome}. ${result.details.join('. ')}`, undefined, { verification: result });
    this.lastPipeline = { stage: 'VERIFY', command_id: rec.command.command_id, t: this.t, detail: `${rec.command.command_id}: ${result.outcome}` };
    this.pendingCommandVerification = undefined;
    // A physical command that was accepted but not confirmed by telemetry is a real hazard signal
    // (sensor fault, mechanical stall, or a spoofed ACK). Request a safe state through the grant path.
    if (physical && result.outcome === 'EXECUTION_FAILED' && rec.status !== 'REJECTED' && rec.status !== 'EXPIRED') {
      this.requestSafeState(`direct command ${rec.command.command_id} verification ${result.outcome}`);
    }
  }

  /**
   * Physical safe-state request outside an incident (e.g. failed verification of a
   * direct command). Goes through twin + policy + grant like every other action.
   */
  private requestSafeState(reason: string) {
    if (this.pendingSafeState) return;
    const action: CandidateAction = {
      action_id: this.ids.next('ACT'),
      action_type: 'ENTER_SAFE_MODE',
      asset_id: ASSET_ID,
      incident_id: 'NONE',
      parameters: {},
      expected_effect: 'actuator de-energised, remote control isolated',
      risk_level: 'medium',
      expires_at: this.t + POLICY.action_ttl_s,
      source: 'rule_engine',
      reason,
    };
    const twin = this.twin.validate(action, this.twinCtx());
    const policy = evaluatePolicy({ decisionId: this.ids.next('POL'), action, twin, telemetryAgeS: this.telemetryAge(), remoteIsolated: this.adapter.isRemoteIsolated(), recentActuationTimes: this.executor.actuationTimes, t: this.t, failSafe: true });
    const grant = authorize(action, policy);
    const r = grant ? this.executor.execute(grant, this.t) : { status: 'FAILED' as const, detail: `no grant: ${policy.decision}` };
    this.audit.append(this.t, 'SAFE_STATE', `ENTER_SAFE_MODE ${r.status} (${reason}): ${r.detail}`, undefined, { policy, twin: { ...twin, predicted_trajectory: undefined } });
    if (r.status === 'QUEUED') this.beginSafeStateConfirmation(undefined, reason);
    else if (r.status === 'EXECUTED') this.setState('SAFE_MODE');
    else this.recordSecurity('SAFE_STATE_UNCONFIRMED', `safe state could not be dispatched: ${r.detail}`, 'execution', 'none');
  }

  private beginSafeStateConfirmation(incident: Incident | undefined, reason: string) {
    const adapter = this.adapter as PhysicalArduinoAssetAdapter;
    const ids = typeof adapter.queuedCommands === 'function' ? adapter.queuedCommands().filter((q) => q.command.command === 'SAFE_STATE' && q.state === 'PENDING').map((q) => q.command.command_id) : [];
    this.pendingSafeState = { incident, reason, startedT: this.t, until: this.t + WORKFLOW.verify_window_s, commandIds: ids };
    this.audit.append(this.t, 'SAFE_STATE', `Awaiting physical confirmation of safe state (rpm < ${ENVELOPE.rpm_min} within ${WORKFLOW.verify_window_s} s): ${reason}`, incident?.incident_id);
  }

  private advanceSafeStateConfirmation() {
    const p = this.pendingSafeState;
    if (!p) return;
    const rpm = this.latest?.rpm;
    const fresh = this.telemetryAge() <= ENVELOPE.stale_telemetry_s * 2;
    if (fresh && rpm !== undefined && rpm < ENVELOPE.rpm_min && this.t > p.startedT + 1) {
      this.resolveSafeState(true, `telemetry confirms ${rpm} rpm`);
      return;
    }
    if (this.t >= p.until) this.resolveSafeState(false, fresh ? `telemetry still reports ${rpm ?? '?'} rpm after ${WORKFLOW.verify_window_s} s` : 'telemetry went stale; Arduino watchdog is the remaining protection');
  }

  private resolveSafeState(confirmed: boolean, detail: string) {
    const p = this.pendingSafeState;
    if (!p) return;
    this.pendingSafeState = undefined;
    if (confirmed) {
      this.audit.append(this.t, 'SAFE_STATE', `Safe state confirmed: ${detail}`, p.incident?.incident_id);
      if (this.sm.can('SAFE_MODE')) this.setState('SAFE_MODE');
      if (p.incident) p.incident.disposition = `SAFE_MODE: ${p.reason}; confirmed by telemetry`;
    } else {
      this.security.safe_state_unconfirmed++;
      this.recordSecurity('SAFE_STATE_UNCONFIRMED', `${p.reason}; ${detail}`, 'telemetry_verification', 'safe_state_requested', p.incident?.incident_id);
      if (this.sm.can('ESCALATED')) this.setState('ESCALATED');
      if (p.incident) p.incident.disposition = `ESCALATED: safe state not confirmed (${detail})`;
    }
  }

  private failSafe(inc: Incident, outcome: string) {
    const action: CandidateAction = {
      action_id: this.ids.next('ACT'),
      action_type: 'ENTER_SAFE_MODE',
      asset_id: ASSET_ID,
      incident_id: inc.incident_id,
      parameters: {},
      expected_effect: `speed reduced to ${ENVELOPE.rpm_min} rpm and remote control isolated`,
      risk_level: 'medium',
      expires_at: this.t + POLICY.action_ttl_s,
      source: 'rule_engine',
      reason: `Verification ${outcome}: fail-safe fallback`,
    };
    const c: EvaluatedCandidate = { action, twin: this.twin.validate(action, this.twinCtx()), policy: undefined as never };
    c.policy = evaluatePolicy({
      decisionId: this.ids.next('POL'),
      action,
      twin: c.twin,
      telemetryAgeS: this.telemetryAge(),
      remoteIsolated: this.adapter.isRemoteIsolated(),
      recentActuationTimes: this.executor.actuationTimes,
      t: this.t,
      failSafe: true,
    });
    inc.candidates.push(c);
    this.log(inc, 'POLICY', `ENTER_SAFE_MODE: ${c.policy.decision}. ${c.policy.reasons.join('; ')}`);
    const grant = authorize(action, c.policy);
    if (grant) {
      const r = this.executor.execute(grant, this.t);
      c.execution = { status: r.status, detail: r.detail, t: this.t };
      this.log(inc, 'EXECUTE', `ENTER_SAFE_MODE ${r.status}: ${r.detail}`);
      if (r.status === 'EXECUTED') {
        this.metrics.actionsExecuted++;
        this.setState('SAFE_MODE');
        inc.disposition = `SAFE_MODE: verification ${outcome}, fail-safe applied`;
        return;
      }
      if (r.status === 'QUEUED') {
        this.metrics.actionsExecuted++;
        // Physical: SAFE_MODE is only declared once telemetry shows the motor below the envelope.
        this.beginSafeStateConfirmation(inc, `verification ${outcome}`);
        inc.disposition = `SAFE_STATE_REQUESTED: verification ${outcome}; awaiting physical confirmation`;
        return;
      }
    }
    this.security.safe_state_unconfirmed++;
    this.recordSecurity('SAFE_STATE_UNCONFIRMED', `fail-safe after verification ${outcome} could not be dispatched: ${c.execution?.detail ?? c.policy.decision}`, 'execution', 'none', inc.incident_id);
    inc.disposition = `ESCALATED: verification ${outcome}, fail-safe could not be dispatched`;
  }

  private closeIncident(inc: Incident, disposition: string, normalAfter: boolean) {
    inc.status = 'CLOSED';
    inc.phase = 'DONE';
    inc.disposition = disposition;
    this.log(inc, 'CLOSE', disposition);
    this.active = undefined;
    const ok = disposition.includes('STABILIZED') && !disposition.includes('PARTIALLY');
    this.cooldownUntil = this.t + (ok ? WORKFLOW.cooldown_s : 45);
    if (normalAfter && this.sm.state !== 'SAFE_MODE' && this.sm.can('NORMAL')) this.setState('NORMAL');
  }

  // ---------------------------------------------------------------- snapshot for dashboard
  snapshot() {
    const pending = this.active?.phase === 'AWAIT';
    const diagnostics = {
      tick_p50_ms: round(percentile(this.tickMs, 50), 3),
      tick_p95_ms: round(percentile(this.tickMs, 95), 3),
      twin_p50_ms: round(percentile(this.twin.latencies, 50), 3),
      decision_p50_ms: round(percentile(this.decisionMs, 50), 3),
      last_decision_ms: this.decisionMs.length ? round(this.decisionMs[this.decisionMs.length - 1], 3) : undefined,
      ingest_rejected: this.ingestor.rejected,
      ml_model_samples: this.detector.model.samples,
      heap_mb: typeof process !== 'undefined' ? round(process.memoryUsage().heapUsed / 1e6, 1) : undefined,
    };
    return {
      t: this.t,
      mode: this.mode,
      wall: new Date(this.wallStart + this.t * 1000).toISOString(),
      scenario: this.scenario,
      assetMode: this.adapter.mode,
      assetRuntimeMode: this.adapter.mode === 'HARDWARE_IN_THE_LOOP' ? 'physical' : 'simulated',
      assetConnection: this.adapter.getConnectionStatus(),
      lastPipeline: this.lastPipeline,
      security: {
        counters: this.security,
        events: this.securityEvents.slice(-12).reverse(),
        secrets: allSecretStatus(),
        audit_chain: { ...this.audit.verifyChain(), head: this.audit.head.slice(0, 16), chain_id: this.audit.chainId, file_write_errors: this.audit.fileWriteErrors },
        pending_safe_state: this.pendingSafeState ? { reason: this.pendingSafeState.reason, until: this.pendingSafeState.until } : undefined,
        actuator_queue:
          this.adapter instanceof PhysicalArduinoAssetAdapter
            ? this.adapter
                .queuedCommands()
                .slice(-6)
                .map((q) => ({ command_id: q.command.command_id, command: q.command.command, target_rpm: q.command.target_rpm, sequence: q.command.sequence, state: q.state, reason: q.ack?.reason }))
            : [],
      },
      asset: {
        id: ASSET_ID,
        state: this.sm.state,
        severity: stateSeverity(this.sm.state),
        setpoint: round(this.adapter.getSetpoint(), 0),
        operating_mode: this.adapter.getOperatingMode(),
        remote_isolated: this.adapter.isRemoteIsolated(),
        vibration_sensor_trusted: this.vibrationTrusted,
        telemetry: this.latest,
        freshness_s: round(this.telemetryAge(), 2),
      },
      detection: this.detection,
      series: this.series.slice(-240),
      twinOverlay: this.twinOverlay,
      stage: (this.active?.stage ?? 'SENSE') as PipelineStage,
      active: this.active ? stripInternal(this.active) : undefined,
      pendingApproval: pending,
      incidents: this.incidents
        .slice()
        .reverse()
        .map((i) => ({ incident_id: i.incident_id, classification: i.diagnosis?.classification, severity: i.severity, status: i.status, disposition: i.disposition, created_t: i.created_t })),
      lastIncident: this.incidents.length ? stripInternal(this.incidents[this.incidents.length - 1]) : undefined,
      commands: this.commands.slice(-6).reverse(),
      audit: this.audit.tail(80).reverse(),
      auditTotal: this.audit.total,
      learning: this.learning.list(),
      perf: {
        tick_p50_ms: round(percentile(this.tickMs, 50), 3),
        tick_p95_ms: round(percentile(this.tickMs, 95), 3),
        twin_p50_ms: round(percentile(this.twin.latencies, 50), 3),
        decision_p50_ms: round(percentile(this.decisionMs, 50), 3),
        last_decision_ms: this.decisionMs.length ? round(this.decisionMs[this.decisionMs.length - 1], 3) : undefined,
        ingest_rejected: this.ingestor.rejected,
        ml_model_samples: this.detector.model.samples,
        heap_mb: typeof process !== 'undefined' ? round(process.memoryUsage().heapUsed / 1e6, 1) : undefined,
      },
      diagnostics,
      metrics: this.metrics,
    };
  }

  incidentById(id: string) {
    return this.incidents.find((i) => i.incident_id === id);
  }
}

function stripInternal(i: Incident): Incident {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { _cmd, ...rest } = i as Incident & { _cmd?: unknown };
  return rest;
}

function stateSeverity(s: AssetState): 'normal' | 'warning' | 'critical' | 'unknown' {
  if (s === 'NORMAL' || s === 'STABILIZED') return 'normal';
  if (s === 'UNKNOWN') return 'unknown';
  if (s === 'WARNING' || s === 'VERIFYING' || s === 'ACTION_EXECUTED' || s === 'ACTION_APPROVED') return 'warning';
  return 'critical';
}

export type EngineSnapshot = ReturnType<AresEngine['snapshot']>;

// Singleton for the Next.js server process (survives dev hot reload).
const g = globalThis as unknown as { __ares?: AresEngine };
export function getEngine(): AresEngine {
  if (!g.__ares) {
    const runtime = getRuntimeConfig();
    // Production physical adapter fails closed: no actuation until real edge secrets are configured.
    const adapter = runtime.assetMode === 'physical' ? new PhysicalArduinoAssetAdapter(runtime.assetId, { sourceId: runtime.sourceId, enforceSecrets: true }) : undefined;
    g.__ares = new AresEngine({ mode: 'ares', seed: 7, auditFile: 'data/audit.jsonl', adapter });
    g.__ares.start();
  }
  return g.__ares;
}
export function resetEngine(): AresEngine {
  g.__ares?.stop();
  g.__ares = undefined;
  return getEngine();
}
