import type { ActionType, Classification, LearningEntry, VerificationOutcome } from './types';

/**
 * LEARN stage (minimal and honest): an outcome memory keyed by fault class and action.
 * It ranks future candidates and is shown to the operator. It never changes safety limits.
 */
export class LearningMemory {
  entries = new Map<string, LearningEntry>();

  record(classification: Classification, action_type: ActionType, outcome: VerificationOutcome) {
    const key = `${classification}|${action_type}`;
    const e = this.entries.get(key) ?? { classification, action_type, successes: 0, failures: 0, last_outcome: outcome };
    if (outcome === 'STABILIZED' || outcome === 'PARTIALLY_STABILIZED') e.successes++;
    else e.failures++;
    e.last_outcome = outcome;
    this.entries.set(key, e);
    return e;
  }

  best(classification: Classification): LearningEntry | undefined {
    return [...this.entries.values()]
      .filter((e) => e.classification === classification && e.successes > e.failures)
      .sort((a, b) => b.successes - a.successes)[0];
  }

  list() {
    return [...this.entries.values()];
  }
}
