// A RULE'S INPUT, from an event (pure). Each field of the template revision's input is mapped from one field of the
// event's projection, or written by the owner. The result is DATA, which the template's schema then holds (contracts:
// checkTemplateInput). The mission's employee reads it; it never becomes a word of the mission, whose title, goal and
// brief are the template revision's.
//
// A field is taken as the template names its type:
//   - a text from a text, or from a number or true/false written out;
//   - a number from a number;
//   - an integer from a whole number;
//   - true/false from true/false.
// A missing field or null maps to nothing: a required field the schema then misses is named, an optional one is left
// out. A list maps to no field (a field takes one value). An error names the template's field and the event's, never
// a value the event sent.
import type { EventProjection, InputSource, TemplateFieldType, TemplateInput, TemplateInputSchema } from "@orbit-web/contracts";
import { fieldOf } from "./projection.js";

export type MappedInput = { ok: true; value: TemplateInput } | { ok: false; errors: string[] };

function converted(type: TemplateFieldType, v: string | number | boolean): string | number | boolean | undefined {
  if (type === "string") return typeof v === "string" ? v : String(v);
  if (type === "number") return typeof v === "number" ? v : undefined;
  if (type === "integer") return typeof v === "number" && Number.isInteger(v) ? v : undefined;
  return typeof v === "boolean" ? v : undefined;
}

const typeWords: Record<TemplateFieldType, string> = { string: "a text", number: "a number", integer: "a whole number", boolean: "true or false" };

export function mapInput(schema: TemplateInputSchema, mapping: Readonly<Record<string, InputSource>>, projection: EventProjection): MappedInput {
  const value: TemplateInput = {};
  const errors: string[] = [];
  for (const [name, src] of Object.entries(mapping)) {
    const field = Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;
    if (field === undefined) {
      errors.push(`${name} is not a field of the template revision's input`);
      continue;
    }
    const raw = "value" in src ? src.value : fieldOf(projection, src.from);
    const where = "value" in src ? `the value written for ${name}` : `the event's ${src.from}`;
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) {
      errors.push(`${where} is a list: ${name} takes one value`);
      continue;
    }
    const v = converted(field.type, raw);
    if (v === undefined) errors.push(`${where} is not ${typeWords[field.type]}, which ${name} takes`);
    else value[name] = v;
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}
