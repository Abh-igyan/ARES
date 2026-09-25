/**
 * ESP32 Asset Adapter — STUB
 *
 * ┌─────────────────────────────────────────────────────────────────────┐
 * │  THIS IS A PLACEHOLDER. It does NOT connect to real hardware.      │
 * │  It documents the expected interface for future integration.       │
 * └─────────────────────────────────────────────────────────────────────┘
 *
 * When a physical ESP32-controlled motor is available, implement this class
 * to bridge between the ARES decision engine and the hardware.
 *
 * Expected communication pattern:
 *   ARES Engine ──HTTP/MQTT──▶ ESP32 Gateway ──▶ VFD/Motor
 *   ARES Engine ◀──HTTP/MQTT── ESP32 Gateway ◀── Sensors
 *
 * Command format (JSON over HTTP POST or MQTT topic `ares/motor/command`):
 *   { "command": "SET_RPM", "target_rpm": 700, "command_id": "ACT-042", "timestamp": "..." }
 *   { "command": "SAFE_MODE", "min_rpm": 300, "command_id": "ACT-043", "timestamp": "..." }
 *   { "command": "STOP", "command_id": "ACT-044", "timestamp": "..." }
 *
 * Telemetry format (JSON over HTTP GET or MQTT topic `ares/motor/telemetry`):
 *   { "rpm": 1002, "temperature": 42.3, "vibration": 0.12, "current": 2.8,
 *     "load": 0.55, "operating_mode": "AUTO", "sequence": 1234, "timestamp": "..." }
 *
 * No MQTT infrastructure is added here — it would be introduced only when
 * the physical ESP32 is ready for integration.
 */

import type { AssetAdapter, AssetConnectionStatus, AssetGroundTruth } from './assetAdapter';
import type { Telemetry } from './types';

/**
 * Future ESP32 hardware adapter.
 *
 * To implement:
 *   1. Replace the stub methods below with real HTTP/MQTT calls
 *   2. Handle connection lifecycle (connect, reconnect, timeout)
 *   3. Buffer telemetry with sequence checking
 *   4. Map ESP32 responses to the Telemetry type
 *   5. Pass the adapter to AresEngine instead of SimulatedAssetAdapter
 *
 * The ARES decision pipeline, policy engine, twin, and executor
 * require NO changes — they only interact through AssetAdapter.
 */
export class Esp32AssetAdapter implements AssetAdapter {
  readonly mode = 'HARDWARE_IN_THE_LOOP' as const;
  readonly supportsActuation = true;

  constructor(
    private _config: {
      /** ESP32 gateway base URL, e.g. 'http://192.168.1.42:8080' */
      endpoint: string;
      /** Polling interval for telemetry in ms */
      pollIntervalMs?: number;
      /** Command timeout in ms */
      timeoutMs?: number;
    },
  ) {
    // Future: establish connection, start telemetry polling
    void _config;
    throw new Error(
      'Esp32AssetAdapter is a stub for future hardware integration. ' +
        'It cannot be instantiated until the ESP32 gateway is available. ' +
        'Use SimulatedAssetAdapter for the current simulation mode.',
    );
  }

  readTelemetry(_t: number): Telemetry {
    // Future: GET {endpoint}/telemetry or read from MQTT buffer
    throw new Error('Not implemented: ESP32 stub');
  }

  setTargetRpm(_rpm: number): void {
    // Future: POST {endpoint}/command { command: 'SET_RPM', target_rpm }
    throw new Error('Not implemented: ESP32 stub');
  }

  enterSafeMode(_minRpm: number): void {
    // Future: POST {endpoint}/command { command: 'SAFE_MODE', min_rpm }
    throw new Error('Not implemented: ESP32 stub');
  }

  stop(): void {
    // Future: POST {endpoint}/command { command: 'STOP' }
    throw new Error('Not implemented: ESP32 stub');
  }

  getConnectionStatus(): AssetConnectionStatus {
    return { connected: false, mode: 'HARDWARE_IN_THE_LOOP', actuation_enabled: true, detail: 'ESP32 adapter not yet implemented' };
  }

  getSetpoint(): number {
    throw new Error('Not implemented: ESP32 stub');
  }

  getOperatingMode(): 'AUTO' | 'LOCAL' | 'SAFE_MODE' {
    throw new Error('Not implemented: ESP32 stub');
  }

  setOperatingMode(_mode: 'AUTO' | 'LOCAL' | 'SAFE_MODE'): void {
    throw new Error('Not implemented: ESP32 stub');
  }

  isRemoteIsolated(): boolean {
    throw new Error('Not implemented: ESP32 stub');
  }

  setRemoteIsolated(_isolated: boolean): void {
    throw new Error('Not implemented: ESP32 stub');
  }

  getWear(): number {
    // Physical adapter would estimate from sensor fusion
    throw new Error('Not implemented: ESP32 stub');
  }

  getLoad(): number {
    throw new Error('Not implemented: ESP32 stub');
  }

  // Simulation-only methods are NOT implemented on a physical adapter
  // step, injectBearingWear, spoofVibration, restore, truth → undefined (not present)

  truth(): AssetGroundTruth {
    // Physical assets cannot expose hidden ground truth
    throw new Error('Ground truth is not available from a physical asset');
  }
}
