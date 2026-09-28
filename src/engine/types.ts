// ARES core types. Mirrors PRD sections 9 and 17.

export type AssetState =
  | 'NORMAL'
  | 'WARNING'
  | 'ANOMALY_DETECTED'
  | 'DIAGNOSING'
  | 'AWAITING_VALIDATION'
  | 'AWAITING_APPROVAL'
  | 'ACTION_APPROVED'
  | 'ACTION_REJECTED'
  | 'ACTION_EXECUTED'
  | 'VERIFYING'
  | 'STABILIZED'
  | 'ESCALATED'
  | 'SAFE_MODE'
  | 'UNKNOWN';

export type Classification =
  | 'NORMAL_VARIATION'
  | 'MECHANICAL_ANOMALY'
  | 'THERMAL_ANOMALY'
  | 'SENSOR_ANOMALY'
  | 'COMMAND_TAMPERING'
  | 'TELEMETRY_TAMPERING'
  | 'REPLAY_OR_STALE_DATA'
  | 'UNAUTHORIZED_COMMAND'
  | 'UNSAFE_SETPOINT_REQUEST'
  | 'COMBINED_PHYSICAL_CYBER_EVENT'
  | 'UNKNOWN';

export type ActionType =
  | 'MONITOR'
  | 'REQUEST_OPERATOR_APPROVAL'
  | 'REDUCE_RPM'
  | 'CLAMP_RPM'
  | 'APPLY_COMMAND'
  | 'ENTER_SAFE_MODE'
  | 'REJECT_COMMAND'
  | 'ISOLATE_REMOTE_CONTROL'
  | 'SWITCH_TO_LOCAL_MODE'
  | 'STOP_SIMULATED_ASSET'
  | 'ESCALATE';

export type Risk = 'low' | 'medium' | 'high';

export type PolicyEffect =
  | 'ALLOW'
  | 'ALLOW_WITH_CONSTRAINTS'
  | 'REQUIRE_OPERATOR_APPROVAL'
  | 'DEFER'
  | 'ESCALATE'
  | 'ENTER_SAFE_MODE'
  | 'REJECT';

export type TwinResult = 'SAFE' | 'SAFE_WITH_CONSTRAINTS' | 'UNSAFE' | 'UNPREDICTABLE' | 'INSUFFICIENT_DATA';

export type VerificationOutcome =
  | 'STABILIZED'
  | 'PARTIALLY_STABILIZED'
  | 'NO_IMPROVEMENT'
  | 'WORSENED'
  | 'EXECUTION_FAILED'
  | 'INSUFFICIENT_DATA';

export type PipelineStage = 'SENSE' | 'REASON' | 'VALIDATE' | 'APPROVE' | 'ACT' | 'VERIFY' | 'LEARN';

export type EngineMode = 'ares' | 'alert_only' | 'rules_only';

export type TelemetryProfile = 'simulated_motor' | 'arduino_ir_sw420';

export interface Telemetry {
  event_id: string;
  asset_id: string;
  timestamp: string;
  t: number; // simulation seconds
  sequence_number: number;
  rpm: number;
  temperature: number | null;
  vibration: number | null;
  current: number | null;
  load: number | null;
  operating_mode: 'AUTO' | 'LOCAL' | 'SAFE_MODE';
  source_id: string;
  data_quality: 'valid' | 'suspect' | 'invalid';
  /** Identifies which measurements are physically available. */
  telemetry_profile: TelemetryProfile;
  /** Raw one-second count from the Arduino IR sensor. */
  rpm_pulses?: number;
  /** Raw qualitative SW-420 transition count per second. Not acceleration or RMS. */
  vibration_events_per_sec?: number;
  unavailable_measurements?: ('temperature' | 'vibration' | 'current' | 'load')[];
}

export interface Command {
  command_id: string;
  asset_id: string;
  target_rpm: number;
  source: string;
  channel: 'remote' | 'local';
  signature: string;
  sequence: number;
  t: number;
  timestamp?: string;
  intent_type?: 'SET_RPM';
  key_id?: string;
}

export type EnforcementDecision = 'ALLOW' | 'REJECT' | 'CONSTRAIN' | 'SAFE_STATE' | 'PENDING_APPROVAL';

export interface CommandRecord {
  command: Command;
  issued?: { target_rpm: number; source: string }; // what the operator console journaled
  trust: TrustAssessment;
  /**
   * DISPATCHED = queued for the edge bridge; ACKED = the Arduino accepted the
   * command (not proof the motor reached the target); APPLIED = telemetry
   * verification confirmed the physical outcome; EXPIRED = never collected by
   * the bridge before expires_at.
   */
  status: 'PENDING' | 'DISPATCHED' | 'ACKED' | 'APPLIED' | 'REJECTED' | 'QUARANTINED' | 'CLAMPED' | 'EXPIRED';
  applied_rpm?: number;
  ack?: { type: 'ACK' | 'NACK'; status: string; reason?: string; target_rpm?: number; at: string };
  operator?: string;
  ground_truth_unsafe: boolean;
  enforcement_decision?: EnforcementDecision;
  verification?: Verification;
}

export interface TrustAssessment {
  trusted: boolean;
  score: number; // 0..1
  flags: string[];
  checks: { name: string; passed: boolean; detail: string }[];
}

export interface DetectionResult {
  score: number;
  rule_score: number;
  ml_score: number;
  level: 'normal' | 'warning' | 'anomaly';
  signals: { name: string; score: number; detail: string }[];
  residuals: { temperature: number; current: number };
  sensor_conflict: boolean;
  wear_estimate: number;
}

export interface Diagnosis {
  diagnosis_id: string;
  classification: Classification;
  confidence: number; // heuristic, not a calibrated probability
  uncertainty: 'low' | 'medium' | 'high';
  evidence: string[];
  alternatives: { classification: Classification; note: string }[];
  conflicting_evidence: boolean;
}

export interface CandidateAction {
  action_id: string;
  action_type: ActionType;
  asset_id: string;
  incident_id: string;
  parameters: { target_rpm?: number; command_id?: string };
  expected_effect: string;
  risk_level: Risk;
  expires_at: number; // sim seconds
  source: 'rule_engine' | 'twin_search' | 'cyber_response' | 'learned_memory' | 'operator';
  reason: string;
}

export interface TwinPoint {
  t: number;
  rpm: number;
  temperature: number;
  vibration: number;
  current: number;
}

export interface TwinValidation {
  validation_id: string;
  action_id: string;
  result: TwinResult;
  horizon_s: number;
  predicted_trajectory: TwinPoint[];
  predicted_final: TwinPoint;
  steady_state_temperature: number;
  constraint_results: { name: string; passed: boolean; detail: string }[];
  risk_score: number;
  explanation: string;
  latency_ms: number;
}

export interface PolicyDecision {
  decision_id: string;
  action_id: string;
  decision: PolicyEffect;
  reasons: string[];
  fired_policies: string[];
  constraints?: { max_rpm?: number };
  requires_operator_approval: boolean;
}

export interface EvaluatedCandidate {
  action: CandidateAction;
  twin?: TwinValidation;
  policy: PolicyDecision;
  execution?: { status: 'EXECUTED' | 'QUEUED' | 'FAILED' | 'SKIPPED'; detail: string; t: number };
  operator?: { decision: 'approved' | 'rejected' | 'expired'; t: number };
}

export interface Verification {
  verification_id: string;
  outcome: VerificationOutcome;
  window_s: number;
  pre_score: number;
  post_score: number;
  details: string[];
  twin_error?: { rpm: number; temperature: number; vibration: number };
}

export interface TimelineEntry {
  stage: string;
  t: number;
  timestamp: string;
  result: string;
}

export interface Incident {
  incident_id: string;
  asset_id: string;
  created_t: number;
  created_at: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  trigger_type: 'PHYSICAL' | 'CYBER' | 'CYBER_PHYSICAL' | 'COMMAND_SAFETY';
  status: 'OPEN' | 'AWAITING_APPROVAL' | 'VERIFYING' | 'CLOSED';
  disposition?: string;
  detection?: DetectionResult;
  command?: CommandRecord;
  diagnosis?: Diagnosis;
  candidates: EvaluatedCandidate[];
  verification?: Verification;
  timeline: TimelineEntry[];
  stage: PipelineStage;
  phase: 'DIAGNOSE' | 'PLAN' | 'VALIDATE' | 'APPROVE' | 'EXECUTE' | 'AWAIT' | 'VERIFY' | 'LEARN' | 'DONE';
  next_at: number;
  verify_until?: number;
  decision_latency_ms?: number;
  explanation?: { text: string; source: 'llm' | 'template' };
}

export interface AuditEvent {
  event_id: string;
  t: number;
  /** Wall-clock time the record was written. */
  timestamp: string;
  /** Engine simulation clock mapped onto wall time (kept for scenario replays). */
  sim_timestamp: string;
  incident_id?: string;
  asset_id: string;
  stage: string;
  summary: string;
  data?: unknown;
  prev_hash: string;
  hash: string;
  chain_id: string;
}

export type SecurityEventKind =
  | 'INTENT_REJECTED'
  | 'TELEMETRY_REJECTED'
  | 'ACK_REJECTED'
  | 'UNAUTHENTICATED_REQUEST'
  | 'COMMAND_EXPIRED'
  | 'BRIDGE_NACK'
  | 'DEMO_KEY_IN_USE'
  | 'ENGINE_FAULT'
  | 'SAFE_STATE_UNCONFIRMED';

export interface SecurityEvent {
  kind: SecurityEventKind;
  t: number;
  timestamp: string;
  summary: string;
  /** Which check failed, when known (e.g. message_integrity, bearer_token). */
  failed_check?: string;
  audit_event_id?: string;
  /** What happened at the actuator as a result. Always 'none' for rejected input. */
  actuator_outcome: 'none' | 'safe_state_requested' | 'command_dropped';
}

export interface LearningEntry {
  classification: Classification;
  action_type: ActionType;
  successes: number;
  failures: number;
  last_outcome: VerificationOutcome;
}
