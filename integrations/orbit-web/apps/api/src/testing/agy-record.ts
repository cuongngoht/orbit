// agy's RECORD of a conversation, as agy 1.5.21 keeps it (observed in model plane containers): a SQLite file per
// conversation in the run's HOME, a `steps` row per step -- its type, and in its metadata (a protobuf message) field 4 for
// each tool it called (1 the call's id, 2 the tool's name, 3 its arguments) -- written while the run goes on (WAL) by agy's
// own connection, which stays open until agy ends. A spec's agy keeps one so; the types are agy's CORTEX_STEP_TYPE values.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGY_CONVERSATIONS } from "../modules/connections/agy-agent.js";

export const AGY_STEP = { USER_INPUT: 14, PLANNER_RESPONSE: 15, EPHEMERAL_MESSAGE: 90, GENERIC: 132 } as const;

const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  for (; v >= 0x80; v = Math.floor(v / 128)) out.push((v & 0x7f) | 0x80);
  return [...out, v];
};
const bytes = (field: number, value: number[] | string): number[] => {
  const b = typeof value === "string" ? [...Buffer.from(value)] : value;
  return [...varint(field * 8 + 2), ...varint(b.length), ...b];
};
const int = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)];
const toolCall = (name: string): number[] => bytes(4, [...bytes(1, "call_1567222921074450234"), ...bytes(2, name), ...bytes(3, '{"ServerName":"orbit_tools"}')]);

export interface AgyRecord {
  // One step as agy records it: its type and the tools it called, beside what else agy keeps in its metadata.
  step(index: number, type: number, names?: readonly string[]): void;
  count(): number;
  close(): void;
}

export function agyRecord(home: string, conversationId: string): AgyRecord {
  const dir = join(home, ...AGY_CONVERSATIONS);
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, `${conversationId}.db`));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, metadata blob)");
  const put = db.prepare("INSERT OR REPLACE INTO steps (idx, step_type, status, metadata) VALUES (?, ?, 3, ?)");
  let open = true;
  return {
    step: (index, type, names = []) => {
      put.run(index, type, Uint8Array.from([...bytes(1, [...int(1, 1796190566), ...int(2, 99503842)]), ...int(3, 2), ...names.flatMap(toolCall)]));
    },
    count: () => Number(db.prepare("SELECT count(*) AS n FROM steps").get()?.n),
    // As agy ends: its connection closed (once, however often a spec says so).
    close: () => {
      if (open) db.close();
      open = false;
    },
  };
}
