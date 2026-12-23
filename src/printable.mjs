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

// And what a reader would NOT have read (0.7.0): a character that shows as nothing at all. A person looking a text over
// sees past it and a model does not -- the block Unicode calls tags spells whole sentences that way -- so where a text
// from another machine is judged by reading it, one that holds any is refused rather than cleaned. The four a script or
// an emoji is spelled with (two joiners, two presentation marks) are in ordinary text everywhere and are not among them.
const UNSEEN = /(?![\u200C\u200D\uFE0E\uFE0F])\p{Default_Ignorable_Code_Point}/u;

export const unseen = (text) => UNSEEN.test(String(text ?? ""));
