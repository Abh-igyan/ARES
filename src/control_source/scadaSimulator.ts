import { ASSET_ID, AUTHORIZED_SOURCES } from '../engine/config';
import { createSignedControlIntent, type ControlIntent } from './protocol';

export interface ScadaSimulatorOptions {
  assetId?: string;
  sourceId?: string;
  startSequence?: number;
  targetRpm?: number;
  compromised?: 'none' | 'unsafe' | 'tampered_signature';
}

/**
 * Small external-control-source model. It only creates signed intents; it has
 * no access to ARES policy, twin, executor, or actuator APIs.
 */
export class ScadaSimulator {
  private sequence: number;
  private counter = 0;
  readonly assetId: string;
  readonly sourceId: string;
  readonly targetRpm: number;
  readonly compromised: ScadaSimulatorOptions['compromised'];

  constructor(options: ScadaSimulatorOptions = {}) {
    this.assetId = options.assetId ?? ASSET_ID;
    this.sourceId = options.sourceId ?? AUTHORIZED_SOURCES.find((source) => source.startsWith('scada_')) ?? 'scada_plc_simulator';
    this.sequence = options.startSequence ?? 1_000;
    this.targetRpm = options.targetRpm ?? 1_200;
    this.compromised = options.compromised ?? 'none';
  }

  nextIntent(targetRpm = this.targetRpm): ControlIntent {
    this.sequence += 1;
    this.counter += 1;
    const intent = createSignedControlIntent({
      intent_id: `SCADA-${String(this.counter).padStart(4, '0')}`,
      asset_id: this.assetId,
      intent_type: 'SET_RPM',
      target_rpm: this.compromised === 'unsafe' ? Math.max(targetRpm, 2_500) : targetRpm,
      source: this.sourceId,
      channel: 'remote',
      sequence: this.sequence,
      timestamp: new Date().toISOString(),
    });
    if (this.compromised === 'tampered_signature') return { ...intent, target_rpm: 3_000 };
    return intent;
  }
}
