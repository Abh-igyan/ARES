/**
 * Simulated Asset Adapter
 *
 * Wraps the existing SimulatedMotor to implement the AssetAdapter interface.
 * The SimulatedMotor class is unchanged; this adapter translates between
 * the clean interface and the simulator's internal API.
 */

import type { AssetAdapter, AssetConnectionStatus, AssetGroundTruth } from './assetAdapter';
import { SimulatedMotor } from './simulator';
import type { Telemetry } from './types';

export class SimulatedAssetAdapter implements AssetAdapter {
  readonly mode = 'SIMULATION' as const;
  readonly supportsActuation = true;

  constructor(public readonly motor: SimulatedMotor) {}

  // ── Telemetry ───────────────────────────────────────────────────────────
  readTelemetry(t: number): Telemetry {
    return this.motor.telemetry(t);
  }

  // ── Actuator commands ───────────────────────────────────────────────────
  setTargetRpm(rpm: number, _commandId?: string): void {
    this.motor.setSetpoint(rpm);
  }

  enterSafeMode(minRpm: number): void {
    this.motor.setSetpoint(minRpm);
    this.motor.mode = 'SAFE_MODE';
    this.motor.remoteIsolated = true;
  }

  stop(): void {
    this.motor.setSetpoint(0);
  }

  // ── Status / state ──────────────────────────────────────────────────────
  getConnectionStatus(): AssetConnectionStatus {
    return { connected: true, mode: 'SIMULATION', actuation_enabled: true, detail: 'Simulated motor running in-process' };
  }

  getSetpoint(): number {
    return this.motor.state.setpoint;
  }

  getOperatingMode(): 'AUTO' | 'LOCAL' | 'SAFE_MODE' {
    return this.motor.mode;
  }

  setOperatingMode(mode: 'AUTO' | 'LOCAL' | 'SAFE_MODE'): void {
    this.motor.mode = mode;
  }

  isRemoteIsolated(): boolean {
    return this.motor.remoteIsolated;
  }

  setRemoteIsolated(isolated: boolean): void {
    this.motor.remoteIsolated = isolated;
  }

  getWear(): number {
    return this.motor.state.wear;
  }

  getLoad(): number {
    return this.motor.state.load;
  }

  // ── Simulation-only ─────────────────────────────────────────────────────
  step(t: number, dt: number): void {
    this.motor.step(t, dt);
  }

  injectBearingWear(start: number, duration: number, target: number): void {
    this.motor.injectBearingWear(start, duration, target);
  }

  spoofVibration(value: number): void {
    this.motor.spoofVibration(value);
  }

  restore(rpm: number): void {
    this.motor.restore(rpm);
  }

  truth(): AssetGroundTruth {
    return this.motor.truth();
  }
}
