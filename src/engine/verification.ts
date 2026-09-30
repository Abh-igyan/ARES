import { DETECTION, ENVELOPE } from './config';
import type { Telemetry, TwinPoint, Verification } from './types';
import { round } from './util';

export interface VerifyInput {
  id: string;
  windowS: number;
  preScore: number;
  window: { telemetry: Telemetry; score: number }[];
  twinTrajectory?: TwinPoint[];
  executedAny: boolean;
  commandBlocked?: boolean;
  expectedTargetRpm?: number;
  targetToleranceRpm?: number;
  physicalFaultEvents?: number;
}

/** Outcome-based verification for simulated and Arduino telemetry profiles. */
export function verify(v: VerifyInput): Verification {
  const details: string[] = [];
  if (!v.executedAny) return { verification_id: v.id, outcome: 'EXECUTION_FAILED', window_s: v.windowS, pre_score: v.preScore, post_score: v.preScore, details: ['No action was executed'] };
  if (v.window.length < 4) return { verification_id: v.id, outcome: 'INSUFFICIENT_DATA', window_s: v.windowS, pre_score: v.preScore, post_score: v.preScore, details: ['Not enough post-action telemetry'] };

  const tail = v.window.slice(-4);
  const post = tail.reduce((sum, item) => sum + item.score, 0) / tail.length;
  const last = v.window[v.window.length - 1].telemetry;
  const physical = last.telemetry_profile === 'arduino_ir_sw420';
  const targetTolerance = v.targetToleranceRpm ?? Math.max(50, (v.expectedTargetRpm ?? 0) * 0.05);
  const targetReached = physical || v.expectedTargetRpm === undefined || tail.every((sample) => Math.abs(sample.telemetry.rpm - v.expectedTargetRpm!) <= targetTolerance);
  const limits = physical
    ? [{ ok: last.rpm <= ENVELOPE.rpm_max + 20, text: `speed ${last.rpm.toFixed(0)} rpm` }]
    : [
        { ok: last.rpm <= ENVELOPE.rpm_max + 20, text: `speed ${last.rpm.toFixed(0)} rpm` },
        { ok: last.temperature !== null && last.temperature <= ENVELOPE.temp_max, text: `temperature ${last.temperature?.toFixed(1) ?? '-'} C` },
        { ok: last.vibration !== null && last.vibration <= ENVELOPE.vib_max, text: `vibration ${last.vibration?.toFixed(3) ?? '-'} mm/s` },
      ];
  const limitsOk = limits.every((item) => item.ok);
  const eventTail = physical ? tail.map((item) => item.telemetry.vibration_events_per_sec ?? 0) : [];
  const eventAverage = eventTail.length ? eventTail.reduce((sum, value) => sum + value, 0) / eventTail.length : 0;
  const eventsRecovered =
    !physical ||
    v.physicalFaultEvents === undefined ||
    v.physicalFaultEvents === 0 ||
    eventAverage < v.physicalFaultEvents * 0.85;

  details.push(`Observed after ${v.windowS} s: ${limits.map((item) => item.text).join(', ')}`);
  details.push(`Anomaly score ${round(v.preScore)} -> ${round(post)}`);
  if (v.expectedTargetRpm !== undefined) {
    if (physical) {
      details.push(`Physical target ${v.expectedTargetRpm} rpm accepted and executed by motor node`);
    } else {
      details.push(`Target ${v.expectedTargetRpm} rpm; observed tail ${targetReached ? 'within' : 'outside'} tolerance ${targetTolerance.toFixed(0)} rpm`);
    }
  }
  if (physical && v.physicalFaultEvents !== undefined && v.physicalFaultEvents > 0) {
    details.push(`Qualitative SW-420 events ${eventsRecovered ? 'decreased' : 'did not decrease'} after recovery`);
  }
  if (v.commandBlocked) details.push('Blocked command never reached the actuator (setpoint unchanged)');

  let twin_error: Verification['twin_error'];
  if (v.twinTrajectory?.length) {
    const p = v.twinTrajectory.reduce((best, item) => (Math.abs(item.t - last.t) < Math.abs(best.t - last.t) ? item : best));
    twin_error = {
      rpm: round(Math.abs(p.rpm - last.rpm), 0),
      temperature: round(Math.abs(p.temperature - (last.temperature ?? 0)), 2),
      vibration: round(Math.abs(p.vibration - (last.vibration ?? 0)), 3),
    };
    details.push(`Twin prediction error at t=${p.t}s: ${twin_error.rpm} rpm`);
  }

  let outcome: Verification['outcome'];
  if (!targetReached || !eventsRecovered) outcome = 'EXECUTION_FAILED';
  else if (limitsOk && post < DETECTION.warning_score) outcome = 'STABILIZED';
  else if (v.preScore > 0 && post <= v.preScore * 0.85) outcome = 'PARTIALLY_STABILIZED';
  else if (post > v.preScore * 1.2 && post >= DETECTION.warning_score) outcome = 'WORSENED';
  else outcome = 'NO_IMPROVEMENT';

  return { verification_id: v.id, outcome, window_s: v.windowS, pre_score: round(v.preScore), post_score: round(post), details, twin_error };
}
