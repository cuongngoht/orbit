// THE ORBIT PLUGIN as this installation has it: its version (its manifest) and a DIGEST of what it is -- the SHA-256 of
// every file of the parts Claude Code loads and runs from it (its manifest, hooks, skills, agents, commands and the code
// they call), path by path. An account owner's consent to load it (plugin_grants) is for exactly one digest: an
// upgraded plugin is a new one, and is not loaded until its owner confirms it.
//
// Also computes and verifies the read-only ORBIT ENGINE SUBSET for the Software Factory tool plane (ADR 0065 §9),
// which explicitly excludes hooks/, hooks.json, control-server/, evaluator/, integrations/ and .mcp.json so native
// hooks never run in a credential-bearing process and consent for the executed workstation artifact stays distinct
// from native Claude Code plugin consent.
//
// Read once per process unless `fresh: true` is passed (for live digest-drift checks), and never through a symbolic link.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface PluginInfo {
  installed: boolean;
  version: string | null;
  digest: string | null;
}

export interface EngineSubsetManifestFile {
  path: string;
  sha256: string;
  bytes: number;
}

export interface EngineSubsetInfo {
  installed: boolean;
  version: string | null;
  commit: string | null;
  digest: string | null;
  fileCount: number;
  manifestPresent: boolean;
  manifestValid: boolean;
  manifestError: string | null;
  hooksExcluded: boolean;
}

// What of the plugin directory makes the plugin: what Claude Code loads, and what those parts run.
const PARTS = [".claude-plugin", "hooks", "skills", "agents", "commands", "cli", "src", "catalog", "templates", "schemas", "hooks.json", "plugin.json", "package.json", ".mcp.json"];
const SKIP = new Set(["node_modules", ".git"]);
const MAX_FILES = 20_000;

// Verified read-only Engine subset packaged for credential-free Software Factory workstations (no hooks, no .mcp.json).
export const ENGINE_SUBSET_PARTS = [".claude-plugin/plugin.json", "package.json", "src", "cli", "catalog", "skills", "schemas", "templates"] as const;
export const ENGINE_SUBSET_EXCLUDED = ["hooks", "hooks.json", "control-server", "evaluator", "integrations", ".mcp.json"] as const;
const ENGINE_SKIP = new Set<string>(["node_modules", ".git", ...ENGINE_SUBSET_EXCLUDED]);

async function filesOf(root: string, rel: string, out: string[], skip: ReadonlySet<string> = SKIP): Promise<void> {
  if (out.length >= MAX_FILES) return;
  let entries;
  try {
    entries = await readdir(join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const path = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isSymbolicLink() || skip.has(e.name)) continue;
    if (e.isDirectory()) await filesOf(root, path, out, skip);
    else if (e.isFile()) out.push(path);
  }
}

// The plugin's manifest when it is Orbit's (null: no manifest, an unreadable one, or another plugin's).
async function orbitManifest(dir: string): Promise<{ version: string | null } | null> {
  try {
    const manifest = JSON.parse(await readFile(join(dir, ".claude-plugin", "plugin.json"), "utf8")) as { name?: unknown; version?: unknown };
    return manifest.name === "orbit" ? { version: typeof manifest.version === "string" ? manifest.version : null } : null;
  } catch {
    return null;
  }
}

async function readInfo(dir: string): Promise<PluginInfo> {
  const manifest = await orbitManifest(dir);
  if (manifest === null) return { installed: false, version: null, digest: null };
  const files: string[] = [];
  const top = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const part of PARTS) {
    const entry = top.find((e) => e.name === part);
    if (entry === undefined || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await filesOf(dir, part, files);
    else if (entry.isFile()) files.push(part);
  }
  const all = createHash("sha256");
  for (const path of files) {
    const bytes = await readFile(join(dir, path)).catch(() => null);
    if (bytes === null) continue;
    all.update(`${path}\0${createHash("sha256").update(bytes).digest("hex")}\n`);
  }
  return { installed: true, version: manifest.version, digest: all.digest("hex") };
}

async function readEngineSubset(dir: string): Promise<EngineSubsetInfo> {
  const none = (manifestError: string | null = null, manifestPresent = false): EngineSubsetInfo => ({
    installed: false,
    version: null,
    commit: null,
    digest: null,
    fileCount: 0,
    manifestPresent,
    manifestValid: false,
    manifestError,
    hooksExcluded: true,
  });
  const pluginManifest = await orbitManifest(dir);
  if (pluginManifest === null) return none();

  const files: string[] = [];
  for (const part of ENGINE_SUBSET_PARTS) {
    const full = join(dir, part);
    const st = await lstat(full).catch(() => null);
    if (st === null || st.isSymbolicLink()) continue;
    if (st.isDirectory()) await filesOf(dir, part, files, ENGINE_SKIP);
    else if (st.isFile()) files.push(part);
  }
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const perFile = new Map<string, { sha256: string; bytes: number }>();
  const all = createHash("sha256");
  for (const rel of files) {
    const bytes = await readFile(join(dir, rel)).catch(() => null);
    if (bytes === null) continue;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    perFile.set(rel, { sha256, bytes: bytes.length });
    all.update(`${rel}\0${sha256}\n`);
  }
  const digest = all.digest("hex");

  // Optional packaged manifest.json verification (always present in container workstation image).
  const manifestPath = join(dir, "manifest.json");
  const manifestRaw = await readFile(manifestPath, "utf8").catch(() => null);
  let commit: string | null = null;
  let manifestPresent = false;
  let manifestValid = true;
  let manifestError: string | null = null;
  let hooksExcluded = true;

  if (manifestRaw !== null) {
    manifestPresent = true;
    try {
      const parsed = JSON.parse(manifestRaw) as {
        schemaVersion?: unknown;
        name?: unknown;
        commit?: unknown;
        digest?: unknown;
        files?: unknown;
      };
      if (parsed.schemaVersion !== 1 || parsed.name !== "orbit-engine-subset") {
        manifestValid = false;
        manifestError = "manifest.json has unexpected schemaVersion or name";
      } else {
        commit = typeof parsed.commit === "string" && parsed.commit.length > 0 ? parsed.commit : null;
        if (!Array.isArray(parsed.files)) {
          manifestValid = false;
          manifestError = "manifest.json files entry is not an array";
        } else {
          const listed = parsed.files as EngineSubsetManifestFile[];
          const seen = new Set<string>();
          for (const item of listed) {
            if (typeof item?.path !== "string" || typeof item?.sha256 !== "string") {
              manifestValid = false;
              manifestError = "manifest.json contains a malformed file record";
              break;
            }
            const segs = item.path.split("/");
            if (segs.some((s) => ENGINE_SKIP.has(s))) {
              hooksExcluded = false;
              manifestValid = false;
              manifestError = `manifest.json includes excluded path "${item.path}"`;
              break;
            }
            const actual = perFile.get(item.path);
            if (actual === undefined || actual.sha256 !== item.sha256) {
              manifestValid = false;
              manifestError = `Engine subset file "${item.path}" does not match manifest.json digest`;
              break;
            }
            seen.add(item.path);
          }
          if (manifestValid && seen.size !== perFile.size) {
            manifestValid = false;
            manifestError = `Engine subset file count (${perFile.size}) differs from manifest.json (${seen.size})`;
          }
          if (manifestValid && parsed.digest !== digest) {
            manifestValid = false;
            manifestError = "Engine subset overall digest does not match manifest.json";
          }
        }
      }
    } catch {
      manifestValid = false;
      manifestError = "manifest.json could not be parsed";
    }
  }

  return {
    installed: true,
    version: pluginManifest.version,
    commit,
    digest,
    fileCount: perFile.size,
    manifestPresent,
    manifestValid,
    manifestError,
    hooksExcluded,
  };
}

const known = new Map<string, Promise<PluginInfo>>();
const knownSubsets = new Map<string, Promise<EngineSubsetInfo>>();

// The plugin at `dir`, read once.
export function orbitPlugin(dir: string): Promise<PluginInfo> {
  let info = known.get(dir);
  if (info === undefined) {
    info = readInfo(dir);
    known.set(dir, info);
  }
  return info;
}

// The read-only Orbit Engine subset at `dir` (fresh: true bypasses process cache to detect on-disk digest changes).
export function orbitEngineSubset(dir: string, options?: { fresh?: boolean }): Promise<EngineSubsetInfo> {
  if (options?.fresh === true) {
    const fresh = readEngineSubset(dir);
    knownSubsets.set(dir, fresh);
    return fresh;
  }
  let info = knownSubsets.get(dir);
  if (info === undefined) {
    info = readEngineSubset(dir);
    knownSubsets.set(dir, info);
  }
  return info;
}

export function invalidateEngineSubsetCache(dir?: string): void {
  if (dir === undefined) knownSubsets.clear();
  else knownSubsets.delete(dir);
}
