// What a route asks of its caller, said where the route is declared and enforced by ONE global guard (auth.guard.ts)
// on every request. A route that says nothing is the OWNER's: a person whose browser finished the Claude sign-in, for
// the account of that sign-in -- with this session's CSRF token on every change.
//
//   @Public()            reachable before the sign-in: the health check, the access token, the Claude sign-in itself, a
//                        shared chat's link. Nothing else.
//   @AgentGateway()      a chat run's own token, and nothing else -- the one door an agent has.
//   @ExternalApi(scope)  (0.8.2) the Enterprise API, under /api/v1 alone: a live key of one of the account's service
//                        accounts whose grant holds `scope` -- or one of them, when it names several (null: any live
//                        key -- what the key itself is) -- never a cookie, never a run's token, never a person.
//   @Hook()              (0.8.2) an event source's webhook, under /api/v1/hooks alone: no key and no session -- its request
//                        is signed by its source's secret, which its route checks against the bytes of its body
//                        (contexts/automation). Only whether the Enterprise API is offered here is the guard's.
import { applyDecorators, SetMetadata } from "@nestjs/common";
import type { EnterpriseScope } from "@orbit-web/contracts";

export const ROUTE_RULE = "orbit-web:route-rule";

// The scopes an @ExternalApi route takes, one of which the key's grant must hold (null: none beyond a live key). A route
// that names none is refused to every key: it fails closed.
export const API_SCOPE = "orbit-web:api-scope";

export type RouteRule = "public" | "agent" | "external" | "hook";

export const Public = () => SetMetadata(ROUTE_RULE, "public" satisfies RouteRule);

export const AgentGateway = () => SetMetadata(ROUTE_RULE, "agent" satisfies RouteRule);

export const ExternalApi = (scope: EnterpriseScope | readonly EnterpriseScope[] | null) =>
  applyDecorators(SetMetadata(ROUTE_RULE, "external" satisfies RouteRule), SetMetadata(API_SCOPE, scope === null ? null : typeof scope === "string" ? [scope] : [...scope]));

export const Hook = () => SetMetadata(ROUTE_RULE, "hook" satisfies RouteRule);
