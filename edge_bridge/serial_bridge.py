"""Arduino Uno -> ARES HTTP telemetry bridge.

The bridge owns serial I/O. ARES owns schema validation, sequence validation,
the deterministic decision pipeline, and audit records.

Security posture of this process:
  * every backend call carries the shared edge bearer token (ARES_EDGE_API_TOKEN);
  * every actuator command is HMAC-verified with ARES_EDGE_SIGNING_KEY before it
    touches the serial port, and every ACK/NACK posted back is HMAC-signed;
  * a command the bridge rejects locally is reported to ARES as a signed NACK
    (reason BRIDGE_*) so the queue is never blocked by a dead command;
  * keepalive replies are read: an Arduino that lost its lease (reset, watchdog)
    is reported as LEASE_LOST and keepalives stop until ARES sends a new command;
  * secrets are never logged.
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
EVENT_PATTERN = re.compile(r"EVENT:\s*(?P<event>[A-Z_]+)\s*$")

DEMO_EDGE_KEY = "ares-demo-edge-actuator-key"
DEMO_EDGE_TOKEN = "ares-demo-edge-api-token"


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


class CommandRejected(ValueError):
    """Local validation failure. Reported to ARES as a NACK, never raised out of the session."""

    def __init__(self, reason: str, command_id: str = "", sequence: int = 0, asset_id: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.command_id = command_id
        self.sequence = sequence
        self.asset_id = asset_id


def load_env_file(filepath: str) -> None:
    """Load key-value pairs from a .env file into os.environ if not already present."""
    if not os.path.isfile(filepath):
        return
    try:
        with open(filepath, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if "=" in line:
                    key, val = line.split("=", 1)
                    key = key.strip()
                    val = val.strip().strip("'\"")
                    if key and key not in os.environ:
                        os.environ[key] = val
    except Exception as exc:
        LOG.debug("Could not load env file %s: %s", filepath, exc)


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
    actuator_key: str = DEMO_EDGE_KEY
    api_token: str = DEMO_EDGE_TOKEN
    physical_min_rpm: int = 300
    physical_max_rpm: int = 1800
    max_pwm: int = 200
    max_rpm_step: int = 500
    keepalive_reply_timeout_s: float = 0.5

    @property
    def using_demo_secrets(self) -> bool:
        return self.actuator_key == DEMO_EDGE_KEY or self.api_token == DEMO_EDGE_TOKEN

    @classmethod
    def from_env(cls) -> "BridgeConfig":
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        for candidate in [
            os.path.join(os.getcwd(), ".env.local"),
            os.path.join(repo_root, ".env.local"),
            os.path.join(os.getcwd(), ".env"),
            os.path.join(repo_root, ".env"),
        ]:
            load_env_file(candidate)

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
            actuator_key=os.getenv("ARES_EDGE_SIGNING_KEY", "").strip() or DEMO_EDGE_KEY,
            api_token=os.getenv("ARES_EDGE_API_TOKEN", "").strip() or DEMO_EDGE_TOKEN,
            physical_min_rpm=int(os.getenv("PHYSICAL_MIN_RPM", "300")),
            physical_max_rpm=int(os.getenv("PHYSICAL_MAX_RPM", "1800")),
            max_pwm=int(os.getenv("ARDUINO_MAX_PWM", "200")),
            max_rpm_step=int(os.getenv("MAX_RPM_STEP", "500")),
        )


class BackendError(RuntimeError):
    pass


class BackendConfigurationError(BackendError):
    pass


class BackendAuthError(BackendConfigurationError):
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


def parse_arduino_event(line: str) -> Optional[str]:
    """Firmware safety events, e.g. `EVENT: RPM_SENSOR_LOST`."""

    match = EVENT_PATTERN.fullmatch(line.strip())
    return match.group("event") if match else None


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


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
        self._last_telemetry_rpm: Optional[int] = None
        self._last_command_poll = 0.0
        self._last_heartbeat = 0.0
        self._active_command: Optional[dict[str, Any]] = None
        self._last_keepalive = 0.0
        self.stats = {"telemetry": 0, "commands_sent": 0, "commands_rejected_locally": 0, "nacks": 0, "lease_lost": 0, "events": 0}

    def stop(self) -> None:
        self._stop = True

    # ------------------------------------------------------------------ HTTP helpers
    def _headers(self, json_body: bool = True) -> dict[str, str]:
        headers = {"Accept": "application/json", "Authorization": f"Bearer {self.config.api_token}"}
        if json_body:
            headers["Content-Type"] = "application/json"
        return headers

    def _request(self, path: str, method: str, payload: Optional[dict[str, Any]] = None, what: str = "request") -> tuple[int, Optional[dict[str, Any]]]:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = request.Request(f"{self.config.backend_url}{path}", data=data, headers=self._headers(payload is not None), method=method)
        try:
            with request.urlopen(req, timeout=self.config.request_timeout_s) as response:
                if response.status == 204:
                    return 204, None
                raw = response.read().decode("utf-8")
                return response.status, (json.loads(raw) if raw else None)
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            if exc.code == 204:
                return 204, None
            if exc.code == 401:
                raise BackendAuthError(f"ARES rejected the edge bearer token on {what}; set ARES_EDGE_API_TOKEN identically on both sides") from exc
            if exc.code == 409:
                raise BackendConfigurationError(f"ARES is not in physical mode or rejected {what}: {detail}") from exc
            raise BackendError(f"ARES rejected {what} with HTTP {exc.code}: {detail}") from exc
        except error.URLError as exc:
            raise BackendError(f"ARES backend unavailable during {what}: {exc.reason}") from exc

    # ------------------------------------------------------------------ telemetry
    def make_packet(self, reading: ArduinoReading) -> dict[str, Any]:
        sequence = self.sequences.next()
        return {
            "event_id": f"TEL-{self.config.source_id}-{sequence}",
            "asset_id": self.config.asset_id,
            "timestamp": utc_now_iso(),
            "sequence_number": sequence,
            "rpm": reading.rpm,
            "rpm_pulses": reading.rpm_pulses,
            "vibration_events_per_sec": reading.vibration_events_per_sec,
            "source_id": self.config.source_id,
            "data_quality": "valid",
        }

    def post_packet(self, packet: dict[str, Any]) -> None:
        self._request("/api/telemetry", "POST", packet, what="telemetry")
        self._last_telemetry_rpm = int(packet["rpm"])
        self.stats["telemetry"] += 1

    # ------------------------------------------------------------------ actuator protocol
    def _command_signature(self, command: dict[str, Any]) -> str:
        canonical = "|".join(str(command[key]) for key in (
            "protocol_version", "command", "command_id", "asset_id", "sequence",
            "target_rpm", "issued_at", "expires_at", "watchdog_ms",
        ))
        return hmac.new(self.config.actuator_key.encode(), canonical.encode(), hashlib.sha256).hexdigest()[:32]

    def _ack_signature(self, ack: dict[str, Any]) -> str:
        target = ack.get("target_rpm")
        canonical = "|".join([
            str(ack["protocol_version"]), str(ack["type"]), str(ack["command_id"]), str(ack["asset_id"]),
            str(ack["sequence"]), str(ack["status"]), "" if target is None else str(target), str(ack["timestamp"]),
        ])
        return hmac.new(self.config.actuator_key.encode(), canonical.encode(), hashlib.sha256).hexdigest()[:32]

    def parse_command(self, raw: dict[str, Any]) -> ActuatorCommand:
        try:
            command = ActuatorCommand(
                protocol_version=int(raw["protocol_version"]), command=str(raw["command"]),
                command_id=str(raw["command_id"]), asset_id=str(raw["asset_id"]),
                sequence=int(raw["sequence"]), target_rpm=int(raw["target_rpm"]),
                issued_at=str(raw["issued_at"]), expires_at=str(raw["expires_at"]),
                watchdog_ms=int(raw["watchdog_ms"]), signature=str(raw["signature"]),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise CommandRejected("BRIDGE_MALFORMED_COMMAND", str(raw.get("command_id", "")), 0, str(raw.get("asset_id", ""))) from exc
        ctx = (command.command_id, command.sequence, command.asset_id)
        if command.protocol_version != 1 or command.command not in ("SET_RPM", "SAFE_STATE"):
            raise CommandRejected("BRIDGE_UNSUPPORTED_COMMAND", *ctx)
        if command.asset_id != self.config.asset_id:
            raise CommandRejected("BRIDGE_ASSET_MISMATCH", *ctx)
        if not hmac.compare_digest(command.signature, self._command_signature(raw)):
            raise CommandRejected("BRIDGE_INVALID_SIGNATURE", *ctx)
        if command.sequence <= self._last_command_sequence:
            raise CommandRejected("BRIDGE_REPLAYED_SEQUENCE", *ctx)
        try:
            expires = datetime.fromisoformat(command.expires_at.replace("Z", "+00:00"))
            issued = datetime.fromisoformat(command.issued_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise CommandRejected("BRIDGE_INVALID_TIMESTAMP", *ctx) from exc
        now = datetime.now(timezone.utc)
        if expires <= now:
            raise CommandRejected("BRIDGE_EXPIRED", *ctx)
        if (now - issued).total_seconds() > 30 or (issued - now).total_seconds() > 5:
            raise CommandRejected("BRIDGE_ISSUED_AT_OUT_OF_WINDOW", *ctx)
        if command.watchdog_ms <= 0 or command.watchdog_ms > 3000:
            raise CommandRejected("BRIDGE_WATCHDOG_OUT_OF_RANGE", *ctx)
        if command.command == "SAFE_STATE":
            if command.target_rpm != 0:
                raise CommandRejected("BRIDGE_SAFE_STATE_MUST_BE_ZERO", *ctx)
            return command  # De-energising is always permitted; envelope and step rules bound energising commands only.
        if not self.config.physical_min_rpm <= command.target_rpm <= self.config.physical_max_rpm:
            raise CommandRejected("BRIDGE_TARGET_OUT_OF_ENVELOPE", *ctx)
        # Step reference: the last measured speed when we have one (matches the ARES twin), else the last accepted target.
        reference = self._last_telemetry_rpm if self._last_telemetry_rpm is not None else self._last_target_rpm
        if reference is not None and reference >= self.config.physical_min_rpm and abs(command.target_rpm - reference) > self.config.max_rpm_step:
            raise CommandRejected("BRIDGE_STEP_EXCEEDED", *ctx)
        return command

    def poll_command(self) -> Optional[dict[str, Any]]:
        status, body = self._request("/api/actuator/commands/next", "GET", None, what="actuator poll")
        return body if status != 204 else None

    def post_ack(self, ack: dict[str, Any]) -> None:
        ack.setdefault("protocol_version", 1)
        ack.setdefault("timestamp", utc_now_iso())
        ack["signature"] = self._ack_signature(ack)
        self._request("/api/actuator/ack", "POST", ack, what="actuator ACK")

    def post_local_nack(self, rejected: CommandRejected) -> None:
        self.stats["commands_rejected_locally"] += 1
        LOG.warning("actuator command %s rejected locally: %s", rejected.command_id or "?", rejected.reason)
        self.post_ack({
            "protocol_version": 1,
            "type": "NACK",
            "command_id": rejected.command_id or "unknown",
            "asset_id": rejected.asset_id or self.config.asset_id,
            "sequence": rejected.sequence,
            "status": "REJECTED",
            "reason": rejected.reason,
            "timestamp": utc_now_iso(),
        })

    def post_heartbeat(self) -> None:
        status, body = self._request("/api/actuator/heartbeat", "POST", {}, what="actuator heartbeat")
        if isinstance(body, dict) and body.get("actuation_enabled") is False and body.get("detail"):
            LOG.debug("actuation currently disabled by ARES: %s", body["detail"])

    def post_device_event(self, event: str, reading: Optional[ArduinoReading] = None) -> None:
        """Forward a firmware safety event as a NACK-style report so ARES audits it as a SECURITY event."""

        self.stats["events"] += 1
        LOG.warning("Arduino event: %s", event)
        active = self._active_command
        if active is None:
            return
        # The device dropped its target on its own (sensor loss, watchdog); the lease is gone.
        self._active_command = None
        self.stats["lease_lost"] += 1
        self.post_ack({
            "protocol_version": 1,
            "type": "NACK",
            "command_id": active["command_id"],
            "asset_id": active["asset_id"],
            "sequence": active["sequence"],
            "status": "REJECTED",
            "reason": f"ARDUINO_{event}",
            "timestamp": utc_now_iso(),
        })

    def _read_reply(self, port: Any, command_id: str, deadline: float) -> Optional[dict[str, Any]]:
        """Read serial lines until a JSON reply for command_id arrives; telemetry lines seen meanwhile are still forwarded."""

        while time.monotonic() < deadline:
            line = port.readline().decode("ascii", errors="replace").strip()
            if not line:
                continue
            if line.startswith("{"):
                try:
                    response = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if response.get("command_id") == command_id:
                    return response
                continue
            self._handle_text_line(line)
        return None

    def dispatch_command(self, port: Any, raw: dict[str, Any]) -> None:
        try:
            command = self.parse_command(raw)
        except CommandRejected as rejected:
            self.post_local_nack(rejected)
            return
        port.write((json.dumps(raw, separators=(",", ":")) + "\n").encode("ascii"))
        self.stats["commands_sent"] += 1
        response = self._read_reply(port, command.command_id, time.monotonic() + self.config.request_timeout_s)
        if response is None:
            self.post_local_nack(CommandRejected("BRIDGE_ARDUINO_ACK_TIMEOUT", command.command_id, command.sequence, command.asset_id))
            return
        response.setdefault("protocol_version", 1)
        response.setdefault("asset_id", command.asset_id)
        response.setdefault("sequence", command.sequence)
        response["timestamp"] = utc_now_iso()  # the Arduino has no clock
        accepted = response.get("type") == "ACK" and response.get("status") == "ACCEPTED"
        if not accepted:
            self.stats["nacks"] += 1
        self.post_ack(response)
        if accepted:
            self._last_command_sequence = command.sequence
            self._last_target_rpm = command.target_rpm
            self._active_command = raw.copy() if command.command == "SET_RPM" else None
            self._last_keepalive = time.monotonic()

    def send_keepalive(self, port: Any) -> None:
        """Refresh only the currently accepted ARES command's Arduino lease and read the reply."""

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
        reply = self._read_reply(port, active["command_id"], time.monotonic() + self.config.keepalive_reply_timeout_s)
        if reply is not None and reply.get("type") == "NACK":
            self.handle_keepalive_nack(reply)

    def handle_keepalive_nack(self, reply: dict[str, Any]) -> None:
        """The Arduino no longer holds our lease (reset or watchdog). Stop refreshing and tell ARES."""

        active = self._active_command
        self._active_command = None
        self.stats["lease_lost"] += 1
        LOG.warning("Arduino rejected keepalive (%s); lease lost, awaiting a new ARES command", reply.get("reason"))
        if active is not None:
            self.post_ack({
                "protocol_version": 1,
                "type": "NACK",
                "command_id": active["command_id"],
                "asset_id": active["asset_id"],
                "sequence": active["sequence"],
                "status": "REJECTED",
                "reason": "BRIDGE_LEASE_LOST",
                "timestamp": utc_now_iso(),
            })

    def _handle_text_line(self, line: str) -> None:
        reading = parse_arduino_line(line)
        if reading is not None:
            packet = self.make_packet(reading)
            self.post_packet(packet)
            LOG.info("sent seq=%s rpm=%s pulses=%s vibration_events/sec=%s", packet["sequence_number"], reading.rpm, reading.rpm_pulses, reading.vibration_events_per_sec)
            return
        event = parse_arduino_event(line)
        if event is not None:
            self.post_device_event(event)

    # ------------------------------------------------------------------ session loop
    def open_port(self) -> Any:
        if serial is None:
            raise RuntimeError("pyserial is required; install edge_bridge/requirements.txt")
        # Best effort: keep DTR low so opening the port does not auto-reset the Uno
        # (a reset would replay the boot baseline PWM and clear the device sequence).
        port = serial.Serial()
        port.port = self.config.serial_port
        port.baudrate = self.config.baud_rate
        port.timeout = 0.1
        port.dsrdtr = False
        try:
            port.dtr = False
            port.rts = False
        except Exception:  # some drivers refuse before open
            pass
        port.open()
        try:
            port.dtr = False
            port.rts = False
            if hasattr(port, "reset_input_buffer"):
                port.reset_input_buffer()
        except Exception:
            pass
        return port

    def run_session(self) -> None:
        if self.config.using_demo_secrets:
            LOG.warning("edge bridge is using DEMO secrets; ARES will refuse actuation until ARES_EDGE_SIGNING_KEY and ARES_EDGE_API_TOKEN are set on both sides")
        # Confirm the backend is in physical mode and the token is accepted before opening the serial port.
        self.post_heartbeat()
        LOG.info("Opening Arduino serial port %s at %s baud", self.config.serial_port, self.config.baud_rate)
        with self.open_port() as port:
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
                if line.startswith("{"):
                    # Unsolicited ACK/NACK (e.g. late reply); a NACK for the active command means the lease is gone.
                    try:
                        reply = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if self._active_command and reply.get("command_id") == self._active_command.get("command_id") and reply.get("type") == "NACK":
                        self.handle_keepalive_nack(reply)
                    continue
                self._handle_text_line(line)

    def run_forever(self) -> None:
        while not self._stop:
            try:
                self.run_session()
            except KeyboardInterrupt:
                self.stop()
            except Exception as exc:  # serial and backend transport failures share reconnect behaviour
                if isinstance(exc, BackendAuthError):
                    LOG.error("edge bridge authentication error: %s", exc)
                elif isinstance(exc, BackendConfigurationError):
                    LOG.error("edge bridge configuration error: %s; set ASSET_MODE=physical and restart ARES", exc)
                LOG.warning("edge bridge connection failed: %s; retrying in %.1fs", exc, self.config.reconnect_delay_s)
                if not self._stop:
                    time.sleep(self.config.reconnect_delay_s)


def main() -> None:
    logging.basicConfig(level=os.getenv("EDGE_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    EdgeBridge(BridgeConfig.from_env()).run_forever()


if __name__ == "__main__":
    main()
