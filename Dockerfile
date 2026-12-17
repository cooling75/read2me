# Stufe 1: Frontend bauen. Das JavaScript hängt nicht von der Architektur ab,
# also wird es nur auf dem Build-Host gebaut und nicht unter Emulation.
FROM --platform=$BUILDPLATFORM node:26-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Erst hier, damit `npm ci` im Cache bleibt, wenn sich nur die Version ändert (AP-26).
ARG READ2ME_VERSION=dev
ENV VITE_READ2ME_VERSION=$READ2ME_VERSION
RUN npm run build

# Stufe 2: Backend, liefert das gebaute Frontend als statische Dateien aus
FROM python:3.12-slim
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PATH="/app/.venv/bin:$PATH" \
    FORWARDED_ALLOW_IPS="*"
# Texterkennung (AP-13): Tesseract ist ein Programm, kein Python-Paket.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-deu \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY backend/pyproject.toml backend/uv.lock ./
# uv ist nur für diesen Schritt eingebunden und fehlt im fertigen Image.
RUN --mount=from=ghcr.io/astral-sh/uv:0.13.17,source=/uv,target=/bin/uv \
    uv sync --frozen --no-dev
COPY backend/alembic.ini ./
COPY backend/alembic ./alembic
COPY backend/app ./app
COPY --from=frontend /frontend/dist ./static
# Zuletzt, damit `uv sync` und `apt-get` im Cache bleiben (AP-26).
ARG READ2ME_VERSION=dev
ENV READ2ME_VERSION=$READ2ME_VERSION
EXPOSE 8000
# sh -c, weil die Exec-Form keine Variablen auflöst (FORWARDED_ALLOW_IPS).
# --no-access-log: Das Access-Log würde Sitzungstoken aus /invite/{token} schreiben.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips \"$FORWARDED_ALLOW_IPS\" --ws-ping-interval 20 --ws-max-size 4096 --no-access-log"]
