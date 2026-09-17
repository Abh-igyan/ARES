import type { AssetState } from './types';

// FR-02: explicit transition table. Anything not listed is an invalid transition.
export const TRANSITIONS: Record<AssetState, AssetState[]> = {
  NORMAL: ['WARNING', 'ANOMALY_DETECTED', 'AWAITING_VALIDATION', 'UNKNOWN', 'SAFE_MODE'],
  WARNING: ['NORMAL', 'ANOMALY_DETECTED', 'AWAITING_VALIDATION', 'UNKNOWN', 'SAFE_MODE'],
  ANOMALY_DETECTED: ['DIAGNOSING'],
  DIAGNOSING: ['AWAITING_VALIDATION', 'ESCALATED'],
  AWAITING_VALIDATION: ['ACTION_APPROVED', 'ACTION_REJECTED', 'AWAITING_APPROVAL', 'ESCALATED'],
  AWAITING_APPROVAL: ['ACTION_APPROVED', 'ACTION_REJECTED', 'ESCALATED'],
  ACTION_APPROVED: ['ACTION_EXECUTED', 'ESCALATED'],
  ACTION_REJECTED: ['ACTION_APPROVED', 'AWAITING_APPROVAL', 'VERIFYING', 'ESCALATED', 'NORMAL'],
  ACTION_EXECUTED: ['VERIFYING', 'AWAITING_APPROVAL', 'ACTION_APPROVED', 'ESCALATED'],
  VERIFYING: ['STABILIZED', 'ESCALATED', 'SAFE_MODE'],
  STABILIZED: ['NORMAL'],
  ESCALATED: ['AWAITING_APPROVAL', 'SAFE_MODE', 'NORMAL', 'VERIFYING'],
  SAFE_MODE: ['NORMAL'],
  UNKNOWN: ['NORMAL', 'WARNING', 'SAFE_MODE'],
};

export class InvalidTransitionError extends Error {}

export class AssetStateMachine {
  state: AssetState = 'NORMAL';
  history: { from: AssetState; to: AssetState; t: number }[] = [];

  can(to: AssetState) {
    return to === this.state || TRANSITIONS[this.state].includes(to);
  }

  transition(to: AssetState, t: number) {
    if (to === this.state) return;
    if (!TRANSITIONS[this.state].includes(to)) throw new InvalidTransitionError(`Invalid transition ${this.state} -> ${to}`);
    this.history.push({ from: this.state, to, t });
    if (this.history.length > 200) this.history.shift();
    this.state = to;
  }
}
