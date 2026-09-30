# ARES Arduino edge bridge

This process runs beside the ARES server and is the only component that reads the Arduino USB serial port. It uses `pyserial`, parses the firmware output at 115200 baud, attaches transport metadata, and posts normalized packets to `POST /api/telemetry`.

The bridge is the only component allowed to carry approved actuator commands to the Arduino. It does not originate commands; it polls ARES, validates the signed command and local limits, writes JSON over USB serial, waits for an Arduino ACK/NACK, signs that result and reports it back to ARES.

## Security contract (increment 1)

| Boundary | Mechanism |
|---|---|
| Bridge -> ARES HTTP | `Authorization: Bearer $ARES_EDGE_API_TOKEN` on every call. ARES answers 401 and records a `SECURITY` audit event otherwise. |
| ARES -> bridge command | HMAC-SHA256 with `ARES_EDGE_SIGNING_KEY` over every command field; verified before the serial port is touched. |
| Bridge -> ARES ACK/NACK | HMAC-SHA256 with the same key over the ACK fields, so a LAN client cannot forge an ACK. |
| Locally rejected command | Reported as a signed NACK with reason `BRIDGE_*` (expired, replayed, bad signature, out of envelope, step exceeded, ACK timeout). The session stays up and the ARES queue is unblocked. |
| Lost lease | A keepalive NACK from the Arduino (reset, watchdog, sensor loss) clears the active command and posts `BRIDGE_LEASE_LOST` / `ARDUINO_<EVENT>`. |
| `SAFE_STATE` | Target 0 is accepted regardless of the envelope and step rules: de-energising is always the safe direction. |
| Demo secrets | If either secret is unset the bridge logs a warning and ARES refuses actuation (`actuation_enabled=false`). Telemetry still flows. |

Secrets are never written to the log.

## Install and run

Start the backend in a separate terminal first. The backend must receive `ASSET_MODE=physical`; setting it only in the bridge terminal does not change the already-running Next.js process.

Generate the two edge secrets once and use the same values on both sides:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # run twice
```

Terminal 1, from the repository root (reads `.env.local`):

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
$env:ARES_EDGE_SIGNING_KEY = "<same value as .env.local>"
$env:ARES_EDGE_API_TOKEN = "<same value as .env.local>"
$env:PHYSICAL_MIN_RPM = "300"
$env:PHYSICAL_MAX_RPM = "1800"
$env:MAX_RPM_STEP = "500"
python -m edge_bridge.serial_bridge
.\scripts\start-edge-bridge.ps1
```
*(Or simply run `python -m edge_bridge.serial_bridge`; the bridge now automatically loads `.env.local` for `ARES_EDGE_*` keys and port settings, falling back to environment variables if explicitly set).*

The ARES server binds to `127.0.0.1` only. If the bridge runs on another host you must put a TLS reverse proxy in front of ARES; plain HTTP across a LAN is out of scope for this increment.

On Linux, replace the port with the Arduino device path, for example `/dev/ttyACM0`.

The bridge reconnects after serial or backend transport failures. If the backend returns HTTP 409 because it is still in simulated mode, or 401 because the token does not match, the bridge prints a configuration error and waits instead of treating the problem as a bad Arduino connection. It forwards measurement lines matching:

```text
RPM: 1560 | RPM Pulses: 26 | Vibration Events/sec: 7
```

and firmware safety events matching `EVENT: RPM_SENSOR_LOST` / `EVENT: COMMAND_WATCHDOG`.

Run the tests without hardware:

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

ARES rejects the packet unless `source_id` equals its configured `EDGE_SOURCE_ID`, the timestamp is within `PHYSICAL_TELEMETRY_MAX_SKEW_MS` of its own clock, the sequence is strictly increasing and `data_quality` is not `invalid`.

`vibration_events_per_sec` is deliberately not mapped to acceleration, RMS, g-force, or the simulator's `mm/s` vibration field. The backend marks this packet as the `arduino_ir_sw420` telemetry profile. Temperature, current, load, and calibrated vibration amplitude remain unavailable until those sensors exist.

## Actuator flow

1. ARES validates a control intent through source identity, asset identity, signature (covering target, source, channel, sequence and timestamp), freshness, current telemetry, twin and policy.
2. The physical adapter queues a signed `SET_RPM` (or `SAFE_STATE` for fail-safe). A command expires 3 s after issue if the bridge has not collected it; expired commands are marked `EXPIRED` and never block later commands.
3. The bridge polls `GET /api/actuator/commands/next` with its bearer token and validates version, asset, signature, sequence, expiry, issue window, watchdog, the `300-1800 RPM` envelope and the 500 rpm step against the last measured speed.
4. The bridge writes one JSON command line to USB serial. Telemetry lines read while waiting for the reply are still forwarded.
5. The Arduino rejects wrong-asset, replayed, malformed, or out-of-range commands locally. It runs a bounded PWM-120 baseline for at most 3 s after boot, enforces `MAX_PWM=200`, ramps gradually, uses a three-second command watchdog, and stops with `EVENT: RPM_SENSOR_LOST` if a live target has high PWM but no IR pulses for 2 s.
6. After an accepted `SET_RPM`, the bridge sends a `KEEPALIVE` lease refresh about once per second and reads the reply. The refresh repeats the exact accepted command identity and target; it cannot change the setpoint. If refreshes stop, the Arduino stops the motor after three seconds.
7. The bridge signs the Arduino ACK/NACK and posts it to `POST /api/actuator/ack`. ARES marks the command `ACKED`, not `APPLIED`.
8. Only later RPM telemetry can move the command to `APPLIED`. An ACKed command whose target is not observed within the verification window is `EXECUTION_FAILED` and ARES requests `SAFE_STATE` through the normal grant path.

The firmware is in `hardware/arduino_motor_phase4/arduino_motor_phase4.ino` and must be re-flashed for this increment (`SAFE_STATE` and the sensor-loss guard).

`analogWrite()` accepts 8-bit values from 0 to 255 on the Uno, so 200 is a valid duty-cycle value. It is not certification that this motor is safe at that duty cycle. The prototype has no motor current or temperature sensor and no motor datasheet in the repository. Validate motor current, gearbox load, L298N temperature, and maximum mechanical RPM on the bench before sustained use. ARES limits target RPM to 1800; the firmware additionally limits PWM to 200.
