"""Prüfungen für AP-7: Compose-Datei, .env.example, Dockerfile und Sicherungsskripte.

Aus dem Projektverzeichnis:

    python3 -m unittest discover -s scripts/tests -v

Die Konfigurationsprüfungen brauchen die Docker-CLI, aber keinen Daemon. Die
Container-Prüfungen bauen das Image und starten es. Sie laufen nur mit
READ2ME_DOCKER_TESTS=1 und brauchen einen erreichbaren Docker-Daemon.

Nicht prüfbar hier: HTTPS und WebSocket hinter Traefik. Das geht nur auf dem
Server, der WebSocket-Teil zusätzlich erst nach AP-4.
"""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
import uuid
from contextlib import closing
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"

# Alle Variablen aus der Tabelle in AP-7. In den Tests werden sie aus der
# Umgebung entfernt, damit nur die .env des jeweiligen Falls wirkt.
SPEC_VARIABLES = {
    "DOMAIN",
    "BASE_URL",
    "OWNER_TOKEN",
    "INVITE_TTL_HOURS",
    "DATA_DIR",
    "PROXY_NETWORK",
    "TRAEFIK_ENTRYPOINT",
    "TRAEFIK_CERTRESOLVER",
    "FORWARDED_ALLOW_IPS",
    "READ2ME_IMAGE",
}

HEALTH_CHECK = (
    "import urllib.request; "
    "print(urllib.request.urlopen('http://127.0.0.1:8000/health').read().decode())"
)

# Öffnet im Container zwei Verbindungen (AP-19): ein join mit 4096 Byte, dann eins mit 4097.
# Ausgegeben wird je Größe, was der Server geantwortet hat und mit welchem Code er schloss.
WS_LIMIT_CHECK = """
import asyncio
import json

import websockets

URL = "ws://127.0.0.1:8000/ws/unbekannt"


def join_of(size):
    head = '{"type": "join", "token": "'
    tail = '"}'
    return head + "x" * (size - len(head) - len(tail)) + tail


async def probe(size):
    messages = []
    async with websockets.connect(URL) as ws:
        try:
            await ws.send(join_of(size))
            while True:
                messages.append(json.loads(await ws.recv()))
        except websockets.ConnectionClosed as closed:
            return {"messages": messages, "close": closed.rcvd.code if closed.rcvd else None}


async def main():
    async with asyncio.timeout(10):
        return {size: await probe(size) for size in (4096, 4097)}


print(json.dumps(asyncio.run(main())))
"""

# Ersatz für docker: protokolliert "compose <befehl>" und führt exec/run mit dem
# Python-Code aus dem letzten Argument lokal aus. Mit PY und DATA_DIR gesteuert.
SHIM_DOCKER = """#!/bin/sh
echo "$1 $2" >> "$CALLS"
case "$2" in
    exec|run)
        for arg; do code=$arg; done
        exec "$PY" -c "$code" ;;
esac
"""

# Falls ein Skript die sqlite3-Kommandozeile aufruft, landet das im Protokoll.
SHIM_SQLITE3 = """#!/bin/sh
echo sqlite3 >> "$CALLS"
exit 1
"""


def example_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in (ROOT / ".env.example").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line and not line.startswith("#"):
            key, _, value = line.partition("=")
            values[key] = value
    return values


def env_text(values: dict[str, str]) -> str:
    return "".join(f"{key}={value}\n" for key, value in values.items())


def env_with(**overrides: str) -> str:
    values = example_env()
    values.update(overrides)
    return env_text(values)


def clean_environ() -> dict[str, str]:
    return {key: value for key, value in os.environ.items() if key not in SPEC_VARIABLES}


def compose_config(env_file: str) -> dict[str, Any]:
    """Löst docker-compose.yml mit der gegebenen .env auf. Braucht keinen Daemon."""
    with tempfile.TemporaryDirectory() as tmp:
        shutil.copy(ROOT / "docker-compose.yml", Path(tmp) / "docker-compose.yml")
        (Path(tmp) / ".env").write_text(env_file, encoding="utf-8")
        result = subprocess.run(
            ["docker", "compose", "-p", "read2me-config", "config", "--format", "json"],
            cwd=tmp,
            env=clean_environ(),
            capture_output=True,
            text=True,
            check=True,
        )
    config: dict[str, Any] = json.loads(result.stdout)
    return config


class StaticFileTests(unittest.TestCase):
    def test_env_example_lists_every_spec_variable(self) -> None:
        self.assertEqual(set(example_env()), SPEC_VARIABLES)

    def test_env_example_owner_token_is_placeholder(self) -> None:
        self.assertTrue(example_env()["OWNER_TOKEN"].startswith("ERSETZEN"))

    def test_dockerfile_cmd_runs_uvicorn_with_proxy_ws_and_no_access_log(self) -> None:
        text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        cmd_line = next(line for line in text.splitlines() if line.startswith("CMD "))
        cmd: list[str] = json.loads(cmd_line.removeprefix("CMD "))
        self.assertEqual(cmd[:2], ["sh", "-c"])
        for part in (
            "exec uvicorn app.main:app",
            "--proxy-headers",
            '--forwarded-allow-ips "$FORWARDED_ALLOW_IPS"',
            "--ws-ping-interval 20",
            "--ws-max-size 4096",
            "--no-access-log",
        ):
            self.assertIn(part, cmd[2])

    def test_dockerfile_defaults_forwarded_allow_ips_to_star(self) -> None:
        text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn('FORWARDED_ALLOW_IPS="*"', text)

    def test_dockerfile_mounts_uv_only_for_uv_sync(self) -> None:
        text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertNotIn("COPY --from=ghcr.io/astral-sh/uv", text)
        self.assertNotIn("/usr/local/bin/uv", text)
        # Fortsetzungszeilen zusammenziehen, damit das RUN als Ganzes zu prüfen ist.
        instructions = text.replace("\\\n", " ").splitlines()
        sync = [line for line in instructions if "uv sync" in line and line.startswith("RUN ")]
        self.assertEqual(len(sync), 1)
        self.assertIn("--mount=from=ghcr.io/astral-sh/uv:", sync[0])

    def test_dockerfile_passes_the_version_to_frontend_build_and_server(self) -> None:
        text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        # Fortsetzungszeilen zusammenziehen; Kommentare und Leerzeilen fallen weg.
        instructions = [
            line.strip()
            for line in text.replace("\\\n", " ").splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
        arg = "ARG READ2ME_VERSION=dev"
        self.assertEqual(instructions.count(arg), 2)
        stages = [i for i, line in enumerate(instructions) if line.startswith("FROM ")]
        self.assertEqual(len(stages), 2)

        # Erste Stufe: direkt vor dem Bau, damit `npm ci` im Cache bleibt.
        build = instructions.index("RUN npm run build")
        self.assertEqual(
            instructions[build - 2 : build],
            [arg, "ENV VITE_READ2ME_VERSION=$READ2ME_VERSION"],
        )
        self.assertLess(instructions.index("RUN npm ci"), build - 2)

        # Zweite Stufe: nach dem Frontend, damit `uv sync` und `apt-get` im Cache bleiben.
        copy = next(
            i for i, line in enumerate(instructions) if line.startswith("COPY --from=frontend")
        )
        self.assertEqual(
            instructions[copy + 1 : copy + 3],
            [arg, "ENV READ2ME_VERSION=$READ2ME_VERSION"],
        )
        for before in ("apt-get install", "uv sync"):
            position = next(i for i, line in enumerate(instructions) if before in line)
            self.assertLess(position, copy, before)
        self.assertGreater(copy, stages[1])

    def test_version_is_not_in_compose_env_example_or_ci_build(self) -> None:
        # Die Version steckt im Image, nicht in .env; jeder andere Bau heißt dev.
        for name in ("docker-compose.yml", ".env.example", ".github/workflows/ci.yml"):
            text = (ROOT / name).read_text(encoding="utf-8")
            self.assertNotIn("READ2ME_VERSION", text, name)
            self.assertNotIn("build-args", text, name)

    def test_dockerfile_copies_alembic_and_installs_no_extra_packages(self) -> None:
        text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("COPY backend/alembic.ini ./", text)
        self.assertIn("COPY backend/alembic ./alembic", text)
        self.assertNotRegex(text, r"apk add|pip install")
        # Einzige Systempakete: Tesseract mit deutschem Sprachpaket für die Texterkennung
        # (AP-13), ohne empfohlene Zusatzpakete und ohne liegengebliebene Paketlisten.
        installs = [
            line.split("apt-get install", 1)[1]
            for line in text.splitlines()
            if "apt-get install" in line
        ]
        self.assertEqual(len(installs), 1)
        packages = [
            word
            for word in installs[0].split()
            if not word.startswith("-") and word not in {"\\", "&&"}
        ]
        self.assertEqual(packages, ["tesseract-ocr", "tesseract-ocr-deu"])
        self.assertIn("--no-install-recommends", installs[0])
        self.assertIn("rm -rf /var/lib/apt/lists/*", text)


@unittest.skipUnless(shutil.which("docker"), "Docker-CLI fehlt")
class ComposeConfigTests(unittest.TestCase):
    def test_single_service_without_published_ports(self) -> None:
        config = compose_config(env_with())
        self.assertEqual(list(config["services"]), ["read2me"])
        self.assertNotIn("ports", config["services"]["read2me"])

    def test_service_restarts_unless_stopped(self) -> None:
        config = compose_config(env_with())
        self.assertEqual(config["services"]["read2me"]["restart"], "unless-stopped")

    def test_image_from_read2me_image_or_local_default(self) -> None:
        commented = env_with().replace("READ2ME_IMAGE=", "#READ2ME_IMAGE=")
        cases = {
            "aus .env": (env_with(), "ghcr.io/cooling75/read2me:1.0.0"),
            "auskommentiert": (commented, "read2me:local"),
            "leer": (env_with(READ2ME_IMAGE=""), "read2me:local"),
        }
        for name, (env_file, image) in cases.items():
            with self.subTest(name):
                self.assertEqual(compose_config(env_file)["services"]["read2me"]["image"], image)

    def test_traefik_labels_follow_env_values(self) -> None:
        env_file = env_with(
            DOMAIN="foto.example.org",
            TRAEFIK_ENTRYPOINT="web",
            TRAEFIK_CERTRESOLVER="myresolver",
            PROXY_NETWORK="edge",
        )
        labels = compose_config(env_file)["services"]["read2me"]["labels"]
        self.assertEqual(
            labels,
            {
                "traefik.enable": "true",
                "traefik.http.routers.read2me.rule": "Host(`foto.example.org`)",
                "traefik.http.routers.read2me.entrypoints": "web",
                "traefik.http.routers.read2me.tls.certresolver": "myresolver",
                "traefik.http.services.read2me.loadbalancer.server.port": "8000",
                "traefik.docker.network": "edge",
            },
        )

    def test_proxy_network_is_external_under_env_name(self) -> None:
        config = compose_config(env_with(PROXY_NETWORK="edge"))
        self.assertEqual(config["services"]["read2me"]["networks"].keys(), {"proxy"})
        self.assertEqual(config["networks"]["proxy"]["name"], "edge")
        self.assertTrue(config["networks"]["proxy"]["external"])

    def test_data_volume_is_mounted_at_data_dir(self) -> None:
        config = compose_config(env_with(DATA_DIR="/srv/data"))
        volumes = config["services"]["read2me"]["volumes"]
        self.assertEqual([v["target"] for v in volumes if v["type"] == "volume"], ["/srv/data"])


def make_data(data: Path, title: str) -> None:
    """Kleiner Datenstand mit WAL-Modus, damit auch der WAL-Pfad des Restores läuft."""
    (data / "books" / "b1").mkdir(parents=True)
    (data / "books" / "b1" / "0_480.webp").write_bytes(b"bild-1")
    with closing(sqlite3.connect(data / "read2me.db")) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("CREATE TABLE book (id TEXT PRIMARY KEY, title TEXT NOT NULL)")
        db.execute("INSERT INTO book VALUES ('b1', ?)", (title,))
        db.commit()


def state(data: Path) -> tuple[list[str], dict[str, bytes]]:
    """Logischer Datenstand: SQL-Dump der Datenbank und Inhalt von books/."""
    with closing(sqlite3.connect(data / "read2me.db")) as db:
        dump = list(db.iterdump())
    files = {
        path.relative_to(data).as_posix(): path.read_bytes()
        for path in sorted((data / "books").rglob("*"))
        if path.is_file()
    }
    return dump, files


class BackupRestoreTests(unittest.TestCase):
    """Führt die echten Skripte aus. docker wird durch ein Shim ersetzt."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="read2me-ap7-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.data = self.tmp / "data"
        self.out = self.tmp / "out"
        self.calls_file = self.tmp / "calls.log"
        bin_dir = self.tmp / "bin"
        bin_dir.mkdir()
        for name, body in (("docker", SHIM_DOCKER), ("sqlite3", SHIM_SQLITE3)):
            path = bin_dir / name
            path.write_text(body, encoding="utf-8")
            path.chmod(0o755)
        self.env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "PY": sys.executable,
            "CALLS": str(self.calls_file),
            "DATA_DIR": str(self.data),
        }
        make_data(self.data, "Alpha")

    def run_script(
        self, name: str, *args: str, stdin: str = ""
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(SCRIPTS / name), *args],
            env=self.env,
            cwd=self.tmp,
            input=stdin,
            capture_output=True,
            text=True,
        )

    def calls(self) -> list[str]:
        if not self.calls_file.exists():
            return []
        return self.calls_file.read_text(encoding="utf-8").splitlines()

    def archive(self) -> Path:
        archives = sorted(self.out.glob("read2me-*.tar.gz"))
        self.assertEqual(len(archives), 1)
        return archives[0]

    def test_backup_writes_dated_archive_with_database_and_books(self) -> None:
        result = self.run_script("backup.sh", str(self.out))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(self.archive().name, r"^read2me-\d{8}-\d{6}\.tar\.gz$")
        with tarfile.open(self.archive()) as tar:
            names = tar.getnames()
        self.assertIn("read2me.db", names)
        self.assertIn("books/b1/0_480.webp", names)
        self.assertEqual(self.calls(), ["compose exec"])

    def test_backup_resolves_relative_target_from_callers_directory(self) -> None:
        result = self.run_script("backup.sh", "rel")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(list((self.tmp / "rel").glob("read2me-*.tar.gz"))), 1)

    def test_backup_without_database_fails_and_leaves_no_archive(self) -> None:
        (self.data / "read2me.db").unlink()
        result = self.run_script("backup.sh", str(self.out))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.out.glob("*.tar.gz")), [])

    def test_restore_brings_back_the_backed_up_state(self) -> None:
        self.assertEqual(self.run_script("backup.sh", str(self.out)).returncode, 0)
        before = state(self.data)
        archive = self.archive()

        # Der Stand ändert sich zwischen Sicherung und Zurückspielen.
        with closing(sqlite3.connect(self.data / "read2me.db")) as db:
            db.execute("INSERT INTO book VALUES ('b2', 'Beta')")
            db.commit()
        (self.data / "books" / "b1" / "0_480.webp").unlink()
        (self.data / "books" / "b2").mkdir()
        (self.data / "books" / "b2" / "0_480.webp").write_bytes(b"neu")
        self.assertNotEqual(state(self.data), before)

        result = self.run_script("restore.sh", str(archive), stdin="j\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(state(self.data), before)
        # Die Instanz wird vor dem Ersetzen angehalten und danach wieder gestartet.
        self.assertEqual(
            self.calls(), ["compose exec", "compose stop", "compose run", "compose up"]
        )

    def test_restore_refuses_archive_without_database(self) -> None:
        (self.tmp / "x.txt").write_text("x", encoding="utf-8")
        bad = self.tmp / "ohne-db.tar.gz"
        with tarfile.open(bad, "w:gz") as tar:
            tar.add(self.tmp / "x.txt", arcname="x.txt")
        before = state(self.data)
        result = self.run_script("restore.sh", str(bad), stdin="j\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.calls(), [])
        self.assertEqual(state(self.data), before)

    def test_restore_declined_changes_nothing(self) -> None:
        self.assertEqual(self.run_script("backup.sh", str(self.out)).returncode, 0)
        before = state(self.data)
        result = self.run_script("restore.sh", str(self.archive()), stdin="n\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.calls(), ["compose exec"])
        self.assertEqual(state(self.data), before)

    def test_restore_keeps_state_when_archive_database_is_corrupt(self) -> None:
        self.assertEqual(self.run_script("backup.sh", str(self.out)).returncode, 0)
        before = state(self.data)
        bad_dir = self.tmp / "bad"
        bad_dir.mkdir()
        (bad_dir / "read2me.db").write_bytes(b"kein sqlite" * 400)
        bad = self.tmp / "bad.tar.gz"
        with tarfile.open(bad, "w:gz") as tar:
            tar.add(bad_dir / "read2me.db", arcname="read2me.db")

        result = self.run_script("restore.sh", str(bad), stdin="j\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(
            self.calls(), ["compose exec", "compose stop", "compose run", "compose up"]
        )
        self.assertEqual(state(self.data), before)


@unittest.skipUnless(
    os.environ.get("READ2ME_DOCKER_TESTS") == "1",
    "nur mit READ2ME_DOCKER_TESTS=1: baut das Image und startet einen Container",
)
class DockerRuntimeTests(unittest.TestCase):
    project: str
    network: str
    image: str
    workdir: Path
    health_body: str

    @classmethod
    def setUpClass(cls) -> None:
        suffix = uuid.uuid4().hex[:8]
        cls.project = f"read2me-test-{suffix}"
        cls.network = f"read2me-test-net-{suffix}"
        cls.image = f"read2me-test:{suffix}"
        cls.workdir = Path(tempfile.mkdtemp(prefix="read2me-docker-"))
        cls.addClassCleanup(shutil.rmtree, cls.workdir, True)

        for name in ("Dockerfile", ".dockerignore", "docker-compose.yml"):
            shutil.copy(ROOT / name, cls.workdir / name)
        ignore = shutil.ignore_patterns(
            "node_modules", "dist", ".venv", "__pycache__", ".*_cache", "data"
        )
        for name in ("backend", "frontend"):
            shutil.copytree(ROOT / name, cls.workdir / name, ignore=ignore)
        values = example_env()
        values.update(
            DOMAIN="localhost",
            BASE_URL="http://localhost",
            OWNER_TOKEN="test-owner-token",
            PROXY_NETWORK=cls.network,
            READ2ME_IMAGE=cls.image,
        )
        (cls.workdir / ".env").write_text(env_text(values), encoding="utf-8")

        subprocess.run(
            ["docker", "network", "create", cls.network], check=True, capture_output=True
        )
        cls.addClassCleanup(
            subprocess.run, ["docker", "network", "rm", cls.network], capture_output=True
        )
        cls.addClassCleanup(subprocess.run, ["docker", "rmi", "-f", cls.image], capture_output=True)
        cls.addClassCleanup(cls.compose, "down", "-v", "--remove-orphans")
        cls.compose("up", "-d", "--build")
        cls.health_body = cls.wait_for_health()

    @classmethod
    def compose(cls, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["docker", "compose", "-p", cls.project, *args],
            cwd=cls.workdir,
            env=clean_environ(),
            capture_output=True,
            text=True,
            check=True,
        )

    @classmethod
    def wait_for_health(cls) -> str:
        deadline = time.monotonic() + 60
        while True:
            try:
                return cls.compose("exec", "-T", "read2me", "python", "-c", HEALTH_CHECK).stdout
            except subprocess.CalledProcessError:
                if time.monotonic() > deadline:
                    raise
                time.sleep(1)

    def test_health_is_ok_and_database_was_created_on_empty_volume(self) -> None:
        self.assertEqual(json.loads(self.health_body), {"status": "ok"})
        self.compose("exec", "-T", "read2me", "test", "-f", "/data/read2me.db")

    def test_image_has_no_uv(self) -> None:
        with self.assertRaises(subprocess.CalledProcessError) as raised:
            self.compose("exec", "-T", "read2me", "sh", "-c", "command -v uv")
        self.assertEqual(raised.exception.stdout, "")

    def test_no_published_ports(self) -> None:
        ps = self.compose("ps", "--format", "json").stdout.strip()
        if ps.startswith("["):
            rows = json.loads(ps)
        else:
            rows = [json.loads(line) for line in ps.splitlines() if line.strip()]
        self.assertEqual(len(rows), 1)
        published = [p for p in rows[0].get("Publishers") or [] if p.get("PublishedPort")]
        self.assertEqual(published, [])

    def test_uvicorn_runs_with_the_image_flags(self) -> None:
        cmdline = self.compose(
            "exec", "-T", "read2me", "sh", "-c", "tr '\\0' ' ' < /proc/1/cmdline"
        ).stdout
        for flag in (
            "--proxy-headers",
            "--forwarded-allow-ips",
            "--ws-ping-interval 20",
            "--ws-max-size 4096",
            "--no-access-log",
        ):
            self.assertIn(flag, cmdline)

    def test_ws_message_limit_is_4096_bytes(self) -> None:
        result = json.loads(
            self.compose("exec", "-T", "read2me", "python", "-c", WS_LIMIT_CHECK).stdout
        )
        self.assertEqual(
            result["4096"],
            {"messages": [{"type": "error", "code": "invalid_token"}], "close": 1000},
        )
        self.assertEqual(result["4097"], {"messages": [], "close": 1009})

    def test_log_has_exactly_one_startup_entry_with_version_dev(self) -> None:
        logs = self.compose("logs", "--no-color", "read2me").stdout
        entries = [json.loads(line[line.index("{") :]) for line in logs.splitlines() if "{" in line]
        startups = [entry for entry in entries if entry.get("event") == "startup"]
        self.assertEqual(len(startups), 1)
        self.assertEqual(startups[0]["version"], "dev")
        self.assertEqual([e for e in entries if e is not startups[0] and "version" in e], [])
        env = self.compose("exec", "-T", "read2me", "printenv", "READ2ME_VERSION").stdout
        self.assertEqual(env.strip(), "dev")

    def test_no_access_log_lines_after_a_request(self) -> None:
        logs = self.compose("logs", "--no-color", "read2me").stdout
        self.assertNotIn("GET /health", logs)


if __name__ == "__main__":
    unittest.main()
