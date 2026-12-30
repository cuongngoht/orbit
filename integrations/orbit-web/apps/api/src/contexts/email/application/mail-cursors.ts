// A PAGE TO COME, AS AN EMPLOYEE HOLDS ONE (0.8.2): the provider's own way to a listing's next page (a Graph link, a
// Gmail token), signed by Orbit Web together with what it pages (shared/application/page-cursors.ts) -- the account, the
// employee, the mailbox, the folder and the search -- so a cursor leads only to the next page of the listing it came from,
// and nothing an employee writes is ever followed as a provider's link (each adapter holds a way to a page to its
// provider's own rules besides).
import { Injectable } from "@nestjs/common";
import { PageCursors } from "../../shared/application/page-cursors.js";

export { CURSOR_LENGTH } from "../../shared/application/page-cursors.js";

// What a cursor pages: it is good for this alone.
export interface CursorScope {
  orbitId: string;
  employeeId: string;
  connectionId: string;
  folderId: string;
  // "list", or the digest of a search's terms.
  search: string;
}

const partsOf = (s: CursorScope): string[] => [s.orbitId, s.employeeId, s.connectionId, s.folderId, s.search];

@Injectable()
export class MailCursors {
  private readonly cursors = new PageCursors();

  make(scope: CursorScope, next: string): string {
    return this.cursors.make(partsOf(scope), next);
  }

  // The provider's way to the next page a cursor holds, when this process made it for this very listing -- else null.
  open(scope: CursorScope, cursor: string): string | null {
    return this.cursors.open(partsOf(scope), cursor);
  }
}
