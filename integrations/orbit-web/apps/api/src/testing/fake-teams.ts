// MICROSOFT TEAMS FOR TESTS, as Microsoft Graph has it: the chats people are in and what was written there, the teams and
// their channels, and the subscriptions Orbit Web asked for. It holds Orbit Web to what Microsoft documents: a chat is read
// by somebody who is in it, with the right they allowed; a list is asked for in the one order it can be given in, with no
// more at once than it gives, and names no more than 25 of a chat's people; how far somebody read a chat is said of them
// alone; and of an app there is ONE subscription for a person's chats, and one for a channel, whoever asks. The one thing an
// app writes is a message into a chat, as its person, who must have allowed exactly that.
//
// ITS CALLS ARE REAL. It agrees to a subscription only after the address it was given said its word back, and what was
// written since is delivered to that address as Microsoft delivers it: where, never what. A test says when (`deliver`), so
// it can also say twice, in the wrong order, late, or never.
//
// What people do in Teams -- write, name somebody, read, answer, delete, leave -- is a method here.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import { FakeMicrosoft, type EntraApp, type Granted, type MicrosoftDirectory, type MicrosoftPerson } from "./fake-microsoft.js";
import type { Asked, Told } from "./fake-provider.js";

const GRAPH = "https://graph.microsoft.com/v1.0/";
const MOST_MINUTES = 4320;
const HOUR = 3_600_000;
const NEVER = "0001-01-01T00:00:00Z";
const PEOPLE_IN_A_LIST = 25;
const LONGEST = 28 * 1024;

export interface TeamsMember {
  person: MicrosoftPerson;
  // Their place in this chat, as Microsoft names it.
  place: string;
  readAt: string | null;
  hidden: boolean;
}

export interface TeamsWritten {
  id: string;
  at: string;
  by: MicrosoftPerson | null;
  // What an app wrote is of the app; what Teams itself put there is of nobody.
  app: string | null;
  html: string;
  // As plain text, what `html` holds is the text itself.
  format: "html" | "text";
  // The app that wrote it for them (null: they did, in Teams).
  through: EntraApp | null;
  subject: string | null;
  mentions: (MicrosoftPerson | "everyone")[];
  attachments: { contentType: string; name: string }[];
  deletedAt: string | null;
}

export interface TeamsChatRoom {
  id: string;
  type: "oneOnOne" | "group" | "meeting";
  topic: string | null;
  members: TeamsMember[];
  messages: TeamsWritten[];
}

export interface TeamsTeamOf {
  id: string;
  name: string;
  directory: MicrosoftDirectory;
  members: Set<MicrosoftPerson>;
  channels: TeamsChannelOf[];
}

export interface TeamsThreadOf {
  root: TeamsWritten;
  replies: TeamsWritten[];
}

export interface TeamsChannelOf {
  id: string;
  name: string;
  archived: boolean;
  team: TeamsTeamOf;
  threads: TeamsThreadOf[];
}

export interface GraphSubscription {
  id: string;
  app: EntraApp;
  person: MicrosoftPerson;
  resource: string;
  url: string;
  lifecycle: string;
  secret: string;
  expiresAt: string;
}

type Entry = Record<string, unknown>;
// A call Microsoft is about to make, or made.
export interface GraphCall {
  url: string;
  body: { value: Entry[] };
}

export interface Writing {
  mentions?: (MicrosoftPerson | "everyone")[];
  html?: string;
  attachments?: { contentType: string; name: string }[];
}

const no = (status: number, code: string, message: string): Told => ({ status, body: { error: { code, message, innerError: { date: new Date().toISOString(), "request-id": randomUUID() } } } });
const missing = (what: string): Told => no(404, "NotFound", `${what} was not found.`);
const escaped = (s: string): string => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] as string);
const identity = (p: MicrosoftPerson): Entry => ({ "@odata.type": "#microsoft.graph.teamworkUserIdentity", id: p.objectId, displayName: p.name, userIdentityType: "aadUser", tenantId: p.directory.id });

function messageOf(m: TeamsWritten, unknownWords: boolean): Entry {
  const system = m.by === null && m.app === null;
  const nobody = { application: null, device: null, user: null };
  return {
    id: m.id,
    etag: m.id,
    messageType: system ? (unknownWords ? "systemEventMessage" : "unknownFutureValue") : "message",
    createdDateTime: m.at,
    lastModifiedDateTime: m.deletedAt ?? m.at,
    lastEditedDateTime: null,
    deletedDateTime: m.deletedAt,
    subject: m.subject,
    importance: "normal",
    locale: "en-us",
    from: system ? null : m.by === null ? { ...nobody, application: { id: randomUUID(), displayName: m.app, applicationIdentityType: "bot" } } : { ...nobody, user: identity(m.by) },
    body: { contentType: m.format, content: m.deletedAt === null ? m.html : "" },
    attachments: m.deletedAt === null ? m.attachments.map((a, i) => ({ id: String(i), contentUrl: null, content: null, ...a })) : [],
    mentions: m.deletedAt === null ? m.mentions.map((who, id) => ({ id, mentionText: who === "everyone" ? "Everyone" : who.name, mentioned: who === "everyone" ? { ...nobody, conversation: { id: "all", displayName: "Everyone", conversationIdentityType: "chat" } } : { ...nobody, conversation: null, user: identity(who) } })) : [],
    ...(system ? { eventDetail: { "@odata.type": "#microsoft.graph.membersAddedEventMessageDetail" } } : {}),
  };
}

// One call over HTTP to where this installation's public address leads. Returns the status and what was said.
export function called(at: string, url: string, body: unknown): Promise<{ status: number; type: string; text: string }> {
  const [here, there] = [new URL(at), new URL(url)];
  const sent = body === undefined ? "" : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = request({ host: here.hostname, port: here.port, method: "POST", path: `${there.pathname}${there.search}`, headers: { host: there.host, "content-type": body === undefined ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", "content-length": Buffer.byteLength(sent) } }, (res) => {
      const got: Buffer[] = [];
      res.on("data", (d: Buffer) => got.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), text: Buffer.concat(got).toString("utf8") }));
    });
    r.on("error", reject);
    r.end(sent);
  });
}

export class FakeTeams extends FakeMicrosoft {
  readonly chats: TeamsChatRoom[] = [];
  readonly teams: TeamsTeamOf[] = [];
  subscriptions: GraphSubscription[] = [];
  // What is to be delivered, and what was: with the answer each call got.
  queue: GraphCall[] = [];
  readonly delivered: (GraphCall & { status: number })[] = [];
  // Where this installation's public address leads, for whoever calls it from the internet (null: nowhere).
  reach: () => string | null = () => null;
  // A chat asked for by itself says how its person has it, as the list of chats does.
  chatSaysHow = true;
  // Calls are made as things happen, and nobody has to ask for it.
  atOnce = false;
  private readonly shaken = new WeakMap<Asked, boolean>();
  private lastId = 0;

  // ---- what people do in Teams ------------------------------------------------------------------------------------------

  chat(type: TeamsChatRoom["type"], people: readonly MicrosoftPerson[], o: { topic?: string } = {}): TeamsChatRoom {
    const id = type === "oneOnOne" ? `19:${people.map((p) => p.objectId).sort().join("_")}@unq.gbl.spaces` : type === "meeting" ? `19:meeting_${randomBytes(24).toString("base64url")}@thread.v2` : `19:${randomBytes(16).toString("hex")}@thread.v2`;
    const c: TeamsChatRoom = { id, type, topic: o.topic ?? null, members: people.map((person) => this.placeOf(person)), messages: [] };
    this.chats.push(c);
    return c;
  }

  private placeOf(person: MicrosoftPerson): TeamsMember {
    return { person, place: randomBytes(24).toString("base64url"), readAt: null, hidden: false };
  }

  // Somebody is added to it, and Teams notes that they were.
  join(c: TeamsChatRoom, person: MicrosoftPerson): void {
    c.members.push(this.placeOf(person));
    this.notes(c);
  }

  // Somebody writes: who writes in a chat has read it, and it comes back to those who had put it away.
  say(c: TeamsChatRoom, by: MicrosoftPerson, text: string, o: Writing = {}): TeamsWritten {
    return this.laid(c, by, this.written(by, text, o));
  }

  private laid(c: TeamsChatRoom, by: MicrosoftPerson, m: TeamsWritten): TeamsWritten {
    c.messages.push(m);
    for (const x of c.members) x.hidden = false;
    this.memberOf(c, by).readAt = m.at;
    this.happened(c, m, "created");
    return m;
  }

  // Teams itself notes something there, or an app writes: nobody did.
  notes(c: TeamsChatRoom, app: string | null = null, text = ""): TeamsWritten {
    const m = { ...this.written(null, text, {}), app, html: app === null ? "<systemEventMessage/>" : `<p>${escaped(text)}</p>` };
    c.messages.push(m);
    this.happened(c, m, "created");
    return m;
  }

  // Reads it to its end, or -- marking it unread -- to this moment only. Microsoft tells nobody.
  read(c: TeamsChatRoom, person: MicrosoftPerson, upTo: string | null = c.messages.at(-1)?.at ?? null): void {
    this.memberOf(c, person).readAt = upTo;
  }

  hide(c: TeamsChatRoom, person: MicrosoftPerson): void {
    this.memberOf(c, person).hidden = true;
  }

  delete(where: TeamsChatRoom | TeamsChannelOf, m: TeamsWritten): void {
    m.deletedAt = this.now().toISOString();
    this.happened(where, m, "deleted");
  }

  leave(c: TeamsChatRoom, person: MicrosoftPerson): void {
    c.members = c.members.filter((x) => x.person !== person);
  }

  team(directory: MicrosoftDirectory, name: string, members: readonly MicrosoftPerson[]): TeamsTeamOf {
    const t: TeamsTeamOf = { id: randomUUID(), name, directory, members: new Set(members), channels: [] };
    this.teams.push(t);
    return t;
  }

  channel(team: TeamsTeamOf, name: string, o: { archived?: boolean } = {}): TeamsChannelOf {
    const c: TeamsChannelOf = { id: `19:${randomBytes(16).toString("hex")}@thread.tacv2`, name, archived: o.archived ?? false, team, threads: [] };
    team.channels.push(c);
    return c;
  }

  post(c: TeamsChannelOf, by: MicrosoftPerson, text: string, o: Writing & { subject?: string } = {}): TeamsThreadOf {
    const t: TeamsThreadOf = { root: { ...this.written(by, text, o), subject: o.subject ?? null }, replies: [] };
    c.threads.push(t);
    this.happened(c, t.root, "created");
    return t;
  }

  reply(c: TeamsChannelOf, t: TeamsThreadOf, by: MicrosoftPerson, text: string, o: Writing = {}): TeamsWritten {
    const m = this.written(by, text, o);
    t.replies.push(m);
    this.happened(c, m, "created");
    return m;
  }

  private written(by: MicrosoftPerson | null, text: string, o: Writing): TeamsWritten {
    // An id is the moment it was written, and no two are the same.
    this.lastId = Math.max(this.lastId + 1, this.now().getTime());
    const mentions = o.mentions ?? [];
    const named = mentions.map((who, id) => `<at id="${id}">${escaped(who === "everyone" ? "Everyone" : (who.name ?? who.username))}</at>&nbsp;`).join("");
    return { id: String(this.lastId), at: new Date(this.lastId).toISOString(), by, app: null, html: o.html ?? `<p>${named}${escaped(text)}</p>`, format: "html", through: null, subject: null, mentions, attachments: o.attachments ?? [], deletedAt: null };
  }

  private memberOf(c: TeamsChatRoom, person: MicrosoftPerson): TeamsMember {
    const m = c.members.find((x) => x.person === person);
    assert.ok(m !== undefined, `${person.username} is not in that chat`);
    return m;
  }

  // ---- what Microsoft says of it ------------------------------------------------------------------------------------------

  // Those subscriptions that stand.
  standing(): GraphSubscription[] {
    this.subscriptions = this.subscriptions.filter((s) => Date.parse(s.expiresAt) > this.now().getTime());
    return this.subscriptions;
  }

  private happened(where: TeamsChatRoom | TeamsChannelOf, m: TeamsWritten, changeType: "created" | "deleted"): void {
    for (const s of this.standing()) {
      if (!this.covers(s, where)) continue;
      const resource = this.resourceOf(where, m);
      this.queue.push({ url: s.url, body: { value: [{ ...this.entryOf(s), changeType, resource, resourceData: { id: m.id, "@odata.type": "#Microsoft.Graph.chatMessage", "@odata.id": resource } }] } });
    }
    if (this.atOnce) void this.deliver();
  }

  private covers(s: GraphSubscription, where: TeamsChatRoom | TeamsChannelOf): boolean {
    if ("members" in where) return s.resource === `/users/${s.person.objectId}/chats/getAllMessages` && where.members.some((x) => x.person === s.person);
    return s.resource === `/teams/${where.team.id}/channels/${where.id}/messages`;
  }

  private resourceOf(where: TeamsChatRoom | TeamsChannelOf, m: TeamsWritten): string {
    if ("members" in where) return `chats('${where.id}')/messages('${m.id}')`;
    const t = where.threads.find((x) => x.root === m || x.replies.includes(m)) as TeamsThreadOf;
    const root = `teams('${where.team.id}')/channels('${where.id}')/messages('${t.root.id}')`;
    return t.root === m ? root : `${root}/replies('${m.id}')`;
  }

  private entryOf(s: GraphSubscription): Entry {
    return { subscriptionId: s.id, clientState: s.secret, subscriptionExpirationDateTime: s.expiresAt, tenantId: s.person.directory.id };
  }

  // Something about a subscription itself. "subscriptionRemoved": it is gone.
  lifecycle(s: GraphSubscription, event: "missed" | "subscriptionRemoved" | "reauthorizationRequired"): void {
    if (event === "subscriptionRemoved") this.subscriptions = this.subscriptions.filter((x) => x !== s);
    this.queue.push({ url: s.lifecycle, body: { value: [{ ...this.entryOf(s), lifecycleEvent: event }] } });
  }

  // Makes the calls that wait. Returns what each was answered.
  async deliver(o: { twice?: boolean; reversed?: boolean } = {}): Promise<number[]> {
    const waiting = this.queue;
    this.queue = [];
    const calls = o.reversed === true ? [...waiting].reverse() : waiting;
    const statuses: number[] = [];
    for (const c of o.twice === true ? calls.flatMap((x) => [x, x]) : calls) {
      const at = this.reach();
      const status = at === null ? 0 : (await called(at, c.url, c.body)).status;
      this.delivered.push({ ...c, status });
      statuses.push(status);
    }
    return statuses;
  }

  // ---- what Graph answers ---------------------------------------------------------------------------------------------------

  // Before Microsoft agrees to a subscription it calls the address: who is there says a word back, as it is.
  protected override async prepared(a: Asked): Promise<void> {
    if (a.method !== "POST" || a.url.pathname !== "/v1.0/subscriptions") return;
    const g = this.granted((a.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
    const wanted = this.wantedOf(a);
    if (g === null || this.unfit(g, wanted) !== null) return;
    const [at, word] = [this.reach(), `Validation: Testing client application reachability for subscription Request-Id: ${randomUUID()}`];
    const heard = at === null ? null : await called(at, `${wanted.url}?validationToken=${encodeURIComponent(word)}`, undefined).catch(() => null);
    this.shaken.set(a, heard !== null && heard.status === 200 && heard.type.startsWith("text/plain") && heard.text === word);
  }

  private wantedOf(a: Asked): Record<"changeType" | "resource" | "url" | "lifecycle" | "secret" | "expiresAt", string> {
    const b = JSON.parse(String(a.body ?? "{}")) as Record<string, unknown>;
    assert.equal(b.includeResourceData, false, "what was written is not to be sent");
    const [changeType, resource, url, lifecycle, secret, expiresAt] = ["changeType", "resource", "notificationUrl", "lifecycleNotificationUrl", "clientState", "expirationDateTime"].map((k) => String(b[k] ?? "")) as [string, string, string, string, string, string];
    return { changeType, resource, url, lifecycle, secret, expiresAt };
  }

  // Why Graph refuses a subscription whatever the address says (null: it does not).
  private unfit(g: Granted, w: ReturnType<FakeTeams["wantedOf"]>): Told | null {
    const channel = /^\/teams\/([^/]+)\/channels\/([^/]+)\/messages$/.exec(w.resource);
    const chats = w.resource === `/users/${g.person.objectId}/chats/getAllMessages`;
    if (!chats && channel === null) return no(400, "InvalidRequest", `The resource '${w.resource}' cannot be subscribed to.`);
    if (!g.scopes.includes(chats ? "Chat.Read" : "ChannelMessage.Read.All")) return no(403, "Forbidden", "Operation: Create; Exception: [Status Code: Forbidden; Reason: The caller has insufficient permissions.]");
    if (channel !== null && !this.channelsOf(g).some((c) => c.team.id === channel[1] && c.id === channel[2])) return no(403, "Forbidden", "Operation: Create; Exception: [Status Code: Forbidden; Reason: Forbidden]");
    const lasts = Date.parse(w.expiresAt) - this.now().getTime();
    if (!w.url.startsWith("https://")) return no(400, "InvalidRequest", "The notificationUrl must be https.");
    if (Number.isNaN(lasts) || lasts <= 0 || lasts > MOST_MINUTES * 60_000) return no(400, "InvalidRequest", `Subscription expiration can only be ${MOST_MINUTES} minutes in the future.`);
    if (lasts > HOUR && w.lifecycle === "") return no(400, "InvalidRequest", "lifecycleNotificationUrl is a required property for subscription creation on this resource when the expirationDateTime value is set to greater than 1 hour.");
    if (w.secret.length > 128 || !/^(created|updated|deleted)(,(created|updated|deleted))*$/.test(w.changeType)) return no(400, "InvalidRequest", "The subscription is not valid.");
    if (this.standing().some((s) => s.app === g.app && s.resource === w.resource)) return no(403, "Forbidden", `Operation: Create; Exception: [Status Code: Forbidden; Reason: Limit of '1' reached for '${w.resource.replace(/^\//, "").toUpperCase()}'.]`);
    return null;
  }

  protected override other(a: Asked, g: Granted): Told {
    const path = a.url.pathname.replace(/^\/v1\.0\//, "").split("/").map(decodeURIComponent);
    if (path[0] === "subscriptions") return this.subscription(a, g, path[1]);
    if (a.method === "POST" && path[0] === "chats" && path[2] === "messages" && path.length === 3) return this.saidFor(a, g, path[1] as string);
    assert.equal(a.method, "GET", `nothing else is written at Teams: ${a.method} ${a.url.pathname}`);
    if (path.join("/") === "me/chats") return this.chatList(a, g);
    if (path[0] === "chats") return this.oneChat(a, g, path.slice(1));
    if (path.join("/") === "me/joinedTeams") return this.allowed(g, "Team.ReadBasic.All", () => ({ value: this.teams.filter((t) => t.members.has(g.person)).map((t) => ({ id: t.id, displayName: t.name })) }));
    if (path[0] === "teams") return this.oneTeam(a, g, path.slice(1));
    return super.other(a, g);
  }

  // A page of what there is, with the address of the next.
  private page(a: Asked, all: readonly unknown[], usual: number, most = 50): Told {
    const top = Number(a.url.searchParams.get("$top") ?? usual);
    if (!Number.isInteger(top) || top < 1 || top > most) return no(400, "BadRequest", `The limit of '${most}' for Top query has been exceeded.`);
    const from = Number(a.url.searchParams.get("$skiptoken") ?? 0);
    const next = new URL(a.url);
    next.searchParams.set("$skiptoken", String(from + top));
    return { status: 200, body: { "@odata.context": `${GRAPH}$metadata`, "@odata.count": Math.min(top, all.length - from), ...(from + top < all.length ? { "@odata.nextLink": next.href } : {}), value: all.slice(from, from + top) } };
  }

  private readonly words = (a: Asked): boolean => (a.headers.get("prefer") ?? "").includes("include-unknown-enum-members");

  private viewOf(c: TeamsChatRoom, person: MicrosoftPerson): Entry {
    const m = c.members.find((x) => x.person === person) as TeamsMember;
    return { isHidden: m.hidden, lastMessageReadDateTime: m.readAt ?? NEVER };
  }

  private chatOf(c: TeamsChatRoom, g: Granted): Entry {
    return { id: c.id, topic: c.topic, createdDateTime: c.messages[0]?.at ?? this.now().toISOString(), lastUpdatedDateTime: c.messages.at(-1)?.at ?? this.now().toISOString(), chatType: c.type, webUrl: `https://teams.microsoft.com/l/chat/${encodeURIComponent(c.id)}/0?tenantId=${g.person.directory.id}`, tenantId: g.person.directory.id, onlineMeetingInfo: null };
  }

  private peopleOf(c: TeamsChatRoom): Entry[] {
    return c.members.map(({ person, place }) => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", id: place, roles: ["owner"], displayName: person.name, userId: person.objectId, email: person.username, tenantId: person.directory.id }));
  }

  private chatList(a: Asked, g: Granted): Told {
    const q = a.url.searchParams;
    if (![null, "lastMessagePreview/createdDateTime desc"].includes(q.get("$orderby"))) return no(400, "BadRequest", "QueryOptions to order by is not supported for this property.");
    const lastOf = (c: TeamsChatRoom): string => c.messages.at(-1)?.at ?? "";
    const theirs = this.chats.filter((c) => c.members.some((x) => x.person === g.person)).sort((x, y) => (lastOf(x) < lastOf(y) ? 1 : -1));
    const expanded = (q.get("$expand") ?? "").split(",").filter((x) => x !== "");
    if (expanded.some((x) => !["lastMessagePreview", "members"].includes(x))) return no(400, "BadRequest", "Query option 'Expand' is not supported for this property.");
    const [previewed, peopled] = [expanded.includes("lastMessagePreview"), expanded.includes("members")];
    const listed = theirs.map((c) => {
      const last = c.messages.at(-1);
      const m = last === undefined ? null : messageOf(last, this.words(a));
      return { ...this.chatOf(c, g), viewpoint: this.viewOf(c, g.person), ...(previewed ? { lastMessagePreview: m === null || last === undefined ? null : { id: m.id, createdDateTime: m.createdDateTime, isDeleted: last.deletedAt !== null, messageType: m.messageType, from: m.from, body: m.body } } : {}), ...(peopled ? { members: this.peopleOf(c).slice(0, PEOPLE_IN_A_LIST) } : {}) };
    });
    return g.scopes.includes("Chat.Read") ? this.page(a, listed, 20, peopled ? 25 : 50) : this.allowed(g, "Chat.Read", () => null);
  }

  private oneChat(a: Asked, g: Granted, [id, what]: string[]): Told {
    if (!g.scopes.includes("Chat.Read")) return this.allowed(g, "Chat.Read", () => null);
    const c = this.chats.find((x) => x.id === id);
    if (c === undefined) return missing("The chat");
    if (!c.members.some((x) => x.person === g.person)) return no(403, "Forbidden", "Your account does not have access to this chat.");
    const q = a.url.searchParams;
    if (what === undefined) return { status: 200, body: { ...this.chatOf(c, g), ...(this.chatSaysHow ? { viewpoint: this.viewOf(c, g.person) } : {}), ...(q.get("$expand") === "members" ? { members: this.peopleOf(c).slice(0, PEOPLE_IN_A_LIST) } : {}) } };
    if (what === "members") {
      assert.equal(a.url.search, "", "of a chat's people nothing can be asked but who they are");
      return { status: 200, body: { value: this.peopleOf(c) } };
    }
    assert.equal(what, "messages");
    if (![null, "createdDateTime desc", "lastModifiedDateTime desc"].includes(q.get("$orderby"))) return no(400, "BadRequest", "QueryOptions to order by is not supported for this property.");
    // Only those from before a moment, and only of a list that is in that order.
    const before = /^createdDateTime lt (\S+)$/.exec(q.get("$filter") ?? "");
    if (q.get("$filter") !== null && (before === null || Number.isNaN(Date.parse(before[1] as string)) || q.get("$orderby") !== "createdDateTime desc")) return no(400, "BadRequest", "Query option 'Filter' is not supported this way.");
    const asked = before === null ? c.messages : c.messages.filter((m) => Date.parse(m.at) < Date.parse(before[1] as string));
    return this.page(a, [...asked].reverse().map((m) => this.inChat(c, m, a)), 20);
  }

  private inChat(c: TeamsChatRoom, m: TeamsWritten, a: Asked): Entry {
    return { ...messageOf(m, this.words(a)), chatId: c.id, channelIdentity: null };
  }

  // What the app writes into a chat for a person who is in it, as them.
  private saidFor(a: Asked, g: Granted, id: string): Told {
    if (!g.scopes.includes("ChatMessage.Send")) return this.allowed(g, "ChatMessage.Send", () => null);
    const c = this.chats.find((x) => x.id === id);
    if (c === undefined) return missing("The chat");
    if (!c.members.some((x) => x.person === g.person)) return no(403, "Forbidden", "Your account does not have access to this chat.");
    const { body = {} } = JSON.parse(String(a.body ?? "{}")) as { body?: { contentType?: string; content?: string } };
    const said = body.content ?? "";
    if (said.trim() === "") return no(400, "BadRequest", "Invalid Request. Message body is missing.");
    if (Buffer.byteLength(said) > LONGEST) return no(413, "RequestEntityTooLarge", "The request entity is too large.");
    const m = this.laid(c, g.person, { ...this.written(g.person, "", { html: said }), format: body.contentType === "html" ? "html" : "text", through: g.app });
    return { status: 201, body: this.inChat(c, m, a) };
  }

  private channelsOf(g: Granted): TeamsChannelOf[] {
    return this.teams.filter((t) => t.members.has(g.person)).flatMap((t) => t.channels);
  }

  private oneTeam(a: Asked, g: Granted, [teamId, , channelId, messages, messageId, replies]: string[]): Told {
    const team = this.teams.find((t) => t.id === teamId);
    if (team === undefined) return missing("The team");
    if (!team.members.has(g.person)) return no(403, "Forbidden", "The caller is not a member of the team.");
    if (a.url.pathname.split("/").length === 4) return this.allowed(g, "Team.ReadBasic.All", () => ({ id: team.id, displayName: team.name }));
    const plain = (c: TeamsChannelOf): Entry => ({ id: c.id, displayName: c.name, membershipType: "standard", isArchived: c.archived, tenantId: team.directory.id });
    if (channelId === undefined) return this.allowed(g, "Channel.ReadBasic.All", () => ({ value: team.channels.map(plain) }));
    const channel = team.channels.find((c) => c.id === channelId);
    if (channel === undefined) return missing("The channel");
    if (messages === undefined) return this.allowed(g, "Channel.ReadBasic.All", () => plain(channel));
    if (!g.scopes.includes("ChannelMessage.Read.All")) return this.allowed(g, "ChannelMessage.Read.All", () => null);
    const placed = (m: TeamsWritten, replyToId: string | null): Entry => ({ ...messageOf(m, this.words(a)), chatId: null, replyToId, channelIdentity: { teamId: team.id, channelId: channel.id } });
    const withReplies = (t: TeamsThreadOf): Entry => ({ ...placed(t.root, null), ...(a.url.searchParams.get("$expand") === "replies" ? { replies: [...t.replies].reverse().map((r) => placed(r, t.root.id)) } : {}) });
    const lastOf = (t: TeamsThreadOf): string => t.replies.at(-1)?.at ?? t.root.at;
    if (messageId === undefined) return this.page(a, [...channel.threads].sort((x, y) => (lastOf(x) < lastOf(y) ? 1 : -1)).map(withReplies), 20);
    const thread = channel.threads.find((t) => t.root.id === messageId);
    if (thread === undefined) return missing("The message");
    return replies === undefined ? { status: 200, body: placed(thread.root, null) } : this.page(a, [...thread.replies].reverse().map((r) => placed(r, thread.root.id)), 20);
  }

  private subscription(a: Asked, g: Granted, id: string | undefined): Told {
    const shown = (s: GraphSubscription): Entry => ({ id: s.id, resource: s.resource, applicationId: s.app.clientId, changeType: "created,deleted", clientState: null, notificationUrl: s.url, lifecycleNotificationUrl: s.lifecycle, expirationDateTime: s.expiresAt, creatorId: s.person.objectId, includeResourceData: false });
    const theirs = this.standing().filter((s) => s.app === g.app && s.person === g.person);
    if (a.method === "GET" && id === undefined) return { status: 200, body: { value: theirs.map(shown) } };
    if (a.method === "POST" && id === undefined) return this.agreed(a, g, shown);
    const s = theirs.find((x) => x.id === id);
    if (s === undefined) return no(404, "ResourceNotFound", "The object was not found.");
    if (a.method === "DELETE") {
      this.subscriptions = this.subscriptions.filter((x) => x !== s);
      return { status: 204 };
    }
    assert.equal(a.method, "PATCH");
    const { expirationDateTime } = JSON.parse(String(a.body)) as { expirationDateTime: string };
    const lasts = Date.parse(expirationDateTime) - this.now().getTime();
    if (!(lasts > 0) || lasts > MOST_MINUTES * 60_000) return no(400, "InvalidRequest", `Subscription expiration can only be ${MOST_MINUTES} minutes in the future.`);
    s.expiresAt = expirationDateTime;
    return { status: 200, body: shown(s) };
  }

  private agreed(a: Asked, g: Granted, shown: (s: GraphSubscription) => Entry): Told {
    const w = this.wantedOf(a);
    const why = this.unfit(g, w);
    if (why !== null) return why;
    if (this.shaken.get(a) !== true) return no(400, "ValidationError", "Subscription validation request failed. Notification endpoint must respond with 200 OK to validation request.");
    this.secrets.push(w.secret);
    const s: GraphSubscription = { id: randomUUID(), app: g.app, person: g.person, resource: w.resource, url: w.url, lifecycle: w.lifecycle, secret: w.secret, expiresAt: w.expiresAt };
    this.subscriptions.push(s);
    return { status: 201, body: shown(s) };
  }

  // Being told is asked for and given up: nothing of anybody's work is changed by it.
  protected override readsWithPost(a: Asked): boolean {
    return super.readsWithPost(a) || a.url.pathname.startsWith("/v1.0/subscriptions");
  }
}
