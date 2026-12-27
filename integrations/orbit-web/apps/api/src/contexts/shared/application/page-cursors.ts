// A PAGE TO COME, AS SOMEBODY OUTSIDE HOLDS ONE: a provider's own way to a listing's next page (a link, a token), signed by
// Orbit Web together with what it pages, so a cursor leads only to the next page of the listing it came from, and nothing
// anybody hands in is ever followed as a provider's link. Signed with a key this process made: after a restart a cursor is
// refused, and the listing starts over.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// A provider's way to a next page is at most 4 KiB: a cursor, with its signature, is at most this.
export const CURSOR_LENGTH = 6_000;
const MAC = /^[A-Za-z0-9_-]{43}$/;
const BODY = /^[A-Za-z0-9_-]+$/;

export class PageCursors {
  private readonly key = randomBytes(32);

  // `scope`: everything that says which listing it is of, and whose.
  make(scope: readonly string[], next: string): string {
    const body = Buffer.from(next, "utf8").toString("base64url");
    return `${body}.${this.mac(scope, body)}`;
  }

  // The provider's way to the next page a cursor holds, when this process made it for this very listing -- else null.
  open(scope: readonly string[], cursor: string): string | null {
    if (cursor.length > CURSOR_LENGTH) return null;
    const dot = cursor.indexOf(".");
    const [body, mac] = [cursor.slice(0, dot), cursor.slice(dot + 1)];
    if (dot < 1 || !BODY.test(body) || !MAC.test(mac)) return null;
    const expected = Buffer.from(this.mac(scope, body), "utf8");
    const given = Buffer.from(mac, "utf8");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return Buffer.from(body, "base64url").toString("utf8");
  }

  private mac(scope: readonly string[], body: string): string {
    return createHmac("sha256", this.key).update(JSON.stringify([...scope, body])).digest("base64url");
  }
}
