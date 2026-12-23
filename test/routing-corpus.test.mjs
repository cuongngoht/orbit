// The ROUTING CORPUS (0.5.0, B22 M2 with B5 inside it): realistic prompts in English and Vietnamese, each with what a
// careful engineer wants the router to say -- its intent, how much Orbit it needs (the strategy) and what that names
// (`top`: the component the strategy activates, the open work it resumes, or null for NONE). Every prompt runs through
// the router subscriber itself, with a world bound the way cli/router-hook.mjs binds it: this plugin's own registry with
// nothing managed or observed, Claude Code's host row, the automation settings' defaults, and the open work a corpus row
// says this session has. The expectations are the corpus's; the code is held to them, never the other way round.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHost } from "../skills/orbit-learn/hosts/index.mjs";
import { defaultsOf } from "../src/automation/settings.mjs";
import { routedWorkflow } from "../src/automation/workflows.mjs";
import { catalogFile, readCatalog } from "../src/catalog.mjs";
import { lifecycleEvent } from "../src/lifecycle/event.mjs";
import { router } from "../src/lifecycle/subscribers/router.mjs";
import { pluginBuiltins, pluginComponents } from "../src/resources/plugin.mjs";
import { PROVIDERS } from "../src/resources/providers/index.mjs";
import { everyResource, getEffectiveResources } from "../src/resources/registry.mjs";
import { INTENTS, GENERAL, REFINEMENTS } from "../src/routing/intents.mjs";
import { ACTIVATION_PATHS, STRATEGY_WORDS } from "../src/routing/strategy.mjs";
import { realIo } from "../src/store/io.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const io = realIo();
const CORPUS = readFileSync(join(REPO, "test", "fixtures", "routing", "corpus.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const REGISTRY = getEffectiveResources({ env: {}, plugin: "orbit", components: () => pluginComponents(REPO, io), builtins: () => pluginBuiltins(REPO, io), capabilities: () => [], mcp: () => [], tools: () => [] }, PROVIDERS);
const CLAUDE = readCatalog(io, catalogFile(REPO, "hosts")).hosts.find((h) => h.id === "claude");
const WORK = "w-0123456789ab";

// Kinds a router must say NOTHING about, whatever else it gets wrong. A `command` (B22 M3) is a prompt the person opened
// with a slash command: what runs is already chosen.
const SILENT = ["greeting", "chit-chat", "status", "notification", "opt-out", "command"];

// The open work a corpus row says this session has, as src/work/track/open.mjs would answer for it.
const workOf = (row) => (ask) => ({ named: row.open?.ref && ask.refs.some((r) => r.toLowerCase() === row.open.ref.toLowerCase()) ? [owned(row)] : [], current: row.open?.current && ask.continued ? owned(row) : null });
const owned = (row) => ({ id: WORK, open: true, owner: { what: row.open.owner ?? "workflow", id: "tsk-0123456789ab" } });

// One prompt, as Claude Code hands it to the hook, through the router -- the decision it made and the text it added.
function routed(row) {
  const event = lifecycleEvent(resolveHost({ hook_event_name: "UserPromptSubmit" }), { hook_event_name: "UserPromptSubmit", session_id: "corpus-session", cwd: REPO, prompt: row.prompt });
  const seen = {};
  const world = { routing: () => true, resources: () => REGISTRY, host: resolveHost({ hook_event_name: "UserPromptSubmit" }), input: {}, plugin: "orbit", engine: "/plugin", callVia: "node /plugin/cli/mcp.mjs call", automation: () => defaultsOf(), workflowOf: (c) => routedWorkflow(c).id, hostRow: () => CLAUDE, openWork: workOf(row), traced: (decision, _facts, injected) => Object.assign(seen, { decision, injected }) };
  const answer = router.run(event, world);
  return { decision: seen.decision, text: answer?.hookSpecificOutput?.additionalContext ?? null };
}

const RESULTS = CORPUS.map((row) => ({ row, ...routed(row) }));

const rate = (rows, hit) => rows.filter(hit).length / rows.length;
const intentHit = (r) => r.decision.intent.id === r.row.intent;
const strategyHit = (r) => r.decision.strategy.word === r.row.strategy;
const topHit = (r) => (r.decision.activation.id ?? null) === r.row.top;
const inLanguage = (lang) => RESULTS.filter((r) => r.row.lang === lang);
const missed = (hit) => RESULTS.filter((r) => !hit(r)).map((r) => `${r.row.lang} ${JSON.stringify(r.row.prompt.slice(0, 70))}`);

test("the corpus holds at least 100 English and 60 Vietnamese prompts, each with an intent, a strategy and what it names", () => {
  assert.ok(inLanguage("en").length >= 100, `${inLanguage("en").length} English`);
  assert.ok(inLanguage("vi").length >= 60, `${inLanguage("vi").length} Vietnamese`);
  const intents = new Set([GENERAL, ...INTENTS.map((i) => i.id)]);
  for (const row of CORPUS) {
    assert.ok(["en", "vi"].includes(row.lang) && intents.has(row.intent) && STRATEGY_WORDS.includes(row.strategy), JSON.stringify(row).slice(0, 120));
    assert.equal(row.top === null, row.strategy === "NONE", `${row.prompt.slice(0, 60)}: NONE names nothing, and everything else names something`);
  }
  for (const word of STRATEGY_WORDS) assert.ok(CORPUS.some((row) => row.strategy === word), `the corpus asks for ${word} somewhere`);
});

test("the router reads at least 90% of the corpus's intents right, in each language", (t) => {
  for (const lang of ["en", "vi"]) t.diagnostic(`intent ${lang}: ${(100 * rate(inLanguage(lang), intentHit)).toFixed(1)}%`);
  t.diagnostic(`intent misses: ${missed(intentHit).join(" | ")}`);
  for (const lang of ["en", "vi"]) assert.ok(rate(inLanguage(lang), intentHit) >= 0.9, `${lang}: ${(100 * rate(inLanguage(lang), intentHit)).toFixed(1)}%`);
});

test("the router chooses at least 90% of the corpus's strategies right, in each language", (t) => {
  for (const lang of ["en", "vi"]) t.diagnostic(`strategy ${lang}: ${(100 * rate(inLanguage(lang), strategyHit)).toFixed(1)}%`);
  t.diagnostic(`strategy misses: ${missed(strategyHit).join(" | ")}`);
  for (const lang of ["en", "vi"]) assert.ok(rate(inLanguage(lang), strategyHit) >= 0.9, `${lang}: ${(100 * rate(inLanguage(lang), strategyHit)).toFixed(1)}%`);
});

test("what the strategy names is what the corpus expects for most prompts, and is always a path the table knows", (t) => {
  t.diagnostic(`top: ${(100 * rate(RESULTS, topHit)).toFixed(1)}% -- misses: ${missed(topHit).join(" | ")}`);
  assert.ok(rate(RESULTS, topHit) >= 0.85, `${(100 * rate(RESULTS, topHit)).toFixed(1)}%`);
  for (const r of RESULTS) assert.ok(ACTIVATION_PATHS.includes(r.decision.activation.path), r.row.prompt.slice(0, 60));
});

// The strategy WORD is what the accuracy above counts, and a DIRECT the router reads with one cue is said only on a
// signal-gated provider's own word (B5): so a DIRECT counted right may still add no text. How many requests the person
// actually sees something for is its own number, and a request read with high confidence -- what 0.4.0 already said,
// and B5 keeps -- is never silenced, by a status phrase or anything else.
test("a request read with high confidence is never silenced, and the share of requests that get text is measured", (t) => {
  const asked = RESULTS.filter((r) => r.row.strategy !== "NONE");
  t.diagnostic(`said: ${asked.filter((r) => r.text).length} of the ${asked.length} prompts that ask for Orbit -- the rest are one-cue DIRECTs or misses, and add nothing`);
  for (const r of asked.filter((x) => x.decision.intent.confidence === "high")) assert.notEqual(r.text, null, `${r.row.lang} ${r.row.prompt.slice(0, 80)}`);
});

test("a greeting, chit-chat, a status question, a host's notification, an opt-out and a slash command get no text at all", () => {
  for (const r of RESULTS.filter((x) => SILENT.includes(x.row.kind))) assert.equal(r.text, null, `${r.row.lang} ${r.row.prompt.slice(0, 80)}`);
  for (const r of RESULTS.filter((x) => x.row.kind === "notification")) assert.deepEqual([r.decision.synthetic, r.decision.strategy.row], [true, "envelope"], r.row.prompt.slice(0, 60));
});

test("a prompt the person opened with a slash command is theirs: NONE by the `invoked` row, in both languages, whatever its words ask and whatever work is open", () => {
  const commands = RESULTS.filter((x) => x.row.kind === "command");
  assert.deepEqual(["en", "vi"].map((lang) => commands.some((r) => r.row.lang === lang)), [true, true]);
  for (const r of commands) assert.deepEqual([r.decision.strategy.word, r.decision.strategy.row, r.decision.activation.path, r.text], ["NONE", "invoked", "none", null], `${r.row.lang} ${r.row.prompt}`);
  assert.ok(commands.some((r) => r.row.open), "an open work the words name, or continue, is not picked up past a command the person chose");
});

test("whatever the router says stays inside its budget, opens with the strategy, and never repeats the prompt", () => {
  for (const r of RESULTS.filter((x) => x.text)) {
    assert.ok(Buffer.byteLength(r.text) <= 2048, r.row.prompt.slice(0, 60));
    assert.match(r.text, /^Orbit strategy: (DIRECT|COORDINATED|SATELLITE|RESUME) -- /);
    assert.equal(r.text.includes(r.row.prompt.trim().slice(0, 40)), false, `${r.row.prompt.slice(0, 40)} was echoed`);
  }
  assert.ok(RESULTS.filter((x) => x.text).length >= 40, "and it does say something for the requests it should");
});

// 0.6.0 (U5): a research request, in either language, brings orbit-research in and says so; a prompt that only names
// research, a version or a lookup -- a module called research, the runtime a project needs, where a rule lives -- never
// does. Research is recommended on its own words alone (`requiresSignal`), or on the fact that brings it (knowledge.owed).
test("a research request brings orbit-research in, in both languages, and a prompt that only names research or a version never does", () => {
  const research = RESULTS.filter((r) => r.row.kind === "research");
  assert.ok(research.filter((r) => r.row.lang === "en").length >= 2 && research.filter((r) => r.row.lang === "vi").length >= 2);
  for (const r of research) assert.deepEqual([r.decision.activation.id, r.decision.strategy.shown], ["orbit-research", true], r.row.prompt);
  const near = RESULTS.filter((r) => r.row.kind !== "research" && /research|version|look up|nghiên cứu|phiên bản/i.test(r.row.prompt));
  assert.ok(near.length >= 3, "the corpus keeps prompts that merely name research or a version");
  for (const r of near) assert.equal([...r.decision.selected, ...r.decision.approval].some((e) => e.id === "orbit-research"), false, r.row.prompt);
});

// 0.7.0 (ADR 0066): it takes two words to ask for a transfer -- what Orbit keeps, and that it is to be moved -- so a
// product's own export or import, and a question about what is known, bring nothing in.
test("moving what Orbit knows brings orbit-transfer in, in both languages, and an export, an import or a gap on its own never does", () => {
  const moved = RESULTS.filter((r) => r.row.kind === "transfer");
  assert.ok(moved.filter((r) => r.row.lang === "en").length >= 5 && moved.filter((r) => r.row.lang === "vi").length >= 5);
  for (const r of moved) assert.deepEqual([r.decision.activation.id, r.decision.strategy.shown], ["orbit-transfer", true], r.row.prompt);
  const near = RESULTS.filter((r) => r.row.kind !== "transfer" && /export|import|xuất|nhập|knowledge|another machine/i.test(r.row.prompt));
  assert.ok(near.length >= 12, "the corpus keeps prompts that merely name an export, an import or what is known");
  for (const r of near) assert.equal(bringsTransfer(r), false, r.row.prompt);
});

const bringsTransfer = (r) => [...r.decision.selected, ...r.decision.approval].some((e) => e.id === "orbit-transfer");

// The corpus was written beside the table, so it flatters it. These 120 were not: somebody who had never seen a cue wrote
// sixty requests for a transfer and sixty that only sound like one. Half were measured before anybody read them, and 19 of
// its 28 requests came through, against 2 with the table as it was. A request that is missed still meets the skill's own
// description; one sent there wrongly interrupts other work -- so the second number is none.
test("prompts nobody shaped to the table: at least 42 of 60 requests for a transfer reach it, and none of 60 that only sound like one", () => {
  const strangers = readFileSync(join(REPO, "test", "fixtures", "routing", "transfer.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((row) => ({ row, ...routed(row) }));
  const [asked, others] = [true, false].map((want) => strangers.filter((r) => r.row.transfer === want));
  assert.deepEqual([asked.length, others.length], [60, 60]);
  assert.deepEqual(others.filter(bringsTransfer).map((r) => r.row.prompt), []);
  assert.ok(asked.filter(bringsTransfer).length >= 42, `${asked.filter(bringsTransfer).length} of 60; missed: ${asked.filter((r) => !bringsTransfer(r)).map((r) => r.row.prompt.slice(0, 60)).join(" | ")}`);
});

// A verb says it of what comes AFTER it (`verbs`): the same words the other way round ask what is known about somebody's
// import, and goods are received and issued with the same two verbs in Vietnamese.
test("what is known ABOUT an export or an import moves nothing; the same words with the verb in front do", () => {
  const asks = ["what has Orbit learned about our import job?", "using what Orbit knows about this repo, implement the CSV export", "what are the lessons learned about the export job?", "are there knowledge gaps in the backup module?", "Orbit có kiến thức gì về phiếu nhập kho chưa?", "kiến thức về quy trình xuất hóa đơn nằm ở đâu?", "bài học đã rút ra ở màn hình nhập hàng là gì?"];
  for (const prompt of asks) assert.equal(bringsTransfer(routed({ prompt })), false, prompt);
  for (const prompt of ["export what Orbit has learned", "import the lessons learned", "back up the knowledge gaps", "nhập kiến thức", "xuất những bài học đã rút ra"]) assert.equal(bringsTransfer(routed({ prompt })), true, prompt);
});

// The skill is recommended on its own words alone (`requiresSignal`), so a word the table hears and the catalog does not
// list would be a request recognised and then dropped.
test("every word a transfer is recognised by is a signal of the skill that does it, and nothing else is", () => {
  const heard = REFINEMENTS.filter((r) => r.requires.includes("intelligence.transfer")).flatMap((r) => [...(r.verbs ?? []), ...(r.with ?? [])]);
  assert.deepEqual([...everyResource(REGISTRY).find((r) => r.id === "orbit-transfer").routing.signals].sort(), [...new Set(heard)].sort());
});
