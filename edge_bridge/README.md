# ARES Arduino edge bridge

This process runs beside the ARES server and is the only component that reads the Arduino USB serial port. It uses `pyserial`, parses the existing firmware output at 115200 baud, attaches transport metadata, and posts normalized packets to `POST /api/telemetry`.

The bridge is the only component allowed to carry approved actuator commands to the Arduino. It does not originate commands; it polls ARES, validates the signed command and local limits, writes JSON over USB serial, waits for an Arduino ACK/NACK, and reports that result back to ARES.

## Install and run

Start the backend in a separate terminal first. The backend must receive `ASSET_MODE=physical`; setting it only in the bridge terminal does not change the already-running Next.js process.

Terminal 1, from the repository root:

```powershell
.\scripts\start-physical.ps1
```

Terminal 2, from the repository root:

```powershell
python -m venv .venv-edge
.\.venv-edge\Scripts\Activate.ps1
python -m pip install -r edge_bridge\requirements.txt

$env:EDGE_SERIAL_PORT = "COM3"
$env:EDGE_BAUD_RATE = "115200"
$env:ARES_BACKEND_URL = "http://127.0.0.1:3210"
$env:ASSET_ID = "MOTOR-01"
$env:EDGE_SOURCE_ID = "arduino-edge-01"
$env:ARES_EDGE_SIGNING_KEY = "ares-demo-edge-actuator-key"
$env:PHYSICAL_MIN_RPM = "300"
$env:PHYSICAL_MAX_RPM = "1800"
$env:MAX_RPM_STEP = "500"
$env:ARDUINO_MAX_PWM = "200"
python -m edge_bridge.serial_bridge
```

Alternatively, set `ASSET_MODE=physical` before starting `npm.cmd run dev`, or put it in `.env.local` and restart the backend. Do not expect `.env.example` to be loaded automatically.

On Linux, replace the port with the Arduino device path, for example `/dev/ttyACM0`.

The bridge reconnects after serial or backend transport failures. If the backend returns HTTP 409 because it is still in simulated mode, the bridge prints a configuration error and waits instead of treating the problem as a bad Arduino connection. It ignores firmware startup lines and only forwards measurement lines matching:

```text
RPM: 1560 | RPM Pulses: 26 | Vibration Events/sec: 7
```

Run parser tests without hardware:

```powershell
python -m unittest edge_bridge.test_serial_bridge
```

## Packet contract

```json
{
  "event_id": "TEL-arduino-edge-01-1750000000000",
  "asset_id": "MOTOR-01",
  "timestamp": "2026-09-25T10:36:00.000Z",
  "sequence_number": 1750000000000,
  "rpm": 1560,
  "rpm_pulses": 26,
  "vibration_events_per_sec": 7,
  "source_id": "arduino-edge-01",
  "data_quality": "valid"
}
```

`vibration_events_per_sec` is deliberately not mapped to acceleration, RMS, g-force, or the simulator's `mm/s` vibration field. The backend marks this packet as the `arduino_ir_sw420` telemetry profile. Temperature, current, load, and calibrated vibration amplitude remain unavailable until those sensors exist.

## Phase 4 actuator flow

1. ARES validates a control intent through provenance, freshness, current telemetry, twin, and policy.
2. The physical adapter queues a signed `SET_RPM` command. It is only enabled when telemetry and the bridge heartbeat are fresh.
3. The bridge polls `GET /api/actuator/commands/next` and validates asset ID, signature, sequence, expiry, and the `300-1800 RPM` bridge limit.
4. The bridge writes one JSON command line to USB serial.
5. The Arduino rejects wrong-asset, replayed, malformed, or out-of-range commands locally. It starts at bounded PWM 120, enforces `MAX_PWM=200`, ramps gradually, and uses a three-second command watchdog.
6. After an accepted `SET_RPM`, the bridge sends a `KEEPALIVE` lease refresh about once per second. The refresh repeats the exact accepted command ID, sequence, asset ID, and target RPM; it cannot change the motor setpoint. If the bridge, serial link, or backend fails, refreshes stop and the Arduino shuts the motor down after three seconds.
6. The Arduino emits an ACK or NACK. The bridge posts it to `POST /api/actuator/ack`.
7. ARES records dispatch/application status, but later RPM telemetry remains the authoritative physical verification.

The physical twin validates RPM freshness, the 300-1800 RPM envelope, 500 RPM command steps, and qualitative SW-420 event state. Temperature, current, load, and calibrated vibration remain unavailable.

The firmware is in `hardware/arduino_motor_phase4/arduino_motor_phase4.ino`. It boots through a watchdog-controlled PWM-120 baseline and must be flashed before enabling actuator mode. A normal approved target continues running because the bridge refreshes its lease; this is not achieved by disabling the watchdog.

`analogWrite()` accepts 8-bit values from 0 to 255 on the Uno, so 200 is a valid duty-cycle value. It is not certification that this motor is safe at that duty cycle. The prototype has no motor current or temperature sensor and no motor datasheet in the repository. Validate motor current, gearbox load, L298N temperature, and maximum mechanical RPM on the bench before sustained use. ARES limits target RPM to 1800; the firmware additionally limits PWM to 200.
