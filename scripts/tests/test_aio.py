"""Prüfungen für AP-10: All-in-One-Betrieb mit Caddy (docker-compose.aio.yml, Caddyfile).

Aus dem Projektverzeichnis:

    python3 -m unittest discover -s scripts/tests -p test_aio.py -v

Die Konfigurationsprüfungen brauchen die Docker-CLI, aber keinen Daemon. Die Prüfungen gegen
einen echten Stapel bauen das Image und starten es zusammen mit Caddy. Sie laufen nur mit
READ2ME_DOCKER_TESTS=1, brauchen einen erreichbaren Docker-Daemon und die freien Ports 80 und
443 (TCP und UDP) auf dem Rechner. Sind sie belegt, wird übersprungen, mit Hinweis. In der CI
(CI=true) schlägt der Test dann fehl.

Nur Standardbibliothek wie test_deploy.py: Der Job `deploy` startet diese Tests mit dem
python3 des Runners. Für `localhost` stellt Caddy das Zertifikat aus seiner eigenen
Zertifizierungsstelle aus, ohne Internet. Der Test vertraut ihrer Wurzel über einen eigenen
ssl-Kontext.

Nicht prüfbar hier: ein Zertifikat von Let's Encrypt für eine echte Domain und eine Sitzung von
fünf Minuten zwischen zwei Geräten. Das geht nur auf einem frischen Server.
"""

import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import sqlite3
import ssl
import struct
import subprocess
import tarfile
import tempfile
import time
import unittest
import uuid
import zlib
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any, ClassVar

from test_deploy import ROOT, clean_environ, compose_config, env_text, env_with, example_env

AIO_FILE = "docker-compose.aio.yml"
HOST = "localhost"
# Die Wurzel der eigenen Zertifizierungsstelle von Caddy, im Container.
CADDY_ROOT_CERTIFICATE = "/data/caddy/pki/authorities/local/root.crt"
WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
JSON_HEADERS = {"Content-Type": "application/json"}
PORT_IN_USE = re.compile(r"address already in use|port is already allocated|ports are not", re.I)


def aio_environ() -> dict[str, str]:
    """Umgebung ohne die Variablen von read2me und ohne COMPOSE_*: Nur die .env des Falls wirkt."""
    return {key: value for key, value in clean_environ().items() if not key.startswith("COMPOSE_")}


def aio_config(env_file: str) -> dict[str, Any]:
    """Löst die Compose-Datei auf, die `.env` mit COMPOSE_FILE wählt, ohne -f und ohne Daemon.

    Im Verzeichnis liegen beide Dateien: Ohne COMPOSE_FILE nähme Compose docker-compose.yml.
    """
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("docker-compose.yml", AIO_FILE, "Caddyfile"):
            shutil.copy(ROOT / name, Path(tmp) / name)
        (Path(tmp) / ".env").write_text(env_file, encoding="utf-8")
        result = subprocess.run(
            ["docker", "compose", "-p", "read2me-config", "config", "--format", "json"],
            cwd=tmp,
            env=aio_environ(),
            capture_output=True,
            text=True,
            check=True,
        )
    config: dict[str, Any] = json.loads(result.stdout)
    return config


def caddyfile_directives() -> str:
    """Das Caddyfile ohne Kommentare, Leerraum zu einem Leerzeichen zusammengezogen."""
    lines = (ROOT / "Caddyfile").read_text(encoding="utf-8").splitlines()
    code = "\n".join(line for line in lines if not line.lstrip().startswith("#"))
    return re.sub(r"\s+", " ", code).strip()


class StaticFileTests(unittest.TestCase):
    def test_caddyfile_is_one_site_with_the_reverse_proxy_and_nothing_else(self) -> None:
        self.assertEqual(caddyfile_directives(), "{$DOMAIN} { reverse_proxy read2me:8000 }")

    def test_caddyfile_has_neither_log_nor_trusted_proxies(self) -> None:
        # Ohne log kein Zugriffsprotokoll, also keine Einladungstoken in Pfaden im Log. Ohne
        # trusted_proxies ersetzt Caddy einen mitgeschickten X-Forwarded-For.
        directives = caddyfile_directives()
        self.assertIsNone(re.search(r"\blog\b", directives))
        self.assertNotIn("trusted_proxies", directives)

    def test_compose_file_is_not_a_read2me_variable(self) -> None:
        self.assertNotIn("COMPOSE_FILE", example_env())
        self.assertNotIn("COMPOSE_FILE", (ROOT / ".env.example").read_text(encoding="utf-8"))


@unittest.skipUnless(shutil.which("docker"), "Docker-CLI fehlt")
class ComposeConfigTests(unittest.TestCase):
    config: ClassVar[dict[str, Any]]
    traefik: ClassVar[dict[str, Any]]

    @classmethod
    def setUpClass(cls) -> None:
        cls.config = aio_config(env_with(COMPOSE_FILE=AIO_FILE))
        cls.traefik = compose_config(env_with())

    def test_compose_file_in_env_selects_the_aio_file_without_dash_f(self) -> None:
        self.assertEqual(set(self.config["services"]), {"read2me", "caddy"})
        self.assertEqual(set(self.traefik["services"]), {"read2me"})

    def test_only_caddy_publishes_ports_80_443_and_443_udp(self) -> None:
        self.assertNotIn("ports", self.config["services"]["read2me"])
        published = {
            (int(port["published"]), port["target"], port["protocol"])
            for port in self.config["services"]["caddy"]["ports"]
        }
        self.assertEqual(published, {(80, 80, "tcp"), (443, 443, "tcp"), (443, 443, "udp")})
        self.assertEqual(len(self.config["services"]["caddy"]["ports"]), 3)

    def test_read2me_has_service_name_image_and_volume_of_the_traefik_file(self) -> None:
        ours = self.config["services"]["read2me"]
        theirs = self.traefik["services"]["read2me"]
        for key in ("image", "restart"):
            self.assertEqual(ours[key], theirs[key], key)
        # Der Pfad des Build-Kontexts hängt vom Verzeichnis ab, in dem aufgelöst wurde.
        self.assertEqual(
            {k: v for k, v in ours["build"].items() if k != "context"},
            {k: v for k, v in theirs["build"].items() if k != "context"},
        )
        self.assertEqual(ours["volumes"], theirs["volumes"])
        self.assertEqual([v["source"] for v in ours["volumes"]], ["read2me-data"])
        # COMPOSE_FILE steht nur in der .env des Falls und kommt über env_file in die Umgebung.
        environment = {k: v for k, v in ours["environment"].items() if k != "COMPOSE_FILE"}
        self.assertEqual(environment, theirs["environment"])

    def test_read2me_has_no_traefik_labels_and_no_external_network(self) -> None:
        self.assertNotIn("labels", self.config["services"]["read2me"])
        self.assertEqual(set(self.config["networks"]), {"default"})
        self.assertFalse(self.config["networks"]["default"].get("external"))

    def test_caddy_environment_has_domain_but_not_owner_token(self) -> None:
        caddy = self.config["services"]["caddy"]
        self.assertEqual(caddy["environment"], {"DOMAIN": example_env()["DOMAIN"]})
        self.assertNotIn("env_file", caddy)
        serialized = json.dumps(caddy)
        self.assertNotIn("OWNER_TOKEN", serialized)
        self.assertNotIn(example_env()["OWNER_TOKEN"], serialized)

    def test_caddy_image_is_an_exact_version_2(self) -> None:
        self.assertRegex(self.config["services"]["caddy"]["image"], r"^caddy:2\.\d+\.\d+$")

    def test_caddy_restarts_depends_on_read2me_and_mounts_caddyfile_read_only(self) -> None:
        caddy = self.config["services"]["caddy"]
        self.assertEqual(caddy["restart"], "unless-stopped")
        self.assertEqual(set(caddy["depends_on"]), {"read2me"})
        mounts = {v["target"]: v for v in caddy["volumes"]}
        self.assertEqual(set(mounts), {"/etc/caddy/Caddyfile", "/data", "/config"})
        self.assertEqual(mounts["/etc/caddy/Caddyfile"]["type"], "bind")
        self.assertTrue(mounts["/etc/caddy/Caddyfile"]["read_only"])
        self.assertTrue(mounts["/etc/caddy/Caddyfile"]["source"].endswith("/Caddyfile"))
        self.assertEqual(mounts["/data"]["source"], "caddy-data")
        self.assertEqual(mounts["/config"]["source"], "caddy-config")


def port_in_use(port: int, kind: int) -> bool:
    """Ist der Port auf dem Rechner belegt? Docker würde ihn an alle Adressen binden."""
    with socket.socket(socket.AF_INET, kind) as probe:
        try:
            probe.bind(("0.0.0.0", port))
        except PermissionError:
            # Ohne Rechte für Ports unter 1024 lässt sich nur noch prüfen, ob jemand lauscht.
            if kind != socket.SOCK_STREAM:
                return False
            try:
                socket.create_connection(("127.0.0.1", port), timeout=1).close()
            except OSError:
                return False
            return True
        except OSError:
            return True
    return False


def ports_in_use() -> list[str]:
    ports = ((80, socket.SOCK_STREAM, "80/tcp"), (443, socket.SOCK_STREAM, "443/tcp"))
    ports += ((443, socket.SOCK_DGRAM, "443/udp"),)
    return [name for port, kind, name in ports if port_in_use(port, kind)]


def unavailable(reason: str) -> None:
    """Überspringt den Test. In der CI schlägt er stattdessen fehl."""
    message = f"{reason} Der Test braucht die Ports 80 und 443 (TCP und UDP)."
    if os.environ.get("CI") == "true":
        raise AssertionError(message)
    raise unittest.SkipTest(message)


def png(width: int, height: int) -> bytes:
    """Ein einfarbiges PNG, nur mit zlib und struct."""

    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(kind + payload))
        return struct.pack(">I", len(payload)) + kind + payload + crc

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    rows = (b"\x00" + bytes((64, 128, 192)) * width) * height
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows, 9))
        + chunk(b"IEND", b"")
    )


@dataclass(frozen=True)
class Response:
    status: int
    headers: http.client.HTTPMessage
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body)


@dataclass(frozen=True)
class Started:
    """Eine laufende Sitzung: das Buch, ihre Kennung und die beiden Token."""

    book_id: str
    title: str
    session_id: str
    reader_token: str
    listener_token: str


class WebSocket:
    """Ein kleiner WebSocket-Client über ssl und socket, nach dem Muster von `_handshake` in
    backend/tests/test_limits.py. Er antwortet auf jeden Ping des Servers mit einem Pong."""

    def __init__(self, host: str, port: int, path: str, context: ssl.SSLContext) -> None:
        raw = socket.create_connection((host, port), timeout=10)
        self._sock = context.wrap_socket(raw, server_hostname=host)
        self._buffer = bytearray()
        self.pings = 0
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            f"GET {path} HTTP/1.1\r\nHost: {host}\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        self._sock.sendall(request.encode())
        while b"\r\n\r\n" not in self._buffer:
            self._fill(len(self._buffer) + 1)
        head, _, rest = bytes(self._buffer).partition(b"\r\n\r\n")
        self._buffer = bytearray(rest)
        lines = head.decode("latin-1").split("\r\n")
        if not lines[0].startswith("HTTP/1.1 101"):
            raise AssertionError(f"Kein Wechsel auf WebSocket: {lines[0]}")
        accepted = base64.b64encode(hashlib.sha1((key + WEBSOCKET_GUID).encode()).digest()).decode()
        if f"sec-websocket-accept: {accepted}".lower() not in (line.lower() for line in lines):
            raise AssertionError("Sec-WebSocket-Accept stimmt nicht")

    def __enter__(self) -> "WebSocket":
        return self

    def __exit__(self, *exc: object) -> None:
        try:
            self._send_frame(0x8, struct.pack(">H", 1000))
        except OSError:
            pass
        self._sock.close()

    def send(self, message: dict[str, Any]) -> None:
        self._send_frame(0x1, json.dumps(message).encode())

    def receive(self, timeout: float = 10.0) -> dict[str, Any]:
        """Die nächste Nachricht des Servers. Pings beantwortet sie unterwegs."""
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Keine Nachricht vom Server")
            self._sock.settimeout(remaining)
            message = self._handle(*self._frame())
            if message is not None:
                return message

    def idle(self, min_seconds: float, min_pings: int, limit: float) -> list[dict[str, Any]]:
        """Wartet, ohne selbst etwas zu senden, und beantwortet die Pings des Servers.

        Endet, wenn mindestens `min_seconds` vergangen sind und `min_pings` Pings kamen.
        Liefert, was der Server von sich aus schickte. Bricht die Verbindung ab, wirft sie.
        """
        started = time.monotonic()
        received: list[dict[str, Any]] = []
        while True:
            elapsed = time.monotonic() - started
            if elapsed >= min_seconds and self.pings >= min_pings:
                return received
            if elapsed >= limit:
                raise AssertionError(f"Nach {limit:.0f} s erst {self.pings} Pings")
            self._sock.settimeout(1.0)
            try:
                frame = self._frame()
            except TimeoutError:
                continue
            message = self._handle(*frame)
            if message is not None:
                received.append(message)

    def _handle(self, opcode: int, payload: bytes) -> dict[str, Any] | None:
        if opcode == 0x9:
            self.pings += 1
            self._send_frame(0xA, payload)
            return None
        if opcode == 0xA:
            return None
        if opcode == 0x1:
            message: dict[str, Any] = json.loads(payload)
            return message
        if opcode == 0x8:
            code = struct.unpack(">H", payload[:2])[0] if len(payload) >= 2 else None
            raise ConnectionError(f"Der Server hat die Verbindung geschlossen (Code {code})")
        raise AssertionError(f"Unerwartetes Frame {opcode:#x}")

    def _fill(self, count: int) -> None:
        # Der Puffer bleibt bei einem Zeitlimit erhalten; der nächste Aufruf liest weiter.
        while len(self._buffer) < count:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise ConnectionError("Die Verbindung wurde ohne Close-Frame beendet")
            self._buffer.extend(chunk)

    def _frame(self) -> tuple[int, bytes]:
        self._fill(2)
        first, second = self._buffer[0], self._buffer[1]
        length, offset = second & 0x7F, 2
        if length == 126:
            self._fill(4)
            length, offset = int.from_bytes(self._buffer[2:4], "big"), 4
        elif length == 127:
            self._fill(10)
            length, offset = int.from_bytes(self._buffer[2:10], "big"), 10
        if second & 0x80 or not first & 0x80:
            raise AssertionError("Maskiertes oder fragmentiertes Frame vom Server")
        self._fill(offset + length)
        payload = bytes(self._buffer[offset : offset + length])
        del self._buffer[: offset + length]
        return first & 0x0F, payload

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        mask = os.urandom(4)
        length = len(payload)
        if length < 126:
            header = bytes([0x80 | opcode, 0x80 | length])
        elif length < 65536:
            header = bytes([0x80 | opcode, 0x80 | 126]) + length.to_bytes(2, "big")
        else:
            header = bytes([0x80 | opcode, 0x80 | 127]) + length.to_bytes(8, "big")
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self._sock.sendall(header + mask + masked)


@unittest.skipUnless(
    os.environ.get("READ2ME_DOCKER_TESTS") == "1",
    "nur mit READ2ME_DOCKER_TESTS=1: baut das Image und startet es mit Caddy auf den Ports 80/443",
)
class AioRuntimeTests(unittest.TestCase):
    project: ClassVar[str]
    image: ClassVar[str]
    owner_token: ClassVar[str]
    workdir: ClassVar[Path]
    context: ClassVar[ssl.SSLContext]

    @classmethod
    def setUpClass(cls) -> None:
        busy = ports_in_use()
        if busy:
            unavailable(f"Auf diesem Rechner sind belegt: {', '.join(busy)}.")

        suffix = uuid.uuid4().hex[:8]
        cls.project = f"read2me-aio-test-{suffix}"
        cls.image = f"read2me-aio-test:{suffix}"
        cls.owner_token = f"aio-owner-{secrets.token_urlsafe(12)}"
        cls.workdir = Path(tempfile.mkdtemp(prefix="read2me-aio-"))
        cls.addClassCleanup(shutil.rmtree, cls.workdir, True)

        # Wie in DockerRuntimeTests, dazu beide Compose-Dateien: Dass die .env die aio-Datei
        # wählt, zeigt sich daran, dass das Ganze mit Caddy läuft. Die Skripte liegen wie im
        # Projekt in scripts/, damit sie das Projektverzeichnis finden.
        for name in ("Dockerfile", ".dockerignore", "docker-compose.yml", AIO_FILE, "Caddyfile"):
            shutil.copy(ROOT / name, cls.workdir / name)
        (cls.workdir / "scripts").mkdir()
        shutil.copy(ROOT / "scripts" / "backup.sh", cls.workdir / "scripts" / "backup.sh")
        ignore = shutil.ignore_patterns(
            "node_modules", "dist", ".venv", "__pycache__", ".*_cache", "data"
        )
        for name in ("backend", "frontend"):
            shutil.copytree(ROOT / name, cls.workdir / name, ignore=ignore)
        values = example_env()
        values.update(
            DOMAIN=HOST,
            BASE_URL=f"https://{HOST}",
            OWNER_TOKEN=cls.owner_token,
            READ2ME_IMAGE=cls.image,
            COMPOSE_FILE=AIO_FILE,
        )
        (cls.workdir / ".env").write_text(env_text(values), encoding="utf-8")

        cls.addClassCleanup(subprocess.run, ["docker", "rmi", "-f", cls.image], capture_output=True)
        cls.addClassCleanup(cls.compose, "down", "-v", "--remove-orphans")
        started = cls.compose("up", "-d", "--build", check=False)
        if started.returncode != 0:
            if PORT_IN_USE.search(started.stderr):
                unavailable("Docker konnte die Ports nicht binden.")
            raise RuntimeError(f"docker compose up scheitert:\n{started.stderr}")
        cls.context = cls.trust_caddy_root()
        cls.wait_for_https()

    @classmethod
    def compose(cls, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
        result = subprocess.run(
            ["docker", "compose", "-p", cls.project, *args],
            cwd=cls.workdir,
            env=aio_environ(),
            capture_output=True,
            text=True,
        )
        if check and result.returncode != 0:
            raise RuntimeError(f"docker compose {' '.join(args)} scheitert:\n{result.stderr}")
        return result

    @classmethod
    def trust_caddy_root(cls) -> ssl.SSLContext:
        """Ein ssl-Kontext, der nur der Wurzel von Caddy vertraut. Sie entsteht beim Start."""
        deadline = time.monotonic() + 60
        while True:
            shown = cls.compose("exec", "-T", "caddy", "cat", CADDY_ROOT_CERTIFICATE, check=False)
            if shown.returncode == 0 and "BEGIN CERTIFICATE" in shown.stdout:
                break
            if time.monotonic() > deadline:
                raise RuntimeError(f"Keine Wurzel im Container von Caddy:\n{shown.stderr}")
            time.sleep(1)
        path = cls.workdir / "caddy-root.crt"
        path.write_text(shown.stdout, encoding="utf-8")
        context = ssl.create_default_context(cafile=str(path))
        # Ab Python 3.13 prüft der Kontext streng; die Wurzel einer lokalen CA soll genügen.
        context.verify_flags &= ~ssl.VERIFY_X509_STRICT
        return context

    @classmethod
    def wait_for_https(cls) -> None:
        deadline = time.monotonic() + 60
        while True:
            try:
                if cls.request("GET", "/health").status == 200:
                    return
            except (OSError, http.client.HTTPException):
                pass
            if time.monotonic() > deadline:
                raise RuntimeError(f"https://{HOST}/health antwortet nicht")
            time.sleep(1)

    @classmethod
    def request(
        cls,
        method: str,
        path: str,
        *,
        body: bytes | str | None = None,
        headers: dict[str, str] | None = None,
        tls: bool = True,
    ) -> Response:
        connection: http.client.HTTPConnection
        if tls:
            connection = http.client.HTTPSConnection(HOST, 443, context=cls.context, timeout=30)
        else:
            connection = http.client.HTTPConnection(HOST, 80, timeout=30)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            answer = connection.getresponse()
            return Response(answer.status, answer.headers, answer.read())
        finally:
            connection.close()

    def login(self) -> Response:
        body = json.dumps({"token": self.owner_token})
        return self.request("POST", "/api/login", body=body, headers=JSON_HEADERS)

    def start_session(self) -> Started:
        """Anmelden, ein Buch mit einer Seite anlegen, eine Sitzung starten. Alles über Caddy."""
        login = self.login()
        self.assertEqual(login.status, 204)
        cookie = login.headers["Set-Cookie"].split(";", 1)[0]
        owner = {"Cookie": cookie}

        title = f"AIO-Test {uuid.uuid4().hex[:8]}"
        book = self.request(
            "POST",
            "/api/books",
            body=json.dumps({"title": title}),
            headers={**JSON_HEADERS, **owner},
        )
        self.assertEqual(book.status, 201)
        book_id = book.json()["id"]

        boundary = uuid.uuid4().hex
        upload = (
            (
                f"--{boundary}\r\n"
                'Content-Disposition: form-data; name="files"; filename="seite.png"\r\n'
                "Content-Type: image/png\r\n\r\n"
            ).encode()
            + png(64, 48)
            + f"\r\n--{boundary}--\r\n".encode()
        )
        pages = self.request(
            "POST",
            f"/api/books/{book_id}/pages",
            body=upload,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}", **owner},
        )
        self.assertEqual(pages.status, 201)

        session = self.request(
            "POST",
            "/api/sessions",
            body=json.dumps({"book_id": book_id}),
            headers={**JSON_HEADERS, **owner},
        )
        self.assertEqual(session.status, 201)
        links = session.json()
        reader_token = links["reader_url"].rsplit("/", 1)[1]
        listener_token = links["invite_url"].rsplit("/", 1)[1]
        self.assertEqual(links["reader_url"], f"https://{HOST}/invite/{reader_token}")
        self.assertEqual(links["invite_url"], f"https://{HOST}/invite/{listener_token}")
        return Started(book_id, title, links["session_id"], reader_token, listener_token)

    def join(self, started: Started) -> WebSocket:
        socket_ = WebSocket(HOST, 443, f"/ws/{started.session_id}", self.context)
        socket_.send({"type": "join", "token": started.reader_token})
        state = socket_.receive()
        self.assertEqual(
            state,
            {"type": "state", "book_id": started.book_id, "page": 0, "peers": 1, "shelf": False},
        )
        return socket_

    def fingerprint(self) -> str:
        with socket.create_connection((HOST, 443), timeout=10) as raw:
            with self.context.wrap_socket(raw, server_hostname=HOST) as tls:
                der = tls.getpeercert(binary_form=True)
        assert der is not None
        return hashlib.sha256(der).hexdigest()

    def restart_read2me(self) -> None:
        """Startet den Server neu; die Zähler der Rate Limits im Speicher sind danach leer."""
        self.compose("restart", "read2me")
        self.wait_for_https()

    def test_health_answers_over_https_and_http_redirects_to_https(self) -> None:
        health = self.request("GET", "/health")
        self.assertEqual(health.status, 200)
        self.assertEqual(health.json(), {"status": "ok"})

        redirect = self.request("GET", "/", tls=False)
        self.assertIn(redirect.status, (301, 307, 308))
        self.assertEqual(redirect.headers["Location"], f"https://{HOST}/")

    def test_login_sets_the_cookie_a_session_starts_and_join_gets_state(self) -> None:
        login = self.login()
        self.assertEqual(login.status, 204)
        attributes = {part.strip().lower() for part in login.headers["Set-Cookie"].split(";")}
        self.assertTrue(login.headers["Set-Cookie"].startswith("read2me_owner="))
        self.assertLessEqual({"httponly", "secure", "samesite=strict", "path=/"}, attributes)

        started = self.start_session()
        # Wie der Browser: die Leseansicht über den Pfad mit Token, dann die Sitzung über die API.
        page = self.request("GET", f"/invite/{started.reader_token}")
        self.assertEqual(page.status, 200)
        invite = self.request(
            "GET", "/api/invite", headers={"Authorization": f"Bearer {started.reader_token}"}
        )
        self.assertEqual(invite.status, 200)
        self.assertEqual(
            invite.json(),
            {"session_id": started.session_id, "book_id": started.book_id, "role": "reader"},
        )
        with self.join(started):
            pass

    def test_websocket_through_caddy_stays_open_90_seconds_without_a_message(self) -> None:
        started = self.start_session()
        with self.join(started) as ws:
            began = time.monotonic()
            # Mehr als vier Pings, einer alle 20 Sekunden: Das dauert gut 100 Sekunden.
            unsolicited = ws.idle(min_seconds=90, min_pings=5, limit=150)
            self.assertGreaterEqual(time.monotonic() - began, 90)
            self.assertEqual(unsolicited, [])
            self.assertGreaterEqual(ws.pings, 5)
            # Die Verbindung lebt noch: Ein wave geht an alle im Raum, auch an den Absender.
            ws.send({"type": "wave"})
            self.assertEqual(ws.receive(), {"type": "wave"})

    def test_forged_x_forwarded_for_does_not_evade_the_login_rate_limit(self) -> None:
        # Das Limit zählt je Client-Adresse. Ersetzt Caddy den mitgeschickten Header, sieht der
        # Server immer dieselbe Adresse; ergänzte er ihn nur, zählte jeder Versuch für sich.
        self.restart_read2me()
        self.addCleanup(self.restart_read2me)
        body = json.dumps({"token": "falsch"})
        statuses = [
            self.request(
                "POST",
                "/api/login",
                body=body,
                headers={**JSON_HEADERS, "X-Forwarded-For": f"203.0.113.{number}"},
            ).status
            for number in range(1, 12)
        ]
        self.assertEqual(statuses, [404] * 10 + [429])

    def test_certificate_stays_the_same_after_down_and_up(self) -> None:
        before = self.fingerprint()
        self.compose("down")  # ohne -v: Das Volume caddy-data bleibt
        self.compose("up", "-d")
        self.wait_for_https()
        self.assertEqual(self.fingerprint(), before)

    def test_backup_script_with_compose_file_in_env_saves_database_and_books(self) -> None:
        started = self.start_session()
        target = self.workdir / "sicherungen"
        # Ohne -f, wie ein Betreiber: COMPOSE_FILE kommt aus der .env im Projektverzeichnis.
        result = subprocess.run(
            ["bash", str(self.workdir / "scripts" / "backup.sh"), str(target)],
            cwd=self.workdir,
            env={**aio_environ(), "COMPOSE_PROJECT_NAME": self.project},
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        archives = list(target.glob("read2me-*.tar.gz"))
        self.assertEqual(len(archives), 1)
        with tarfile.open(archives[0]) as tar:
            names = tar.getnames()
            database = tar.extractfile("read2me.db")
            assert database is not None
            copy = self.workdir / "gesichert.db"
            copy.write_bytes(database.read())
        self.assertIn("read2me.db", names)
        self.assertIn(f"books/{started.book_id}/0_1920.webp", names)
        with closing(sqlite3.connect(copy)) as db:
            titles = [row[0] for row in db.execute("SELECT title FROM book")]
        self.assertIn(started.title, titles)

    def test_caddy_logs_contain_neither_invite_token_nor_owner_token(self) -> None:
        started = self.start_session()
        for token in (started.reader_token, started.listener_token):
            self.assertEqual(self.request("GET", f"/invite/{token}").status, 200)
        with self.join(started):
            pass

        logs = self.compose("logs", "--no-color", "caddy").stdout
        self.assertNotEqual(logs.strip(), "")
        self.assertNotIn("http.log.access", logs)
        for secret in (started.reader_token, started.listener_token, self.owner_token):
            self.assertNotIn(secret, logs)


if __name__ == "__main__":
    unittest.main()
