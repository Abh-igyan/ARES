import { DETECTION, ENVELOPE } from './config';
import { currentOf, estimateWear, steadyStateTemperature } from './physics';
import type { DetectionResult, Telemetry } from './types';
import { ramp, round } from './util';

export class ResidualModel {
  mean = [0, 0];
  inv = [[1, 0], [0, 1]];
  fitted = false;
  samples = 0;
  fit(rows: number[][]) {
    const n = rows.length;
    if (n < 20) return;
    const m = [0, 0];
    for (const row of rows) { m[0] += row[0] / n; m[1] += row[1] / n; }
    let a = 0, b = 0, d = 0;
    for (const row of rows) { const x = row[0] - m[0]; const y = row[1] - m[1]; a += (x * x) / n; b += (x * y) / n; d += (y * y) / n; }
    a = Math.max(a, 0.6 ** 2); d = Math.max(d, 0.06 ** 2);
    const det = a * d - b * b;
    this.mean = m;
    this.inv = [[d / det, -b / det], [-b / det, a / det]];
    this.fitted = true;
    this.samples = n;
  }
  distance(x: number[]) {
    const dx = [x[0] - this.mean[0], x[1] - this.mean[1]];
    const q = dx[0] * (this.inv[0][0] * dx[0] + this.inv[0][1] * dx[1]) + dx[1] * (this.inv[1][0] * dx[0] + this.inv[1][1] * dx[1]);
    return Math.sqrt(Math.max(0, q));
  }
}

/** Deterministic detection with separate simulator and Arduino evidence profiles. */
export class Detector {
  model = new ResidualModel();
  private shadowTemp?: number;
  private wearEst = 0;
  private vibWindow: number[] = [];
  private anomalyTicks = 0;
  private physicalVibrationSeconds = 0;
  private lastT?: number;
  trainingRows: number[][] = [];
  collectTraining = false;

  reset() { this.shadowTemp = undefined; this.vibWindow = []; this.anomalyTicks = 0; this.physicalVibrationSeconds = 0; this.lastT = undefined; this.wearEst = 0; }

  update(tel: Telemetry, trustedVibration = true): DetectionResult {
    const simulated = tel.telemetry_profile === 'simulated_motor';
    const dt = this.lastT === undefined ? 0 : Math.max(0, tel.t - this.lastT);
    this.lastT = tel.t;
    if (simulated && tel.vibration !== null) this.vibWindow.push(tel.vibration);
    if (this.vibWindow.length > 4) this.vibWindow.shift();
    const vibAvg = this.vibWindow.length ? this.vibWindow.reduce((sum, value) => sum + value, 0) / this.vibWindow.length : 0;
    if (simulated && trustedVibration) this.wearEst += 0.3 * (estimateWear(tel.rpm, vibAvg) - this.wearEst);

    let tempResidual = 0;
    let currentResidual = 0;
    if (simulated) {
      const temperature = tel.temperature ?? 0;
      const current = tel.current ?? 0;
      const load = tel.load ?? 0;
      const target = steadyStateTemperature(tel.rpm, load, this.wearEst);
      if (this.shadowTemp === undefined) this.shadowTemp = temperature;
      else this.shadowTemp += (target - this.shadowTemp) * (1 - Math.exp(-dt / 12));
      tempResidual = temperature - this.shadowTemp;
      currentResidual = current - currentOf(tel.rpm, load, this.wearEst);
      if (this.collectTraining) this.trainingRows.push([tempResidual, currentResidual]);
    }

    const signals: DetectionResult['signals'] = [];
    const add = (name: string, score: number, detail: string) => { if (score > 0.01) signals.push({ name, score: round(score), detail }); };
    if (simulated) {
      const temperature = tel.temperature ?? 0;
      const current = tel.current ?? 0;
      add('vibration', ramp(vibAvg, ENVELOPE.vib_warn, ENVELOPE.vib_max), `vibration ${vibAvg.toFixed(3)} mm/s`);
      add('temperature', ramp(temperature, ENVELOPE.temp_warn, ENVELOPE.temp_max), `temperature ${temperature.toFixed(1)} C`);
      add('current', ramp(current, ENVELOPE.current_warn, ENVELOPE.current_max), `current ${current.toFixed(2)} A`);
      add('temperature_residual', ramp(Math.abs(tempResidual), DETECTION.temp_residual[0], DETECTION.temp_residual[1]), `temperature residual ${tempResidual.toFixed(1)} C`);
      add('current_residual', ramp(Math.abs(currentResidual), DETECTION.current_residual[0], DETECTION.current_residual[1]), `current residual ${currentResidual.toFixed(2)} A`);
    }
    add('rpm_envelope', ramp(tel.rpm, ENVELOPE.rpm_max - 50, ENVELOPE.rpm_max + 50), `speed ${tel.rpm.toFixed(0)} rpm (max ${ENVELOPE.rpm_max})`);

    const events = tel.vibration_events_per_sec ?? 0;
    if (!simulated && events >= ENVELOPE.physical_vibration_events_threshold) this.physicalVibrationSeconds += dt || 1;
    else if (!simulated) this.physicalVibrationSeconds = 0;
    const physicalFault = !simulated && this.physicalVibrationSeconds >= ENVELOPE.physical_vibration_sustain_s;
    if (physicalFault) add('qualitative_vibration_events', 1, `SW-420 ${events.toFixed(0)} events/sec for ${this.physicalVibrationSeconds.toFixed(1)} s`);

    let mlScore = 0;
    if (simulated && this.model.fitted) { mlScore = ramp(this.model.distance([tempResidual, currentResidual]), DETECTION.ml_distance[0], DETECTION.ml_distance[1]); add('ml_residual_model', mlScore, `residual distance ${mlScore.toFixed(2)}`); }
    const ruleScore = signals.reduce((max, signal) => Math.max(max, signal.score), 0);
    const sensorConflict = simulated && tempResidual > DETECTION.temp_residual[0] && currentResidual > 0.2 && vibAvg < 0.2;
    const score = round(Math.max(ruleScore, mlScore));
    if (score >= DETECTION.anomaly_score) this.anomalyTicks++; else this.anomalyTicks = 0;
    const level = this.anomalyTicks >= DETECTION.anomaly_sustain_ticks ? 'anomaly' : score >= DETECTION.warning_score ? 'warning' : 'normal';
    signals.sort((a, b) => b.score - a.score);
    return { score, rule_score: round(ruleScore), ml_score: round(mlScore), level, signals, residuals: { temperature: round(tempResidual), current: round(currentResidual) }, sensor_conflict: sensorConflict, wear_estimate: round(this.wearEst, 3) };
  }
}
