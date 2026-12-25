// TWO COMPUTERS that share nothing but a repository: each has its own user, home folder, machine store and checkout
// path, and they never see one another's disk. What passes between them passes as one file, the way a person carries it.
//
// The repositories are real and so is git; the remote is only a NAME (`git.example.test` resolves nowhere), because
// what a transfer asks of a remote is what it is called. Nothing here is made until a test asks for it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { factoryPort } from "../../skills/orbit-help/factory.mjs";
import { effectiveOf } from "../../src/automation/settings.mjs";
import { realIo } from "../../src/store/io.mjs";
import { sealed } from "../home.mjs";
import { GOOD, PLAYBOOK_ID } from "./playbook.mjs";

const ENGINE = fileURLToPath(new URL("../..", import.meta.url));

export const REMOTE = "https://git.example.test/team/product.git";

const AS = ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false"];

export const gitIn = (root, ...args) => execFileSync("git", ["-C", root, ...AS, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const PRODUCT = {
  "package.json": JSON.stringify({ name: "product", version: "1.0.0", dependencies: { express: "^4.0.0" } }, null, 2),
  "README.md": "# a product\n",
  "src/orders/create.mjs": "export const create = () => 1;\n",
  "src/orders/refund.mjs": "export const refund = () => 2;\n",
  "src/billing/invoice.mjs": "export const invoice = () => 3;\n",
  "docs/kiến-trúc.md": "# Kiến trúc\nĐơn hàng gọi thanh toán.\n",
};

export function written(root, files) {
  for (const [path, text] of Object.entries(files)) put(join(root, path), text);
}

function put(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export function committed(root, message = "a change") {
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-qm", message, "--allow-empty");
  return gitIn(root, "rev-parse", "HEAD");
}

// A repository of its own, with one commit: the upstream both machines clone.
export function repositoryAt(root, files = PRODUCT, message = "the first commit") {
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  written(root, files);
  committed(root, message);
  return root;
}

// One computer. `at` is where its owner keeps the checkout, under their own home.
export function machineAt(room, { user, at, upstream, remote = REMOTE, clone = [] }) {
  const home = join(room, user, "home", user);
  const checkout = join(home, at);
  mkdirSync(dirname(checkout), { recursive: true });
  execFileSync("git", ["clone", "-q", "--no-local", ...clone, upstream, checkout], { stdio: ["ignore", "pipe", "pipe"] });
  return computer({ home, checkout, user }, remote);
}

function computer(where, remote) {
  if (remote) gitIn(where.checkout, "remote", "set-url", "origin", remote);
  if (!remote) gitIn(where.checkout, "remote", "remove", "origin");
  const store = join(where.home, ".orbit", "projects");
  const env = Object.fromEntries(Object.entries(sealed({ HOME: where.home, USERPROFILE: where.home, ORBIT_STORE_DIR: store })).filter(([k]) => k !== "CLAUDE_PROJECT_DIR"));
  return { ...where, store, env, git: (...args) => gitIn(where.checkout, ...args), cli: (name, args = [], opts = {}) => spawnSync(process.execPath, [join(ENGINE, "cli", `${name}.mjs`), ...args], { cwd: where.checkout, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...opts }) };
}

export const roomOf = (name = "orbit-two-") => realpathSync.native(mkdtempSync(join(tmpdir(), name)));

export function twoMachines(files = PRODUCT, opts = {}) {
  const room = roomOf();
  const upstream = repositoryAt(join(room, "upstream"), files);
  const a = machineAt(room, { user: "alice", at: "work/product", upstream, ...opts, ...opts.a });
  const b = machineAt(room, { user: "bob", at: "Projects/sản phẩm", upstream, ...opts, ...opts.b });
  return { room, upstream, a, b, remove: () => rmSync(room, { recursive: true, force: true }) };
}

// Everything a machine keeps, byte for byte: what a look at something must leave exactly as it was.
export function keptBy(machine) {
  const under = (dir, at = "") => readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.isDirectory() ? [[`${at}${e.name}/`], ...under(join(dir, e.name), `${at}${e.name}/`)] : [[`${at}${e.name}`, readFileSync(join(dir, e.name), "base64")]]));
  return under(machine.home).filter(([path]) => !path.includes("/.git/"));
}

// ---- a machine that has worked on the project ---------------------------------------------------------------------------

const FACTS = [
  { kind: "node", key: "component:orders", nodeKind: "component", name: "orders", statement: "Orders places and refunds what a customer buys", scope: ["src/orders"], evidence: ["src/orders/create.mjs"], source: "repository", confidence: "possible" },
  { kind: "node", key: "component:billing", nodeKind: "component", name: "billing", statement: "Billing writes the invoice — hoá đơn", scope: ["src/billing", "docs/kiến-trúc.md"], evidence: ["src/billing/invoice.mjs", "docs/kiến-trúc.md"], source: "repository", confidence: "possible" },
];

const CLAIMS = [
  { subject: "orders", relation: "calls", object: "billing", because: "create.mjs asks billing for an invoice", source: "repository", strength: "observed", evidence: ["src/orders/create.mjs"], scope: ["src/orders"] },
  { subject: "refund", relation: "requires-capability", object: "ledger.inspect", because: "a refund is proved in the ledger", source: "repository", strength: "observed", evidence: ["src/orders/refund.mjs"], scope: ["src/orders"] },
];

const PRACTICES = [
  { kind: "convention", key: "one-operation-one-file", statement: "Each operation of orders is a file of its own — mỗi thao tác một tệp", scope: ["src/orders"], evidence: ["src/orders/create.mjs", "src/orders/refund.mjs"], source: "repository", strength: "observed", because: "create and refund are each one file" },
];

// The runs two of this project's machines recorded, on a day each: what a lesson is made of. Each names its machine, as a
// run does -- and nothing that leaves may.
export const RUNNERS = ["kiosk-berlin", "laptop-hanoi"];

const runsOn = (days) => days.map((day, i) => ({ at: `2026-12-0${day}T09:00:00.000Z`, host: RUNNERS[i], case: "refund-order", status: "FAIL", done: 2, of: 5, failedStep: { i: 3, do: "click", on: "orders/Refund" } }));

const PROVIDED = (capability) => ({ capability, outcome: "provided", met: true, status: "selected", provider: { kind: "builtin", id: "orbit", key: "orbit:x", ownership: "plugin" }, why: "Orbit provides it" });

const lines = (machine, name, rows) => ((file) => (writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n")), file))(join(machine.home, name));

export const said = (machine, name, args) => ((r) => {
  if (r.status !== 0) throw new Error(`${name} ${args.join(" ")} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
})(machine.cli(name, args));

// Taught the way it is in life: each room through its own command, and the playbook through the factory a workflow uses.
export async function worked(machine) {
  said(machine, "architecture", ["ensure"]);
  said(machine, "architecture", ["record", lines(machine, "facts.jsonl", FACTS)]);
  said(machine, "knowledge", ["record", lines(machine, "claims.jsonl", CLAIMS)]);
  said(machine, "knowledge", ["verify", "--subject=refund", "--purpose=verification"]);
  said(machine, "engineering", ["record", lines(machine, "practices.jsonl", PRACTICES)]);
  learned(machine);
  await registeredOn(machine);
  return machine;
}

export const roomIn = (machine) => join(machine.store, readdirSync(machine.store).find((name) => name.startsWith("repo-") || name.startsWith("prj-") || !["control", "state"].includes(name)));

export function learned(machine, days = [1, 2]) {
  const at = machine.git("rev-parse", "--short", "HEAD");
  for (const run of runsOn(days)) put(join(roomIn(machine), "runs", `${run.host}.jsonl`), `${JSON.stringify({ ...run, fe_commit: at })}\n`);
  said(machine, "learn", ["analyse"]);
  said(machine, "learn", ["remember", "case:refund-order", "Seed the ledger first — nạp sổ cái trước", "--not=on a fresh database"]);
}

async function registeredOn(machine) {
  const f = factoryPort({ paths: { storeRoot: roomIn(machine) }, io: realIo() }, () => effectiveOf([{ by: "machine", content: { skillFactory: { reuseFirst: false } } }]).values, PROVIDED);
  const { id } = await f.scaffold({ provides: "release.checklist.verification", task: "tsk-0123456789ab" });
  f.put({ id, name: "SKILL.md", text: GOOD.replaceAll(PLAYBOOK_ID, id), needs: ["project.context", "repository.read"] });
  const r = await f.register(id);
  if (!r.ok) throw new Error(JSON.stringify(r.findings));
}
