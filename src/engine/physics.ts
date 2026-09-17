// Level-2 physics-informed motor model (PRD 12.3).
// The simulator uses it as "the real asset" (with hidden wear and noise).
// The twin uses the same equations with ESTIMATED parameters and its own state.

export const REF_RPM = 1200;
export const NOMINAL_LOAD = 0.55;
const TAU_RPM_S = 1.0;
const TAU_TEMP_S = 12;
const AMBIENT_C = 30;

export interface PhysicsState {
  rpm: number;
  setpoint: number;
  temperature: number;
  wear: number; // 0 = healthy bearing, 1 = severely degraded
  load: number;
}

export const speedFactor = (rpm: number) => (rpm / REF_RPM) ** 2;

export function vibrationOf(rpm: number, wear: number): number {
  return speedFactor(rpm) * (0.12 + 0.9 * wear);
}

export function currentOf(rpm: number, load: number, wear: number): number {
  return 1.0 + 3.0 * load * (rpm / REF_RPM) + 0.8 * wear * load;
}

export function steadyStateTemperature(rpm: number, load: number, wear: number): number {
  const f = speedFactor(rpm);
  return AMBIENT_C + 25 * f * (load / NOMINAL_LOAD) + 25 * wear * f;
}

export function stepPhysics(s: PhysicsState, dt: number): PhysicsState {
  const rpm = s.rpm + (s.setpoint - s.rpm) * (1 - Math.exp(-dt / TAU_RPM_S));
  const target = steadyStateTemperature(rpm, s.load, s.wear);
  const temperature = s.temperature + (target - s.temperature) * (1 - Math.exp(-dt / TAU_TEMP_S));
  return { ...s, rpm, temperature };
}

/** Invert the vibration equation to estimate bearing wear from observed data. */
export function estimateWear(rpm: number, vibration: number): number {
  const f = speedFactor(Math.max(rpm, 100));
  return Math.max(0, Math.min(1, (vibration / f - 0.12) / 0.9));
}

export function equilibrium(rpm: number, load = NOMINAL_LOAD, wear = 0): PhysicsState {
  return { rpm, setpoint: rpm, temperature: steadyStateTemperature(rpm, load, wear), wear, load };
}
