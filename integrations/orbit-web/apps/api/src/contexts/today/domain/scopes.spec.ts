import assert from "node:assert/strict";
import { test } from "node:test";
import { isTeamsId, SCOPE_KEY, TODAY_SOURCE_KINDS } from "@orbit-web/contracts";
import {
  azureIdentity,
  azureProjectScope,
  azureRepositoryScope,
  githubIdentity,
  githubRepositoryScope,
  githubUserOf,
  isScopeOf,
  microsoftUserOf,
  objectKeyOf,
  objectNumberOf,
  reasonOf,
  sourceTitle,
  sourceUrl,
  streamOfObject,
  teamsChannelOf,
  teamsChannelScope,
  teamsChatKey,
  teamsChatsScope,
  teamsConversationOf,
  teamsConversationUrl,
  teamsMessageUrl,
  teamsResourceOf,
  teamsThreadKey,
} from "./scopes.js";

const ORG = "0a6f6f8e-5a0f-4c3b-8f43-1c1a7c1f7a10";
const ID = "6f1a7a52-3f5b-4a2e-9d0c-2b8a4f0c1d11";
const CHANNEL = "19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2";

test("a scope's key is what the contract takes, and says its own kind", () => {
  const keys = {
    github_repository: githubRepositoryScope(42),
    azure_project: azureProjectScope(ORG, ID),
    azure_repository: azureRepositoryScope(ORG, ID),
    teams_channel: teamsChannelScope(ORG, ID, CHANNEL),
    teams_chats: teamsChatsScope(ORG, ID),
  } as const;
  for (const [kind, key] of Object.entries(keys)) {
    // The chats of an account come with it: nobody chooses them by a key.
    assert.equal(SCOPE_KEY.test(key), kind !== "teams_chats", key);
    for (const other of TODAY_SOURCE_KINDS) assert.equal(isScopeOf(other, key), other === kind, `${key} as ${other}`);
  }
});

test("one person at two tenants is two identities, and no name is in either", () => {
  assert.notEqual(azureIdentity(ORG, ID), azureIdentity(ID, ID));
  assert.equal(githubIdentity(583231), "github.com:583231");
});

test("a source's page is built from its names, each in its own place", () => {
  assert.equal(sourceUrl({ kind: "github_repository", organization: "acme", project: null, name: "app", scopeKey: githubRepositoryScope(42) }), "https://github.com/acme/app");
  assert.equal(sourceUrl({ kind: "azure_project", organization: "fabrikam", project: null, name: "HR portal", scopeKey: azureProjectScope(ORG, ID) }), "https://dev.azure.com/fabrikam/HR%20portal");
  assert.equal(sourceUrl({ kind: "azure_repository", organization: "fabrikam", project: "HR portal", name: "a/../b?x#y", scopeKey: azureRepositoryScope(ORG, ID) }), "https://dev.azure.com/fabrikam/HR%20portal/_git/a%2F..%2Fb%3Fx%23y");
  assert.equal(sourceTitle({ kind: "azure_repository", organization: "fabrikam", project: "HR portal", name: "web" }), "fabrikam/HR portal/web");
  assert.equal(sourceTitle({ kind: "azure_project", organization: "fabrikam", project: null, name: "HR portal" }), "fabrikam/HR portal");
});

test("an object is known by its number inside the scope that number is unique in", () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const project = "22222222-2222-4222-8222-222222222222";
  const repo = "33333333-3333-4333-8333-333333333333";
  // GitHub counts issues and pull requests together, each repository its own.
  assert.equal(objectKeyOf("issue", githubRepositoryScope(41), 7), "github:issue:41:7");
  assert.equal(objectKeyOf("pull_request", githubRepositoryScope(42), 7), "github:pull:42:7");
  assert.equal(objectKeyOf("pull_request", azureRepositoryScope(org, repo), 7), `azure:pull:${org}:${repo}:7`);
  // A work item keeps its number when it moves to another project: its key names none.
  assert.equal(objectKeyOf("work_item", azureProjectScope(org, project), 7), `azure:work_item:${org}:7`);
  assert.equal(objectNumberOf(`azure:work_item:${org}:7`), 7);
  assert.equal(githubUserOf(githubIdentity(99)), 99);
});

test("what an object is read among is said by its key: a pull request is never read as an issue of its repository", () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const [project, repo] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  const channel = { tenant: org, teamId: project, channelId: "19:abc@thread.tacv2" };
  const keys = [objectKeyOf("issue", githubRepositoryScope(41), 7), objectKeyOf("pull_request", githubRepositoryScope(41), 8), objectKeyOf("work_item", azureProjectScope(org, project), 7), objectKeyOf("pull_request", azureRepositoryScope(org, repo), 7), teamsChatKey(org, "19:abc@thread.v2"), teamsThreadKey(channel, "1700000000000")];
  assert.deepEqual(keys.map(streamOfObject), ["issues", "reviews", "work_items", "reviews", "messages", "messages"]);
  for (const other of ["", "github", "github:repo:41", "github:constructor:41:7"]) assert.throws(() => streamOfObject(other), /not the key/);
});

test("a conversation is read back from its key whatever its ids hold, and its address is built from them", () => {
  const chat = "19:8b081ef6-4792-4def-b2c9-c363a1bf41d5_877192bd-9183-47d3-a74c-8aa0426716cf@unq.gbl.spaces";
  const inChat = teamsConversationOf(teamsChatKey(ORG, chat));
  assert.deepEqual(inChat, { chat, tenant: ORG });
  const channel = teamsChannelOf(teamsChannelScope(ORG, ID, CHANNEL));
  assert.deepEqual(channel, { tenant: ORG, teamId: ID, channelId: CHANNEL });
  assert.ok(channel !== null);
  const thread = teamsConversationOf(teamsThreadKey(channel, "1616990032035"));
  assert.deepEqual(thread, { chat: null, channel, root: "1616990032035" });
  assert.ok(inChat !== null && thread !== null);
  assert.equal(teamsConversationUrl(inChat), `https://teams.microsoft.com/l/chat/${encodeURIComponent(chat)}/0?tenantId=${ORG}`);
  assert.equal(teamsConversationUrl(thread), `https://teams.microsoft.com/l/message/${encodeURIComponent(CHANNEL)}/1616990032035?tenantId=${ORG}&groupId=${ID}&parentMessageId=1616990032035`);
  assert.equal(teamsMessageUrl(inChat, "1616990032035"), `https://teams.microsoft.com/l/message/${encodeURIComponent(chat)}/1616990032035?tenantId=${ORG}&context=%7B%22contextType%22%3A%22chat%22%7D`);
  assert.equal(sourceUrl({ kind: "teams_channel", organization: "Design", project: null, name: "Tuần này/next", scopeKey: teamsChannelScope(ORG, ID, CHANNEL) }), `https://teams.microsoft.com/l/channel/${encodeURIComponent(CHANNEL)}/Tu%E1%BA%A7n%20n%C3%A0y%2Fnext?groupId=${ID}&tenantId=${ORG}`);
  assert.equal(sourceTitle({ kind: "teams_channel", organization: "Design", project: null, name: "General" }), "Design/General");
  assert.equal(sourceTitle({ kind: "teams_chats", organization: "ann@contoso.com", project: null, name: "Chats" }), "Chats · ann@contoso.com");
  for (const other of [`teams:chat:${ORG}`, `teams:chat:${ORG}:a/b`, `teams:thread:${ORG}:${ID}:${CHANNEL}`, "github:issue:41:7", `teams:thread:${ORG}:${ID}:${CHANNEL}:12x`]) assert.equal(teamsConversationOf(other), null, other);
  for (const id of ["../messages", "a/b", "a?b", "a#b", "a%2fb", "", " a", "a b", "x".repeat(151), 7, null]) assert.equal(isTeamsId(id), false, String(id));
});

test("what Microsoft calls everything written in a place is made of the place's own ids", () => {
  assert.equal(teamsResourceOf(teamsChatsScope(ORG, ID)), `/users/${ID}/chats/getAllMessages`);
  assert.equal(teamsResourceOf(teamsChannelScope(ORG, ID, CHANNEL)), `/teams/${ID}/channels/${CHANNEL}/messages`);
  assert.throws(() => teamsResourceOf(githubRepositoryScope(1)));
});

test("why it is theirs is said by where it was written, and an identity at Microsoft names its person", () => {
  assert.equal(reasonOf("teams_chats", "messages"), "messaged");
  assert.equal(reasonOf("teams_channel", "messages"), "mentioned");
  assert.equal(reasonOf("azure_repository", "reviews"), "review_requested");
  assert.deepEqual(microsoftUserOf(`microsoft:${ORG}:${ID}`), { tenant: ORG, objectId: ID });
  assert.throws(() => microsoftUserOf(githubIdentity(7)));
});
