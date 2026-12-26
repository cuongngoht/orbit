// MAILBOX PROVIDERS FOR TESTS (0.8.2): a Microsoft-like and a Google-like provider in memory, behind the same port the
// real adapters serve, holding a sign-in to what the real ones are held to -- a code is good once, for the PKCE verifier
// whose S256 challenge the sign-in was started with and the address it was started for; a refresh token works until it
// is revoked (or replaced, when the provider rotates them); an access token reaches the mailbox its sign-in reached. A
// test plays the person at the provider (`signIn`), changes what the provider does next (`next`, `behaviour`, `moved`,
// `endSignIns`, `hold`), and reads what it was asked (`calls`, `revoked`) and every value it handed out or was handed
// (`secrets`): what must never be found in clear anywhere Orbit Web keeps or says anything.
//
// A MAILBOX'S CONTENT (P4-2) is the test's to set (`mailbox(subject)`: its folders -- Gmail's system labels or Outlook's
// well-known folders to begin with -- and its messages, which a test adds, moves and removes as a person or a sender
// would). It is read only by an access token that reaches the mailbox and may read mail, each request in the mailbox's
// turn (`MailboxCall.turn`), as the real adapters make theirs.
//
// A MAIL SENT (P4-3) is read as a provider reads what it is handed -- its headers and its text -- by a sign-in that may
// send, kept in `sent` and copied into the mailbox's sent folder. What the provider answers is the test's to say: a
// failure before anything is sent (`next.send`), an answer lost after the mail went out (`answersLost`), and whether it
// keeps the Message-ID it was handed or gives the mail one of its own (`behaviour.keepsMessageId`, as Gmail may).
//
// WHAT ARRIVED (P4-3, an email source's sync): every message that comes into a folder -- delivered, moved there, sent --
// is written in its mailbox's change log, and a cursor is a place in that log, given in one of the mailbox's epochs
// (`fake:<folder>:<epoch>:<place>`). Microsoft's first cursor reads the log from its start for what was received from a
// little before the moment asked (as Graph's first delta filters on the received date); Gmail's starts where the log
// stands (as a history id does). A test makes every cursor of a mailbox given until then one the provider no longer
// knows (`expireCursors`: a new epoch -- one given after is known), tells of a message again (`retell`), or has the
// provider give a message a new id and tell of it as new (`renumber`), and has it fail to give a message as it arrived,
// each time it is read so (`unreadable`: its answer too large, a refusal, a failure on its side).
import { createHash, randomBytes } from "node:crypto";
import type { EmailProviderKind, MailFolderKind } from "@orbit-web/contracts";
import {
  EmailProviderError,
  type EmailIdentity,
  type EmailProvider,
  type EmailProviderRegistry,
  type RegisteredProvider,
  type EmailTokens,
  type FolderStanding,
  type MailAddress,
  type MailArrival,
  type MailAttachmentContent,
  type MailboxCall,
  type MailChanges,
  type MailFolder,
  type MailFolders,
  type MailHeaders,
  type MailMessage,
  type MailPage,
  type MailQuery,
  type MailSent,
  type MailSummary,
  type MailToSend,
} from "../contexts/email/application/email-provider.port.js";
import { mailHeadersOf } from "../contexts/email/infrastructure/mail-fields.js";

export const FAKE_READ = "mail.read";
export const FAKE_SEND = "mail.send";
export const FAKE_REDIRECT_URI = "https://orbit.example/oauth/email/callback.html";

// A mailbox at the provider: its own id for it, its address, its name.
export type FakeMailbox = EmailIdentity;

interface Authorization {
  state: string;
  challenge: string;
  method: string;
  redirectUri: string;
  scopes: string[];
  loginHint: string | null;
}

interface Code {
  authorization: Authorization;
  mailbox: FakeMailbox;
  granted: string[];
  used: boolean;
}

interface Grant {
  mailbox: FakeMailbox;
  scopes: string[];
  revoked: boolean;
}

type Asked = "exchange" | "refresh" | "identity" | "revoke" | "folders" | "standing" | "list" | "search" | "message" | "attachment" | "headers" | "send" | "syncStart" | "changes" | "arrival";

// A message a mailbox holds, as a test writes it.
export interface FakeMessage {
  id: string;
  // Its folder (Microsoft: one) or its labels (Gmail).
  folderIds: string[];
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  receivedAt: string;
  body: { kind: "text" | "html"; content: string };
  attachments: FakeAttachment[];
  internetMessageId: string | null;
  threadId: string | null;
  // Its other headers, by lower-case name, as a test (or a mail sent) set them.
  headers: Record<string, string>;
}

// A mail Orbit Web handed over to send, as the provider read it.
export interface FakeSent {
  // The mailbox it was sent from (its subject).
  mailbox: string;
  // Every header, by lower-case name, unfolded -- the subject decoded.
  headers: Record<string, string>;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  threadId: string | null;
  // The copy the provider keeps in the mailbox's sent folder.
  message: FakeMessage;
}

export interface FakeAttachment {
  id: string;
  name: string;
  contentType: string;
  bytes: Buffer;
  inline: boolean;
  // A file attached to the message (else an attached item or a link, which is never read).
  file: boolean;
}

export interface FakeMailboxContent {
  folders: MailFolder[];
  messages: FakeMessage[];
  // Every message that came into a folder, oldest first: the message's id then, and the folders it came into.
  log: Array<{ messageId: string; folderIds: string[] }>;
  // Cursors given in an earlier epoch than this one are no longer known.
  epoch: number;
}

// How long before the moment asked Microsoft's first cursor reads from (Graph's adapter: DELTA_MARGIN_MS).
const FIRST_MARGIN_MS = 5 * 60_000;

// The folders a mailbox has to begin with: Outlook's well-known ones (ids of Graph's shape), or Gmail's system labels.
export const FAKE_FOLDERS: Record<EmailProviderKind, Record<"inbox" | "sent" | "drafts" | "junk" | "trash", string>> = {
  microsoft: { inbox: "AAMkAGInbox=", sent: "AAMkAGSent=", drafts: "AAMkAGDrafts=", junk: "AAMkAGJunk=", trash: "AAMkAGDeleted=" },
  google: { inbox: "INBOX", sent: "SENT", drafts: "DRAFT", junk: "SPAM", trash: "TRASH" },
};
const FOLDER_NAMES: Record<EmailProviderKind, Record<keyof (typeof FAKE_FOLDERS)["google"], string>> = {
  microsoft: { inbox: "Inbox", sent: "Sent Items", drafts: "Drafts", junk: "Junk Email", trash: "Deleted Items" },
  google: { inbox: "Inbox", sent: "Sent", drafts: "Drafts", junk: "Spam", trash: "Trash" },
};

const made = (prefix: string): string => `${prefix}-${randomBytes(18).toString("base64url")}`;
const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");
const noLonger = (what: string): EmailProviderError => new EmailProviderError("auth", `${what}: the provider no longer honours this sign-in (invalid_grant)`);

export class FakeMailProvider implements EmailProvider {
  readonly revoke: ((refreshToken: string) => Promise<void>) | null;
  // Every code, token and verifier this provider handed out or was handed.
  readonly secrets = new Set<string>();
  readonly calls: Record<Asked, number> = { exchange: 0, refresh: 0, identity: 0, revoke: 0, folders: 0, standing: 0, list: 0, search: 0, message: 0, attachment: 0, headers: 0, send: 0, syncStart: 0, changes: 0, arrival: 0 };
  // The refresh tokens Orbit Web asked this provider to end.
  readonly revoked: string[] = [];
  // What the provider answers the next time it is asked (each used once).
  readonly next: Partial<Record<Asked, EmailProviderError>> = {};
  // How its token answers read: whether they name the scopes granted, carry a refresh token, replace the refresh token
  // with every renewal, and how long an access token lasts.
  readonly behaviour = { saysScopes: true, lasting: true, rotates: false, accessMs: 3_600_000, keepsMessageId: true };
  // Every mail handed over to send, oldest first.
  readonly sent: FakeSent[] = [];
  // How many of the next mails handed over are sent with their answer lost on the way back (the sender cannot tell).
  answersLost = 0;
  // Messages the provider will not give Orbit Web as they arrived, by their id: what it answers each time one is read so
  // (its answer too large, a refusal, a failure on its side).
  readonly unreadable = new Map<string, EmailProviderError>();
  // A mailbox whose sign-ins now reach another (by the first's subject): what `identity` answers for them.
  readonly moved = new Map<string, FakeMailbox>();
  // Folders whose way up the mailbox's folders the provider cannot follow (Graph's, when a parent is not answered): where
  // they stand is not known.
  readonly untraceable = new Set<string>();
  // Every address a person was sent to sign in at, newest last.
  readonly asked: URL[] = [];
  private readonly authorizations = new Map<string, Authorization>();
  private readonly codes = new Map<string, Code>();
  private readonly grants = new Map<string, Grant>();
  private readonly access = new Map<string, { refreshToken: string; expiresAt: number }>();
  private readonly holds = new Map<Asked, Promise<void>>();
  // Each mailbox's content, by its subject.
  private readonly contents = new Map<string, FakeMailboxContent>();
  readonly concurrency: number;

  constructor(
    readonly kind: EmailProviderKind,
    o: { revokes: boolean; concurrency?: number },
  ) {
    this.revoke = o.revokes ? (refreshToken) => this.end(refreshToken) : null;
    this.concurrency = o.concurrency ?? (kind === "microsoft" ? 3 : 5);
  }

  // A mailbox's content, made with its provider's first folders the first time it is asked for.
  mailbox(subject: string): FakeMailboxContent {
    const had = this.contents.get(subject);
    if (had !== undefined) return had;
    const kinds = Object.keys(FAKE_FOLDERS[this.kind]) as Array<keyof (typeof FAKE_FOLDERS)["google"]>;
    const made: FakeMailboxContent = { folders: kinds.map((k) => ({ id: FAKE_FOLDERS[this.kind][k], name: FOLDER_NAMES[this.kind][k], kind: k as MailFolderKind })), messages: [], log: [], epoch: 0 };
    this.contents.set(subject, made);
    return made;
  }

  // A message arrives in a mailbox (the inbox unless it says where), the newest unless it says when.
  deliver(subject: string, m: Partial<FakeMessage> & { subject: string }): FakeMessage {
    const box = this.mailbox(subject);
    const message: FakeMessage = {
      id: m.id ?? `msg-${randomBytes(9).toString("base64url")}`,
      folderIds: m.folderIds ?? [FAKE_FOLDERS[this.kind].inbox],
      from: m.from ?? { name: "Sender", address: "sender@external.example" },
      to: m.to ?? [],
      cc: m.cc ?? [],
      replyTo: m.replyTo ?? [],
      subject: m.subject,
      receivedAt: m.receivedAt ?? new Date(Date.now() + box.messages.length).toISOString(),
      body: m.body ?? { kind: "text", content: "" },
      attachments: m.attachments ?? [],
      internetMessageId: m.internetMessageId ?? `<${randomBytes(9).toString("hex")}@external.example>`,
      threadId: m.threadId ?? null,
      headers: { ...(m.headers ?? {}) },
    };
    box.messages.push(message);
    box.log.push({ messageId: message.id, folderIds: [...message.folderIds] });
    return message;
  }

  // A person (or a rule of theirs) moves a message to other folders -- or labels -- of its mailbox: it comes into those
  // it was not in.
  move(subject: string, messageId: string, folderIds: string[]): void {
    const box = this.mailbox(subject);
    const m = box.messages.find((x) => x.id === messageId);
    if (m === undefined) throw new Error(`the fake mailbox holds no message ${messageId}`);
    const came = folderIds.filter((f) => !m.folderIds.includes(f));
    m.folderIds = [...folderIds];
    if (came.length > 0) box.log.push({ messageId, folderIds: came });
  }

  // The provider tells of a message again, as though it came into its folders once more.
  retell(subject: string, messageId: string): void {
    const box = this.mailbox(subject);
    const m = box.messages.find((x) => x.id === messageId);
    if (m === undefined) throw new Error(`the fake mailbox holds no message ${messageId}`);
    box.log.push({ messageId, folderIds: [...m.folderIds] });
  }

  // The provider gives a message a new id and tells of it as though it had just come in (its Message-ID unchanged).
  renumber(subject: string, messageId: string, newId: string): void {
    const box = this.mailbox(subject);
    const m = box.messages.find((x) => x.id === messageId);
    if (m === undefined) throw new Error(`the fake mailbox holds no message ${messageId}`);
    m.id = newId;
    box.log.push({ messageId: newId, folderIds: [...m.folderIds] });
  }

  // Every cursor of the mailbox given until now is one the provider no longer knows.
  expireCursors(subject: string): void {
    const box = this.mailbox(subject);
    box.epoch += 1;
  }

  remove(subject: string, messageId: string): void {
    const box = this.mailbox(subject);
    box.messages = box.messages.filter((m) => m.id !== messageId);
  }

  async folders(call: MailboxCall): Promise<MailFolders> {
    return call.turn(async () => {
      const box = await this.reading("folders", call.accessToken);
      return { folders: box.folders.map((f) => ({ ...f })), truncated: false };
    });
  }

  // Where a folder stands, as the real adapters find out: gone when the mailbox has no such folder, set aside when it is
  // junk or trash -- or inside them: a test gives a folder a person moved there the kind it has now -- and not known
  // when the test made it so. A Gmail label is never inside another, so Gmail is asked nothing, as the real one is not.
  standing(call: MailboxCall, folderId: string): Promise<FolderStanding> {
    if (this.kind === "google") return Promise.resolve("readable");
    return call.turn(async () => {
      const f = (await this.reading("standing", call.accessToken)).folders.find((x) => x.id === folderId);
      if (f === undefined) return "gone";
      if (f.kind === "junk" || f.kind === "trash") return "set_aside";
      return this.untraceable.has(folderId) ? "unknown" : "readable";
    });
  }

  list(call: MailboxCall, folderId: string, page: string | null, limit: number): Promise<MailPage> {
    return call.turn(async () => this.paged(await this.reading("list", call.accessToken), folderId, () => true, page, limit));
  }

  search(call: MailboxCall, folderId: string, q: MailQuery, page: string | null, limit: number): Promise<MailPage> {
    return call.turn(async () => this.paged(await this.reading("search", call.accessToken), folderId, (m) => matches(m, q), page, limit));
  }

  message(call: MailboxCall, messageId: string, maxChars: number): Promise<MailMessage | null> {
    return call.turn(async () => {
      const m = (await this.reading("message", call.accessToken)).messages.find((x) => x.id === messageId);
      if (m === undefined) return null;
      return {
        ...this.summaryOf(m),
        cc: m.cc.map((a) => ({ ...a })),
        replyTo: m.replyTo.map((a) => ({ ...a })),
        body: { kind: m.body.kind, content: m.body.content.slice(0, maxChars), truncated: m.body.content.length > maxChars },
        attachments: m.attachments.map((a) => ({ id: a.id, name: a.name, contentType: a.contentType, size: a.bytes.length, inline: a.inline, file: a.file })),
        threadId: m.threadId,
      };
    });
  }

  attachment(call: MailboxCall, messageId: string, attachmentId: string, maxBytes: number): Promise<MailAttachmentContent | null> {
    return call.turn(async () => {
      const m = (await this.reading("attachment", call.accessToken)).messages.find((x) => x.id === messageId);
      const a = m?.attachments.find((x) => x.id === attachmentId);
      if (a === undefined) return null;
      if (!a.file) throw new EmailProviderError("refused", "Reading the attachment: only a file attached to a message is read (an attached item or a link is not)");
      if (a.bytes.length > maxBytes) throw new EmailProviderError("refused", `Reading the attachment: it is larger than ${maxBytes} bytes`);
      return { name: a.name, contentType: a.contentType, bytes: Buffer.from(a.bytes) };
    });
  }

  // The headers Orbit Web reads of a message: its Message-ID, and those of its other headers a test (or a mail sent) set.
  headers(call: MailboxCall, messageId: string): Promise<MailHeaders | null> {
    return call.turn(async () => {
      const m = (await this.reading("headers", call.accessToken)).messages.find((x) => x.id === messageId);
      return m === undefined ? null : mailHeadersOf(headerFieldsOf(m));
    });
  }

  // A mail handed over to send: read, kept in `sent`, copied into the mailbox's sent folder -- Gmail names the message
  // it made and the Message-ID it went out with, Graph names neither.
  send(call: MailboxCall, mail: MailToSend): Promise<MailSent> {
    return call.turn(async () => {
      const mailbox = await this.sending(call.accessToken);
      const read = readMime(mail.mime);
      const box = this.mailbox(mailbox);
      const id = `msg-${randomBytes(9).toString("base64url")}`;
      const internetMessageId = this.behaviour.keepsMessageId ? (read.headers["message-id"] ?? null) : `<${randomBytes(9).toString("hex")}@mail.${this.kind}.example>`;
      const message: FakeMessage = {
        id,
        folderIds: [FAKE_FOLDERS[this.kind].sent],
        from: { name: null, address: read.headers.from ?? "" },
        to: read.to.map((address) => ({ name: null, address })),
        cc: read.cc.map((address) => ({ name: null, address })),
        replyTo: [],
        subject: read.subject,
        receivedAt: new Date().toISOString(),
        body: { kind: "text", content: read.text },
        attachments: [],
        internetMessageId,
        threadId: mail.threadId ?? (this.kind === "google" ? id : null),
        headers: { ...read.headers, ...(internetMessageId === null ? {} : { "message-id": internetMessageId }) },
      };
      box.messages.push(message);
      box.log.push({ messageId: id, folderIds: [...message.folderIds] });
      this.sent.push({ mailbox, headers: read.headers, to: read.to, cc: read.cc, subject: read.subject, text: read.text, threadId: mail.threadId, message });
      if (this.answersLost > 0) {
        this.answersLost -= 1;
        throw new EmailProviderError("unknown", "Sending the mail: the provider's answer did not arrive (timeout)");
      }
      return this.kind === "google" ? { messageId: id, internetMessageId, threadId: message.threadId } : { messageId: null, internetMessageId: null, threadId: null };
    });
  }

  // Microsoft's: the log from its start, for what was received from a little before `since`; Gmail's: where it stands.
  syncStart(call: MailboxCall, folderId: string, since: string): Promise<string> {
    return call.turn(async () => {
      const box = await this.reading("syncStart", call.accessToken);
      return this.kind === "microsoft" ? `fake:${folderId}:${box.epoch}:0:${Date.parse(since) - FIRST_MARGIN_MS}` : `fake:${folderId}:${box.epoch}:${box.log.length}`;
    });
  }

  // The messages that came into the folder from the cursor's place on, at most `limit`, each once, and the place after
  // the last one told -- lost when the cursor is older than the mailbox's forgotten ones.
  changes(call: MailboxCall, folderId: string, cursor: string, limit: number): Promise<MailChanges> {
    return call.turn(async () => {
      const box = await this.reading("changes", call.accessToken);
      const c = /^fake:([^:]+):(\d+):(\d+)(?::(\d+))?$/.exec(cursor);
      // A cursor it never gave for this folder is as lost as one it forgot (as the adapters answer one they do not follow).
      if (c === null || c[1] !== folderId || Number(c[2]) < box.epoch) return { lost: true };
      const from = Number(c[3]);
      const since = c[4] === undefined ? null : Number(c[4]);
      const arrived: string[] = [];
      let at = from;
      for (; at < box.log.length && arrived.length < limit; at += 1) {
        const e = box.log[at] as { messageId: string; folderIds: string[] };
        const m = box.messages.find((x) => x.id === e.messageId);
        const received = m === undefined ? false : since === null || Date.parse(m.receivedAt) >= since;
        if (e.folderIds.includes(folderId) && received && !arrived.includes(e.messageId)) arrived.push(e.messageId);
      }
      const more = box.log.slice(at).some((e) => e.folderIds.includes(folderId));
      return { lost: false, arrived, cursor: `fake:${folderId}:${box.epoch}:${at}`, more };
    });
  }

  arrival(call: MailboxCall, messageId: string): Promise<MailArrival | null> {
    return call.turn(async () => {
      const m = (await this.reading("arrival", call.accessToken)).messages.find((x) => x.id === messageId);
      const failure = this.unreadable.get(messageId);
      if (failure !== undefined) throw failure;
      if (m === undefined) return null;
      const summary = this.summaryOf(m);
      return {
        id: m.id,
        folderIds: summary.folderIds,
        setAside: summary.setAside,
        from: summary.from,
        to: summary.to,
        cc: m.cc.map((a) => ({ ...a })),
        replyTo: m.replyTo.map((a) => ({ ...a })),
        subject: m.subject,
        receivedAt: m.receivedAt,
        hasAttachments: m.attachments.length > 0,
        internetMessageId: m.internetMessageId,
        threadId: m.threadId,
        headers: mailHeadersOf(headerFieldsOf(m)),
      };
    });
  }

  // The mailbox (its subject) an access token reaches, when it may send from it -- as the providers answer a token that
  // cannot. A failure the test scripted (`next.send`) comes before anything is sent.
  private async sending(accessToken: string): Promise<string> {
    await this.asking("send");
    const a = this.access.get(accessToken);
    const g = a === undefined ? undefined : this.grants.get(a.refreshToken);
    if (a === undefined || g === undefined || g.revoked || a.expiresAt <= Date.now()) throw new EmailProviderError("auth", "Sending the mail: the provider no longer honours this sign-in (401)");
    if (!g.scopes.includes(FAKE_SEND)) throw new EmailProviderError("refused", "Sending the mail: the provider refused it (403)");
    return (this.moved.get(g.mailbox.subject) ?? g.mailbox).subject;
  }

  // The mailbox an access token reaches, when it may read it -- as the providers answer a token that cannot.
  private async reading(what: Asked, accessToken: string): Promise<FakeMailboxContent> {
    await this.asking(what);
    const a = this.access.get(accessToken);
    const g = a === undefined ? undefined : this.grants.get(a.refreshToken);
    if (a === undefined || g === undefined || g.revoked || a.expiresAt <= Date.now()) throw new EmailProviderError("auth", "Reading the mailbox: the provider no longer honours this sign-in (401)");
    if (!g.scopes.includes(FAKE_READ)) throw new EmailProviderError("refused", "Reading the mailbox: the provider refused it (403)");
    return this.mailbox((this.moved.get(g.mailbox.subject) ?? g.mailbox).subject);
  }

  // A folder's messages a filter keeps, newest first, a page at a time (a page is where it starts).
  private paged(box: FakeMailboxContent, folderId: string, keep: (m: FakeMessage) => boolean, page: string | null, limit: number): MailPage {
    const all = box.messages.filter((m) => m.folderIds.includes(folderId) && keep(m) && !(this.kind === "google" && m.folderIds.some((f) => f === "SPAM" || f === "TRASH") && folderId !== "SPAM" && folderId !== "TRASH"));
    all.sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : 0));
    const from = page === null ? 0 : Number(/^at:(\d+)$/.exec(page)?.[1] ?? Number.NaN);
    if (!Number.isInteger(from)) throw new EmailProviderError("refused", "Listing the folder: the provider refused it (400)");
    const size = Math.max(1, Math.min(limit, 25));
    return { messages: all.slice(from, from + size).map((m) => this.summaryOf(m)), next: from + size < all.length ? `at:${from + size}` : null };
  }

  private summaryOf(m: FakeMessage): MailSummary {
    return {
      id: m.id,
      folderIds: [...m.folderIds],
      setAside: this.kind === "google" && m.folderIds.some((f) => f === "SPAM" || f === "TRASH"),
      from: m.from === null ? null : { ...m.from },
      to: m.to.map((a) => ({ ...a })),
      subject: m.subject,
      receivedAt: m.receivedAt,
      preview: m.body.content.slice(0, 120),
      hasAttachments: m.attachments.length > 0,
      internetMessageId: m.internetMessageId,
    };
  }

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(`https://${this.kind}.fake/authorize`);
    const scopes = this.scopesFor(o.send);
    url.search = new URLSearchParams({ response_type: "code", state: o.state, code_challenge: o.codeChallenge, code_challenge_method: "S256", redirect_uri: o.redirectUri, scope: scopes.join(" "), ...(o.loginHint === null ? {} : { login_hint: o.loginHint }) }).toString();
    this.authorizations.set(o.state, { state: o.state, challenge: o.codeChallenge, method: "S256", redirectUri: o.redirectUri, scopes, loginHint: o.loginHint });
    this.asked.push(url);
    return url.href;
  }

  // A person at the provider, signing in as `who` at the address Orbit Web sent their browser to: what the provider sends
  // the browser back with. It grants what was asked unless `grants` says what the person allowed.
  signIn(authorizationUrl: string, who: FakeMailbox, o: { grants?: string[] } = {}): { state: string; code: string } {
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
    const a = this.authorizations.get(state);
    if (a === undefined) throw new Error(`the fake ${this.kind} provider made no sign-in with this state`);
    this.authorizations.delete(state);
    const code = made("code");
    this.secrets.add(code);
    this.codes.set(code, { authorization: a, mailbox: who, granted: o.grants ?? a.scopes, used: false });
    return { state, code };
  }

  // The person removes Orbit Web from the mailbox's apps (or an administrator does): every sign-in to it ends.
  endSignIns(subject: string): void {
    for (const g of this.grants.values()) if (g.mailbox.subject === subject) g.revoked = true;
  }

  // Calls of this kind wait, once counted, until the test lets them answer (what the returned function does).
  hold(what: Asked): () => void {
    let release: () => void = () => undefined;
    this.holds.set(what, new Promise<void>((resolve) => (release = resolve)));
    return () => {
      this.holds.delete(what);
      release();
    };
  }

  // Whether a refresh token still works here.
  honours(refreshToken: string): boolean {
    const g = this.grants.get(refreshToken);
    return g !== undefined && !g.revoked;
  }

  scopesFor(send: boolean): string[] {
    return [FAKE_READ, ...(send ? [FAKE_SEND] : [])];
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.includes(FAKE_READ);
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.includes(FAKE_SEND);
  }

  async exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    await this.asking("exchange");
    this.secrets.add(o.verifier);
    const c = this.codes.get(o.code);
    if (c === undefined || c.used) throw noLonger("Finishing the sign-in");
    c.used = true;
    if (c.authorization.method !== "S256" || s256(o.verifier) !== c.authorization.challenge) throw noLonger("Finishing the sign-in");
    if (o.redirectUri !== c.authorization.redirectUri || o.state !== c.authorization.state) throw new EmailProviderError("refused", "Finishing the sign-in: the provider refused it (invalid_request)");
    const refreshToken = made("rt");
    this.secrets.add(refreshToken);
    this.grants.set(refreshToken, { mailbox: c.mailbox, scopes: c.granted, revoked: false });
    return this.issued(refreshToken, this.behaviour.lasting ? refreshToken : null);
  }

  async refresh(refreshToken: string): Promise<EmailTokens> {
    await this.asking("refresh");
    const g = this.grants.get(refreshToken);
    if (g === undefined || g.revoked) throw noLonger("Renewing the mailbox's sign-in");
    if (!this.behaviour.rotates) return this.issued(refreshToken, null);
    g.revoked = true;
    const next = made("rt");
    this.secrets.add(next);
    this.grants.set(next, { mailbox: g.mailbox, scopes: g.scopes, revoked: false });
    return this.issued(next, next);
  }

  async identity(accessToken: string): Promise<EmailIdentity> {
    await this.asking("identity");
    const a = this.access.get(accessToken);
    const g = a === undefined ? undefined : this.grants.get(a.refreshToken);
    if (a === undefined || g === undefined || g.revoked || a.expiresAt <= Date.now()) throw new EmailProviderError("auth", "Reading whose mailbox this is: the provider no longer honours this sign-in (401)");
    // As Gmail's profile does: whose mailbox it is is read only by a sign-in that may read it.
    if (!g.scopes.includes(FAKE_READ)) throw new EmailProviderError("refused", "Reading whose mailbox this is: the provider refused it (403)");
    return this.moved.get(g.mailbox.subject) ?? g.mailbox;
  }

  private async end(refreshToken: string): Promise<void> {
    await this.asking("revoke");
    this.revoked.push(refreshToken);
    const g = this.grants.get(refreshToken);
    if (g !== undefined) g.revoked = true;
  }

  // A call counted, held while the test holds it, and failed when the test said it would.
  private async asking(what: Asked): Promise<void> {
    this.calls[what] += 1;
    await this.holds.get(what);
    const failure = this.next[what];
    delete this.next[what];
    if (failure !== undefined) throw failure;
  }

  private issued(refreshToken: string, said: string | null): EmailTokens {
    const g = this.grants.get(refreshToken) as Grant;
    const accessToken = made("at");
    this.secrets.add(accessToken);
    const expiresAt = Date.now() + this.behaviour.accessMs;
    this.access.set(accessToken, { refreshToken, expiresAt });
    return { accessToken, expiresAt, refreshToken: said, scopes: this.behaviour.saysScopes ? [...g.scopes] : null };
  }
}

// A mail as a provider reads what it is handed: its headers (unfolded, by lower-case name; the subject's encoded words
// decoded), its recipients and its text (base64, as Orbit Web writes it).
function readMime(mime: string): { headers: Record<string, string>; to: string[]; cc: string[]; subject: string; text: string } {
  const at = mime.indexOf("\r\n\r\n");
  if (at < 0) throw new EmailProviderError("refused", "Sending the mail: the provider refused it (400, not a mail)");
  const headers: Record<string, string> = {};
  for (const line of mime.slice(0, at).split(/\r\n(?![ \t])/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) throw new EmailProviderError("refused", "Sending the mail: the provider refused it (400, not a header)");
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).replace(/\r\n[ \t]/g, " ").trim();
  }
  const subject = (headers.subject ?? "").replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=\s*/g, (_m, b64: string) => Buffer.from(b64, "base64").toString("utf8"));
  headers.subject = subject;
  const addresses = (v: string | undefined): string[] => (v ?? "").split(",").map((a) => a.trim()).filter((a) => a !== "");
  const text = Buffer.from(mime.slice(at + 4).replace(/\r\n/g, ""), "base64").toString("utf8");
  return { headers, to: addresses(headers.to), cc: addresses(headers.cc), subject, text };
}

// A message's header fields as a provider lists them: its Message-ID, and those a test (or a mail sent) set.
const headerFieldsOf = (m: FakeMessage): Array<{ name: string; value: string }> => [...(m.internetMessageId === null ? [] : [{ name: "Message-ID", value: m.internetMessageId }]), ...Object.entries(m.headers).map(([name, value]) => ({ name, value }))];

// Whether a message matches a search: every word in its subject or text, from that sender, received in those days.
function matches(m: FakeMessage, q: MailQuery): boolean {
  const words = (q.text ?? "").toLowerCase().split(/\s+/).filter((w) => w !== "");
  const haystack = `${m.subject} ${m.body.content}`.toLowerCase();
  const day = m.receivedAt.slice(0, 10);
  return words.every((w) => haystack.includes(w)) && (q.from === null || m.from?.address.toLowerCase() === q.from.toLowerCase()) && (q.after === null || day >= q.after) && (q.before === null || day < q.before);
}

// The registry a test binds for EMAIL_PROVIDERS: both providers registered, sending a person back to FAKE_REDIRECT_URI,
// until the test says otherwise.
export class FakeEmail implements EmailProviderRegistry {
  readonly throughTheApp = false;
  readonly microsoft = new FakeMailProvider("microsoft", { revokes: false });
  readonly google = new FakeMailProvider("google", { revokes: true });
  redirectUri: string | null = FAKE_REDIRECT_URI;
  readonly unregistered = new Set<EmailProviderKind>();

  get(kind: EmailProviderKind): Promise<RegisteredProvider | null> {
    return Promise.resolve(this.unregistered.has(kind) ? null : { provider: this[kind], redirectUri: this.redirectUri ?? "", errand: "", approvalUrl: null });
  }

  // Every code, token and verifier either provider handed out or was handed.
  secrets(): string[] {
    return [...this.microsoft.secrets, ...this.google.secrets];
  }
}
