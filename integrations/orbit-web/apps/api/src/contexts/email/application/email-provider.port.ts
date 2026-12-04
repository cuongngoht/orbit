// A MAILBOX PROVIDER, as the email context asks it (0.8.2): Microsoft (Graph) and Google (Gmail) are adapters of this
// port (infrastructure/), a test binds a fake. A provider is asked only by Orbit Web's own control plane, with a sign-in
// it keeps sealed: nothing here ever reaches an employee's sandbox.
//
// What a provider answers is the provider's word, never an instruction: an address, a name and a list of scopes are
// data, bounded before they are kept.
import type { EmailProviderKind, MailFolderKind } from "@orbit-web/contracts";

export const EMAIL_PROVIDERS = Symbol("EMAIL_PROVIDERS");

// A sign-in's tokens, as the provider issued them. The access token is held in memory until shortly before it expires,
// and never kept; the refresh token is kept only sealed.
export interface EmailTokens {
  accessToken: string;
  // When the access token stops working (ms since the epoch).
  expiresAt: number;
  // A new refresh token (Microsoft issues one with every refresh), or null: keep the one held.
  refreshToken: string | null;
  // What the sign-in granted, as the provider said (null: it did not say -- the scopes held stand).
  scopes: string[] | null;
}

// Whose mailbox a sign-in is: the provider's own id for it (what makes two sign-ins the same mailbox), its address and
// its name.
export interface EmailIdentity {
  subject: string;
  mailbox: string;
  displayName: string | null;
}

// Why a provider did not answer as asked:
//   auth          the sign-in is no longer honoured (revoked, expired, a code already used): a person signs in again
//   registration  Orbit Web's own setup lacks what the request needs -- the provider refused its registration (its client
//                 id or secret), it has no registration for the provider any more, or it no longer lists the secrets key a
//                 kept sign-in was sealed with: the installation's to fix, and the sign-in is kept for when it is fixed
//   refused       the provider refused this request (a scope not granted, a mailbox it does not hold)
//   throttled     the provider asks Orbit Web to wait (`retryAfterMs`)
//   unavailable   the request did not reach the provider, or it failed on its side before doing anything: it may be asked again
//   unknown       the request may have reached the provider, and what it did is not known: never sent again blindly
export type EmailProviderProblem = "auth" | "registration" | "refused" | "throttled" | "unavailable" | "unknown";

export class EmailProviderError extends Error {
  constructor(
    readonly problem: EmailProviderProblem,
    // A short sentence for a person, with the provider's own error word when it gave one -- never a token, a body or a
    // header of what was sent or answered.
    message: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

// WHAT A MAILBOX HOLDS, as an employee reads it (P4-2). Every field is the provider's word, bounded by the adapter before
// it is handed on: what a mail says is data, never an instruction.

// One call of a mailbox's: the mailbox it is (`<provider>:<the provider's id for it>`, whichever connection reaches it --
// what an adapter may remember of the mailbox is kept by it; null for a call before the mailbox is known, a sign-in's),
// its access token, and its turn among the calls asked of the same mailbox at once (a provider allows only so many:
// every request an adapter makes waits for one).
export interface MailboxCall {
  mailbox: string | null;
  accessToken: string;
  turn<T>(request: () => Promise<T>): Promise<T>;
}

// Where a folder a person granted stands now. A person may move a folder after it was granted -- into the mailbox's junk
// or its trash, where no employee is ever let read (deleting a folder in Outlook moves it into the trash, its messages
// with it) -- or delete it for good. Only a folder still where it may be read is read.
//   readable  -- not inside the junk or the trash
//   set_aside -- inside the junk or the trash (or it is one of them)
//   gone      -- the mailbox has no such folder now
//   unknown   -- where it is cannot be told (its way up the mailbox's folders cannot be followed): not read either
export type FolderStanding = "readable" | "set_aside" | "gone" | "unknown";

export interface MailFolder {
  id: string;
  // Its name (a folder inside another: its path, "Inbox/Customers").
  name: string;
  kind: MailFolderKind;
}

export interface MailFolders {
  folders: MailFolder[];
  // The mailbox holds more than were listed.
  truncated: boolean;
}

export interface MailAddress {
  name: string | null;
  address: string;
}

// A message as a listing names it.
export interface MailSummary {
  // The provider's id for it -- an immutable one (Graph), Gmail's own.
  id: string;
  // Where it is now: its folder (Graph), its labels (Gmail).
  folderIds: string[];
  // In what the provider set aside as junk, or threw away (Gmail says so by label; a Graph folder is never granted).
  setAside: boolean;
  from: MailAddress | null;
  to: MailAddress[];
  subject: string;
  receivedAt: string | null;
  // A short preview of its text, as the provider gave one.
  preview: string;
  // Null: the listing does not say.
  hasAttachments: boolean | null;
  // Its Message-ID header (what a reply names).
  internetMessageId: string | null;
}

export interface MailPage {
  messages: MailSummary[];
  // The provider's own way to the next page (null: this is the last) -- Orbit Web's cursor carries it, signed.
  next: string | null;
}

export interface MailAttachmentInfo {
  // Graph's id for it; Gmail's part id (an attachment's own id changes from one read to the next).
  id: string;
  name: string;
  contentType: string;
  // Bytes, as the provider says.
  size: number;
  inline: boolean;
  // Only a file attached to the message is read (an attached item or a link is named, never opened).
  file: boolean;
}

export interface MailMessage extends MailSummary {
  cc: MailAddress[];
  replyTo: MailAddress[];
  // Its text, as the provider gave it: plain, or HTML that Orbit Web reads as text. `truncated`: longer than was read.
  body: { kind: "text" | "html"; content: string; truncated: boolean };
  attachments: MailAttachmentInfo[];
  // The thread it belongs to (what a reply joins), as the provider names it.
  threadId: string | null;
}

export interface MailAttachmentContent {
  name: string;
  contentType: string;
  bytes: Buffer;
}

// A search, as Orbit Web asks one -- never the provider's own syntax: words (letters, digits and a few marks only), a
// sender's address, and received on or after one day and before another (YYYY-MM-DD).
export interface MailQuery {
  text: string | null;
  from: string | null;
  after: string | null;
  before: string | null;
}

export interface EmailProvider {
  readonly kind: EmailProviderKind;
  // The address a person signs in at: the authorization code flow, with the PKCE challenge (S256) and the state Orbit
  // Web made, asking to read mail -- and to send it when `send`.
  authorizationUrl(o: { state: string; codeChallenge: string; redirectUri: string; send: boolean; loginHint: string | null }): string;
  // The code the provider sent back, exchanged for the sign-in's tokens with the PKCE verifier.
  exchangeCode(o: { code: string; state: string; verifier: string; redirectUri: string }): Promise<EmailTokens>;
  // A new access token for a sign-in, by its refresh token.
  refresh(refreshToken: string): Promise<EmailTokens>;
  // The scopes a sign-in asks for: reading -- and sending when `send`. What a token answer that names none granted
  // (OAuth 2.0: an answer without a scope granted what was asked).
  scopesFor(send: boolean): string[];
  // Whose mailbox the access token reaches.
  identity(accessToken: string): Promise<EmailIdentity>;
  // Ends the sign-in at the provider, where the provider has a way to (null: it has none -- Microsoft revokes no single
  // sign-in; a person removes Orbit Web from their account's apps).
  readonly revoke: ((refreshToken: string) => Promise<void>) | null;
  // What the scopes a sign-in granted allow.
  canRead(scopes: readonly string[]): boolean;
  canSend(scopes: readonly string[]): boolean;
  // How many requests of one mailbox Orbit Web makes at once: fewer than the provider allows.
  readonly concurrency: number;

  // The mailbox's folders (Microsoft) or labels (Gmail): those a person may choose from, each with what it is.
  folders(call: MailboxCall): Promise<MailFolders>;
  // Where one of them stands now: asked before a folder is read, every time (it may have been moved since).
  standing(call: MailboxCall, folderId: string): Promise<FolderStanding>;
  // One page of a folder's messages, newest first; `page` is what `next` gave, or null for the first.
  list(call: MailboxCall, folderId: string, page: string | null, limit: number): Promise<MailPage>;
  // The messages of a folder a query matches.
  search(call: MailboxCall, folderId: string, query: MailQuery, page: string | null, limit: number): Promise<MailPage>;
  // One message whole, its text read up to `maxChars` (null: the mailbox holds no such message, or no longer).
  message(call: MailboxCall, messageId: string, maxChars: number): Promise<MailMessage | null>;
  // One file attached to a message, never more than `maxBytes` -- refused before anything is read when the provider
  // says it is larger (null: no such message or attachment).
  attachment(call: MailboxCall, messageId: string, attachmentId: string, maxBytes: number): Promise<MailAttachmentContent | null>;
}

// The providers this installation registered Orbit Web with: null for one it did not.
export interface EmailProviderRegistry {
  get(kind: EmailProviderKind): EmailProvider | null;
  // Where a provider sends a person back (null: no public origin, so no mailbox can be connected).
  readonly redirectUri: string | null;
}
