// WHAT A TEAMS MESSAGE SAYS, as plain text (0.9.0, ADR 0067 F9). Teams keeps a message as HTML with a few words of its own:
// <at> for somebody it names, <emoji>, <attachment> where a card or a file is shown. Nothing of it runs, no picture is
// loaded and no link is followed: it is parsed into a tree by the HTML standard's own rules (parse5) and its words are
// read, in lines. A name that is meant becomes @Name, an emoji itself, a picture "[picture]".
//
// Whoever wrote it decided what is in it, however deeply it nests: the tree is walked with a list, never by calling itself.
import { parseFragment } from "parse5";
import { plainText } from "../../common/plain-text.js";

interface Node {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
}

const UNSHOWN = new Set(["script", "style", "template", "head", "title", "svg", "math", "iframe", "object", "embed", "video", "audio", "attachment"]);
// What begins on a line of its own, and ends one.
const LINES = new Set(["p", "div", "ul", "ol", "li", "blockquote", "table", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "pre", "codeblock"]);
// Where every space and line break is meant.
const AS_WRITTEN = new Set(["pre", "codeblock"]);

const attribute = (n: Node, name: string): string => n.attrs?.find((a) => a.name === name)?.value ?? "";
const pictured = (n: Node): string => (n.tagName === "emoji" || /emoji/i.test(attribute(n, "itemtype")) ? attribute(n, "alt") : "[picture]");

export function messageText(contentType: unknown, content: unknown): string {
  if (typeof content !== "string") return "";
  if (contentType !== "html") return plainText(content);
  let text = "";
  const line = (): void => {
    if (text !== "" && !text.endsWith("\n")) text += "\n";
  };
  // What is left to read, the next last: a part of the tree, or the end of one that is a line.
  const todo: ({ node: Node; asWritten: boolean } | "line")[] = [{ node: parseFragment(content) as unknown as Node, asWritten: false }];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    if (next === "line") {
      line();
      continue;
    }
    const { node, asWritten } = next;
    const tag = node.tagName ?? "";
    if (node.nodeName === "#text") {
      const said = asWritten ? (node.value ?? "") : (node.value ?? "").replace(/\s+/g, " ");
      text += !asWritten && (text === "" || text.endsWith("\n")) ? said.trimStart() : said;
    } else if (tag === "br") text += "\n";
    else if (tag === "img" || tag === "emoji") text += pictured(node);
    else if (!UNSHOWN.has(tag)) {
      if (LINES.has(tag)) {
        line();
        todo.push("line");
      }
      if (tag === "li") text += "- ";
      if (tag === "at") text += "@";
      if (tag === "td" || tag === "th") text += text === "" || /\s$/.test(text) ? "" : " ";
      const inside = asWritten || AS_WRITTEN.has(tag);
      for (const child of [...(node.childNodes ?? [])].reverse()) todo.push({ node: child, asWritten: inside });
    }
  }
  return plainText(text);
}
