# syntax=docker/dockerfile:1.7
#
# Orbit Web 0.9.0-rc01: ONE unified image for every Orbit Web role -- the NestJS API and React web app, the allocator,
# session sandboxes, an AI employee's tool plane (non-root `employee`, uid 20001), an AI employee's model plane
# (non-root `orbit`, uid 10001), and the allocator's storage helper (`xfsprogs`, `btrfs-progs`, `util-linux`,
# `e2fsprogs` -- run privileged with no network by the allocator alone, never by an employee).
# Built from the REPOSITORY ROOT:
#
#   docker build -f integrations/orbit-web/docker/Dockerfile -t orbit-web:0.9.0-rc01 .
#
# Behind a TLS-inspecting proxy, hand its CA to the build steps that download (never kept in a layer):
#
#   docker build --secret id=ca,src=/path/to/ca.pem -f integrations/orbit-web/docker/Dockerfile -t orbit-web:0.9.0-rc01 .
#
# Every input is pinned: the base image by digest, npm packages by package-lock.json and exact versions, the GitHub
# CLI, jq, tini and CPython release files by SHA-256 per architecture, the Antigravity CLI's release archive by SHA-512
# per architecture, the Azure CLI by the plugin's own hash-checked lock, and the Orbit plugin by the commit ORBIT_REF
# names. No credential is needed or kept: a person signs in after the container starts.

ARG NODE_IMAGE=node:24-bookworm@sha256:9d266751ca3d7fdbe651c878ffd5ad0a42fed49a18c283509267c97f025b7496

# --- the web app and the API, built ---------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY integrations/orbit-web/package.json integrations/orbit-web/package-lock.json ./
COPY integrations/orbit-web/packages/contracts/package.json packages/contracts/
COPY integrations/orbit-web/packages/governance-core/package.json packages/governance-core/
COPY integrations/orbit-web/apps/api/package.json apps/api/
COPY integrations/orbit-web/apps/web/package.json apps/web/
RUN --mount=type=secret,id=ca,required=false \
    if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --no-audit --no-fund
COPY integrations/orbit-web/ ./
# What the image ships never carries the mode a file had where it was built: a checkout made under a strict umask
# (0600 files) would otherwise reach the image unreadable to the runtime user -- the web build copies public/ as it is.
RUN find . \( -name node_modules -prune \) -o -print0 | xargs -0 chmod a+rX \
 && npm run build -w @orbit-web/governance-core && npm run build -w @orbit-web/contracts && npm run build -w @orbit-web/api \
 && npm run build -w @orbit-web/web

# --- only what the API needs at run time ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime-deps
WORKDIR /opt/orbit-web
COPY integrations/orbit-web/package.json integrations/orbit-web/package-lock.json ./
COPY integrations/orbit-web/packages/contracts/package.json packages/contracts/
COPY integrations/orbit-web/packages/governance-core/package.json packages/governance-core/
COPY integrations/orbit-web/apps/api/package.json apps/api/
COPY integrations/orbit-web/apps/web/package.json apps/web/
# These reach the image as they are: made readable here, never left with the mode the checkout gave them (see the
# build stage). Not COPY --chmod: it gives the directories it creates that mode too, and 0644 ones cannot be entered.
RUN --mount=type=secret,id=ca,required=false \
    chmod -R a+rX /opt/orbit-web \
 && if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
 && npm ci --omit=dev --no-audit --no-fund -w @orbit-web/api \
 && rm -rf /root/.npm

# --- the Orbit plugin, as `git archive` makes it (export-ignore applies: no evaluator, no integrations) ------------------
FROM ${NODE_IMAGE} AS plugin
ARG ORBIT_REF=HEAD
COPY .git /repo/.git
RUN mkdir -p /opt/orbit/plugin \
 && git -C /repo archive --format=tar "${ORBIT_REF}" | tar -x -C /opt/orbit/plugin \
 && git -C /repo rev-parse "${ORBIT_REF}^{commit}" > /opt/orbit/commit \
 && chmod -R a+rX,go-w /opt/orbit/plugin \
 && node -e 'const p=require("/opt/orbit/plugin/.claude-plugin/plugin.json"); if (p.name !== "orbit") throw new Error("not the Orbit plugin"); console.log("orbit", p.version)'

# --- the read-only Orbit Engine subset for Software Factory workstations (ADR 0065 §9) --------------------------------
# Contains ONLY verified read-only Engine code, catalogs, skills, schemas and templates, plus manifest.json with
# per-file SHA-256 hashes, overall subset digest and commit provenance. Explicitly excludes hooks/, hooks.json,
# control-server/, evaluator/, integrations/ and .mcp.json so generated or native hooks NEVER run in a credential-bearing
# process and no host control surface reaches an employee workstation.
FROM ${NODE_IMAGE} AS engine-subset
COPY --from=plugin /opt/orbit/plugin /src/plugin
COPY --from=plugin /opt/orbit/commit /src/commit
COPY integrations/orbit-web/docker/build-engine-subset.mjs /tmp/build-engine-subset.mjs
RUN node /tmp/build-engine-subset.mjs \
 && rm -f /tmp/build-engine-subset.mjs \
 && test ! -e /opt/orbit/engine/hooks \
 && test ! -e /opt/orbit/engine/hooks.json \
 && test ! -e /opt/orbit/engine/.mcp.json \
 && chmod -R a+rX,go-w /opt/orbit/engine

# --- the official CLIs, pinned ---------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS tools
ARG TARGETARCH
ARG CLAUDE_CODE_VERSION=2.1.358
ARG GH_VERSION=2.89.0
ARG GH_SHA256_AMD64=d0422caade520530e76c1c558da47daebaa8e1203d6b7ff10ad7d6faba3490d8
ARG GH_SHA256_ARM64=9e64a623dfc242990aa5d9b3f507111149c4282f66b68eaad1dc79eeb13b9ce5
ARG TINI_VERSION=0.19.0
ARG TINI_SHA256_AMD64=c5b0666b4cb676901f90dfcb37106783c5fe2077b04590973b885950611b30ee
ARG TINI_SHA256_ARM64=eae1d3aa50c48fb23b8cbdf4e369d0910dfc538566bfd09df89a774aa84a48b9
# OpenAI Codex CLI: the official npm package at an exact version (its native binary for this architecture is a
# dependency the package names, verified by the registry's integrity like every npm package here).
ARG CODEX_VERSION=0.169.0
# Google Antigravity CLI (`agy`): the release archive its official installer would fetch for this version
# (https://antigravity.google/cli/install.sh reads it from its manifest), pinned by the SHA-512 the manifest names.
ARG AGY_VERSION=1.5.21
ARG AGY_BUILD=6662629461196800
ARG AGY_SHA512_AMD64=bc704c0539f15dcf6f9b0661a68a2a5c18d63ef5e87061b677200e0c2f44cb93ab8920fd3db609cd54b061559620734955112fdc64900ddaa7c48ad621dc06ae
ARG AGY_SHA512_ARM64=1a8bba2c2a1397b614be1df2101c5dad3f238a56332831ff464079ddafa1e893f6b5a68fb05a0f316e50ae4b5297acba93c1ddef230bcfe1192d23c14c49623d
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    case "${TARGETARCH}" in \
      amd64) GH_SHA="${GH_SHA256_AMD64}"; TINI_SHA="${TINI_SHA256_AMD64}"; AGY_SHA="${AGY_SHA512_AMD64}"; AGY_PATH="linux-x64/cli_linux_x64.tar.gz" ;; \
      arm64) GH_SHA="${GH_SHA256_ARM64}"; TINI_SHA="${TINI_SHA256_ARM64}"; AGY_SHA="${AGY_SHA512_ARM64}"; AGY_PATH="linux-arm/cli_linux_arm64.tar.gz" ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/gh.tar.gz "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${TARGETARCH}.tar.gz"; \
    echo "${GH_SHA}  /tmp/gh.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/gh/bin; \
    tar -xzf /tmp/gh.tar.gz -C /tmp; \
    install -m 0755 "/tmp/gh_${GH_VERSION}_linux_${TARGETARCH}/bin/gh" /opt/gh/bin/gh; \
    curl -fsSL -o /tmp/tini "https://github.com/krallin/tini/releases/download/v${TINI_VERSION}/tini-static-${TARGETARCH}"; \
    echo "${TINI_SHA}  /tmp/tini" | sha256sum -c -; \
    install -m 0755 /tmp/tini /opt/tini; \
    npm install --global --prefix /opt/claude --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"; \
    npm install --global --prefix /opt/codex --no-audit --no-fund "@openai/codex@${CODEX_VERSION}"; \
    curl -fsSL -o /tmp/agy.tar.gz "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_VERSION}-${AGY_BUILD}/${AGY_PATH}"; \
    echo "${AGY_SHA}  /tmp/agy.tar.gz" | sha512sum -c -; \
    mkdir -p /tmp/agy /opt/agy/bin; \
    tar -xzf /tmp/agy.tar.gz -C /tmp/agy antigravity; \
    install -m 0755 /tmp/agy/antigravity /opt/agy/bin/agy; \
    /opt/claude/bin/claude --version; \
    /opt/codex/bin/codex --version; \
    HOME=/tmp/agy-home /opt/agy/bin/agy --version; \
    /opt/gh/bin/gh --version; \
    rm -rf /tmp/gh* /tmp/tini /tmp/agy* /root/.npm

# --- the Azure CLI, exactly as Orbit's own catalog pins it (catalog/tools.json, azure-cli-private): CPython 3.13.15 from
# python-build-standalone by SHA-256, then pip over the plugin's own lock -- every distribution and hash named, wheels
# only, no dependency resolution. AZURE_CLI=0 builds an image without it (the Azure card then says so). -------------------
FROM ${NODE_IMAGE} AS azure
ARG TARGETARCH
ARG AZURE_CLI=1
ARG PYTHON_RELEASE=20260924
ARG PYTHON_VERSION=3.13.15
ARG PYTHON_SHA256_AMD64=c20e1ff8600a0241849588b36948942eaccdc80da34df69674f3784a687197de
ARG PYTHON_SHA256_ARM64=c8dd48f5e5be632b518a79076189419cb8591559959ec137e4d30f5ce143c04d
ARG AZURE_CLI_VERSION=2.91.0
COPY --from=plugin /opt/orbit/plugin/catalog/locks /locks
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    mkdir -p /opt/azure-cli/bin; \
    if [ "${AZURE_CLI}" != "1" ]; then echo "built without the Azure CLI"; exit 0; fi; \
    CERT=""; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; CERT="--cert /run/secrets/ca"; fi; \
    case "${TARGETARCH}" in \
      amd64) PY_ARCH=x86_64; PY_SHA="${PYTHON_SHA256_AMD64}"; LOCK="linux-x64" ;; \
      arm64) PY_ARCH=aarch64; PY_SHA="${PYTHON_SHA256_ARM64}"; LOCK="linux-arm64" ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/python.tar.gz "https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_RELEASE}/cpython-${PYTHON_VERSION}%2B${PYTHON_RELEASE}-${PY_ARCH}-unknown-linux-gnu-install_only.tar.gz"; \
    echo "${PY_SHA}  /tmp/python.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/python.tar.gz -C /opt/azure-cli; \
    /opt/azure-cli/python/bin/python3 -m venv /opt/azure-cli/venv; \
    /opt/azure-cli/venv/bin/python -m pip install --isolated --no-cache-dir --disable-pip-version-check --require-hashes --only-binary=:all: --no-deps ${CERT} -r "/locks/azure-cli-${AZURE_CLI_VERSION}-${LOCK}.lock"; \
    printf '#!/bin/sh\n# The Azure CLI, run isolated from any Python setting of the environment, writing no bytecode.\nexec /opt/azure-cli/venv/bin/python -IBm azure.cli "$@"\n' > /opt/azure-cli/bin/az; \
    chmod 0755 /opt/azure-cli/bin/az; \
    SCRATCH=$(mktemp -d); AZURE_CONFIG_DIR="$SCRATCH" AZURE_CORE_COLLECT_TELEMETRY=false /opt/azure-cli/bin/az version --output json; rm -rf "$SCRATCH" /tmp/python.tar.gz

# --- Python for the coding agent: the newest CPython release of python-build-standalone, by SHA-256 per architecture
# (3.15.2, release 20261110), with pip and venv. It is Claude Code's `python3`/`python`/`pip` -- what it runs the
# projects it works on with -- and a program like the others: root's, never written by the agent. A project installs
# into its own virtual environment (python3 -m venv .venv) or with pip --user. AGENT_PYTHON=0 leaves it out (the System
# card then says so). The Azure CLI keeps its own pinned interpreter above. ------------------------------------------------
FROM ${NODE_IMAGE} AS python
ARG TARGETARCH
ARG AGENT_PYTHON=1
ARG AGENT_PYTHON_RELEASE=20261110
ARG AGENT_PYTHON_VERSION=3.15.2
ARG AGENT_PYTHON_SHA256_AMD64=182e7adf7e4f0e32dafac5143f00d466afd20eef45918ea170f78884e503ac18
ARG AGENT_PYTHON_SHA256_ARM64=362378c07e01f1d7b18406760ace75e794c21dfff3693535b1bbffe88eec2e52
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    mkdir -p /opt/python/bin; \
    if [ "${AGENT_PYTHON}" != "1" ]; then echo "built without Python"; exit 0; fi; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    case "${TARGETARCH}" in \
      amd64) PY_ARCH=x86_64; PY_SHA="${AGENT_PYTHON_SHA256_AMD64}" ;; \
      arm64) PY_ARCH=aarch64; PY_SHA="${AGENT_PYTHON_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/python.tar.gz "https://github.com/astral-sh/python-build-standalone/releases/download/${AGENT_PYTHON_RELEASE}/cpython-${AGENT_PYTHON_VERSION}%2B${AGENT_PYTHON_RELEASE}-${PY_ARCH}-unknown-linux-gnu-install_only.tar.gz"; \
    echo "${PY_SHA}  /tmp/python.tar.gz" | sha256sum -c -; \
    rm -rf /opt/python; \
    tar -xzf /tmp/python.tar.gz -C /opt; \
    /opt/python/bin/python3 -m pip --version >/dev/null 2>&1 || /opt/python/bin/python3 -m ensurepip --default-pip; \
    for name in python pip; do [ -e "/opt/python/bin/${name}" ] || ln -s "${name}3" "/opt/python/bin/${name}"; done; \
    /opt/python/bin/python --version; /opt/python/bin/pip --version; \
    /opt/python/bin/python3 -m venv /tmp/venv-check && rm -rf /tmp/venv-check /tmp/python.tar.gz; \
    find /opt/python -name '__pycache__' -prune -exec rm -rf {} +

# --- jq, for the employees' workstation, by SHA-256 per architecture -----------------------------------------------
FROM ${NODE_IMAGE} AS jq
ARG TARGETARCH
ARG JQ_VERSION=1.7.1
ARG JQ_SHA256_AMD64=5942c9b0934e510ee61eb3e30273f1b3fe2590df93933a93d7c58b81d19c8ff5
ARG JQ_SHA256_ARM64=4dd2d8a0661df0b22f1bb9a1f9830f06b6f3b8f7d91211a1ef5d7c4f06a8b4a5
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    case "${TARGETARCH}" in \
      amd64) SHA="${JQ_SHA256_AMD64}" ;; \
      arm64) SHA="${JQ_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /tmp/jq "https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}/jq-linux-${TARGETARCH}"; \
    echo "${SHA}  /tmp/jq" | sha256sum -c -; \
    install -D -m 0755 /tmp/jq /opt/jq/bin/jq; \
    /opt/jq/bin/jq --version; \
    rm -f /tmp/jq

# --- the unified image -----------------------------------------------------------------------------------------------
# Serves every Orbit Web role from one pinned Debian Bookworm base; isolation between the control plane, model plane,
# tool plane, session sandbox and storage helper is enforced by the allocator at container creation time (separate
# containers, non-root UIDs, read-only rootfs, dropped capabilities, strict mount lists, isolated internal networks,
# plane-specific PATH/ENV, no /etc/claude-code, and no pre-created /connection mountpoint).
FROM ${NODE_IMAGE}
ARG WEB_VERSION=0.9.0-rc01
LABEL org.opencontainers.image.title="Orbit Web" \
      org.opencontainers.image.description="Self-hosted, governed Orbit Web with unified sandbox runtime and Orbit plugin." \
      org.opencontainers.image.version="${WEB_VERSION}" \
      org.opencontainers.image.source="https://github.com/cuongngoht/orbit" \
      org.opencontainers.image.licenses="MIT"

# Filesystem & quota tools used exclusively when the allocator launches its privileged, network-none storage-helper
# container (xfsprogs, btrfs-progs, util-linux, e2fsprogs). Unprivileged employee/API containers have CapDrop=ALL and
# no-new-privileges, so these binaries cannot touch block/loop devices or host mounts outside the storage helper.
RUN --mount=type=secret,id=ca,required=false \
    set -eu; \
    APT=""; \
    if [ -s /run/secrets/ca ]; then \
      install -m 0644 /run/secrets/ca /tmp/build-ca.pem; \
      for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.sources /etc/apt/sources.list.d/*.list; do \
        [ -f "$f" ] && sed -i 's|http://|https://|g' "$f"; \
      done; \
      APT="-o Acquire::https::CaInfo=/tmp/build-ca.pem"; \
    fi; \
    apt-get $APT update; \
    DEBIAN_FRONTEND=noninteractive apt-get $APT install -y --no-install-recommends xfsprogs btrfs-progs util-linux e2fsprogs; \
    rm -rf /var/lib/apt/lists/* /tmp/build-ca.pem; \
    mkfs.xfs -V; \
    xfs_quota -V; \
    btrfs --version; \
    losetup --version

# The two non-root runtime users:
#   orbit    (10001)  Orbit Web control plane, session sandboxes and employee model planes
#   employee (20001)  AI employee tool planes, storage workers and probes (no sudo)
# /connection is intentionally NOT created in the image: tool-plane attestation requires /connection to be absent
# (ENOENT), while model-plane mounts its connection volume subpath directly onto the read-only rootfs.
RUN set -eu; \
    groupadd --system --gid 10001 orbit; \
    useradd --system --uid 10001 --gid orbit --home-dir /data/home --no-create-home --shell /usr/sbin/nologin orbit; \
    mkdir -p /data/app /data/claude /data/connections /data/github /data/azure /data/orbit /data/sessions /data/workspaces \
      /data/home /data/repos /data/control /data/control/credentials /data/research; \
    chown -R orbit:orbit /data; \
    chmod 0700 /data/app /data/claude /data/connections /data/github /data/azure /data/orbit /data/sessions /data/workspaces \
      /data/home /data/repos /data/control /data/control/credentials /data/research; \
    groupadd --system --gid 20001 employee; \
    useradd --system --uid 20001 --gid employee --home-dir /home/employee --no-create-home --shell /bin/bash employee; \
    mkdir -p /work /output /input /cache /team /home/employee; \
    chown employee:employee /work /output /input /cache /team /home/employee; \
    chmod 0700 /work /output /input /cache /team /home/employee; \
    ln -s /work/toolbox /toolbox; \
    install -D -m 0755 /bin/true /usr/local/libexec/orbit-web/runtime-canary

COPY --from=tools /opt/tini /usr/local/bin/tini
COPY --from=jq /opt/jq/bin/jq /usr/local/bin/jq
COPY --from=tools /opt/gh /opt/gh
COPY --from=tools /opt/claude /opt/claude
COPY --from=tools /opt/codex /opt/codex
COPY --from=tools /opt/agy /opt/agy
COPY --from=azure /opt/azure-cli /opt/azure-cli
COPY --from=python /opt/python /opt/python
COPY --from=plugin /opt/orbit /opt/orbit
COPY --from=engine-subset --chown=root:root /opt/orbit/engine /opt/orbit/engine
COPY --from=runtime-deps /opt/orbit-web /opt/orbit-web
COPY --from=build /src/packages/contracts/dist /opt/orbit-web/packages/contracts/dist
COPY --from=build /src/packages/governance-core/dist /opt/orbit-web/packages/governance-core/dist
COPY --from=build /src/apps/api/dist /opt/orbit-web/apps/api/dist
COPY --from=build /src/apps/web/dist /opt/orbit-web/apps/web/dist
# From the build stage, where every source file was made readable whatever the checkout said.
COPY --from=build /src/docker/healthcheck.mjs /src/docker/build-info.mjs /opt/orbit-web/docker/
# The git credential helper of an Azure Repos clone (docker/git-credential-azure-cli.mjs): named on that one git
# command by Orbit Web, never configured anywhere.
COPY --chmod=0755 integrations/orbit-web/docker/git-credential-azure-cli.mjs /opt/orbit-web/docker/git-credential-azure-cli.mjs

# Build-time security and completeness checks across every role served by this unified image.
RUN set -eu; \
    rm -rf /etc/claude-code; \
    test ! -e /etc/claude-code; \
    test ! -e /connection; \
    test -f /opt/orbit/engine/manifest.json; \
    test ! -e /opt/orbit/engine/hooks; \
    test ! -e /opt/orbit/engine/hooks.json; \
    test ! -e /opt/orbit/engine/.mcp.json; \
    test -x /usr/local/libexec/orbit-web/runtime-canary; \
    test -f /opt/orbit-web/apps/api/dist/runner/main.js; \
    test -f /opt/orbit-web/apps/api/dist/bridge/main.js; \
    test -f /opt/orbit-web/apps/api/dist/allocator/main.js; \
    if command -v sudo >/dev/null 2>&1; then echo "sudo must not be in the image" >&2; exit 1; fi; \
    if [ -n "$(find /sbin /usr/sbin /bin /usr/bin -maxdepth 1 \( -name '*xfs*' -o -name '*btrfs*' -o -name 'losetup' -o -name 'chattr' -o -name 'mkfs*' \) -perm /6000 2>/dev/null)" ]; then \
      echo "storage tools must not carry setuid/setgid bits" >&2; exit 1; \
    fi; \
    for t in python3 pip3 node npm git gcc g++ make curl wget unzip jq timeout mkfs.xfs xfs_quota btrfs losetup mkfs.ext4 chattr; do \
      PATH=/opt/python/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin command -v "$t" >/dev/null || { echo "the image lacks $t" >&2; exit 1; }; \
    done; \
    /opt/python/bin/python3 -m venv /tmp/venv-check; \
    rm -rf /tmp/venv-check; \
    /opt/claude/bin/claude --version; \
    /opt/codex/bin/codex --version; \
    HOME=/tmp/agy-home /opt/agy/bin/agy --version; \
    rm -rf /tmp/agy-home

# No CLAUDE_CONFIG_DIR here: every Claude process Orbit Web starts is one AI connection's, and is given that
# connection's own config home (Settings → AI Connections); a subscription connection is signed in from its card (the
# page relays the official CLI's own sign-in) or by `cli/connect.js <id>` in a terminal.
ENV PATH=/opt/claude/bin:/opt/codex/bin:/opt/agy/bin:/opt/gh/bin:/opt/azure-cli/bin:/opt/python/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    HOME=/data/home \
    NO_COLOR=1 \
    DISABLE_AUTOUPDATER=1 \
    ORBIT_WEB_BIND=0.0.0.0 \
    ORBIT_WEB_PORT=3000 \
    ORBIT_WEB_DATA_DIR=/data \
    ORBIT_PLUGIN_DIR=/opt/orbit/plugin \
    ORBIT_ENGINE_SUBSET_DIR=/opt/orbit/engine \
    ORBIT_WEB_STATIC_DIR=/opt/orbit-web/apps/web/dist \
    ORBIT_WEB_BUILD_INFO=/opt/orbit-web/build-info.json

# Claude Code's telemetry, every attribute as a person's own Claude Code sends it -- held equal to the code's
# (TELEMETRY_DEFAULTS, apps/api/src/infra/process/env.ts) by its test -- so any `claude` in this container uses them.
# Where it goes and the collector's token are the container's to set (OTEL_EXPORTER_OTLP_ENDPOINT,
# OTEL_EXPORTER_OTLP_HEADERS: an env file, never the image), and nothing is exported until one names a collector:
# Orbit Web then turns it on for its runs (a terminal's `claude` with CLAUDE_CODE_ENABLE_TELEMETRY=1).
ENV OTEL_METRICS_EXPORTER=otlp \
    OTEL_LOGS_EXPORTER=otlp \
    OTEL_TRACES_EXPORTER=otlp \
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
    OTEL_METRICS_INCLUDE_REPOSITORY=1 \
    OTEL_METRICS_INCLUDE_VERSION=1 \
    OTEL_METRICS_INCLUDE_ENTRYPOINT=1 \
    OTEL_METRICS_INCLUDE_SESSION_ID=1 \
    OTEL_METRICS_INCLUDE_ACCOUNT_UUID=1 \
    OTEL_METRICS_INCLUDE_RESOURCE_ATTRIBUTES=1 \
    OTEL_LOG_USER_PROMPTS=0 \
    OTEL_LOG_ASSISTANT_RESPONSES=0 \
    OTEL_LOG_TOOL_DETAILS=1 \
    OTEL_LOG_TOOL_CONTENT=0 \
    OTEL_LOG_RAW_API_BODIES=0 \
    OTEL_LOG_MANAGED_SETTINGS=1

RUN node /opt/orbit-web/docker/build-info.mjs "${WEB_VERSION}" > /opt/orbit-web/build-info.json \
 && cat /opt/orbit-web/build-info.json

USER orbit
WORKDIR /data/home
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 CMD ["node", "/opt/orbit-web/docker/healthcheck.mjs"]
ENTRYPOINT ["/usr/local/bin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "/opt/orbit-web/apps/api/dist/main.js"]
