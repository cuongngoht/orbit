// WHERE A SECRET MAY NOT BE FOUND, for tests: everything an Orbit Web logged while a suite ran, every frame the streams it
// follows carried, and every row of every table. What a suite made that is somebody's to hold alone is looked for in all of
// them at once.
import assert from "node:assert/strict";
import { Logger } from "@nestjs/common";
import type { Browser, Harness, OpenStream } from "./harness.js";

export class Leaks {
  readonly logged: string[] = [];
  readonly streams: OpenStream[] = [];

  // From now on, instead of the console (a harness silences Nest's own logger as it starts: call it after).
  listen(): this {
    const keep =
      (level: string) =>
      (...said: unknown[]): void =>
        void this.logged.push([level, ...said].map(String).join(" "));
    Logger.overrideLogger({ log: keep("log"), error: keep("error"), warn: keep("warn"), debug: keep("debug"), verbose: keep("verbose"), fatal: keep("fatal") });
    return this;
  }

  async follow(...browsers: Browser[]): Promise<void> {
    for (const b of browsers) this.streams.push(await b.stream("/api/events"));
  }

  close(): void {
    for (const s of this.streams) s.close();
  }

  async assertNowhere(h: Harness, secrets: readonly string[]): Promise<void> {
    const found = (text: string): string[] => secrets.filter((s) => text.includes(s));
    // (A server that started since would have silenced what is listened to, and nothing would be found in nothing.)
    new Logger("Leaks").warn("is this heard?");
    assert.match(this.logged.at(-1) ?? "", /is this heard\?/, "call listen() again after a server started");
    assert.deepEqual(found(this.logged.join("\n")), [], "a log");
    assert.deepEqual(found(JSON.stringify(this.streams.map((s) => s.events))), [], "a stream");
    const tables = await h.sql("SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')");
    for (const { s, t } of tables) {
      const rows = await h.sql(`SELECT x::text AS row FROM "${String(s)}"."${String(t)}" x`);
      assert.deepEqual(found(rows.map((r) => String(r.row)).join("\n")), [], `${String(s)}.${String(t)}`);
    }
  }
}
