"""Durchlauf (AP-22): der ganze Ablauf gegen ein gebautes Image, samt Prüfung der Logs.

Aus dem Projektverzeichnis, mit erreichbarem Docker-Daemon:

    docker build -t read2me:e2e .
    cd backend && uv sync && cd ..
    READ2ME_E2E_IMAGE=read2me:e2e backend/.venv/bin/python -m unittest \\
        discover -s scripts/tests -p test_e2e.py -v

Ohne READ2ME_E2E_IMAGE wird der Test übersprungen. Ist es gesetzt und fehlt httpx2, websockets
oder Pillow, schlägt er fehl. Alle drei liegen in der Umgebung des Backends. Der Test baut kein
Image; er startet einen Container mit eigenem Volume und entfernt beides am Ende, das Image bleibt.
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import unittest
import uuid
from pathlib import Path
from typing import ClassVar
from urllib.parse import urlparse

# Die übrigen Betriebstests laufen mit python3 ohne diese Pakete.
try:
    import httpx2
    from PIL import Image
    from websockets.asyncio.client import connect
except ImportError as error:
    IMPORT_ERROR: ImportError | None = error
else:
    IMPORT_ERROR = None

HERE = Path(__file__).resolve().parent
IMAGE = os.environ.get("READ2ME_E2E_IMAGE", "")
TITLE = "Geheimes E2E-Buch"
FILENAME = "geheim-e2e-seite.jpg"
TEXT = "Es war einmal"
SPOOF_IP = "203.0.113.77"
MIN_CHECKS = 50
IPV4 = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")


class Run:
    """Ein Durchlauf: Adresse, Owner-Token, die Prüfungen und die Werte, die nicht ins Log dürfen."""

    def __init__(self, port: int, owner_token: str) -> None:
        self.base = f"http://127.0.0.1:{port}"
        self.ws_base = self.base.replace("http://", "ws://")
        self.owner_token = owner_token
        self.results: list[tuple[bool, str]] = []
        self.secrets: dict[str, str] = {
            "Owner-Token": owner_token,
            "Buchtitel": TITLE,
            "Dateiname der Fotos": FILENAME,
            "Vorlesetext": TEXT,
        }

    def check(self, ok: bool, text: str) -> None:
        self.results.append((ok, text))

    def owner(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.owner_token}"}


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def jpeg(
    width: int, height: int, color: tuple[int, int, int], orientation: int | None = None
) -> bytes:
    image = Image.new("RGB", (width, height), color)
    buffer = io.BytesIO()
    if orientation is None:
        image.save(buffer, "JPEG")
    else:
        exif = Image.Exif()
        exif[0x0112] = orientation
        image.save(buffer, "JPEG", exif=exif)
    return buffer.getvalue()


def http_part(run: Run, client: httpx2.Client) -> dict[str, str]:
    check = run.check
    r = client.get("/health")
    check(r.status_code == 200 and r.json() == {"status": "ok"}, "GET /health liefert ok")
    r = client.get("/")
    check(r.status_code == 200 and '<div id="app">' in r.text, "GET / liefert das Frontend")
    check(client.get("/api/books").status_code == 404, "GET /api/books ohne Anmeldung: 404")

    r = client.post("/api/login", json={"token": "falsch"})
    check(
        r.status_code == 404 and "set-cookie" not in r.headers,
        "Anmeldung mit falschem Token: 404, kein Cookie",
    )
    r = client.post("/api/login", json={"token": run.owner_token})
    cookie = r.headers.get("set-cookie", "")
    flags = cookie.lower()
    check(
        r.status_code == 204
        and cookie.startswith("read2me_owner=")
        and all(f in flags for f in ("httponly", "secure", "samesite=strict", "path=/")),
        "Anmeldung: 204, Cookie mit HttpOnly, Secure, SameSite=Strict, Path=/",
    )
    # Der Browser schickt das Secure-Cookie nur über HTTPS; hier von Hand, wie hinter Traefik.
    cookie_value = cookie.split(";", 1)[0]
    r = client.get("/api/books", headers={"Cookie": cookie_value})
    check(r.status_code == 200 and r.json() == [], "GET /api/books mit Cookie: 200, leer")

    r = client.post("/api/books", json={"title": TITLE}, headers=run.owner())
    check(r.status_code == 201, "Buch anlegen: 201")
    book = r.json()
    other = client.post("/api/books", json={"title": "Zweites Buch"}, headers=run.owner()).json()

    files = [
        ("files", (FILENAME, jpeg(2400, 1600, (200, 40, 40)), "image/jpeg")),
        ("files", (FILENAME, jpeg(1600, 1200, (40, 200, 40), orientation=6), "image/jpeg")),
        ("files", (FILENAME, jpeg(400, 300, (40, 40, 200)), "image/jpeg")),
    ]
    r = client.post(f"/api/books/{book['id']}/pages", files=files, headers=run.owner())
    pages = r.json().get("pages", []) if r.status_code == 201 else []
    check(r.status_code == 201 and len(pages) == 3, "Drei Fotos hochladen: 201, drei Seiten")
    if len(pages) == 3:
        check(
            (pages[1]["width"], pages[1]["height"]) == (1200, 1600),
            "EXIF-Drehung: zweite Seite steht hochkant (1200x1600)",
        )
    client.post(f"/api/books/{other['id']}/pages", files=files[:1], headers=run.owner())

    r = client.get(f"/media/books/{book['id']}/0_1080.webp", headers=run.owner())
    size = Image.open(io.BytesIO(r.content)).size if r.status_code == 200 else None
    check(r.status_code == 200 and size == (1080, 720), "Bild 0 in 1080: 200, 1080x720")
    r = client.get(f"/media/books/{book['id']}/2_1920.webp", headers=run.owner())
    size = Image.open(io.BytesIO(r.content)).size if r.status_code == 200 else None
    check(size == (400, 300), "Schmales Bild wird nicht hochskaliert (400x300 in 1920)")

    r = client.patch(
        f"/api/pages/{pages[0]['id']}",
        json={"text": TEXT, "question": "Wer?"},
        headers=run.owner(),
    )
    check(
        r.status_code == 200 and r.json()["text"] == TEXT,
        "Vorlesetext und Frage speichern",
    )
    order = [pages[1]["id"], pages[0]["id"], pages[2]["id"]]
    r = client.patch(f"/api/books/{book['id']}/pages", json={"order": order}, headers=run.owner())
    check(
        r.status_code == 200 and [p["id"] for p in r.json()["pages"]] == order,
        "Umsortieren: erste beiden Seiten getauscht",
    )
    r = client.get(f"/media/books/{book['id']}/0_1080.webp", headers=run.owner())
    check(
        Image.open(io.BytesIO(r.content)).size == (1080, 1440),
        "Nach dem Umsortieren ist Bild 0 das hochkante",
    )

    r = client.post("/api/sessions", json={"book_id": book["id"]}, headers=run.owner())
    session = r.json() if r.status_code == 201 else {}
    check(
        r.status_code == 201 and session["reader_url"].startswith(f"{run.base}/invite/"),
        "Sitzung starten: 201, Links mit BASE_URL",
    )
    reader = urlparse(session["reader_url"]).path.rsplit("/", 1)[1]
    listener = urlparse(session["invite_url"]).path.rsplit("/", 1)[1]
    run.secrets.update({"Sitzungstoken des Vorlesers": reader, "Sitzungstoken des Kindes": listener})

    r = client.get(f"/invite/{listener}")
    check(r.status_code == 200 and '<div id="app">' in r.text, "GET /invite/{token}: Leseansicht")
    check(
        client.get("/invite/unbekannt").status_code == 404,
        "GET /invite/ mit unbekanntem Token: 404",
    )
    roles = {
        t: client.get("/api/invite", headers=bearer(t)).json().get("role")
        for t in (reader, listener)
    }
    check(
        roles == {reader: "reader", listener: "listener"},
        "GET /api/invite liefert reader und listener",
    )
    check(
        client.get("/api/invite", headers=run.owner()).status_code == 404,
        "GET /api/invite mit Owner-Token: 404",
    )

    r = client.get(f"/api/books/{book['id']}", headers=bearer(listener))
    check(r.status_code == 200 and len(r.json()["pages"]) == 3, "Buch mit Sitzungstoken lesen: 200")
    check(
        client.get(f"/media/books/{book['id']}/0_480.webp", headers=bearer(listener)).status_code
        == 200,
        "Bild mit Sitzungstoken: 200",
    )
    # Seit AP-17 liest ein Sitzungstoken jedes Buch des Owners, für das Regal.
    check(
        client.get(f"/media/books/{other['id']}/0_480.webp", headers=bearer(listener)).status_code
        == 200,
        "Bild eines anderen Buchs des Owners mit Sitzungstoken: 200",
    )
    check(
        client.get(f"/api/books/{other['id']}", headers=bearer(listener)).status_code == 200,
        "Anderes Buch des Owners mit Sitzungstoken: 200",
    )
    check(
        client.delete(f"/api/books/{book['id']}", headers=bearer(reader)).status_code == 404,
        "DELETE mit Sitzungstoken: 404",
    )
    check(
        client.get(f"/media/books/{book['id']}/0_480.webp?token={listener}").status_code == 404,
        "Token in der Query zählt nicht: 404",
    )

    return {
        "book": book["id"],
        "other": other["id"],
        "session": session["session_id"],
        "reader": reader,
        "listener": listener,
    }


async def recv(ws, timeout: float = 2.0) -> dict:
    return json.loads(await asyncio.wait_for(ws.recv(), timeout))


async def drain_state(ws, page: int, peers: int, timeout: float = 2.0) -> dict | None:
    deadline = time.monotonic() + timeout
    try:
        while time.monotonic() < deadline:
            msg = await recv(ws, max(0.01, deadline - time.monotonic()))
            if msg.get("type") == "state" and msg["page"] == page and msg["peers"] == peers:
                return msg
    except TimeoutError:
        pass
    return None


async def sync_part(run: Run, ids: dict[str, str], client: httpx2.Client) -> None:
    check = run.check
    url = f"{run.ws_base}/ws/{ids['session']}"
    async with connect(url) as reader, connect(url) as listener:
        await reader.send(json.dumps({"type": "join", "token": ids["reader"]}))
        state = await recv(reader)
        check(
            state
            == {"type": "state", "book_id": ids["book"], "page": 0, "peers": 1, "shelf": False},
            "Vorleser: join liefert state (Seite 0, 1 peer)",
        )
        await listener.send(json.dumps({"type": "join", "token": ids["listener"]}))
        check(await drain_state(listener, 0, 2) is not None, "Kind: join liefert state mit 2 peers")
        await drain_state(reader, 0, 2)

        start = time.monotonic()
        await reader.send(json.dumps({"type": "turn", "page": 2}))
        got = await drain_state(listener, 2, 2)
        elapsed = (time.monotonic() - start) * 1000
        check(
            got is not None and elapsed < 100,
            f"turn des Vorlesers erreicht das Kind in {elapsed:.0f} ms",
        )
        await drain_state(reader, 2, 2)

        await listener.send(json.dumps({"type": "turn", "page": 0}))
        try:
            msg = await recv(listener, 0.5)
            check(False, f"turn des Kindes bleibt ohne Antwort (bekam {msg})")
        except TimeoutError:
            check(True, "turn des Kindes wird still verworfen, Verbindung bleibt")

        await reader.send(json.dumps({"type": "point", "x": 0.42, "y": 0.31}))
        p1, p2 = await recv(listener), await recv(reader)
        check(p1 == p2 == {"type": "point", "x": 0.42, "y": 0.31}, "point erreicht beide")
        await listener.send(json.dumps({"type": "wave"}))
        w1, w2 = await recv(reader), await recv(listener)
        check(w1 == w2 == {"type": "wave"}, "wave des Kindes erreicht beide")
        await reader.send(json.dumps({"type": "turn", "page": 99}))
        check(
            await recv(reader) == {"type": "error", "code": "malformed"},
            "turn außerhalb des Buchs: malformed",
        )
        await reader.send("kein json")
        check(
            await recv(reader) == {"type": "error", "code": "malformed"},
            "kein JSON: malformed, Verbindung bleibt",
        )

        # Das Kind verliert die Verbindung und kommt zurück: sofort die aktuelle Seite.
        await listener.close()
        await drain_state(reader, 2, 1)
        async with connect(url) as again:
            await again.send(json.dumps({"type": "join", "token": ids["listener"]}))
            check(
                await drain_state(again, 2, 2) is not None, "Wiederverbindung zeigt sofort Seite 2"
            )
            await drain_state(reader, 2, 2)

            async with connect(url) as stranger:
                await stranger.send(json.dumps({"type": "join", "token": "falsch"}))
                check(
                    await recv(stranger) == {"type": "error", "code": "invalid_token"},
                    "join mit falschem Token: invalid_token",
                )

            # Regal (AP-17): öffnen, Wunsch des Kindes, anderes Buch öffnen.
            r = client.get("/api/shelf", headers=bearer(ids["listener"]))
            on_shelf = [b["id"] for b in r.json()] if r.status_code == 200 else []
            check(
                r.status_code == 200 and {ids["book"], ids["other"]} <= set(on_shelf),
                "Regal mit Sitzungstoken: 200, beide Bücher",
            )
            await reader.send(json.dumps({"type": "shelf"}))
            s1, s2 = await recv(reader), await recv(again)
            check(
                s1 == s2 and s1.get("shelf") is True and s1.get("book_id") == ids["book"],
                "shelf des Vorlesers: Regal bei beiden offen",
            )
            await again.send(json.dumps({"type": "wish", "book_id": ids["other"]}))
            w1, w2 = await recv(reader), await recv(again)
            check(
                w1 == w2 == {"type": "wish", "book_id": ids["other"]},
                "wish des Kindes erreicht beide",
            )
            await again.send(json.dumps({"type": "open", "book_id": ids["other"]}))
            try:
                msg = await recv(again, 0.5)
                check(False, f"open des Kindes bleibt ohne Antwort (bekam {msg})")
            except TimeoutError:
                check(True, "open des Kindes wird still verworfen")
            await reader.send(json.dumps({"type": "open", "book_id": ids["other"]}))
            o1, o2 = await recv(reader), await recv(again)
            opened = {
                "type": "state",
                "book_id": ids["other"],
                "page": 0,
                "peers": 2,
                "shelf": False,
            }
            check(o1 == o2 == opened, "open des Vorlesers: anderes Buch, Seite 0, Regal zu")
            invite = client.get("/api/invite", headers=bearer(ids["listener"])).json()
            check(
                invite.get("book_id") == ids["other"], "Nach dem Wechsel nennt /api/invite das Buch"
            )

            r = client.post(f"/api/sessions/{ids['session']}/close", headers=run.owner())
            check(r.status_code == 204, "Sitzung schließen: 204")
            bye_a, bye_b = await recv(reader), await recv(again)
            check(
                bye_a == bye_b == {"type": "bye", "reason": "session_closed"},
                "Beide erhalten bye mit session_closed",
            )
            await asyncio.wait_for(asyncio.gather(reader.wait_closed(), again.wait_closed()), 3)
            check(
                reader.close_code == 1000 and again.close_code == 1000,
                "Server schließt beide Verbindungen mit Code 1000",
            )

    check(
        client.get("/api/invite", headers=bearer(ids["listener"])).status_code == 404,
        "Nach dem Schließen: /api/invite 404",
    )
    check(
        client.get(f"/invite/{ids['reader']}").status_code == 404,
        "Nach dem Schließen: /invite/{token} 404",
    )
    async with connect(url) as late:
        await late.send(json.dumps({"type": "join", "token": ids["reader"]}))
        check(
            await recv(late) == {"type": "error", "code": "session_closed"},
            "Nach dem Schließen: join bekommt session_closed",
        )


def limits_part(run: Run, client: httpx2.Client, ids: dict[str, str]) -> None:
    check = run.check
    # Der Server antwortet mitten im Body und schließt; je nach Timing sieht der Client
    # die 413 oder nur den Abbruch. Das Log zeigt danach, ob die Grenze gegriffen hat.
    try:
        status = client.post(
            "/api/login",
            content=b"x" * (2 * 1024 * 1024),
            headers={"Content-Type": "application/json"},
        ).status_code
    except httpx2.TransportError:
        status = "abgebrochen"
    check(status in (413, "abgebrochen"), f"Body über 1 MiB: {status}")
    statuses = [client.post("/api/login", json={"token": "falsch"}).status_code for _ in range(12)]
    after = statuses.index(429) + 1 if 429 in statuses else "-"
    check(429 in statuses, f"Anmeldeversuche über der Grenze: 429 (nach {after} weiteren)")
    r = client.delete(f"/api/books/{ids['other']}", headers=run.owner())
    check(
        r.status_code == 204
        and client.get(f"/api/books/{ids['other']}", headers=run.owner()).status_code == 404,
        "Zweites Buch löschen: 204, danach 404",
    )


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def docker(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["docker", *args], env=env, capture_output=True, text=True)


@unittest.skipUnless(IMAGE, "nur mit READ2ME_E2E_IMAGE, dem Namen eines gebauten Images")
class E2ETests(unittest.TestCase):
    """Ablauf in setUpClass, die Tests werten nur aus. So hängt nichts an ihrer Reihenfolge."""

    run_data: ClassVar[Run]
    logs: ClassVar[str]

    @classmethod
    def setUpClass(cls) -> None:
        if IMPORT_ERROR is not None:
            raise AssertionError(
                f"READ2ME_E2E_IMAGE ist gesetzt, aber {IMPORT_ERROR.name} fehlt. "
                "Der Test braucht die Umgebung des Backends (`cd backend && uv sync`)."
            )
        suffix = uuid.uuid4().hex[:8]
        name = f"read2me-e2e-{suffix}"
        volume = f"read2me-e2e-{suffix}"
        port = free_port()
        owner_token = secrets.token_urlsafe(32)
        cls.run_data = Run(port, owner_token)

        # Zuerst eintragen, damit auch ein halb gestarteter Lauf aufgeräumt wird. Die Reihenfolge
        # kehrt sich um: erst der Container, dann das Volume. Das Image bleibt.
        cls.addClassCleanup(docker, "volume", "rm", "-f", volume)
        cls.addClassCleanup(docker, "rm", "-f", name)

        started = docker(
            "run", "-d",
            "--name", name,
            "-p", f"127.0.0.1:{port}:8000",
            "-v", f"{volume}:/data",
            "-e", "OWNER_TOKEN",
            "-e", f"BASE_URL={cls.run_data.base}",
            "-e", "DATA_DIR=/data",
            IMAGE,
            env={**os.environ, "OWNER_TOKEN": owner_token},
        )  # fmt: skip
        if started.returncode != 0:
            raise AssertionError(f"docker run schlug fehl:\n{started.stderr}")

        try:
            cls.wait_for_health(name)
            cls.play(cls.run_data)
        finally:
            cls.logs = cls.read_logs(name)

    @classmethod
    def wait_for_health(cls, name: str) -> None:
        deadline = time.monotonic() + 60
        while True:
            try:
                if httpx2.get(f"{cls.run_data.base}/health", timeout=2).status_code == 200:
                    return
            except httpx2.TransportError:
                pass
            if time.monotonic() > deadline:
                raise AssertionError(f"/health antwortet nicht mit ok.\n{cls.read_logs(name)}")
            time.sleep(1)

    @classmethod
    def play(cls, run: Run) -> None:
        """Bricht der Ablauf ab, steht das als Prüfung fest; die Zahl der Prüfungen fällt dann."""
        try:
            # Ein mitgeschickter X-Forwarded-For darf nicht ins Log gelangen.
            with httpx2.Client(
                base_url=run.base, headers={"X-Forwarded-For": SPOOF_IP}, timeout=30
            ) as client:
                ids = http_part(run, client)
                asyncio.run(sync_part(run, ids, client))
                limits_part(run, client, ids)
        except Exception as error:
            run.check(False, f"Ablauf vorzeitig abgebrochen: {type(error).__name__}: {error}")

    @classmethod
    def read_logs(cls, name: str) -> str:
        logs = docker("logs", name)
        return logs.stdout + logs.stderr

    def test_alle_pruefungen_bestehen(self) -> None:
        results = self.run_data.results
        for ok, text in results:
            with self.subTest(text):
                self.assertTrue(ok, text)
        self.assertGreaterEqual(len(results), MIN_CHECKS, "Der Ablauf hat Prüfungen ausgelassen")

    def test_logs_ohne_geheimnisse(self) -> None:
        self.assertTrue(self.logs.strip(), "Die Logs sind leer; docker logs lieferte nichts")
        # Die Meldung nennt nur, welcher Wert gefunden wurde, nie den Wert selbst.
        for what, value in self.run_data.secrets.items():
            with self.subTest(what):
                if value not in self.logs:
                    continue
                self.fail(f"{what} steht im Log")
        with self.subTest("IPv4-Adresse"):
            if IPV4.search(self.logs):
                self.fail("Eine IPv4-Adresse steht im Log")
        for what in ("Sitzungstoken des Vorlesers", "Sitzungstoken des Kindes"):
            with self.subTest(f"{what} wurde erzeugt"):
                self.assertIn(what, self.run_data.secrets)


class E2EGateTests(unittest.TestCase):
    """Wann der Test läuft: übersprungen ohne Image, rot mit Image, aber ohne httpx2."""

    def run_e2e(self, without_httpx2: bool, **env: str) -> subprocess.CompletedProcess[str]:
        environ = {k: v for k, v in os.environ.items() if k != "READ2ME_E2E_IMAGE"}
        environ.update(env)
        # `sys.modules["httpx2"] = None` lässt den Import scheitern, auch wo das Paket liegt.
        hide = "import sys; sys.modules['httpx2'] = None; " if without_httpx2 else ""
        code = f"{hide}import unittest; unittest.main(module='test_e2e', argv=['e2e', '-v', 'E2ETests'])"
        return subprocess.run(
            [sys.executable, "-c", code],
            cwd=HERE,
            env=environ,
            capture_output=True,
            text=True,
            timeout=120,
        )

    def test_skipped_without_image_also_without_httpx2(self) -> None:
        for without_httpx2 in (False, True):
            with self.subTest(without_httpx2=without_httpx2):
                result = self.run_e2e(without_httpx2)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertRegex(result.stderr, r"OK \(skipped=2\)")

    def test_fails_with_image_but_without_httpx2(self) -> None:
        result = self.run_e2e(True, READ2ME_E2E_IMAGE="read2me-e2e:egal")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("httpx2 fehlt", result.stderr)
        self.assertNotIn("skipped", result.stderr)


if __name__ == "__main__":
    unittest.main()
