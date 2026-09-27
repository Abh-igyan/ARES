// ARES Phase 4 physical motor node.
// Arduino Uno + L298N + LM393 IR + SW-420.
// The USB bridge sends bounded JSON commands; telemetry remains compatible with
// the existing Python parser. PWM is deliberately stopped at boot until ARES
// sends an accepted SET_RPM command. The bridge then refreshes that command's
// lease with KEEPALIVE messages; losing the bridge still trips the watchdog.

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
const int PWM_STEP = 5;
const unsigned long COMMAND_WATCHDOG_MS = 3000;
const unsigned long MIN_PULSE_INTERVAL_US = 5000;
const unsigned long VIBRATION_DEBOUNCE_US = 2000;

volatile unsigned long rpmPulses = 0;
volatile unsigned long vibrationEvents = 0;
volatile unsigned long lastRpmPulseTime = 0;
volatile unsigned long lastVibrationTime = 0;

long targetRpm = 0;
long measuredRpm = 0;
int pwmValue = 0;
unsigned long lastCommandMillis = 0;
unsigned long lastCommandSequence = 0;
unsigned long lastMeasurement = 0;
unsigned long lastControl = 0;
bool bootBaseline = true;
String lineBuffer;
String lastCommandId;

void rpmISR() {
  unsigned long now = micros();
  if (now - lastRpmPulseTime >= MIN_PULSE_INTERVAL_US) {
    rpmPulses++;
    lastRpmPulseTime = now;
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
  Serial.print("\",\"asset_id\":\"MOTOR-01\",\"sequence\":");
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

void handleCommand(const String &json) {
  String type = field(json, "command");
  String commandId = field(json, "command_id");
  String assetId = field(json, "asset_id");
  long sequence = field(json, "sequence").toInt();
  long requested = field(json, "target_rpm").toInt();

  if (type == "KEEPALIVE") {
    // A keepalive can only extend the lease of the exact command already
    // accepted by this Arduino. It cannot change the target or sequence.
    if (commandId.length() == 0 || assetId != "MOTOR-01" ||
        commandId != lastCommandId || sequence != (long)lastCommandSequence ||
        requested != targetRpm || targetRpm <= 0) {
      ack("NACK", commandId, sequence, "REJECTED", "INVALID_KEEPALIVE");
      return;
    }
    lastCommandMillis = millis();
    ack("ACK", commandId, sequence, "ACCEPTED", "LEASE_REFRESHED");
    return;
  }

  if (type != "SET_RPM" || commandId.length() == 0 || assetId != "MOTOR-01") {
    ack("NACK", commandId, sequence, "REJECTED", "INVALID_COMMAND");
    return;
  }
  if (sequence <= (long)lastCommandSequence) {
    ack("NACK", commandId, sequence, "REJECTED", "REPLAYED_SEQUENCE");
    return;
  }
  if (requested < MIN_RPM || requested > MAX_RPM) {
    ack("NACK", commandId, sequence, "REJECTED", "TARGET_RPM_OUT_OF_RANGE");
    return;
  }

  targetRpm = requested;
  bootBaseline = false;
  lastCommandSequence = sequence;
  lastCommandId = commandId;
  lastCommandMillis = millis();
  ack("ACK", commandId, sequence, "ACCEPTED", "COMMAND_ACCEPTED");
}

void readCommands() {
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c == '\n') {
      handleCommand(lineBuffer);
      lineBuffer = "";
    } else if (c != '\r' && lineBuffer.length() < 300) {
      lineBuffer += c;
    }
  }
}

void safeWatchdog() {
  if ((bootBaseline || targetRpm > 0) && millis() - lastCommandMillis > COMMAND_WATCHDOG_MS) {
    targetRpm = 0;
    bootBaseline = false;
  }
}

void controlMotor() {
  if (millis() - lastControl < 250) return;
  lastControl = millis();
  int desired = pwmValue;
  if (bootBaseline) desired = BOOT_BASELINE_PWM;
  else if (targetRpm == 0) desired = 0;
  else if (measuredRpm < targetRpm - 40) desired += PWM_STEP;
  else if (measuredRpm > targetRpm + 40) desired -= PWM_STEP;
  desired = constrain(desired, 0, MAX_PWM);
  pwmValue = desired;
  analogWrite(ENA, pwmValue);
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
  pinMode(IR_PIN, INPUT);
  pinMode(VIBRATION_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(IR_PIN), rpmISR, FALLING);
  attachInterrupt(digitalPinToInterrupt(VIBRATION_PIN), vibrationISR, CHANGE);
  Serial.println("ARES MOTOR NODE PHASE4 READY");
}

void loop() {
  readCommands();
  safeWatchdog();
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
