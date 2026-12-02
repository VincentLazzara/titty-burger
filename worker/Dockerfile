# Worker image for the home box (docs/dev-plan/01 and 03; WP-0.7).
# Build from worker/: `docker compose build`, or `make worker-image` from the repository root.
FROM python:3.12.14-slim-trixie

# rclone for the R2 mirror (WP-5.3); ffmpeg for transcription (WP-4.3).
ARG TARGETARCH
ARG RCLONE_VERSION=1.75.1
ARG RCLONE_SHA256_amd64=982b5aa772841168f8e380f139e9e787b2a105403e32b94da8676a0e1c0a13ab
ARG RCLONE_SHA256_arm64=03f2504174034b6d004152ed7369251c9a9ec1f7e0836eda420f5c7a5ec0dff9
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends ffmpeg ca-certificates curl unzip; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) sha="$RCLONE_SHA256_amd64" ;; \
      arm64) sha="$RCLONE_SHA256_arm64" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSLo /tmp/rclone.zip \
      "https://downloads.rclone.org/v${RCLONE_VERSION}/rclone-v${RCLONE_VERSION}-linux-${arch}.zip"; \
    echo "$sha  /tmp/rclone.zip" | sha256sum -c -; \
    unzip -j /tmp/rclone.zip '*/rclone' -d /usr/local/bin; \
    chmod 755 /usr/local/bin/rclone; \
    apt-get purge -y curl unzip; \
    apt-get autoremove -y; \
    rm -rf /var/lib/apt/lists/* /tmp/rclone.zip

COPY --from=ghcr.io/astral-sh/uv:0.12.19 /uv /usr/local/bin/uv
# deno runs the JavaScript that yt-dlp needs for YouTube (yt-dlp-ejs); same version as mise.toml.
COPY --from=denoland/deno:bin-2.9.7 /deno /usr/local/bin/deno
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1 \
    PATH=/opt/venv/bin:$PATH
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

# Cut-out models for the polish handler (S6), downloaded at build time with their checksums, so the
# read-only container needs no network or home directory for them. POLISH_MODEL picks one at run time.
# numba (pymatting, imported by rembg) wants a writable cache directory: /tmp is a tmpfs.
ARG POLISH_MODELS="birefnet-general-lite isnet-general-use"
ENV U2NET_HOME=/opt/models \
    NUMBA_CACHE_DIR=/tmp/numba
RUN python -c "import sys, rembg; [rembg.new_session(m, providers=['CPUExecutionProvider']) for m in sys.argv[1:]]" $POLISH_MODELS \
    && chmod -R a+rX /opt/models

# Speech-to-text model for the transcribe handler (WP-4.3), downloaded at build time, so the read-only
# container needs no network or home directory for it. TRANSCRIBE_MODEL picks one of WHISPER_MODELS.
# yt-dlp and deno write caches: /tmp is a tmpfs.
ARG WHISPER_MODELS="small"
ENV HF_HOME=/opt/models/hf \
    DENO_DIR=/tmp/deno
RUN python -c "import sys, faster_whisper as f; [f.download_model(m) for m in sys.argv[1:]]" $WHISPER_MODELS \
    && chmod -R a+rX /opt/models/hf
ENV HF_HUB_OFFLINE=1

COPY saver_worker ./saver_worker

RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin worker
USER worker
ENTRYPOINT ["python", "-m", "saver_worker"]
