# ARES: Autonomous Rugged Edge Sentinel

**Tata Technologies InnoVent-27 | Stage 2 Prototype**  
**Category 3.2.2.5:** Edge for connected, secure and intelligent industrial systems

ARES is an edge-native orchestration node designed to protect critical cyber-physical systems (like manufacturing motors, grid actuators, and turbines). 

Traditional IT firewalls only inspect network traffic; they do not understand the physics of the machines they protect. An attacker with stolen credentials—or even a legitimate operator making a mistake—can send a network-valid command that physically destroys a machine. 

ARES sits directly at the physical boundary (Edge). It turns raw telemetry and external cyber commands into **policy-gated, digital-twin-validated, and cryptographically verified actions**. It never allows external systems to drive the actuator directly without passing a rigorous deterministic pipeline.

---

## 🏗️ System Architecture

ARES operates on a strict, deterministic, six-stage decision pipeline running at 4 Hz:

```text
SENSE ➔ DIAGNOSE ➔ VALIDATE ➔ APPROVE ➔ EXECUTE ➔ VERIFY
```

1. **SENSE:** Ingests live hardware telemetry (RPM, vibration) and cryptographic commands. Parses payloads and filters malformed packets.
2. **DIAGNOSE:** Retrospectively assesses telemetry for physical anomalies (e.g., mechanical vibration spikes) and assesses cyber-commands for trust (HMAC-SHA256, freshness, sequence, provenance).
3. **VALIDATE (Digital Twin):** Before any command is executed, ARES simulates the requested command against a Digital Twin. If a requested 3000 RPM command would exceed the physical operating envelope of the motor, it is rejected deterministically.
4. **APPROVE (Policy Engine):** Evaluates validated intents against hard-coded factory policies. High-risk commands are routed for Operator PIN approval.
5. **EXECUTE:** Translates approved intents into bounded, cryptographically signed actuator payloads sent to the Edge Bridge.
6. **VERIFY (Closed-Loop Feedback):** ARES continuously monitors telemetry post-execution. If the physical outcome diverges from the cyber command (e.g., motor is jammed), ARES detects the divergence and forces an automatic `SAFE_STATE`.

---

## 🚀 Current Progress & Prototype Status

The current repository contains a fully functioning **Hardware-in-the-Loop** demonstration:

* **Hardware Actuator:** Arduino Uno controlling a DC motor via PWM.
* **Hardware Sensors:** IR RPM sensor and SW-420 vibration sensor.
* **Edge Bridge:** A Python daemon that interfaces with the Arduino over USB/Serial, normalizing telemetry into JSON and forwarding it to ARES over HTTP.
* **ARES Engine:** The core orchestration node, implemented in framework-free TypeScript for high portability.
* **Operator Console:** A Next.js SCADA dashboard displaying live metrics, physical/cyber incidents, and the deterministic pipeline timeline.
* **Security Enforcement:** Cryptographic validation (HMAC SHA-256) is fully implemented. The edge routes require bearer tokens.
* **Threat Simulation:** Includes a standalone Python hacker script (`scripts/hacker_attack.py`) that successfully generates MITM, Replay, and Digital-Twin attacks—all of which are quarantined at the ARES boundary.

---

## 🛠️ Tech Stack

* **Core Engine:** TypeScript (Zero-dependency, deterministic engine)
* **Web & API Gateway:** Next.js (React), Server-Sent Events (SSE) for sub-second telemetry streaming
* **Hardware / Actuator:** Arduino C++ (AVR)
* **Edge Bridge & Threat Scripts:** Python (PySerial, Requests, HMAC)
* **Styling:** Custom SCADA-style CSS (No external UI libraries)

---

## 🚦 Quick Start

### 1. Run the Dashboard & Engine
Requirements: Node.js 20+ (tested on Windows 11).
```bash
# Install dependencies
npm install

# Start the production build
npm run build
npm run start
```
The ARES Operator Console will be available at `http://localhost:3210`.

### 2. Connect the Hardware (Optional)
If running the physical Arduino prototype:
1. Flash `hardware/arduino_motor_phase4/arduino_motor_phase4.ino` to your Arduino.
2. Ensure the Python environment is set up: `pip install -r edge_bridge/requirements.txt`.
3. Run the edge bridge: `scripts\start-edge-bridge.cmd` (or `python edge_bridge/serial_bridge.py`).
4. Set `.env.local` to include `ASSET_MODE=physical` and restart the Next.js server.

### 3. Run the Cyber Attack Simulator
To demonstrate the cryptographic firewall blocking attacks:
```bash
python scripts/hacker_attack.py
```

---

## 📂 Directory Structure

```text
src/engine/      ARES core, framework-free TypeScript (portable to an edge gateway)
  physics.ts       Motor model for Digital Twin predictive validation
  ingest.ts        Schema, sequence, and freshness validation
  cyber.ts         HMAC-signed command validation
  diagnosis.ts     Deterministic incident evidence generation
  policy.ts        Deterministic execution policies
  twin.ts          Counterfactual rollout and safe-speed search
  executor.ts      Execution generation and edge dispatch
  verification.ts  Observed vs. predicted outcome tracking
  audit.ts         Append-only hash-chained log
src/app/         Next.js SCADA dashboard and API ingress routes
src/components/  Industrial dashboard UI components
scripts/         Headless scenario runners and Python attacker scripts
edge_bridge/     Python PySerial bridge for the Arduino hardware link
hardware/        Arduino C++ firmware for the motor node
docs/            Detailed system designs and architecture documentation
```
