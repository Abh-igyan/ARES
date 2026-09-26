import { z } from 'zod';
import type { AssetAdapter, AssetConnectionStatus } from './assetAdapter';
import type { Telemetry } from './types';
import { signActuatorCommand, type ActuatorAck, type ActuatorCommand } from './actuatorProtocol';

const PhysicalPacketSchema = z.object({
  event_id: z.string().min(1),
  asset_id: z.string().min(1),
  timestamp: z.string().min(1),
  sequence_number: z.number().int().nonnegative(),
  rpm: z.number().finite().min(0).max(10000),
  rpm_pulses: z.number().int().nonnegative(),
  vibration_events_per_sec: z.number().finite().nonnegative(),
  source_id: z.string().min(1),
  data_quality: z.enum(['valid', 'suspect', 'invalid']).default('valid'),
});

export type PhysicalTelemetryPacket = z.input<typeof PhysicalPacketSchema>;

/**
 * Mailbox for normalized Arduino telemetry and bounded actuator commands.
 * Serial handling belongs in edge_bridge; this adapter never opens a COM port.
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
  private actuatorSequence = 0;
  private pendingCommands: ActuatorCommand[] = [];
  private acknowledged = new Map<string, ActuatorAck>();
  private lastActuatorHeartbeatAt?: number;

  constructor(private readonly assetId: string) {}

  acceptTelemetry(raw: unknown, t: number) {
    const parsed = PhysicalPacketSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { ok: false as const, reason: `schema: ${issue.path.join('.') || 'root'} ${issue.message}` };
    }
    const packet = parsed.data;
    if (packet.asset_id !== this.assetId) return { ok: false as const, reason: `asset_id ${packet.asset_id} does not match ${this.assetId}` };
    if (this.latest && packet.sequence_number <= this.latest.sequence_number) {
      return { ok: false as const, reason: `replayed or out-of-order sequence ${packet.sequence_number} <= ${this.latest.sequence_number}` };
    }

    this.latest = {
      event_id: packet.event_id,
      asset_id: packet.asset_id,
      timestamp: packet.timestamp,
      t,
      sequence_number: packet.sequence_number,
      rpm: packet.rpm,
      // The Arduino prototype does not measure these quantities. They remain
      // neutral internal values and are ignored by profile-aware logic.
      temperature: 0,
      vibration: 0,
      current: 0,
      load: 0,
      operating_mode: this.operatingMode,
      source_id: packet.source_id,
      data_quality: packet.data_quality,
      telemetry_profile: 'arduino_ir_sw420',
      rpm_pulses: packet.rpm_pulses,
      vibration_events_per_sec: packet.vibration_events_per_sec,
    };
    this.lastReceivedAt = Date.now();
    return { ok: true as const, sequence_number: packet.sequence_number };
  }

  readTelemetry(_t: number) {
    return this.latest;
  }

  setTargetRpm(rpm: number, commandId = `ACT-${Date.now()}`): void {
    const issuedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 3000).toISOString();
    const unsigned = {
      protocol_version: 1 as const,
      command: 'SET_RPM' as const,
      command_id: commandId,
      asset_id: this.assetId,
      sequence: ++this.actuatorSequence,
      target_rpm: rpm,
      issued_at: issuedAt,
      expires_at: expiresAt,
      watchdog_ms: 3000,
    };
    this.pendingCommands.push({ ...unsigned, signature: signActuatorCommand(unsigned) });
  }

  enterSafeMode(minRpm: number): void {
    this.setTargetRpm(minRpm, `SAFE-${Date.now()}`);
    this.operatingMode = 'SAFE_MODE';
    this.remoteIsolated = true;
  }

  stop(): void {
    this.setTargetRpm(0, `SAFE-${Date.now()}`);
  }

  nextActuatorCommand() {
    return this.pendingCommands.find((item) => !this.acknowledged.has(item.command_id));
  }

  acceptActuatorAck(raw: unknown) {
    const ack = raw as Partial<ActuatorAck>;
    if (ack.protocol_version !== 1 || !ack.command_id || ack.asset_id !== this.assetId || (ack.type !== 'ACK' && ack.type !== 'NACK')) return { ok: false as const, reason: 'invalid actuator ACK' };
    const command = this.pendingCommands.find((item) => item.command_id === ack.command_id && item.sequence === ack.sequence);
    if (!command) return { ok: false as const, reason: 'unknown actuator command or sequence' };
    this.acknowledged.set(command.command_id, ack as ActuatorAck);
    return { ok: true as const, ack: ack as ActuatorAck };
  }

  markActuatorBridgeHeartbeat() {
    this.lastActuatorHeartbeatAt = Date.now();
  }

  getConnectionStatus(): AssetConnectionStatus {
    const age = this.lastReceivedAt === undefined ? undefined : Date.now() - this.lastReceivedAt;
    const connected = age !== undefined && age <= 3000;
    const actuatorReady = connected && this.lastActuatorHeartbeatAt !== undefined && Date.now() - this.lastActuatorHeartbeatAt <= 3000;
    return {
      connected,
      mode: this.mode,
      actuation_enabled: actuatorReady,
      latency_ms: age,
      detail: connected ? 'Arduino edge bridge telemetry and actuator bridge are fresh' : this.latest ? 'Arduino edge bridge telemetry is stale; actuator dispatch disabled' : 'Awaiting Arduino edge bridge telemetry',
    };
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
