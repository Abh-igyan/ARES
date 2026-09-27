import unittest

from edge_bridge.serial_bridge import ArduinoReading, BridgeConfig, EdgeBridge, parse_arduino_line


class SerialBridgeTests(unittest.TestCase):
    def test_parses_existing_arduino_line(self):
        reading = parse_arduino_line("RPM: 1560 | RPM Pulses: 26 | Vibration Events/sec: 7")
        self.assertEqual(reading, ArduinoReading(rpm=1560, rpm_pulses=26, vibration_events_per_sec=7.0))

    def test_ignores_firmware_status_lines(self):
        self.assertIsNone(parse_arduino_line("ARES MOTOR NODE STARTED"))

    def test_packet_adds_transport_metadata_without_relabeling_vibration(self):
        bridge = EdgeBridge(BridgeConfig("COM3", 115200, "http://localhost:3210", "MOTOR-01", "arduino-edge-01"))
        packet = bridge.make_packet(ArduinoReading(1620, 27, 3))
        self.assertEqual(packet["vibration_events_per_sec"], 3.0)
        self.assertNotIn("vibration", packet)
        self.assertEqual(packet["source_id"], "arduino-edge-01")
        self.assertIsInstance(packet["sequence_number"], int)

    def test_keepalive_reuses_only_the_accepted_command(self):
        bridge = EdgeBridge(BridgeConfig("COM3", 115200, "http://localhost:3210", "MOTOR-01", "arduino-edge-01"))
        bridge._active_command = {
            "protocol_version": 1,
            "command": "SET_RPM",
            "command_id": "ACT-1",
            "asset_id": "MOTOR-01",
            "sequence": 10,
            "target_rpm": 1400,
            "watchdog_ms": 3000,
        }

        class Port:
            def __init__(self):
                self.writes = []

            def write(self, payload):
                self.writes.append(payload.decode("ascii"))

        port = Port()
        bridge.send_keepalive(port)
        self.assertIn('"command":"KEEPALIVE"', port.writes[0])
        self.assertIn('"sequence":10', port.writes[0])
        self.assertIn('"target_rpm":1400', port.writes[0])


if __name__ == "__main__":
    unittest.main()
