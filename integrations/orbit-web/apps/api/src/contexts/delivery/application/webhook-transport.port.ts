// HOW A WEBHOOK DELIVERY GOES OUT (0.8.2): one POST to the address its destination's revision keeps, through Orbit Web's
// one way out (infra/egress): the name resolved once, every address it resolves to held to the destination's policy
// (the public internet; an internal range only when the installation names it AND a person marked the destination
// internal; never this host, loopback or the cloud metadata service), the connection made to the address checked, no
// redirect followed, an absolute deadline. What comes back is the receiver's status (and when to try again, if it said)
// -- its body is never read -- or why there was no answer, and whether the request may have reached it.
import type { EgressProblem } from "../../../infra/egress/pinned-request.js";

export const WEBHOOK_TRANSPORT = Symbol("WEBHOOK_TRANSPORT");

export interface WebhookPost {
  // The whole address, opened from its seal for this try alone.
  url: string;
  // A person marked the destination as inside the installation's network.
  internal: boolean;
  headers: Record<string, string>;
  body: Buffer;
  timeoutMs: number;
}

export type WebhookAnswer = { kind: "answered"; status: number; retryAfter: string | null } | { kind: "unanswered"; problem: EgressProblem; sent: boolean; message: string };

export interface WebhookTransport {
  post(p: WebhookPost): Promise<WebhookAnswer>;
}
