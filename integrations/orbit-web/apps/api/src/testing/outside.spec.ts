// The watch itself (testing/outside.ts): what looks for something has to be seen to look, or a tier that is silent proves nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { PUBLIC_HTTPS } from "../core/tokens.js";
import { WEBHOOK_TRANSPORT, type WebhookTransport } from "../contexts/delivery/application/webhook-transport.port.js";
import { EMAIL_PROVIDERS, type EmailProviderRegistry } from "../contexts/email/application/email-provider.port.js";
import { SANDBOX_PROVIDER, type SandboxProvider } from "../contexts/execution/application/sandbox.port.js";
import type { Db } from "../infra/db/db.js";
import type { HttpPort, HttpRequest } from "../infra/egress/https.js";
import type { Call } from "./fake-process.js";
import { Outside } from "./outside.js";

// Whatever is asked of it, it answers that it was asked.
const answers = <T extends object>(): T => new Proxy({}, { get: (_, key) => () => Promise.resolve(`${String(key)} was asked`) }) as T;

// Everything there is to go out by, used once each while a transaction is open or while none is: what the watch told of it.
async function goOut(open: boolean): Promise<string[]> {
  const told: string[] = [];
  const outside = new Outside((what) => void told.push(what));
  outside.of({ inTransaction: () => open } as unknown as Db);
  const program = (file: string, ...args: string[]) => outside.program({ file, args, cwd: "/", env: {} } as unknown as Call);
  program("/usr/bin/gh", "api", "--include", "user");
  program("/usr/bin/git", "-c", "gc.auto=0", "push", "https://github.com/acme/tools.git");
  program("/usr/bin/git", "rev-parse", "HEAD");
  const https = outside.heard(PUBLIC_HTTPS, ((r: HttpRequest) => Promise.resolve(r.url)) as unknown as HttpPort) as HttpPort;
  assert.equal(await https({ method: "GET", url: "https://graph.microsoft.com/v1.0/me?token=x" }), "https://graph.microsoft.com/v1.0/me?token=x");
  const sandbox = outside.heard(SANDBOX_PROVIDER, answers<SandboxProvider>()) as unknown as Record<string, () => Promise<string>>;
  assert.equal(await sandbox.startAttempt?.(), "startAttempt was asked");
  assert.equal(await sandbox.capabilities?.(), "capabilities was asked");
  const webhooks = outside.heard(WEBHOOK_TRANSPORT, answers<WebhookTransport>()) as unknown as Record<string, () => Promise<string>>;
  assert.equal(await webhooks.post?.(), "post was asked");
  const registry = { get: (kind: string) => Promise.resolve(kind === "google" ? { provider: answers(), redirectUri: "https://orbit.example.com/back" } : null) };
  const mailboxes = outside.heard(EMAIL_PROVIDERS, registry) as EmailProviderRegistry;
  assert.equal(await mailboxes.get("microsoft"), null);
  const there = await mailboxes.get("google");
  assert.equal(there?.redirectUri, "https://orbit.example.com/back");
  assert.equal(await (there?.provider as unknown as Record<string, () => Promise<string>>).list?.(), "list was asked");
  assert.equal(outside.heard("another door", registry), registry, "what is none of these doors is given as it is");
  return told;
}

test("the watch tells of each door that is used while a transaction is open, by no more than where it leads, and of none while it is not", async () => {
  assert.deepEqual(await goOut(true), [
    "gh api --include user, by somebody",
    "git push, by somebody",
    "GET graph.microsoft.com, by somebody",
    "sandbox.startAttempt, by somebody",
    "webhook.post, by somebody",
    "google mailbox.list, by somebody",
  ]);
  assert.deepEqual(await goOut(false), []);
});

test("a test file in which something was asked inside a transaction fails as its process ends, and says what", () => {
  const file = (open: boolean) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { Outside } = await import(${JSON.stringify(new URL("./outside.js", import.meta.url).href)});
         const outside = new Outside();
         outside.of({ inTransaction: () => ${open} });
         outside.program({ file: "/usr/bin/az", args: ["rest", "--method", "get", "--url", "https://dev.azure.com/acme"], cwd: "/", env: {} });`,
      ],
      { encoding: "utf8" },
    );
  const inside = file(true);
  assert.deepEqual([inside.status, inside.stderr], [1, "asked for while a transaction was open:\n  az rest --method get, by somebody\n"]);
  assert.deepEqual([file(false).status, file(false).stderr], [0, ""]);
});
