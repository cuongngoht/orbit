// AN EMPLOYEE'S OWN ACCESS SETTINGS, as a person changes them (0.8.2): its rules -- restrictions or authorized
// exceptions, each resource named once -- its mailbox grants and its grants of Teams conversations; nothing else (no
// credential, no host, no field nobody declared, no ceiling: that is the company's).
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUpdateDepartmentAccess, checkUpdateEmployeeAccess } from "./employee-access.js";

const REPO = "0b5e2a7c-4d1f-4b8e-9c3a-6f7d8e9a0b1c";
const KB = "4f1e9a2b-7c3d-4e5f-8a9b-0c1d2e3f4a5b";

test("an employee's rules: a mode per resource, branches for a repository, the version read when one was", () => {
  const body = { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", branches: ["main", "release/*"], version: 2 }, { kind: "mcp_server", resourceId: KB, mode: "INHERIT" }] };
  assert.deepEqual(checkUpdateEmployeeAccess(body), { ok: true, value: { rules: [body.rules[0], { ...body.rules[1], branches: [] }], mailboxes: [], conversations: [] } });
});

test("anything else is refused: a ceiling, a mode a kind has not, branches off a repository, a resource twice, a token", () => {
  const bad = [
    {},
    { rules: [] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", ceiling: "READ_WRITE" }] },
    { rules: [{ kind: "mcp_server", resourceId: KB, mode: "READ_WRITE" }] },
    { rules: [{ kind: "mailbox", resourceId: KB, mode: "READ_WRITE" }] },
    { rules: [{ kind: "mcp_server", resourceId: KB, mode: "READ_ONLY", branches: ["main"] }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY" }, { kind: "repository", resourceId: REPO, mode: "NO_ACCESS" }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", branches: ["../main"] }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", branches: ["-x"] }] },
    { rules: [{ kind: "repository", resourceId: "owner/repo", mode: "READ_ONLY" }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", token: "ghp_x" }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY", version: -1 }] },
    { rules: [{ kind: "repository", resourceId: REPO, mode: "READ_ONLY" }], connectors: [] },
  ];
  for (const b of bad) assert.equal(checkUpdateEmployeeAccess(b).ok, false, JSON.stringify(b));
});

test("an employee's mailboxes: a change may name mailboxes alone, or beside its rules", () => {
  const mailbox = { connectionId: KB, enabled: true, folders: ["AAMkAGI2-inbox="], attachments: true };
  const want = { connectionId: KB, enabled: true, folders: ["AAMkAGI2-inbox="], attachments: true, reply: false, send: false, recipients: [], expiresInDays: null };
  assert.deepEqual(checkUpdateEmployeeAccess({ mailboxes: [mailbox] }), { ok: true, value: { rules: [], mailboxes: [want], conversations: [] } });
  const all = checkUpdateEmployeeAccess({ rules: [{ kind: "mailbox", resourceId: KB, mode: "NO_ACCESS" }], mailboxes: [mailbox] });
  assert.ok(all.ok && all.value.mailboxes.length === 1 && all.value.rules.length === 1, JSON.stringify(all));
  assert.match(JSON.stringify(checkUpdateEmployeeAccess({})), /name the rules, the mailboxes or the conversations to change/);
  for (const b of [{ mailboxes: [] }, { mailboxes: [{ ...mailbox, connectionId: "inbox" }] }, { mailboxes: [mailbox, { ...mailbox }] }]) assert.equal(checkUpdateEmployeeAccess(b).ok, false, JSON.stringify(b));
});

test("the Teams conversations of an employee or a department: alone, or beside the rest", () => {
  const change = { connectionId: KB, enabled: true, conversations: ["teams:chat:7c1d0f7e-0000-4000-8000-00000000000a:19:sales@thread.v2"], propose: true };
  const want = { ...change, expiresInDays: null };
  for (const check of [checkUpdateEmployeeAccess, checkUpdateDepartmentAccess]) {
    assert.deepEqual(check({ conversations: [change] }), { ok: true, value: { rules: [], mailboxes: [], conversations: [want] } });
    for (const b of [{ conversations: [] }, { conversations: [{ ...change, conversations: ["Sales"] }] }, { conversations: [change, change] }]) assert.equal(check(b).ok, false, JSON.stringify(b));
  }
  assert.equal(checkUpdateEmployeeAccess({ rules: [{ kind: "teams_account", resourceId: KB, mode: "NO_ACCESS" }] }).ok, true);
  assert.equal(checkUpdateDepartmentAccess({ rules: [{ kind: "teams_account", resourceId: KB, mode: "NO_ACCESS" }] }).ok, false, "what a department reads there is its grant's to say");
});

test("a department's access: rules a department may set (never a mailbox rule: its mailbox grant says what it reads)", () => {
  assert.equal(checkUpdateDepartmentAccess({ rules: [{ kind: "repository", resourceId: REPO, mode: "READ_WRITE", branches: ["feature/**"] }] }).ok, true);
  assert.equal(checkUpdateDepartmentAccess({ rules: [{ kind: "mcp_server", resourceId: KB, mode: "READ_ONLY" }] }).ok, true);
  assert.equal(checkUpdateDepartmentAccess({ rules: [{ kind: "mailbox", resourceId: KB, mode: "NO_ACCESS" }] }).ok, false);
  assert.equal(checkUpdateDepartmentAccess({ mailboxes: [{ connectionId: KB, enabled: false, folders: [] }] }).ok, true);
});
