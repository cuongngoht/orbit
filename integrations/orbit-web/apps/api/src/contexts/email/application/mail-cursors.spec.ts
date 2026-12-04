// A PAGE TO COME, AS AN EMPLOYEE HOLDS ONE (0.8.2): a cursor carries the provider's way to the next page, signed with
// what it pages, so it leads only to the next page of the listing it came from -- not another account's, employee's,
// mailbox's, folder's or search's -- and nothing written in its place, changed in it or made by another process (a
// restart) is followed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CURSOR_LENGTH, MailCursors, type CursorScope } from "./mail-cursors.js";

const SCOPE: CursorScope = { orbitId: "acc-1", employeeId: "emp-1", connectionId: "con-1", folderId: "AAMkAGInbox=", search: "list" };
const NEXT = "https://graph.microsoft.com/v1.0/me/mailFolders/AAMkAGInbox=/messages?$select=id,subject&$top=25&$skip=25";

// The same cursor with its last character changed.
const flipLast = (s: string): string => `${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}`;

test("a cursor gives back the provider's way to the next page, for the listing it was made for alone", () => {
  const cursors = new MailCursors();
  const cursor = cursors.make(SCOPE, NEXT);
  assert.match(cursor, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  assert.equal(cursors.open(SCOPE, cursor), NEXT);
  assert.equal(cursors.open({ ...SCOPE }, cursor), NEXT, "the same listing, asked again");
  for (const other of [{ orbitId: "acc-2" }, { employeeId: "emp-2" }, { connectionId: "con-2" }, { folderId: "AAMkAGSent=" }, { search: "a-search-digest" }]) {
    assert.equal(cursors.open({ ...SCOPE, ...other }, cursor), null, `another listing: ${JSON.stringify(other)}`);
  }
  // A Gmail page token, and one that would look like a field boundary if the signature ran fields together.
  const token = "09876543210123456789";
  assert.equal(cursors.open({ ...SCOPE, search: "list" }, cursors.make({ ...SCOPE, search: "list" }, token)), token);
  const joined = cursors.make({ ...SCOPE, folderId: "INBOX", search: "list" }, token);
  assert.equal(cursors.open({ ...SCOPE, folderId: "INBO", search: "Xlist" }, joined), null);
});

test("nothing changed in a cursor, written in its place, or made by another process is followed", () => {
  const cursors = new MailCursors();
  const cursor = cursors.make(SCOPE, NEXT);
  const [body = "", mac = ""] = cursor.split(".");
  assert.equal(cursors.open(SCOPE, `${flipLast(body)}.${mac}`), null, "its page changed");
  assert.equal(cursors.open(SCOPE, `${body}.${flipLast(mac)}`), null, "its signature changed");
  const elsewhere = Buffer.from("https://evil.example/collect").toString("base64url");
  assert.equal(cursors.open(SCOPE, `${elsewhere}.${mac}`), null, "another page under its signature");
  for (const bad of ["", ".", "abc", `${body}.`, `.${mac}`, `${body}.${mac}.x`, `${body}!.${mac}`, `${body}.${mac}=`, "x".repeat(CURSOR_LENGTH + 1)]) {
    assert.equal(cursors.open(SCOPE, bad), null, bad.slice(0, 40));
  }
  assert.equal(new MailCursors().open(SCOPE, cursor), null, "Orbit Web restarted: its key is a new one");
});

test("the longest way to a next page a provider is let give still makes a cursor an employee may hand back", () => {
  const cursors = new MailCursors();
  const cursor = cursors.make(SCOPE, `https://graph.microsoft.com/v1.0/me/messages?$skiptoken=${"t".repeat(4096 - 60)}`);
  assert.ok(cursor.length <= CURSOR_LENGTH, `${cursor.length}`);
  assert.notEqual(cursors.open(SCOPE, cursor), null);
});
