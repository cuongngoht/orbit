// WHO IS ASKING, as Orbit Web itself established it -- never as a request says. Four kinds:
//
//   owner      a person whose browser signed in to Orbit with a username and a password: a session Orbit Web issued to
//              THAT browser (kept as its hash), for the USER who signed in, in that user's account. The person is the
//              owner of that account -- of its chats, its research, its AI connections and its governance. Nothing a
//              request carries names the account: it is the session's. No AI CLI's sign-in has any part in it.
//   agent      a run of an agent, by the token Orbit Web minted when it started that run and handed to that run's
//              process alone. An agent is never a person: it holds no session, owns nothing and decides nothing.
//   anonymous  everybody else -- including a caller that passed the access token. `agentNetwork`: the request came from
//              the agent container's network.
//   system     Orbit Web itself (a start, a scheduled report, the installation's own terminal), for an account or for
//              the deployment.
//   external   (0.8.2) an external system calling the Enterprise Department API with a key of one of the account's
//              service accounts -- by the key alone, checked against its digest, never a cookie. It is never a person:
//              it owns nothing, decides on no result, and reaches only what its service account was granted.
import { randomUUID } from "node:crypto";
import type { AuditPrincipalType } from "@orbit-web/governance-core";
import type { RunBinding } from "../../infra/governance/stores.js";

export interface Owner {
  kind: "owner";
  accountId: string;
  userId: string;
  // The browser session this request carried.
  sessionId: string;
  username: string;
  fullName: string;
  // The user's SHARE ADDRESS (contracts: shareAddressOf): their verified email, or `<username>@users.orbit.local` --
  // what others share with this user by, and what a share is matched against. Never an address mail is sent to.
  email: string;
  csrfToken: string;
  expiresAt: string;
}

export interface External {
  kind: "external";
  accountId: string;
  serviceAccountId: string;
  // The key it presented (its id, never its secret).
  credentialId: string;
  // The service account's name, as the account's owner wrote it.
  name: string;
}

export type Principal = Owner | { kind: "agent"; binding: RunBinding } | External | { kind: "anonymous"; agentNetwork: boolean } | { kind: "system"; id: string; accountId: string | null };

// A kind of principal nobody handled: a compile error where it is written, and a refusal if it ever ran.
function unhandled(p: never): never {
  throw new Error(`a principal of an unknown kind: ${(p as { kind?: unknown }).kind as string}`);
}

// What a governance write is made under: who, the account it concerns (null: the deployment's own record -- the system
// account's chain), and one correlation id per request.
export interface GovernanceContext {
  correlationId: string;
  principal: Principal;
  accountId: string | null;
}

// The account a principal acts for: an owner's, a run's, a system task's. Anonymous acts for none.
export function accountOf(p: Principal): string | null {
  if (p.kind === "owner") return p.accountId;
  if (p.kind === "agent") return p.binding.accountId;
  if (p.kind === "external") return p.accountId;
  if (p.kind === "system") return p.accountId;
  if (p.kind === "anonymous") return null;
  return unhandled(p);
}

export const contextOf = (principal: Principal, correlationId: string = randomUUID()): GovernanceContext => ({ correlationId, principal, accountId: accountOf(principal) });

export const systemContext = (id: string, accountId: string | null = null): GovernanceContext => contextOf({ kind: "system", id, accountId });

// How a principal is named in the audit record.
export function auditPrincipalOf(p: Principal): { principalId: string; principalType: AuditPrincipalType; agentId: string | null } {
  if (p.kind === "owner") return { principalId: `owner:${p.accountId}`, principalType: "human", agentId: null };
  if (p.kind === "agent") return { principalId: p.binding.agentId, principalType: "agent", agentId: p.binding.agentId };
  if (p.kind === "external") return { principalId: `external:${p.serviceAccountId}`, principalType: "external", agentId: null };
  if (p.kind === "system") return { principalId: p.id, principalType: "system", agentId: null };
  if (p.kind === "anonymous") return { principalId: p.agentNetwork ? "agent-network" : "anonymous", principalType: "anonymous", agentId: null };
  return unhandled(p);
}

// How a principal is named where a record says who did something (created_by, decided_by ...).
export function labelOf(p: Principal): string {
  if (p.kind === "owner") return `owner:${p.accountId}`;
  if (p.kind === "agent") return `agent:${p.binding.agentId}`;
  if (p.kind === "external") return `external:${p.serviceAccountId}`;
  if (p.kind === "system") return `system:${p.id}`;
  if (p.kind === "anonymous") return "anonymous";
  return unhandled(p);
}
