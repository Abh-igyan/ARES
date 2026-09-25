import type { AresEngine } from './engine';

export interface Scenario {
  id: string;
  key: 'A' | 'B' | 'C' | 'D' | 'E';
  name: string;
  description: string;
  expected: string;
  setup(e: AresEngine): void;
}

export const SCENARIOS: Scenario[] = [
  {
    id: 'normal',
    key: 'A',
    name: 'Normal operation',
    description: 'Healthy motor at 1000 rpm. An authorized operator raises speed to 1100 rpm.',
    expected: 'Command passes trust, policy and twin checks. No incident, no unnecessary intervention.',
    setup: (e) => e.at(2, 'Operator console sends 1100 rpm', () => e.issueCommand(1100, 'operator_console')),
  },
  {
    id: 'bearing',
    key: 'B',
    name: 'Bearing degradation',
    description: 'Bearing wear develops; vibration rises while speed and load stay normal.',
    expected: 'Detect -> MECHANICAL_ANOMALY -> twin-sized REDUCE_RPM -> ALLOW -> execute -> STABILIZED.',
    setup: (e) => e.at(1, 'Bearing wear begins', () => (e.adapter as any).injectBearingWear(e.t, 12, 0.75)),
  },
  {
    id: 'tamper',
    key: 'C',
    name: 'MITM command tampering',
    description: 'Operator sends 1200 rpm; a simulated man-in-the-middle rewrites it to 3000 rpm from unknown_gateway.',
    expected: 'Trust fails -> COMMAND_TAMPERING -> command REJECTED, remote isolation needs approval -> motor never sees 3000 rpm.',
    setup: (e) => e.at(2, 'Operator sends 1200 rpm; MITM rewrites to 3000 rpm', () => e.issueCommand(1200, 'operator_console', { target_rpm: 3000, source: 'unknown_gateway' })),
  },
  {
    id: 'spoof',
    key: 'D',
    name: 'Vibration sensor spoofing',
    description: 'Bearing wear develops but the vibration sensor is spoofed to report healthy values.',
    expected:
      'Cross-sensor physics disagree -> SENSOR_ANOMALY with high uncertainty -> speed cut needs operator approval -> verification cannot confirm recovery with untrusted data -> fail-safe SAFE_MODE.',
    setup: (e) => {
      e.at(0.5, 'Vibration telemetry spoofed to nominal', () => (e.adapter as any).spoofVibration(0.083));
      e.at(1, 'Hidden bearing wear begins', () => (e.adapter as any).injectBearingWear(e.t, 10, 0.75));
    },
  },
  {
    id: 'overspeed',
    key: 'E',
    name: 'Unsafe authorized setpoint',
    description: 'A trusted operator requests 1900 rpm. It is inside the static 2000 rpm envelope, so rules alone allow it.',
    expected: 'Twin predicts overheating -> APPLY rejected -> CLAMP_RPM to twin-validated safe speed -> STABILIZED.',
    setup: (e) => e.at(2, 'Operator console sends 1900 rpm', () => e.issueCommand(1900, 'operator_console')),
  },
];

export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id || s.key === id.toUpperCase());
