// TWO COMPUTERS that share nothing but a repository: each has its own user, home folder, machine store and checkout
// path, and they never see one another's disk. What passes between them passes as one file, the way a person carries it.
//
// The repositories are real and so is git; the remote is only a NAME (`git.example.test` resolves nowhere), because
// what a transfer asks of a remote is what it is called. Nothing here is made until a test asks for it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sealed } from "../home.mjs";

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
