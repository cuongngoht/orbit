// SOMEBODY ELSE'S WORDS, MADE PLAIN (0.8.2 for mail; a Teams message too). A name, a subject or a message is whatever its
// writer put there, and is made plain before anybody -- a person's page, an employee -- reads it: a name becomes one line (no
// line break, so it cannot open a line of its own and pass as one of Orbit Web's; no control character), a text keeps only
// its lines and tabs; neither keeps a character that reorders or hides what follows it. What it says stays the writer's
// data, never an instruction.

// What a reader does not see, or what reorders what they read: C0 and C1 controls (but a tab, a line feed and a carriage
// return, which plainText() keeps or makes line breaks) and DEL; the soft hyphen; the Arabic letter mark; the Hangul and
// Khmer fillers; Mongolian variation selectors and vowel separator; zero-width spaces and joiners and the directional
// marks; line and paragraph separators; directional embeddings, overrides and isolates; invisible operators; variation
// selectors; the byte order mark; the halfwidth filler; interlinear annotation; Unicode tags and their variation
// selectors.
// eslint-disable-next-line no-control-regex -- control characters are what is removed; the marks that show nothing are a class of their own
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]|[\u17b4\u17b5\u180b-\u180f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

// The first `max` UTF-16 units of a text, never half of a character outside the basic plane.
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = max > 0 && /[\uD800-\uDBFF]/.test(s.charAt(max - 1)) ? max - 1 : max;
  return s.slice(0, end);
}

// A header, a name, a title as one line of plain text, at most `max` characters.
export function headerLine(v: string, max: number): string {
  return cutText(v.replace(/[\t\n\r\u0085\u2028\u2029]+/g, " ").replace(UNSEEN, "").replace(/\s+/gu, " ").trim(), max);
}

// A text as plain lines: its line breaks and tabs kept, every other character a reader does not see removed, no space at
// a line's end and no more than one empty line in a row.
export function plainText(v: string): string {
  return v
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
    .replace(UNSEEN, "")
    .replace(/[ \t\u00a0]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
