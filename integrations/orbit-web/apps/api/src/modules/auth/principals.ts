// Who a request is from, worked out once per request from what Orbit Web itself issued: a run's token (RUN_TOKEN_HEADER,
// minted for one run), a service account's key (0.8.2: `Authorization: Bearer orbk_…`, on the Enterprise API's door
// alone), a browser's session (its cookie), or neither. And where it came from: in the governed deployment, the agent
// container's network is a fact of the socket, which the agent cannot choose -- unlike a Host header or anything else a
// request says.
//
// A run's token never falls through to a cookie, and nothing from the agent's network is a person's, whatever cookie it
// carries: an agent never becomes an owner. On the Enterprise API's door a cookie is never read (an external system is
// never a person, and a page on another site has nothing to ride on), and nothing from a run's own network is anybody --
// the agent's network (governed) or an attempt's (the ranges ORBIT_WEB_ATTEMPT_SUBNETS cuts them from, when an operator
// set them): such a request is an agent reaching outside its doors. Anywhere else a key is never taken -- one sent there
// is said to be STRAY, and refused like a stray run token.
import { Inject, Injectable } from "@nestjs/common";
import { RUN_TOKEN_HEADER } from "@orbit-web/contracts";
import type { Request } from "express";
import { BlockList, isIPv4 } from "node:net";
import type { AppConfig } from "../../config/config.js";
import { parseSubnets } from "../../config/sandbox-config.js";
import { APP_CONFIG } from "../../core/tokens.js";
import { ApiKeyStore, looksLikeApiKey, type PresentedKey } from "../../infra/enterprise/api-keys.js";
import { RunBindingStore, sha256, type RunBinding } from "../../infra/governance/stores.js";
import { cookieValue, isEnterprisePath } from "../../infra/security/guards.js";
import { currentCorrelation } from "../../common/request-scope.js";
import { AccountsService } from "./accounts.service.js";
import { contextOf, type GovernanceContext, type Principal } from "./principal.js";

// The browser session's cookie.
export const SESSION_COOKIE = "orbit_web_session";

// What became of a service account's key on this request: none sent; on the Enterprise API's door, one that is a live
// key (`presented`) or one that is not; anywhere else, a key sent where none is taken.
export type KeyPresentation = "none" | "presented" | "invalid" | "stray";

export interface Resolution {
  principal: Principal;
  // A run token was presented and is not a live run's (or is a research run's, which opens the egress proxy alone).
  invalidRunToken: boolean;
  // The session token this request carried, when it named a live session (its owner is `principal`).
  sessionToken: string | null;
  apiKey: KeyPresentation;
  // The live key's service account and grant, when `apiKey` is "presented".
  presented: PresentedKey | null;
}

// The bearer value of an Authorization header, when there is one.
export function bearerOf(req: Request): string | null {
  const auth = req.headers.authorization;
  return typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
}

const unmapped = (address: string): string => (address.startsWith("::ffff:") ? address.slice(7) : address);

// The networks given as CIDR (`a.b.c.d/n`), as one list a socket's address is checked against.
export function networkList(cidrs: readonly string[]): BlockList {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [net, prefix] = cidr.split("/") as [string, string];
    list.addSubnet(net, Number(prefix), "ipv4");
  }
  return list;
}

export const fromNetwork = (list: BlockList, address: string | undefined): boolean => {
  const a = unmapped(address ?? "");
  return isIPv4(a) && list.check(a, "ipv4");
};

// The ranges attempts' networks are cut from, when an operator named them (a sandbox configuration that does not parse
// runs no attempt: nothing to tell apart).
const attemptRanges = (env: Readonly<Record<string, string | undefined>>): string[] => {
  try {
    return parseSubnets(env.ORBIT_WEB_ATTEMPT_SUBNETS);
  } catch {
    return [];
  }
};

@Injectable()
export class PrincipalResolver {
  private readonly cache = new WeakMap<Request, Promise<Resolution>>();
  private readonly settled = new WeakMap<Request, Resolution>();
  private readonly agentNetworks: BlockList;
  private readonly attemptNetworks: BlockList;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(RunBindingStore) private readonly runs: RunBindingStore,
    @Inject(ApiKeyStore) private readonly keys: ApiKeyStore,
  ) {
    this.agentNetworks = networkList(config.governance.agentNetworks);
    this.attemptNetworks = networkList(attemptRanges(config.sourceEnv));
  }

  fromAgentNetwork(req: Request): boolean {
    return this.config.governance.deployment === "governed" && fromNetwork(this.agentNetworks, req.socket.remoteAddress);
  }

  resolve(req: Request): Promise<Resolution> {
    const cached = this.cache.get(req);
    if (cached !== undefined) return cached;
    const resolution = this.compute(req).then((r) => (this.settled.set(req, r), r));
    this.cache.set(req, resolution);
    return resolution;
  }

  // The principal the gate established for this request (it resolved it before any route ran).
  of(req: Request): Principal {
    return this.settled.get(req)?.principal ?? { kind: "anonymous", agentNetwork: this.fromAgentNetwork(req) };
  }

  context(req: Request): GovernanceContext {
    return contextOf(this.of(req), currentCorrelation());
  }

  // The live key's service account and grant this request presented (the Enterprise API's routes read what its grant
  // allows from it).
  presented(req: Request): PresentedKey | null {
    return this.settled.get(req)?.presented ?? null;
  }

  // A live run's binding for a token: not ended, not past its time.
  async binding(token: string): Promise<RunBinding | null> {
    const b = await this.runs.byToken(sha256(token));
    return b !== null && b.endedAt === null && Date.parse(b.expiresAt) > Date.now() ? b : null;
  }

  private async compute(req: Request): Promise<Resolution> {
    const agentNetwork = this.fromAgentNetwork(req);
    const anonymous: Principal = { kind: "anonymous", agentNetwork };
    const nobody = { principal: anonymous, invalidRunToken: false, sessionToken: null, apiKey: "none", presented: null } satisfies Resolution;
    const runToken = req.headers[RUN_TOKEN_HEADER];
    if (typeof runToken === "string" && runToken.length > 0) {
      const binding = await this.binding(runToken);
      // A research run's token, and an employee's answer in CEO Chat (no tool), open the egress proxy alone: never the
      // agent gateway, the tool endpoint or anything else.
      if (binding === null || binding.kind === "research" || binding.kind === "executive") return { ...nobody, invalidRunToken: true };
      return { ...nobody, principal: { kind: "agent", binding } };
    }
    const bearer = bearerOf(req);
    if (isEnterprisePath(req)) return agentNetwork || fromNetwork(this.attemptNetworks, req.socket.remoteAddress) ? { ...nobody, principal: { kind: "anonymous", agentNetwork: true } } : this.external(bearer, nobody);
    if (bearer !== null && looksLikeApiKey(bearer)) return { ...nobody, apiKey: "stray" };
    const token = agentNetwork ? null : cookieValue(req.headers.cookie, SESSION_COOKIE);
    if (token === null || token.length === 0) return nobody;
    const resolved = await this.accounts.resolve(token);
    if (resolved === null) return nobody;
    return { ...nobody, principal: resolved.owner, sessionToken: token };
  }

  // On the Enterprise API's door: the service account a live key is, or nobody.
  private async external(bearer: string | null, nobody: Resolution): Promise<Resolution> {
    if (bearer === null) return nobody;
    const presented = looksLikeApiKey(bearer) ? await this.keys.verify(bearer, new Date().toISOString()) : null;
    if (presented === null) return { ...nobody, apiKey: "invalid" };
    const principal: Principal = { kind: "external", accountId: presented.accountId, serviceAccountId: presented.serviceAccountId, credentialId: presented.credentialId, name: presented.name };
    return { ...nobody, principal, apiKey: "presented", presented };
  }
}
