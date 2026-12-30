// THE LIVE TIER (npm run test:live -w @orbit-web/api): what only GitHub and Azure DevOps themselves can show, asked with
// GitHub CLI and the Azure CLI as they are installed here. Never run with the other tests, and nothing of it is a pass where
// it was not run: a provider nobody named is skipped, and said to be.
//
// Whoever runs it says with which sign-in, and what may be read:
//
//   ORBIT_WEB_LIVE_GITHUB_PROFILE      the folder GitHub CLI keeps a sign-in in, made for this:
//                                        GH_CONFIG_DIR=<folder> gh auth login --hostname github.com --web
//   ORBIT_WEB_LIVE_GITHUB_REPOSITORY   owner/name
//   ORBIT_WEB_LIVE_AZURE_PROFILE       the folder the Azure CLI keeps a sign-in in:
//                                        AZURE_CONFIG_DIR=<folder> az login --use-device-code --allow-no-subscriptions
//   ORBIT_WEB_LIVE_AZURE_REPOSITORY    organization/project/repository
//
// It only reads, unless one of these names that same repository again -- and the repository itself says that it is there for it,
// by a file `.orbit-web-live-test` on its default branch. Then one branch and one draft pull request are made there, looked at,
// and closed and deleted again:
//
//   ORBIT_WEB_LIVE_GITHUB_WRITES       owner/name
//   ORBIT_WEB_LIVE_AZURE_WRITES        organization/project/repository
//   ORBIT_WEB_LIVE_CHECKS_MINUTES      how long to wait there for a check to end (0)
//
// The sign-ins stay where they are: the CLIs read them, and nothing here does.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type AppConfig } from "../../src/config/config.js";
import { ensureDataDirs } from "../../src/config/data-dirs.js";

const given = (name: string): string | null => {
  const v = process.env[name]?.trim();
  return v === undefined || v === "" ? null : v;
};

export interface Live {
  profile: string;
  repository: string;
  writes: boolean;
  checksMs: number;
}

// What was named for one provider, or why nothing is asked of it.
export function named(provider: "GITHUB" | "AZURE"): Live | { skip: string } {
  const [profile, repository, writes] = ["PROFILE", "REPOSITORY", "WRITES"].map((k) => given(`ORBIT_WEB_LIVE_${provider}_${k}`)) as [string | null, string | null, string | null];
  if (profile === null || repository === null) return { skip: `nobody named a sign-in and a repository for it (ORBIT_WEB_LIVE_${provider}_PROFILE, ORBIT_WEB_LIVE_${provider}_REPOSITORY)` };
  if (!existsSync(profile)) throw new Error(`ORBIT_WEB_LIVE_${provider}_PROFILE is no folder here`);
  if (writes !== null && writes !== repository) throw new Error(`ORBIT_WEB_LIVE_${provider}_WRITES names another repository than the one that is read`);
  const minutes = Number(given("ORBIT_WEB_LIVE_CHECKS_MINUTES") ?? "0");
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error("ORBIT_WEB_LIVE_CHECKS_MINUTES takes a number of minutes");
  return { profile, repository, writes: writes !== null, checksMs: minutes * 60_000 };
}

// An Orbit Web's configuration in a folder of the moment, whose sign-ins are the ones that were named.
export function configured(o: { github?: string; azure?: string }): { config: AppConfig; gone(): void } {
  const root = mkdtempSync(join(tmpdir(), "orbit-web-live-"));
  const made = loadConfig({ ...process.env, ORBIT_WEB_DATA_DIR: root, ORBIT_WEB_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" });
  ensureDataDirs(made.data);
  const config = { ...made, data: { ...made.data, ...(o.github === undefined ? {} : { github: o.github }), ...(o.azure === undefined ? {} : { azure: o.azure }) } };
  return { config, gone: () => rmSync(root, { recursive: true, force: true }) };
}
