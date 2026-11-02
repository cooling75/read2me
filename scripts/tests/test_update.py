"""Update-Test (AP-16): Das zuletzt veröffentlichte Image legt Daten an, das neue übernimmt sie.

Aus dem Projektverzeichnis, mit erreichbarem Docker-Daemon:

    READ2ME_DOCKER_TESTS=1 READ2ME_PREVIOUS_IMAGE=ghcr.io/cooling75/read2me:latest \\
        python3 -m unittest discover -s scripts/tests -p test_update.py -v

Ohne READ2ME_DOCKER_TESTS=1 oder ohne READ2ME_PREVIOUS_IMAGE wird der Update-Test übersprungen.
Ist READ2ME_PREVIOUS_IMAGE gesetzt und das Image nicht zu holen, schlägt er fehl. Scheitert nur
`docker pull`, etwa bei einem lokal aus einem früheren Tag gebauten Image, nimmt er das lokale.

Das neue Image entsteht wie in DockerRuntimeTests aus dem Arbeitsverzeichnis. Beide Images
laufen nacheinander mit der docker-compose.yml des Arbeitsverzeichnisses auf demselben Volume.
Der Container veröffentlicht keinen Port; die Anfragen laufen per `docker compose exec`.

Ohne Docker laufen hier außerdem die Prüfungen der Release-Kette: Abschnitt in CHANGELOG.md,
Tag der Hauptversion, Rückweg in docs/betrieb.md.
"""

import base64
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
import uuid
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, ClassVar

from test_deploy import ROOT, clean_environ, env_text, example_env

HERE = Path(__file__).resolve().parent
DOCKER_TESTS = os.environ.get("READ2ME_DOCKER_TESTS") == "1"
PREVIOUS_IMAGE = os.environ.get("READ2ME_PREVIOUS_IMAGE", "")
OWNER_TOKEN = "test-owner-token"
WIDTHS = (480, 1080, 1920)
# Vorlesetext und Frage je Seite; die zweite Seite ohne Frage.
TEXTS = [
    ("Die kleine Raupe frisst sich durch einen Apfel …", "Was frisst die Raupe als Nächstes?"),
    ("Am Ende ist sie ein wunderschöner Schmetterling.", None),
]

# Der Rückweg aus docs/betrieb.md: die Kopie zurückspielen. Läuft per `docker compose run`.
RESTORE_COPY = (
    'cp "$DATA_DIR/pre-migration/{name}" "$DATA_DIR/read2me.db"'
    ' && rm -f "$DATA_DIR/read2me.db-wal" "$DATA_DIR/read2me.db-shm" "$DATA_DIR/read2me.db-journal"'
)

# Läuft im Container: eine Anfrage an den Server, beschrieben als JSON auf stdin.
REQUEST = """
import base64, json, sys, urllib.error, urllib.request
spec = json.load(sys.stdin)
body = None if spec["body"] is None else base64.b64decode(spec["body"])
url = "http://127.0.0.1:8000" + spec["path"]
request = urllib.request.Request(url, data=body, method=spec["method"], headers=spec["headers"])
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        status, kind, data = response.status, response.headers.get("Content-Type"), response.read()
except urllib.error.HTTPError as error:
    status, kind, data = error.code, error.headers.get("Content-Type"), error.read()
json.dump({"status": status, "type": kind, "body": base64.b64encode(data).decode()}, sys.stdout)
"""

# Läuft im Container: Stand der Datenbank und aller Kopien in pre-migration/.
DB_STATE = """
import json, os, sqlite3, sys
from contextlib import closing
data = os.environ["DATA_DIR"]
def revision(path):
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
        return db.execute("SELECT version_num FROM alembic_version").fetchone()[0]
folder = os.path.join(data, "pre-migration")
names = sorted(os.listdir(folder)) if os.path.isdir(folder) else []
json.dump({
    "revision": revision(os.path.join(data, "read2me.db")),
    "copies": {name: revision(os.path.join(folder, name)) for name in names},
}, sys.stdout)
"""


@dataclass(frozen=True)
class Response:
    status: int
    content_type: str | None
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body)


def png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    """Ein einfarbiges PNG, nur mit zlib und struct."""

    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = struct.pack(">I", zlib.crc32(kind + payload))
        return struct.pack(">I", len(payload)) + kind + payload + crc

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    rows = (b"\x00" + bytes(rgb) * width) * height
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows, 9))
        + chunk(b"IEND", b"")
    )


def multipart(files: list[tuple[str, bytes]]) -> tuple[str, bytes]:
    """Body für das Feld `files` eines Uploads; liefert Content-Type und Body."""
    boundary = uuid.uuid4().hex
    parts = [
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="files"; filename="{name}"\r\n'
            "Content-Type: image/png\r\n\r\n"
        ).encode()
        + data
        + b"\r\n"
        for name, data in files
    ]
    body = b"".join(parts) + f"--{boundary}--\r\n".encode()
    return f"multipart/form-data; boundary={boundary}", body


def fetch_previous_image(image: str) -> bool:
    """Holt das vorige Image. True, wenn es aus der Registry kam; False, wenn nur lokal."""
    pulled = subprocess.run(["docker", "pull", "--quiet", image], capture_output=True, text=True)
    if pulled.returncode == 0:
        return True
    local = subprocess.run(["docker", "image", "inspect", image], capture_output=True)
    if local.returncode == 0:
        print(f"\n{image}: nicht aus der Registry, nehme das lokale Image", file=sys.stderr)
        return False
    raise AssertionError(
        f"READ2ME_PREVIOUS_IMAGE={image} ist nicht zu holen:\n{pulled.stderr.strip()}"
    )


@unittest.skipUnless(
    DOCKER_TESTS and PREVIOUS_IMAGE,
    "nur mit READ2ME_DOCKER_TESTS=1 und READ2ME_PREVIOUS_IMAGE: startet das vorige und das neue"
    " Image auf denselben Daten",
)
class UpdateTests(unittest.TestCase):
    """Ablauf in setUpClass, die Tests vergleichen nur. So hängt nichts an ihrer Reihenfolge."""

    project: ClassVar[str]
    workdir: ClassVar[Path]
    image: ClassVar[str]
    env: ClassVar[dict[str, str]]
    book_id: ClassVar[str]
    tokens: ClassVar[dict[str, str]]
    revision_before: ClassVar[str]
    before: ClassVar[dict[str, Any]]
    health: ClassVar[Response]
    after: ClassVar[dict[str, Any]]
    state_after: ClassVar[dict[str, Any]]
    rolled_back: ClassVar[dict[str, Any] | None]

    @classmethod
    def setUpClass(cls) -> None:
        pulled = fetch_previous_image(PREVIOUS_IMAGE)

        suffix = uuid.uuid4().hex[:8]
        cls.project = f"read2me-update-{suffix}"
        network = f"read2me-update-net-{suffix}"
        cls.image = f"read2me-update:{suffix}"
        cls.workdir = Path(tempfile.mkdtemp(prefix="read2me-update-"))
        cls.addClassCleanup(shutil.rmtree, cls.workdir, True)
        # Wie in DockerRuntimeTests: der Stand des Arbeitsverzeichnisses als Build-Kontext.
        for name in ("Dockerfile", ".dockerignore", "docker-compose.yml"):
            shutil.copy(ROOT / name, cls.workdir / name)
        ignore = shutil.ignore_patterns(
            "node_modules", "dist", ".venv", "__pycache__", ".*_cache", "data"
        )
        for name in ("backend", "frontend"):
            shutil.copytree(ROOT / name, cls.workdir / name, ignore=ignore)
        cls.env = example_env()
        cls.env.update(
            DOMAIN="localhost",
            BASE_URL="http://localhost",
            OWNER_TOKEN=OWNER_TOKEN,
            PROXY_NETWORK=network,
        )

        subprocess.run(["docker", "network", "create", network], check=True, capture_output=True)
        cls.addClassCleanup(
            subprocess.run, ["docker", "network", "rm", network], capture_output=True
        )
        cls.addClassCleanup(subprocess.run, ["docker", "rmi", "-f", cls.image], capture_output=True)
        cls.addClassCleanup(cls.compose, "down", "-v", "--remove-orphans")

        # 1. Das vorige Image mit eigenem Volume.
        cls.use_image(PREVIOUS_IMAGE)
        cls.compose("up", "-d")
        cls.wait_for_health()
        # 2. Buch mit zwei Seiten, Texten und Fragen; Sitzung mit beiden Links.
        cls.create_data()
        cls.before = cls.snapshot()
        # 3. Stand der Datenbank, anhalten.
        cls.revision_before = cls.db_state()["revision"]
        cls.compose("stop")
        # 4. Das neue Image auf demselben Volume.
        cls.use_image(cls.image)
        cls.compose("up", "-d", "--build")
        cls.health = cls.wait_for_health()
        cls.after = cls.snapshot()
        cls.state_after = cls.db_state()

        cls.rolled_back = None
        if cls.state_after["revision"] != cls.revision_before:
            cls.roll_back(pulled)

    @classmethod
    def roll_back(cls, pulled: bool) -> None:
        """Der Rückweg aus docs/betrieb.md: anhalten, Kopie zurück, voriges Image, starten."""
        cls.compose("stop", "read2me")
        names = [n for n, rev in cls.state_after["copies"].items() if rev == cls.revision_before]
        if not names:
            return
        command = RESTORE_COPY.format(name=names[-1])
        cls.compose("run", "--rm", "--no-deps", "-T", "read2me", "sh", "-c", command)
        cls.use_image(PREVIOUS_IMAGE)
        # Ein nur lokal vorhandenes Image lässt sich nicht holen; die Anleitung holt.
        if pulled:
            cls.compose("pull")
        cls.compose("up", "-d")
        cls.wait_for_health()
        cls.rolled_back = cls.snapshot()

    @classmethod
    def use_image(cls, image: str) -> None:
        cls.env["READ2ME_IMAGE"] = image
        (cls.workdir / ".env").write_text(env_text(cls.env), encoding="utf-8")

    @classmethod
    def compose(cls, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["docker", "compose", "-p", cls.project, *args],
            cwd=cls.workdir,
            env=clean_environ(),
            input=stdin,
            capture_output=True,
            text=True,
            check=True,
        )

    @classmethod
    def api(
        cls,
        method: str,
        path: str,
        *,
        token: str = OWNER_TOKEN,
        json_body: Any = None,
        raw: bytes | None = None,
        content_type: str | None = None,
    ) -> Response:
        headers = {"Authorization": f"Bearer {token}"}
        if json_body is not None:
            raw = json.dumps(json_body).encode()
            content_type = "application/json"
        if content_type:
            headers["Content-Type"] = content_type
        spec = {
            "method": method,
            "path": path,
            "headers": headers,
            "body": None if raw is None else base64.b64encode(raw).decode(),
        }
        result = cls.compose(
            "exec", "-T", "read2me", "python", "-c", REQUEST, stdin=json.dumps(spec)
        )
        out = json.loads(result.stdout)
        return Response(out["status"], out["type"], base64.b64decode(out["body"]))

    @classmethod
    def expect(cls, response: Response, status: int, what: str) -> Any:
        if response.status != status:
            raise AssertionError(f"{what}: {response.status} statt {status}")
        return response.json()

    @classmethod
    def wait_for_health(cls) -> Response:
        deadline = time.monotonic() + 90
        while True:
            try:
                response = cls.api("GET", "/health")
                if response.status == 200:
                    return response
            except subprocess.CalledProcessError:
                pass
            if time.monotonic() > deadline:
                logs = subprocess.run(
                    ["docker", "compose", "-p", cls.project, "logs", "--no-color"],
                    cwd=cls.workdir,
                    env=clean_environ(),
                    capture_output=True,
                    text=True,
                ).stdout
                raise AssertionError(f"/health antwortet nicht mit ok.\n{logs}")
            time.sleep(1)

    @classmethod
    def db_state(cls) -> dict[str, Any]:
        result = cls.compose("exec", "-T", "read2me", "python", "-c", DB_STATE)
        state: dict[str, Any] = json.loads(result.stdout)
        return state

    @classmethod
    def create_data(cls) -> None:
        book = cls.expect(
            cls.api("POST", "/api/books", json_body={"title": "Update-Test"}), 201, "Buch"
        )
        cls.book_id = book["id"]
        content_type, body = multipart(
            [
                ("seite-1.png", png(2000, 1500, (200, 80, 40))),
                ("seite-2.png", png(1200, 1600, (40, 120, 200))),
            ]
        )
        uploaded = cls.expect(
            cls.api("POST", f"/api/books/{cls.book_id}/pages", raw=body, content_type=content_type),
            201,
            "Seiten",
        )
        for page, (text, question) in zip(uploaded["pages"], TEXTS, strict=True):
            cls.expect(
                cls.api(
                    "PATCH",
                    f"/api/pages/{page['id']}",
                    json_body={"text": text, "question": question},
                ),
                200,
                "Text und Frage",
            )
        session = cls.expect(
            cls.api("POST", "/api/sessions", json_body={"book_id": cls.book_id}), 201, "Sitzung"
        )
        cls.tokens = {
            "reader": session["reader_url"].rsplit("/", 1)[1],
            "listener": session["invite_url"].rsplit("/", 1)[1],
        }

    @classmethod
    def snapshot(cls) -> dict[str, Any]:
        """Buch, alle Bilder in allen Breiten und beide Links, so wie der Server sie liefert."""
        return {
            "book": cls.api("GET", f"/api/books/{cls.book_id}"),
            "images": {
                (index, width): cls.api("GET", f"/media/books/{cls.book_id}/{index}_{width}.webp")
                for index in range(len(TEXTS))
                for width in WIDTHS
            },
            "invites": {
                role: cls.api("GET", "/api/invite", token=token)
                for role, token in cls.tokens.items()
            },
        }

    def assert_same_book(self, snapshot: dict[str, Any]) -> None:
        before, after = self.before["book"], snapshot["book"]
        self.assertEqual(before.status, 200)
        self.assertEqual(after.status, 200)
        self.assertEqual(after.json(), before.json())
        pages = after.json()["pages"]
        self.assertEqual([(p["text"], p["question"]) for p in pages], TEXTS)
        self.assertEqual([(p["width"], p["height"]) for p in pages], [(2000, 1500), (1200, 1600)])

    def assert_same_images(self, snapshot: dict[str, Any]) -> None:
        self.assertEqual(len(snapshot["images"]), len(TEXTS) * len(WIDTHS))
        for (index, width), after in snapshot["images"].items():
            with self.subTest(page=index, width=width):
                before = self.before["images"][(index, width)]
                self.assertEqual(before.status, 200)
                self.assertEqual(after.status, 200)
                self.assertEqual(after.content_type, "image/webp")
                self.assertEqual(after.body[8:12], b"WEBP")
                self.assertEqual(after.body, before.body)

    def test_health_is_ok(self) -> None:
        self.assertEqual(self.health.json(), {"status": "ok"})

    def test_book_pages_texts_and_questions_are_unchanged(self) -> None:
        self.assert_same_book(self.after)

    def test_all_images_are_served_in_all_widths(self) -> None:
        self.assert_same_images(self.after)

    def test_both_invite_links_still_work(self) -> None:
        for role in ("reader", "listener"):
            with self.subTest(role=role):
                before, after = self.before["invites"][role], self.after["invites"][role]
                self.assertEqual(before.status, 200)
                self.assertEqual(after.status, 200)
                self.assertEqual(after.json(), before.json())
                self.assertEqual(after.json()["role"], role)
                self.assertEqual(after.json()["book_id"], self.book_id)

    def test_copy_only_when_revision_changed(self) -> None:
        copies = self.state_after["copies"]
        if self.state_after["revision"] == self.revision_before:
            self.assertEqual(copies, {})
            return
        self.assertEqual(len(copies), 1, copies)
        [(name, revision)] = copies.items()
        pattern = rf"read2me-{re.escape(self.revision_before)}-\d{{8}}T\d{{6}}Z\.db"
        self.assertRegex(name, f"^{pattern}$")
        self.assertEqual(revision, self.revision_before)

    def test_way_back_restores_the_book_on_the_previous_image(self) -> None:
        if self.state_after["revision"] == self.revision_before:
            self.skipTest(
                f"Stand {self.revision_before} unverändert: keine Migration, kein Rückweg"
            )
        self.assertIsNotNone(self.rolled_back, "keine Kopie mit dem alten Stand")
        assert self.rolled_back is not None
        self.assert_same_book(self.rolled_back)
        self.assert_same_images(self.rolled_back)


class UpdateTestGateTests(unittest.TestCase):
    """Wann der Update-Test läuft: übersprungen ohne Variable, rot ohne Image."""

    def run_update_test(self, **env: str) -> subprocess.CompletedProcess[str]:
        names = ("READ2ME_DOCKER_TESTS", "READ2ME_PREVIOUS_IMAGE")
        environ = {key: value for key, value in os.environ.items() if key not in names}
        environ.update(env)
        return subprocess.run(
            [sys.executable, "-m", "unittest", "-v", "test_update.UpdateTests"],
            cwd=HERE,
            env=environ,
            capture_output=True,
            text=True,
            timeout=300,
        )

    def test_skipped_without_previous_image_or_docker_tests(self) -> None:
        cases = {
            "ohne READ2ME_PREVIOUS_IMAGE": {"READ2ME_DOCKER_TESTS": "1"},
            "leeres READ2ME_PREVIOUS_IMAGE": {
                "READ2ME_DOCKER_TESTS": "1",
                "READ2ME_PREVIOUS_IMAGE": "",
            },
            "ohne READ2ME_DOCKER_TESTS": {"READ2ME_PREVIOUS_IMAGE": "read2me-update:egal"},
        }
        for name, env in cases.items():
            with self.subTest(name):
                result = self.run_update_test(**env)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertRegex(result.stderr, r"OK \(skipped=\d+\)")

    @unittest.skipUnless(DOCKER_TESTS, "nur mit READ2ME_DOCKER_TESTS=1: fragt den Docker-Daemon")
    def test_fails_when_previous_image_cannot_be_fetched(self) -> None:
        missing = f"read2me-gibt-es-nicht-{uuid.uuid4().hex[:8]}:0"
        result = self.run_update_test(READ2ME_DOCKER_TESTS="1", READ2ME_PREVIOUS_IMAGE=missing)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"READ2ME_PREVIOUS_IMAGE={missing} ist nicht zu holen", result.stderr)
        self.assertNotIn("skipped", result.stderr)


def job(workflow: str, name: str) -> str:
    """Der Text eines Jobs aus einem Workflow, von `  name:` bis zum nächsten Job."""
    lines = workflow.splitlines()
    start = lines.index(f"  {name}:")
    end = next(
        (i for i in range(start + 1, len(lines)) if re.match(r"  [a-z-]+:$", lines[i])),
        len(lines),
    )
    return "\n".join(lines[start:end])


def run_block(workflow: str, step: str) -> str:
    """Das Skript unter `run: |` eines Schritts, ohne Einrückung."""
    lines = workflow.splitlines()
    start = next(i for i, line in enumerate(lines) if line.strip() == f"- name: {step}")
    run = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == "run: |")
    indent = len(lines[run]) - len(lines[run].lstrip())
    body: list[str] = []
    for line in lines[run + 1 :]:
        if line.strip() and len(line) - len(line.lstrip()) <= indent:
            break
        body.append(line)
    return textwrap.dedent("\n".join(body)) + "\n"


CI = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
RELEASE = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
CHANGELOG_STEP = "Abschnitt aus CHANGELOG.md"


class ReleaseChainTests(unittest.TestCase):
    """Die Release-Kette ohne GitHub: Prüfung von CHANGELOG.md, Tags, Rechte, Rückweg."""

    def check_changelog(self, changelog: str | None, tag: str) -> tuple[int, str, str]:
        """Führt den Schritt aus ci.yml aus; liefert Exit-Code, Ausgabe für GitHub und stderr."""
        self.assertIn("shell: python", job(CI, "changelog"))
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            if changelog is not None:
                (folder / "CHANGELOG.md").write_text(changelog, encoding="utf-8")
            else:
                shutil.copy(ROOT / "CHANGELOG.md", folder / "CHANGELOG.md")
            (folder / "step.py").write_text(run_block(CI, CHANGELOG_STEP), encoding="utf-8")
            output = folder / "github_output"
            output.write_text("", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-I", "step.py"],
                cwd=folder,
                env={**os.environ, "TAG": tag, "GITHUB_OUTPUT": str(output)},
                capture_output=True,
                text=True,
            )
            return result.returncode, output.read_text(encoding="utf-8"), result.stderr

    def notes(self, github_output: str) -> str:
        match = re.fullmatch(r"notes<<(\S+)\n(.*)\n\1\n", github_output, re.DOTALL)
        self.assertIsNotNone(match, github_output)
        assert match is not None
        return match[2]

    def test_section_of_the_version_becomes_the_notes(self) -> None:
        changelog = textwrap.dedent(
            """\
            # Änderungen

            ## 1.2.10 – 3. März 2027

            - Falsche Version.

            **Beim Update zu tun:** nichts.

            ## 1.2.1 – 1. März 2027

            - Neu: etwas.
            - Behoben: etwas anderes.

            **Beim Update zu tun:** `.env` um `NEU=1` ergänzen.

            ## 1.2.0 – 1. Februar 2027

            **Beim Update zu tun:** nichts.
            """
        )
        code, output, stderr = self.check_changelog(changelog, "v1.2.1")
        self.assertEqual(code, 0, stderr)
        self.assertEqual(
            self.notes(output),
            "- Neu: etwas.\n- Behoben: etwas anderes.\n\n"
            "**Beim Update zu tun:** `.env` um `NEU=1` ergänzen.",
        )

    def test_missing_section_or_update_line_fails(self) -> None:
        cases = {
            "kein Abschnitt": "# Änderungen\n\n## 1.0.0 – 10. Oktober 2026\n\n"
            "**Beim Update zu tun:** nichts.\n",
            "nur eine längere Version": "## 1.2.10 – 3. März 2027\n\n"
            "**Beim Update zu tun:** nichts.\n",
            "ohne Zeile": "## 1.2.1 – 1. März 2027\n\n- Neu: etwas.\n\n"
            "## 1.2.0 – 1. Februar 2027\n\n**Beim Update zu tun:** nichts.\n",
        }
        for name, changelog in cases.items():
            with self.subTest(name):
                code, output, _ = self.check_changelog(changelog, "v1.2.1")
                self.assertNotEqual(code, 0)
                self.assertEqual(output, "")

    def test_changelog_of_the_repository_has_the_first_release(self) -> None:
        code, output, stderr = self.check_changelog(None, "v1.0.0")
        self.assertEqual(code, 0, stderr)
        self.assertIn("**Beim Update zu tun:**", self.notes(output))
        self.assertNotIn("## 1.0.0", self.notes(output))

    def test_changelog_is_checked_in_ci_only_in_the_release_run(self) -> None:
        self.assertIn("    if: startsWith(github.ref, 'refs/tags/v')", job(CI, "changelog"))
        self.assertIn("value: ${{ jobs.changelog.outputs.notes }}", CI)

    def test_image_is_built_only_after_the_checks(self) -> None:
        self.assertIn("    needs: checks", job(RELEASE, "image"))
        self.assertIn("uses: ./.github/workflows/ci.yml", job(RELEASE, "checks"))

    def test_release_notes_come_from_the_changelog_section(self) -> None:
        release = job(RELEASE, "release")
        self.assertIn("CHANGES: ${{ needs.checks.outputs.changelog }}", release)
        self.assertIn('*"Beim Update zu tun:"*', release)
        self.assertNotIn("generate-notes", release)

    def release_step(self, changes: str) -> tuple[int, str | None, str]:
        """Führt den Schritt aus release.yml aus, mit einem Ersatz für gh.

        Liefert Exit-Code, die Notizen, die gh bekommen hätte (None ohne Aufruf), und stderr.
        """
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "bin").mkdir()
            gh = folder / "bin" / "gh"
            gh.write_text('#!/bin/sh\ncp notes.md "$NOTES_SEEN"\n', encoding="utf-8")
            gh.chmod(0o755)
            (folder / "step.sh").write_text(
                run_block(RELEASE, "GitHub-Release erzeugen"), encoding="utf-8"
            )
            seen = folder / "seen.md"
            result = subprocess.run(
                # Wie GitHub einen run-Block mit bash ausführt.
                ["bash", "--noprofile", "--norc", "-eo", "pipefail", "step.sh"],
                cwd=folder,
                env={
                    **os.environ,
                    "PATH": f"{folder / 'bin'}{os.pathsep}{os.environ['PATH']}",
                    "NOTES_SEEN": str(seen),
                    "TAG": "v1.2.1",
                    "REPO": "cooling75/read2me",
                    "CHANGES": changes,
                },
                capture_output=True,
                text=True,
            )
            notes = seen.read_text(encoding="utf-8") if seen.exists() else None
            return result.returncode, notes, result.stderr

    def test_release_notes_are_image_line_and_section(self) -> None:
        section = "- Neu: etwas.\n\n**Beim Update zu tun:** nichts."
        code, notes, stderr = self.release_step(section)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(notes, f"Image: `ghcr.io/cooling75/read2me:1.2.1`\n\n{section}\n")

    def test_release_without_changelog_section_creates_nothing(self) -> None:
        for changes in ("", "- Neu: etwas."):
            with self.subTest(changes=changes):
                code, notes, _ = self.release_step(changes)
                self.assertNotEqual(code, 0)
                self.assertIsNone(notes)

    def test_release_publishes_the_major_version(self) -> None:
        tags = job(RELEASE, "image")
        for pattern in ("{{version}}", "{{major}}.{{minor}}", "{{major}}"):
            self.assertIn(f"type=semver,pattern={pattern}\n", tags + "\n")

    def test_release_gives_the_tag_version_to_the_build(self) -> None:
        image = job(RELEASE, "image")
        build = image[image.index("- name: Bauen und veröffentlichen") :]
        self.assertIn("build-args: READ2ME_VERSION=${{ steps.meta.outputs.version }}", build)
        # `version` ist der erste Tag der Berechnung, also die Version des Git-Tags ohne `v`.
        tags = image[image.index("          tags: |\n") :].splitlines()[1]
        self.assertEqual(tags.strip(), "type=semver,pattern={{version}}")

    def test_update_test_reads_the_private_package_also_from_the_release(self) -> None:
        deploy = job(CI, "deploy")
        self.assertIn("packages: read", deploy)
        self.assertIn("docker/login-action@", deploy)
        self.assertIn("READ2ME_PREVIOUS_IMAGE=", deploy)
        self.assertIn("packages: read", job(RELEASE, "checks"))

    def previous_image_step(
        self, repo: str, error: str | None = None, fork: bool = False
    ) -> tuple[str, str, int]:
        """Führt den Schritt „Voriges Image“ aus ci.yml aus.

        `error` ist die Meldung eines gescheiterten `docker manifest inspect`, None heißt: Das
        Image gibt es. Liefert GITHUB_ENV, stdout und den Rückgabewert.
        """
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "bin").mkdir()
            docker = folder / "bin" / "docker"
            body = "exit 0" if error is None else f"echo '{error}' >&2\nexit 1"
            docker.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
            docker.chmod(0o755)
            (folder / "step.sh").write_text(run_block(CI, "Voriges Image"), encoding="utf-8")
            github_env = folder / "github_env"
            github_env.write_text("", encoding="utf-8")
            result = subprocess.run(
                ["bash", "--noprofile", "--norc", "-eo", "pipefail", "step.sh"],
                cwd=folder,
                env={
                    **os.environ,
                    "PATH": f"{folder / 'bin'}{os.pathsep}{os.environ['PATH']}",
                    "GITHUB_ENV": str(github_env),
                    "REPO": repo,
                    "FORK": "true" if fork else "false",
                },
                capture_output=True,
                text=True,
            )
            return github_env.read_text(encoding="utf-8"), result.stdout, result.returncode

    def test_previous_image_is_latest_or_skipped_with_a_warning(self) -> None:
        github_env, _, code = self.previous_image_step("Cooling75/read2me")
        self.assertEqual(code, 0)
        self.assertEqual(github_env, "READ2ME_PREVIOUS_IMAGE=ghcr.io/cooling75/read2me:latest\n")

        missing = "no such manifest: ghcr.io/cooling75/read2me:latest"
        for repo, error, fork in (
            ("cooling75/read2me", missing, False),
            ("fork/read2me", "denied", True),
        ):
            github_env, stdout, code = self.previous_image_step(repo, error, fork)
            self.assertEqual(code, 0, repo)
            self.assertEqual(github_env, "", repo)
            self.assertIn("::warning::", stdout)
            self.assertIn("übersprungen", stdout)

    def test_other_registry_errors_stop_the_run(self) -> None:
        # Etwa eine gescheiterte Anmeldung am privaten Paket: Sonst liefe ein Release still
        # ohne Update-Test.
        for error in ("unauthorized", "denied"):
            github_env, stdout, code = self.previous_image_step("cooling75/read2me", error)
            self.assertNotEqual(code, 0, error)
            self.assertEqual(github_env, "", error)
            self.assertIn("::error::", stdout)

    def test_way_back_in_docs_uses_the_tested_commands(self) -> None:
        docs = (ROOT / "docs" / "betrieb.md").read_text(encoding="utf-8")
        command = re.escape(RESTORE_COPY).replace(
            re.escape("{name}"), r"read2me-\w+-\d{8}T\d{6}Z\.db"
        )
        restore = rf"docker compose run --rm --no-deps read2me sh -c '{command}'"
        self.assertRegex(docs, restore)
        self.assertIn("docker compose stop read2me", docs)
        self.assertIn("docker compose pull && docker compose up -d", docs)


if __name__ == "__main__":
    unittest.main()
