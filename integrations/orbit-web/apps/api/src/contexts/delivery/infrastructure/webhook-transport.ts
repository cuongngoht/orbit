// A WEBHOOK DELIVERY'S POST (0.8.2), made through Orbit Web's one way out (infra/egress/pinned-request.ts): the name is
// resolved once, every address it resolves to is held to the destination's policy, and the connection goes to the address
// that was checked; no redirect is followed; the answer's head is read by the deadline and its body never is (a receiver's
// 2xx is its receipt, whatever it writes after it).
import { ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import type { BlockList } from "node:net";
import { destinationPolicy, EgressError, openRequest, targetOf, type Outgoing, type Target } from "../../../infra/egress/pinned-request.js";
import type { WebhookAnswer, WebhookPost, WebhookTransport } from "../application/webhook-transport.port.js";

// What a try sends, and what it hears back: the status and its Retry-After.
export type Send = (url: URL, to: Target, o: Outgoing) => Promise<{ status: number; retryAfter: string | null }>;

// Seams a test replaces: how a name resolves, and the request itself (a receiver of its own).
export interface WebhookSeams {
  resolve?: (host: string) => Promise<string[]>;
  send?: Send;
}

const oneHeader = (v: string | string[] | undefined): string | null => (Array.isArray(v) ? (v.length === 1 ? (v[0] ?? null) : null) : (v ?? null));

// The answer's head; the rest of the answer is not read (the connection is closed).
const sent: Send = async (url, to, o) => {
  const res = await openRequest(url, to, o);
  const answer = { status: res.statusCode ?? 0, retryAfter: oneHeader(res.headers["retry-after"]) };
  res.destroy();
  return answer;
};

export class PinnedWebhookTransport implements WebhookTransport {
  constructor(
    // The internal ranges the installation lets a delivery reach (ORBIT_WEB_DELIVERY_PRIVATE_ALLOW); null: none.
    private readonly internal: BlockList | null,
    private readonly seams: WebhookSeams = {},
  ) {}

  async post(p: WebhookPost): Promise<WebhookAnswer> {
    const deadline = Date.now() + p.timeoutMs;
    try {
      const url = new URL(p.url);
      const policy = destinationPolicy({ installationAllows: this.internal, ownerAllowsPrivate: p.internal });
      const to = await targetOf(url, { policy, ...(this.seams.resolve !== undefined ? { resolve: this.seams.resolve } : {}) }, deadline);
      const headers = { "user-agent": `OrbitWeb/${ORBIT_WEB_VERSION}`, "content-type": "application/json", ...p.headers };
      return { kind: "answered", ...(await (this.seams.send ?? sent)(url, to, { method: "POST", headers, body: p.body, deadline })) };
    } catch (err) {
      if (err instanceof EgressError) return { kind: "unanswered", problem: err.problem, sent: err.sent, message: err.message };
      throw err;
    }
  }
}
