// HOW THE CONTROL PLANE FETCHES FROM A REPOSITORY'S SOURCE, the same for all that does (the mirrors of the company's
// repositories; the changes a review is about): never a tag, a submodule or anything but what is named, every object
// checked as it arrives, and over https alone -- but from a source the operator named as a directory
// (ORBIT_WEB_GITHUB_URL=file:///…), fetched as one. No hook of the repository written to ever runs.
import { endedHow, type RunResult } from "../../infra/process/process.port.js";
import { redactSecrets } from "../../infra/security/redact.js";

export const SAFE_FETCH = ["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
export const FETCH_ONLY_NAMED = ["--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head"];

export const transportOf = (url: string): string[] => (url.startsWith("file:///") ? ["-c", "protocol.file.allow=always"] : []);

export const GIT_HARDENING = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

// The last thing git said, for a message: no secret, and not long.
export const gitSaid = (r: RunResult): string => redactSecrets((r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ")).slice(0, 300) || `git ${endedHow(r)}`;
