// PRELOADED INTO A COMMAND (`node --import`): every door Node has to a network is shut before the command's first line, so
// reaching for one is a crash with a name and never a quiet success -- or a quiet fallback nobody noticed.
import dgram from "node:dgram";
import dns from "node:dns";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";

const shut = (door) => () => {
  process.stderr.write(`NETWORK ASKED FOR: ${door}\n`);
  process.exit(97);
};

const DOORS = [[net.Socket.prototype, "connect"], [net, "connect"], [net, "createConnection"], [net.Server.prototype, "listen"], [tls, "connect"], [dns, "lookup"], [dns, "resolve"], [dns.promises, "lookup"], [http, "request"], [http, "get"], [https, "request"], [https, "get"], [http2, "connect"], [dgram, "createSocket"], [globalThis, "fetch"], [globalThis, "WebSocket"]];

for (const [where, name] of DOORS) Object.defineProperty(where, name, { value: shut(name), configurable: true, writable: true });

syncBuiltinESMExports();
