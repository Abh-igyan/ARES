"""Arduino Uno -> ARES HTTP telemetry bridge.

The bridge owns serial I/O. ARES owns schema validation, sequence validation,
the deterministic decision pipeline, and audit records.
"""

from __future__ import annotations

import json
import hashlib
import hmac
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
class ActuatorCommand:
    protocol_version: int
    command: str
    command_id: str
    asset_id: str
    sequence: int
    target_rpm: int
    issued_at: str
    expires_at: str
    watchdog_ms: int
    signature: str


@dataclass(frozen=True)
class BridgeConfig:
    serial_port: str
    baud_rate: int
    backend_url: str
    asset_id: str
    source_id: str
    reconnect_delay_s: float = 2.0
    request_timeout_s: float = 3.0
    command_poll_interval_s: float = 0.25
    heartbeat_interval_s: float = 1.0
    actuator_key: str = "ares-demo-edge-actuator-key"
    physical_min_rpm: int = 300
    physical_max_rpm: int = 1800
    max_pwm: int = 200
    max_rpm_step: int = 500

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
            command_poll_interval_s=float(os.getenv("EDGE_COMMAND_POLL_INTERVAL_S", "0.25")),
            heartbeat_interval_s=float(os.getenv("EDGE_HEARTBEAT_INTERVAL_S", "1")),
            actuator_key=os.getenv("ARES_EDGE_SIGNING_KEY", "ares-demo-edge-actuator-key"),
            physical_min_rpm=int(os.getenv("PHYSICAL_MIN_RPM", "300")),
            physical_max_rpm=int(os.getenv("PHYSICAL_MAX_RPM", "1800")),
            max_pwm=int(os.getenv("ARDUINO_MAX_PWM", "200")),
            max_rpm_step=int(os.getenv("MAX_RPM_STEP", "500")),
        )


class BackendError(RuntimeError):
    pass


class BackendConfigurationError(BackendError):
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
        self._last_command_sequence = 0
        self._last_target_rpm: Optional[int] = None
        self._last_command_poll = 0.0
        self._last_heartbeat = 0.0
        self._active_command: Optional[dict[str, Any]] = None
        self._last_keepalive = 0.0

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

    def _command_signature(self, command: dict[str, Any]) -> str:
        canonical = "|".join(str(command[key]) for key in (
            "protocol_version", "command", "command_id", "asset_id", "sequence",
            "target_rpm", "issued_at", "expires_at", "watchdog_ms",
        ))
        return hmac.new(self.config.actuator_key.encode(), canonical.encode(), hashlib.sha256).hexdigest()[:32]

    def parse_command(self, raw: dict[str, Any]) -> ActuatorCommand:
        command = ActuatorCommand(
            protocol_version=int(raw["protocol_version"]), command=str(raw["command"]),
            command_id=str(raw["command_id"]), asset_id=str(raw["asset_id"]),
            sequence=int(raw["sequence"]), target_rpm=int(raw["target_rpm"]),
            issued_at=str(raw["issued_at"]), expires_at=str(raw["expires_at"]),
            watchdog_ms=int(raw["watchdog_ms"]), signature=str(raw["signature"]),
        )
        if command.protocol_version != 1 or command.command != "SET_RPM":
            raise BackendError("unsupported actuator command")
        if command.asset_id != self.config.asset_id:
            raise BackendError("actuator command asset mismatch")
        if command.sequence <= self._last_command_sequence:
            raise BackendError("replayed actuator command")
        if not hmac.compare_digest(command.signature, self._command_signature(raw)):
            raise BackendError("invalid actuator command signature")
        try:
            expires = datetime.fromisoformat(command.expires_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise BackendError("invalid actuator expiry") from exc
        if expires <= datetime.now(timezone.utc):
            raise BackendError("expired actuator command")
        if command.watchdog_ms <= 0 or command.watchdog_ms > 3000:
            raise BackendError("actuator watchdog outside bridge limit")
        if not self.config.physical_min_rpm <= command.target_rpm <= self.config.physical_max_rpm:
            raise BackendError(f"target rpm outside bridge limit {self.config.physical_min_rpm}-{self.config.physical_max_rpm}")
        if self._last_target_rpm is not None and abs(command.target_rpm - self._last_target_rpm) > self.config.max_rpm_step:
            raise BackendError(f"target rpm step exceeds bridge limit {self.config.max_rpm_step}")
        return command

    def poll_command(self) -> Optional[dict[str, Any]]:
        req = request.Request(f"{self.config.backend_url}/api/actuator/commands/next", headers={"Accept": "application/json"}, method="GET")
        try:
            with request.urlopen(req, timeout=self.config.request_timeout_s) as response:
                if response.status == 204:
                    return None
                if response.status >= 300:
                    raise BackendError(f"ARES rejected actuator poll with HTTP {response.status}")
                return json.loads(response.read().decode("utf-8"))
        except error.HTTPError as exc:
            if exc.code == 204:
                return None
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise BackendError(f"ARES actuator poll failed with HTTP {exc.code}: {detail}") from exc
        except error.URLError as exc:
            raise BackendError(f"ARES backend unavailable during actuator poll: {exc.reason}") from exc

    def post_ack(self, ack: dict[str, Any]) -> None:
        payload = json.dumps(ack).encode("utf-8")
        req = request.Request(f"{self.config.backend_url}/api/actuator/ack", data=payload, headers={"Content-Type": "application/json", "Accept": "application/json"}, method="POST")
        try:
            with request.urlopen(req, timeout=self.config.request_timeout_s) as response:
                if response.status >= 300:
                    raise BackendError(f"ARES rejected actuator ACK with HTTP {response.status}")
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise BackendError(f"ARES rejected actuator ACK with HTTP {exc.code}: {detail}") from exc
        except error.URLError as exc:
            raise BackendError(f"ARES backend unavailable posting actuator ACK: {exc.reason}") from exc

    def post_heartbeat(self) -> None:
        req = request.Request(f"{self.config.backend_url}/api/actuator/heartbeat", data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
        try:
            with request.urlopen(req, timeout=self.config.request_timeout_s) as response:
                if response.status >= 300:
                    raise BackendError(f"ARES rejected actuator heartbeat with HTTP {response.status}")
        except error.HTTPError as exc:
            if exc.code == 409:
                detail = exc.read().decode("utf-8", errors="replace")[:300]
                raise BackendConfigurationError(f"ARES is not in physical mode: {detail}") from exc
            raise BackendError(f"ARES rejected actuator heartbeat with HTTP {exc.code}") from exc
        except error.URLError as exc:
            raise BackendError(f"ARES backend unavailable posting actuator heartbeat: {exc.reason}") from exc

    def dispatch_command(self, port: Any, raw: dict[str, Any]) -> None:
        command = self.parse_command(raw)
        port.write((json.dumps(raw, separators=(",", ":")) + "\n").encode("ascii"))
        deadline = time.monotonic() + self.config.request_timeout_s
        while time.monotonic() < deadline:
            line = port.readline().decode("ascii", errors="replace").strip()
            if not line:
                continue
            try:
                response = json.loads(line)
            except json.JSONDecodeError:
                continue
            if response.get("command_id") != command.command_id:
                continue
            response.setdefault("protocol_version", 1)
            response.setdefault("asset_id", command.asset_id)
            response.setdefault("sequence", command.sequence)
            response.setdefault("timestamp", datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
            self.post_ack(response)
            if response.get("type") == "ACK" and response.get("status") == "ACCEPTED":
                self._last_command_sequence = command.sequence
                self._last_target_rpm = command.target_rpm
                self._active_command = raw.copy()
                self._last_keepalive = time.monotonic()
            return
        raise BackendError(f"Arduino ACK timeout for {command.command_id}")

    def send_keepalive(self, port: Any) -> None:
        """Refresh only the currently accepted ARES command's Arduino lease."""
        if self._active_command is None:
            return
        active = self._active_command
        keepalive = {
            "protocol_version": active["protocol_version"],
            "command": "KEEPALIVE",
            "command_id": active["command_id"],
            "asset_id": active["asset_id"],
            "sequence": active["sequence"],
            "target_rpm": active["target_rpm"],
            "watchdog_ms": active["watchdog_ms"],
        }
        port.write((json.dumps(keepalive, separators=(",", ":")) + "\n").encode("ascii"))
        self._last_keepalive = time.monotonic()

    def run_session(self) -> None:
        if serial is None:
            raise RuntimeError("pyserial is required; install edge_bridge/requirements.txt")
        # Confirm the backend is in physical mode before opening the serial port.
        self.post_heartbeat()
        LOG.info("Opening Arduino serial port %s at %s baud", self.config.serial_port, self.config.baud_rate)
        with serial.Serial(self.config.serial_port, self.config.baud_rate, timeout=1) as port:
            LOG.info("Arduino serial connection established")
            self._active_command = None
            self._last_keepalive = 0.0
            while not self._stop:
                if time.monotonic() - self._last_heartbeat >= self.config.heartbeat_interval_s:
                    self.post_heartbeat()
                    self._last_heartbeat = time.monotonic()
                if time.monotonic() - self._last_command_poll >= self.config.command_poll_interval_s:
                    self._last_command_poll = time.monotonic()
                    raw_command = self.poll_command()
                    if raw_command is not None:
                        self.dispatch_command(port, raw_command)
                if self._active_command is not None and time.monotonic() - self._last_keepalive >= self.config.heartbeat_interval_s:
                    self.send_keepalive(port)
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
                if isinstance(exc, BackendConfigurationError):
                    LOG.error("edge bridge configuration error: %s; set ASSET_MODE=physical and restart ARES", exc)
                LOG.warning("edge bridge connection failed: %s; retrying in %.1fs", exc, self.config.reconnect_delay_s)
                if not self._stop:
                    time.sleep(self.config.reconnect_delay_s)


def main() -> None:
    logging.basicConfig(level=os.getenv("EDGE_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    EdgeBridge(BridgeConfig.from_env()).run_forever()


if __name__ == "__main__":
    main()
