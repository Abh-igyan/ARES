import { z } from 'zod';
import type { AssetAdapter, AssetConnectionStatus } from './assetAdapter';
import { ACTUATOR_COMMAND_TTL_MS, ACTUATOR_QUEUE_MAX, EDGE_SOURCE_ID, PHYSICAL_TELEMETRY_MAX_SKEW_MS } from './config';
import { edgeSecretsConfigured } from './secrets';
import type { Telemetry } from './types';
import { signActuatorCommand, verifyActuatorAck, type ActuatorAck, type ActuatorCommand } from './actuatorProtocol';

const PhysicalPacketSchema = z.object({
  event_id: z.string().min(1).max(80),
  asset_id: z.string().min(1).max(40),
  timestamp: z.string().min(1).max(40),
  sequence_number: z.number().int().nonnegative(),
  rpm: z.number().finite().min(0).max(10000),
  rpm_pulses: z.number().int().nonnegative(),
  vibration_events_per_sec: z.number().finite().nonnegative(),
  source_id: z.string().min(1).max(40),
  data_quality: z.enum(['valid', 'suspect', 'invalid']).default('valid'),
});

const AckSchema = z.object({
  protocol_version: z.literal(1),
  type: z.enum(['ACK', 'NACK']),
  command_id: z.string().min(1).max(80),
  asset_id: z.string().min(1).max(40),
  sequence: z.number().int().nonnegative(),
  status: z.enum(['ACCEPTED', 'REJECTED']),
  target_rpm: z.number().finite().optional(),
  pwm: z.number().finite().optional(),
  reason: z.string().max(80).optional(),
  timestamp: z.string().min(1).max(40),
  signature: z.string().min(1).max(64).optional(),
});

export type PhysicalTelemetryPacket = z.input<typeof PhysicalPacketSchema>;

export interface PhysicalAdapterOptions {
  /** Expected `source_id` on telemetry packets. Defaults to EDGE_SOURCE_ID. */
  sourceId?: string;
  /** Refuse actuation while edge secrets are demo fallbacks. The production engine sets this; unit tests may not. */
  enforceSecrets?: boolean;
  /** Require ACKs to carry a valid bridge HMAC. Defaults to enforceSecrets. */
  requireSignedAcks?: boolean;
  /** Skip the wall-clock skew check on telemetry timestamps (deterministic tests). */
  maxTimestampSkewMs?: number;
  now?: () => number;
}

export type ActuatorCommandState = 'PENDING' | 'ACKED' | 'NACKED' | 'EXPIRED';

export interface QueuedActuatorCommand {
  command: ActuatorCommand;
  state: ActuatorCommandState;
  queued_at: number;
  ack?: ActuatorAck;
}

/**
 * Mailbox for normalized Arduino telemetry and bounded actuator commands.
 * Serial handling belongs in edge_bridge; this adapter never opens a COM port.
 *
 * Trust boundary notes:
 *  - telemetry is accepted only from the configured source id, with a fresh
 *    timestamp and a strictly increasing sequence;
 *  - ACKs must reference a queued command by id AND sequence, must carry a
 *    valid bridge signature (when enforced), and must echo the commanded
 *    target; an ACK is recorded as "accepted by the device", never as
 *    "physically applied";
 *  - the queue expires commands the bridge did not collect in time, so one
 *    dead command can never block a later safe-state command.
 */
export class PhysicalArduinoAssetAdapter implements AssetAdapter {
  readonly mode = 'HARDWARE_IN_THE_LOOP' as const;
  get supportsActuation() {
    return this.getConnectionStatus().actuation_enabled;
  }

  private latest?: Telemetry;
  private lastReceivedAt?: number;
  private remoteIsolated = false;
  private operatingMode: 'AUTO' | 'LOCAL' | 'SAFE_MODE' = 'LOCAL';
  // Start above sequences from an earlier in-memory backend instance. The
  // Arduino protocol uses a signed 32-bit sequence field, so epoch seconds
  // remain compatible with the Uno while avoiding restart collisions.
  private actuatorSequence = Math.floor(Date.now() / 1000);
  private queue: QueuedActuatorCommand[] = [];
  private lastActuatorHeartbeatAt?: number;
  private readonly sourceId: string;
  private readonly enforceSecrets: boolean;
  private readonly requireSignedAcks: boolean;
  private readonly maxSkewMs: number;
  private readonly now: () => number;
  /** Observers for lifecycle events (expiry, rejected input) so the engine can audit them. */
  onEvent?: (event: { kind: 'COMMAND_EXPIRED' | 'ACK_REJECTED' | 'TELEMETRY_REJECTED'; detail: string; command_id?: string }) => void;

  constructor(private readonly assetId: string, options: PhysicalAdapterOptions = {}) {
    this.sourceId = options.sourceId ?? EDGE_SOURCE_ID;
    this.enforceSecrets = options.enforceSecrets ?? false;
    this.requireSignedAcks = options.requireSignedAcks ?? this.enforceSecrets;
    this.maxSkewMs = options.maxTimestampSkewMs ?? PHYSICAL_TELEMETRY_MAX_SKEW_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private reject(kind: 'TELEMETRY_REJECTED' | 'ACK_REJECTED', reason: string, command_id?: string) {
    this.onEvent?.({ kind, detail: reason, command_id });
    return { ok: false as const, reason };
  }

  acceptTelemetry(raw: unknown, t: number) {
    const parsed = PhysicalPacketSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return this.reject('TELEMETRY_REJECTED', `schema: ${issue.path.join('.') || 'root'} ${issue.message}`);
    }
    const packet = parsed.data;
    if (packet.asset_id !== this.assetId) return this.reject('TELEMETRY_REJECTED', `asset_id ${packet.asset_id} does not match ${this.assetId}`);
    if (packet.source_id !== this.sourceId) return this.reject('TELEMETRY_REJECTED', `source_id ${packet.source_id} is not the registered edge source ${this.sourceId}`);
    if (packet.data_quality === 'invalid') return this.reject('TELEMETRY_REJECTED', 'edge bridge marked the packet invalid');
    const ts = Date.parse(packet.timestamp);
    if (!Number.isFinite(ts)) return this.reject('TELEMETRY_REJECTED', 'timestamp is not ISO-8601');
    if (this.maxSkewMs > 0 && Math.abs(this.now() - ts) > this.maxSkewMs) {
      return this.reject('TELEMETRY_REJECTED', `timestamp skew ${Math.round(Math.abs(this.now() - ts))} ms exceeds ${this.maxSkewMs} ms (stale or replayed)`);
    }
    if (this.latest && packet.sequence_number <= this.latest.sequence_number) {
      return this.reject('TELEMETRY_REJECTED', `replayed or out-of-order sequence ${packet.sequence_number} <= ${this.latest.sequence_number}`);
    }

    this.latest = {
      event_id: packet.event_id,
      asset_id: packet.asset_id,
      timestamp: packet.timestamp,
      t,
      sequence_number: packet.sequence_number,
      rpm: packet.rpm,
      temperature: null,
      vibration: null,
      current: null,
      load: null,
      operating_mode: this.operatingMode,
      source_id: packet.source_id,
      data_quality: packet.data_quality,
      telemetry_profile: 'arduino_ir_sw420',
      rpm_pulses: packet.rpm_pulses,
      vibration_events_per_sec: packet.vibration_events_per_sec,
      unavailable_measurements: ['temperature', 'vibration', 'current', 'load'],
    };
    this.lastReceivedAt = this.now();
    return { ok: true as const, sequence_number: packet.sequence_number };
  }

  readTelemetry(_t: number) {
    return this.latest;
  }

  private enqueue(command: ActuatorCommand['command'], rpm: number, commandId: string) {
    const nowMs = this.now();
    const unsigned = {
      protocol_version: 1 as const,
      command,
      command_id: commandId,
      asset_id: this.assetId,
      sequence: ++this.actuatorSequence,
      target_rpm: rpm,
      issued_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + ACTUATOR_COMMAND_TTL_MS).toISOString(),
      watchdog_ms: 3000,
    };
    this.queue.push({ command: { ...unsigned, signature: signActuatorCommand(unsigned) }, state: 'PENDING', queued_at: nowMs });
    this.prune();
  }

  setTargetRpm(rpm: number, commandId = `ACT-${this.now()}-${this.actuatorSequence + 1}`): void {
    this.enqueue('SET_RPM', rpm, commandId);
  }

  /** Safe state is a SAFE_STATE(0) command: the one message allowed to leave the envelope, in the stopping direction only. */
  enterSafeMode(_minRpm: number, commandId = `SAFE-${this.now()}-${this.actuatorSequence + 1}`): void {
    this.enqueue('SAFE_STATE', 0, commandId);
    this.operatingMode = 'SAFE_MODE';
    this.remoteIsolated = true;
  }

  stop(commandId = `STOP-${this.now()}-${this.actuatorSequence + 1}`): void {
    this.enqueue('SAFE_STATE', 0, commandId);
  }

  /** Expire uncollected commands and drop settled ones beyond the cap. */
  private prune() {
    const nowMs = this.now();
    for (const item of this.queue) {
      if (item.state === 'PENDING' && Date.parse(item.command.expires_at) < nowMs) {
        item.state = 'EXPIRED';
        this.onEvent?.({ kind: 'COMMAND_EXPIRED', detail: `${item.command.command} ${item.command.target_rpm} rpm expired before the bridge collected it`, command_id: item.command.command_id });
      }
    }
    while (this.queue.length > ACTUATOR_QUEUE_MAX) {
      const idx = this.queue.findIndex((item) => item.state !== 'PENDING');
      if (idx === -1) break;
      this.queue.splice(idx, 1);
    }
  }

  nextActuatorCommand(): ActuatorCommand | undefined {
    this.prune();
    return this.queue.find((item) => item.state === 'PENDING')?.command;
  }

  queuedCommands(): readonly QueuedActuatorCommand[] {
    this.prune();
    return this.queue;
  }

  commandState(commandId: string): ActuatorCommandState | undefined {
    return this.queue.find((item) => item.command.command_id === commandId)?.state;
  }

  acceptActuatorAck(raw: unknown): { ok: true; ack: ActuatorAck; command: ActuatorCommand } | { ok: false; reason: string } {
    const parsed = AckSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return this.reject('ACK_REJECTED', `schema: ${issue.path.join('.') || 'root'} ${issue.message}`);
    }
    const ack = parsed.data as ActuatorAck;
    if (ack.asset_id !== this.assetId) return this.reject('ACK_REJECTED', `asset_id ${ack.asset_id} does not match ${this.assetId}`, ack.command_id);
    if (this.requireSignedAcks && !verifyActuatorAck(ack)) return this.reject('ACK_REJECTED', 'ACK signature missing or invalid (not from the registered edge bridge)', ack.command_id);
    if ((ack.type === 'ACK') !== (ack.status === 'ACCEPTED')) return this.reject('ACK_REJECTED', `inconsistent ACK: type ${ack.type} with status ${ack.status}`, ack.command_id);
    const item = this.queue.find((entry) => entry.command.command_id === ack.command_id && entry.command.sequence === ack.sequence);
    if (!item) return this.reject('ACK_REJECTED', 'unknown actuator command or sequence', ack.command_id);
    // A NACK against an already-ACKed command is the bridge reporting a lost lease (device reset, watchdog,
    // sensor loss). That is legitimate state; a second ACK or a NACK on a settled command is not.
    const leaseLost = item.state === 'ACKED' && ack.type === 'NACK';
    if (item.state !== 'PENDING' && !leaseLost) return this.reject('ACK_REJECTED', `duplicate or late ACK: command already ${item.state}`, ack.command_id);
    if (ack.type === 'ACK' && ack.target_rpm !== undefined && ack.target_rpm !== item.command.target_rpm) {
      return this.reject('ACK_REJECTED', `ACK target ${ack.target_rpm} rpm does not match commanded ${item.command.target_rpm} rpm`, ack.command_id);
    }
    item.state = ack.type === 'ACK' ? 'ACKED' : 'NACKED';
    item.ack = ack;
    return { ok: true as const, ack, command: item.command };
  }

  markActuatorBridgeHeartbeat() {
    this.lastActuatorHeartbeatAt = this.now();
  }

  getConnectionStatus(): AssetConnectionStatus {
    const nowMs = this.now();
    const age = this.lastReceivedAt === undefined ? undefined : nowMs - this.lastReceivedAt;
    const connected = age !== undefined && age <= 3000;
    const bridgeFresh = this.lastActuatorHeartbeatAt !== undefined && nowMs - this.lastActuatorHeartbeatAt <= 3000;
    const secretsOk = !this.enforceSecrets || edgeSecretsConfigured();
    const actuatorReady = connected && bridgeFresh && secretsOk;
    const detail = !secretsOk
      ? 'Actuation disabled: ARES_EDGE_SIGNING_KEY and ARES_EDGE_API_TOKEN must be configured in physical mode'
      : connected
      ? bridgeFresh
        ? 'Arduino edge bridge telemetry and actuator bridge are fresh'
        : 'Telemetry fresh; actuator bridge heartbeat missing, dispatch disabled'
      : this.latest
      ? 'Arduino edge bridge telemetry is stale; actuator dispatch disabled'
      : 'Awaiting Arduino edge bridge telemetry';
    return { connected, mode: this.mode, actuation_enabled: actuatorReady, latency_ms: age, detail };
  }

  getSetpoint(): number {
    return this.latest?.rpm ?? 0;
  }

  getOperatingMode() {
    return this.operatingMode;
  }

  setOperatingMode(mode: 'AUTO' | 'LOCAL' | 'SAFE_MODE') {
    this.operatingMode = mode;
  }

  isRemoteIsolated() {
    return this.remoteIsolated;
  }

  setRemoteIsolated(isolated: boolean) {
    this.remoteIsolated = isolated;
  }

  getWear() {
    return 0;
  }

  getLoad() {
    return 0;
  }
}
