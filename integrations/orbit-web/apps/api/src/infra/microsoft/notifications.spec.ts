import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeIn, readNotifications } from "./notifications.js";

const TEAM = "0f3c6a1e-55a0-4c0e-9a30-0c6b1f7d2a11";

describe("what Microsoft Graph says of Teams", () => {
  it("names a chat, or a thread by the message that began it", () => {
    assert.deepEqual(placeIn("chats('19:8ea0e38b-efb3@unq.gbl.spaces')/messages('1616964509832')"), { chatId: "19:8ea0e38b-efb3@unq.gbl.spaces" });
    assert.deepEqual(placeIn(`teams('${TEAM.toUpperCase()}')/channels('19:abc@thread.tacv2')/messages('1616963377068')`), { chatId: null, teamId: TEAM, channelId: "19:abc@thread.tacv2", rootId: "1616963377068" });
    assert.deepEqual(placeIn(`teams('${TEAM}')/channels('19:abc@thread.tacv2')/messages('1616963377068')/replies('1616999999999')`), { chatId: null, teamId: TEAM, channelId: "19:abc@thread.tacv2", rootId: "1616963377068" });
    assert.deepEqual(placeIn("/chats/19%3Aabc%40thread.v2/messages/1616964509832"), { chatId: "19:abc@thread.v2" });
  });

  it("names nothing when it is not one of those", () => {
    for (const other of [null, 7, "", "users('x')/messages('1')", "chats('../../me')/messages('1')", "chats/%E0%A4%A/messages/1", `teams('${TEAM}')/channels('19:abc@thread.tacv2')`, `teams('x')/channels('19:a@thread.tacv2')/messages('1')`, `chats('${"a".repeat(2100)}')`]) {
      assert.equal(placeIn(other), null, String(other).slice(0, 80));
    }
  });

  it("is read for where something happened, and nothing more", () => {
    const written = { subscriptionId: "s", clientState: "secret", changeType: "created", resource: "chats('19:abc@thread.v2')/messages('1')", resourceData: { id: "1", body: { content: "words" } }, tenantId: TEAM };
    assert.deepEqual(readNotifications({ value: [written] }), [{ secret: "secret", about: null, place: { chatId: "19:abc@thread.v2" } }]);
  });

  it("says what became of the subscription", () => {
    const about = (lifecycleEvent: string): unknown => readNotifications({ value: [{ lifecycleEvent, clientState: "s", resource: "users/x/chats/getAllMessages" }] })?.[0]?.about;
    assert.deepEqual(["reauthorizationRequired", "subscriptionRemoved", "missed", "somethingNew"].map(about), ["renew", "gone", "missed", "missed"]);
  });

  it("is refused when it is not what Microsoft Graph sends", () => {
    for (const other of [undefined, null, [], {}, { value: [] }, { value: "x" }, { value: [1] }, { value: Array.from({ length: 1001 }, () => ({})) }]) assert.equal(readNotifications(other), null);
  });
});
