import { ASSET_ID, AUTHORIZED_SOURCES } from '../engine/config';
import { createSignedControlIntent, type ControlIntent } from './protocol';

/**
 * Attack modes used by the cyber-attack demo. Each one produces the exact wire
 * message a specific class of attacker would send; ARES must reject all of them
 * before anything reaches the actuator.
 */
export type CompromiseMode =
  | 'none'
  | 'unsafe' // authorized source asks for an over-envelope speed
  | 'tampered_signature' // target rewritten after signing (MITM)
  | 'tampered_channel' // channel flipped to "local" after signing to dodge remote isolation
  | 'unauthorized_source' // valid key, unknown source identity
  | 'replay' // resend the previously accepted intent verbatim
  | 'stale' // correctly signed but 30 s old
  | 'wrong_asset' // correctly signed for a different asset
  | 'malformed'; // schema-breaking payload

export interface ScadaSimulatorOptions {
  assetId?: string;
  sourceId?: string;
  startSequence?: number;
  targetRpm?: number;
  compromised?: CompromiseMode;
}

/**
 * Small external-control-source model. It only creates signed intents; it has
 * no access to ARES policy, twin, executor, or actuator APIs.
 */
export class ScadaSimulator {
  private sequence: number;
  private counter = 0;
  private last?: ControlIntent;
  readonly assetId: string;
  readonly sourceId: string;
  readonly targetRpm: number;
  readonly compromised: CompromiseMode;

  constructor(options: ScadaSimulatorOptions = {}) {
    this.assetId = options.assetId ?? ASSET_ID;
    this.sourceId = options.sourceId ?? AUTHORIZED_SOURCES.find((source) => source.startsWith('scada_')) ?? 'scada_plc_simulator';
    this.sequence = options.startSequence ?? 1_000;
    this.targetRpm = options.targetRpm ?? 1_200;
    this.compromised = options.compromised ?? 'none';
  }

  nextIntent(targetRpm = this.targetRpm, mode: CompromiseMode = this.compromised): ControlIntent {
    if (mode === 'replay' && this.last) return { ...this.last };
    this.sequence += 1;
    this.counter += 1;
    const base = {
      intent_id: `SCADA-${String(this.counter).padStart(4, '0')}`,
      asset_id: mode === 'wrong_asset' ? 'MOTOR-99' : this.assetId,
      intent_type: 'SET_RPM' as const,
      target_rpm: mode === 'unsafe' ? Math.max(targetRpm, 2_500) : targetRpm,
      source: mode === 'unauthorized_source' ? 'rogue_engineering_laptop' : this.sourceId,
      channel: 'remote' as const,
      sequence: this.sequence,
      timestamp: mode === 'stale' ? new Date(Date.now() - 30_000).toISOString() : new Date().toISOString(),
    };
    const intent = createSignedControlIntent(base);
    if (mode === 'tampered_signature') return { ...intent, target_rpm: 3_000 };
    if (mode === 'tampered_channel') return { ...intent, channel: 'local' };
    if (mode === 'malformed') return { ...intent, target_rpm: Number.NaN, sequence: Number.NaN };
    if (mode === 'none') this.last = intent;
    return intent;
  }
}
