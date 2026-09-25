import { DETECTION, ENVELOPE } from './config';
import { currentOf, estimateWear, steadyStateTemperature } from './physics';
import type { DetectionResult, Telemetry } from './types';
import { ramp, round } from './util';

/**
 * Layer 2 statistical model: Mahalanobis distance over physics residuals
 * [temperature residual, current residual], fitted on normal-operation telemetry.
 * Transparent, tiny, runs on any edge CPU. Falls back to rules if unfitted.
 */
export class ResidualModel {
  mean = [0, 0];
  inv = [
    [1, 0],
    [0, 1],
  ];
  fitted = false;
  samples = 0;

  fit(rows: number[][]) {
    const n = rows.length;
    if (n < 20) return;
    const m = [0, 0];
    for (const r of rows) {
      m[0] += r[0] / n;
      m[1] += r[1] / n;
    }
    let a = 0,
      b = 0,
      d = 0;
    for (const r of rows) {
      const x = r[0] - m[0];
      const y = r[1] - m[1];
      a += (x * x) / n;
      b += (x * y) / n;
      d += (y * y) / n;
    }
    // variance floors keep the model from being hypersensitive to a quiet training window
    a = Math.max(a, 0.6 ** 2);
    d = Math.max(d, 0.06 ** 2);
    const det = a * d - b * b;
    this.mean = m;
    this.inv = [
      [d / det, -b / det],
      [-b / det, a / det],
    ];
    this.fitted = true;
    this.samples = n;
  }

  distance(x: number[]): number {
    const dx = [x[0] - this.mean[0], x[1] - this.mean[1]];
    const q = dx[0] * (this.inv[0][0] * dx[0] + this.inv[0][1] * dx[1]) + dx[1] * (this.inv[1][0] * dx[0] + this.inv[1][1] * dx[1]);
    return Math.sqrt(Math.max(0, q));
  }
}

/** FR-03 anomaly detection: deterministic rules + residuals against a shadow twin + statistical model. */
export class Detector {
  model = new ResidualModel();
  private shadowTemp?: number;
  private wearEst = 0;
  private vibWindow: number[] = [];
  private anomalyTicks = 0;
  private lastT?: number;
  trainingRows: number[][] = [];
  collectTraining = false;

  reset() {
    this.shadowTemp = undefined;
    this.vibWindow = [];
    this.anomalyTicks = 0;
    this.lastT = undefined;
    this.wearEst = 0;
  }

  update(tel: Telemetry, trustedVibration = true): DetectionResult {
    const hasPhysicsSignals = tel.telemetry_profile === 'simulated_motor';
    const dt = this.lastT === undefined ? 0 : Math.max(0, tel.t - this.lastT);
    this.lastT = tel.t;

    this.vibWindow.push(tel.vibration);
    if (this.vibWindow.length > 4) this.vibWindow.shift();
    const vibAvg = hasPhysicsSignals ? this.vibWindow.reduce((s, v) => s + v, 0) / this.vibWindow.length : 0;

    if (hasPhysicsSignals && trustedVibration) {
      const w = estimateWear(tel.rpm, vibAvg);
      this.wearEst = this.wearEst + 0.3 * (w - this.wearEst);
    }

    // Shadow twin: expected temperature given observed speed, load and estimated wear.
    let tempResidual = 0;
    let currentResidual = 0;
    if (hasPhysicsSignals) {
      const target = steadyStateTemperature(tel.rpm, tel.load, this.wearEst);
      if (this.shadowTemp === undefined) this.shadowTemp = tel.temperature;
      else this.shadowTemp += (target - this.shadowTemp) * (1 - Math.exp(-dt / 12));
      tempResidual = tel.temperature - this.shadowTemp;
      currentResidual = tel.current - currentOf(tel.rpm, tel.load, this.wearEst);
    }

    if (hasPhysicsSignals && this.collectTraining) this.trainingRows.push([tempResidual, currentResidual]);

    const signals: DetectionResult['signals'] = [];
    const add = (name: string, score: number, detail: string) => {
      if (score > 0.01) signals.push({ name, score: round(score), detail });
    };

    if (hasPhysicsSignals) {
      add('vibration', ramp(vibAvg, ENVELOPE.vib_warn, ENVELOPE.vib_max), `vibration ${vibAvg.toFixed(3)} mm/s (limit ${ENVELOPE.vib_max})`);
      add('temperature', ramp(tel.temperature, ENVELOPE.temp_warn, ENVELOPE.temp_max), `temperature ${tel.temperature.toFixed(1)} °C (limit ${ENVELOPE.temp_max})`);
      add('current', ramp(tel.current, ENVELOPE.current_warn, ENVELOPE.current_max), `current ${tel.current.toFixed(2)} A`);
    }
    add('rpm_envelope', ramp(tel.rpm, ENVELOPE.rpm_max - 50, ENVELOPE.rpm_max + 50), `speed ${tel.rpm.toFixed(0)} rpm (max ${ENVELOPE.rpm_max})`);
    if (hasPhysicsSignals) {
      add(
        'temperature_residual',
        ramp(Math.abs(tempResidual), DETECTION.temp_residual[0], DETECTION.temp_residual[1]),
        `temperature deviates ${tempResidual.toFixed(1)} °C from twin expectation`,
      );
      add(
        'current_residual',
        ramp(Math.abs(currentResidual), DETECTION.current_residual[0], DETECTION.current_residual[1]),
        `current deviates ${currentResidual.toFixed(2)} A from twin expectation`,
      );
    }

    const ruleScore = signals.reduce((m, s) => Math.max(m, s.score), 0);
    let mlScore = 0;
    if (hasPhysicsSignals && this.model.fitted) {
      const d = this.model.distance([tempResidual, currentResidual]);
      mlScore = ramp(d, DETECTION.ml_distance[0], DETECTION.ml_distance[1]);
      add('ml_residual_model', mlScore, `statistical residual distance ${d.toFixed(1)}σ from learned normal behaviour`);
    }

    const vibScore = hasPhysicsSignals ? ramp(vibAvg, ENVELOPE.vib_warn, ENVELOPE.vib_max) : 0;
    const sensorConflict = hasPhysicsSignals && tempResidual > DETECTION.temp_residual[0] && currentResidual > 0.2 && vibScore < 0.2;

    const score = round(Math.max(ruleScore, mlScore));
    if (score >= DETECTION.anomaly_score) this.anomalyTicks++;
    else this.anomalyTicks = 0;
    const level = this.anomalyTicks >= DETECTION.anomaly_sustain_ticks ? 'anomaly' : score >= DETECTION.warning_score ? 'warning' : 'normal';

    signals.sort((a, b) => b.score - a.score);
    return {
      score,
      rule_score: round(ruleScore),
      ml_score: round(mlScore),
      level,
      signals,
      residuals: { temperature: round(tempResidual), current: round(currentResidual) },
      sensor_conflict: sensorConflict,
      wear_estimate: round(this.wearEst, 3),
    };
  }
}
