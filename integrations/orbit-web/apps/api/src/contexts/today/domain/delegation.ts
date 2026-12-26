// WORK MADE OF AN ITEM (pure): what of the item goes with it, which department suits it, and whether what a person was
// shown of it still holds.
//
// What a provider said is DATA. It is given as fields of fixed names, beside the mission, to whoever may read the place the
// item is in; nothing of it is written into the words of the work, and who wrote or holds the item is not among it. Of a
// conversation there is no such place, and only the messages its person chose are given.
//
// Why a department is put first is made of facts alone, each of them said: that it can take work now, that it may read the
// place, which words of the item are its own words too, and how much it has in hand.
import {
  checkTemplateInput,
  TODAY_BASIS_PARTS,
  TODAY_DELEGATION_LIMITS,
  type TemplateInput,
  type TemplateInputSchema,
  type TodayBasis,
  type TodayBasisPart,
  type TodayDepartmentChoice,
  type TodayFit,
  type TodaySharedField,
} from "@orbit-web/contracts";
import { searchWords } from "../../executive/domain/context.js";
import { unprocessable } from "../../shared/domain.js";
import { instantAt, localOf } from "./day.js";
import { dayAtProvider } from "./due.js";
import type { FoundItem } from "./entry.js";
import { timely } from "./plan.js";
import type { ScopeNames } from "./scopes.js";

// ---- where an item is -----------------------------------------------------------------------------------------------------

// As the company's access names a place: a repository, or (no name) an Azure DevOps project as a whole.
export interface CompanyPlace {
  connector: "github" | "azure";
  owner: string;
  project: string | null;
  name?: string;
}

// Null: a conversation's, which is no place of the company's.
export function companyPlaceOf(s: Omit<ScopeNames, "scopeKey">): CompanyPlace | null {
  if (s.kind === "github_repository") return { connector: "github", owner: s.organization, project: null, name: s.name };
  if (s.kind === "azure_project") return { connector: "azure", owner: s.organization, project: s.name };
  if (s.kind === "azure_repository") return { connector: "azure", owner: s.organization, project: s.project, name: s.name };
  return null;
}

export const placeTitle = (p: CompanyPlace): string => [p.owner, p.project, p.name].filter((x) => x !== null && x !== undefined).join("/");

// ---- what goes with the work ------------------------------------------------------------------------------------------------

export interface ItemFacts {
  found: FoundItem;
  baseRef: string | null;
  headSha: string | null;
  fork: boolean;
}

// What can be known of an item, under the names it is given by and in the order it is read in. A date it is due is the day
// it is, for its person.
const FACTS: readonly (readonly [string, (i: ItemFacts, timezone: string) => string | boolean | null])[] = [
  ["provider", ({ found }) => found.provider],
  ["kind", ({ found }) => found.kind],
  ["type", ({ found }) => found.itemType],
  ["label", ({ found }) => found.label],
  ["title", ({ found }) => found.title],
  ["place", ({ found }) => found.place],
  ["url", ({ found }) => found.url],
  ["state", ({ found }) => found.providerState],
  ["due", ({ found }, timezone) => (found.dueAt === null ? null : dayAtProvider(found.provider, found.dueAt, timezone))],
  ["draft", ({ found }) => found.draft],
  ["baseBranch", (i) => i.baseRef],
  ["headCommit", (i) => i.headSha],
  ["fork", (i) => i.fork],
];
const MESSAGES = "messages";

// What is known of an item, for whoever may read its place: what it does not have is not named.
export const factsGiven = (i: ItemFacts, timezone: string): TodaySharedField[] =>
  FACTS.flatMap(([name, of]) => {
    const value = of(i, timezone);
    return value === null || value === "" || value === false ? [] : [{ name, value }];
  });

export interface SaidMessage {
  at: string;
  by: string | null;
  text: string;
}

// The messages a person chose of a conversation, word for word, the first first.
export function messagesGiven(provider: string, said: readonly SaidMessage[], timezone: string): TodaySharedField[] {
  if (said.length === 0) return [];
  const told = said.map((m) => {
    const { day, time } = localOf(timezone, Date.parse(m.at));
    return `${m.by ?? "Somebody"}, ${day} ${time}:\n${m.text}`;
  });
  const messages = told.join("\n\n");
  if (messages.length > TODAY_DELEGATION_LIMITS.text) throw unprocessable("messages_too_long", `The messages you chose are longer than ${TODAY_DELEGATION_LIMITS.text} characters together: choose fewer.`);
  return [{ name: "provider", value: provider }, { name: "kind", value: "conversation" }, { name: MESSAGES, value: messages }];
}

export const inputOf = (shared: readonly TodaySharedField[]): TemplateInput => Object.fromEntries(shared.map((f) => [f.name, f.value]));

// ... and back, as somebody reads it: what is known of the item in its order, then the other fields by their names. (How an
// input is kept says nothing of an order.)
const ORDER: readonly string[] = [...FACTS.map(([name]) => name), MESSAGES];
const turnOf = (name: string): number => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);
export const givenAs = (input: TemplateInput): TodaySharedField[] => Object.entries(input).map(([name, value]) => ({ name, value })).sort((a, b) => turnOf(a.name) - turnOf(b.name) || a.name.localeCompare(b.name));

// A template's fields as the person typed them, and those of an item's own names they left empty as the item has them --
// where the template takes such a value at all.
export function filled(schema: TemplateInputSchema, typed: TemplateInput, own: readonly TodaySharedField[]): TemplateInput {
  const input: TemplateInput = Object.fromEntries(Object.entries(typed).filter(([, v]) => v !== ""));
  for (const { name, value } of own) {
    const field = Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;
    if (field === undefined || Object.hasOwn(input, name)) continue;
    if (checkTemplateInput({ type: "object", properties: { [name]: field }, required: [], additionalProperties: false }, { [name]: value }).ok) input[name] = value;
  }
  return input;
}

// Until when it is to be done, as the person said it in their own time (null: they gave no time).
export function deadlineOf(due: { day: string; time: string } | null, timezone: string, now: number): string | null {
  return due === null ? null : new Date(timely(instantAt(timezone, due.day, due.time), now)).toISOString();
}

// ---- who suits it -------------------------------------------------------------------------------------------------------------

export type DepartmentFacts = Omit<TodayDepartmentChoice, "fit"> & { fit: Omit<TodayFit, "words"> };

// One word in one form, whether it is said of one or of many.
const plain = (w: string): string => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const ownWords = (d: Pick<DepartmentFacts, "name" | "responsibilities">): Set<string> => new Set(searchWords([d.name, d.responsibilities], Infinity).map(plain));

// The departments, the one that suits the item best first. `said`: the texts of the item that say what it is about. A word
// every department has says nothing for any of them.
export function ranked(said: readonly string[], departments: readonly DepartmentFacts[]): TodayDepartmentChoice[] {
  const about = searchWords(said, Infinity);
  const own = new Map(departments.map((d) => [d.id, ownWords(d)]));
  const telling = about.filter((w) => departments.length < 2 || !departments.every((d) => own.get(d.id)?.has(plain(w))));
  const matched = new Map(departments.map((d) => [d.id, telling.filter((w) => own.get(d.id)?.has(plain(w)))]));
  const place = (d: DepartmentFacts): number[] => [d.closed === null ? 0 : 1, d.fit.reads === false ? 1 : 0, -(matched.get(d.id) as string[]).length, d.fit.open + d.fit.reviews];
  return [...departments]
    .sort((a, b) => inTurn(place(a), place(b)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((d) => ({ ...d, fit: { ...d.fit, words: (matched.get(d.id) as string[]).slice(0, TODAY_DELEGATION_LIMITS.words) } }));
}

const inTurn = (a: readonly number[], b: readonly number[]): number => a.map((x, i) => x - (b[i] as number)).find((x) => x !== 0) ?? 0;

// ---- whether it still holds ----------------------------------------------------------------------------------------------------

export const changedParts = (shown: TodayBasis, now: TodayBasis): TodayBasisPart[] => TODAY_BASIS_PARTS.filter((p) => shown[p] !== now[p]);
