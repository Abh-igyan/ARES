import type { CommandRecord, DetectionResult, Diagnosis, TwinValidation } from './types';
import { round } from './util';

export interface DiagnosisInput {
  id: string;
  detection: DetectionResult;
  command?: CommandRecord;
  commandTwin?: TwinValidation;
}

/**
 * FR-04 evidence fusion. Deterministic and explainable.
 * Confidence is a heuristic evidence-strength score, not a calibrated probability.
 */
export function diagnose({ id, detection, command, commandTwin }: DiagnosisInput): Diagnosis {
  const physical = detection.level === 'anomaly' && detection.signals.some((s) => (s.name === 'vibration' || s.name === 'qualitative_vibration_events') && s.score >= 0.6);

  if (command && !command.trust.trusted) {
    const failed = command.trust.checks.filter((c) => !c.passed).map((c) => c.name);
    const tampered = failed.includes('message_integrity') || failed.includes('provenance_journal');
    const evidence = [...command.trust.flags];
    if (commandTwin?.result === 'UNSAFE') evidence.push(`Digital twin: ${commandTwin.explanation}`);
    const base: Diagnosis['classification'] = tampered ? 'COMMAND_TAMPERING' : 'UNAUTHORIZED_COMMAND';
    const classification = physical ? 'COMBINED_PHYSICAL_CYBER_EVENT' : base;
    if (physical) evidence.push('Concurrent physical anomaly: vibration above limit');
    return {
      diagnosis_id: id,
      classification,
      confidence: round(Math.min(0.95, 0.5 + 0.1 * evidence.length), 2),
      uncertainty: evidence.length >= 4 ? 'low' : 'medium',
      evidence,
      alternatives: [
        { classification: 'NORMAL_VARIATION', note: 'ruled out: signature and journal checks are deterministic' },
        ...(tampered ? [] : [{ classification: 'COMMAND_TAMPERING' as const, note: 'possible if the signing key was compromised' }]),
      ],
      conflicting_evidence: physical,
    };
  }

  if (command && commandTwin?.result === 'UNSAFE') {
    return {
      diagnosis_id: id,
      classification: 'UNSAFE_SETPOINT_REQUEST',
      confidence: 0.85,
      uncertainty: 'low',
      evidence: [
        `Authorized command from ${command.command.source} passed all trust checks`,
        `Requested ${command.command.target_rpm} rpm is inside the static envelope`,
        `Digital twin: ${commandTwin.explanation}`,
      ],
      alternatives: [{ classification: 'THERMAL_ANOMALY', note: 'not yet present; predicted, not observed' }],
      conflicting_evidence: false,
    };
  }

  if (detection.sensor_conflict) {
    return {
      diagnosis_id: id,
      classification: 'SENSOR_ANOMALY',
      confidence: 0.55,
      uncertainty: 'high',
      evidence: [
        `Temperature is ${detection.residuals.temperature} °C above twin expectation`,
        `Current is ${detection.residuals.current} A above twin expectation`,
        'Vibration sensor reports nominal values, which is physically inconsistent with the thermal and electrical evidence',
        'Possible vibration sensor spoofing or failure; true mechanical state is uncertain',
      ],
      alternatives: [
        { classification: 'MECHANICAL_ANOMALY', note: 'hidden bearing wear would explain heat and current if vibration data is false' },
        { classification: 'TELEMETRY_TAMPERING', note: 'cannot be separated from sensor failure with current evidence' },
      ],
      conflicting_evidence: true,
    };
  }

  const top = detection.signals[0];
  if (top?.name === 'vibration' || top?.name === 'qualitative_vibration_events') {
    if (top.name === 'qualitative_vibration_events') {
      return {
        diagnosis_id: id,
        classification: 'MECHANICAL_ANOMALY',
        confidence: 0.78,
        uncertainty: 'medium',
        evidence: [top.detail, 'SW-420 is a qualitative event counter; no acceleration or RMS claim is made', 'RPM remains available for bounded recovery control'],
        alternatives: [{ classification: 'SENSOR_ANOMALY', note: 'qualitative sensor chatter cannot be excluded without calibrated vibration measurement' }],
        conflicting_evidence: false,
      };
    }
    const consistent = Math.abs(detection.residuals.temperature) < 3 && Math.abs(detection.residuals.current) < 0.25;
    return {
      diagnosis_id: id,
      classification: 'MECHANICAL_ANOMALY',
      confidence: consistent ? 0.8 : 0.62,
      uncertainty: consistent ? 'medium' : 'high',
      evidence: [
        top.detail,
        `Estimated bearing wear index ${detection.wear_estimate} (0 = healthy)`,
        consistent
          ? 'Temperature and current are consistent with the wear estimate, so the vibration reading is corroborated'
          : 'Thermal and electrical residuals do not fully corroborate the vibration reading',
        'Speed and load are within normal ranges, pointing to bearing degradation or lubrication loss',
      ],
      alternatives: [
        { classification: 'SENSOR_ANOMALY', note: consistent ? 'less likely: cross-sensor physics agree' : 'possible: cross-sensor physics disagree' },
      ],
      conflicting_evidence: !consistent,
    };
  }

  if (top?.name === 'temperature' || top?.name === 'temperature_residual') {
    return {
      diagnosis_id: id,
      classification: 'THERMAL_ANOMALY',
      confidence: 0.6,
      uncertainty: 'medium',
      evidence: detection.signals.slice(0, 3).map((s) => s.detail),
      alternatives: [{ classification: 'SENSOR_ANOMALY', note: 'temperature probe fault not excluded' }],
      conflicting_evidence: false,
    };
  }

  return {
    diagnosis_id: id,
    classification: 'UNKNOWN',
    confidence: 0.3,
    uncertainty: 'high',
    evidence: detection.signals.slice(0, 3).map((s) => s.detail),
    alternatives: [],
    conflicting_evidence: true,
  };
}
