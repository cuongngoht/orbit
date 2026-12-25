// A PAGE TO COME, AS AN EMPLOYEE HOLDS ONE (0.8.2): the provider's own way to a listing's next page (a Graph link, a
// Gmail token), signed by Orbit Web together with what it pages -- the account, the employee, the mailbox, the folder and
// the search -- so a cursor leads only to the next page of the listing it came from, and nothing an employee writes is
// ever followed as a provider's link (each adapter holds a way to a page to its provider's own rules besides). Signed
// with a key this process made: after a restart a cursor is refused, and the listing starts over.
import { Injectable } from "@nestjs/common";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// What a cursor pages: it is good for this alone.
export interface CursorScope {
  orbitId: string;
  employeeId: string;
  connectionId: string;
  folderId: string;
  // "list", or the digest of a search's terms.
  search: string;
}

// A provider's way to a next page is at most 4 KiB (MAIL_BOUNDS.next): a cursor, with its signature, is at most this.
export const CURSOR_LENGTH = 6_000;
const MAC = /^[A-Za-z0-9_-]{43}$/;
const BODY = /^[A-Za-z0-9_-]+$/;

@Injectable()
export class MailCursors {
  private readonly key = randomBytes(32);

  make(scope: CursorScope, next: string): string {
    const body = Buffer.from(next, "utf8").toString("base64url");
    return `${body}.${this.mac(scope, body)}`;
  }

  // The provider's way to the next page a cursor holds, when this process made it for this very listing -- else null.
  open(scope: CursorScope, cursor: string): string | null {
    if (cursor.length > CURSOR_LENGTH) return null;
    const dot = cursor.indexOf(".");
    const [body, mac] = [cursor.slice(0, dot), cursor.slice(dot + 1)];
    if (dot < 1 || !BODY.test(body) || !MAC.test(mac)) return null;
    const expected = Buffer.from(this.mac(scope, body), "utf8");
    const given = Buffer.from(mac, "utf8");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return Buffer.from(body, "base64url").toString("utf8");
  }

  private mac(scope: CursorScope, body: string): string {
    return createHmac("sha256", this.key).update(JSON.stringify([scope.orbitId, scope.employeeId, scope.connectionId, scope.folderId, scope.search, body])).digest("base64url");
  }
}
