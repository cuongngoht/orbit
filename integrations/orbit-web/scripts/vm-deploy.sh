#!/usr/bin/env bash
if [ -z "${BASH_VERSION:-}" ]; then exec /usr/bin/env bash "$0" "$@"; fi
# Runs ON the target Linux Azure VM via `az vm run-command invoke --command-id RunShellScript` (or locally as root).
# Supports BOTH:
#   1. An existing VM-managed compose.yaml (e.g. with Caddy reverse proxy, custom env_file, secrets, 128g pool): keeps
#      compose.yaml, Caddyfile, TLS certificates and env files intact, updates compose.runtime-security.yaml and
#      postgres-init if present, pulls the digest-verified GHCR image, and tags local `orbit-web:<version>` if needed.
#   2. A fresh VM with no compose.yaml yet: bootstraps from the commit's SHA-256-verified compose.published.yaml.
#
# Parameters arrive via `--parameters` (exported as environment variables and/or passed as positional KEY=VALUE args):
#   ORBIT_DEPLOY_VERSION           e.g. 0.9.0-rc01
#   ORBIT_DEPLOY_REGISTRY          e.g. ghcr.io/cuongngoht
#   ORBIT_DEPLOY_REPOSITORY        e.g. cuongngoht/orbit
#   ORBIT_DEPLOY_COMMIT            40-char git SHA
#   ORBIT_DEPLOY_IMAGE_DIGEST      optional sha256:... of the published multi-arch manifest
#   ORBIT_DEPLOY_DIR               e.g. /opt/orbit-web-deploy
#   ORBIT_DEPLOY_COMPOSE_SHA256    64-hex SHA-256 of docker/compose.published.yaml at ORBIT_DEPLOY_COMMIT
#   ORBIT_DEPLOY_RUNTIME_SECURITY  "true" or "false"
#   ORBIT_DEPLOY_RS_SHA256         optional 64-hex SHA-256 of docker/compose.runtime-security.yaml
#   ORBIT_DEPLOY_PGINIT_SHA256     optional 64-hex SHA-256 of docker/postgres/init/10-orbit.sh
#   ORBIT_DEPLOY_RESET_DB          "true" or "false" (opt-in only; normal deploys keep DB and volumes)
#   ORBIT_DEPLOY_RESET_CONFIRM     must equal ORBIT_WEB_NAME when ORBIT_DEPLOY_RESET_DB=true
set -euo pipefail

for arg in "$@"; do
  case "$arg" in
    ORBIT_DEPLOY_VERSION=*|ORBIT_DEPLOY_REGISTRY=*|ORBIT_DEPLOY_REPOSITORY=*|ORBIT_DEPLOY_COMMIT=*|ORBIT_DEPLOY_IMAGE_DIGEST=*|ORBIT_DEPLOY_DIR=*|ORBIT_DEPLOY_COMPOSE_SHA256=*|ORBIT_DEPLOY_RUNTIME_SECURITY=*|ORBIT_DEPLOY_RS_SHA256=*|ORBIT_DEPLOY_PGINIT_SHA256=*|ORBIT_DEPLOY_RESET_DB=*|ORBIT_DEPLOY_RESET_CONFIRM=*)
      export "$arg"
      ;;
  esac
done

require_env() {
  local name="$1"
  if [ -z "${!name:-}" ]; then
    echo "deploy: missing required parameter ${name}" >&2
    exit 1
  fi
}

require_env ORBIT_DEPLOY_VERSION
require_env ORBIT_DEPLOY_REGISTRY
require_env ORBIT_DEPLOY_REPOSITORY
require_env ORBIT_DEPLOY_COMMIT
require_env ORBIT_DEPLOY_DIR
require_env ORBIT_DEPLOY_COMPOSE_SHA256

RUNTIME_SECURITY="${ORBIT_DEPLOY_RUNTIME_SECURITY:-false}"
RESET_DB="${ORBIT_DEPLOY_RESET_DB:-false}"
RESET_CONFIRM="${ORBIT_DEPLOY_RESET_CONFIRM:-}"
IMAGE_DIGEST="${ORBIT_DEPLOY_IMAGE_DIGEST:-}"
PGINIT_SHA256="${ORBIT_DEPLOY_PGINIT_SHA256:-}"
IMAGE_REF="${ORBIT_DEPLOY_REGISTRY}/orbit-web:${ORBIT_DEPLOY_VERSION}"
RAW_BASE="https://raw.githubusercontent.com/${ORBIT_DEPLOY_REPOSITORY}/${ORBIT_DEPLOY_COMMIT}/integrations/orbit-web/docker"

command -v docker >/dev/null 2>&1 || { echo "deploy: docker is not installed on this VM" >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "deploy: docker compose plugin is not installed on this VM" >&2; exit 1; }
command -v curl >/dev/null 2>&1 || { echo "deploy: curl is not installed on this VM" >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "deploy: sha256sum is not installed on this VM" >&2; exit 1; }

umask 027
mkdir -p "${ORBIT_DEPLOY_DIR}"
cd "${ORBIT_DEPLOY_DIR}"

fetch_verified() {
  local url="$1"
  local expected_sha="$2"
  local target="$3"
  local mode="${4:-0644}"
  local tmp
  tmp="$(mktemp "${ORBIT_DEPLOY_DIR}/.tmp.XXXXXX")"
  trap 'rm -f "${tmp}"' RETURN
  curl -fsSL "${url}" -o "${tmp}"
  echo "${expected_sha}  ${tmp}" | sha256sum -c - >/dev/null
  if [ -f "${target}" ]; then
    cp -p "${target}" "${target}.prev"
  fi
  chmod "${mode}" "${tmp}"
  mv -f "${tmp}" "${target}"
  trap - RETURN
}

CUSTOM_COMPOSE=0
if [ -f "${ORBIT_DEPLOY_DIR}/compose.yaml" ]; then
  if grep -Eq 'caddy:|env_file:' "${ORBIT_DEPLOY_DIR}/compose.yaml"; then
    CUSTOM_COMPOSE=1
    echo "deploy: preserving existing VM-managed compose.yaml (reverse proxy / env_file detected)"
  fi
fi

if [ "${CUSTOM_COMPOSE}" = "0" ]; then
  echo "deploy: fetching compose.published.yaml at ${ORBIT_DEPLOY_COMMIT} (verified by SHA-256)"
  fetch_verified "${RAW_BASE}/compose.published.yaml" "${ORBIT_DEPLOY_COMPOSE_SHA256}" "${ORBIT_DEPLOY_DIR}/compose.yaml" 0644
fi

if [ -d "${ORBIT_DEPLOY_DIR}/postgres-init" ] && [ -n "${PGINIT_SHA256}" ]; then
  echo "deploy: updating postgres-init/10-orbit.sh at ${ORBIT_DEPLOY_COMMIT} (verified by SHA-256)"
  fetch_verified "${RAW_BASE}/postgres/init/10-orbit.sh" "${PGINIT_SHA256}" "${ORBIT_DEPLOY_DIR}/postgres-init/10-orbit.sh" 0755
fi

COMPOSE_ARGS=(-f "${ORBIT_DEPLOY_DIR}/compose.yaml")
if [ "${RUNTIME_SECURITY}" = "true" ]; then
  require_env ORBIT_DEPLOY_RS_SHA256
  echo "deploy: fetching compose.runtime-security.yaml at ${ORBIT_DEPLOY_COMMIT} (verified by SHA-256)"
  fetch_verified "${RAW_BASE}/compose.runtime-security.yaml" "${ORBIT_DEPLOY_RS_SHA256}" "${ORBIT_DEPLOY_DIR}/compose.runtime-security.yaml" 0644
  COMPOSE_ARGS+=(-f "${ORBIT_DEPLOY_DIR}/compose.runtime-security.yaml")
fi

if [ -f "${ORBIT_DEPLOY_DIR}/compose.override.yaml" ]; then
  echo "deploy: applying VM-local compose.override.yaml"
  COMPOSE_ARGS+=(-f "${ORBIT_DEPLOY_DIR}/compose.override.yaml")
fi

ENV_FILE="${ORBIT_DEPLOY_DIR}/.env"
if [ ! -f "${ENV_FILE}" ]; then
  echo "deploy: creating initial .env"
  db_pw="$(openssl rand -hex 24)"
  pg_pw="$(openssl rand -hex 24)"
  (
    umask 077
    cat > "${ENV_FILE}" <<EOF
ORBIT_WEB_NAME=orbit-web
ORBIT_WEB_PORT=3000
ORBIT_WEB_TAG=${ORBIT_DEPLOY_VERSION}
ORBIT_WEB_DB_PASSWORD=${db_pw}
ORBIT_WEB_POSTGRES_PASSWORD=${pg_pw}
EOF
  )
else
  tmp_env="$(mktemp "${ORBIT_DEPLOY_DIR}/.env.XXXXXX")"
  chmod 0600 "${tmp_env}"
  awk -v tag="${ORBIT_DEPLOY_VERSION}" '
    BEGIN { found = 0 }
    /^ORBIT_WEB_TAG=/ { print "ORBIT_WEB_TAG=" tag; found = 1; next }
    { print }
    END { if (!found) print "ORBIT_WEB_TAG=" tag }
  ' "${ENV_FILE}" > "${tmp_env}"
  mv -f "${tmp_env}" "${ENV_FILE}"
fi

read_env_var() {
  local key="$1"
  local fallback="$2"
  local val
  val="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 | cut -d= -f2- | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//' || true)"
  if [ -n "${val}" ]; then
    printf '%s' "${val}"
  else
    printf '%s' "${fallback}"
  fi
}

WEB_NAME="$(read_env_var ORBIT_WEB_NAME orbit-web)"

echo "deploy: pulling ${IMAGE_REF}"
docker pull "${IMAGE_REF}"

if [ -n "${IMAGE_DIGEST}" ]; then
  digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "${IMAGE_REF}" || true)"
  if ! printf '%s\n' "${digests}" | grep -Fq "${ORBIT_DEPLOY_REGISTRY}/orbit-web@${IMAGE_DIGEST}"; then
    echo "deploy: pulled ${IMAGE_REF} digest did not match expected ${IMAGE_DIGEST}" >&2
    printf 'deploy: actual RepoDigests:\n%s\n' "${digests}" >&2
    exit 1
  fi
  echo "deploy: verified manifest digest ${IMAGE_DIGEST}"
fi

# Bridge VM-local compose files that reference `orbit-web:${ORBIT_WEB_TAG}` without the registry prefix.
if grep -Eq '(image|ORBIT_WEB_SANDBOX_IMAGE):[[:space:]]*orbit-web:\$\{ORBIT_WEB_TAG' "${ORBIT_DEPLOY_DIR}/compose.yaml"; then
  docker tag "${IMAGE_REF}" "orbit-web:${ORBIT_DEPLOY_VERSION}"
fi

if [ "${RESET_DB}" = "true" ]; then
  if [ -z "${RESET_CONFIRM}" ] || [ "${RESET_CONFIRM}" != "${WEB_NAME}" ]; then
    echo "deploy: refusing reset_db: reset_confirm (${RESET_CONFIRM:-<empty>}) must equal ORBIT_WEB_NAME (${WEB_NAME})" >&2
    exit 1
  fi
  echo "deploy: reset_db confirmed for ${WEB_NAME}; backing up existing PostgreSQL database before reset"
  mkdir -p "${ORBIT_DEPLOY_DIR}/backups"
  chmod 0700 "${ORBIT_DEPLOY_DIR}/backups"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  if docker compose "${COMPOSE_ARGS[@]}" ps --status running --services 2>/dev/null | grep -qx "postgres"; then
    backup_file="${ORBIT_DEPLOY_DIR}/backups/${WEB_NAME}-pre-${ORBIT_DEPLOY_VERSION}-${stamp}.sql.gz"
    if docker compose "${COMPOSE_ARGS[@]}" exec -T postgres pg_dump -U orbit -d orbit | gzip > "${backup_file}"; then
      chmod 0600 "${backup_file}"
      echo "deploy: database backup saved to ${backup_file}"
    else
      rm -f "${backup_file}"
      echo "deploy: pg_dump did not complete (database may be empty or uninitialised); continuing reset" >&2
    fi
  fi
  docker compose "${COMPOSE_ARGS[@]}" stop orbit-web orbit-allocator || true
  docker compose "${COMPOSE_ARGS[@]}" run --rm --entrypoint node orbit-allocator \
    /opt/orbit-web/apps/api/dist/allocator/main.js destroy-storage --confirm="${WEB_NAME}-workforce" || true
  # Remove stale helper/canary containers left from earlier releases if present.
  for stale in "${WEB_NAME}-storage-helper" "${WEB_NAME}-rs-canary-in" "${WEB_NAME}-rs-canary-out"; do
    docker rm -f "${stale}" >/dev/null 2>&1 || true
  done
  if [ "${CUSTOM_COMPOSE}" = "1" ]; then
    # Keep reverse proxy (e.g. Caddy) and its TLS certificate volumes intact while resetting Orbit DB & data volumes.
    docker compose "${COMPOSE_ARGS[@]}" rm -sf orbit-web orbit-allocator postgres || true
    for vol in "${WEB_NAME}-postgres" "${WEB_NAME}-data" "${WEB_NAME}-allocator" \
               "${WEB_NAME}_orbit-web-postgres" "${WEB_NAME}_orbit-web-data" "${WEB_NAME}_orbit-web-allocator"; do
      docker volume rm -f "${vol}" >/dev/null 2>&1 || true
    done
  else
    docker compose "${COMPOSE_ARGS[@]}" down -v --remove-orphans
  fi
fi

echo "deploy: starting stack (${WEB_NAME})"
if [ "${CUSTOM_COMPOSE}" = "1" ]; then
  docker compose "${COMPOSE_ARGS[@]}" up -d
else
  docker compose "${COMPOSE_ARGS[@]}" up -d --remove-orphans
fi

echo "deploy: waiting for Orbit Web health (/api/health inside container) and verifying build-info.json"
healthy=0
for i in $(seq 1 60); do
  if docker compose "${COMPOSE_ARGS[@]}" exec -T orbit-web node /opt/orbit-web/docker/healthcheck.mjs >/dev/null 2>&1; then
    build_info="$(docker compose "${COMPOSE_ARGS[@]}" exec -T orbit-web cat /opt/orbit-web/build-info.json 2>/dev/null || true)"
    if printf '%s' "${build_info}" | grep -Fq "\"web\": \"${ORBIT_DEPLOY_VERSION}\""; then
      if [ -z "${IMAGE_DIGEST}" ] || printf '%s' "${build_info}" | grep -Fq "\"orbitCommit\": \"${ORBIT_DEPLOY_COMMIT}\""; then
        echo "deploy: Orbit Web ${ORBIT_DEPLOY_VERSION} is healthy"
        healthy=1
        break
      fi
    fi
  fi
  sleep 2
done

if [ "${healthy}" != "1" ]; then
  echo "deploy: Orbit Web did not become healthy with version ${ORBIT_DEPLOY_VERSION} within 120s" >&2
  docker compose "${COMPOSE_ARGS[@]}" ps >&2 || true
  docker compose "${COMPOSE_ARGS[@]}" logs --tail=80 orbit-web >&2 || true
  exit 1
fi

active_id="$(docker image inspect --format '{{.Id}}' "${IMAGE_REF}" 2>/dev/null || true)"
if [ -n "${active_id}" ]; then
  for repo in "${ORBIT_DEPLOY_REGISTRY}/orbit-web" "orbit-web"; do
    docker image ls --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' "${repo}" 2>/dev/null \
      | while read -r ref id; do
          if [ -n "${ref}" ] && [ "${id}" != "${active_id}" ] && [ "${ref}" != "${IMAGE_REF}" ] && [ "${ref}" != "orbit-web:${ORBIT_DEPLOY_VERSION}" ]; then
            docker rmi "${ref}" >/dev/null 2>&1 || true
          fi
        done
  done
fi

echo "ORBIT_VM_DEPLOY_OK version=${ORBIT_DEPLOY_VERSION} commit=${ORBIT_DEPLOY_COMMIT}"
