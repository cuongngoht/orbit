# Orbit Web CI/CD and Azure VM Deployment

Orbit Web publishes its unified multi-arch image (`linux/amd64` + `linux/arm64`) to GHCR and deploys it to a Linux Azure
VM from `.github/workflows/orbit-web-release.yml`. Because this is a public repository, **zero server addresses,
subscription IDs, tenant IDs, SSH keys, or passwords live in Git**: every deployment target is stored in GitHub
Environment secrets/variables and authenticated via **Azure OIDC** + **`az vm run-command invoke`** (no public SSH port
22 and no static credentials).

## How a release runs

1. **Tag push (automatic):**
   ```bash
   git tag orbit-web-v0.9.0-rc01
   git push origin orbit-web-v0.9.0-rc01
   ```
   - `verify`: validates version consistency (`scripts/release.mjs verify`), branch policy (final releases `x.y.z` must be
     on `main`; prereleases such as `0.9.0-rc01` may run from release branches), `scripts/ci.mjs`, Orbit's `node --test`,
     strict Five Lines lint, and archive isolation.
   - `build` (`environment: orbit-web-release`): natively builds and smoke-tests `linux/amd64` (`ubuntu-24.04`) and
     `linux/arm64` (`ubuntu-24.04-arm`), then pushes both to `ghcr.io/<owner>/orbit-web:<version>-<arch>`.
   - `publish` (`environment: orbit-web-release`): creates the multi-arch manifest `ghcr.io/<owner>/orbit-web:<version>`
     (and `:latest` only for non-prerelease tags), records its immutable `sha256:` digest, and creates/updates the GitHub
     Release `orbit-web-v<version>` (marked **Pre-release** for prereleases).
   - `deploy-azure` (`environment: orbit-web-azure`): signs in to Azure via OIDC, invokes `scripts/vm-deploy.sh` on the
     VM via `az vm run-command invoke`, fetches the commit's `compose.published.yaml` (SHA-256 verified), pulls
     `ghcr.io/<owner>/orbit-web:<version>` (digest verified), preserves `.env` (updating only `ORBIT_WEB_TAG`), runs
     `docker compose up -d`, verifies `GET /api/setup/status` reports `<version>`, and prunes old unused images.

2. **Manual run (`workflow_dispatch`):**
   - Run **Actions → Orbit Web release → Run workflow** on `0.9.0` (for `0.9.0-rc01`) or `main` (for final `0.9.0`).
   - Set `deploy_only: true` to deploy an already-published GHCR image without rebuilding.
   - Set `reset_db: true` and `reset_confirm: <ORBIT_WEB_NAME>` (for example `orbit-web`) **only** when performing a
     breaking fresh-database rollout (such as upgrading from `0.8.x` to `0.9.0-rc01`): `vm-deploy.sh` backs up the existing
     PostgreSQL database into `<deploy_dir>/backups/`, destroys workforce storage, resets volumes, and starts fresh.

## One-time setup: Azure OIDC and GitHub Environments

### 1. Run the Azure OIDC bootstrap script

Sign in locally with the Azure account that owns the Orbit Web VM (`az login`), then run:

```bash
node integrations/orbit-web/scripts/setup-azure-oidc.mjs \
  --subscription=<your-azure-subscription-id> \
  --resource-group=<your-resource-group> \
  --vm-name=<your-vm-name> \
  --repository=cuongngoht/orbit \
  --environment=orbit-web-azure \
  --deploy-dir=/opt/orbit-web \
  --runtime-security=false \
  --apply-gh
```

Pass `--runtime-security=true` if your Azure VM runs the Tetragon runtime security sensor (`docker/compose.runtime-security.yaml`). Omit `--apply-gh` if you prefer to set the GitHub Environment secrets/variables manually in the GitHub UI.

What the script configures:
- Entra ID App Registration + Service Principal (`orbit-web-github-deploy-<vm-name>`) with **zero client secrets**.
- Federated Identity Credential trusting **only** `repo:cuongngoht/orbit:environment:orbit-web-azure`.
- Least-privilege RBAC (`Virtual Machine Contributor`) scoped **only** to that single VM resource.

### 2. Configure GitHub Environments

In **Repository → Settings → Environments**:

- **`orbit-web-release`**
  - Add yourself as **Required reviewer** (optional, recommended so pushes still require approval before publishing).
  - Under **Deployment branches and tags**, allow `main`, `0.9.0` (or `release*`), and tag pattern `orbit-web-v*`.
- **`orbit-web-azure`**
  - Add yourself as **Required reviewer** (recommended, especially on a public repository).
  - Under **Deployment branches and tags**, allow `main`, `0.9.0` (or `release*`), and tag pattern `orbit-web-v*`.
  - **Secrets**: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`
  - **Variables**: `AZURE_RESOURCE_GROUP`, `AZURE_VM_NAME`, `AZURE_VM_DEPLOY_DIR` (default `/opt/orbit-web`), `AZURE_VM_RUNTIME_SECURITY` (`true` or `false`)

### 3. One-time VM prerequisites

The Linux Azure VM only needs Docker Engine + Docker Compose v2 (`docker compose version`), `curl`, `sha256sum`, `openssl`, and the Azure Linux VM Agent (installed by default on Azure Ubuntu images).

- On first deploy, `/opt/orbit-web/.env` is created automatically if missing (with generated DB passwords).
- For an existing VM with HTTPS reverse proxy, keep your existing `.env` (`ORBIT_WEB_ALLOWED_HOSTS`, `ORBIT_WEB_PUBLIC_ORIGIN`, `ORBIT_WEB_COOKIE_SECURE`, `ORBIT_WEB_DB_PASSWORD`, etc.) in `AZURE_VM_DEPLOY_DIR`; CI only updates `ORBIT_WEB_TAG`.
- Any VM-specific Compose overrides can be placed in `<deploy_dir>/compose.override.yaml` and are automatically picked up by every deploy.
- Remember to make the GHCR package `ghcr.io/cuongngoht/orbit-web` **public** so the VM can `docker compose pull` without storing a registry token on the VM.
