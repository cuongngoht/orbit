// A SOURCE'S WEBHOOK (0.8.2, POST /api/v1/hooks/:sourceId): an outside system tells the account that something happened,
// signed with the secret Orbit Web made for that source. Nothing here decides anything or makes work: an event that is
// taken is KEPT -- once per (source, the event's own id) -- and one evaluation of it is queued in the same transaction
// (the trigger rules decide what it starts, later, under the account's grants and policy).
//
// What a request is held to, in this order (what is refused is never kept):
//
//   1. its length, when it says it is past AUTOMATION_LIMITS.bodyCeilingBytes               413 payload_too_large
//   2. a source of this address that takes events: there, not internal, not retired,
//      of an active account                                                              404 source_unknown
//   3. the headers its kind of source is sent with (the event's id and type, a signature) 400 hook_invalid
//      and its body's type: JSON -- or, from GitHub, a form with its event in `payload`   415 json_required
//      (an Azure DevOps hook's basic authentication is checked here, before its body)    401 signature_invalid
//   4. its body, read to its end, never past the ceiling                                   413 payload_too_large
//      (nor slower than a deadline)                                                      408 hook_timeout
//   5. the signature, by the source's secret or the one it replaced while that verifies  401 signature_invalid
//   6. a generic webhook's signature time within the source's tolerance                  401 signature_stale
//   7. the same event again: answered as it stands (200), before any rate -- or refused
//      when its id names another body                                                    409 event_id_reused
//   8. its source's rate, then its account's: only a new signed event is counted          429 rate_limited
//
// A request that fails 2, 3, 5 or 6 is counted against the address it came from (the Enterprise API's own count of
// failures): past the limit, its failures are answered 429 instead, and each minute's first failure of an address is
// recorded. Nothing an address's failures counted is held against a request that passes: a sender behind the same proxy
// as somebody else's failures is never refused for them. A refusal never says which secret was tried or why it did not
// match, and a request refused before its body was read to its end has its connection closed after the answer (the
// transport's, bootstrap.ts): no more of it is read.
//
// What a generic webhook's headers say the event is -- its id, its type, its depth, its correlation -- is signed with
// its body. GitHub signs its body alone (its delivery id is not signed), so a body a GitHub source already took is that
// event again under whatever delivery id it comes; Azure DevOps signs nothing (its password is the secret), and its
// event's id is its own, read from its body, so a retry of it is the same event whatever its bytes.
//
// A GitHub or an Azure DevOps event that is new and taken is also a hint to whoever reads that provider for the account
// (provider-signals.port.ts), once it is kept: where it happened, never what. It changes nothing here.
//
// An event that passed is kept even when nothing will come of it -- so a replay is still known -- as IGNORED, saying why:
// its source is paused (as it stands when the event is kept: an owner's change and an event being kept wait for each
// other), it is larger than the source takes (`too_large`: its digest and size, nothing of what it said), it is not a
// JSON object (`unparseable`), or it comes from a chain of automation already as deep as one may go (`too_deep`: no
// mission may come of it). Its body is never kept, logged or shown: a digest, a size, a bounded projection of its fields.
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import { AUTOMATION_LIMITS, isWebhookKind, isWorkforceId, type EventProjection, type HookAnswer, type IgnoredReason } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { ApiError } from "../../../common/errors.js";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { SYSTEM_ACCOUNT_ID } from "../../../infra/accounts/stores.js";
import { Db } from "../../../infra/db/db.js";
import { ApiRateStore, type RateAnswer, type RateRule } from "../../../infra/enterprise/api-keys.js";
import { SecretBox, SecretBoxError } from "../../../infra/security/secret-box.js";
import { AuthHooks } from "../../../modules/auth/auth-hooks.js";
import { contextOf } from "../../../modules/auth/principal.js";
import { limited } from "../../shared/domain.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { placeOf, type EventPlace } from "../domain/event-place.js";
import { projectPayload } from "../domain/projection.js";
import { IncomingEventRepository, type PriorEvent } from "../infrastructure/events.repository.js";
import { readBody, tooLarge, type BodyReading, type HookRequest } from "../infrastructure/hook-body.js";
import { azureEventOf, MAX_DEPTH, readHeaders, sameHex, sameSecret, withinTolerance, type HeaderReading } from "../infrastructure/signatures.js";
import { sourceSecretBinding } from "../infrastructure/source-secrets.js";
import { EventSourceRepository, type HookSource } from "../infrastructure/sources.repository.js";
import { EventKeeper } from "./event-keeper.js";
import { PROVIDER_SIGNALS, type ProviderSignal, type ProviderSignalListener } from "./provider-signals.port.js";

const MINUTE_MS = 60_000;
// How often the operator is told, per source, that its secret cannot be opened.
const WARN_EVERY_MS = 10 * MINUTE_MS;
const WARNED_SOURCES = 1_000;

export interface TakenEvent extends HookAnswer {
  // A new event (202); else the same event again (200).
  created: boolean;
}

// An event as its request says it, before it is kept.
interface EventRead {
  externalEventId: string;
  eventType: string;
  occurredAt: string | null;
  // A GitHub event's body digest: what else names it (null for any other kind's).
  bodyKey: string | null;
  projection: EventProjection | null;
  correlationId: string | null;
  causalDepth: number;
  // Why nothing may come of it whatever its source's state (null: something may).
  ignored: IgnoredReason | null;
  // The provider it is of, and where it happened there (null: another kind of source).
  place: (EventPlace & { provider: ProviderSignal["provider"] }) | null;
}

const unmapped = (address: string): string => (address.startsWith("::ffff:") ? address.slice(7) : address);
const mediaTypeOf = (headers: IncomingHttpHeaders): string => String(headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
const sourceUnknown = (): ApiError => new ApiError(HttpStatus.NOT_FOUND, "source_unknown", "No event source takes events at this address.");

@Injectable()
export class HookIntakeService {
  private readonly logger = new Logger("HookIntake");
  // When each source whose secret cannot be opened was last said to the operator.
  private readonly warned = new Map<string, number>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(SecretBox) private readonly box: SecretBox,
    @Inject(ApiRateStore) private readonly rates: ApiRateStore,
    @Inject(EventKeeper) private readonly keeper: EventKeeper,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(AuthHooks) private readonly hooks: AuthHooks,
    @Inject(PROVIDER_SIGNALS) private readonly listeners: readonly ProviderSignalListener[],
  ) {}

  async take(sourceId: string, req: HookRequest): Promise<TakenEvent> {
    if (req.contentLength !== null && req.contentLength > AUTOMATION_LIMITS.bodyCeilingBytes) {
      req.stop("close");
      throw tooLarge();
    }
    const src = isWorkforceId(sourceId) ? await this.sources.forHook(sourceId) : null;
    if (src === null || !isWebhookKind(src.kind) || src.state === "retired") return this.failed(req, sourceUnknown());
    const h = readHeaders(src.kind, req.headers);
    if (h.problem !== null) return this.failed(req, new ApiError(HttpStatus.BAD_REQUEST, "hook_invalid", h.problem));
    const form = mediaTypeOf(req.headers) === "application/x-www-form-urlencoded";
    if (form && src.kind !== "github") return this.failed(req, new ApiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "json_required", "This source's events are sent as JSON."));
    const secrets = this.secretsOf(src, Date.now());
    // Basic authentication is checked before a body is read: nothing an unsigned sender sends is read through.
    if (src.kind === "azure_devops" && !secrets.some((secret) => sameSecret(h.password ?? "", secret))) return this.unsigned(req);
    const body = await readBody(req, { keep: src.settings.maxBodyBytes, secrets: src.kind === "azure_devops" ? [] : secrets, prefix: h.signedPrefix });
    if (!signedBy(src, h, body)) return this.unsigned(req);
    if (h.generic !== null && !withinTolerance(h.generic.t, Date.now(), src.settings.toleranceSeconds)) {
      return this.failed(req, new ApiError(HttpStatus.UNAUTHORIZED, "signature_stale", `The signature's time is more than ${src.settings.toleranceSeconds} s from this server's: sign the event as you send it.`));
    }
    const event = eventOf(src, h, body, form);
    // The same event again is the event as it stands, whatever the rates: only a new event is counted.
    const prior = await this.events.prior(src.accountId, src.id, event.externalEventId, event.bodyKey);
    if (prior !== null) return again(src, prior, body.digest);
    const at = new Date().toISOString();
    this.within(await this.rates.count(src.accountId, `hook:${src.id}`, at, { limit: this.config.enterpriseApi.hooksPerSourcePerMinute, windowMs: MINUTE_MS }), "events from this source");
    this.within(await this.rates.count(src.accountId, "hooks", at, { limit: this.config.enterpriseApi.perAccountPerMinute, windowMs: MINUTE_MS }), "events for this account");
    const taken = await this.keep(src, event, body, at);
    if (taken.created && taken.state === "received" && event.place !== null) await this.told({ orbitId: src.accountId, eventType: event.eventType, eventId: taken.eventId, ...event.place });
    return taken;
  }

  // Whoever reads the provider hears of it. A hint that is lost costs a while: what it was about is read at its interval.
  private async told(signal: ProviderSignal): Promise<void> {
    for (const l of this.listeners) {
      await l.heard(signal).catch((err: unknown) => this.logger.warn(`event ${signal.eventId} woke nothing: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  // The source's secret, and the one it replaced while that still verifies. A secret that cannot be opened (the secrets
  // key changed, or is gone) verifies nothing -- the operator is told (once in a while, never once per event), never the
  // sender.
  private secretsOf(src: HookSource, nowMs: number): string[] {
    const binding = sourceSecretBinding(src.accountId, src.id);
    const sealed = [src.secretSealed, src.previousSecretSealed !== null && src.previousSecretUntil !== null && Date.parse(src.previousSecretUntil) > nowMs ? src.previousSecretSealed : null];
    const out: string[] = [];
    for (const s of sealed) {
      if (s === null) continue;
      try {
        out.push(this.box.open(s, binding));
      } catch (err) {
        if (!(err instanceof SecretBoxError)) throw err;
        if (this.toWarn(src.id, nowMs)) this.logger.warn(`event source ${src.id}: its signing secret cannot be opened with this Orbit Web's secrets key (${err.message}); its events are refused until the owner makes it a new one`);
      }
    }
    return out;
  }

  private toWarn(sourceId: string, nowMs: number): boolean {
    const last = this.warned.get(sourceId);
    if (last !== undefined && nowMs - last < WARN_EVERY_MS) return false;
    if (this.warned.size >= WARNED_SOURCES) this.warned.clear();
    this.warned.set(sourceId, nowMs);
    return true;
  }

  // The event, kept once, under its source as it stands (held until the event is kept); its evaluation queued with it.
  private async keep(src: HookSource, e: EventRead, body: BodyReading, at: string): Promise<TakenEvent> {
    const id = randomUUID();
    return this.db.tx(async () => {
      const state = (await this.sources.held(src.accountId, src.id))?.state ?? null;
      if (state === null || state === "retired") throw sourceUnknown();
      const ignored: IgnoredReason | null = state === "paused" ? "source_paused" : e.ignored;
      const created = await this.keeper.keep({
        id,
        accountId: src.accountId,
        sourceId: src.id,
        sourceRevision: src.revision,
        externalEventId: e.externalEventId,
        eventType: e.eventType,
        occurredAt: e.occurredAt,
        receivedAt: at,
        payloadDigest: body.digest,
        payloadBytes: body.bytes,
        bodyKey: e.bodyKey,
        projection: e.projection,
        correlationId: e.correlationId,
        causalDepth: e.causalDepth,
        state: ignored === null ? "received" : "ignored",
        ignoredReason: ignored,
      });
      if (!created) {
        const prior = await this.events.prior(src.accountId, src.id, e.externalEventId, e.bodyKey);
        if (prior === null) throw new ApiError(HttpStatus.CONFLICT, "event_id_reused", "This source already sent an event under this id.");
        return again(src, prior, body.digest);
      }
      await this.outbox.touched(src.accountId, ["automation"]);
      return { eventId: id, state: ignored === null ? "received" : "ignored", duplicate: false, created: true };
    });
  }

  private within(answer: RateAnswer, what: string): void {
    if (answer.allowed) return;
    throw limited("rate_limited", `Too many ${what}: try again in ${answer.retryAfterSeconds} s.`, answer.retryAfterSeconds);
  }

  private unsigned(req: HookRequest): Promise<never> {
    return this.failed(req, new ApiError(HttpStatus.UNAUTHORIZED, "signature_invalid", "The event is not signed by this source's secret."));
  }

  private failureRule(): RateRule {
    return { limit: this.config.enterpriseApi.failuresPerMinute, windowMs: MINUTE_MS };
  }

  // A failure, counted against the address it came from: each minute's first is recorded, and one past the limit waits.
  private async failed(req: HookRequest, refusal: ApiError): Promise<never> {
    const answer = await this.rates.count(SYSTEM_ACCOUNT_ID, `failed:${unmapped(req.address).slice(0, 64)}`, new Date().toISOString(), this.failureRule());
    if (answer.count === 1) await this.hooks.refused(contextOf({ kind: "anonymous", agentNetwork: false }), { kind: "authz", route: req.route, cause: `hook_${refusal.code}`, change: true });
    this.within(answer, "failed requests from this address");
    throw refusal;
  }
}

// The same event again: answered as it stands. Another body under its id is refused -- but an Azure DevOps event's,
// whose id is its own (a retry of it may be sent with other bytes).
function again(src: HookSource, prior: PriorEvent, digest: string): TakenEvent {
  if (prior.payloadDigest !== digest && src.kind !== "azure_devops") throw new ApiError(HttpStatus.CONFLICT, "event_id_reused", "This source already sent a different event under this id: send a new event under a new id.", { eventId: prior.id });
  return { eventId: prior.id, state: prior.state, duplicate: true, created: false };
}

function signedBy(src: HookSource, h: HeaderReading, body: BodyReading): boolean {
  if (src.kind === "azure_devops") return true;
  if (h.generic !== null) return h.generic.v1.some((sig) => body.macs.some((mac) => sameHex(sig, mac)));
  return h.github !== null && body.macs.some((mac) => sameHex(h.github as string, mac));
}

// The event as its request says it: an Azure DevOps event names itself in its body (one whose body could not be read
// is known by its digest); a GitHub form's event is the JSON in its `payload`.
function eventOf(src: HookSource, h: HeaderReading, body: BodyReading, form: boolean): EventRead {
  const parsed = body.kept === null ? undefined : parseJson(form ? (new URLSearchParams(body.kept.toString("utf8")).get("payload") ?? "") : body.kept.toString("utf8"));
  const azure = src.kind === "azure_devops" && parsed !== undefined ? azureEventOf(parsed) : null;
  const projection: EventProjection | null = parsed === undefined ? null : projectPayload(parsed);
  const provider = src.kind === "github" || src.kind === "azure_devops" ? src.kind : null;
  return {
    externalEventId: src.kind === "azure_devops" ? (azure?.externalEventId ?? `sha256:${body.digest}`) : (h.externalEventId as string),
    eventType: src.kind === "azure_devops" ? (azure?.eventType ?? "unknown") : (h.eventType as string),
    occurredAt: azure?.occurredAt ?? null,
    bodyKey: src.kind === "github" ? body.digest : null,
    projection,
    correlationId: h.correlationId,
    causalDepth: h.causalDepth,
    ignored: body.kept === null ? "too_large" : projection === null ? "unparseable" : h.causalDepth > MAX_DEPTH ? "too_deep" : null,
    place: provider === null ? null : { provider, ...placeOf(provider, parsed) },
  };
}

// JSON text (undefined: it is not JSON).
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
