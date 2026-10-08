#!/usr/bin/env bash
# Sichert Datenbank und Bilder der laufenden Instanz in ein datiertes tar.gz.
# Aufruf: scripts/backup.sh [ZIELVERZEICHNIS]   (Standard: data/backups)
set -euo pipefail

# Relative Pfade gelten ab dem aufrufenden Verzeichnis, nicht ab dem Projekt.
abs() {
    case "$1" in
        /*) printf '%s\n' "$1" ;;
        *) printf '%s/%s\n' "$PWD" "$1" ;;
    esac
}

root="$(cd "$(dirname "$0")/.." && pwd)"
target="$(abs "${1:-$root/data/backups}")"
archive="$target/read2me-$(date -u +%Y%m%d-%H%M%S).tar.gz"

# Läuft im Container. Die Datenbank wird per Connection.backup kopiert, nicht
# als offene Datei. Das Archiv entsteht dort und kommt über stdout heraus.
backup_py=$(cat <<'PY'
import os, sqlite3, sys, tarfile, tempfile
data = os.environ["DATA_DIR"]
db = os.path.join(data, "read2me.db")
if not os.path.exists(db):
    sys.exit("Keine Datenbank gefunden.")
with tempfile.TemporaryDirectory() as tmp:
    copy = os.path.join(tmp, "read2me.db")
    src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    dst = sqlite3.connect(copy)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as tar:
        tar.add(copy, arcname="read2me.db")
        books = os.path.join(data, "books")
        if os.path.isdir(books):
            tar.add(books, arcname="books")
PY
)

cd "$root"
mkdir -p "$target"
if ! docker compose exec -T read2me python -c "$backup_py" > "$archive"; then
    rm -f "$archive"
    echo "Sicherung fehlgeschlagen. Läuft die Instanz? (docker compose ps)" >&2
    exit 1
fi
echo "Sicherung geschrieben: $archive"
