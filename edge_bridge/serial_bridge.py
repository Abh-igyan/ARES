"""Arduino Uno -> ARES HTTP telemetry bridge.

The bridge owns serial I/O. ARES owns schema validation, sequence validation,
the deterministic decision pipeline, and audit records.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional
from urllib import error, request

try:
    import serial
except ImportError:  # Keep parser tests usable before optional runtime install.
    serial = None  # type: ignore[assignment]


LOG = logging.getLogger("ares.edge_bridge")
LINE_PATTERN = re.compile(
    r"RPM:\s*(?P<rpm>\d+)\s*\|\s*RPM Pulses:\s*(?P<rpm_pulses>\d+)\s*\|\s*"
    r"Vibration Events/sec:\s*(?P<vibration_events_per_sec>\d+(?:\.\d+)?)\s*$"
)


@dataclass(frozen=True)
class ArduinoReading:
    rpm: int
    rpm_pulses: int
    vibration_events_per_sec: float


@dataclass(frozen=True)
class BridgeConfig:
    serial_port: str
    baud_rate: int
    backend_url: str
    asset_id: str
    source_id: str
    reconnect_delay_s: float = 2.0
    request_timeout_s: float = 3.0

    @classmethod
    def from_env(cls) -> "BridgeConfig":
        return cls(
            serial_port=os.getenv("EDGE_SERIAL_PORT", "COM3"),
            baud_rate=int(os.getenv("EDGE_BAUD_RATE", "115200")),
            backend_url=os.getenv("ARES_BACKEND_URL", "http://127.0.0.1:3210").rstrip("/"),
            asset_id=os.getenv("ASSET_ID", "MOTOR-01"),
            source_id=os.getenv("EDGE_SOURCE_ID", "arduino-edge-01"),
            reconnect_delay_s=float(os.getenv("EDGE_RECONNECT_DELAY_S", "2")),
            request_timeout_s=float(os.getenv("EDGE_REQUEST_TIMEOUT_S", "3")),
        )


class BackendError(RuntimeError):
    pass


def parse_arduino_line(line: str) -> Optional[ArduinoReading]:
    """Parse one existing firmware line; startup/status lines are ignored."""

    match = LINE_PATTERN.fullmatch(line.strip())
    if not match:
        return None
    return ArduinoReading(
        rpm=int(match.group("rpm")),
        rpm_pulses=int(match.group("rpm_pulses")),
        vibration_events_per_sec=float(match.group("vibration_events_per_sec")),
    )


class SequenceGenerator:
    """Generate restart-safe, monotonically increasing bridge sequence numbers."""

    def __init__(self) -> None:
        self._last = 0

    def next(self) -> int:
        now_ms = int(time.time() * 1000)
        self._last = max(self._last + 1, now_ms)
        return self._last


class EdgeBridge:
    def __init__(self, config: BridgeConfig) -> None:
        self.config = config
        self.sequences = SequenceGenerator()
        self._stop = False

    def stop(self) -> None:
        self._stop = True

    def make_packet(self, reading: ArduinoReading) -> dict[str, Any]:
        timestamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        sequence = self.sequences.next()
        return {
            "event_id": f"TEL-{self.config.source_id}-{sequence}",
            "asset_id": self.config.asset_id,
            "timestamp": timestamp,
            "sequence_number": sequence,
            "rpm": reading.rpm,
            "rpm_pulses": reading.rpm_pulses,
            "vibration_events_per_sec": reading.vibration_events_per_sec,
            "source_id": self.config.source_id,
            "data_quality": "valid",
        }

    def post_packet(self, packet: dict[str, Any]) -> None:
        payload = json.dumps(packet).encode("utf-8")
        req = request.Request(
            f"{self.config.backend_url}/api/telemetry",
            data=payload,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with request.urlopen(req, timeout=self.config.request_timeout_s) as response:
                if response.status >= 300:
                    raise BackendError(f"ARES rejected telemetry with HTTP {response.status}")
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise BackendError(f"ARES rejected telemetry with HTTP {exc.code}: {detail}") from exc
        except error.URLError as exc:
            raise BackendError(f"ARES backend unavailable: {exc.reason}") from exc

    def run_session(self) -> None:
        if serial is None:
            raise RuntimeError("pyserial is required; install edge_bridge/requirements.txt")
        LOG.info("Opening Arduino serial port %s at %s baud", self.config.serial_port, self.config.baud_rate)
        with serial.Serial(self.config.serial_port, self.config.baud_rate, timeout=1) as port:
            LOG.info("Arduino serial connection established")
            while not self._stop:
                raw = port.readline()
                if not raw:
                    continue
                line = raw.decode("ascii", errors="replace").strip()
                reading = parse_arduino_line(line)
                if reading is None:
                    continue
                packet = self.make_packet(reading)
                self.post_packet(packet)
                LOG.info("sent seq=%s rpm=%s pulses=%s vibration_events/sec=%s", packet["sequence_number"], reading.rpm, reading.rpm_pulses, reading.vibration_events_per_sec)

    def run_forever(self) -> None:
        while not self._stop:
            try:
                self.run_session()
            except KeyboardInterrupt:
                self.stop()
            except Exception as exc:  # serial and backend failures share reconnect behavior
                LOG.warning("edge bridge connection failed: %s; retrying in %.1fs", exc, self.config.reconnect_delay_s)
                if not self._stop:
                    time.sleep(self.config.reconnect_delay_s)


def main() -> None:
    logging.basicConfig(level=os.getenv("EDGE_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    EdgeBridge(BridgeConfig.from_env()).run_forever()


if __name__ == "__main__":
    main()
