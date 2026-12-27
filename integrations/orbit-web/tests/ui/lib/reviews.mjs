// CODE THAT IS REVIEWED, in the UI tests (0.9.0, F7): a pull request whose commits are in a real git repository, where Orbit Web
// fetches them, and the people who prepare a draft of its review. What they are given names no pull request in what they are
// told: a flow says what they make of a change by a word of the change itself.
import assert from "node:assert/strict";

// A repository's code, and the pull requests of it: each a branch of its own, made from where its code began.
export function codeOf(ctx, name, files, branch = "main") {
  const git = ctx.git(name);
  const first = git.commit(branch, files, "The code as it was");
  let n = 0;
  return {
    pull(repository, title, now, o) {
      const from = `change/${(n += 1)}`;
      const head = git.commit(from, now, title, first);
      return Object.assign(ctx.github.work.pullRequest(repository, title, { ...o, head, base: branch }), { from });
    },
    // One more commit of it.
    push: (t, now, message = "One more thing") => ctx.github.work.push(t, git.commit(t.from, now, message)),
  };
}

// The people of an organization who prepare drafts. `knows(word, { draft, waits, runs })`: of a change that holds the word
// they hand in `draft` (what they are given may be read in it: a function of the change), after `waits`, having run `runs`.
export function reviewersOf(org) {
  const known = [];
  org.on((prompt) => prompt.includes("how-to-review.md"), async (t) => {
    const change = (await t.call("read_file", { path: "/input/change-01.diff" })).text;
    const mind = known.find((k) => change.includes(k.word));
    assert.ok(mind !== undefined, `somebody knows what to say of this change:\n${change}`);
    await mind.waits?.();
    for (const command of mind.runs ?? []) await t.call("shell", { command });
    await t.call("write_file", { path: "/output/review.json", content: JSON.stringify(mind.draft) });
    const answer = await t.call("submit_handoff", { summary: "The draft of the review." });
    assert.ok(!answer.isError, `the draft is taken: ${answer.text}`);
  });
  return { knows: (word, mind) => void known.unshift({ word, ...mind }) };
}

// A line of a file, by its text: what a finding names.
export const lineOf = (text, words) => {
  const at = text.split("\n").findIndex((l) => l.includes(words));
  assert.ok(at >= 0, `the file has a line with "${words}"`);
  return at + 1;
};
