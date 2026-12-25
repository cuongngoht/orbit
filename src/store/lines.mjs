// A LINE ADDED TO A JOURNAL (0.7.0). A process killed in the middle of writing one leaves it with no end, and a line
// written straight after it is glued to the fragment: a tolerant reader then drops BOTH, and the second was one somebody
// finished writing. So a torn tail is ended first -- the fragment stays unreadable, and everything after it survives.
//
// Its last byte says whether there is one, whatever the length of the rest: a journal of fifty thousand lines is not read
// to add one.
import { join } from "node:path";

const NEWLINE = 10;

const torn = (io, file) => ((size) => size > 0 && io.readFrom(file, size - 1, 1).buffer[0] !== NEWLINE)(io.size(file) ?? 0);

// -> how many bytes the file grew by
export function appendLine(io, file, line) {
  const text = `${torn(io, file) ? "\n" : ""}${JSON.stringify(line)}\n`;
  io.append(file, text);
  return Buffer.byteLength(text);
}

// How much a room of journals holds, one file a machine, without reading any of it. Lines are only ever added, so a room
// that holds what it held when this was last asked has had nothing written to it since.
export const bytesIn = (io, dir) => io.list(dir).filter((name) => name.endsWith(".jsonl")).reduce((sum, name) => sum + (io.size(join(dir, name)) ?? 0), 0);
