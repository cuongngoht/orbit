// WHAT IS WRITTEN IN SOMETHING FOUND, READ BY ITS EMPLOYEE (0.9.1, ADR 0069). What a responsibility knows of a thing is its
// title and a few facts; what somebody wrote in it stays where it is. An AI that is asked what it is may be given that text --
// by the tool its employee would read it with, in the run it is asked in: what the employee may read, what the account's
// policy lets it, and what its responsibility says it does decide that here as they do in its work. Nothing of it is kept.
//
// What may not be read is not there, and the AI is told so. What could not be read is another matter: nobody judges a thing
// by the half of it.
import { Inject, Injectable } from "@nestjs/common";
import type { RepositoryCatalogEntry } from "@orbit-web/contracts";
import type { GovernanceContext } from "../../../modules/auth/principal.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { CONNECTOR_TOOLS, type ConnectorTools } from "../../execution/application/connector-tools.port.js";
import type { ToolAnswer } from "../../execution/application/tools.service.js";
import { rulesOf } from "../../work/domain/roles.js";
import type { Occurrence } from "../domain/occurrence.js";
import type { READS } from "../domain/reading.js";
import type { Case } from "./judging.js";

export type FindingWords = { given: string } | { without: string } | { failed: string };

interface Ask {
  action: (typeof READS)[number];
  name: string;
  args: Record<string, unknown>;
}

@Injectable()
export class FindingText {
  constructor(
    @Inject(CONNECTOR_TOOLS) private readonly tools: ConnectorTools,
    @Inject(AccessStore) private readonly catalog: AccessStore,
  ) {}

  async of(governance: GovernanceContext, { orbitId, o, r, s }: Pick<Case, "orbitId" | "o" | "r" | "s">): Promise<FindingWords> {
    const ask = askFor(o, await this.placeOf(orbitId, o));
    if (ask === null) return { without: "there is no more of it to read than what is said above." };
    if (!r.document.actions.includes(ask.action)) return { without: `its responsibility does not have it read (${ask.action}).` };
    const withheld = s.e.role === "ceo" ? rulesOf("ceo", true).connectorsDenied : null;
    if (withheld !== null) return { without: withheld };
    const a = await this.tools.call(governance, orbitId, s.e.id, ask.name, ask.args).catch((err: unknown): ToolAnswer => ({ text: err instanceof Error ? err.message : String(err), isError: true, uses: [] }));
    if (!a.isError) return { given: a.text };
    // (Refused before anybody was asked: it may not read it.)
    return a.uses === undefined ? { without: a.text } : { failed: a.text };
  }

  // Where it is, as the company's catalog says: one of its repositories says whose it is, and of which project.
  private async placeOf(orbitId: string, o: Occurrence): Promise<RepositoryCatalogEntry | null> {
    const [id] = o.repositories;
    return id === undefined ? null : this.catalog.entry(orbitId, id);
  }
}

// The one tool that reads it, and what it is asked (null: none does).
function askFor({ subject, facts }: Occurrence, at: RepositoryCatalogEntry | null): Ask | null {
  const of = (...names: string[]): Record<string, unknown> | null => (names.every((n) => facts[n] !== undefined && facts[n] !== null) ? Object.fromEntries(names.map((n) => [n, facts[n]])) : null);
  const numbered = of("number");
  if (numbered !== null && at?.source === "github" && /^github:(issue|pull):/.test(subject)) return { action: "tool.connector", name: subject.startsWith("github:issue:") ? "github_issue" : "github_pull_request", args: { repository: at.externalId, ...numbered } };
  if (numbered !== null && at?.source === "azure" && subject.startsWith("azure:work_item:")) return { action: "tool.connector", name: "azure_devops_work_item", args: { organization: at.owner, project: at.project, id: numbered.number } };
  const mail = of("mailbox", "folder", "message");
  if (mail !== null) return { action: "email.read", name: "email_read", args: mail };
  const turn = of("conversationKey", "account");
  return turn === null ? null : { action: "teams.read", name: "teams_read", args: { conversation: turn.conversationKey, account: turn.account, ...of("thread") } };
}
