// The company and a person's Teams conversations as the owner's pages read them (0.9.0, F9): what of an account can be chosen,
// what somebody was let read of it, a message an employee proposed -- with the approval it waits for -- and an event source
// that listens to one conversation.
import type { ApprovalView, ConversationGrantView, EventSourceView, SourceConversationView, TeamsChoicesPage, TeamsConversation, TeamsOutboundView } from "@orbit-web/contracts";
import { eventSource } from "./automationFixtures";
import { ACCOUNT_ID, approval } from "./fixtures";
import { EMP_ANA, MISSION_ID } from "./officeFixtures";
import { CONN_TEAMS } from "./todayFixtures";

const DIRECTORY = "7d1c2f4e-0000-4000-8000-00000000000a";
export const CHAT_RELEASE: TeamsConversation = { key: `teams:chat:${DIRECTORY}:19:release@thread.v2`, type: "group", name: "Release 4" };
export const CHAT_BINH: TeamsConversation = { key: `teams:chat:${DIRECTORY}:19:binh@unq.gbl.spaces`, type: "oneOnOne", name: "Binh Tran" };
export const CHAT_OLD: TeamsConversation = { key: `teams:chat:${DIRECTORY}:19:old@thread.v2`, type: "meeting", name: "Planning 2025" };
export const CHANNEL_SUPPORT: TeamsConversation = { key: `teams:channel:${DIRECTORY}:11111111-0000-4000-8000-000000000001:19:support@thread.tacv2`, type: "channel", name: "Platform › Support" };
export const MESSAGE_ONE = "0c000000-0000-4000-8000-000000000001";
export const APPROVAL_TEAMS = "apr-teams";
export const APPROVAL_TEAMS_NEXT = "apr-teams-2";
export const SOURCE_TEAMS = "5e000000-0000-4000-8000-000000000005";
const OWNER = `owner:${ACCOUNT_ID}`;
const ACCOUNT = "ann@contoso.example";

export const teamsChoices = (over: Partial<TeamsChoicesPage> = {}): TeamsChoicesPage => ({
  connectionId: CONN_TEAMS,
  chats: [
    { ...CHAT_RELEASE, lastAt: "2026-11-20T08:00:00.000Z" },
    { ...CHAT_BINH, lastAt: null },
  ],
  channels: [CHANNEL_SUPPORT],
  nextCursor: null,
  ...over,
});

export const conversationGrant = (over: Partial<ConversationGrantView> = {}): ConversationGrantView => ({
  connectionId: CONN_TEAMS,
  account: ACCOUNT,
  connectionState: "connected",
  canSend: false,
  enabled: false,
  conversations: [],
  propose: false,
  expiresAt: null,
  grantedAt: null,
  grantedBy: null,
  ...over,
});

export const grantedTo = (conversations: TeamsConversation[], over: Partial<ConversationGrantView> = {}): ConversationGrantView =>
  conversationGrant({ enabled: true, conversations, grantedAt: "2026-11-20T09:00:00.000Z", grantedBy: OWNER, ...over });

export const proposedMessage = (over: Partial<TeamsOutboundView> = {}): TeamsOutboundView => ({
  id: MESSAGE_ONE,
  connectionId: CONN_TEAMS,
  account: ACCOUNT,
  employeeId: EMP_ANA,
  employeeName: "Ana",
  mission: { id: MISSION_ID, title: "Prepare release 4.2" },
  conversation: CHAT_RELEASE,
  people: ["Lan", "Binh Tran"],
  morePeople: 0,
  text: "Build 4.2 is ready.\nPlease check it.",
  edited: false,
  state: "awaiting_approval",
  reason: null,
  looking: false,
  approvalId: APPROVAL_TEAMS,
  createdAt: "2026-11-20T09:00:00.000Z",
  updatedAt: "2026-11-20T09:00:00.000Z",
  sentAt: null,
  url: null,
  version: 1,
  ...over,
});

// The approval a proposed message waits for, asked by the employee's run: it binds who is in the chat and the text as
// digests, and names neither.
export const teamsApproval = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: APPROVAL_TEAMS,
    action: "teams.send",
    requestedBy: `agent:employee:${EMP_ANA}`,
    agentId: `employee:${EMP_ANA}`,
    workspaceId: null,
    runId: "run-teams",
    params: { outboundId: MESSAGE_ONE, connection: CONN_TEAMS, conversation: CHAT_RELEASE.key, people: "ab".repeat(32), textDigest: "cd".repeat(32) },
    summary: `Ana proposes a message from ${ACCOUNT} to a group chat with 2 other people`,
    change: null,
    ...over,
  });

export const listening = (over: Partial<SourceConversationView> = {}): SourceConversationView => ({
  ...CHAT_RELEASE,
  connectionId: CONN_TEAMS,
  account: ACCOUNT,
  connectionState: "connected",
  hearing: { state: "told", lastAt: null, trouble: null },
  lookedAt: "2026-11-20T09:10:00.000Z",
  lastError: null,
  ...over,
});

export const teamsSource = (over: Partial<EventSourceView> = {}): EventSourceView =>
  eventSource({
    id: SOURCE_TEAMS,
    name: "Release chat",
    description: "",
    kind: "microsoft_teams",
    settings: { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: ["TeamsMessageReceived"] },
    hookPath: null,
    secretSetAt: null,
    conversation: listening(),
    ...over,
  });
