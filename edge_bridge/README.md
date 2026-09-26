# ARES Arduino edge bridge

This process runs beside the ARES server and is the only component that reads the Arduino USB serial port. It uses `pyserial`, parses the existing firmware output at 115200 baud, attaches transport metadata, and posts normalized packets to `POST /api/telemetry`.

The bridge does not control the motor.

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
