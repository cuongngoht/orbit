// ONE WAY INTO A MAILBOX (0.8.2): every read of a connection's mailbox -- a person's look at its folders, an employee's
// tools -- asks for the connection's token (EmailAccess), takes its turns among every other read of that mailbox
// (MailboxTurns: the provider's own limit on requests at once to one mailbox, which every connection of it, every
// employee and every sync share), and says what it learnt. A token held from before may be refused while the sign-in
// still works (revoked early, a session the provider ended): it is renewed once and the read asked again; a sign-in whose
// token was refused even then is one the provider no longer honours, and is lost -- a person signs in again. Any other
// trouble is the caller's to say: it is the provider's answer to this read, not news about the sign-in.
import { Inject, Injectable } from "@nestjs/common";
import { EmailAccess, type MailboxAccess } from "./email-access.js";
import { EmailProviderError, type EmailProvider, type MailboxCall } from "./email-provider.port.js";
import { MailboxTurns } from "./mailbox-turns.js";

export type MailboxRead<T> = (provider: EmailProvider, call: MailboxCall) => Promise<T>;

const refusedSignIn = (err: unknown): boolean => err instanceof EmailProviderError && err.problem === "auth";

@Injectable()
export class MailboxReader {
  constructor(
    @Inject(EmailAccess) private readonly access: EmailAccess,
    @Inject(MailboxTurns) private readonly turns: MailboxTurns,
  ) {}

  async read<T>(orbitId: string, connectionId: string, read: MailboxRead<T>): Promise<T> {
    // A connection that does not work, or whose renewal the provider refused (it is lost then), is refused here.
    const held = await this.access.token(orbitId, connectionId);
    try {
      return await this.asked(held, read);
    } catch (err) {
      if (!refusedSignIn(err)) throw err;
    }
    // The read refused the token held: renewed once (a sign-in the provider no longer honours fails here already, and is
    // lost), and asked again.
    const renewed = await this.access.token(orbitId, connectionId, { fresh: true });
    try {
      return await this.asked(renewed, read);
    } catch (err) {
      if (refusedSignIn(err)) await this.access.failed(orbitId, renewed, err as EmailProviderError);
      throw err;
    }
  }

  // One read, in the mailbox's turns: the mailbox is the provider's (`<provider>:<its id there>`), whichever connection
  // of whichever account reaches it.
  private asked<T>(access: MailboxAccess, read: MailboxRead<T>): Promise<T> {
    return read(access.provider, this.turns.call(`${access.provider.kind}:${access.connection.subject}`, access.provider.concurrency, access.accessToken));
  }
}
