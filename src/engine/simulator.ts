import { ASSET_ID } from './config';
import { currentOf, equilibrium, stepPhysics, vibrationOf, type PhysicsState } from './physics';
import type { Telemetry } from './types';
import { gaussian } from './util';

interface WearRamp {
  start: number;
  duration: number;
  target: number;
}

/** The "real" asset. ARES never reads its hidden state directly, only telemetry. */
export class SimulatedMotor {
  state: PhysicsState;
  mode: Telemetry['operating_mode'] = 'AUTO';
  remoteIsolated = false;
  private wearRamp?: WearRamp;
  private vibrationSpoof?: { value: number };
  private seq = 1000;

  constructor(private rng: () => number, private wallStartMs: number, rpm = 1000) {
    this.state = equilibrium(rpm);
  }

  injectBearingWear(start: number, duration: number, target: number) {
    this.wearRamp = { start, duration, target };
  }

  spoofVibration(value: number) {
    this.vibrationSpoof = { value };
  }

  /** Maintenance: replace bearing, remove sensor tampering, return to nominal speed. */
  restore(rpm: number) {
    this.wearRamp = undefined;
    this.vibrationSpoof = undefined;
    this.state = equilibrium(rpm);
    this.mode = 'AUTO';
    this.remoteIsolated = false;
  }

  step(t: number, dt: number) {
    if (this.wearRamp) {
      const { start, duration, target } = this.wearRamp;
      const p = Math.max(0, Math.min(1, (t - start) / duration));
      this.state.wear = Math.max(this.state.wear, target * p);
    }
    this.state.load = 0.55 + 0.01 * gaussian(this.rng);
    this.state = stepPhysics(this.state, dt);
  }

  /** Bounded actuator interface: the only way anything changes speed. */
  setSetpoint(rpm: number) {
    this.state.setpoint = Math.max(0, Math.min(3500, rpm)); // hardware VFD limit, not a safety limit
  }

  truth() {
    const s = this.state;
    return {
      rpm: s.rpm,
      temperature: s.temperature,
      vibration: vibrationOf(s.rpm, s.wear),
      current: currentOf(s.rpm, s.load, s.wear),
      wear: s.wear,
    };
  }

  telemetry(t: number): Telemetry {
    const tr = this.truth();
    const n = () => gaussian(this.rng);
    const vibration = this.vibrationSpoof ? this.vibrationSpoof.value + 0.006 * n() : tr.vibration + 0.006 * n();
    this.seq += 1;
    return {
      event_id: `TEL-${this.seq}`,
      asset_id: ASSET_ID,
      timestamp: new Date(this.wallStartMs + t * 1000).toISOString(),
      t,
      sequence_number: this.seq,
      rpm: tr.rpm + 2 * n(),
      temperature: tr.temperature + 0.15 * n(),
      vibration: Math.max(0, vibration),
      current: tr.current + 0.02 * n(),
      load: this.state.load,
      operating_mode: this.mode,
      source_id: 'sensor-gateway-01',
      data_quality: 'valid',
      telemetry_profile: 'simulated_motor',
    };
  }
}
