"""Ganzer Ablauf gegen den laufenden Container: Owner, Buch, Sitzung, Leseansicht, Sync.

Vorlage für ein künftiges Testpaket (siehe docs/entwicklung.md, Zurückgestellt). Am
8. Oktober 2026 von Hand gelaufen: 44 von 44 Prüfungen bestanden. Noch kein Teil der CI.

Aufruf aus dem Projektverzeichnis, mit Docker:

    T=$(python3 -c "import secrets; print(secrets.token_urlsafe(32))")
    docker build -t read2me:e2e .
    docker run -d --name read2me-e2e -p 127.0.0.1:18080:8000 \
        -e OWNER_TOKEN="$T" -e BASE_URL=http://127.0.0.1:18080 -e DATA_DIR=/data \
        -v read2me-e2e:/data read2me:e2e
    E2E_BASE=http://127.0.0.1:18080 E2E_OWNER_TOKEN="$T" E2E_SECRETS=/tmp/e2e-secrets.json \
        backend/.venv/bin/python -I docs/vorlagen/e2e.py

Das Skript braucht httpx2, websockets und Pillow; alle drei liegen in der Umgebung des
Backends (`cd backend && uv sync`). In E2E_SECRETS schreibt es Owner-Token, beide
Sitzungstoken, den Buchtitel und die gefälschte Adresse aus X-Forwarded-For.

Danach von Hand prüfen, ob davon etwas im Log steht (keiner der Werte darf vorkommen,
auch keine IP-Adresse), und aufräumen:

    docker logs read2me-e2e > /tmp/e2e.log 2>&1
    python3 -c "import json,sys; log=open('/tmp/e2e.log').read(); \
        print({k: v in log for k, v in json.load(open('/tmp/e2e-secrets.json')).items()})"
    docker rm -f read2me-e2e && docker volume rm read2me-e2e && docker rmi read2me:e2e
    rm /tmp/e2e-secrets.json /tmp/e2e.log

Ein dauerhafter Test sollte die Log-Prüfung (auch auf IPv4-Adressen) und das Aufräumen
selbst übernehmen.
"""

import asyncio
import io
import json
import os
import sys
import time
from urllib.parse import urlparse

import httpx2
from PIL import Image
from websockets.asyncio.client import connect

BASE = os.environ["E2E_BASE"]
WS_BASE = BASE.replace("http://", "ws://")
OWNER = os.environ["E2E_OWNER_TOKEN"]
TITLE = "Geheimes E2E-Buch"
SPOOF_IP = "203.0.113.77"

results: list[tuple[bool, str]] = []
secrets: dict[str, str] = {"owner_token": OWNER, "title": TITLE, "spoof_ip": SPOOF_IP}


def check(ok: bool, text: str) -> None:
    results.append((ok, text))
    print(("  ok  " if ok else "  FEHLER ") + text, flush=True)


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


def owner() -> dict[str, str]:
    return {"Authorization": f"Bearer {OWNER}"}


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def http_part(client: httpx2.Client) -> dict[str, str]:
    print("HTTP")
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
    r = client.post("/api/login", json={"token": OWNER})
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

    r = client.post("/api/books", json={"title": TITLE}, headers=owner())
    check(r.status_code == 201, "Buch anlegen: 201")
    book = r.json()
    other = client.post("/api/books", json={"title": "Zweites Buch"}, headers=owner()).json()

    files = [
        ("files", ("x.jpg", jpeg(2400, 1600, (200, 40, 40)), "image/jpeg")),
        ("files", ("x.jpg", jpeg(1600, 1200, (40, 200, 40), orientation=6), "image/jpeg")),
        ("files", ("x.jpg", jpeg(400, 300, (40, 40, 200)), "image/jpeg")),
    ]
    r = client.post(f"/api/books/{book['id']}/pages", files=files, headers=owner())
    pages = r.json().get("pages", []) if r.status_code == 201 else []
    check(r.status_code == 201 and len(pages) == 3, "Drei Fotos hochladen: 201, drei Seiten")
    if len(pages) == 3:
        check(
            (pages[1]["width"], pages[1]["height"]) == (1200, 1600),
            "EXIF-Drehung: zweite Seite steht hochkant (1200x1600)",
        )
    client.post(f"/api/books/{other['id']}/pages", files=files[:1], headers=owner())

    r = client.get(f"/media/books/{book['id']}/0_1080.webp", headers=owner())
    size = Image.open(io.BytesIO(r.content)).size if r.status_code == 200 else None
    check(r.status_code == 200 and size == (1080, 720), "Bild 0 in 1080: 200, 1080x720")
    r = client.get(f"/media/books/{book['id']}/2_1920.webp", headers=owner())
    size = Image.open(io.BytesIO(r.content)).size if r.status_code == 200 else None
    check(size == (400, 300), "Schmales Bild wird nicht hochskaliert (400x300 in 1920)")

    r = client.patch(
        f"/api/pages/{pages[0]['id']}",
        json={"text": "Es war einmal", "question": "Wer?"},
        headers=owner(),
    )
    check(
        r.status_code == 200 and r.json()["text"] == "Es war einmal",
        "Vorlesetext und Frage speichern",
    )
    order = [pages[1]["id"], pages[0]["id"], pages[2]["id"]]
    r = client.patch(f"/api/books/{book['id']}/pages", json={"order": order}, headers=owner())
    check(
        r.status_code == 200 and [p["id"] for p in r.json()["pages"]] == order,
        "Umsortieren: erste beiden Seiten getauscht",
    )
    r = client.get(f"/media/books/{book['id']}/0_1080.webp", headers=owner())
    check(
        Image.open(io.BytesIO(r.content)).size == (1080, 1440),
        "Nach dem Umsortieren ist Bild 0 das hochkante",
    )

    r = client.post("/api/sessions", json={"book_id": book["id"]}, headers=owner())
    session = r.json() if r.status_code == 201 else {}
    check(
        r.status_code == 201 and session["reader_url"].startswith(f"{BASE}/invite/"),
        "Sitzung starten: 201, Links mit BASE_URL",
    )
    reader = urlparse(session["reader_url"]).path.rsplit("/", 1)[1]
    listener = urlparse(session["invite_url"]).path.rsplit("/", 1)[1]
    secrets.update(reader_token=reader, listener_token=listener)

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
        client.get("/api/invite", headers=owner()).status_code == 404,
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


async def sync_part(ids: dict[str, str], client: httpx2.Client) -> None:
    print("Sync")
    url = f"{WS_BASE}/ws/{ids['session']}"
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

            r = client.post(f"/api/sessions/{ids['session']}/close", headers=owner())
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


def limits_part(client: httpx2.Client, ids: dict[str, str]) -> None:
    print("Grenzen")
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
    r = client.delete(f"/api/books/{ids['other']}", headers=owner())
    check(
        r.status_code == 204
        and client.get(f"/api/books/{ids['other']}", headers=owner()).status_code == 404,
        "Zweites Buch löschen: 204, danach 404",
    )


def main() -> None:
    # Ein mitgeschickter X-Forwarded-For darf nicht ins Log gelangen.
    with httpx2.Client(base_url=BASE, headers={"X-Forwarded-For": SPOOF_IP}, timeout=30) as client:
        ids = http_part(client)
        asyncio.run(sync_part(ids, client))
        limits_part(client, ids)
    with open(os.environ["E2E_SECRETS"], "w") as handle:
        json.dump(secrets, handle)
    failed = [text for ok, text in results if not ok]
    print(f"\n{len(results) - len(failed)} von {len(results)} Prüfungen bestanden")
    sys.exit(1 if failed else 0)


main()
