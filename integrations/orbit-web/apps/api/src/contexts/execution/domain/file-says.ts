// WHETHER A FILE SAYS ANYTHING TO WHOEVER OPENS IT (0.9.1, ADR 0069; pure): as far as its name says what it is, and no further.
// Whether what it says is right is nothing a program can tell.

const begins = (bytes: Uint8Array, ...with_: number[][]): boolean => with_.some((w) => w.every((b, i) => bytes[i] === b));
const of = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));
const PACKED = [[0x50, 0x4b, 0x03, 0x04]];
// What a file of that name begins with, whoever wrote it.
const BEGINS: Record<string, { with: number[][]; is: string }> = {
  pdf: { with: [of("%PDF-")], is: "a PDF" },
  docx: { with: PACKED, is: "a Word document" },
  xlsx: { with: PACKED, is: "an Excel workbook" },
  pptx: { with: PACKED, is: "a PowerPoint presentation" },
  odt: { with: PACKED, is: "an OpenDocument text" },
  ods: { with: PACKED, is: "an OpenDocument sheet" },
  zip: { with: [...PACKED, [0x50, 0x4b, 0x05, 0x06]], is: "a ZIP archive" },
  png: { with: [[0x89, 0x50, 0x4e, 0x47]], is: "a PNG picture" },
  jpg: { with: [[0xff, 0xd8, 0xff]], is: "a JPEG picture" },
  jpeg: { with: [[0xff, 0xd8, 0xff]], is: "a JPEG picture" },
  gif: { with: [of("GIF8")], is: "a GIF picture" },
};
const WRITTEN = new Set(["md", "markdown", "txt", "csv", "tsv", "html", "htm", "xml", "svg", "yaml", "yml", "json", "jsonl", "ndjson", "toml", "ini", "log", "patch", "diff", "sql", "py", "js", "mjs", "ts", "tsx", "jsx", "css", "sh", "ps1", "rb", "go", "rs", "java", "kt", "cs", "c", "h", "cpp", "php", "tex", "rst"]);
// How much of a text is looked at, and how large a JSON file is read whole.
const LOOKED = 1024 * 1024;
const WHOLE = 20 * 1024 * 1024;

function textOf(bytes: Uint8Array): string | null {
  try {
    // (A letter that is cut off where the looking ends is no fault of the file's.)
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, LOOKED), { stream: bytes.length > LOOKED });
  } catch {
    return null;
  }
}

// Why it says nothing (null: it says something, or nobody can tell from its name).
export function saysNothing(name: string, bytes: Uint8Array): string | null {
  if (bytes.length === 0) return "it is empty";
  const kind = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  const known = BEGINS[kind];
  if (known !== undefined) return begins(bytes, ...known.with) ? null : `it is not ${known.is}`;
  if (!name.includes(".") || !WRITTEN.has(kind)) return null;
  // (Some programs write UTF-16: it says so in its first two bytes, and is taken as it is.)
  if (begins(bytes, [0xff, 0xfe], [0xfe, 0xff])) return null;
  const text = textOf(bytes);
  if (text === null) return "it is not text";
  if (kind === "json" && bytes.length <= WHOLE) {
    try {
      JSON.parse(new TextDecoder("utf-8").decode(bytes));
    } catch {
      return "it is not valid JSON";
    }
  }
  return /[\p{L}\p{N}]/u.test(text) ? null : "nothing is written in it";
}

export const sizeInWords = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
