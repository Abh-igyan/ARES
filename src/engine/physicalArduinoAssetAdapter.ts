import { z } from 'zod';
import type { AssetAdapter, AssetConnectionStatus } from './assetAdapter';
import type { Telemetry } from './types';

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
 * Read-only mailbox for normalized Arduino telemetry.
 * Serial handling belongs in edge_bridge; this adapter only exposes the latest
 * accepted packet to the ARES engine and deliberately does not control hardware.
 */
export class PhysicalArduinoAssetAdapter implements AssetAdapter {
  readonly mode = 'HARDWARE_IN_THE_LOOP' as const;
  readonly supportsActuation = false;

  private latest?: Telemetry;
  private lastReceivedAt?: number;
  private remoteIsolated = false;
  private operatingMode: 'AUTO' | 'LOCAL' | 'SAFE_MODE' = 'LOCAL';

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

  setTargetRpm(_rpm: number): void {
    throw new Error('Physical Arduino adapter is read-only; remote motor control is disabled');
  }

  enterSafeMode(_minRpm: number): void {
    throw new Error('Physical Arduino adapter is read-only; remote motor control is disabled');
  }

  stop(): void {
    throw new Error('Physical Arduino adapter is read-only; remote motor control is disabled');
  }

  getConnectionStatus(): AssetConnectionStatus {
    const age = this.lastReceivedAt === undefined ? undefined : Date.now() - this.lastReceivedAt;
    const connected = age !== undefined && age <= 3000;
    return {
      connected,
      mode: this.mode,
      actuation_enabled: false,
      latency_ms: age,
      detail: connected ? 'Arduino edge bridge telemetry is fresh' : this.latest ? 'Arduino edge bridge telemetry is stale' : 'Awaiting Arduino edge bridge telemetry',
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
