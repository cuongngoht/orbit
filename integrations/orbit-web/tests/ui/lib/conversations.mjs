// WORK ON A TEAMS CONVERSATION (0.9.0, F9), for the UI evidence and the UI flows: what a rule starts when somebody wrote
// there, and what the employee it goes to does with it -- reads that conversation, as they were let, and proposes a message,
// which a person approves or does not. And, for the evidence, a company of Ann's at work on two of hers.
import assert from "node:assert/strict";
import { handIn, ok } from "./org.mjs";

const MARK = "[answer]";

// Microsoft's request that a message stands in a chat, for a flow that makes it go wrong.
export const SAYS = /^POST graph\.microsoft\.com\/v1\.0\/chats\/[^/]+\/messages$/;
export const TIMED_OUT = { status: 504, body: { error: { code: "GatewayTimeout", message: "The gateway timed out." } } };

// Whoever that work goes to reads the conversation it names and proposes `says(key)`, a text or several; `read` keeps what
// they were given to read, in the order they asked.
export function answering(org) {
  const it = { says: () => [], read: [] };
  org.on(MARK, async (t) => {
    const { conversation } = JSON.parse((await t.call("read_file", { path: "/input/request.json" })).text);
    it.read.push((await t.call("teams_read", { conversation })).text);
    for (const said of [it.says(conversation)].flat()) {
      const { to = conversation, text } = typeof said === "string" ? { text: said } : said;
      const answer = await t.call("teams_propose_message", { conversation: to, text });
      assert.equal(answer.isError, false, answer.text);
    }
    await handIn(t, "report.md", "What was asked in the chat, and the answer that waits for approval.");
  });
  return it;
}

// What a rule needs beside its source: a template whose missions go to the department and are told which conversation it is,
// and the grant that lets this source start them.
export async function answersIn(org, source, department) {
  const inputSchema = { type: "object", properties: { conversation: { type: "string", maxLength: 300, description: "The conversation to read" } }, required: ["conversation"], additionalProperties: false };
  const document = { title: "Answer what was asked in Teams", goal: `${MARK} Read the conversation named in /input/request.json and propose an answer.`, target: { kind: "department", departmentId: org.dept[department] }, deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: ["Answers what was asked"], inputSchema };
  const template = ok(await org.b.send("POST", "/api/automation/templates", { name: "Answer in Teams", document }), "the template of an answer");
  const scope = { sourceIds: [source.id], templateIds: [template.id], departmentIds: [org.dept[department]], limits: { missionsPerHour: 6, missionsPerDay: 20, openMissions: 2 } };
  const grant = ok(await org.b.send("POST", "/api/automation/grants", { name: "Answers in Teams", description: "", scope, expiresInDays: 90 }), "the grant for answers");
  return { template, grant };
}

// Somebody writes in a chat, and Microsoft has said so once this is over: the clock may be moved then.
export async function writes(ctx, chat, person, text, o = {}) {
  const { microsoft } = ctx;
  microsoft.atOnce = false;
  microsoft.say(chat, person, text, o);
  microsoft.atOnce = true;
  await microsoft.deliver();
}

// A minute and a bit after somebody wrote, and nobody since: whoever listens there takes it as one event.
export async function quiet(ctx) {
  ctx.clock.ahead += 65_000;
  await ctx.minute();
}

// For the evidence: Thu, who answers for the releases, may read two of Ann's conversations and propose messages there. A
// rule starts her work when somebody asks something in the group, which three people do. She proposed two messages to Cuong
// before, which Ann approved: one stands in the chat, and of the other Microsoft never said whether it does. The answer to
// the group waits for Ann. Returns where each of it is.
export async function seedConversations(ctx, org, { account, group, cuong, ask }) {
  const { b } = org;
  const { microsoft } = ctx;
  await org.department("Releases");
  await org.hire("Thu", { department: "Releases", title: "Release coordinator" });
  await org.ready(["Thu"]);
  await org.appoint("manager", "Thu", "Releases");
  const { chats } = ok(await b.get(`/api/teams/connections/${account.id}/conversations`), "her conversations");
  const [there, withCuong] = [group, cuong].map((name) => chats.find((c) => c.name === name));
  const conversations = [there.key, withCuong.key];
  ok(await b.send("PUT", `/api/departments/${org.dept.Releases}/access`, { conversations: [{ connectionId: account.id, enabled: true, conversations, propose: true, expiresInDays: 90 }] }), "let them read it");
  const { source } = ok(await b.send("POST", "/api/automation/sources", { name: "December release", kind: "microsoft_teams", conversation: { connectionId: account.id, key: there.key } }), "listen to it");
  const { template, grant } = await answersIn(org, source, "Releases");
  const document = { sourceId: source.id, eventTypes: ["TeamsMessageReceived"], conditions: { all: [{ field: "answered", op: "eq", value: false }] }, templateId: template.id, templateRevision: template.revision, input: { conversation: { from: "conversation.key" } }, grantId: grant.id, cooldownSeconds: 600, review: null };
  ok(await b.send("POST", "/api/automation/rules", { name: "Questions about the release", description: "", state: "enabled", document }), "the rule");
  const thu = answering(org);
  thu.says = () => [
    { to: withCuong.key, text: "The payment retry goes out tonight. Could you watch the logs until ten?" },
    { to: withCuong.key, text: "The warehouse feed was late twice this week. Who looks after it now?" },
    "The invoice stays in this release. Cuong, please send me an address that is cut, and I will look at the template today.",
  ];
  await ask();
  await quiet(ctx);
  const proposed = async () => ok(await b.get("/api/teams/outbound"), "what was proposed").items;
  const [invoice, feed, retry] = await ctx.eventually(proposed, (all) => all.length === 3, 30_000);
  const approve = async ({ approvalId }) => {
    const { fingerprint } = ok(await b.get(`/api/governance/approvals/${approvalId}`), "its approval");
    ok(await b.send("POST", `/api/governance/approvals/${approvalId}/grant`, { fingerprint }), "approve it");
  };
  const stands = (m, state) => ctx.eventually(async () => ok(await b.get(`/api/teams/outbound/${m.id}`), "how it stands"), (x) => x.state === state, 15_000);
  await approve(retry);
  await stands(retry, "sent");
  microsoft.fault(SAYS, TIMED_OUT);
  await approve(feed);
  await stands(feed, "unknown");
  // Looked for in the chat a minute later, and once more: from then on it is hers to say.
  for (const minutes of [1.1, 4.2]) {
    ctx.clock.ahead += minutes * 60_000;
    await ctx.minute();
  }
  assert.equal((await stands(feed, "unknown")).looking, false, "nobody but her can say whether it is there");
  ctx.clock.ahead = 0;
  return { answering: { department: org.dept.Releases, approval: invoice.approvalId } };
}
