/**
 * Asset Adapter Interface
 *
 * Clean abstraction between the ARES decision engine and the physical/simulated asset.
 * The engine and executor interact with the asset ONLY through this interface.
 *
 * To integrate a physical asset (e.g. ESP32-controlled motor):
 *   1. Implement AssetAdapter
 *   2. Pass it to the AresEngine constructor
 *   3. No changes to the decision pipeline, policy engine, or executor are needed
 */

import type { Telemetry } from './types';

/** Operating mode of the asset connection */
export type AssetConnectionMode = 'SIMULATION' | 'HARDWARE_IN_THE_LOOP';

/** Connection status reported by the asset adapter */
export interface AssetConnectionStatus {
  connected: boolean;
  mode: AssetConnectionMode;
  actuation_enabled: boolean;
  /** Round-trip latency to the asset in ms (undefined for simulation) */
  latency_ms?: number;
  detail?: string;
}

/** Ground-truth reading (only available from simulation; physical assets cannot provide this) */
export interface AssetGroundTruth {
  rpm: number;
  temperature: number;
  vibration: number;
  current: number;
  wear: number;
}

/**
 * The contract every asset adapter must fulfil.
 *
 * The ARES engine calls these methods to:
 *   - Read sensor telemetry
 *   - Dispatch bounded actuator commands (setpoint, safe mode, stop)
 *   - Query asset state for policy evaluation
 *
 * Simulation-only methods (step, inject*, spoof*, restore, truth) are optional.
 * A physical adapter leaves them undefined.
 */
export interface AssetAdapter {
  /** Whether this adapter drives a simulation or real hardware */
  readonly mode: AssetConnectionMode;
  /** Whether bounded executor commands may reach the asset. */
  readonly supportsActuation: boolean;

  // ── Telemetry ───────────────────────────────────────────────────────────
  /** Read the latest telemetry packet from the asset */
  readTelemetry(t: number): Telemetry | undefined;

  /** Accept a packet from an external telemetry transport, when supported. */
  acceptTelemetry?(raw: unknown, t: number): { ok: true; sequence_number: number } | { ok: false; reason: string };

  // ── Actuator commands ───────────────────────────────────────────────────
  /** Set the motor speed setpoint (bounded by VFD limits in the adapter) */
  setTargetRpm(rpm: number, commandId?: string): void;

  /** Enter safe mode: reduce to minimum RPM and isolate remote control */
  enterSafeMode(minRpm: number): void;

  /** Emergency stop */
  stop(): void;

  // ── Status / state ──────────────────────────────────────────────────────
  /** Connection health and mode */
  getConnectionStatus(): AssetConnectionStatus;

  /** Current speed setpoint */
  getSetpoint(): number;

  /** Current operating mode */
  getOperatingMode(): 'AUTO' | 'LOCAL' | 'SAFE_MODE';
  setOperatingMode(mode: 'AUTO' | 'LOCAL' | 'SAFE_MODE'): void;

  /** Whether remote commands are currently blocked */
  isRemoteIsolated(): boolean;
  setRemoteIsolated(isolated: boolean): void;

  /** Estimated bearing wear (0 = healthy) — from sensor fusion, not hidden state */
  getWear(): number;

  /** Current mechanical load */
  getLoad(): number;

  // ── Simulation-only (optional) ──────────────────────────────────────────
  /** Advance the simulation by one time step */
  step?(t: number, dt: number): void;

  /** Inject simulated bearing degradation */
  injectBearingWear?(start: number, duration: number, target: number): void;

  /** Inject simulated vibration sensor spoofing */
  spoofVibration?(value: number): void;

  /** Reset asset to healthy nominal state */
  restore?(rpm: number): void;

  /** Read hidden ground-truth state (NEVER used for decisions; only for evaluation metrics) */
  truth?(): AssetGroundTruth;
}
