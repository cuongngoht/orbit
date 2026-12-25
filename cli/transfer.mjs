#!/usr/bin/env node
// MOVE WHAT THIS PROJECT LEARNED to another machine, as one file: its architecture, its knowledge and the gaps in it, the
// playbooks generated for it, how it builds code, and the lessons of its test sessions. Never a credential, an approval, a
// session or a policy -- what is true of a machine or of a person stays with them.
//
//   node transfer.mjs list [--only=<categories>] [--drafts]
//                                     what is kept here that could leave, and what stays and why. With --only, every
//                                     record of those categories by name
//   node transfer.mjs export (--all | --only=<categories> | --skill=<id|pin> | --provides=<capability>)
//                            [--except=<records>] [--with-dependencies] [--drafts] [--output=<folder|file.orbit>]
//                            [--apply]
//                                     one package of it. Shows what would be in it; --apply writes the file, in this
//                                     project's room of the machine store unless --output names another place, and never
//                                     inside a repository. --with-dependencies brings what the records need along;
//                                     --except leaves records out by the id `list --only` names them by
//   node transfer.mjs inspect <file> [--only=<categories>]
//                                     what a package is, whose project it is about, and how every record in it compares
//                                     with what is here
//   node transfer.mjs verify <file>   whether it is whole, and every record in it held to its owner's rules
//   node transfer.mjs import <file> [--only=… | --skill=… | --provides=…] [--with-dependencies] [--strategy=<name>]
//                            [--dry-run | --apply] [--plan=<id>] [--map=<project>] [--human] [--reuse-skills]
//                                     shows what it would do, under a plan's id; --apply does it, and --plan refuses when
//                                     anything moved since that plan was shown. What lands is unverified context and
//                                     inactive drafts; what is here is kept
//   node transfer.mjs import <transfer> --apply
//                                     finish an import that stopped part-way, as it was planned
//   node transfer.mjs history         every transfer of this project
//   node transfer.mjs status <transfer>
//                                     what one came to: what it wrote and still stands, what it left alone, what waits
//   node transfer.mjs rollback <transfer>
//                                     take back what an import wrote and nobody has changed since
//
// Categories: architecture, knowledge, gaps, skills, engineering, lessons. Every command takes --json.
//
// Strategies: preserve-local (the default) adds what is missing and refreshes only what an earlier import brought · skip
// adds only what is missing and fresh · merge also keeps what the two sides disagree about, beside each other · review
// writes nothing and shows every row · replace lets the package's word win, and is a person's to ask for.
//
// Two things are asked of a person at a terminal of their own (--human, who types the plan's id back): an import from a
// project this one cannot be recognised as (--map), and --strategy=replace.
//
// A package is neither encrypted nor signed: whoever holds the file can read it, and nothing in it is believed for having
// been imported. Nothing here reaches a network, runs anything out of a package, or registers or activates a playbook.
//
// Exit 0 = done, a preview included · 1 = `verify` found a record that breaks a rule · 2 = REFUSED · 3 = BLOCKED.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resourceFactory } from "../skills/orbit-learn/hosts/resources.mjs";
import { commandEnvironment } from "../skills/orbit-learn/hosts/settings.mjs";
import { transferWorld } from "../skills/orbit-transfer/bind.mjs";
import { engined, enginedDeep } from "../src/engined.mjs";
import { printable, printableJson } from "../src/printable.mjs";
import { command } from "../src/project/command.mjs";
import { COMMANDS } from "../src/transfer/index.mjs";
import { sayImport } from "../src/transfer/views.mjs";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Any command of Orbit's may be told which host it runs in (skills/orbit-learn/hosts/settings.mjs reads that), and it is
// no word of what was asked for.
const HOST = /^--(host|protocol)=/;
const [cmd, ...args] = process.argv.slice(2).filter((a) => !HOST.test(a));

async function main() {
  const entry = Object.hasOwn(COMMANDS, cmd ?? "") ? COMMANDS[cmd] : null;
  if (!entry) return help();
  const result = await entry.run(await worldHere(), args);
  console.log(args.includes("--json") ? printableJson(JSON.stringify(enginedDeep(result, PLUGIN_ROOT), null, 2)) : shown(entry.say(result)));
  process.exitCode = entry.code?.(result) ?? 0;
}

const shown = (text) => printable(engined(text, PLUGIN_ROOT));

async function worldHere() {
  const env = commandEnvironment(process.env, process.argv);
  return transferWorld(env, { cwd: process.cwd(), pluginRoot: PLUGIN_ROOT, nativeFactory: await resourceFactory(env), door: "terminal", actor: actorAt });
}

// What this terminal can establish: that it is one, and that what was typed back is the plan's id. Who typed it, it cannot
// tell (src/transfer/import.mjs).
async function actorAt(planId, preview) {
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const human = args.includes("--human");
  return { door: "terminal", human, tty, confirmed: human && tty ? await typed(planId, preview) : null };
}

async function typed(planId, preview) {
  console.log(shown(sayImport(preview)));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(`\ntype ${planId} to import this: `)).trim(); }
  finally { rl.close(); }
}

function help() {
  const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
  const end = lines.findIndex((l) => !l.startsWith("//"));
  console.log(lines.slice(0, end).join("\n"));
}

command(main);
