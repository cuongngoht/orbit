// AN EVENT'S FIELDS, as rules read them (pure). What a source sent is JSON; what a rule's conditions and its input read is
// a flat, bounded PROJECTION of it: every scalar under a dotted path of object keys (`issue.title`), and an array's
// scalars -- or the scalars of the same key across an array's objects (`issue.labels.name`) -- as one list under its
// path. Deterministic for the same body, bounded whatever the body is, and the body itself is never kept.
//
//   - at most PROJECTION_LIMITS.depth keys deep (and PROJECTION_LIMITS.nesting objects and lists within each other, so a
//     body of lists inside lists is read no deeper than one of objects), PROJECTION_LIMITS.fields paths,
//     PROJECTION_LIMITS.values values a list, PROJECTION_LIMITS.text UTF-16 units a text (cut between two characters,
//     never refused), and PROJECTION_LIMITS.bytes in all, counted as the UTF-8 of its JSON -- what the database keeps;
//   - a key that cannot be part of a path (a dot, a space, a control character, longer than 64, an object's own machinery
//     such as __proto__) is passed over;
//   - a value that could not be kept as it was sent is passed over too: a text holding a NUL or half of a surrogate pair
//     (the database's JSON takes neither), a number JSON writes with an exponent (the database writes it out in full, so
//     1e300 would be three hundred digits past every bound);
//   - what falls past a bound is left out, never guessed at: a rule on a field that is not there does not hold.
import { AUTOMATION_LIMITS, isPlainNumber, type EventProjection, type ProjectedScalar, type ProjectedValue } from "@orbit-web/contracts";

export const PROJECTION_LIMITS = {
  // As deep as a rule may name a field: what a projection keeps is what a rule can read.
  depth: AUTOMATION_LIMITS.fieldPathKeys,
  nesting: 12,
  fields: 200,
  values: 50,
  text: 4000,
  bytes: 32_768,
} as const;

const KEY = /^[A-Za-z0-9_$@-]{1,64}$/;
// Names an object's own machinery answers to: never a path (a body cannot reach a prototype through them).
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
const isKey = (k: string): boolean => KEY.test(k) && !RESERVED.has(k);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// eslint-disable-next-line no-control-regex -- finding the NUL character is the point
const UNKEEPABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const HIGH_SURROGATE = /[\ud800-\udbff]/;
const utf8 = new TextEncoder();
const bytesOf = (s: string): number => utf8.encode(s).length;

// A text cut to `units` UTF-16 units, between two characters (never after the first half of a pair).
function cut(s: string, units: number): string {
  if (s.length <= units) return s;
  return s.slice(0, HIGH_SURROGATE.test(s.charAt(units - 1)) ? units - 1 : units);
}

function scalarOf(v: unknown): ProjectedScalar | undefined {
  if (v === null || typeof v === "boolean") return v;
  // A number JSON writes without an exponent: the same rule a condition's number is held to (isPlainNumber).
  if (typeof v === "number") return isPlainNumber(v) ? v : undefined;
  if (typeof v === "string") return UNKEEPABLE.test(v) ? undefined : cut(v, PROJECTION_LIMITS.text);
  return undefined;
}

class Projector {
  readonly out: EventProjection = Object.create(null) as EventProjection;
  private fields = 0;
  // "{}"; then each path costs its name, a colon and a comma, each value itself (and its comma within a list).
  private bytes = 2;

  // Adds a path's value (or one more value of a list), while the bounds allow it.
  add(path: string, v: ProjectedScalar, asList: boolean): void {
    const had = Object.hasOwn(this.out, path);
    if (!had && this.fields >= PROJECTION_LIMITS.fields) return;
    const cost = bytesOf(JSON.stringify(v)) + (had ? 1 : bytesOf(JSON.stringify(path)) + 2 + (asList ? 2 : 0));
    if (this.bytes + cost > PROJECTION_LIMITS.bytes) return;
    if (!had) {
      this.out[path] = asList ? [v] : v;
      this.fields += 1;
    } else {
      const list = this.out[path];
      if (!Array.isArray(list) || list.length >= PROJECTION_LIMITS.values) return;
      list.push(v);
    }
    this.bytes += cost;
  }

  // `depth`: the keys of the path; `nesting`: the objects and lists the value is within.
  walk(v: unknown, path: string, depth: number, nesting: number, inList: boolean): void {
    if (depth > PROJECTION_LIMITS.depth || nesting > PROJECTION_LIMITS.nesting) return;
    if (Array.isArray(v)) {
      // A list inside a list is flattened into the one list of its path.
      for (const item of v.slice(0, PROJECTION_LIMITS.values)) this.walk(item, path, depth, nesting + 1, true);
      return;
    }
    if (isObject(v)) {
      for (const [k, child] of Object.entries(v)) if (isKey(k)) this.walk(child, path === "" ? k : `${path}.${k}`, depth + 1, nesting + 1, inList);
      return;
    }
    const s = scalarOf(v);
    if (s !== undefined && path !== "") this.add(path, s, inList);
  }
}

// The projection of a JSON body whose root is an object (null: it is not one -- what a source sent is not an event).
export function projectPayload(body: unknown): EventProjection | null {
  if (!isObject(body)) return null;
  const p = new Projector();
  p.walk(body, "", 0, 0, false);
  // A plain object again (its keys in the order they were read): what is kept and compared is a value, not a prototype.
  return { ...p.out };
}

// A projection's value at a path (undefined: it has none).
export const fieldOf = (p: EventProjection, path: string): ProjectedValue | undefined => (Object.hasOwn(p, path) ? p[path] : undefined);
