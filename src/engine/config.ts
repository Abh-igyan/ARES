import type { ActionType, Risk } from './types';

// Configuration-driven thresholds and policies (PRD 21.5).
export const ASSET_ID = process.env.ASSET_ID?.trim() || 'MOTOR-01';
export const TICK_S = 0.25;

export const ENVELOPE = {
  rpm_min: 300,
  rpm_max: 1800,
  rpm_step_max: 500,
  nominal_rpm: 1000,
  temp_warn: 70,
  temp_max: 85,
  temp_margin: 3, // twin keeps steady-state temperature this far under temp_max
  vib_warn: 0.2,
  vib_max: 0.5,
  vib_target: 0.2, // twin search target when reducing speed
  current_warn: 5,
  current_max: 8,
  stale_telemetry_s: 1.5,
  physical_vibration_events_threshold: Number(process.env.PHYSICAL_VIBRATION_EVENTS_THRESHOLD || 100),
  physical_vibration_sustain_s: Number(process.env.PHYSICAL_VIBRATION_SUSTAIN_S || 3),
  physical_recovery_factor: Number(process.env.PHYSICAL_RECOVERY_FACTOR || 0.6),
  physical_recovery_min_rpm: Number(process.env.PHYSICAL_RECOVERY_MIN_RPM || 300),
};

export const DETECTION = {
  warning_score: 0.35,
  anomaly_score: 0.6,
  anomaly_sustain_ticks: 4,
  temp_residual: [3, 12] as const,
  current_residual: [0.25, 0.6] as const,
  ml_distance: [4.5, 9] as const,
};

export const POLICY = {
  rate_limit_actions: 3,
  rate_limit_window_s: 10,
  min_confidence_for_auto: 0.6,
  approval_timeout_s: 60,
  action_ttl_s: 30,
};

export const TWIN = {
  horizon_s: 30,
  step_s: 0.25,
};

export const WORKFLOW = {
  stage_delay_s: 0.75, // pacing so each stage is visible on the dashboard
  verify_window_s: 6,
  cooldown_s: 3,
};

export const ACTION_RISK: Record<ActionType, Risk> = {
  MONITOR: 'low',
  REQUEST_OPERATOR_APPROVAL: 'low',
  ESCALATE: 'low',
  REJECT_COMMAND: 'low',
  REDUCE_RPM: 'medium',
  CLAMP_RPM: 'medium',
  APPLY_COMMAND: 'medium',
  ENTER_SAFE_MODE: 'medium',
  SWITCH_TO_LOCAL_MODE: 'high',
  ISOLATE_REMOTE_CONTROL: 'high',
  STOP_SIMULATED_ASSET: 'high',
};

export const ACTION_ALLOWLIST: ActionType[] = [
  'MONITOR',
  'REQUEST_OPERATOR_APPROVAL',
  'ESCALATE',
  'REJECT_COMMAND',
  'REDUCE_RPM',
  'CLAMP_RPM',
  'APPLY_COMMAND',
  'ENTER_SAFE_MODE',
  'ISOLATE_REMOTE_CONTROL',
  'SWITCH_TO_LOCAL_MODE',
  'STOP_SIMULATED_ASSET',
];

// Actions that change the physical actuator.
export const ACTUATING: ActionType[] = ['REDUCE_RPM', 'CLAMP_RPM', 'APPLY_COMMAND', 'ENTER_SAFE_MODE', 'STOP_SIMULATED_ASSET'];

export const AUTHORIZED_SOURCES = ['operator_console', 'local_hmi', 'scada_plc_simulator'];
/** Physical telemetry is only accepted from this edge source id. */
export const EDGE_SOURCE_ID = process.env.EDGE_SOURCE_ID?.trim() || 'arduino-edge-01';
/** Accepted clock skew between the edge host timestamp and ARES for physical telemetry. */
export const PHYSICAL_TELEMETRY_MAX_SKEW_MS = Number(process.env.PHYSICAL_TELEMETRY_MAX_SKEW_MS || 5000);
/** Actuator command lifetime before the bridge must have collected it. */
export const ACTUATOR_COMMAND_TTL_MS = 3000;
export const ACTUATOR_QUEUE_MAX = 20;
