import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import { allowedPrivate, forbiddenAddress } from "./addresses.js";
import { destinationPolicy, EgressError, pinnedRequest, type AddressPolicy } from "./pinned-request.js";

let server: Server;
let port: number;
// For these tests only: this machine's loopback on one port. No policy of Orbit Web's allows it.
const loopback = (p: () => number): AddressPolicy => ({ allows: (address, at) => address === "127.0.0.1" && at === p() });
const plain = { policy: loopback(() => port), protocols: ["http:"] as const, timeoutMs: 5_000, maxBytes: 1024 };
const refusal = (problem: string, sent: boolean) => (e: unknown) => e instanceof EgressError && e.problem === problem && e.sent === sent;

async function listening(s: { listen: (port: number, host: string, cb: () => void) => unknown; address: () => unknown }): Promise<number> {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return (s.address() as AddressInfo).port;
}

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const routes: Record<string, () => void> = {
        "/echo": () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ method: req.method, length: req.headers["content-length"] ?? null, body: Buffer.concat(chunks).toString(), cookie: req.headers.cookie ?? null, encoding: req.headers["accept-encoding"] ?? null, agent: req.headers["user-agent"] ?? null })),
        "/moved": () => res.writeHead(307, { location: "http://169.254.169.254/latest/meta-data/" }).end(),
        "/big": () => res.writeHead(200).end("x".repeat(4096)),
      };
      (routes[req.url ?? ""] ?? (() => res.writeHead(404).end()))();
    });
  });
  port = await listening(server);
});
after(() => new Promise<void>((r) => server.close(() => r())));

test("a request carries its body to the address that was checked -- resolved once -- and a redirect is answered, never followed", async () => {
  let lookups = 0;
  const once = (host: string) => {
    lookups += 1;
    return Promise.resolve(host === "hooks.local.test" ? ["127.0.0.1"] : []);
  };
  const answer = await pinnedRequest(`http://hooks.local.test:${port}/echo`, { ...plain, resolve: once, method: "POST", headers: { "content-type": "application/json" }, body: '{"delivery":"d-1"}' });
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body.toString()), { method: "POST", length: "18", body: '{"delivery":"d-1"}', cookie: null, encoding: "identity", agent: `OrbitWeb/${ORBIT_WEB_VERSION}` });
  assert.equal(lookups, 1);
  const named = await pinnedRequest(`http://127.0.0.1:${port}/echo`, { ...plain, method: "GET", headers: { "user-agent": "OrbitWeb-Research/test" } });
  assert.equal(JSON.parse(named.body.toString()).agent, "OrbitWeb-Research/test", "a caller may name itself");
  const moved = await pinnedRequest(`http://127.0.0.1:${port}/moved`, { ...plain, method: "POST", body: "x" });
  assert.deepEqual([moved.status, moved.headers.location], [307, "http://169.254.169.254/latest/meta-data/"], "the caller decides; nothing was sent there");
});

test("https only unless the caller allows http; a URL with a user name or password is never requested; every address a name resolves to is checked", async () => {
  await assert.rejects(pinnedRequest(`http://127.0.0.1:${port}/echo`, { ...plain, protocols: undefined, method: "GET" }), refusal("scheme", false));
  await assert.rejects(pinnedRequest(`http://user:pass@127.0.0.1:${port}/echo`, { ...plain, method: "GET" }), refusal("credentials", false));
  await assert.rejects(pinnedRequest("https://rebind.example/hook", { ...plain, protocols: ["https:"], method: "POST", resolve: () => Promise.resolve(["93.184.215.14", "10.0.0.5"]), policy: destinationPolicy({ installationAllows: null, ownerAllowsPrivate: false }) }), (e: unknown) => refusal("refused", false)(e) && (e as EgressError).detail.address === "10.0.0.5");
  await assert.rejects(pinnedRequest("https://nowhere.invalid/", { ...plain, protocols: ["https:"], method: "GET", resolve: () => Promise.reject(new Error("ENOTFOUND")) }), refusal("unresolved", false));
});

test("a name that resolves slower than the request has left runs out of the same deadline: never sent, never waited on", async () => {
  const started = Date.now();
  const never = () => new Promise<string[]>(() => undefined);
  await assert.rejects(pinnedRequest("http://slow-dns.test/echo", { ...plain, timeoutMs: 150, method: "POST", body: "x", resolve: never }), refusal("timeout", false));
  assert.ok(Date.now() - started < 2_000, `it waited ${Date.now() - started} ms`);
  // And one that answers late is not taken: the request already ran out.
  const late = () => new Promise<string[]>((r) => setTimeout(() => r(["127.0.0.1"]), 400));
  await assert.rejects(pinnedRequest(`http://late-dns.test:${port}/echo`, { ...plain, timeoutMs: 100, method: "GET", resolve: late }), refusal("timeout", false));
});

test("a destination reaches the public internet on any port, and an internal range only when the installation names it AND the owner allows it -- never loopback, this host or the metadata service", () => {
  const installation = allowedPrivate(["10.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16"]);
  const open = destinationPolicy({ installationAllows: installation, ownerAllowsPrivate: true });
  const ownerSaidNo = destinationPolicy({ installationAllows: installation, ownerAllowsPrivate: false });
  const installationSaidNo = destinationPolicy({ installationAllows: null, ownerAllowsPrivate: true });
  assert.equal(open.allows("93.184.215.14", 8443), true);
  assert.equal(open.allows("10.1.2.3", 443), true);
  assert.equal(ownerSaidNo.allows("10.1.2.3", 443), false);
  assert.equal(installationSaidNo.allows("10.1.2.3", 443), false);
  for (const address of ["127.0.0.1", "169.254.169.254", "::1", "::ffff:10.1.2.3", "64:ff9b::a00:1", "192.168.1.1"]) assert.equal(open.allows(address, 443), address === "::ffff:10.1.2.3", address);
  assert.equal(open.allows("93.184.215.14", 0), false);
});

test("an installation's range never reaches this host: whatever it names, \"this network\" (0.0.0.0/8), loopback and the metadata service stay out", () => {
  const everything = destinationPolicy({ installationAllows: allowedPrivate(["0.0.0.0/0"]), ownerAllowsPrivate: true });
  for (const address of ["0.0.0.0", "0.1.2.3", "0.255.255.255", "127.0.0.1", "127.255.255.254", "169.254.169.254", "::ffff:0.0.0.0", "::ffff:127.0.0.1"]) assert.equal(everything.allows(address, 443), false, address);
  for (const address of ["10.1.2.3", "172.16.0.1", "192.168.1.1", "100.64.0.1", "169.254.1.1"]) assert.equal(everything.allows(address, 443), true, address);
  assert.equal(forbiddenAddress("0.0.0.0", new Set(), allowedPrivate(["0.0.0.0/8"])), true);
});

test("a failure says whether the request may have been read: refused at the door or before a handshake ended, never sent; taken and never answered, perhaps", async () => {
  const closed = createTcpServer();
  const closedPort = await listening(closed);
  await new Promise<void>((r) => closed.close(() => r()));
  await assert.rejects(pinnedRequest(`http://127.0.0.1:${closedPort}/hook`, { ...plain, policy: loopback(() => closedPort), method: "POST", body: "x" }), (e: unknown) => refusal("unreachable", false)(e) && (e as EgressError).detail.code === "ECONNREFUSED");

  // A server that answers a TLS client in plain text: the handshake never ends, so the request was never sent.
  const notTls = createTcpServer((socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
  const notTlsPort = await listening(notTls);
  try {
    await assert.rejects(pinnedRequest(`https://127.0.0.1:${notTlsPort}/hook`, { ...plain, protocols: ["https:"], policy: loopback(() => notTlsPort), method: "POST", body: "x" }), refusal("unreachable", false));
  } finally {
    notTls.close();
  }

  const silent = createTcpServer((socket) => socket.on("data", () => undefined));
  const silentPort = await listening(silent);
  const started = Date.now();
  try {
    await assert.rejects(pinnedRequest(`http://127.0.0.1:${silentPort}/hook`, { ...plain, policy: loopback(() => silentPort), method: "POST", body: "x", timeoutMs: 300 }), refusal("timeout", true));
    assert.ok(Date.now() - started < 2_000);
  } finally {
    silent.close();
  }
  await assert.rejects(pinnedRequest(`http://127.0.0.1:${port}/big`, { ...plain, method: "GET" }), refusal("too_large", true));
});
