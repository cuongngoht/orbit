// WORDS THAT CLOSE A TICKET (pure; 0.9.1, ADR 0069). GitHub and Azure DevOps read what a pull request and its commits say: once
// it is merged, "Fixes #12" closes issue 12, and "Resolved: #12" sets the state of work item 12. Nobody decided on that, and
// no approval of the pull request says so. So what an employee began by themselves names the ticket it is about, and closes it
// with no word: that is somebody's to decide, where the ticket is kept -- or a call of its own, which is decided on as one.
import type { AccessConnector } from "@orbit-web/contracts";

const TICKET = String.raw`(?:(?:[\w.-]+/[\w.-]+)?#|GH-|AB#|https?://\S+?/(?:issues|pull|_workitems/edit)/)\d+`;
const CLOSES = new RegExp(String.raw`\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\b[\s:]*${TICKET}`, "i");
// At Azure DevOps the name of any state does, before a colon: a project names its states as it likes. So whatever is said so
// of a work item is one, but for what plainly says only which it is.
const STATE = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])(\p{L}[\p{L}\p{N} -]{0,40}):\s*(?:AB)?#\d+`, "gmu");
const ONLY_NAMES = /(?:^|\s)(?:see|also|refs?|references?|related|to|about|for|of|issues?|items?|bugs?|tasks?|story|stories|pbis?|tickets?|requests?|prs?)$/i;

const short = (words: string): string => words.replace(/\s+/g, " ").trim().slice(0, 80);

// The first words in a text that would change a ticket (null: none do).
export function closingWords(text: string, connector: AccessConnector): string | null {
  // (Without the marks of emphasis around them.)
  const plain = text.replace(/[*`~]|_(?!workitems)/g, "");
  const closes = CLOSES.exec(plain);
  if (closes !== null) return short(closes[0]);
  const state = connector === "azure" ? [...plain.matchAll(STATE)].find((m) => !ONLY_NAMES.test((m[1] as string).trim())) : undefined;
  return state === undefined ? null : short(state[0].replace(/^[^\p{L}]/u, ""));
}
