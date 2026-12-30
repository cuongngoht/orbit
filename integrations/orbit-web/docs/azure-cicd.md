# Orbit Unified CI/CD and Azure VM Deployment

`.github/workflows/orbit-web-release.yml` builds, verifies, publishes, and deploys **both** the **Orbit Engine Plugin**
and **Orbit Web** under one unified version:

- **Release branches (`0.9.0`, `release-*`, `release/*`, `Release-*`):** every push automatically advances the prerelease
  (`0.9.0-rc01` → `0.9.0-rc02` → `0.9.0-rc03` …), builds the multi-arch GHCR image (`linux/amd64` + `linux/arm64`) and
  plugin archive (`orbit-<version>.zip` + `.sha256`), publishes GitHub Pre-release `v<version>`, and deploys to the Azure VM.
- **`main`:** pushing or merging drops `-rcXX`, ships the final release `v<base>` (moves `:latest`, non-prerelease), and
  deploys to the Azure VM. Subsequent pushes on `main` skip cleanly until `package.json` advances to the next version.
- **Manual `workflow_dispatch`:** supports optional explicit `version`, `deploy_only: true` (re-deploy an existing GHCR
  tag without rebuilding), and opt-in `reset_db: true` + `reset_confirm` (backs up PostgreSQL and resets Orbit DB/data
  volumes while keeping any reverse proxy / Caddy TLS certificates intact).

Because this is a public repository, **zero server addresses, subscription IDs, tenant IDs, SSH keys, or passwords live
in Git**: Azure authentication uses a **User-Assigned Managed Identity** with **OIDC Federated Credentials** (no Entra ID
admin permissions needed, no static client secrets, no public SSH port).

## One-time setup: Azure Managed Identity OIDC and GitHub Environments

### 1. Create the Managed Identity and VM-scoped RBAC

Sign in with `az login` to the subscription hosting the VM (Resource Group Owner is enough):

```bash
node integrations/orbit-web/scripts/setup-azure-oidc.mjs \
  --subscription=<your-azure-subscription-id> \
  --resource-group=<your-resource-group> \
  --vm-name=<your-vm-name> \
  --repository=cuongngoht/orbit \
  --environment=orbit-web-azure \
  --deploy-dir=/opt/orbit-web-deploy \
  --runtime-security=true \
  --apply-gh
```

### 2. Configure GitHub Environments

In **Repository → Settings → Environments**:

- **`orbit-web-release`**
  - Under **Deployment branches and tags**, allow `main`, `0.9.0` (or `release*`), and tags `v*` / `orbit-web-v*`.
- **`orbit-web-azure`**
  - Under **Deployment branches and tags**, allow `main`, `0.9.0` (or `release*`), and tags `v*` / `orbit-web-v*`.
  - **Secrets**: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`
  - **Variables**: `AZURE_RESOURCE_GROUP`, `AZURE_VM_NAME`, `AZURE_VM_DEPLOY_DIR`, `AZURE_VM_RUNTIME_SECURITY`

Make sure `ghcr.io/cuongngoht/orbit-web` is **Public** so the VM pulls images without storing a registry token.

### 3. Existing VM compatibility

`scripts/vm-deploy.sh` automatically detects an existing VM-managed `compose.yaml` (for example one running Caddy with
`Caddyfile`, `orbit-web.env`, `postgres.env`, `allocator.secret`, and `compose.runtime-security.yaml`) and preserves it,
updating only `ORBIT_WEB_TAG`, `compose.runtime-security.yaml`, and `postgres-init/10-orbit.sh`. On a brand-new VM with
no `compose.yaml`, it bootstraps from the commit's SHA-256-verified `compose.published.yaml`.
