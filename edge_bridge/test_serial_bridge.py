import hashlib
import hmac
import json
import unittest
from datetime import datetime, timedelta, timezone

from edge_bridge.serial_bridge import (
    ArduinoReading,
    BridgeConfig,
    CommandRejected,
    EdgeBridge,
    parse_arduino_event,
    parse_arduino_line,
)


def config(**overrides):
    base = dict(serial_port="COM3", baud_rate=115200, backend_url="http://localhost:3210", asset_id="MOTOR-01", source_id="arduino-edge-01", actuator_key="unit-key", api_token="unit-token")
    base.update(overrides)
    return BridgeConfig(**base)


def iso(dt):
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class FakePort:
    def __init__(self, replies=None):
        self.writes = []
        self.replies = list(replies or [])

    def write(self, payload):
        self.writes.append(payload.decode("ascii"))

    def readline(self):
        if self.replies:
            return self.replies.pop(0).encode("ascii")
        return b""


class RecordingBridge(EdgeBridge):
    """Captures backend calls instead of opening sockets."""

    def __init__(self, cfg):
        super().__init__(cfg)
        self.calls = []
        self.poll_responses = []

    def _request(self, path, method, payload=None, what="request"):
        self.calls.append((path, method, payload))
        if path == "/api/actuator/commands/next":
            return (200, self.poll_responses.pop(0)) if self.poll_responses else (204, None)
        return 200, {"ok": True}


class SerialBridgeTests(unittest.TestCase):
    def setUp(self):
        self.bridge = RecordingBridge(config())

    def signed_command(self, **overrides):
        now = datetime.now(timezone.utc)
        raw = {
            "protocol_version": 1, "command": "SET_RPM", "command_id": "ACT-1", "asset_id": "MOTOR-01",
            "sequence": 10, "target_rpm": 1400, "issued_at": iso(now), "expires_at": iso(now + timedelta(seconds=3)),
            "watchdog_ms": 3000,
        }
        raw.update(overrides)
        raw["signature"] = self.bridge._command_signature(raw)
        return raw

    # ---------------------------------------------------------------- parsing
    def test_parses_existing_arduino_line(self):
        reading = parse_arduino_line("RPM: 1560 | RPM Pulses: 26 | Vibration Events/sec: 7")
        self.assertEqual(reading, ArduinoReading(rpm=1560, rpm_pulses=26, vibration_events_per_sec=7.0))

    def test_ignores_firmware_status_lines(self):
        self.assertIsNone(parse_arduino_line("ARES MOTOR NODE STARTED"))

    def test_parses_firmware_safety_events(self):
        self.assertEqual(parse_arduino_event("EVENT: RPM_SENSOR_LOST"), "RPM_SENSOR_LOST")
        self.assertIsNone(parse_arduino_event("RPM: 1 | RPM Pulses: 0 | Vibration Events/sec: 0"))

    def test_packet_adds_transport_metadata_without_relabeling_vibration(self):
        packet = self.bridge.make_packet(ArduinoReading(1620, 27, 3))
        self.assertEqual(packet["vibration_events_per_sec"], 3.0)
        self.assertNotIn("vibration", packet)
        self.assertEqual(packet["source_id"], "arduino-edge-01")
        self.assertIsInstance(packet["sequence_number"], int)

    # ---------------------------------------------------------------- auth
    def test_every_backend_call_carries_the_edge_bearer_token(self):
        headers = self.bridge._headers()
        self.assertEqual(headers["Authorization"], "Bearer unit-token")

    def test_demo_secrets_are_detected(self):
        self.assertTrue(BridgeConfig("COM3", 115200, "http://x", "MOTOR-01", "e").using_demo_secrets)
        self.assertFalse(config().using_demo_secrets)

    # ---------------------------------------------------------------- command validation
    def test_accepts_a_valid_signed_command(self):
        command = self.bridge.parse_command(self.signed_command())
        self.assertEqual(command.target_rpm, 1400)

    def test_rejects_invalid_signature_replay_expiry_envelope_and_step(self):
        cases = [
            ({"signature": "0" * 32}, "BRIDGE_INVALID_SIGNATURE"),
            ({"asset_id": "MOTOR-99"}, "BRIDGE_ASSET_MISMATCH"),
            ({"expires_at": iso(datetime.now(timezone.utc) - timedelta(seconds=1))}, "BRIDGE_EXPIRED"),
            ({"issued_at": iso(datetime.now(timezone.utc) - timedelta(seconds=60))}, "BRIDGE_ISSUED_AT_OUT_OF_WINDOW"),
            ({"target_rpm": 2500}, "BRIDGE_TARGET_OUT_OF_ENVELOPE"),
            ({"target_rpm": 0}, "BRIDGE_TARGET_OUT_OF_ENVELOPE"),
            ({"watchdog_ms": 9000}, "BRIDGE_WATCHDOG_OUT_OF_RANGE"),
            ({"command": "REBOOT"}, "BRIDGE_UNSUPPORTED_COMMAND"),
        ]
        for overrides, reason in cases:
            raw = self.signed_command(**overrides)
            if "signature" in overrides:
                raw["signature"] = overrides["signature"]
            with self.assertRaises(CommandRejected, msg=reason) as ctx:
                self.bridge.parse_command(raw)
            self.assertEqual(ctx.exception.reason, reason)
        self.bridge._last_command_sequence = 10
        with self.assertRaises(CommandRejected) as ctx:
            self.bridge.parse_command(self.signed_command(sequence=10))
        self.assertEqual(ctx.exception.reason, "BRIDGE_REPLAYED_SEQUENCE")
        self.bridge._last_telemetry_rpm = 800
        with self.assertRaises(CommandRejected) as ctx:
            self.bridge.parse_command(self.signed_command(sequence=11, target_rpm=1400))
        self.assertEqual(ctx.exception.reason, "BRIDGE_STEP_EXCEEDED")
        self.assertEqual(self.bridge.parse_command(self.signed_command(sequence=11, target_rpm=1300)).target_rpm, 1300)

    def test_malformed_command_is_rejected_not_raised(self):
        with self.assertRaises(CommandRejected) as ctx:
            self.bridge.parse_command({"command_id": "X"})
        self.assertEqual(ctx.exception.reason, "BRIDGE_MALFORMED_COMMAND")

    def test_safe_state_zero_is_accepted_regardless_of_step_and_envelope(self):
        self.bridge._last_telemetry_rpm = 1700
        command = self.bridge.parse_command(self.signed_command(command="SAFE_STATE", target_rpm=0))
        self.assertEqual(command.command, "SAFE_STATE")
        with self.assertRaises(CommandRejected) as ctx:
            self.bridge.parse_command(self.signed_command(command="SAFE_STATE", target_rpm=300))
        self.assertEqual(ctx.exception.reason, "BRIDGE_SAFE_STATE_MUST_BE_ZERO")

    # ---------------------------------------------------------------- dispatch and ACK reporting
    def test_local_rejection_posts_a_signed_nack_and_keeps_the_session_alive(self):
        port = FakePort()
        self.bridge.dispatch_command(port, self.signed_command(target_rpm=2500))
        self.assertEqual(port.writes, [])  # never reached the serial port
        path, method, payload = self.calls_to("/api/actuator/ack")[0]
        self.assertEqual(payload["type"], "NACK")
        self.assertEqual(payload["reason"], "BRIDGE_TARGET_OUT_OF_ENVELOPE")
        self.assertEqual(payload["command_id"], "ACT-1")
        self.assertEqual(payload["signature"], self.expected_ack_signature(payload))

    def test_arduino_ack_is_signed_and_updates_lease_state(self):
        raw = self.signed_command()
        reply = json.dumps({"protocol_version": 1, "type": "ACK", "command_id": "ACT-1", "asset_id": "MOTOR-01", "sequence": 10, "status": "ACCEPTED", "target_rpm": 1400, "pwm": 120, "reason": "COMMAND_ACCEPTED", "timestamp": "arduino"})
        port = FakePort(replies=["RPM: 1200 | RPM Pulses: 20 | Vibration Events/sec: 1", reply])
        self.bridge.dispatch_command(port, raw)
        self.assertIn('"command":"SET_RPM"', port.writes[0])
        ack_calls = self.calls_to("/api/actuator/ack")
        self.assertEqual(len(ack_calls), 1)
        payload = ack_calls[0][2]
        self.assertEqual(payload["type"], "ACK")
        self.assertNotEqual(payload["timestamp"], "arduino")
        self.assertEqual(payload["signature"], self.expected_ack_signature(payload))
        # telemetry read while waiting for the ACK was forwarded, not dropped
        self.assertEqual(len(self.calls_to("/api/telemetry")), 1)
        self.assertEqual(self.bridge._last_command_sequence, 10)
        self.assertEqual(self.bridge._active_command["command_id"], "ACT-1")

    def test_ack_timeout_posts_a_nack(self):
        port = FakePort()
        self.bridge.config = config(request_timeout_s=0.01)
        self.bridge.dispatch_command(port, self.signed_command())
        payload = self.calls_to("/api/actuator/ack")[0][2]
        self.assertEqual(payload["reason"], "BRIDGE_ARDUINO_ACK_TIMEOUT")
        self.assertIsNone(self.bridge._active_command)

    def test_keepalive_reuses_only_the_accepted_command_and_reads_nack(self):
        self.bridge._active_command = {
            "protocol_version": 1, "command": "SET_RPM", "command_id": "ACT-1", "asset_id": "MOTOR-01",
            "sequence": 10, "target_rpm": 1400, "watchdog_ms": 3000,
        }
        nack = json.dumps({"type": "NACK", "command_id": "ACT-1", "sequence": 10, "status": "REJECTED", "reason": "INVALID_KEEPALIVE"})
        port = FakePort(replies=[nack])
        self.bridge.send_keepalive(port)
        self.assertIn('"command":"KEEPALIVE"', port.writes[0])
        self.assertIn('"sequence":10', port.writes[0])
        self.assertIn('"target_rpm":1400', port.writes[0])
        self.assertIsNone(self.bridge._active_command)
        payload = self.calls_to("/api/actuator/ack")[0][2]
        self.assertEqual(payload["reason"], "BRIDGE_LEASE_LOST")
        self.assertEqual(self.bridge.stats["lease_lost"], 1)

    def test_firmware_sensor_loss_event_reports_lost_lease(self):
        self.bridge._active_command = {"protocol_version": 1, "command": "SET_RPM", "command_id": "ACT-2", "asset_id": "MOTOR-01", "sequence": 11, "target_rpm": 1400, "watchdog_ms": 3000}
        self.bridge._handle_text_line("EVENT: RPM_SENSOR_LOST")
        payload = self.calls_to("/api/actuator/ack")[0][2]
        self.assertEqual(payload["reason"], "ARDUINO_RPM_SENSOR_LOST")
        self.assertIsNone(self.bridge._active_command)

    # ---------------------------------------------------------------- helpers
    def calls_to(self, path):
        return [c for c in self.bridge.calls if c[0] == path]

    def expected_ack_signature(self, ack):
        target = ack.get("target_rpm")
        canonical = "|".join([
            str(ack["protocol_version"]), str(ack["type"]), str(ack["command_id"]), str(ack["asset_id"]),
            str(ack["sequence"]), str(ack["status"]), "" if target is None else str(target), str(ack["timestamp"]),
        ])
        return hmac.new(b"unit-key", canonical.encode(), hashlib.sha256).hexdigest()[:32]


if __name__ == "__main__":
    unittest.main()
