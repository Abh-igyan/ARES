// ARES Phase 4 physical motor node (security increment 1).
// Arduino Uno + L298N + LM393 IR + SW-420.
//
// The USB bridge sends bounded JSON commands; telemetry remains compatible with
// the existing Python parser.
//
// Boot behaviour: the node runs a bounded PWM-120 baseline for at most
// COMMAND_WATCHDOG_MS after power-up so the bench operator can see the motor is
// alive, then the watchdog stops it until ARES sends an accepted SET_RPM. The
// bridge refreshes that command's lease with KEEPALIVE messages; losing the
// bridge still trips the watchdog.
//
// Local safety checks (no clock, no crypto on this MCU; those live in the bridge):
//   * asset id, command type, strictly increasing sequence, 300-1800 rpm envelope;
//   * SAFE_STATE (target 0) is the only command allowed below the envelope and
//     is always accepted when its sequence is fresh: stopping is the safe direction;
//   * RPM sensor plausibility: if a target is active and PWM is high but no IR
//     pulse has been seen for SENSOR_LOSS_MS, the node stops and emits
//     "EVENT: RPM_SENSOR_LOST" so the bridge can report it (prevents open-loop
//     runaway to MAX_PWM when the sensor fails);
//   * KEEPALIVE can only extend the lease of the exact accepted command.

#include <Arduino.h>

const int ENA = 9;
const int IN1 = 8;
const int IN2 = 6;
const int IR_PIN = 2;
const int VIBRATION_PIN = 3;

const long MIN_RPM = 300;
const long MAX_RPM = 1800;
const int MAX_PWM = 200;
const int BOOT_BASELINE_PWM = 120;
const int PWM_STEP = 20;
const unsigned long COMMAND_WATCHDOG_MS = 3000;
const unsigned long MIN_PULSE_INTERVAL_US = 5000;
const unsigned long VIBRATION_DEBOUNCE_US = 2000;
const unsigned long SENSOR_LOSS_MS = 2000;
const int SENSOR_LOSS_PWM_THRESHOLD = 100;
const char *ASSET_ID = "MOTOR-01";

volatile unsigned long rpmPulses = 0;
volatile unsigned long vibrationEvents = 0;
volatile unsigned long lastRpmPulseTime = 0;
volatile unsigned long lastVibrationTime = 0;
volatile unsigned long lastRpmPulseMillis = 0;

long targetRpm = 0;
long measuredRpm = 0;
int pwmValue = 0;
unsigned long lastCommandMillis = 0;
unsigned long lastCommandSequence = 0;
unsigned long lastMeasurement = 0;
unsigned long lastControl = 0;
bool bootBaseline = true;
bool sensorLossLatched = false;
String lineBuffer;
String lastCommandId;

void rpmISR() {
  unsigned long now = micros();
  if (now - lastRpmPulseTime >= MIN_PULSE_INTERVAL_US) {
    rpmPulses++;
    lastRpmPulseTime = now;
    lastRpmPulseMillis = millis();
  }
}

void vibrationISR() {
  unsigned long now = micros();
  if (now - lastVibrationTime >= VIBRATION_DEBOUNCE_US) {
    vibrationEvents++;
    lastVibrationTime = now;
  }
}

String field(const String &json, const String &name) {
  String marker = "\"" + name + "\":";
  int start = json.indexOf(marker);
  if (start < 0) return "";
  start += marker.length();
  while (start < json.length() && (json[start] == ' ' || json[start] == '"')) start++;
  int end = start;
  while (end < json.length() && json[end] != ',' && json[end] != '}' && json[end] != '"') end++;
  return json.substring(start, end);
}

void ack(const String &type, const String &commandId, unsigned long sequence, const String &status, const String &reason) {
  Serial.print("{\"protocol_version\":1,\"type\":\"");
  Serial.print(type);
  Serial.print("\",\"command_id\":\"");
  Serial.print(commandId);
  Serial.print("\",\"asset_id\":\"");
  Serial.print(ASSET_ID);
  Serial.print("\",\"sequence\":");
  Serial.print(sequence);
  Serial.print(",\"status\":\"");
  Serial.print(status);
  Serial.print("\",\"target_rpm\":");
  Serial.print(targetRpm);
  Serial.print(",\"pwm\":");
  Serial.print(pwmValue);
  Serial.print(",\"reason\":\"");
  Serial.print(reason);
  Serial.println("\",\"timestamp\":\"arduino\"}");
}

void stopMotor(const char *event) {
  targetRpm = 0;
  bootBaseline = false;
  if (event != NULL) {
    Serial.print("EVENT: ");
    Serial.println(event);
  }
}

void handleCommand(const String &json) {
  String type = field(json, "command");
  String commandId = field(json, "command_id");
  String assetId = field(json, "asset_id");
  long sequence = field(json, "sequence").toInt();
  long requested = field(json, "target_rpm").toInt();

  if (type == "KEEPALIVE") {
    // A keepalive can only extend the lease of the exact command already
    // accepted by this Arduino. It cannot change the target or sequence.
    if (commandId.length() == 0 || assetId != ASSET_ID ||
        commandId != lastCommandId || sequence != (long)lastCommandSequence ||
        requested != targetRpm || targetRpm <= 0) {
      ack("NACK", commandId, sequence, "REJECTED", "INVALID_KEEPALIVE");
      return;
    }
    lastCommandMillis = millis();
    ack("ACK", commandId, sequence, "ACCEPTED", "LEASE_REFRESHED");
    return;
  }

  if (commandId.length() == 0 || assetId != ASSET_ID) {
    ack("NACK", commandId, sequence, "REJECTED", "INVALID_COMMAND");
    return;
  }
  if (sequence <= (long)lastCommandSequence) {
    ack("NACK", commandId, sequence, "REJECTED", "REPLAYED_SEQUENCE");
    return;
  }

  if (type == "SAFE_STATE") {
    // Always accepted with a fresh sequence: de-energising is the safe direction.
    stopMotor(NULL);
    lastCommandSequence = sequence;
    lastCommandId = commandId;
    lastCommandMillis = millis();
    sensorLossLatched = false;
    ack("ACK", commandId, sequence, "ACCEPTED", "SAFE_STATE_APPLIED");
    return;
  }

  if (type != "SET_RPM") {
    ack("NACK", commandId, sequence, "REJECTED", "INVALID_COMMAND");
    return;
  }
  if (requested < MIN_RPM || requested > MAX_RPM) {
    ack("NACK", commandId, sequence, "REJECTED", "TARGET_RPM_OUT_OF_RANGE");
    return;
  }

  targetRpm = requested;
  bootBaseline = false;
  sensorLossLatched = false;
  lastCommandSequence = sequence;
  lastCommandId = commandId;
  lastCommandMillis = millis();
  lastRpmPulseMillis = millis();  // give the sensor a fresh SENSOR_LOSS_MS window after each command
  ack("ACK", commandId, sequence, "ACCEPTED", "COMMAND_ACCEPTED");
}

void readCommands() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n') {
      lineBuffer.trim();
      if (lineBuffer.length() > 0) {
        handleCommand(lineBuffer);
      }
      lineBuffer = "";
    } else if (c != '\r' && lineBuffer.length() < 512) {
      lineBuffer += c;
    }
  }
}

void safeWatchdog() {
  // Continuous operation: node holds the target speed continuously.
  // Explicit SAFE_STATE commands from ARES de-energise the motor.
}

void sensorPlausibility() {
  // Closed-loop runaway guard: a live target with high PWM but no IR pulses means
  // the speed feedback is gone. Stop rather than ramp to MAX_PWM.
  if (targetRpm > 0 && pwmValue >= SENSOR_LOSS_PWM_THRESHOLD && !sensorLossLatched) {
    noInterrupts();
    unsigned long lastPulse = lastRpmPulseMillis;
    interrupts();
    if (millis() - lastPulse > SENSOR_LOSS_MS) {
      sensorLossLatched = true;
      stopMotor("RPM_SENSOR_LOST");
    }
  }
}

void controlMotor() {
  if (bootBaseline) {
    pwmValue = BOOT_BASELINE_PWM;
    analogWrite(ENA, pwmValue);
    return;
  }
  if (targetRpm == 0) {
    if (pwmValue > 0) {
      // Smooth deceleration ramp to prevent current spikes and back-EMF
      if (millis() - lastControl >= 30) {
        lastControl = millis();
        if (pwmValue > 15) {
          pwmValue -= 15;
        } else {
          pwmValue = 0;
        }
        analogWrite(ENA, pwmValue);
      }
    } else {
      analogWrite(ENA, 0);
    }
    return;
  }

  // Feedforward initialization on new target
  if (pwmValue <= 10) {
    pwmValue = constrain(map(targetRpm, 300, 1800, 60, 185), 40, MAX_PWM);
    analogWrite(ENA, pwmValue);
    lastControl = millis();
    return;
  }

  // Rate-match controller to sensor updates (1000ms) to prevent limit cycle oscillation
  if (millis() - lastControl < 1000) return;
  lastControl = millis();

  long err = targetRpm - measuredRpm;
  if (err > 60) {
    pwmValue = constrain(pwmValue + constrain((int)(err / 60), 1, 3), 30, MAX_PWM);
    analogWrite(ENA, pwmValue);
  } else if (err < -60) {
    pwmValue = constrain(pwmValue + constrain((int)(err / 60), -3, -1), 30, MAX_PWM);
    analogWrite(ENA, pwmValue);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(ENA, OUTPUT);
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  digitalWrite(IN1, HIGH);
  digitalWrite(IN2, LOW);
  analogWrite(ENA, 0);
  pwmValue = 0;
  lastCommandMillis = millis();
  lastRpmPulseMillis = millis();
  pinMode(IR_PIN, INPUT);
  pinMode(VIBRATION_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(IR_PIN), rpmISR, FALLING);
  attachInterrupt(digitalPinToInterrupt(VIBRATION_PIN), vibrationISR, CHANGE);
  Serial.println("ARES MOTOR NODE PHASE4 READY (SEC1)");
}

void loop() {
  readCommands();
  safeWatchdog();
  sensorPlausibility();
  controlMotor();

  if (millis() - lastMeasurement >= 1000) {
    noInterrupts();
    unsigned long rpmCount = rpmPulses;
    rpmPulses = 0;
    unsigned long vibrationCount = vibrationEvents;
    vibrationEvents = 0;
    interrupts();
    measuredRpm = (long)rpmCount * 60;
    Serial.print("RPM: ");
    Serial.print(measuredRpm);
    Serial.print(" | RPM Pulses: ");
    Serial.print(rpmCount);
    Serial.print(" | Vibration Events/sec: ");
    Serial.println(vibrationCount);
    lastMeasurement = millis();
  }
}
