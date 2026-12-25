// MICROSOFT 365 / OUTLOOK MAILBOXES, through Microsoft Graph (0.8.2): a person's delegated sign-in at the Microsoft
// identity platform (v2.0 endpoints of the installation's tenant setting), with the installation's own app registration.
// Scopes asked: offline_access (a lasting sign-in), User.Read (whose mailbox it is), Mail.Read -- and Mail.Send only when
// the person asked for sending. Every Graph call asks for immutable ids (`Prefer: IdType="ImmutableId"`), so a message
// moved to another folder keeps its id.
//
// Microsoft has no way to revoke one sign-in from the app: disconnecting forgets it here, and a person removes Orbit Web
// from their account's apps (or an administrator from the tenant) to end it there too.
//
// READING A MAILBOX (P4-2): its folders (and their folders, as paths, up to EMAIL_LIMITS.folders), which of them is the
// inbox, sent items, drafts, archive, junk and deleted items -- by Graph's well-known names, the same in every language --
// a folder's messages newest first, a search within one folder, a message whole (its text as Graph gives it as text),
// and a FILE attached to one (an attached item or a link is named, never opened). Outlook lets an app ask four requests
// of a mailbox at once: Orbit Web asks three (`concurrency`). A way to a next page is Graph's own link, kept whole
// (Graph says not to take it apart) and followed only to Graph, on the same path, with no parameter Orbit Web did not
// send but the page's own.
//
// SENDING (P4-3): a mail Orbit Web wrote is handed to Graph whole, as MIME, and Graph keeps a copy in Sent Items. Graph
// answers 202 -- it TOOK the mail, and nothing more: it names neither the message nor the Message-ID it went out with. A
// reply's original is asked once more, for the headers its thread is continued by (`internetMessageHeaders`).
//
// WHAT ARRIVED IN A FOLDER (P4-3, an email source's sync): Graph's delta of the folder's messages, asking only for those
// created in it (`changeType=created`: received there, or moved there -- with an immutable id, a moved message keeps
// its id) and only for their ids. The first delta asks for what was received from a little before the source was made
// (a received date is the one thing a delta filters on, and Graph may still answer one that does not match); a page's
// `@odata.nextLink` leads to the rest of the round, and the round's last page names its `@odata.deltaLink`, where the
// next round starts. Each is kept whole, as the cursor, and followed only to Graph, on that folder's own delta, with no
// parameter but a delta's. A message deleted or moved out (`@removed`) is passed over. A sync state Graph no longer has
// (410 Gone, or a code that says it lost it) is a lost cursor. Each message that arrived is read once, for who sent it
// to whom, its subject, when, and its headers that tell a mail an automation sent -- never its text or a preview.
import { EMAIL_LIMITS, isMailFolderId, type MailFolderKind } from "@orbit-web/contracts";
import type { EmailIdentity, EmailProvider, EmailTokens, FolderStanding, MailAddress, MailArrival, MailAttachmentContent, MailAttachmentInfo, MailboxCall, MailChanges, MailFolder, MailFolders, MailHeaders, MailMessage, MailPage, MailQuery, MailSent, MailSummary, MailToSend } from "../application/email-provider.port.js";
import { EmailProviderError } from "../application/email-provider.port.js";
import { isSafeQuery, queryDay, queryWords } from "../application/mail-query.js";
import type { HttpAnswer, HttpPort } from "./http.js";
import { parsed, retryAfterMs } from "./answers.js";
import { addressOf, byKindThenName, clipped, contentTypeOf, cut, dateOf, idOf, listOf, MAIL_BOUNDS, mailHeadersOf, messageIdOf, readProblemOf, recordOf, sizeOf } from "./mail-fields.js";
import { exchangeCode, problemOf, refreshTokens, type OAuthClient, type OAuthServer } from "./oauth.js";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_ORIGIN = "https://graph.microsoft.com";
const GRAPH_RESOURCE = "https://graph.microsoft.com/";

// Each scope as Microsoft says it back -- `Mail.Read` or `https://graph.microsoft.com/Mail.Read` -- in one form.
const scopeName = (s: string): string => (s.toLowerCase().startsWith(GRAPH_RESOURCE) ? s.slice(GRAPH_RESOURCE.length) : s).toLowerCase();
const READ = new Set(["mail.read", "mail.readwrite"]);
const SEND = new Set(["mail.send"]);

const IMMUTABLE = 'IdType="ImmutableId"';
// A message's text as Graph gives it as text (an HTML message converted by Graph), with immutable ids.
const AS_TEXT = 'IdType="ImmutableId", outlook.body-content-type="text"';
const FOLDER_FIELDS = "id,displayName,parentFolderId,childFolderCount";
const SUMMARY_FIELDS = "id,parentFolderId,from,toRecipients,subject,receivedDateTime,bodyPreview,hasAttachments,internetMessageId";
const MESSAGE_FIELDS = `${SUMMARY_FIELDS},ccRecipients,replyTo,body,conversationId`;
const ATTACHMENT_FIELDS = "id,name,contentType,size,isInline";
const FILE_ATTACHMENT = "#microsoft.graph.fileAttachment";
// Graph's names for the folders every mailbox has, and what each is.
const WELL_KNOWN: ReadonlyArray<readonly [string, MailFolderKind]> = [
  ["inbox", "inbox"],
  ["sentitems", "sent"],
  ["drafts", "drafts"],
  ["archive", "archive"],
  ["junkemail", "junk"],
  ["deleteditems", "trash"],
];
// Requests one listing of a mailbox's folders makes, at most (its pages and its folders' folders).
const FOLDER_REQUESTS = 30;
// The folders every mailbox has that tell where a folder stands, by Graph's well-known names: the top of the mailbox's
// own folders, and those Exchange never lets a person move (its distinguished folders), above which a folder may be
// read; and the junk and the trash, inside which it is set aside. The archive is walked past: whether it may be moved
// is not something Orbit Web relies on.
const STANDING_MARKS: ReadonlyArray<readonly [string, keyof FolderMarks]> = [
  ["msgfolderroot", "top"],
  ["inbox", "top"],
  ["sentitems", "top"],
  ["drafts", "top"],
  ["junkemail", "aside"],
  ["deleteditems", "aside"],
];
const ASIDE_MARKS = STANDING_MARKS.filter(([, mark]) => mark === "aside").length;
// How far up a folder's parents Orbit Web reads, at most, before it says it cannot tell where the folder stands.
export const FOLDER_DEPTH = 32;
// How many mailboxes' marks this process remembers, and for how long: their ids never change, and an hour bounds what a
// mailbox that is no longer the same could leave behind.
export const MARKED_MAILBOXES = 256;
const MARKS_MS = 60 * 60_000;
// The parameters a next page may carry besides those Orbit Web sent.
const PAGE_PARAMETERS = new Set(["$skip", "$skiptoken"]);
// How much of an attachment's description Graph may answer (it holds no content: `$select` leaves it out).
const DESCRIPTION_BYTES = 256 * 1024;
// How much of the answer to a mail handed over to send Orbit Web reads (Graph answers none; an error, a few lines).
const SEND_ANSWER_BYTES = 64 * 1024;
// A message's header fields, as Graph lists them all (it reads no single one): read no further than this.
const HEADER_ANSWER_BYTES = 1024 * 1024;
// What a delta asks of each message (Graph names a message by its id; the date shows what the filter let through).
const DELTA_FIELDS = "id,receivedDateTime";
// The parameters a delta's links may carry: those of the first delta, and Graph's own tokens.
const DELTA_PARAMETERS = new Set(["changeType", "$select", "$filter", "$orderby", "$top", "$skiptoken", "$deltatoken"]);
// How long before the moment asked a first delta asks from: what was received then is still read, whatever the
// difference between Orbit Web's clock and Microsoft's.
export const DELTA_MARGIN_MS = 5 * 60_000;
// The codes Graph says it no longer has a delta's sync state by (else 410 Gone).
const LOST_CODES = new Set(["syncStateNotFound", "syncStateInvalid", "resyncRequired"]);
// The most ids one page of a delta is read for (Graph pages by the size asked: odata.maxpagesize).
export const DELTA_IDS = 1000;
// What an arrived message is read for: never its text or its preview.
const ARRIVAL_FIELDS = "id,parentFolderId,from,toRecipients,ccRecipients,replyTo,subject,receivedDateTime,hasAttachments,internetMessageId,conversationId,internetMessageHeaders";

export const microsoftServer = (tenant: string): OAuthServer => ({
  issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
  authorization: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
  token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
  revocation: null,
});

// A text Graph answered, trimmed, at least `min` and at most `max` characters long -- counted as the database counts
// them, by code point (a character outside the basic plane is two UTF-16 units, and one character) -- or null.
function text(v: unknown, max: number, min = 1): string | null {
  if (typeof v !== "string" || v.length > max) return null;
  const t = v.trim();
  return [...t].length >= min ? t : null;
}

// A query string with Graph's `$` names as they are and every value percent-encoded (a space as %20, never `+`).
const query = (params: Record<string, string>): string =>
  Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

// One request asked of Graph: what it is for (said with any failure), and what is not a failure.
interface Ask {
  what: string;
  prefer?: string;
  accept?: string;
  maxBytes?: number;
  // A 404 is an answer: there is no such thing (null).
  missing?: boolean;
  // A sync state Graph no longer has is an answer: the cursor is lost (null).
  lost?: boolean;
}

// The provider's direct line: identity is asked while a sign-in finishes, before any mailbox's turn exists.
const direct = (accessToken: string): MailboxCall => ({ mailbox: null, accessToken, turn: (request) => request() });

export class MicrosoftMail implements EmailProvider {
  readonly kind = "microsoft" as const;
  readonly revoke = null;
  readonly concurrency = 3;
  private readonly server: OAuthServer;
  // Each mailbox's marks (STANDING_MARKS), by the mailbox, until when they are kept.
  private readonly marked = new Map<string, { until: number; marks: Promise<FolderMarks> }>();

  constructor(
    private readonly client: OAuthClient & { tenant: string },
    private readonly http: HttpPort,
  ) {
    this.server = microsoftServer(client.tenant);
  }

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(this.server.authorization);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      response_mode: "query",
      redirect_uri: o.redirectUri,
      scope: this.scopesFor(o.send).join(" "),
      state: o.state,
      code_challenge: o.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
      ...(o.loginHint === null ? {} : { login_hint: o.loginHint }),
    }).toString();
    return url.href;
  }

  scopesFor(send: boolean): string[] {
    return ["offline_access", "User.Read", "Mail.Read", ...(send ? ["Mail.Send"] : [])];
  }

  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    return exchangeCode(this.http, this.server, this.client, o);
  }

  refresh(refreshToken: string): Promise<EmailTokens> {
    return refreshTokens(this.http, this.server, this.client, refreshToken);
  }

  async identity(accessToken: string): Promise<EmailIdentity> {
    const what = "Reading whose mailbox this is";
    const me = await this.json(direct(accessToken), `${GRAPH}/me?$select=id,displayName,mail,userPrincipalName`, { what });
    const subject = text(me.id, 200);
    const mailbox = text(me.mail, 320, 3) ?? text(me.userPrincipalName, 320, 3);
    if (subject === null || mailbox === null) throw new EmailProviderError("refused", `${what}: Microsoft Graph named no mailbox for this sign-in`);
    return { subject, mailbox, displayName: text(me.displayName, 200) };
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.some((s) => READ.has(scopeName(s)));
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.some((s) => SEND.has(scopeName(s)));
  }

  async folders(call: MailboxCall): Promise<MailFolders> {
    const what = "Listing the mailbox's folders";
    const [kinds, listed] = await Promise.all([this.wellKnown(call, what), this.allFolders(call, what)]);
    const kindOf = (f: GraphFolder): MailFolderKind => {
      const own = kinds.get(f.id);
      if (own !== undefined) return own;
      // A folder inside junk or deleted items is set aside as they are.
      const inherited = f.parentId === null ? undefined : kindsOfParents(f.parentId, listed.byId, kinds);
      return inherited ?? "other";
    };
    const folders: MailFolder[] = listed.folders.map((f) => ({ id: f.id, name: f.name, kind: kindOf(f) }));
    return { folders: folders.sort(byKindThenName), truncated: listed.truncated };
  }

  // Where a folder stands now, read up its parents -- Graph's answer for each folder names its parent -- until a mark:
  // the top, or a folder no person can move, and it is readable; the junk or the trash, and it is set aside. A folder
  // Graph does not have is gone; a way up that cannot be followed (a parent not answered, none, a loop, deeper than
  // FOLDER_DEPTH), or a mailbox whose junk and trash cannot both be found, is not known. Asked before every read of a
  // folder: a person may have moved it since it was granted.
  async standing(call: MailboxCall, folderId: string): Promise<FolderStanding> {
    const what = "Finding where the folder is";
    if (!isMailFolderId(folderId)) throw new EmailProviderError("refused", `${what}: that is not a folder's id`);
    const marks = await this.marksOf(call, what);
    if (marks.aside.size < ASIDE_MARKS) return "unknown";
    const seen = new Set<string>();
    let at = folderId;
    while (!seen.has(at) && seen.size < FOLDER_DEPTH) {
      if (marks.aside.has(at)) return "set_aside";
      if (marks.top.has(at)) return "readable";
      seen.add(at);
      const v = await this.json(call, `${this.folderPath(at)}?$select=id,parentFolderId`, { what, missing: true });
      if (v === null) return seen.size === 1 ? "gone" : "unknown";
      if (!isMailFolderId(v.parentFolderId)) return "unknown";
      at = v.parentFolderId;
    }
    return "unknown";
  }

  // async, so that a refusal (a folder id that is none, a search that is not Orbit Web's) is a rejection, never a throw.
  async list(call: MailboxCall, folderId: string, page: string | null, limit: number): Promise<MailPage> {
    const first = `${this.folderPath(folderId)}/messages?${query({ $select: SUMMARY_FIELDS, $top: String(pageSize(limit)), $orderby: "receivedDateTime desc" })}`;
    return this.page(call, first, page, "Listing the folder's messages");
  }

  async search(call: MailboxCall, folderId: string, q: MailQuery, page: string | null, limit: number): Promise<MailPage> {
    // `$search` takes no `$orderby`: Graph answers by date sent, newest first.
    const first = `${this.folderPath(folderId)}/messages?${query({ $search: `"${kqlOf(q)}"`, $select: SUMMARY_FIELDS, $top: String(pageSize(limit)) })}`;
    return this.page(call, first, page, "Searching the folder");
  }

  async message(call: MailboxCall, messageId: string, maxChars: number): Promise<MailMessage | null> {
    const what = "Reading the message";
    const path = `${GRAPH}/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}`;
    const v = await this.json(call, `${path}?${query({ $select: MESSAGE_FIELDS })}`, { what, prefer: AS_TEXT, missing: true });
    if (v === null) return null;
    const summary = summaryOf(v);
    if (summary === null) throw new EmailProviderError("refused", `${what}: Microsoft Graph's answer named no message`);
    const attachments = summary.hasAttachments === true ? await this.attachmentsOf(call, path, what) : [];
    if (attachments === null) return null;
    return { ...summary, cc: recipientsOf(v.ccRecipients), replyTo: recipientsOf(v.replyTo), body: bodyOf(v.body, maxChars), attachments, threadId: idOf(v.conversationId) };
  }

  async attachment(call: MailboxCall, messageId: string, attachmentId: string, maxBytes: number): Promise<MailAttachmentContent | null> {
    const what = "Reading the attachment";
    const path = `${GRAPH}/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}/attachments/${encodeURIComponent(idOrRefused(attachmentId, `${what}: that is not an attachment's id`))}`;
    const v = await this.json(call, `${path}?${query({ $select: ATTACHMENT_FIELDS })}`, { what, missing: true, maxBytes: DESCRIPTION_BYTES });
    if (v === null) return null;
    const info = attachmentOf(v);
    if (info === null || !info.file) throw new EmailProviderError("refused", `${what}: only a file attached to a message is read (an attached item or a link is not)`);
    if (info.size > maxBytes) throw new EmailProviderError("refused", `${what}: it is larger than ${maxBytes} bytes`);
    // A file attachment's own bytes, never more than were let.
    const raw = await this.ask(call, `${path}/$value`, { what, missing: true, maxBytes, accept: "*/*" });
    if (raw === null) return null;
    if (raw.body.length > maxBytes) throw new EmailProviderError("refused", `${what}: it is larger than ${maxBytes} bytes`);
    return { name: info.name, contentType: info.contentType, bytes: raw.body };
  }

  // A message's headers, as Graph lists them (`internetMessageHeaders`, only ever given when asked for by name): those
  // Orbit Web reads.
  async headers(call: MailboxCall, messageId: string): Promise<MailHeaders | null> {
    const what = "Reading the message's headers";
    const path = `${GRAPH}/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}`;
    const v = await this.json(call, `${path}?${query({ $select: "internetMessageHeaders" })}`, { what, missing: true, maxBytes: HEADER_ANSWER_BYTES });
    return v === null ? null : mailHeadersOf(v.internetMessageHeaders);
  }

  // Graph asking Orbit Web to wait (429) took nothing; a failure on its side (any 5xx, 503 too) or an answer that never
  // arrived may have sent the mail -- it is never handed over again blindly.
  async send(call: MailboxCall, mail: MailToSend): Promise<MailSent> {
    const what = "Sending the mail";
    const headers = { authorization: `Bearer ${call.accessToken}`, "content-type": "text/plain", accept: "application/json" };
    let answer: HttpAnswer;
    try {
      answer = await call.turn(() => this.http({ method: "POST", url: `${GRAPH}/me/sendMail`, headers, body: Buffer.from(mail.mime, "utf8").toString("base64"), maxBytes: SEND_ANSWER_BYTES }));
    } catch (err) {
      // An answer larger than Orbit Web reads still came after the mail was handed over: whether it was sent is not known.
      throw problemOf(err, what);
    }
    if (answer.status >= 200 && answer.status < 300) return { messageId: null, internetMessageId: null, threadId: null };
    if (answer.status === 401) throw new EmailProviderError("auth", `${what}: Microsoft Graph no longer honours this sign-in (401)`);
    if (answer.status === 429) throw new EmailProviderError("throttled", `${what}: Microsoft Graph asks Orbit Web to wait (429)`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unknown", `${what}: Microsoft Graph failed (${answer.status}), and whether it sent the mail is not known`);
    throw new EmailProviderError("refused", `${what}: Microsoft Graph refused it (${answer.status}${graphCode(answer.body)})`);
  }

  // The folder's delta, from `since` less DELTA_MARGIN_MS (to the second: the form Graph's filter takes) -- built, not
  // asked: the first round asks it. (async, so that a refusal is a rejection, never a throw.)
  async syncStart(_call: MailboxCall, folderId: string, since: string): Promise<string> {
    const at = Date.parse(since);
    if (!Number.isFinite(at)) throw new EmailProviderError("refused", "Starting to read the folder's changes: that is not a moment");
    const from = `${new Date(Math.max(0, at - DELTA_MARGIN_MS)).toISOString().slice(0, 19)}Z`;
    return `${this.folderPath(folderId)}/messages/delta?${query({ changeType: "created", $select: DELTA_FIELDS, $filter: `receivedDateTime ge ${from}` })}`;
  }

  // What arrived in the folder from the cursor on. A cursor Orbit Web does not follow -- one it holds, or the way on Graph
  // gave -- is a lost one, never a refusal: asked again it would be refused for ever, and the folder read no further; the
  // sync starts the folder afresh instead.
  async changes(call: MailboxCall, folderId: string, cursor: string, limit: number): Promise<MailChanges> {
    const what = "Reading what arrived in the folder";
    const followed = deltaFollowed(cursor, folderId);
    if (followed === null) return { lost: true };
    const answer = await this.ask(call, followed, { what, accept: "application/json", prefer: `${IMMUTABLE}, odata.maxpagesize=${pageSize(limit)}`, lost: true });
    if (answer === null) return { lost: true };
    const body = parsed(answer.body);
    if (body === null) throw new EmailProviderError("unavailable", `${what}: Microsoft Graph's answer was not JSON`);
    const arrived = new Set<string>();
    for (const v of listOf(body.value)) {
      const m = recordOf(v);
      const id = Object.hasOwn(m, "@removed") ? null : idOf(m.id);
      if (id !== null && arrived.size < DELTA_IDS) arrived.add(id);
    }
    const next = body["@odata.nextLink"];
    const delta = body["@odata.deltaLink"];
    const way = typeof next === "string" ? next : typeof delta === "string" ? delta : null;
    if (way === null) throw new EmailProviderError("unavailable", `${what}: Microsoft Graph's answer gave no way on`);
    const on = deltaFollowed(way, folderId);
    return on === null ? { lost: true } : { lost: false, arrived: [...arrived], cursor: on, more: typeof next === "string" };
  }

  async arrival(call: MailboxCall, messageId: string): Promise<MailArrival | null> {
    const what = "Reading the mail that arrived";
    const path = `${GRAPH}/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}`;
    const v = await this.json(call, `${path}?${query({ $select: ARRIVAL_FIELDS })}`, { what, missing: true, maxBytes: HEADER_ANSWER_BYTES });
    if (v === null) return null;
    const id = idOf(v.id);
    if (id === null) throw new EmailProviderError("refused", `${what}: Microsoft Graph's answer named no message`);
    const folder = idOf(v.parentFolderId);
    return {
      id,
      folderIds: folder === null ? [] : [folder],
      setAside: false,
      from: recipientOf(v.from),
      to: recipientsOf(v.toRecipients),
      cc: recipientsOf(v.ccRecipients),
      replyTo: recipientsOf(v.replyTo),
      subject: clipped(v.subject, MAIL_BOUNDS.subject),
      receivedAt: dateOf(v.receivedDateTime),
      hasAttachments: typeof v.hasAttachments === "boolean" ? v.hasAttachments : null,
      internetMessageId: messageIdOf(v.internetMessageId),
      threadId: idOf(v.conversationId),
      headers: mailHeadersOf(v.internetMessageHeaders),
    };
  }

  // A folder's own address at Graph.
  private folderPath(folderId: string): string {
    if (!isMailFolderId(folderId)) throw new EmailProviderError("refused", "Reading the folder: that is not a folder's id");
    return `${GRAPH}/me/mailFolders/${encodeURIComponent(folderId)}`;
  }

  // Which folder is each of those every mailbox has (a mailbox without one -- an archive -- answers 404 for it).
  private async wellKnown(call: MailboxCall, what: string): Promise<Map<string, MailFolderKind>> {
    const found = await Promise.all(
      WELL_KNOWN.map(async ([name, kind]) => {
        const v = await this.json(call, `${GRAPH}/me/mailFolders/${name}?$select=id`, { what, missing: true });
        const id = v === null ? null : idOf(v.id);
        return id === null ? [] : [[id, kind] as const];
      }),
    );
    return new Map(found.flat());
  }

  // The marks of the mailbox the call is, asked once an hour at most (a call that is no mailbox's -- a sign-in's -- asks
  // them anew); asked while another call asks them, that answer is shared.
  private marksOf(call: MailboxCall, what: string): Promise<FolderMarks> {
    const now = Date.now();
    const kept = call.mailbox === null ? undefined : this.marked.get(call.mailbox);
    if (kept !== undefined && kept.until > now) return kept.marks;
    const marks = this.marksAsked(call, what);
    if (call.mailbox !== null) this.remember(call.mailbox, { until: now + MARKS_MS, marks });
    return marks;
  }

  // At most MARKED_MAILBOXES remembered, the one remembered longest ago forgotten first; marks that could not be asked
  // are not remembered.
  private remember(mailbox: string, kept: { until: number; marks: Promise<FolderMarks> }): void {
    this.marked.delete(mailbox);
    const oldest = this.marked.keys().next();
    if (this.marked.size >= MARKED_MAILBOXES && oldest.done !== true) this.marked.delete(oldest.value);
    this.marked.set(mailbox, kept);
    kept.marks.catch(() => {
      if (this.marked.get(mailbox) === kept) this.marked.delete(mailbox);
    });
  }

  private async marksAsked(call: MailboxCall, what: string): Promise<FolderMarks> {
    const top = new Set<string>();
    const aside = new Set<string>();
    await Promise.all(
      STANDING_MARKS.map(async ([name, mark]) => {
        const v = await this.json(call, `${GRAPH}/me/mailFolders/${name}?$select=id`, { what, missing: true });
        if (v !== null && isMailFolderId(v.id)) (mark === "top" ? top : aside).add(v.id);
      }),
    );
    return { top, aside };
  }

  // Every folder, breadth first, each named by its path -- up to EMAIL_LIMITS.folders and FOLDER_REQUESTS requests.
  private async allFolders(call: MailboxCall, what: string): Promise<{ folders: GraphFolder[]; byId: Map<string, GraphFolder>; truncated: boolean }> {
    const folders: GraphFolder[] = [];
    const byId = new Map<string, GraphFolder>();
    const top = `${GRAPH}/me/mailFolders?${query({ $top: "100", $select: FOLDER_FIELDS })}`;
    const queue: Array<{ url: string; first: string; prefix: string }> = [{ url: top, first: top, prefix: "" }];
    let requests = 0;
    let truncated = false;
    while (queue.length > 0 && !truncated) {
      if (requests === FOLDER_REQUESTS) {
        truncated = true;
        break;
      }
      const next = queue.shift() as { url: string; first: string; prefix: string };
      requests += 1;
      const body = (await this.json(call, next.url, { what })) as Record<string, unknown>;
      for (const v of listOf(body.value)) {
        const f = folderOf(v, next.prefix);
        if (f === null) continue;
        if (folders.length === EMAIL_LIMITS.folders) {
          truncated = true;
          break;
        }
        folders.push(f);
        byId.set(f.id, f);
        if (f.children > 0) {
          const children = `${this.folderPath(f.id)}/childFolders?${query({ $top: "100", $select: FOLDER_FIELDS })}`;
          queue.push({ url: children, first: children, prefix: `${f.name}/` });
        }
      }
      const link = this.nextLink(body, next.first, what);
      if (link !== null) queue.unshift({ url: link, first: next.first, prefix: next.prefix });
    }
    return { folders, byId, truncated: truncated || queue.length > 0 };
  }

  // One page of messages: the first, or the one a kept link leads to.
  private async page(call: MailboxCall, first: string, page: string | null, what: string): Promise<MailPage> {
    const url = page === null ? first : this.followed(page, first, what);
    const body = (await this.json(call, url, { what })) as Record<string, unknown>;
    const messages = listOf(body.value)
      .slice(0, EMAIL_LIMITS.pageSize)
      .flatMap((v) => summaryOf(v) ?? []);
    return { messages, next: this.nextLink(body, first, what) };
  }

  // The answer's way to its next page, when it gave one Orbit Web follows.
  private nextLink(body: Record<string, unknown>, first: string, what: string): string | null {
    const link = body["@odata.nextLink"];
    return typeof link === "string" ? this.followed(link, first, what) : null;
  }

  // A link Graph gave to a next page, followed only when it is Graph's, on the first page's path, with no parameter but
  // those the first page sent and the page's own.
  private followed(link: string, first: string, what: string): string {
    const refused = new EmailProviderError("refused", `${what}: Microsoft Graph gave a way to the next page that Orbit Web does not follow`);
    if (link.length > MAIL_BOUNDS.next) throw refused;
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      throw refused;
    }
    const was = new URL(first);
    const sent = new Set(was.searchParams.keys());
    const names = [...url.searchParams.keys()];
    const foreign = names.some((n) => !sent.has(n) && !PAGE_PARAMETERS.has(n)) || new Set(names).size !== names.length;
    if (url.origin !== GRAPH_ORIGIN || url.username !== "" || url.password !== "" || url.hash !== "" || samePath(url.pathname) !== samePath(was.pathname) || foreign) throw refused;
    return url.href;
  }

  // A message's attachments, as Graph describes them (never their content); null when the message is gone meanwhile.
  private async attachmentsOf(call: MailboxCall, path: string, what: string): Promise<MailAttachmentInfo[] | null> {
    const v = await this.json(call, `${path}/attachments?${query({ $select: ATTACHMENT_FIELDS })}`, { what, missing: true, maxBytes: DESCRIPTION_BYTES });
    if (v === null) return null;
    return listOf(v.value)
      .slice(0, MAIL_BOUNDS.attachments)
      .flatMap((a) => attachmentOf(a) ?? []);
  }

  // A Graph answer's JSON object (null for a 404 that is an answer), or why not.
  private json(call: MailboxCall, url: string, o: Ask & { missing: true }): Promise<Record<string, unknown> | null>;
  private json(call: MailboxCall, url: string, o: Ask): Promise<Record<string, unknown>>;
  private async json(call: MailboxCall, url: string, o: Ask): Promise<Record<string, unknown> | null> {
    const answer = await this.ask(call, url, { accept: "application/json", ...o });
    if (answer === null) return null;
    const body = parsed(answer.body);
    if (body === null) throw new EmailProviderError("unavailable", `${o.what}: Microsoft Graph's answer was not JSON`);
    return body;
  }

  // One Graph request, in its turn among the mailbox's: Graph's answer, or why not.
  private async ask(call: MailboxCall, url: string, o: Ask): Promise<HttpAnswer | null> {
    const headers: Record<string, string> = { authorization: `Bearer ${call.accessToken}`, ...(o.accept === undefined ? {} : { accept: o.accept }), prefer: o.prefer ?? IMMUTABLE };
    let answer: HttpAnswer;
    try {
      answer = await call.turn(() => this.http({ method: "GET", url, headers, ...(o.maxBytes === undefined ? {} : { maxBytes: o.maxBytes }) }));
    } catch (err) {
      throw readProblemOf(err, o.what, "Microsoft Graph");
    }
    if (answer.status === 404 && o.missing === true) return null;
    if (o.lost === true && isLostSync(answer)) return null;
    if (answer.status === 401) throw new EmailProviderError("auth", `${o.what}: Microsoft Graph no longer honours this sign-in (401)`);
    if (answer.status === 429 || answer.status === 503) throw new EmailProviderError("throttled", `${o.what}: Microsoft Graph asks Orbit Web to wait (${answer.status})`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unavailable", `${o.what}: Microsoft Graph failed (${answer.status})`);
    if (answer.status !== 200) throw new EmailProviderError("refused", `${o.what}: Microsoft Graph refused it (${answer.status}${graphCode(answer.body)})`);
    return answer;
  }
}

// Graph's own error code (`ErrorAccessDenied`, …), when it gave one in the letters a code is written in.
function graphCodeOf(body: Buffer): string | null {
  const code = (parsed(body)?.error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(code) ? code : null;
}

function graphCode(body: Buffer): string {
  const code = graphCodeOf(body);
  return code === null ? "" : `, ${code}`;
}

// A delta's sync state Graph no longer has: 410 Gone, or a refusal whose code says so.
function isLostSync(answer: HttpAnswer): boolean {
  if (answer.status === 410) return true;
  return answer.status >= 400 && answer.status < 500 && LOST_CODES.has(graphCodeOf(answer.body) ?? "");
}

// The folder a delta link is of (its id decoded), as Graph writes one -- `me/mailFolders/<id>/messages/delta` as Orbit
// Web asks it, `me/mailfolders('<id>')/messages/delta` as Graph gives it back, the signed-in user as `me` or as theirs
// by id -- or null for any other path.
export function deltaFolderOf(pathname: string): string | null {
  const m = /^\/v1\.0\/(?:me|users\/[^/]+|users\('[^'/]+'\))\/mailfolders(?:\('([^']+)'\)|\/([^/()']+))\/messages\/delta$/i.exec(pathname.replace(/%27/gi, "'"));
  if (m === null) return null;
  try {
    return decodeURIComponent(m[1] ?? m[2] ?? "");
  } catch {
    return null;
  }
}

// A link Graph gave to a folder's delta (or Orbit Web built), followed only when it is Graph's, on that folder's delta,
// with no parameter but a delta's, none twice (null: it is not followed).
function deltaFollowed(link: string, folderId: string): string | null {
  if (link.length > MAIL_BOUNDS.next) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const names = [...url.searchParams.keys()];
  const foreign = names.some((n) => !DELTA_PARAMETERS.has(n)) || new Set(names).size !== names.length;
  if (url.origin !== GRAPH_ORIGIN || url.username !== "" || url.password !== "" || url.hash !== "" || foreign || deltaFolderOf(url.pathname) !== folderId) return null;
  return url.href;
}

// A message's or an attachment's id as Orbit Web asks Graph for it, or refused.
function idOrRefused(id: string, said: string): string {
  const ok = idOf(id);
  if (ok === null) throw new EmailProviderError("refused", said);
  return ok;
}

// A path as Graph may write it back in a link: its ids percent-encoded or not, and the signed-in user as `me` or as
// `users/<their id>` (the same mailbox: a delegated sign-in reaches no other without the .Shared scopes Orbit Web never
// asks for). Null for a path that does not decode.
function samePath(path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  return decoded.replace(/^\/v1\.0\/users\/[^/]+\//, "/v1.0/me/");
}

// A page's size, as asked: 1 to EMAIL_LIMITS.pageSize.
const pageSize = (limit: number): number => Math.min(Math.max(1, Math.trunc(limit) || 1), EMAIL_LIMITS.pageSize);

// What tells where a folder stands, by the ids of the mailbox's own folders.
interface FolderMarks {
  top: ReadonlySet<string>;
  aside: ReadonlySet<string>;
}

interface GraphFolder {
  id: string;
  name: string;
  parentId: string | null;
  children: number;
}

// A folder Graph listed, named by its path -- null when its id is not one Orbit Web can keep.
function folderOf(v: unknown, prefix: string): GraphFolder | null {
  const f = recordOf(v);
  if (!isMailFolderId(f.id)) return null;
  const own = clipped(f.displayName, EMAIL_LIMITS.folderNameLength) || "(no name)";
  const name = cut(`${prefix}${own}`, EMAIL_LIMITS.folderNameLength);
  const children = typeof f.childFolderCount === "number" && f.childFolderCount > 0 ? f.childFolderCount : 0;
  return { id: f.id, name, parentId: idOf(f.parentFolderId), children };
}

// The junk or deleted items a folder is inside, at any depth (its parents as listed) -- else undefined.
function kindsOfParents(parentId: string, byId: Map<string, GraphFolder>, kinds: Map<string, MailFolderKind>): MailFolderKind | undefined {
  const seen = new Set<string>();
  let at: string | null = parentId;
  while (at !== null && !seen.has(at)) {
    seen.add(at);
    const kind = kinds.get(at);
    if (kind === "junk" || kind === "trash") return kind;
    at = byId.get(at)?.parentId ?? null;
  }
  return undefined;
}

function recipientOf(v: unknown): MailAddress | null {
  const e = recordOf(recordOf(v).emailAddress);
  return addressOf(e.name, e.address);
}

const recipientsOf = (v: unknown): MailAddress[] =>
  listOf(v)
    .slice(0, MAIL_BOUNDS.addresses)
    .flatMap((r) => recipientOf(r) ?? []);

// A message as a listing names it -- null when Graph's answer holds no id Orbit Web can keep.
function summaryOf(v: unknown): MailSummary | null {
  const m = recordOf(v);
  const id = idOf(m.id);
  if (id === null) return null;
  const folder = idOf(m.parentFolderId);
  return {
    id,
    folderIds: folder === null ? [] : [folder],
    setAside: false,
    from: recipientOf(m.from),
    to: recipientsOf(m.toRecipients),
    subject: clipped(m.subject, MAIL_BOUNDS.subject),
    receivedAt: dateOf(m.receivedDateTime),
    preview: clipped(m.bodyPreview, MAIL_BOUNDS.preview),
    hasAttachments: typeof m.hasAttachments === "boolean" ? m.hasAttachments : null,
    internetMessageId: messageIdOf(m.internetMessageId),
  };
}

// A message's text, as Graph gave it (text when it honoured the preference, else HTML), up to `maxChars`.
function bodyOf(v: unknown, maxChars: number): MailMessage["body"] {
  const b = recordOf(v);
  const content = typeof b.content === "string" ? b.content : "";
  return { kind: b.contentType === "html" ? "html" : "text", content: cut(content, maxChars), truncated: content.length > maxChars };
}

// An attachment as Graph describes it -- null without an id Orbit Web can keep.
function attachmentOf(v: unknown): MailAttachmentInfo | null {
  const a = recordOf(v);
  const id = idOf(a.id);
  if (id === null) return null;
  return {
    id,
    name: clipped(a.name, MAIL_BOUNDS.fileName) || "attachment",
    contentType: contentTypeOf(a.contentType),
    size: sizeOf(a.size),
    inline: a.isInline === true,
    file: a["@odata.type"] === FILE_ATTACHMENT,
  };
}

// A search as one KQL clause, inside the quotes of `$search`: the sender, received on or after a day and before another
// (as Graph writes a date, MM/DD/YYYY), and the words. Nothing in it is KQL's own -- no quote, backslash, colon,
// parenthesis or leading mark, and every word lower case (KQL's operators are upper case).
export function kqlOf(q: MailQuery): string {
  if (!isSafeQuery(q)) throw new EmailProviderError("refused", "Searching the folder: that is not a search Orbit Web asks");
  const day = (d: string): string => {
    const [y, m, dd] = queryDay(d) as [number, number, number];
    return `${String(m).padStart(2, "0")}/${String(dd).padStart(2, "0")}/${y}`;
  };
  return [...(q.from === null ? [] : [`from:${q.from}`]), ...(q.after === null ? [] : [`received>=${day(q.after)}`]), ...(q.before === null ? [] : [`received<${day(q.before)}`]), ...(q.text === null ? [] : (queryWords(q.text) ?? []))].join(" ");
}
