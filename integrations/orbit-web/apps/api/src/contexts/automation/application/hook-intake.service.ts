// A SOURCE'S WEBHOOK (0.8.2, POST /api/v1/hooks/:sourceId): an outside system tells the account that something happened,
// signed with the secret Orbit Web made for that source. Nothing here decides anything or makes work: an event that is
// taken is KEPT -- once per (source, the event's own id) -- and one evaluation of it is queued in the same transaction
// (the trigger rules decide what it starts, later, under the account's grants and policy).
//
// What a request is held to, in this order (what is refused is never kept):
//
//   1. a source of this address that takes events: there, not internal, not retired      404 source_unknown
//   2. the headers its kind of source is sent with (the event's id and type, a signature) 400 hook_invalid
//      (an Azure DevOps hook's basic authentication is checked here, before its body)    401 signature_invalid
//   3. its body, read to its end, never past AUTOMATION_LIMITS.bodyCeilingBytes            413 payload_too_large
//      (refused at once when its length says so; nor slower than a deadline)             408 hook_timeout
//   4. the signature, by the source's secret or the one it replaced while that verifies  401 signature_invalid
//   5. a generic webhook's signature time within the source's tolerance                  401 signature_stale
//   6. its source's rate, then its account's: only a signed event is counted              429 rate_limited
//
// A request that fails 1, 2, 4 or 5 is counted against the address it came from (the Enterprise API's own count of
// failures): past the limit, its failures are answered 429 instead, and each minute's first failure of an address is
// recorded. Nothing an address's failures counted is held against a request that passes: a sender behind the same proxy
// as somebody else's failures is never refused for them. A refusal never says which secret was tried or why it did not
// match.
//
// An event that passed is kept even when nothing will come of it -- so a replay is still known -- as IGNORED, saying why:
// its source is paused, it is larger than the source takes (`too_large`: its digest and size, nothing of what it said),
// it is not a JSON object (`unparseable`), or it comes from a chain of automation already as deep as one may go
// (`too_deep`: no mission may come of it). Its body is never kept, logged or shown: a digest, a size, a bounded
// projection of its fields.
//
// The same event again (its source, its id) answers 200 with the event as it stands, and is taken nowhere. Another body
// under an id a generic webhook or GitHub already sent is refused (409 event_id_reused: a sender says something new under
// a new id); an Azure DevOps event's id is its own, read from its body, so a retry of it is the same event whatever its
// bytes.
import { HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import { AUTOMATION_LIMITS, isWorkforceId, type EventProjection, type HookAnswer, type IgnoredReason } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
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
import { projectPayload } from "../domain/projection.js";
import { IncomingEventRepository } from "../infrastructure/events.repository.js";
import { readBody, tooLarge, type BodyReading, type HookRequest } from "../infrastructure/hook-body.js";
import { azureEventOf, MAX_DEPTH, readHeaders, sameHex, sameSecret, withinTolerance, type HeaderReading } from "../infrastructure/signatures.js";
import { sourceSecretBinding } from "../infrastructure/source-secrets.js";
import { EventSourceRepository, type HookSource } from "../infrastructure/sources.repository.js";
import { EventKeeper } from "./event-keeper.js";

const MINUTE_MS = 60_000;

export interface TakenEvent extends HookAnswer {
  // A new event (202); else the same event again (200).
  created: boolean;
}

const unmapped = (address: string): string => (address.startsWith("::ffff:") ? address.slice(7) : address);

@Injectable()
export class HookIntakeService {
  private readonly logger = new Logger("HookIntake");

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
  ) {}

  async take(sourceId: string, req: HookRequest): Promise<TakenEvent> {
    const src = isWorkforceId(sourceId) ? await this.sources.forHook(sourceId) : null;
    if (src === null || src.kind === "internal" || src.state === "retired") return this.failed(req, "source_unknown", HttpStatus.NOT_FOUND, "No event source takes events at this address.");
    const h = readHeaders(src.kind, req.headers);
    if (h.problem !== null) return this.failed(req, "hook_invalid", HttpStatus.BAD_REQUEST, h.problem);
    const secrets = this.secretsOf(src, Date.now());
    // Basic authentication is checked before a body is read: nothing an unsigned sender sends is read through.
    if (src.kind === "azure_devops" && !secrets.some((secret) => sameSecret(h.password ?? "", secret))) return this.unsigned(req);
    if (req.contentLength !== null && req.contentLength > AUTOMATION_LIMITS.bodyCeilingBytes) {
      req.stop("close");
      throw tooLarge();
    }
    const body = await readBody(req, { keep: src.settings.maxBodyBytes, secrets: src.kind === "azure_devops" ? [] : secrets, prefix: h.generic !== null ? `${h.generic.t}.` : "" });
    if (!signedBy(src, h, body)) return this.unsigned(req);
    if (h.generic !== null && !withinTolerance(h.generic.t, Date.now(), src.settings.toleranceSeconds)) {
      return this.failed(req, "signature_stale", HttpStatus.UNAUTHORIZED, `The signature's time is more than ${src.settings.toleranceSeconds} s from this server's: sign the event as you send it.`);
    }
    const at = new Date().toISOString();
    this.within(await this.rates.count(src.accountId, `hook:${src.id}`, at, { limit: this.config.enterpriseApi.hooksPerSourcePerMinute, windowMs: MINUTE_MS }), "events from this source");
    this.within(await this.rates.count(src.accountId, "hooks", at, { limit: this.config.enterpriseApi.perAccountPerMinute, windowMs: MINUTE_MS }), "events for this account");
    return this.keep(src, h, body, at);
  }

  // The source's secret, and the one it replaced while that still verifies. A secret that cannot be opened (the secrets
  // key changed, or is gone) verifies nothing -- the operator is told, never the sender.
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
        this.logger.warn(`event source ${src.id}: its signing secret cannot be opened with this Orbit Web's secrets key (${err.message}); its events are refused until the owner makes it a new one`);
      }
    }
    return out;
  }

  // The event, kept once; its evaluation queued with it.
  private async keep(src: HookSource, h: HeaderReading, body: BodyReading, at: string): Promise<TakenEvent> {
    const parsed = body.kept === null ? undefined : parseJson(body.kept);
    const azure = src.kind === "azure_devops" && parsed !== undefined ? azureEventOf(parsed) : null;
    // An Azure DevOps event names itself in its body: one whose body could not be read is known by its digest.
    const externalEventId = src.kind === "azure_devops" ? (azure?.externalEventId ?? `sha256:${body.digest}`) : (h.externalEventId as string);
    const eventType = src.kind === "azure_devops" ? (azure?.eventType ?? "unknown") : (h.eventType as string);
    const projection: EventProjection | null = parsed === undefined ? null : projectPayload(parsed);
    const ignored: IgnoredReason | null =
      src.state === "paused" ? "source_paused" : body.kept === null ? "too_large" : projection === null ? "unparseable" : h.causalDepth > MAX_DEPTH ? "too_deep" : null;
    const id = randomUUID();
    return this.db.tx(async () => {
      const created = await this.keeper.keep({
        id,
        accountId: src.accountId,
        sourceId: src.id,
        sourceRevision: src.revision,
        externalEventId,
        eventType,
        occurredAt: azure?.occurredAt ?? null,
        receivedAt: at,
        payloadDigest: body.digest,
        payloadBytes: body.bytes,
        projection,
        correlationId: h.correlationId,
        causalDepth: h.causalDepth,
        state: ignored === null ? "received" : "ignored",
        ignoredReason: ignored,
      });
      if (!created) return this.again(src, externalEventId, body.digest);
      await this.outbox.touched(src.accountId, ["automation"]);
      return { eventId: id, state: ignored === null ? "received" : "ignored", duplicate: false, created: true };
    });
  }

  // The same event again: answered as it stands. Another body under its id is refused -- but an Azure DevOps event's.
  private async again(src: HookSource, externalEventId: string, digest: string): Promise<TakenEvent> {
    const prior = await this.events.byExternalId(src.accountId, src.id, externalEventId);
    if (prior === null) throw new ApiError(HttpStatus.CONFLICT, "event_id_reused", "This source already sent an event under this id.");
    if (prior.payloadDigest !== digest && src.kind !== "azure_devops") throw new ApiError(HttpStatus.CONFLICT, "event_id_reused", "This source already sent a different event under this id: send a new event under a new id.", { eventId: prior.id });
    return { eventId: prior.id, state: prior.state, duplicate: true, created: false };
  }

  private within(answer: RateAnswer, what: string): void {
    if (answer.allowed) return;
    throw limited("rate_limited", `Too many ${what}: try again in ${answer.retryAfterSeconds} s.`, answer.retryAfterSeconds);
  }

  private unsigned(req: HookRequest): Promise<never> {
    return this.failed(req, "signature_invalid", HttpStatus.UNAUTHORIZED, "The event is not signed by this source's secret.");
  }

  private failureRule(): RateRule {
    return { limit: this.config.enterpriseApi.failuresPerMinute, windowMs: MINUTE_MS };
  }

  // A failure, counted against the address it came from: each minute's first is recorded, and one past the limit waits.
  private async failed(req: HookRequest, code: string, status: number, message: string): Promise<never> {
    const answer = await this.rates.count(SYSTEM_ACCOUNT_ID, `failed:${unmapped(req.address).slice(0, 64)}`, new Date().toISOString(), this.failureRule());
    if (answer.count === 1) await this.hooks.refused(contextOf({ kind: "anonymous", agentNetwork: false }), { kind: "authz", route: req.route, cause: `hook_${code}`, change: true });
    this.within(answer, "failed requests from this address");
    throw new ApiError(status, code, message);
  }
}

function signedBy(src: HookSource, h: HeaderReading, body: BodyReading): boolean {
  if (src.kind === "azure_devops") return true;
  if (h.generic !== null) return h.generic.v1.some((sig) => body.macs.some((mac) => sameHex(sig, mac)));
  return h.github !== null && body.macs.some((mac) => sameHex(h.github as string, mac));
}

// A JSON body (undefined: it is not JSON).
function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}
