#!/usr/bin/env bash
# Spielt ein Archiv aus scripts/backup.sh zurück. Ersetzt Datenbank und Bilder
# der Instanz. Dafür wird die Instanz kurz angehalten und danach wieder gestartet.
# Aufruf: scripts/restore.sh ARCHIV.tar.gz
set -euo pipefail

# Relative Pfade gelten ab dem aufrufenden Verzeichnis, nicht ab dem Projekt.
abs() {
    case "$1" in
        /*) printf '%s\n' "$1" ;;
        *) printf '%s/%s\n' "$PWD" "$1" ;;
    esac
}

archive="$(abs "${1:?Aufruf: scripts/restore.sh ARCHIV.tar.gz}")"
if [ ! -f "$archive" ]; then
    echo "Archiv nicht gefunden: $archive" >&2
    exit 1
fi
if ! tar -tzf "$archive" read2me.db > /dev/null 2>&1; then
    echo "Kein read2me.db im Archiv: $archive" >&2
    exit 1
fi

read -r -p "Alle Daten der Instanz werden durch das Archiv ersetzt. Fortfahren? [j/N] " answer
if [ "$answer" != "j" ]; then
    echo "Abgebrochen."
    exit 1
fi

# Läuft im Container, ein Einmal-Container auf demselben Volume. Das Archiv
# kommt über stdin. Die Datenbank wird erst ersetzt, wenn sie geprüft ist.
restore_py=$(cat <<'PY'
import os, shutil, sqlite3, sys, tarfile, tempfile
data = os.environ["DATA_DIR"]
with tempfile.TemporaryDirectory(dir=data) as tmp:
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as tar:
        tar.extractall(tmp, filter="data")
    new_db = os.path.join(tmp, "read2me.db")
    try:
        check = sqlite3.connect(new_db)
        try:
            ok = check.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        finally:
            check.close()
    except sqlite3.DatabaseError:
        ok = False
    if not ok:
        sys.exit("Datenbank im Archiv ist beschädigt. Nichts wurde verändert.")
    for name in ("read2me.db", "read2me.db-wal", "read2me.db-shm"):
        path = os.path.join(data, name)
        if os.path.exists(path):
            os.remove(path)
    books = os.path.join(data, "books")
    shutil.rmtree(books, ignore_errors=True)
    os.replace(new_db, os.path.join(data, "read2me.db"))
    if os.path.isdir(os.path.join(tmp, "books")):
        shutil.move(os.path.join(tmp, "books"), books)
PY
)

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
docker compose stop read2me
status=0
docker compose run --rm -T --no-deps --entrypoint python read2me -c "$restore_py" < "$archive" || status=$?
docker compose up -d read2me
if [ "$status" -ne 0 ]; then
    echo "Wiederherstellung fehlgeschlagen. Die Instanz läuft mit dem bisherigen Stand." >&2
    exit "$status"
fi
echo "Wiederhergestellt aus: $archive"
