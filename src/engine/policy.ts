import { ACTION_ALLOWLIST, ACTUATING, ENVELOPE, POLICY } from './config';
import type { CandidateAction, Diagnosis, PolicyDecision, PolicyEffect, TrustAssessment, TwinValidation } from './types';

export interface PolicyInput {
  decisionId: string;
  action: CandidateAction;
  diagnosis?: Diagnosis;
  trust?: TrustAssessment;
  twin?: TwinValidation;
  telemetryAgeS: number;
  remoteIsolated: boolean;
  recentActuationTimes: number[];
  t: number;
  failSafe?: boolean; // safe-state transition triggered by failed verification
}

interface Rule {
  id: string;
  description: string;
  evaluate(i: PolicyInput): { effect: PolicyEffect; reason: string; constraints?: PolicyDecision['constraints'] } | null;
}

const isActuating = (i: PolicyInput) => ACTUATING.includes(i.action.action_type);
const FAIL_SAFE = ['REJECT_COMMAND', 'ENTER_SAFE_MODE', 'MONITOR', 'ESCALATE'];

/** Deterministic, testable policy set (PRD 9.7 example policies). The policy engine is the safety authority. */
export const RULES: Rule[] = [
  {
    id: 'P01_ALLOWLIST',
    description: 'Only allowlisted action types may proceed',
    evaluate: (i) => (ACTION_ALLOWLIST.includes(i.action.action_type) ? null : { effect: 'REJECT', reason: `${i.action.action_type} is not on the action allowlist` }),
  },
  {
    id: 'P02_MAX_RPM',
    description: 'Reject any setpoint above maximum RPM',
    evaluate: (i) => {
      const r = i.action.parameters.target_rpm;
      return isActuating(i) && r !== undefined && r > ENVELOPE.rpm_max
        ? { effect: 'REJECT', reason: `Requested ${r} rpm exceeds operating envelope maximum ${ENVELOPE.rpm_max} rpm` }
        : null;
    },
  },
  {
    id: 'P03_MIN_RPM',
    description: 'Do not reduce RPM below minimum safe operating threshold',
    evaluate: (i) => {
      const r = i.action.parameters.target_rpm;
      return isActuating(i) && r !== undefined && r < ENVELOPE.rpm_min
        ? { effect: 'REJECT', reason: `Requested ${r} rpm is below minimum operating speed ${ENVELOPE.rpm_min} rpm` }
        : null;
    },
  },
  {
    id: 'P04_STALE_TELEMETRY',
    description: 'Do not execute actuating actions on stale telemetry',
    evaluate: (i) =>
      isActuating(i) && i.action.action_type !== 'ENTER_SAFE_MODE' && i.telemetryAgeS > ENVELOPE.stale_telemetry_s
        ? { effect: 'DEFER', reason: `Telemetry is ${i.telemetryAgeS.toFixed(1)} s old` }
        : null,
  },
  {
    id: 'P05_PROVENANCE',
    description: 'Reject commands with invalid provenance or integrity',
    evaluate: (i) =>
      i.action.action_type === 'APPLY_COMMAND' && i.trust && !i.trust.trusted
        ? { effect: 'REJECT', reason: `Command failed trust assessment (score ${i.trust.score}): ${i.trust.flags[0]}` }
        : null,
  },
  {
    id: 'P06_REMOTE_ISOLATED',
    description: 'Remote commands are rejected while remote control is isolated',
    evaluate: (i) =>
      i.action.action_type === 'APPLY_COMMAND' && i.remoteIsolated && i.trust?.checks.some((c) => c.name === 'remote_access' && !c.passed)
        ? { effect: 'REJECT', reason: 'Remote control channel is isolated' }
        : null,
  },
  {
    id: 'P07_RATE_LIMIT',
    description: 'Do not execute repeated actuating actions beyond the rate limit',
    evaluate: (i) => {
      if (!isActuating(i) || FAIL_SAFE.includes(i.action.action_type)) return null;
      const n = i.recentActuationTimes.filter((x) => i.t - x <= POLICY.rate_limit_window_s).length;
      return n >= POLICY.rate_limit_actions ? { effect: 'DEFER', reason: `${n} actuations in the last ${POLICY.rate_limit_window_s} s (limit ${POLICY.rate_limit_actions})` } : null;
    },
  },
  {
    id: 'P08_HIGH_RISK_APPROVAL',
    description: 'High-risk actions require operator approval',
    evaluate: (i) => (i.action.risk_level === 'high' ? { effect: 'REQUIRE_OPERATOR_APPROVAL', reason: `${i.action.action_type} is classified high risk` } : null),
  },
  {
    id: 'P09_TWIN_VALIDATION',
    description: 'Twin-predicted instability rejects; unpredictable outcomes need approval',
    evaluate: (i) => {
      if (!isActuating(i)) return null;
      if (!i.twin) return { effect: 'DEFER', reason: 'Actuating action has no twin validation' };
      switch (i.twin.result) {
        case 'UNSAFE':
          return { effect: 'REJECT', reason: `Digital twin predicts unsafe outcome: ${i.twin.constraint_results.filter((c) => !c.passed).map((c) => c.detail).join('; ')}` };
        case 'UNPREDICTABLE':
        case 'INSUFFICIENT_DATA':
          return { effect: 'REQUIRE_OPERATOR_APPROVAL', reason: `Digital twin result ${i.twin.result}: ${i.twin.explanation}` };
        case 'SAFE_WITH_CONSTRAINTS':
          return { effect: 'ALLOW_WITH_CONSTRAINTS', reason: 'Twin validated the constrained setpoint', constraints: { max_rpm: i.action.parameters.target_rpm } };
        default:
          return null;
      }
    },
  },
  {
    id: 'P10_LOW_CONFIDENCE',
    description: 'Low diagnosis confidence requires approval for actuating actions',
    evaluate: (i) =>
      isActuating(i) && i.action.action_type !== 'ENTER_SAFE_MODE' && i.diagnosis && i.diagnosis.confidence < POLICY.min_confidence_for_auto
        ? { effect: 'REQUIRE_OPERATOR_APPROVAL', reason: `Diagnosis confidence ${i.diagnosis.confidence} below ${POLICY.min_confidence_for_auto}` }
        : null,
  },
  {
    id: 'P11_CONFLICTING_EVIDENCE',
    description: 'Conflicting physical and cyber evidence blocks automatic medium/high-risk action',
    evaluate: (i) =>
      i.diagnosis?.conflicting_evidence && i.action.risk_level !== 'low' && isActuating(i)
        ? { effect: 'REQUIRE_OPERATOR_APPROVAL', reason: 'Evidence is conflicting; human confirmation required' }
        : null,
  },
];

const SEVERITY: Record<PolicyEffect, number> = {
  ALLOW: 0,
  ALLOW_WITH_CONSTRAINTS: 1,
  REQUIRE_OPERATOR_APPROVAL: 2,
  ESCALATE: 3,
  DEFER: 4,
  ENTER_SAFE_MODE: 5,
  REJECT: 6,
};

export function evaluatePolicy(i: PolicyInput): PolicyDecision {
  let decision: PolicyEffect = 'ALLOW';
  const reasons: string[] = [];
  const fired: string[] = [];
  let constraints: PolicyDecision['constraints'];
  for (const rule of RULES) {
    const r = rule.evaluate(i);
    if (!r) continue;
    fired.push(rule.id);
    reasons.push(r.reason);
    if (r.constraints) constraints = r.constraints;
    if (SEVERITY[r.effect] > SEVERITY[decision]) decision = r.effect;
  }
  // P12: safe-state transitions after failed verification are pre-authorized (PRD 13.3 fail-safe defaults).
  if (i.failSafe && i.action.action_type === 'ENTER_SAFE_MODE' && decision === 'REQUIRE_OPERATOR_APPROVAL') {
    decision = 'ALLOW';
    fired.push('P12_FAIL_SAFE');
    reasons.push('Fail-safe transition is pre-authorized; operator is notified rather than asked');
  }
  if (!fired.length) reasons.push('All policies passed');
  return {
    decision_id: i.decisionId,
    action_id: i.action.action_id,
    decision,
    reasons,
    fired_policies: fired,
    constraints,
    requires_operator_approval: decision === 'REQUIRE_OPERATOR_APPROVAL',
  };
}

// ---- Execution authorization -------------------------------------------------
// The executor only accepts objects minted here. Nothing else (including the LLM layer) can create one.

export interface ExecutionGrant {
  readonly action: CandidateAction;
  readonly decision: PolicyDecision;
  readonly approvedBy: 'policy' | 'operator';
}

const grants = new WeakSet<object>();

export function authorize(action: CandidateAction, decision: PolicyDecision, operatorApproved = false): ExecutionGrant | null {
  if (decision.action_id !== action.action_id) return null;
  const auto = decision.decision === 'ALLOW' || decision.decision === 'ALLOW_WITH_CONSTRAINTS';
  const human = decision.decision === 'REQUIRE_OPERATOR_APPROVAL' && operatorApproved;
  if (!auto && !human) return null;
  const g: ExecutionGrant = Object.freeze({ action: Object.freeze({ ...action, parameters: Object.freeze({ ...action.parameters }) }), decision, approvedBy: human ? 'operator' : 'policy' });
  grants.add(g);
  return g;
}

export function isAuthorized(g: unknown): g is ExecutionGrant {
  return typeof g === 'object' && g !== null && grants.has(g);
}
