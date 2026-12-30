// WHAT IS ASKED OF SOMEBODY ELSE WHILE A TRANSACTION IS OPEN. A transaction holds one of the pool's connections and every row
// it locked, the account's audit chain among them, for as long as it runs: one that waits for a provider, for Microsoft or for
// an AI keeps everybody else of that account waiting too, and one that is rolled back takes back nothing of what it asked for.
// So nothing is asked inside one, and every harness holds to that. It listens at the doors everything goes out by -- the
// programs that are started, the requests over HTTPS, an employee's attempts, a mailbox, a webhook's receiver -- and a test
// file in which something was asked inside a transaction fails, whatever it tested, saying what was asked and who asked for it.
import { basename } from "node:path";
import { PUBLIC_HTTPS } from "../core/tokens.js";
import { WEBHOOK_TRANSPORT, type WebhookTransport } from "../contexts/delivery/application/webhook-transport.port.js";
import { EMAIL_PROVIDERS, type EmailProvider, type EmailProviderRegistry } from "../contexts/email/application/email-provider.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../contexts/execution/application/sandbox.port.js";
import type { Db } from "../infra/db/db.js";
import type { HttpPort } from "../infra/egress/https.js";
import type { Call } from "./fake-process.js";

// Orbit Web's own git, at work in a directory of Orbit Web's, asks nobody; what goes to a remote does.
const REMOTE = new Set(["clone", "fetch", "ls-remote", "pull", "push"]);
const named = (c: Call): string | null => {
  const program = basename(c.file);
  const verb = c.args.find((a) => REMOTE.has(a));
  if (program === "git") return verb === undefined ? null : `git ${verb}`;
  return `${program} ${c.args.slice(0, 3).join(" ")}`.trim();
};

// Who asked, and for whom: the lines of this very call that are Orbit Web's own and no test's, the nearest first.
const askers = (): string => {
  const depth = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const lines = (new Error().stack ?? "").split("\n").filter((l) => l.includes("/src/") && !l.includes("/src/testing/") && !l.includes("/src/infra/"));
  Error.stackTraceLimit = depth;
  return lines.length === 0 ? "somebody" : lines.slice(0, 8).map((l) => l.trim().replace(/^at (async )?/, "").replace(/ \(.*\//, " (")).join(" < ");
};

// What this file's servers asked for, told as its process ends: a server that is closed is closed, whatever it did.
const asked = new Set<string>();
process.once("exit", () => {
  if (asked.size === 0) return;
  process.stderr.write(`asked for while a transaction was open:\n${[...asked].sort().map((a) => `  ${a}\n`).join("")}`);
  process.exitCode = 1;
});

// What of a sandbox is an AI at work; the rest of it is this host's own (its disks, its limits).
const AT_WORK: readonly (keyof SandboxProvider)[] = ["startAttempt", "open", "modelPlane", "exec"];
// What of a mailbox's provider is asked of it; the rest is what is known of it here.
const MAILBOX: readonly (keyof EmailProvider)[] = ["exchangeCode", "refresh", "identity", "revoke", "folders", "standing", "list", "search", "message", "attachment", "headers", "send", "syncStart", "changes", "arrival"];
const RECEIVER: readonly (keyof WebhookTransport)[] = ["post"];

export class Outside {
  private db: Db | null = null;

  constructor(private readonly tell: (what: string) => void = (what) => void asked.add(what)) {}

  // From now on: before the application is there nobody has a transaction.
  of(db: Db): void {
    this.db = db;
  }

  private note(what: string): void {
    if (this.db?.inTransaction() === true) this.tell(`${what}, by ${askers()}`);
  }

  readonly program = (c: Call): void => {
    const what = named(c);
    if (what !== null) this.note(what);
  };

  // What a test gives a server to go out by, heard as it is used (`token`: which door it is). The installation's own ways out
  // are the programs and HTTPS.
  heard(token: unknown, value: unknown): unknown {
    if (token === PUBLIC_HTTPS) return this.https(value as HttpPort);
    if (token === SANDBOX_PROVIDER) return this.over(value as SandboxProvider, "sandbox", AT_WORK);
    if (token === WEBHOOK_TRANSPORT) return this.over(value as WebhookTransport, "webhook", RECEIVER);
    return token === EMAIL_PROVIDERS ? this.mailboxes(value as EmailProviderRegistry) : value;
  }

  private https(port: HttpPort): HttpPort {
    return (r) => {
      this.note(`${r.method} ${new URL(r.url).host}`);
      return port(r);
    };
  }

  private mailboxes(registry: EmailProviderRegistry): EmailProviderRegistry {
    const get: EmailProviderRegistry["get"] = async (kind) => {
      const there = await registry.get(kind);
      return there === null ? null : { ...there, provider: this.over(there.provider, `${kind} mailbox`, MAILBOX) };
    };
    return new Proxy(registry, { get: (target, key) => (key === "get" ? get : (Reflect.get(target, key, target) as unknown)) });
  }

  // A port as it is, but for these of its methods: they are what goes out by it.
  private over<T extends object>(port: T, name: string, asks: readonly (keyof T)[]): T {
    return new Proxy(port, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== "function" || !asks.includes(key as keyof T)) return value;
        return (...args: unknown[]): unknown => {
          this.note(`${name}.${String(key)}`);
          return Reflect.apply(value, target, args);
        };
      },
    });
  }
}
