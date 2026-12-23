// A LINE ADDED TO A JOURNAL (0.7.0). A process killed in the middle of writing one leaves it with no end, and a line
// written straight after it is glued to the fragment: a tolerant reader then drops BOTH, and the second was one somebody
// finished writing. So a torn tail is ended first -- the fragment stays unreadable, and everything after it survives.
//
// Its last byte says whether there is one, whatever the length of the rest: a journal of fifty thousand lines is not read
// to add one.
const NEWLINE = 10;

const torn = (io, file) => ((size) => size > 0 && io.readFrom(file, size - 1, 1).buffer[0] !== NEWLINE)(io.size(file) ?? 0);

// -> how many bytes the file grew by
export function appendLine(io, file, line) {
  const text = `${torn(io, file) ? "\n" : ""}${JSON.stringify(line)}\n`;
  io.append(file, text);
  return Buffer.byteLength(text);
}
