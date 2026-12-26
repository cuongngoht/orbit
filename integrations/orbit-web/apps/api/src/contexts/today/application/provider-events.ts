// A PROVIDER'S EVENT WAKES A READING (Orbit Today, F2). A webhook the account set up for its automation says that something
// happened in a repository or a project: if Today watches it, it is read again now, with the person's own sign-in --
// whatever the event says of what happened is not taken from it. Without any webhook every source is read at its interval,
// so Orbit Web needs no address the providers can reach.
import { Inject, Injectable } from "@nestjs/common";
import type { ProviderSignal, ProviderSignalListener } from "../../automation/application/provider-signals.port.js";
import { CLOCK, type Clock } from "../../shared/application/clock.js";
import { githubRepositoryScope } from "../domain/scopes.js";
import { TodaySourceRepository } from "../infrastructure/sources.repository.js";
import { TODAY_ACTOR } from "./source-reading.js";
import { TodaySyncRunner } from "./sync-runner.js";

// A source read less than this ago is read again once it has passed: a push, its review and its checks are one reading.
const REST_MS = 60_000;

// The GitHub events that can change what is a person's: an issue's assignees, a pull request's reviewers, head and state.
const GITHUB_EVENTS = ["issues", "pull_request", "pull_request_review"];

type Places = Parameters<TodaySourceRepository["woken"]>[1];

function placesOf(s: ProviderSignal): Places | null {
  if (s.provider === "github") return s.repositoryId !== null && GITHUB_EVENTS.includes(s.eventType) ? { scopeKeys: [githubRepositoryScope(Number(s.repositoryId))], azureIds: [] } : null;
  const id = s.eventType.startsWith("workitem.") ? s.projectId : s.eventType.startsWith("git.pullrequest.") ? s.repositoryId : null;
  return id === null ? null : { scopeKeys: [], azureIds: [id] };
}

@Injectable()
export class TodayProviderEvents implements ProviderSignalListener {
  constructor(
    @Inject(TodaySourceRepository) private readonly sources: TodaySourceRepository,
    @Inject(TodaySyncRunner) private readonly runner: TodaySyncRunner,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async heard(s: ProviderSignal): Promise<void> {
    const at = placesOf(s);
    if (at === null) return;
    const { orbitId } = s;
    for (const { connectionId, sourceIds } of await this.sources.woken(orbitId, at, this.clock.now().toISOString(), REST_MS)) {
      await this.runner.soon({ orbitId, connectionId, reason: "webhook", by: TODAY_ACTOR, correlationId: `event:${s.eventId}`, sourceIds });
    }
  }
}
