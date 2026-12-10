import { describe, expect, test } from "vitest";
import type { RepositoryCatalogEntry, SourcesStatus } from "@orbit-web/contracts";
import { diagnoseUnattachedRepositories, extractMentionedRepositories, isMentionAttached } from "./repositoryMentions";

describe("extractMentionedRepositories", () => {
  test("extracts GitHub and Azure DevOps repository URLs, strips subpaths and punctuation, and deduplicates", () => {
    const brief = [
      "Audit https://github.com/cuongngoht/orbit/tree/main/integrations/orbit-web and [same repo](https://github.com/CUONGNGOHT/ORBIT.git).",
      "Also review https://dev.azure.com/contoso/Core%20Platform/_git/billing-api?version=GBmain,",
      "https://dev.azure.com/contoso/_git/docs-site,",
      "and https://fabrikam.visualstudio.com/DefaultCollection/App/_git/web-portal.",
      "Ignore https://github.com/settings/tokens and https://github.com/orgs/contoso/repositories.",
    ].join("\n");

    expect(extractMentionedRepositories(brief)).toEqual([
      { source: "github", fullName: "cuongngoht/orbit", url: "https://github.com/cuongngoht/orbit/tree/main/integrations/orbit-web" },
      { source: "azure", fullName: "contoso/Core Platform/billing-api", url: "https://dev.azure.com/contoso/Core%20Platform/_git/billing-api?version=GBmain" },
      { source: "azure", fullName: "contoso/docs-site/docs-site", url: "https://dev.azure.com/contoso/_git/docs-site" },
      { source: "azure", fullName: "fabrikam/App/web-portal", url: "https://fabrikam.visualstudio.com/DefaultCollection/App/_git/web-portal" },
    ]);
  });
});

describe("diagnoseUnattachedRepositories", () => {
  const connectedSources: SourcesStatus = {
    sources: [
      { source: "github", state: "connected", account: "octocat" },
      { source: "azure", state: "connected", account: "contoso" },
    ],
  };
  const ghMention = extractMentionedRepositories("Inspect https://github.com/octo/app");
  const azMention = extractMentionedRepositories("Inspect https://dev.azure.com/contoso/Core/_git/api");
  const registered = (over: Partial<RepositoryCatalogEntry> = {}): RepositoryCatalogEntry => ({
    id: "7c000000-0000-4000-8000-000000000001",
    source: "github",
    externalId: "octo/app",
    fullName: "octo/app",
    owner: "octo",
    project: null,
    name: "app",
    defaultBranch: "main",
    registeredBy: "owner:x",
    registeredAt: "2026-11-26T00:00:00Z",
    archivedAt: null,
    version: 1,
    ...over,
  });
  const base = { chosen: [], offered: [], delegating: false, catalog: [], sources: connectedSources, loading: false };

  test("a registered repository the employee may read, mentioned but not attached: ready to attach -- and attached, nothing is said", () => {
    const offered = [{ source: "github" as const, id: registered().id, fullName: "octo/app", readableBy: "employee" as const }];
    expect(diagnoseUnattachedRepositories({ ...base, mentions: ghMention, offered, catalog: [registered()] })).toEqual([{ kind: "ready_to_attach", mention: ghMention[0], repo: offered[0], delegating: false }]);
    // Attached by its catalog id: recognized through what was offered.
    expect(isMentionAttached(ghMention[0]!, [{ source: "github", id: registered().id, branch: null }], offered)).toBe(true);
    expect(diagnoseUnattachedRepositories({ ...base, mentions: ghMention, offered, chosen: [{ source: "github", id: registered().id, branch: null }] })).toEqual([]);
  });

  test("one the company has not registered says so -- whoever the work goes to, nothing is granted for it", () => {
    expect(diagnoseUnattachedRepositories({ ...base, mentions: ghMention })).toEqual([{ kind: "not_registered", mention: ghMention[0] }]);
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, delegating: true, catalog: [registered()] })).toEqual([{ kind: "not_registered", mention: azMention[0] }]);
  });

  test("one registered that nobody the work could go to may read: not readable, for the employee or the departments", () => {
    const azure = registered({ id: "7c000000-0000-4000-8000-000000000002", source: "azure", externalId: "9f1e", fullName: "contoso/Core/api", owner: "contoso", project: "Core", name: "api" });
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, catalog: [azure] })).toEqual([{ kind: "not_readable", mention: azMention[0], delegating: false }]);
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, delegating: true, catalog: [azure] })).toEqual([{ kind: "not_readable", mention: azMention[0], delegating: true }]);
  });

  test("a connector that is not connected is said first: nothing of it can be brought in", () => {
    const sources: SourcesStatus = {
      sources: [
        { source: "github", state: "connected", account: "octocat" },
        { source: "azure", state: "not_connected", account: null },
      ],
    };
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, delegating: true, sources })).toEqual([{ kind: "connector_disconnected", mention: azMention[0], delegating: true }]);
  });

  test("ready to attach for a CEO or a department too, through a department's access -- and attached by id, nothing is said", () => {
    const offered = [{ source: "azure" as const, id: "7c000000-0000-4000-8000-000000000002", fullName: "contoso/Core/api", readableBy: "department" as const }];
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, offered, delegating: true })).toEqual([{ kind: "ready_to_attach", mention: azMention[0], repo: offered[0], delegating: true }]);
    expect(diagnoseUnattachedRepositories({ ...base, mentions: azMention, offered, delegating: true, chosen: [{ source: "azure", id: offered[0]!.id, branch: null }] })).toEqual([]);
  });

  test("while the company's repositories are read, nothing is guessed; when they cannot be read, availability is unknown", () => {
    expect(diagnoseUnattachedRepositories({ ...base, mentions: ghMention, catalog: null, loading: true })).toEqual([]);
    expect(diagnoseUnattachedRepositories({ ...base, mentions: ghMention, catalog: null })).toEqual([{ kind: "unknown_availability", mention: ghMention[0], delegating: false }]);
  });
});
