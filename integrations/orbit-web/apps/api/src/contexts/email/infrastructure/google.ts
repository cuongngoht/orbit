// GMAIL AND GOOGLE WORKSPACE MAILBOXES, through the Gmail API (0.8.2): a person's delegated sign-in at Google, with the
// installation's own OAuth client. Scopes asked: gmail.readonly -- and gmail.send only when the person asked for sending
// (Google lets a person grant one and not the other: what was granted is what the sign-in can do). `access_type=offline`
// and `prompt=consent` ask for a lasting sign-in every time, so a reconnect is never left without one.
//
// Both are RESTRICTED scopes: an installation whose OAuth client Google has not verified, in testing, gets sign-ins that
// expire after seven days -- the connection then says a person must sign in again.
//
// READING A MAILBOX (P4-2): Gmail has labels, not folders -- the inbox, sent, drafts, spam and trash, and a person's own
// (Gmail's other system labels -- starred, important, unread, the inbox's categories -- are views, never offered). A
// label's messages are listed newest first and each read as metadata (its headers, never its text); a search is a
// structured one written as Gmail's search words; a message is read whole and its parts walked (gmail-mime.ts); an
// attachment is found by its part id each time it is read. Spam and trash are never listed (Gmail leaves them out unless
// asked), and a message carrying either label says it is set aside. A request the Gmail API says is over its rate --
// 429, or 403 `rateLimitExceeded` / `userRateLimitExceeded` -- is asked again later (`throttled`). Gmail counts every
// request against the installation's quota (a message read whole costs more than its metadata): Orbit Web asks five of
// one mailbox at once (`concurrency`).
//
// SENDING (P4-3): a mail Orbit Web wrote is handed to Gmail whole (`raw`), in the thread a reply joins, and Gmail keeps
// it in the mailbox's Sent. Gmail answers the message it made; it is then asked once for the Message-ID the mail went out
// with -- Gmail may give a mail one of its own. A reply's original is asked once more, as metadata, for the headers its
// thread is continued by.
//
// WHAT ARRIVED IN A LABEL (P4-3, an email source's sync): Gmail's history of the mailbox, read from the history id the
// mailbox had when the source was made, for messages added (received, or sent) and labels added -- a message labelled
// into the watched label -- of that label alone. A round of pages starts where the last one's FIRST page said the
// mailbox stood, so nothing that happens while a round is read is missed (what is read twice is taken once). The cursor
// is where the round started, and, mid-way through one, where the next starts and the round's next page. A history id
// Gmail no longer has (404: it keeps them about a week) is a lost cursor. Each message that arrived is read once, as
// metadata, for who sent it to whom, its subject, when, and its headers that tell a mail an automation sent.
import { EMAIL_LIMITS, isMailFolderId, type MailFolderKind } from "@orbit-web/contracts";
import type { EmailIdentity, EmailProvider, EmailTokens, FolderStanding, MailArrival, MailAttachmentContent, MailboxCall, MailChanges, MailFolder, MailFolders, MailHeaders, MailMessage, MailPage, MailQuery, MailSent, MailSummary, MailToSend } from "../application/email-provider.port.js";
import { EmailProviderError, MAIL_HEADERS } from "../application/email-provider.port.js";
import { isSafeQuery, queryDay, queryWords } from "../application/mail-query.js";
import type { HttpAnswer, HttpPort } from "./http.js";
import { parsed, retryAfterMs } from "./answers.js";
import { addressesOf, decodeText, headersOf, headerText, unescapeSnippet, walkMime, type MimeFile, type MimeText } from "./gmail-mime.js";
import { byKindThenName, clipped, cut, dateOf, idOf, listOf, MAIL_BOUNDS, mailHeadersOf, messageIdOf, readProblemOf, recordOf } from "./mail-fields.js";
import { exchangeCode, problemOf, refreshTokens, revokeToken, type OAuthClient, type OAuthServer } from "./oauth.js";

export const GMAIL = "https://gmail.googleapis.com/gmail/v1";
export const GMAIL_READ = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";

export const GOOGLE_SERVER: OAuthServer = {
  issuer: "https://accounts.google.com",
  authorization: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revocation: "https://oauth2.googleapis.com/revoke",
};

// An address as Gmail names one, no longer than a connection keeps (320 characters).
const ADDRESS = /^[^\s@]{1,200}@[^\s@]{1,200}$/;
const isAddress = (v: unknown): v is string => typeof v === "string" && v.length <= 320 && ADDRESS.test(v);

// Gmail's system labels a person may choose, what each is and how it is shown.
const SYSTEM_LABELS: Readonly<Record<string, readonly [MailFolderKind, string]>> = {
  INBOX: ["inbox", "Inbox"],
  SENT: ["sent", "Sent"],
  DRAFT: ["drafts", "Drafts"],
  SPAM: ["junk", "Spam"],
  TRASH: ["trash", "Trash"],
};
const SET_ASIDE = ["SPAM", "TRASH"];
// A listing reads each message as metadata: these headers of it, never its text.
const METADATA = ["format=metadata", ...["From", "To", "Subject", "Date", "Message-ID"].map((h) => `metadataHeaders=${h}`)].join("&");
// A message read for the headers Orbit Web reads, and nothing else of it.
const HEADERS_ONLY = ["format=metadata", ...Object.values(MAIL_HEADERS).map((h) => `metadataHeaders=${h}`)].join("&");
const RATE_LIMITED = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);
// The bytes of a message's text Orbit Web fetches when Gmail keeps it apart from the message (as it does a large one).
const TEXT_BYTES = 2 * 1024 * 1024;
// How much of the answer to a mail handed over to send Orbit Web reads (the message Gmail made: its ids and labels).
const SEND_ANSWER_BYTES = 64 * 1024;
// A page token as Gmail gives one, kept in a cursor.
const isPageToken = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 1024 && /^[\x21-\x7e]+$/.test(v);
// A message arrived, read as metadata: these headers of it -- who it is from and to, its subject and date, and those
// Orbit Web reads (MAIL_HEADERS) -- never its text.
const ARRIVAL = ["format=metadata", ...[...new Set(["From", "To", "Cc", "Reply-To", "Subject", "Date", ...Object.values(MAIL_HEADERS)])].map((h) => `metadataHeaders=${h}`)].join("&");
// What a label's history is read for: messages added and labels added.
const HISTORY_TYPES = ["messageAdded", "labelAdded"];
// The most ids one page of a label's history is read for.
export const HISTORY_IDS = 1000;
// A history id as Gmail writes one: an unsigned 64-bit number, as text.
const isHistoryId = (v: unknown): v is string => typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v);
const historyIdOf = (v: unknown): string | null => (isHistoryId(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : null);

interface Ask {
  what: string;
  maxBytes?: number;
  // A 404 is an answer: there is no such thing (null).
  missing?: boolean;
}

// The provider's direct line: identity is asked while a sign-in finishes, before any mailbox's turn exists.
const direct = (accessToken: string): MailboxCall => ({ mailbox: null, accessToken, turn: (request) => request() });

export class GoogleMail implements EmailProvider {
  readonly kind = "google" as const;
  readonly concurrency = 5;

  constructor(
    private readonly client: OAuthClient,
    private readonly http: HttpPort,
  ) {}

  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string {
    const url = new URL(GOOGLE_SERVER.authorization);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      response_type: "code",
      redirect_uri: o.redirectUri,
      scope: this.scopesFor(o.send).join(" "),
      state: o.state,
      code_challenge: o.codeChallenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
      ...(o.loginHint === null ? {} : { login_hint: o.loginHint }),
    }).toString();
    return url.href;
  }

  scopesFor(send: boolean): string[] {
    return [GMAIL_READ, ...(send ? [GMAIL_SEND] : [])];
  }

  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens> {
    return exchangeCode(this.http, GOOGLE_SERVER, this.client, o);
  }

  refresh(refreshToken: string): Promise<EmailTokens> {
    return refreshTokens(this.http, GOOGLE_SERVER, this.client, refreshToken);
  }

  readonly revoke = (refreshToken: string): Promise<void> => revokeToken(this.http, GOOGLE_SERVER, this.client, refreshToken);

  // The Gmail profile: the mailbox's address is its id (Google names no other without asking for the person's profile).
  async identity(accessToken: string): Promise<EmailIdentity> {
    const what = "Reading whose mailbox this is";
    const answer = (await this.ask(direct(accessToken), `${GMAIL}/users/me/profile`, { what })) as HttpAnswer;
    const address = parsed(answer.body)?.emailAddress;
    // Its id is the address in lower case, which may be longer (a character may lower to two): it too fits what is kept.
    if (!isAddress(address) || address.toLowerCase().length > 320) throw new EmailProviderError("refused", `${what}: Gmail named no mailbox for this sign-in`);
    return { subject: address.toLowerCase(), mailbox: address, displayName: null };
  }

  canRead(scopes: readonly string[]): boolean {
    return scopes.includes(GMAIL_READ);
  }

  canSend(scopes: readonly string[]): boolean {
    return scopes.includes(GMAIL_SEND);
  }

  async folders(call: MailboxCall): Promise<MailFolders> {
    const body = await this.json(call, `${GMAIL}/users/me/labels`, { what: "Listing the mailbox's labels" });
    const folders = listOf(body.labels).flatMap((v) => labelOf(v) ?? []);
    folders.sort(byKindThenName);
    return { folders: folders.slice(0, EMAIL_LIMITS.folders), truncated: folders.length > EMAIL_LIMITS.folders };
  }

  // The mailbox's history id now: what is added from then on is read (the source was made at `since`, just before).
  async syncStart(call: MailboxCall, labelId: string, _since: string): Promise<string> {
    const what = "Starting to read the label's changes";
    if (!isMailFolderId(labelId)) throw new EmailProviderError("refused", `${what}: that is not a label's id`);
    const start = historyIdOf((await this.json(call, `${GMAIL}/users/me/profile`, { what })).historyId);
    if (start === null) throw new EmailProviderError("unavailable", `${what}: Gmail named no place in the mailbox's history`);
    return historyCursor({ s: start, n: null, p: null });
  }

  // What arrived in the label from the cursor on. A cursor that is no place in Gmail's history Orbit Web wrote is a lost
  // one, never a refusal: asked again it would be refused for ever; the sync starts the label afresh instead.
  async changes(call: MailboxCall, labelId: string, cursor: string, limit: number): Promise<MailChanges> {
    const what = "Reading what arrived in the label";
    if (!isMailFolderId(labelId)) throw new EmailProviderError("refused", `${what}: that is not a label's id`);
    const c = historyCursorOf(cursor);
    if (c === null) return { lost: true };
    const params = new URLSearchParams({ startHistoryId: c.s, labelId, maxResults: String(pageSize(limit)) });
    for (const t of HISTORY_TYPES) params.append("historyTypes", t);
    if (c.p !== null) params.set("pageToken", c.p);
    const body = await this.json(call, `${GMAIL}/users/me/history?${params.toString()}`, { what, missing: true });
    if (body === null) return { lost: true };
    const arrived = new Set<string>();
    for (const h of listOf(body.history)) {
      const r = recordOf(h);
      // A label added to a message is the watched label's only when it is the label added.
      const added = [...listOf(r.messagesAdded), ...listOf(r.labelsAdded).filter((a) => listOf(recordOf(a).labelIds).includes(labelId))];
      for (const a of added) {
        const id = idOf(recordOf(recordOf(a).message).id);
        if (id !== null && arrived.size < HISTORY_IDS) arrived.add(id);
      }
    }
    // Where the next round starts: as the round's first page said the mailbox stood (else where this round started).
    const next = c.n ?? historyIdOf(body.historyId) ?? c.s;
    if (isPageToken(body.nextPageToken)) return { lost: false, arrived: [...arrived], cursor: historyCursor({ s: c.s, n: next, p: body.nextPageToken }), more: true };
    return { lost: false, arrived: [...arrived], cursor: historyCursor({ s: next, n: null, p: null }), more: false };
  }

  async arrival(call: MailboxCall, messageId: string): Promise<MailArrival | null> {
    const what = "Reading the mail that arrived";
    const m = await this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}?${ARRIVAL}`, { what, missing: true });
    if (m === null) return null;
    const id = idOf(m.id);
    if (id === null) throw new EmailProviderError("refused", `${what}: Gmail's answer named no message`);
    const labels = listOf(m.labelIds).flatMap((l) => (isMailFolderId(l) ? [l] : []));
    const headers = headersOf(recordOf(m.payload).headers);
    return {
      id,
      folderIds: labels,
      setAside: labels.some((l) => SET_ASIDE.includes(l)),
      from: addressesOf(headers.get("from"))[0] ?? null,
      to: addressesOf(headers.get("to")),
      cc: addressesOf(headers.get("cc")),
      replyTo: addressesOf(headers.get("reply-to")),
      subject: headerText(headers.get("subject"), MAIL_BOUNDS.subject),
      receivedAt: receivedOf(m, headers),
      hasAttachments: null,
      internetMessageId: messageIdOf(headers.get("message-id")),
      threadId: idOf(m.threadId),
      headers: mailHeadersOf(recordOf(m.payload).headers),
    };
  }

  // async, so that a refusal (a search that is not Orbit Web's) is a rejection, never a throw.
  async list(call: MailboxCall, labelId: string, page: string | null, limit: number): Promise<MailPage> {
    return this.listed(call, labelId, null, page, limit, "Listing the label's messages");
  }

  // A label is never inside another (Gmail's "a/b" is only a label's name), and spam and trash are labels of their own
  // that a message is read with (MailSummary.setAside: never read): a label stands where it was granted, and Gmail is
  // asked nothing. (async, so that a refusal is a rejection, never a throw.)
  async standing(_call: MailboxCall, labelId: string): Promise<FolderStanding> {
    if (!isMailFolderId(labelId)) throw new EmailProviderError("refused", "Finding where the label is: that is not a label's id");
    return "readable";
  }

  async search(call: MailboxCall, labelId: string, q: MailQuery, page: string | null, limit: number): Promise<MailPage> {
    return this.listed(call, labelId, gmailQueryOf(q), page, limit, "Searching the label");
  }

  async message(call: MailboxCall, messageId: string, maxChars: number): Promise<MailMessage | null> {
    const what = "Reading the message";
    const m = await this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}?format=full`, { what, missing: true });
    if (m === null) return null;
    const summary = summaryOf(m);
    if (summary === null) throw new EmailProviderError("refused", `${what}: Gmail's answer named no message`);
    const headers = headersOf(recordOf(m.payload).headers);
    const walk = walkMime(m.payload);
    return {
      ...summary,
      hasAttachments: walk.files.length > 0,
      cc: addressesOf(headers.get("cc")),
      replyTo: addressesOf(headers.get("reply-to")),
      body: await this.textOf(call, summary.id, walk.text, maxChars, what),
      attachments: walk.files.map((f) => ({ id: f.partId, name: f.name, contentType: f.contentType, size: f.size, inline: f.inline, file: true })),
      threadId: idOf(m.threadId),
    };
  }

  // The attachment is found by its part id in the message as it is now, and its content fetched by the id Gmail gives
  // it on this read -- after the size Gmail says is held to `maxBytes`.
  async attachment(call: MailboxCall, messageId: string, partId: string, maxBytes: number): Promise<MailAttachmentContent | null> {
    const what = "Reading the attachment";
    const id = encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`));
    const m = await this.json(call, `${GMAIL}/users/me/messages/${id}?format=full`, { what, missing: true });
    if (m === null) return null;
    const file = walkMime(m.payload).files.find((f) => f.partId === partId);
    if (file === undefined) return null;
    if (file.size > maxBytes) throw new EmailProviderError("refused", `${what}: it is larger than ${maxBytes} bytes`);
    const bytes = await this.contentOf(call, id, file, maxBytes, what);
    if (bytes === null) return null;
    if (bytes.length > maxBytes) throw new EmailProviderError("refused", `${what}: it is larger than ${maxBytes} bytes`);
    return { name: file.name, contentType: file.contentType, bytes };
  }

  async headers(call: MailboxCall, messageId: string): Promise<MailHeaders | null> {
    const what = "Reading the message's headers";
    const m = await this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(idOrRefused(messageId, `${what}: that is not a message's id`))}?${HEADERS_ONLY}`, { what, missing: true });
    return m === null ? null : mailHeadersOf(recordOf(m.payload).headers);
  }

  // Gmail asking Orbit Web to wait (429, or 403 over a rate) took nothing; a failure on its side (5xx) or an answer that
  // never arrived may have sent the mail -- it is never handed over again blindly.
  async send(call: MailboxCall, mail: MailToSend): Promise<MailSent> {
    const what = "Sending the mail";
    const threadId = mail.threadId === null ? null : idOrRefused(mail.threadId, `${what}: that is not a thread's id`);
    const body = JSON.stringify({ raw: Buffer.from(mail.mime, "utf8").toString("base64url"), ...(threadId === null ? {} : { threadId }) });
    const headers = { authorization: `Bearer ${call.accessToken}`, "content-type": "application/json", accept: "application/json" };
    let answer: HttpAnswer;
    try {
      answer = await call.turn(() => this.http({ method: "POST", url: `${GMAIL}/users/me/messages/send`, headers, body, maxBytes: SEND_ANSWER_BYTES }));
    } catch (err) {
      // An answer larger than Orbit Web reads still came after the mail was handed over: whether it was sent is not known.
      throw problemOf(err, what);
    }
    if (answer.status >= 200 && answer.status < 300) {
      const sent = parsed(answer.body);
      const id = idOf(sent?.id);
      // The thread it went into: the one it continues, or the one Gmail started for a new mail (a reply to it is in it).
      return { messageId: id, internetMessageId: id === null ? null : await this.sentMessageId(call, id), threadId: idOf(sent?.threadId) ?? threadId };
    }
    if (answer.status === 401) throw new EmailProviderError("auth", `${what}: Gmail no longer honours this sign-in (401)`);
    const reason = gmailReason(answer.body);
    if (answer.status === 429 || (answer.status === 403 && reason !== null && RATE_LIMITED.has(reason))) throw new EmailProviderError("throttled", `${what}: Gmail asks Orbit Web to wait (${answer.status}${reason === null ? "" : `, ${reason}`})`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unknown", `${what}: Gmail failed (${answer.status}), and whether it sent the mail is not known`);
    throw new EmailProviderError("refused", `${what}: Gmail refused it (${answer.status}${reason === null ? "" : `, ${reason}`})`);
  }

  // The Message-ID a mail Gmail sent went out with -- null when it cannot be told (asking is never why a mail sent was
  // not).
  private async sentMessageId(call: MailboxCall, id: string): Promise<string | null> {
    try {
      const m = await this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Message-ID`, { what: "Reading the mail sent", missing: true });
      return m === null ? null : messageIdOf(headersOf(recordOf(m.payload).headers).get("message-id"));
    } catch {
      return null;
    }
  }

  // A page of a label's messages (those a search matches, when `q`), each read as metadata, in the order Gmail listed.
  private async listed(call: MailboxCall, labelId: string, q: string | null, page: string | null, limit: number, what: string): Promise<MailPage> {
    if (!isMailFolderId(labelId)) throw new EmailProviderError("refused", `${what}: that is not a label's id`);
    if (page !== null && !isPageToken(page)) throw new EmailProviderError("refused", `${what}: that is not Gmail's way to a next page`);
    const params = new URLSearchParams({ labelIds: labelId, maxResults: String(pageSize(limit)) });
    if (q !== null) params.set("q", q);
    if (page !== null) params.set("pageToken", page);
    const body = await this.json(call, `${GMAIL}/users/me/messages?${params.toString()}`, { what });
    const ids = listOf(body.messages)
      .slice(0, EMAIL_LIMITS.pageSize)
      .flatMap((v) => idOf(recordOf(v).id) ?? []);
    // A message gone between the listing and its read (deleted meanwhile) is left out.
    const read = await Promise.all(ids.map((id) => this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(id)}?${METADATA}`, { what, missing: true })));
    const messages = read.flatMap((m) => (m === null ? [] : (summaryOf(m) ?? [])));
    return { messages, next: isPageToken(body.nextPageToken) ? body.nextPageToken : null };
  }

  // A message's text: in its part, or fetched apart (bounded by the size Gmail says it is), up to `maxChars` -- and not
  // fetched apart when none of it is wanted (a read for the message's attachments).
  private async textOf(call: MailboxCall, messageId: string, text: MimeText | null, maxChars: number, what: string): Promise<MailMessage["body"]> {
    if (text === null) return { kind: "text", content: "", truncated: false };
    let data = text.data;
    if (data === null && text.attachmentId !== null && text.size <= TEXT_BYTES && maxChars > 0) {
      const apart = await this.json(call, `${GMAIL}/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(text.attachmentId)}`, { what, missing: true, maxBytes: encodedBytes(TEXT_BYTES) });
      data = apart !== null && typeof apart.data === "string" ? apart.data : null;
    }
    const whole = data === null ? "" : decodeText(Buffer.from(data, "base64url"), text.charset);
    const kept = data === null && text.size > 0;
    return { kind: text.kind, content: cut(whole, maxChars), truncated: whole.length > maxChars || kept };
  }

  // An attachment's bytes: in its part, or by the id Gmail gave it on this read.
  private async contentOf(call: MailboxCall, messageId: string, file: MimeFile, maxBytes: number, what: string): Promise<Buffer | null> {
    if (file.data !== null) return Buffer.from(file.data, "base64url");
    if (file.attachmentId === null) return null;
    const a = await this.json(call, `${GMAIL}/users/me/messages/${messageId}/attachments/${encodeURIComponent(file.attachmentId)}`, { what, missing: true, maxBytes: encodedBytes(maxBytes) });
    return a !== null && typeof a.data === "string" ? Buffer.from(a.data, "base64url") : null;
  }

  // A Gmail answer's JSON object (null for a 404 that is an answer), or why not.
  private json(call: MailboxCall, url: string, o: Ask & { missing: true }): Promise<Record<string, unknown> | null>;
  private json(call: MailboxCall, url: string, o: Ask): Promise<Record<string, unknown>>;
  private async json(call: MailboxCall, url: string, o: Ask): Promise<Record<string, unknown> | null> {
    const answer = await this.ask(call, url, o);
    if (answer === null) return null;
    const body = parsed(answer.body);
    if (body === null) throw new EmailProviderError("unavailable", `${o.what}: Gmail's answer was not JSON`);
    return body;
  }

  // One Gmail request, in its turn among the mailbox's: Gmail's answer, or why not.
  private async ask(call: MailboxCall, url: string, o: Ask): Promise<HttpAnswer | null> {
    let answer: HttpAnswer;
    try {
      answer = await call.turn(() => this.http({ method: "GET", url, headers: { authorization: `Bearer ${call.accessToken}`, accept: "application/json" }, ...(o.maxBytes === undefined ? {} : { maxBytes: o.maxBytes }) }));
    } catch (err) {
      throw readProblemOf(err, o.what, "Gmail");
    }
    if (answer.status === 404 && o.missing === true) return null;
    if (answer.status === 401) throw new EmailProviderError("auth", `${o.what}: Gmail no longer honours this sign-in (401)`);
    if (answer.status === 429) throw new EmailProviderError("throttled", `${o.what}: Gmail asks Orbit Web to wait (429)`, retryAfterMs(answer.headers["retry-after"]));
    const reason = gmailReason(answer.body);
    if (answer.status === 403 && reason !== null && RATE_LIMITED.has(reason)) throw new EmailProviderError("throttled", `${o.what}: Gmail asks Orbit Web to wait (403, ${reason})`, retryAfterMs(answer.headers["retry-after"]));
    if (answer.status >= 500) throw new EmailProviderError("unavailable", `${o.what}: Gmail failed (${answer.status})`);
    if (answer.status !== 200) throw new EmailProviderError("refused", `${o.what}: Gmail refused it (${answer.status}${reason === null ? "" : `, ${reason}`})`);
    return answer;
  }
}

// The Gmail API's own word for an error (`rateLimitExceeded`, …), when it gave one in the letters such a word is written in.
function gmailReason(body: Buffer): string | null {
  const reason = recordOf(listOf(recordOf(parsed(body)?.error).errors)[0]).reason;
  return typeof reason === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(reason) ? reason : null;
}

// A message's id as Orbit Web asks Gmail for it, or refused.
function idOrRefused(id: string, said: string): string {
  const ok = idOf(id);
  if (ok === null) throw new EmailProviderError("refused", said);
  return ok;
}

// What base64 makes of `bytes` bytes, with room for the answer around it.
const encodedBytes = (bytes: number): number => Math.ceil(bytes / 3) * 4 + 64 * 1024;

const pageSize = (limit: number): number => Math.min(Math.max(1, Math.trunc(limit) || 1), EMAIL_LIMITS.pageSize);

// A label a person may choose -- null for one of Gmail's views, or an id Orbit Web cannot keep.
function labelOf(v: unknown): MailFolder | null {
  const l = recordOf(v);
  if (!isMailFolderId(l.id)) return null;
  const system = SYSTEM_LABELS[l.id];
  if (system !== undefined) return { id: l.id, name: system[1], kind: system[0] };
  if (l.type !== "user") return null;
  return { id: l.id, name: clipped(l.name, EMAIL_LIMITS.folderNameLength) || "(no name)", kind: "other" };
}

// A message as a listing names it, from its labels and its headers -- null without an id Orbit Web can keep.
function summaryOf(m: Record<string, unknown>): MailSummary | null {
  const id = idOf(m.id);
  if (id === null) return null;
  const labels = listOf(m.labelIds).flatMap((l) => (isMailFolderId(l) ? [l] : []));
  const headers = headersOf(recordOf(m.payload).headers);
  return {
    id,
    folderIds: labels,
    setAside: labels.some((l) => SET_ASIDE.includes(l)),
    from: addressesOf(headers.get("from"))[0] ?? null,
    to: addressesOf(headers.get("to")),
    subject: headerText(headers.get("subject"), MAIL_BOUNDS.subject),
    receivedAt: receivedOf(m, headers),
    preview: cut(unescapeSnippet(clipped(m.snippet, MAIL_BOUNDS.preview)), MAIL_BOUNDS.preview),
    hasAttachments: null,
    internetMessageId: messageIdOf(headers.get("message-id")),
  };
}

// When Gmail received a message: its own date for it (ms since the epoch, as text), else the date the mail says.
function receivedOf(m: Record<string, unknown>, headers: Map<string, string>): string | null {
  const internal = typeof m.internalDate === "string" && /^\d{1,16}$/.test(m.internalDate) ? Number(m.internalDate) : null;
  return internal === null ? dateOf(headers.get("date")) : dateOf(internal);
}

// Where a label's history is read from: the history id a round starts at (`s`) -- and, mid-way through a round, the one
// the next round starts at (`n`) and the round's next page (`p`).
export interface HistoryCursor {
  s: string;
  n: string | null;
  p: string | null;
}

export const historyCursor = (c: HistoryCursor): string => JSON.stringify(c.p === null ? { s: c.s } : { s: c.s, n: c.n, p: c.p });

// A cursor Orbit Web kept, read back -- null for anything it does not write.
export function historyCursorOf(cursor: string): HistoryCursor | null {
  if (cursor.length > MAIL_BOUNDS.next) return null;
  let v: unknown;
  try {
    v = JSON.parse(cursor);
  } catch {
    return null;
  }
  const c = recordOf(v);
  if (Object.keys(c).some((k) => k !== "s" && k !== "n" && k !== "p") || !isHistoryId(c.s)) return null;
  const n = c.n ?? null;
  const p = c.p ?? null;
  if ((n === null) !== (p === null) || (n !== null && !isHistoryId(n)) || (p !== null && !isPageToken(p))) return null;
  return { s: c.s, n: n as string | null, p: p as string | null };
}

// A search as Gmail's search words: the sender, received on or after a day and before another (as seconds since the
// epoch, so a day is UTC's and not Google's own time zone), and each word quoted -- nothing in it is an operator.
export function gmailQueryOf(q: MailQuery): string {
  if (!isSafeQuery(q)) throw new EmailProviderError("refused", "Searching the label: that is not a search Orbit Web asks");
  const seconds = (d: string): number => {
    const [y, m, dd] = queryDay(d) as [number, number, number];
    return Date.UTC(y, m - 1, dd) / 1000;
  };
  return [...(q.from === null ? [] : [`from:${q.from}`]), ...(q.after === null ? [] : [`after:${seconds(q.after)}`]), ...(q.before === null ? [] : [`before:${seconds(q.before)}`]), ...(q.text === null ? [] : (queryWords(q.text) ?? []).map((w) => `"${w}"`))].join(" ");
}
