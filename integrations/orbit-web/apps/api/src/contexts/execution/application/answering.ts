// A RESULT THAT HAS TO BE SHOWN (0.9.1, ADR 0069). Of work an employee began by itself its responsibility may ask for more than a
// result: what shows that it is one. Then its hand-in answers each acceptance criterion and names what shows that it is met, says
// where what it claims is from, and what it does not know. Here is what its AI is told of that, the tool it hands in with, and how
// what it sends is read. What is missing, or named and not there, is said while it can still be mended (domain/shown.ts).
import {
  CRITERION_ANSWERS, readAnswers, readVerdict, SHOWN_FORMS, VERDICT_FILE, verdictForm, VERIFICATION_LIMITS, type EvidenceKind, type HandoffAnswers,
} from "@orbit-web/contracts";
import type { ToolSpec } from "./tools.service.js";

const L = VERIFICATION_LIMITS;

// What is looked for when it hands in, as its AI is told.
const LOOKS: Record<EvidenceKind, string> = {
  deliverables: "every file you have to hand in is in /output, can be opened, and says something",
  criteria: "you answer each acceptance criterion by its number, and name what shows that it is met",
  sources: "everything you claim says where it is from",
  limits: "you say what you could not find out, what you took for granted, and what you are unsure of",
  revision: "what this is about is still as it was: look at it once more before you hand in",
  commands: "you ran something in your sandbox that tries your result, and it ended well (by itself or joined with &&: behind a pipe, a ; or a || its exit code says nothing of what ran before)",
  checks: "what runs on the change you propose goes well, for exactly what you proposed",
};

// Before it begins: what its result has to be shown with.
export const toldToShow = (shows: readonly EvidenceKind[]): string =>
  shows.length === 0 ? "" : `Saying that it is done is not enough. Orbit Web looks for what shows it when you hand in:\n${shows.map((k) => `- ${LOOKS[k]}`).join("\n")}\nKeep what shows each of these as you go. Where something is not met, or cannot be met as things are, say so: that is always taken.`;

const str = (description: string) => ({ type: "string", description });
const list = (items: unknown, description: string) => ({ type: "array", items, description });

// The tool it hands in with. (`attach`: its lead's own way to hand on a part's files as they are.)
export function submitToShow(shows: readonly EvidenceKind[], criteria: number, attach: unknown): ToolSpec {
  const criterion = {
    type: "object",
    properties: {
      number: { type: "integer", minimum: 1, maximum: Math.max(1, criteria) },
      met: { type: "string", enum: [...CRITERION_ANSWERS], description: "yes; partly; no: it is not, and more work could meet it; cannot: it cannot be met as things are (something is missing, or one thing asked for rules out another)" },
      how: str(`How it is met, or what is missing (at most ${L.howLength} characters)`),
      shown_by: list({ type: "string" }, `What shows that: ${SHOWN_FORMS}`),
    },
    required: ["number", "met", "how"],
    additionalProperties: false,
  };
  const claim = {
    type: "object",
    properties: { text: str("One thing your result rests on or says"), from: list({ type: "string" }, `Where that is from: ${SHOWN_FORMS}`) },
    required: ["text", ...(shows.includes("sources") ? ["from"] : [])],
    additionalProperties: false,
  };
  const asked: [EvidenceKind, string][] = [["criteria", "criteria"], ["limits", "limits"], ["sources", "claims"]];
  return {
    name: "submit_handoff",
    description: `Hand in your result once every deliverable is in /output: what you did, how each acceptance criterion is met and what shows that, where what you claim is from, and what you do not know. Orbit Web looks up what you name at once: what is missing, or is not there, you are told, and you mend it and call this again. An honest "no" or "cannot" is always taken. Once it is taken, your attempt is over.`,
    inputSchema: {
      type: "object",
      properties: {
        summary: str("What you did and what came of it"),
        criteria: list(criterion, `One for each of the ${criteria} acceptance criteria, by its number`),
        limits: list({ type: "string" }, `What you could not find out, what you took for granted and what you are unsure of, one thing each (at most ${L.limits})`),
        claims: list(claim, "What your result rests on, one thing each"),
        attach_artifacts: attach,
      },
      required: ["summary", ...asked.flatMap(([kind, name]) => (shows.includes(kind) ? [name] : []))],
      additionalProperties: false,
    },
  };
}

// Its shell says the number of each command.
export const NUMBERED = " Its answer begins with the command's number: where one shows something about your result, name it as command:<number> when you hand in.";

// ---- what it sends ------------------------------------------------------------------------------------------------------------

export interface ToShow {
  answers: HandoffAnswers;
  // Where each of its claims is from, in their order.
  from: string[][];
}

const oneLine = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, L.refLength) : "");
const fromOf = (claim: unknown): string[] => {
  const from = typeof claim === "object" && claim !== null ? (claim as { from?: unknown }).from : undefined;
  return (Array.isArray(from) ? from : typeof from === "string" ? [from] : []).map(oneLine).filter((x) => x !== "").slice(0, L.shownBy);
};

export function readToShow(args: Record<string, unknown>, shows: readonly EvidenceKind[], criteria: number): { ok: true; value: ToShow } | { ok: false; errors: string[] } {
  const answers = readAnswers({ criteria: args.criteria, limits: args.limits }, { criteria, asked: shows.includes("criteria") });
  if (!answers.ok) return answers;
  return { ok: true, value: { answers: answers.value, from: (Array.isArray(args.claims) ? args.claims.slice(0, 100) : []).map(fromOf) } };
}

// How much of it is said at once: an AI mends the first of them first.
const SAID = 30;
export function notYet(problems: readonly string[]): string {
  const said = problems.slice(0, SAID).map((p) => `- ${p}`);
  const more = problems.length > SAID ? [`- and ${problems.length - SAID} more`] : [];
  return `Nothing was handed in yet:\n${[...said, ...more].join("\n")}\nMend that and call submit_handoff again. Where a criterion is not met, or cannot be met as things are, say so: an honest "no" or "cannot" is always taken, with what you have.`;
}

// ---- a colleague's check ------------------------------------------------------------------------------------------------------

// What is wrong with what a colleague says of a result (null: nothing). `file`: what they wrote (null: there is none).
export function unreadVerdict(file: Buffer | null, criteria: number): string | null {
  if (file === null) return `What you found goes into ${VERDICT_FILE} in /output, and it is not there. ${verdictForm(criteria)}`;
  if (file.length > L.verdictBytes) return `${VERDICT_FILE} is larger than ${Math.round(L.verdictBytes / 1024)} KiB: say it in fewer words.`;
  const r = readVerdict(file.toString("utf8"), criteria);
  return r.ok ? null : `Nothing was handed in yet: in ${VERDICT_FILE}, ${r.errors.join("; ")}. ${verdictForm(criteria)}\nMend the file and call submit_handoff again.`;
}
