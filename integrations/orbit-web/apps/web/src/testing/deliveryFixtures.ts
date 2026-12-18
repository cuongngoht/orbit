// Where an account's accepted results are delivered, as the owner's pages read it (0.8.2): its destinations -- people
// of the account, a signed webhook, a mail from a connected mailbox -- the deliveries made through them, each with its
// tries and exactly what it sends, and the approval a delivery waits for.
import type { ApprovalView, DeliveryAttemptView, DeliveryDetail, DeliveryView, DeliveryWebhookBody, DestinationView } from "@orbit-web/contracts";
import { MAIL_CONN } from "./emailFixtures";
import { ACCOUNT_ID, approval } from "./fixtures";
import { MISSION_ID } from "./officeFixtures";

export const DEST_HOOK = "de000000-0000-4000-8000-000000000001";
export const DEST_PEOPLE = "de000000-0000-4000-8000-000000000002";
export const DEST_MAIL = "de000000-0000-4000-8000-000000000003";
export const DEST_RETIRED = "de000000-0000-4000-8000-000000000004";
export const DELIVERY_HOOK = "d1000000-0000-4000-8000-000000000001";
export const DELIVERY_MAIL = "d1000000-0000-4000-8000-000000000002";
export const APPROVAL_DELIVERY = "apr-delivery";
export const HANDOFF_ID = "h1000000-0000-4000-8000-000000000001";
export const MADE_SECRET = `orbdl_${"M".repeat(43)}`;
const OWNER = `owner:${ACCOUNT_ID}`;
const MADE = "2026-11-20T09:00:00.000Z";

export const webhookDestination = (over: Partial<DestinationView> = {}): DestinationView => ({
  id: DEST_HOOK,
  name: "Ticketing hook",
  description: "Posts each accepted answer to the ticketing system.",
  kind: "webhook",
  state: "enabled",
  revision: 1,
  settings: { kind: "webhook", origin: "https://hooks.fabrikam.example", private: false },
  secretSetAt: MADE,
  previousSecretUntil: null,
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const inboxDestination = (over: Partial<DestinationView> = {}): DestinationView => ({
  id: DEST_PEOPLE,
  name: "Support leads",
  description: "",
  kind: "inbox",
  state: "enabled",
  revision: 1,
  settings: { kind: "inbox", addresses: ["lead@contoso.example"] },
  secretSetAt: null,
  previousSecretUntil: null,
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const mailDestination = (over: Partial<DestinationView> = {}): DestinationView => ({
  id: DEST_MAIL,
  name: "Customer mail",
  description: "",
  kind: "email",
  state: "enabled",
  revision: 2,
  settings: { kind: "email", connectionId: MAIL_CONN, mailbox: "support@contoso.example", connectionState: "connected", recipients: ["customer@fabrikam.example"] },
  secretSetAt: null,
  previousSecretUntil: null,
  createdBy: OWNER,
  createdAt: MADE,
  updatedAt: MADE,
  version: 3,
  ...over,
});

// A webhook delivery that waits for its receiver to answer again: tried twice, the next try due.
export const delivery = (over: Partial<DeliveryView> = {}): DeliveryView => ({
  id: DELIVERY_HOOK,
  missionId: MISSION_ID,
  missionTitle: "Answer ticket 4471",
  handoffId: HANDOFF_ID,
  digest: "ad".repeat(32),
  route: "webhook",
  recipient: "https://hooks.fabrikam.example",
  destination: { id: DEST_HOOK, name: "Ticketing hook", kind: "webhook", revision: 1 },
  payloadDigest: "bd".repeat(32),
  state: "RETRY_WAIT",
  attempts: 2,
  receipt: null,
  detail: "The webhook answered 503: it is tried again.",
  approvalId: null,
  nextAttemptAt: "2026-11-21T10:05:00.000Z",
  createdAt: "2026-11-21T10:00:00.000Z",
  updatedAt: "2026-11-21T10:01:00.000Z",
  version: 4,
  ...over,
});

// A mail delivery that waits for the owner's approval.
export const mailDelivery = (over: Partial<DeliveryView> = {}): DeliveryView =>
  delivery({
    id: DELIVERY_MAIL,
    route: "email",
    recipient: "customer@fabrikam.example",
    destination: { id: DEST_MAIL, name: "Customer mail", kind: "email", revision: 2 },
    payloadDigest: "ed".repeat(32),
    state: "AWAITING_APPROVAL",
    attempts: 0,
    detail: null,
    approvalId: APPROVAL_DELIVERY,
    nextAttemptAt: null,
    version: 1,
    ...over,
  });

export const deliveryAttempt = (over: Partial<DeliveryAttemptView> = {}): DeliveryAttemptView => ({
  attempt: 2,
  state: "failed",
  startedAt: "2026-11-21T10:01:00.000Z",
  endedAt: "2026-11-21T10:01:02.000Z",
  httpStatus: 503,
  outcome: "The webhook answered 503: it is tried again.",
  ...over,
});

// The very body the webhook delivery posts, in the shape the API makes it (one JSON object, as it is sent).
export const WEBHOOK_BODY = JSON.stringify({
  deliveryId: DELIVERY_HOOK,
  type: "MissionCompleted",
  mission: { id: MISSION_ID, title: "Answer ticket 4471", externalRef: null, origin: { kind: "person", ref: null } },
  result: {
    handoffId: HANDOFF_ID,
    revision: 1,
    digest: "ad".repeat(32),
    acceptedAt: "2026-11-21T09:59:00.000Z",
    artifacts: [{ id: "f1000000-0000-4000-8000-000000000001", name: "answer.md", kind: "deliverable", mediaType: "text/markdown", size: 1834, sha256: "ab".repeat(32) }],
    artifactsNotListed: 0,
  },
} satisfies DeliveryWebhookBody);

export const deliveryDetail = (d: DeliveryView = delivery(), over: Partial<DeliveryDetail> = {}): DeliveryDetail => ({
  delivery: d,
  attempts: d.route === "webhook" ? [deliveryAttempt(), deliveryAttempt({ attempt: 1, startedAt: "2026-11-21T10:00:00.000Z", endedAt: "2026-11-21T10:00:01.000Z" })] : [],
  content: d.route === "webhook" ? { kind: "webhook", body: WEBHOOK_BODY } : d.route === "email" ? { kind: "email", subject: "Your ticket 4471", text: "Hello,\n\nHere is the answer to your ticket.\n" } : null,
  ...over,
});

// The approval a mail delivery waits for, asked by Orbit Web's delivery task: what it binds names the delivery, its
// destination at the revision it was decided for, whom it goes to and the digests of the result and of what it sends.
export const deliveryApproval = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: APPROVAL_DELIVERY,
    action: "delivery.send",
    requestedBy: `system:delivery`,
    requestedByType: "service",
    agentId: null,
    workspaceId: null,
    runId: null,
    params: {
      deliveryId: DELIVERY_MAIL,
      destination: DEST_MAIL,
      destinationRevision: 2,
      recipient: "customer@fabrikam.example",
      operation: "email.send",
      artifactDigest: "ad".repeat(32),
      payloadDigest: "ed".repeat(32),
    },
    summary: 'Mail the accepted result of "Answer ticket 4471" to customer@fabrikam.example from support@contoso.example (destination "Customer mail").',
    change: null,
    ...over,
  });
