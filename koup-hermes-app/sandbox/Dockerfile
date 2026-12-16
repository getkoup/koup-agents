# The container each person's agent works in. Build: docker build -t koup-agents-sandbox:1 sandbox
# Hermes starts it as this computer's own user (docker_run_as_host_user), so files the agent writes belong to that
# user. No secret is ever baked in. The name comes from the old app, where this file was ops/sandbox/Dockerfile.
FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    VIRTUAL_ENV=/opt/venv \
    PATH=/opt/venv/bin:$PATH \
    MPLCONFIGDIR=/tmp/matplotlib \
    XDG_CACHE_HOME=/tmp/cache

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      postgresql-client ca-certificates curl wget git jq less nano unzip zip file procps \
      sqlite3 netcat-openbsd dnsutils \
 && rm -rf /var/lib/apt/lists/*

# A virtualenv the unprivileged user owns, so `pip install` works inside a run without root.
RUN python -m venv /opt/venv \
 && pip install --upgrade pip \
 && pip install \
      pandas numpy polars pyarrow duckdb \
      requests httpx \
      'psycopg[binary]' sqlalchemy \
      openpyxl xlsxwriter tabulate \
      matplotlib \
      python-dateutil pytz \
      pydantic jsonschema pyyaml \
      uv \
 && chown -R 1000:1000 /opt/venv \
 && printf 'export VIRTUAL_ENV=/opt/venv\nexport PATH=/opt/venv/bin:$PATH\n' > /etc/profile.d/10-koup-venv.sh
# Hermes runs each command in a login shell, and Debian's /etc/profile resets PATH; the profile.d file above puts
# the venv first again, so `python3` and `pip` are the venv's in every shell.

# Same uid/gid as the runtime's user on this machine; Hermes passes --user uid:gid explicitly anyway.
# Hermes can mount a tmpfs over /root and /home, and a tmpfs takes the mode of the directory it
# covers: 1777 lets the unprivileged user use them (HOME is /root, Hermes's default cwd and skill mounts live there).
RUN groupadd -g 1000 koup && useradd -u 1000 -g 1000 -M -d /root -s /bin/bash koup \
 && chmod 1777 /root /home \
 && mkdir -p /workspace /skills && chown 1000:1000 /workspace

WORKDIR /workspace
LABEL org.opencontainers.image.title="koup-agents-sandbox" koup-agents.image="sandbox"
