// What a person asks for in their own words: taken as they wrote it, whatever they wrote it in, and nothing else with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraftResponsibility, checkSayMore, checkSettleDraftQuestion, RESPONSIBILITY_DRAFT_LIMITS } from "./responsibility-drafts.js";

const ID = "3f0b6a52-6f3e-4b51-9d0c-2f6d0a8a1c11";

test("words are taken as they were written: only the ends of their lines are made one", () => {
  const words = "Mỗi ngày từ 8 giờ sáng đến 5 giờ chiều, cứ 30 phút kiểm tra các bug được giao cho tôi.\r\nKhông được tự push code. 日本語 🙂";
  assert.deepEqual(checkDraftResponsibility({ words: `  ${words}\n` }), { ok: true, value: { words: words.replace("\r\n", "\n"), repositories: [], responsibilityId: null } });
  const apart = "Ngu\u031bo\u031b\u0300i dùng";
  assert.deepEqual(checkSayMore({ words: apart }), { ok: true, value: { words: apart, repositories: null } }, "its letters as well, however they were put together");
});

test("what is not words, or says more than a request may, is refused", () => {
  const long = "x".repeat(RESPONSIBILITY_DRAFT_LIMITS.wordsLength);
  assert.ok(checkDraftResponsibility({ words: long, repositories: [ID, ID], responsibilityId: ID }).ok);
  for (const body of [null, "words", {}, { words: " \n " }, { words: `${long}x` }, { words: "a\u0000b" }, { words: "x", repositories: ["tools"] }, { words: "x", responsibilityId: "1" }, { words: "x", enable: true }, { words: "x", state: "enabled" }]) assert.ok(!checkDraftResponsibility(body).ok, JSON.stringify(body));
  for (const body of [{}, { words: "x", responsibilityId: ID }, { words: "x", repositories: "all" }]) assert.ok(!checkSayMore(body).ok, JSON.stringify(body));
});

test("an answer names its question, and what is meant or that it is left out", () => {
  assert.deepEqual(checkSettleDraftQuestion({ key: "sources:logistics", choice: null }), { ok: true, value: { key: "sources:logistics", choice: null } });
  for (const body of [null, { key: "sources:logistics" }, { key: "", choice: null }, { key: "k", choice: "" }, { key: "k", choice: 1 }, { key: "k", choice: null, document: {} }]) assert.ok(!checkSettleDraftQuestion(body).ok, JSON.stringify(body));
});
