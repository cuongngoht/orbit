// The LESSON port: the lessons themselves, and the small amount of state the
// tool needs to keep about them.
//
// The split matters. `memory/` is what a person opens -- lessons and the rollups
// rendered from them. `state/` is bookkeeping: the on/off switch, how far each
// evidence source has been read, what has been forgotten, what was last projected.
// State is NEVER projected into Claude Code's memory directory: a tombstone and a
// watermark are not things anyone wants recalled into a conversation.
//
// Two shapes, two rules about damage, and they are opposites on purpose:
//   a lesson is one merged document a human may have touched -- an unreadable one
//     is kept exactly as it is and reported, never rewritten, never dropped;
//   a tombstone or a finding is an independent machine-written line -- a torn one
//     is dropped and the file survives, which is what src/memory/index.mjs does.
// Same principle both times: lose the smallest thing it is safe to lose. What is
// safe to lose differs because the data differs.
//
// Whoever writes a lesson over one, or takes one away, has looked first at what is
// there or was forgotten -- a person's word, an analysis, an import (0.7.0) -- so
// the look and the write are one turn (`transact`), and one that lost its turn
// writes nothing after it (src/store/lock.mjs `turnsIn`).
import { join } from "node:path";
import { BAK, blank, madeSure, unreadable, writeAtomic } from "../store/atomic.mjs";
import { appendLine } from "../store/lines.mjs";
import { turnsIn } from "../store/lock.mjs";
import { formatLesson, parseLesson } from "./lesson.mjs";
import { storePaths } from "./store.mjs";

const BUSY = "another session is writing this project's lessons — try again in a moment";

export function createLessons(root, io, opts = {}) {
  const paths = storePaths(root);
  const { io: turning, transact, quiet } = turnsIn(paths.state, io, BUSY);
  const ctx = { paths, io: turning, envOff: opts.envOff ?? null };
  return { root, paths, host: io.host, transact, quiet, ...lessonApi(ctx), ...switchApi(ctx), ...stateApi(ctx), ...logApi(ctx) };
}

const lessonApi = (c) => ({
  all: () => allLessons(c),
  find: (id) => allLessons(c).find((l) => l.id === id) ?? null,
  // One lesson by the name of its file, which is its id as this tool writes one: for a caller with a thousand ids to ask
  // about. A file nothing can read is THERE and reads as nothing, and the two answers together say so.
  read: (id) => (c.io.exists(lessonFile(c, id)) ? oneLesson(c, `${id}.md`) : null),
  has: (id) => !blank(c.io.read(lessonFile(c, id))),
  // Of one look, as src/store/fact-room.mjs says why.
  damaged: (id) => ((text) => !blank(text) && parseLesson(text) === null)(c.io.read(lessonFile(c, id))),
  save: (lesson) => writeAtomic(lessonFile(c, lesson.id), formatLesson(lesson), c.io),
  remove: (id) => removeLesson(c, id),
  madeSure: () => madeSure(c.io, [c.paths.lessons]),
});

const lessonFile = (c, id) => join(c.paths.lessons, `${id}.md`);

function allLessons(c) {
  const files = c.io.list(c.paths.lessons).filter((n) => n.endsWith(".md"));
  return files.map((n) => oneLesson(c, n)).filter(Boolean);
}

// One that went away since it was listed was forgotten, or its import was taken back: it is not damaged. Nor is one with
// nothing in it (src/store/atomic.mjs).
function oneLesson(c, name) {
  const file = join(c.paths.lessons, name);
  const text = c.io.read(file);
  const lesson = parseLesson(text, file);
  if (!lesson && !blank(text)) unreadable(c.io, file, text, { kind: "lesson", say: `${name} is not in the shape this tool writes — it is left exactly as it is, and will not be updated` });
  return lesson;
}

// The one write that keeps no backup. A .bak holding the text of a lesson
// somebody asked to forget would defeat the whole point of forgetting it.
function removeLesson(c, id) {
  const file = lessonFile(c, id);
  if (!c.io.exists(file)) return false;
  c.io.removeFile(file);
  c.io.removeFile(`${file}${BAK}`);
  return true;
}

const switchApi = (c) => ({
  auto: () => autoState(c),
  setAuto: (on, why) => writeJson(c, c.paths.switchFile, { v: 1, on, why, at: c.io.now(), by: c.io.host }),
});

// The environment wins over the file, so a CI job can turn learning off for one
// run without editing a machine's state -- and it SAYS which switch was the one
// that stopped it, because "nothing happened" with no reason is the least useful
// thing a tool can print.
function autoState(c) {
  if (c.envOff) return { on: false, why: c.envOff };
  const saved = readJson(c, c.paths.switchFile, null);
  if (saved?.on === false) return { on: false, why: `turned off with \`learn auto off\` on ${saved.at}` };
  return { on: true, why: "auto-learning is on" };
}

const stateApi = (c) => ({
  watermark: () => readJson(c, hostFile(c.paths.watermarks, c.io.host, "json"), null),
  setWatermark: (w) => writeJson(c, hostFile(c.paths.watermarks, c.io.host, "json"), w),
  projection: () => readJson(c, c.paths.projected, null),
  setProjection: (p) => writeJson(c, c.paths.projected, p),
  nativeCache: () => readJson(c, c.paths.native, null),
  setNativeCache: (r) => writeJson(c, c.paths.native, r),
});

const logApi = (c) => ({
  tombstones: () => readLines(c, c.paths.tombstones),
  addTombstone: (t) => addLine(c, c.paths.tombstones, t),
  findings: () => readLines(c, c.paths.findings),
  addFinding: (f) => addLine(c, c.paths.findings, f),
});

const hostFile = (dir, host, ext) => join(dir, `${host}.${ext}`);

const readJson = (c, file, fallback) => jsonOr(c.io.read(file), fallback);

const writeJson = (c, file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`, c.io);

const addLine = (c, dir, record) => appendLine(c.io, hostFile(dir, c.io.host, "jsonl"), { at: c.io.now(), host: c.io.host, ...record });

function readLines(c, dir) {
  const files = c.io.list(dir).filter((n) => n.endsWith(".jsonl"));
  return files.flatMap((n) => parsedLines(c.io.read(join(dir, n))));
}

const parsedLines = (text) => String(text ?? "").split("\n").filter(Boolean).map((l) => jsonOr(l, null)).filter(Boolean);

function jsonOr(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}
