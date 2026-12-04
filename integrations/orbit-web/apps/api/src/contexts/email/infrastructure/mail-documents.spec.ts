// THE TEXT OF WHAT A MAIL CARRIES (0.8.2): a mail's HTML and an attached document are read whole, each in a worker of
// its own, two at once in this process -- sixteen more wait their turn, and one more than that is refused at once rather
// than left to hold the server up -- and a document that cannot be read says why and gives its turn back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { makePdf } from "../../../testing/research-fixtures.js";
import { DOCUMENTS_AT_ONCE, MailDocuments } from "./mail-documents.js";

const page = (i: number): Buffer => Buffer.from(`<main><p>Main ${i}.</p></main><footer>Footer ${i}.</footer>`);

test("two documents are read at once, sixteen wait their turn and one more is refused at once; each is read whole, and in turn", async () => {
  assert.equal(DOCUMENTS_AT_ONCE, 2);
  const documents = new MailDocuments();
  const reads = Array.from({ length: 19 }, (_, i) => documents.read("html", page(i)));
  assert.deepEqual(documents.load(), { running: 2, waiting: 16 });
  const done = await Promise.all(reads);
  assert.deepEqual(done.at(-1), { ok: false, reason: "Orbit Web is reading many documents at once: try again in a moment." });
  assert.deepEqual(
    done.slice(0, 18).map((d) => (d.ok ? d.text : d.reason)),
    Array.from({ length: 18 }, (_, i) => `Main ${i}.\n\nFooter ${i}.`),
  );
  assert.deepEqual(documents.load(), { running: 0, waiting: 0 });
});

test("a document that cannot be read says why and gives its turn back; a PDF says how many pages it read", async () => {
  const documents = new MailDocuments();
  const broken = await documents.read("pdf", Buffer.from("%PDF-1.4 nothing else"));
  assert.equal(broken.ok, false);
  assert.match(broken.ok ? "" : broken.reason, /could not be read/);
  assert.deepEqual(documents.load(), { running: 0, waiting: 0 });
  assert.deepEqual(await documents.read("pdf", makePdf(["Figures: 42.", "More figures."])), { ok: true, text: "Figures: 42.\n\nMore figures.", pages: 2 });
  assert.deepEqual(await documents.html(`<p>Pay.</p><script>steal()</script><img src="https://tracker.example/p.gif"><aside>Aside.</aside>`), { ok: true, text: "Pay.\n\nAside.", pages: null });
});
