import { ENVELOPE, TWIN } from './config';
import { currentOf, stepPhysics, steadyStateTemperature, vibrationOf, type PhysicsState } from './physics';
import type { CandidateAction, Telemetry, TwinPoint, TwinValidation } from './types';
import { now, round } from './util';

export interface TwinContext {
  telemetry?: Telemetry;
  setpoint: number;
  wearEstimate: number;
  vibrationTrusted: boolean;
}

function targetFor(action: CandidateAction, currentSetpoint: number): number {
  switch (action.action_type) {
    case 'REDUCE_RPM':
    case 'CLAMP_RPM':
    case 'APPLY_COMMAND':
      return action.parameters.target_rpm ?? currentSetpoint;
    case 'ENTER_SAFE_MODE':
      return ENVELOPE.rpm_min;
    case 'STOP_SIMULATED_ASSET':
      return 0;
    default:
      return currentSetpoint;
  }
}

/** Counterfactual rollout: what happens to the asset over the horizon if this action is applied. */
export function rollout(ctx: TwinContext, targetRpm: number, horizon = TWIN.horizon_s): TwinPoint[] {
  const tel = ctx.telemetry!;
  let s: PhysicsState = { rpm: tel.rpm, setpoint: targetRpm, temperature: tel.temperature ?? 0, wear: ctx.wearEstimate, load: tel.load ?? 0 };
  const pts: TwinPoint[] = [];
  const steps = Math.round(horizon / TWIN.step_s);
  const push = (i: number) =>
    pts.push({
      t: round(tel.t + i * TWIN.step_s, 2),
      rpm: round(s.rpm, 0),
      temperature: round(s.temperature, 1),
      vibration: round(vibrationOf(s.rpm, s.wear), 3),
      current: round(currentOf(s.rpm, s.load, s.wear), 2),
    });
  push(0);
  for (let i = 1; i <= steps; i++) {
    s = stepPhysics(s, TWIN.step_s);
    if (i % 4 === 0) push(i); // 1 s resolution for the record
  }
  return pts;
}

export class DigitalTwin {
  private n = 0;
  latencies: number[] = [];

  validate(action: CandidateAction, ctx: TwinContext): TwinValidation {
    const started = now();
    this.n += 1;
    const validation_id = `VAL-${String(this.n).padStart(3, '0')}`;
    if (!ctx.telemetry) {
      return {
        validation_id,
        action_id: action.action_id,
        result: 'INSUFFICIENT_DATA',
        horizon_s: TWIN.horizon_s,
        predicted_trajectory: [],
        predicted_final: { t: 0, rpm: 0, temperature: 0, vibration: 0, current: 0 },
        steady_state_temperature: 0,
        constraint_results: [],
        risk_score: 1,
        explanation: 'No trusted telemetry available to initialise the twin.',
        latency_ms: 0,
      };
    }
    if (ctx.telemetry.telemetry_profile === 'arduino_ir_sw420') {
      const latency = now() - started;
      this.latencies.push(latency);
      const target = targetFor(action, ctx.setpoint);
      const delta = Math.abs(target - ctx.telemetry.rpm);
      const startup = ctx.telemetry.rpm < ENVELOPE.rpm_min;
      const events = ctx.telemetry.vibration_events_per_sec ?? 0;
      const failSafeDirection = action.action_type === 'ENTER_SAFE_MODE' || action.action_type === 'STOP_SIMULATED_ASSET';
      const constraints: TwinValidation['constraint_results'] = failSafeDirection
        ? [
            // Stopping is always the safe direction for this actuator: the Arduino ramps PWM down and the
            // step/envelope rules exist to bound *energising* commands, not de-energising ones.
            { name: 'fail_safe_direction', passed: true, detail: `${action.action_type} requests SAFE_STATE (0 rpm) from ${ctx.telemetry.rpm} rpm; de-energising is always permitted` },
          ]
        : [
            { name: 'physical_rpm_envelope', passed: target >= ENVELOPE.rpm_min && target <= ENVELOPE.rpm_max, detail: `target ${target} rpm (allowed ${ENVELOPE.rpm_min}-${ENVELOPE.rpm_max})` },
            { name: 'physical_command_step', passed: startup || delta <= ENVELOPE.rpm_step_max, detail: startup ? `startup from stopped state to ${target} rpm` : `change ${delta} rpm (max ${ENVELOPE.rpm_step_max})` },
            { name: 'qualitative_vibration_guard', passed: events < ENVELOPE.physical_vibration_events_threshold || target < ctx.telemetry.rpm, detail: `${events} SW-420 events/sec; recovery reductions are permitted during a fault` },
          ];
      const violations = constraints.filter((item) => !item.passed);
      return {
        validation_id,
        action_id: action.action_id,
        result: violations.length ? 'UNSAFE' : 'SAFE',
        horizon_s: TWIN.horizon_s,
        predicted_trajectory: [],
        predicted_final: { t: ctx.telemetry.t, rpm: ctx.telemetry.rpm, temperature: 0, vibration: 0, current: 0 },
        steady_state_temperature: 0,
        constraint_results: constraints,
        risk_score: violations.length ? 1 : 0.25,
        explanation: violations.length
          ? `Physical profile rejected the command: ${violations.map((item) => item.detail).join('; ')}. Temperature, current, load, and calibrated vibration remain unavailable.`
          : `Physical profile accepted ${target} rpm using RPM, freshness, PWM envelope, command-step, and qualitative SW-420 checks. Thermal/current outcomes remain unavailable.`,
        latency_ms: round(latency, 3),
      };
    }
    const target = targetFor(action, ctx.setpoint);
    const traj = rollout(ctx, target);
    const final = traj[traj.length - 1];
    const maxTemp = Math.max(...traj.map((p) => p.temperature));
    const maxRpm = Math.max(...traj.map((p) => p.rpm));
    const ssTemp = steadyStateTemperature(target, ctx.telemetry.load ?? 0, ctx.wearEstimate);
    const tempCross = traj.find((p) => p.temperature > ENVELOPE.temp_max);

    const c: TwinValidation['constraint_results'] = [];
    c.push({ name: 'rpm_within_limit', passed: maxRpm <= ENVELOPE.rpm_max, detail: `peak ${maxRpm.toFixed(0)} rpm (max ${ENVELOPE.rpm_max})` });
    if (action.action_type !== 'STOP_SIMULATED_ASSET')
      c.push({ name: 'rpm_above_minimum', passed: target >= ENVELOPE.rpm_min, detail: `target ${target} rpm (min ${ENVELOPE.rpm_min})` });
    c.push({
      name: 'temperature_within_limit',
      passed: maxTemp <= ENVELOPE.temp_max,
      detail: tempCross
        ? `exceeds ${ENVELOPE.temp_max} °C after ${(tempCross.t - ctx.telemetry.t).toFixed(0)} s`
        : `peak ${maxTemp.toFixed(1)} °C over ${TWIN.horizon_s} s`,
    });
    c.push({
      name: 'thermal_steady_state',
      passed: ssTemp <= ENVELOPE.temp_max,
      detail: `settles at ${ssTemp.toFixed(1)} °C (limit ${ENVELOPE.temp_max})`,
    });
    if (ctx.vibrationTrusted) {
      c.push({
        name: 'vibration_stable',
        passed: final.vibration <= ENVELOPE.vib_max,
        detail: `vibration settles at ${final.vibration.toFixed(3)} mm/s (limit ${ENVELOPE.vib_max})`,
      });
    }

    const violations = c.filter((x) => !x.passed);
    const risk = Math.min(1, Math.max(maxTemp / ENVELOPE.temp_max, maxRpm / ENVELOPE.rpm_max, ctx.vibrationTrusted ? final.vibration / ENVELOPE.vib_max : 0) ** 3);

    let result: TwinValidation['result'];
    let explanation: string;
    if (violations.length) {
      result = 'UNSAFE';
      explanation = `Setting ${target} rpm is predicted to violate: ${violations.map((v) => v.detail).join('; ')}.`;
    } else if (!ctx.vibrationTrusted) {
      result = 'UNPREDICTABLE';
      explanation = `Thermal and electrical outcome at ${target} rpm is within limits, but the vibration sensor is untrusted so the mechanical outcome cannot be predicted.`;
    } else if (action.action_type === 'CLAMP_RPM') {
      result = 'SAFE_WITH_CONSTRAINTS';
      explanation = `Constrained speed ${target} rpm keeps temperature at ${ssTemp.toFixed(1)} °C and vibration at ${final.vibration.toFixed(3)} mm/s.`;
    } else {
      result = 'SAFE';
      explanation = `At ${target} rpm the twin predicts ${final.temperature.toFixed(1)} °C and ${final.vibration.toFixed(3)} mm/s after ${TWIN.horizon_s} s, all within limits.`;
    }

    const latency = now() - started;
    this.latencies.push(latency);
    if (this.latencies.length > 500) this.latencies.shift();
    return {
      validation_id,
      action_id: action.action_id,
      result,
      horizon_s: TWIN.horizon_s,
      predicted_trajectory: traj,
      predicted_final: final,
      steady_state_temperature: round(ssTemp, 1),
      constraint_results: c,
      risk_score: round(risk, 2),
      explanation,
      latency_ms: round(latency, 3),
    };
  }

  /** Highest speed (100 rpm steps) the twin predicts is safe. Used to parameterise REDUCE_RPM and CLAMP_RPM. */
  searchSafeRpm(ctx: TwinContext, upper: number, goal: 'vibration' | 'thermal'): number | undefined {
    if (!ctx.telemetry || ctx.telemetry.telemetry_profile === 'arduino_ir_sw420') return undefined;
    const tel = ctx.telemetry;
    for (let rpm = Math.floor(upper / 100) * 100; rpm >= ENVELOPE.rpm_min; rpm -= 100) {
      const ss = steadyStateTemperature(rpm, tel.load ?? 0, ctx.wearEstimate);
      if (ss > ENVELOPE.temp_max - ENVELOPE.temp_margin) continue;
      if (goal === 'vibration' && vibrationOf(rpm, ctx.wearEstimate) > ENVELOPE.vib_target) continue;
      return rpm;
    }
    return undefined;
  }
}
