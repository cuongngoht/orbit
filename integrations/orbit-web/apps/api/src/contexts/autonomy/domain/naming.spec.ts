// A name in somebody's words means what is called that, and nothing that is only called something like it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { meant, nearTo, wasSaid, type Called } from "./naming.js";

const called = (id: string, name: string, ...also: string[]): Called => ({ id, name, also });
const REPOSITORIES = [
  called("1", "acme/tools", "tools"), called("2", "acme/storefront", "storefront"), called("3", "globex/storefront", "storefront"), called("4", "Fabrikam/Fiber/Web", "Fiber/Web", "Web"), called("5", "acme/đơn-hàng", "đơn-hàng"),
];
const PEOPLE = [called("v", "Trần Khánh Vy"), called("l", "Lê Lan"), called("m", "Nguyễn Lan"), called("d", "David")];

const is = (said: string, words: string, of = REPOSITORIES, people = false): string => {
  const m = meant(said, words, of, { inPart: people });
  return "is" in m ? m.is.id : `${m.why}: ${m.near.map((c) => c.id).join(" ")}`.trim();
};

describe("what a name means", () => {
  it("is what is called that, by its whole name or its own, in any case", () => {
    assert.deepEqual([is("acme/tools", "watch acme/tools"), is("Tools", "the Tools repository"), is("TOOLS", "TOOLS, please"), is("Web", "theo dõi repo Web.")], ["1", "1", "1", "4"]);
  });
  it("is asked back where several are called that, and where none is: nothing is taken in its place", () => {
    assert.equal(is("storefront", "the storefront repository"), "ambiguous: 2 3");
    assert.equal(is("globex/storefront", "globex/storefront"), "3");
    assert.equal(is("tool", "the tool repository"), "unknown: 1", "what comes near is offered, and never taken");
    assert.equal(is("storefrnt", "storefrnt"), "unknown: 2 3");
    assert.equal(is("payroll", "payroll"), "unknown:");
  });
  it("is the whole of what stands there, whatever part of it was named", () => {
    assert.equal(is("storefront", "only globex/storefront"), "3", "the words say which");
    assert.equal(is("tools", "see tools/readme.md"), "1");
  });
  it("is where a link leads", () => {
    for (const link of ["https://github.com/acme/tools", "https://github.com/acme/tools.git", "github.com/ACME/tools/issues?q=is%3Aopen", "git@github.com:acme/tools.git"]) assert.equal(is(link, `look at ${link}, please`), "1", link);
    for (const link of ["https://dev.azure.com/Fabrikam/Fiber/_git/Web", "https://an@dev.azure.com/Fabrikam/Fiber/_git/Web?path=/a", "https://fabrikam.visualstudio.com/Fiber/_git/Web", "git@ssh.dev.azure.com:v3/Fabrikam/Fiber/Web"]) assert.equal(is(link, link), "4", link);
    assert.equal(is("https://github.com/acme/%ZZ", "https://github.com/acme/%ZZ"), "unknown:", "one that is none breaks nothing");
  });
  it("is the same however its letters were put together, and without their marks where those were left out", () => {
    assert.deepEqual([is("đơn-hàng", "repo đơn-hàng".normalize("NFD")), is("don-hang", "repo don-hang"), is("don-hàng", "repo don-hàng")], ["5", "5", "unknown: 5"]);
  });
});

describe("whether it was said at all", () => {
  it("is not, where the words have no such name: an AI that knows one may not bring it in", () => {
    assert.equal(is("acme/tools", "watch my repositories"), "not_said: 1");
    assert.equal(is("tools", "watch the toolset"), "not_said: 1", "nor is a part of another word");
  });
  it("is, beside letters that are written without spaces, and between quotation marks", () => {
    assert.deepEqual(["Logisticsプロジェクトを監視", "「Logistics」", "dự án “Logistics”.", "(logistics)"].map((w) => wasSaid("Logistics", w)), [true, true, true, true]);
    assert.ok(!wasSaid("", "anything"));
    assert.ok(wasSaid("a.b*c", "see a.b*c") && !wasSaid("a.b*c", "see axbbc"), "no name is a pattern");
  });
});

describe("people", () => {
  it("are called by a part of their name, where nobody else is", () => {
    assert.deepEqual([is("Vy", "gửi Vy xem", PEOPLE, true), is("vy", "ask vy", PEOPLE, true), is("Khánh Vy", "Khánh Vy", PEOPLE, true), is("tran khanh vy", "tran khanh vy", PEOPLE, true)], ["v", "v", "v", "v"]);
    assert.equal(is("Lan", "nhờ Lan kiểm tra", PEOPLE, true), "ambiguous: l m");
    assert.equal(is("Lê Lan", "nhờ Lê Lan", PEOPLE, true), "l");
    assert.equal(is("Dave", "ask Dave", PEOPLE, true), "unknown: d");
    assert.equal(is("Vy", "gửi Vy", PEOPLE), "unknown: v", "and a thing by its own name only");
  });
});

it("says what comes near, the nearest first, and not everything there is", () => {
  const many = Array.from({ length: 30 }, (_, i) => called(`s${i}`, `service-${i}`));
  assert.equal(nearTo("service", many).length, 5);
  assert.deepEqual(nearTo("Logistcs", [called("a", "Logistics"), called("b", "Logs"), called("c", "Payroll")]).map((c) => c.id), ["a"]);
  const m = meant("Kho vận", "dự án Kho vận", [called("p", "Fabrikam/Kho vận API")], { beside: [called("r", "acme/kho-vận", "Kho vận")] });
  assert.deepEqual("near" in m ? [m.why, m.near.map((c) => c.id)] : m, ["unknown", ["r", "p"]], "what is called just that, and is of another kind, comes first");
});
