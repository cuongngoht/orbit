// A session's workspace is always /data/workspaces/<session-id>/repository, and every path Orbit Web reads or
// removes there is checked to resolve (through symlinks) inside that root.
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { DataDirs } from "../config/config.js";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_SYMLINK_HOPS = 40;

export const isSessionId = (id: string): boolean => SESSION_ID.test(id);

export function sessionRoot(data: DataDirs, sessionId: string): string {
  if (!isSessionId(sessionId)) throw new Error("not a session id");
  return join(data.workspaces, sessionId);
}

export const repositoryDir = (data: DataDirs, sessionId: string): string => join(sessionRoot(data, sessionId), "repository");

// Resolves `input` following symlinks of every existing ancestor (including dangling symlinks), so non-existent child
// paths compare cleanly against a realpath'd root on symlinked hosts (e.g. macOS /var -> /private/var) and cannot hide
// behind a symlinked ancestor.
function canonicalPath(input: string, hops = 0): string {
  if (hops > MAX_SYMLINK_HOPS) return resolve(input);
  let current = resolve(input);
  const tail: string[] = [];
  for (;;) {
    if (existsSync(current)) {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail);
    }
    try {
      if (lstatSync(current).isSymbolicLink()) {
        const target = resolve(dirname(current), readlinkSync(current));
        return canonicalPath(tail.length === 0 ? target : join(target, ...tail), hops + 1);
      }
    } catch {
      // ENOENT: walk up to the nearest existing ancestor.
    }
    const parent = dirname(current);
    if (parent === current) return tail.length === 0 ? current : join(current, ...tail);
    tail.unshift(basename(current));
    current = parent;
  }
}

// Whether `path` resolves inside `root`, following symlinks of whatever part exists.
export function contained(root: string, path: string): boolean {
  const realRoot = canonicalPath(root);
  const realPath = canonicalPath(path);
  const rel = relative(realRoot, realPath);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && rel !== "..");
}
