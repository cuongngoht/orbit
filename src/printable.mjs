// A LEAF: text a terminal may be handed.
//
// What a checkout says -- a manifest's version range, a project's name, a script's name -- reaches a
// person's terminal inside a sentence Orbit prints, and a terminal OBEYS what it is given: an escape
// sequence can clear the screen, rewrite what was already printed, set the window title or, in some
// emulators, put text on the clipboard. So text that came from a file is made printable before it is
// shown: control characters are removed (a line feed and a tab are kept, a carriage return -- which
// could overwrite the line it follows -- is not), and so are the invisible characters that reorder
// the text around them. What is left is what a person would have read.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
const REORDERING = /[‎‏‪-‮⁦-⁩]/g;

export const printable = (text) => String(text ?? "").replace(CONTROL, "").replace(REORDERING, "");

// The same for JSON, which is read back as well as looked at (0.7.0): the ones it does not escape by itself are written
// as their escapes, so nothing obeys them and none is lost.
export const printableJson = (json) => [CONTROL, REORDERING].reduce((text, found) => text.replace(found, asEscape), json);

const asEscape = (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;

// And what a reader would NOT have read (0.7.0): a character that shows as nothing at all. A person looking a text over
// sees past it and a model does not -- the block Unicode calls tags spells whole sentences that way -- so where a text
// from another machine is judged by reading it, one that holds any is refused rather than cleaned. The four a script or
// an emoji is spelled with (two joiners, two presentation marks) are in ordinary text everywhere and are not among them.
const UNSEEN = /(?![\u200C\u200D\uFE0E\uFE0F])\p{Default_Ignorable_Code_Point}/u;

export const unseen = (text) => UNSEEN.test(String(text ?? ""));

// One LINE of text (0.7.0). A record's sentence is shown among lines of Orbit's own, and what ends a line inside it would
// start one that says whatever it likes in Orbit's voice; a long run of blanks does as much on a terminal exactly as wide
// as somebody guessed. So a sentence is kept on one line -- and one that is already is left as it was written.
const ENDS_A_LINE = /[\n\r\v\f\u0085\u2028\u2029]|\s{16,}/;

export const severalLines = (text) => ENDS_A_LINE.test(text);

export const oneLine = (text) => (severalLines(text) ? text.split(ENDS_A_LINE).map((part) => part.trim()).filter(Boolean).join(" ") : text);

const FORMS = [
  { when: (v) => typeof v === "string", of: oneLine },
  { when: Array.isArray, of: (v) => v.map(lined) },
  { when: (v) => typeof v === "object" && v !== null, of: (v) => Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, lined(inner)])) },
  { when: () => true, of: (v) => v },
];

const lined = (value) => FORMS.find((f) => f.when(value)).of(value);

// A record with the fields named said that way, whether one holds a sentence, a list of them or an object of them.
export const inOneLine = (record, fields) => ({ ...record, ...Object.fromEntries(fields.filter((k) => record[k] != null).map((k) => [k, lined(record[k])])) });
