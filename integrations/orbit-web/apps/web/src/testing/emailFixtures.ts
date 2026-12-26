// The account's mailboxes as the owner's pages read them (0.8.2): a connection made by a person's sign-in, a mailbox's
// folders, an employee's grant on one, a mail an employee proposed -- with the approval it waits for -- and an event
// source watching one of the mailbox's folders.
import type { ApprovalView, EmailConnectionView, EmailOutboundView, EmailSetupView, EventSourceView, MailboxFoldersView, MailboxGrantView } from "@orbit-web/contracts";
import { eventSource } from "./automationFixtures";
import { ACCOUNT_ID, approval } from "./fixtures";
import { EMP_ANA, MISSION_ID } from "./officeFixtures";

export const MAIL_CONN = "fa000000-0000-4000-8000-000000000001";
export const MAIL_CONN_GOOGLE = "fa000000-0000-4000-8000-000000000002";
export const OUTBOUND_ONE = "0b000000-0000-4000-8000-000000000001";
export const OUTBOUND_UNKNOWN = "0b000000-0000-4000-8000-000000000002";
export const OUTBOUND_INTERRUPTED = "0b000000-0000-4000-8000-000000000003";
export const APPROVAL_EMAIL = "apr-email";
export const FOLDER_INBOX = "AAMkAGI2-inbox";
export const FOLDER_CUSTOMERS = "AAMkAGI2-customers";
export const FOLDER_JUNK = "AAMkAGI2-junk";
export const SOURCE_EMAIL = "5e000000-0000-4000-8000-000000000004";
const OWNER = `owner:${ACCOUNT_ID}`;
const MADE = "2026-11-20T09:00:00.000Z";

export const emailSetup = (over: Partial<EmailSetupView> = {}): EmailSetupView => ({
  providers: [
    { provider: "microsoft", available: true, approval: null },
    { provider: "google", available: true, approval: null },
  ],
  redirectUri: "https://orbit.example.com/oauth/email/callback.html",
  ...over,
});

export const emailConnection = (over: Partial<EmailConnectionView> = {}): EmailConnectionView => ({
  id: MAIL_CONN,
  provider: "microsoft",
  mailbox: "support@contoso.example",
  displayName: "Contoso Support",
  state: "connected",
  canRead: true,
  canSend: false,
  scopes: ["offline_access", "User.Read", "Mail.Read"],
  checkedAt: "2026-11-21T08:00:00.000Z",
  lastError: null,
  connectedAt: MADE,
  connectedBy: OWNER,
  disconnectedAt: null,
  disconnectedBy: null,
  updatedAt: MADE,
  version: 1,
  ...over,
});

export const mailboxFolders = (over: Partial<MailboxFoldersView> = {}): MailboxFoldersView => ({
  connectionId: MAIL_CONN,
  folders: [
    { id: FOLDER_INBOX, name: "Inbox", kind: "inbox", grantable: true },
    { id: FOLDER_CUSTOMERS, name: "Inbox/Customers", kind: "other", grantable: true },
    { id: FOLDER_JUNK, name: "Junk Email", kind: "junk", grantable: false },
  ],
  truncated: false,
  ...over,
});

export const mailboxGrant = (over: Partial<MailboxGrantView> = {}): MailboxGrantView => ({
  connectionId: MAIL_CONN,
  provider: "microsoft",
  mailbox: "support@contoso.example",
  connectionState: "connected",
  canSend: false,
  enabled: false,
  folders: [],
  attachments: false,
  reply: false,
  send: false,
  recipients: [],
  expiresAt: null,
  grantedAt: null,
  grantedBy: null,
  ...over,
});

export const outboundMail = (over: Partial<EmailOutboundView> = {}): EmailOutboundView => ({
  id: OUTBOUND_ONE,
  connectionId: MAIL_CONN,
  provider: "microsoft",
  mailbox: "support@contoso.example",
  employeeId: EMP_ANA,
  employeeName: "Ana",
  missionId: MISSION_ID,
  operation: "reply",
  to: ["customer@fabrikam.example"],
  cc: [],
  subject: "Re: Invoice 4471",
  body: "Hello,\n\nThe invoice was paid on 18 November.\n\nAna",
  inReplyTo: "<4471@fabrikam.example>",
  messageId: `<${OUTBOUND_ONE}@contoso.example>`,
  state: "awaiting_approval",
  reason: null,
  approvalId: APPROVAL_EMAIL,
  decisionId: "dec-email",
  attempts: 0,
  createdAt: "2026-11-21T08:30:00.000Z",
  updatedAt: "2026-11-21T08:30:00.000Z",
  acceptedAt: null,
  version: 1,
  ...over,
});

// The approval an employee's proposed mail waits for, asked by the employee's run: what it binds names who, from where
// and to whom -- never the mail's subject or text.
export const emailApproval = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: APPROVAL_EMAIL,
    action: "email.send",
    requestedBy: `agent:employee:${EMP_ANA}`,
    agentId: `employee:${EMP_ANA}`,
    workspaceId: null,
    runId: "run-email",
    params: {
      outboundId: OUTBOUND_ONE,
      connection: MAIL_CONN,
      mailbox: "support@contoso.example",
      operation: "reply",
      recipients: "to:customer@fabrikam.example;cc:",
      contentDigest: "cd".repeat(32),
      inReplyTo: "<4471@fabrikam.example>",
    },
    summary: "Ana proposes a reply from support@contoso.example to customer@fabrikam.example",
    change: null,
    ...over,
  });

// The mail that arrives in Inbox/Customers of the support mailbox, read by Orbit Web's own sync: no address, nothing to
// sign, read through a minute ago.
export const emailSource = (over: Partial<EventSourceView> = {}): EventSourceView =>
  eventSource({
    id: SOURCE_EMAIL,
    name: "Customer mail",
    description: "",
    kind: "email",
    settings: { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: ["MailReceived"] },
    hookPath: null,
    secretSetAt: null,
    mailbox: {
      connectionId: MAIL_CONN,
      provider: "microsoft",
      mailbox: "support@contoso.example",
      connectionState: "connected",
      folderId: FOLDER_CUSTOMERS,
      folderName: "Inbox/Customers",
      lastSyncedAt: "2026-11-21T08:59:00.000Z",
      failures: 0,
      lastError: null,
      resyncs: 0,
      passedOver: 0,
      lastPassedOver: null,
    },
    ...over,
  });
