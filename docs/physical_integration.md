# Physical Arduino integration

## Runtime shape

```text
Arduino Uno + L298N + motor + LM393 + SW-420
        | USB serial, 115200 baud
        v
edge_bridge/serial_bridge.py
        | HTTP POST /api/telemetry
        v
ARES Next.js backend
        | PhysicalArduinoAssetAdapter
        v
existing ingest -> detection -> diagnosis -> digital twin -> policy
        -> execution gate -> verification -> learning -> audit -> dashboard
```

The bridge owns serial I/O. The backend does not open a COM port and does not contain serial reconnect logic. The adapter is a small in-memory mailbox for the newest accepted edge packet.

## Hardware source of truth

The current firmware and prototype use:

| Signal | Hardware connection | Meaning |
|---|---|---|
| Motor PWM | L298N ENA -> Arduino D9 | Firmware starts at PWM 120 |
| Motor direction | IN1 -> D8, IN2 -> D6 | Forward only |
| RPM sensor | LM393 IR D0 -> D2 | Falling edges; one strip is one revolution |
| Vibration sensor | SW-420 DO -> D3 | CHANGE transitions, debounced, qualitative event count |
| Serial | USB | 115200 baud, one measurement line per second |

The observed baseline is approximately 1500-1680 RPM at PWM 120. Phase 4 adds bounded control in `hardware/arduino_motor_phase4/arduino_motor_phase4.ino`; it does not assume a universal PWM-to-RPM calibration.

## Packet contract

The bridge posts this normalized packet to `POST /api/telemetry`:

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

The backend converts this into the existing internal `Telemetry` contract and marks it with `telemetry_profile: "arduino_ir_sw420"`. The internal zero placeholders for temperature, continuous vibration, current, and load are not source measurements; profile-aware detection excludes them from simulator physics residuals. This prevents a qualitative SW-420 count from being mislabeled as `mm/s`.

## Detection and twin behavior

Physical packets can still drive the normal ARES state machine and RPM envelope checks. Temperature/current residuals, wear estimation from calibrated vibration, and continuous-vibration thresholds are skipped because the prototype does not measure those quantities. If a physical action reaches the twin, validation returns `UNPREDICTABLE` because the available sensors are insufficient for a thermal/mechanical forecast.

The policy and audit layers remain active. The physical adapter queues only policy-approved commands, and exposes actuation only while fresh telemetry and a bridge heartbeat are present. The Python bridge validates and dispatches commands, while the Arduino applies local RPM/PWM/watchdog limits and returns ACK/NACK. Physical verification still requires subsequent RPM telemetry.

## Configuration

Backend and bridge settings are environment variables:

```text
ASSET_MODE=physical|simulated
ASSET_ID=MOTOR-01
EDGE_SERIAL_PORT=COM3
EDGE_BAUD_RATE=115200
ARES_BACKEND_URL=http://127.0.0.1:3210
EDGE_SOURCE_ID=arduino-edge-01
```

The backend default is `simulated`. The bridge defaults to `COM3`; set the actual port before starting it. The bridge reconnects after serial or backend transport failures using `EDGE_RECONNECT_DELAY_S`.

## Verification

Without hardware:

```powershell
npm.cmd test
npx.cmd tsc --noEmit
python -m unittest edge_bridge.test_serial_bridge
```

With the backend and bridge running, the dashboard should show:

- Physical or Simulated asset mode
- Edge connection status
- RPM
- Vibration events/sec for the Arduino profile
- Telemetry source ID
- Latest timestamp and sequence number

The Arduino IDE is only needed to flash the existing firmware. Runtime serial handling is Python.

## Control-source phase

The separate simulated SCADA/PLC source and ARES enforcement path are documented in [`control_source_enforcement.md`](control_source_enforcement.md). Phase 4 adds bounded actuator dispatch without bypassing the ARES trust, twin, policy, provenance, audit, or telemetry verification boundaries.
