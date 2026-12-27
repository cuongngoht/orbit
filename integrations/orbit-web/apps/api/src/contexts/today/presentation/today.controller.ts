// ORBIT TODAY'S ROUTES (0.9.0, ADR 0067). Everything here is the signed-in person's own: the account is the session's,
// never one a request names, and an id of another account's record answers as one that does not exist.
//
//   GET    /api/today                                         what waits for the person: the first of each group, the counts of
//                                                             everything, who waits, and how much of it was read
//                                                             (?origin=&source=&kind=&state=&limit=)
//   GET    /api/today/items                                   more of one group, or of everything in turn (?group=&cursor=, and those)
//   GET    /api/today/named                                   what these are called, wherever they are named {?keys=}: those the
//                                                             person may see now
//   GET    /api/today/items/:key                              one of them: what became of it, and the missions made from it
//   POST   /api/today/items/:key/seen                         the person has seen its history {upTo} (reading alone never says so)
//   GET    /api/today/items/:key/messages                     a conversation as it is at Microsoft now; nothing of it is kept
//   POST   /api/today/items/:key/handled                      the person is done with a conversation, as far as they were shown it
//                                                             {upTo} (409 more_was_written) (today.plan.change)
//   POST   /api/today/visit                                   202  the person came to look: their conversations are looked at again
//   PATCH  /api/today/items/:key/plan             (If-Match)  what the person plans with it: pinned, a time set aside, put off,
//                                                             waiting for somebody ("0" when nothing is yet) (today.plan.change)
//   GET    /api/today/items/:key/delegation                   who could take it, and why them: departments, templates, the Factory
//   POST   /api/today/items/:key/delegation-preview           exactly what would be given {work | template, share, messages, copy};
//                                                             nothing is made
//   POST   /api/today/items/:key/delegate  (Idempotency-Key)  gives it as that preview said {..., basis}: 201 taken up, 202 queued;
//                                                             409 preview_changed with what changed (today.delegate)
//   POST   /api/today/items/:key/requirement (Idempotency-Key) 201  drafts a software requirement from it: no order, no mission
//   POST   /api/today/items/:key/link                         ties it to a mission that is there already {missionId}
//   POST   /api/today/links/:id/confirm           (If-Match)  the work goes on as it is, whatever changed of the item {upTo}
//   POST   /api/today/links/:id/end               (If-Match)  lets go of a link the person made
//   GET    /api/today/missions/:missionId                     which items a mission came from, and what of them went with it
//   PUT    /api/today/pins                                    the pinned, in the order the person wants them {keys} (today.plan.change)
//   GET    /api/today/reminders                               what was told and not read, what could not be checked, a new briefing
//   POST   /api/today/reminders/read                          the person has read these {ids}
//   GET    /api/today/briefings                               the briefings, the last first (?cursor=)
//   GET    /api/today/briefings/:period                       one day's: what it names is looked up as it is read
//   POST   /api/today/briefings/:period/read                  the person has read it
//   GET    /api/today/preferences                             how the account's day runs; before a first save, what Orbit suggests
//   PUT    /api/today/preferences                 (If-Match)  all of them, replaced ("0" before the first save) (today.plan.change)
//   GET    /api/today/connections                             who the person is at each provider, and a sign-in under way
//   POST   /api/today/connections/:provider/sign-in           starts the provider's own sign-in {tenant, replace}
//   GET    /api/today/connections/:provider/sign-in           how it stands (its address and code: only for the browser that started it)
//   POST   /api/today/connections/:provider/sign-in/cancel
//   POST   /api/today/microsoft/sign-in                       a Teams account of the person's: where to sign in at Microsoft {loginHint,
//                                                             connectionId, channels, sending}, to add one, to sign in to that
//                                                             one again, or to let its channels be read or messages be sent too
//   POST   /api/today/microsoft/sign-in/finish                what Microsoft sent the browser back with {state, code | error}
//   POST   /api/today/connections/:id/orbit-sign-in           whether that Teams account signs them in to Orbit Web too {on, password}
//   POST   /api/today/connections/:id/stop-sending (If-Match) that Teams account sends nothing any more
//   POST   /api/today/connections/:id/check                   asks the provider now who it is and what it still reads
//   POST   /api/today/connections/:id/disconnect  (If-Match)  ends it: its sign-in is deleted, its reads stop
//   GET    /api/today/connections/:id/scopes                  what can be watched with it (?organization=&cursor=)
//   GET    /api/today/connections/:id/preview                 what is the person's in one scope now, before it is chosen
//                                                             (?kind=&organization=&project=&name=&scopeKey=); nothing is kept
//   GET    /api/today/sources                                 what is watched
//   POST   /api/today/sources                                 watches the scopes {connectionId, scopes}, each read at the provider first
//   PATCH  /api/today/sources/:id                 (If-Match)  how often it is read {syncMinutes}
//   POST   /api/today/sources/:id/pause|resume|confirm|remove (If-Match)
//   POST   /api/today/sources/:id/retry           (If-Match)  202  reads it now; one whose access was lost is asked for first
//   POST   /api/today/sync                                    202  reads now {connectionId, sourceIds}: all that is watched when neither
//                                                             is named, each connection by itself
//   GET    /api/today/sync-runs                               the readings, the last asked for first (?connectionId=&cursor=&limit=)
//   GET    /api/today/sync-runs/:id                           one of them: how far it is, what became of each source
// Every change of a connection or a source is `today.source.manage`, a person's alone; a reading is `today.sync`.
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import {
  IDEMPOTENCY_HEADER,
  type ChosenTodaySources,
  type HandledTodayConversation,
  type StartedMicrosoftSignIn,
  type TodayBoard,
  type TodayBriefingPage,
  type TodayBriefingSummary,
  type TodayBriefingView,
  type TodayConnectionsView,
  type TodayConnectionView,
  type TodayConversationView,
  type TodayDelegationChoices,
  type TodayDelegationPreview,
  type TodayItemDetail,
  type TodayItemPage,
  type TodayLinkChanged,
  type TodayMissionSources,
  type TodayNamed,
  type TodayNotices,
  type TodayPins,
  type TodayPlanChanged,
  type TodayPreferencesView,
  type TodayScopePage,
  type TodayScopePreview,
  type TodaySeen,
  type TodaySignInView,
  type TodaySourceRetried,
  type TodaySourceView,
  type TodaySyncAccepted,
  type TodaySyncRunPage,
  type TodaySyncRunView,
  type TodayVisited,
} from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion, sendStored } from "../../shared/presentation/http.js";
import { TodayBoardService } from "../application/board.service.js";
import { TodayBriefingsService } from "../application/briefings.service.js";
import { TodayConnectionsService } from "../application/connections.service.js";
import { TodayConversationsService } from "../application/conversations.service.js";
import { TodayDelegationService } from "../application/delegation.service.js";
import { TodayLinksService } from "../application/links.service.js";
import { TodayNoticesService } from "../application/notices.service.js";
import { TodayPlanService } from "../application/plan.service.js";
import { TodayPreferencesService } from "../application/preferences.service.js";
import { TodaySignInService } from "../application/sign-in.service.js";
import { TodaySourcesService } from "../application/sources.service.js";
import { TodaySyncService } from "../application/sync.service.js";
import { TeamsSignInService } from "../application/teams-sign-in.service.js";

@Controller("today")
export class TodayController {
  constructor(
    @Inject(TodayBoardService) private readonly today: TodayBoardService,
    @Inject(TodayPlanService) private readonly plans: TodayPlanService,
    @Inject(TodayConversationsService) private readonly conversations: TodayConversationsService,
    @Inject(TodayDelegationService) private readonly delegation: TodayDelegationService,
    @Inject(TodayLinksService) private readonly links: TodayLinksService,
    @Inject(TodayNoticesService) private readonly reminders: TodayNoticesService,
    @Inject(TodayBriefingsService) private readonly briefings: TodayBriefingsService,
    @Inject(TodayPreferencesService) private readonly preferences: TodayPreferencesService,
    @Inject(TodayConnectionsService) private readonly connections: TodayConnectionsService,
    @Inject(TodaySignInService) private readonly signIns: TodaySignInService,
    @Inject(TeamsSignInService) private readonly teams: TeamsSignInService,
    @Inject(TodaySourcesService) private readonly sources: TodaySourcesService,
    @Inject(TodaySyncService) private readonly sync: TodaySyncService,
  ) {}

  @Get()
  board(@Query() query: Record<string, unknown>): Promise<TodayBoard> {
    return this.today.board(ownerActor(), query);
  }

  @Get("items")
  listItems(@Query() query: Record<string, unknown>): Promise<TodayItemPage> {
    return this.today.page(ownerActor(), query);
  }

  @Get("named")
  listNamed(@Query() query: Record<string, unknown>): Promise<TodayNamed> {
    return this.today.named(ownerActor(), query);
  }

  @Get("items/:key")
  readItem(@Param("key") key: string): Promise<TodayItemDetail> {
    return this.today.item(ownerActor(), key);
  }

  @Post("items/:key/seen")
  @HttpCode(HttpStatus.OK)
  itemSeen(@Param("key") key: string, @Body() body: unknown): Promise<TodaySeen> {
    return this.today.seen(ownerActor(), key, body);
  }

  @Get("items/:key/messages")
  readMessages(@Param("key") key: string): Promise<TodayConversationView> {
    return this.conversations.messages(ownerActor(), key);
  }

  @Post("items/:key/handled")
  @HttpCode(HttpStatus.OK)
  itemHandled(@Param("key") key: string, @Body() body: unknown): Promise<HandledTodayConversation> {
    return this.conversations.handled(ownerActor(), key, body);
  }

  @Post("visit")
  @HttpCode(HttpStatus.ACCEPTED)
  visit(): Promise<TodayVisited> {
    return this.conversations.visit(ownerActor());
  }

  @Patch("items/:key/plan")
  changePlan(@Param("key") key: string, @Body() body: unknown, @Req() req: Request): Promise<TodayPlanChanged> {
    return this.plans.change(ownerActor(), key, body, expectedVersion(req));
  }

  @Get("items/:key/delegation")
  readReceivers(@Param("key") key: string): Promise<TodayDelegationChoices> {
    return this.delegation.choices(ownerActor(), key);
  }

  @Post("items/:key/delegation-preview")
  @HttpCode(HttpStatus.OK)
  previewDelegation(@Param("key") key: string, @Body() body: unknown): Promise<TodayDelegationPreview> {
    return this.delegation.preview(ownerActor(), key, body);
  }

  @Post("items/:key/delegate")
  async delegate(@Param("key") key: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.delegation.delegate(ownerActor(), key, body, req.header(IDEMPOTENCY_HEADER)));
  }

  @Post("items/:key/requirement")
  async draftRequirement(@Param("key") key: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.delegation.requirement(ownerActor(), key, body, req.header(IDEMPOTENCY_HEADER)));
  }

  @Post("items/:key/link")
  @HttpCode(HttpStatus.OK)
  linkMission(@Param("key") key: string, @Body() body: unknown): Promise<TodayLinkChanged> {
    return this.links.link(ownerActor(), key, body);
  }

  @Post("links/:id/confirm")
  @HttpCode(HttpStatus.OK)
  confirmLink(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TodayLinkChanged> {
    return this.links.confirm(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("links/:id/end")
  @HttpCode(HttpStatus.OK)
  endLink(@Param("id") id: string, @Req() req: Request): Promise<TodayLinkChanged> {
    return this.links.end(ownerActor(), id, expectedVersion(req));
  }

  @Get("missions/:missionId")
  readMissionSources(@Param("missionId") missionId: string): Promise<TodayMissionSources> {
    return this.links.ofMission(ownerActor(), missionId);
  }

  @Put("pins")
  orderPins(@Body() body: unknown): Promise<TodayPins> {
    return this.plans.order(ownerActor(), body);
  }

  @Get("reminders")
  listReminders(): Promise<TodayNotices> {
    return this.reminders.notices(ownerActor());
  }

  @Post("reminders/read")
  @HttpCode(HttpStatus.OK)
  remindersRead(@Body() body: unknown): Promise<TodayNotices> {
    return this.reminders.read(ownerActor(), body);
  }

  @Get("briefings")
  listBriefings(@Query("cursor") cursor?: string): Promise<TodayBriefingPage> {
    return this.briefings.list(ownerActor(), cursor);
  }

  @Get("briefings/:period")
  readBriefing(@Param("period") period: string): Promise<TodayBriefingView> {
    return this.briefings.one(ownerActor(), period);
  }

  @Post("briefings/:period/read")
  @HttpCode(HttpStatus.OK)
  briefingRead(@Param("period") period: string): Promise<TodayBriefingSummary> {
    return this.briefings.read(ownerActor(), period);
  }

  @Get("preferences")
  readPreferences(): Promise<TodayPreferencesView> {
    return this.preferences.get(ownerActor());
  }

  @Put("preferences")
  savePreferences(@Body() body: unknown, @Req() req: Request): Promise<TodayPreferencesView> {
    return this.preferences.save(ownerActor(), body, expectedVersion(req));
  }

  @Get("connections")
  listConnections(): Promise<TodayConnectionsView> {
    return this.connections.list(ownerActor());
  }

  @Post("connections/:provider/sign-in")
  startSignIn(@Param("provider") provider: string, @Body() body: unknown): Promise<TodaySignInView> {
    return this.signIns.start(ownerActor(), provider, body);
  }

  @Get("connections/:provider/sign-in")
  readSignIn(@Param("provider") provider: string): Promise<TodaySignInView> {
    return this.signIns.read(ownerActor(), provider);
  }

  @Post("connections/:provider/sign-in/cancel")
  @HttpCode(HttpStatus.OK)
  cancelSignIn(@Param("provider") provider: string): TodaySignInView {
    return this.signIns.cancel(ownerActor(), provider);
  }

  @Post("microsoft/sign-in")
  startTeams(@Body() body: unknown): Promise<StartedMicrosoftSignIn> {
    return this.teams.start(ownerActor(), body);
  }

  @Post("microsoft/sign-in/finish")
  @HttpCode(HttpStatus.OK)
  finishTeams(@Body() body: unknown): Promise<TodayConnectionView> {
    return this.teams.finish(ownerActor(), body);
  }

  @Post("connections/:id/orbit-sign-in")
  @HttpCode(HttpStatus.OK)
  signsIn(@Param("id") id: string, @Body() body: unknown): Promise<TodayConnectionsView> {
    return this.connections.signsIn(ownerActor(), id, body);
  }

  @Post("connections/:id/stop-sending")
  @HttpCode(HttpStatus.OK)
  stopSending(@Param("id") id: string, @Req() req: Request): Promise<TodayConnectionView> {
    return this.connections.stopSending(ownerActor(), id, expectedVersion(req));
  }

  @Post("connections/:id/check")
  @HttpCode(HttpStatus.OK)
  checkConnection(@Param("id") id: string): Promise<TodayConnectionView> {
    return this.connections.check(ownerActor(), id);
  }

  @Post("connections/:id/disconnect")
  @HttpCode(HttpStatus.OK)
  disconnect(@Param("id") id: string, @Req() req: Request): Promise<TodayConnectionView> {
    return this.connections.disconnect(ownerActor(), id, expectedVersion(req));
  }

  @Get("connections/:id/scopes")
  listScopes(@Param("id") id: string, @Query("organization") organization?: string, @Query("cursor") cursor?: string): Promise<TodayScopePage> {
    return this.sources.scopes(ownerActor(), id, { organization, cursor });
  }

  @Get("connections/:id/preview")
  previewScope(@Param("id") id: string, @Query() query: Record<string, unknown>): Promise<TodayScopePreview> {
    return this.sources.preview(ownerActor(), id, query);
  }

  @Get("sources")
  listSources(): Promise<TodaySourceView[]> {
    return this.sources.list(ownerActor());
  }

  @Post("sources")
  @HttpCode(HttpStatus.OK)
  chooseSources(@Body() body: unknown): Promise<ChosenTodaySources> {
    return this.sources.choose(ownerActor(), body);
  }

  @Patch("sources/:id")
  changeSource(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<TodaySourceView> {
    return this.sources.change(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("sources/:id/pause")
  @HttpCode(HttpStatus.OK)
  pauseSource(@Param("id") id: string, @Req() req: Request): Promise<TodaySourceView> {
    return this.sources.pause(ownerActor(), id, expectedVersion(req));
  }

  @Post("sources/:id/resume")
  @HttpCode(HttpStatus.OK)
  resumeSource(@Param("id") id: string, @Req() req: Request): Promise<TodaySourceView> {
    return this.sources.resume(ownerActor(), id, expectedVersion(req));
  }

  @Post("sources/:id/confirm")
  @HttpCode(HttpStatus.OK)
  confirmSource(@Param("id") id: string, @Req() req: Request): Promise<TodaySourceView> {
    return this.sources.confirm(ownerActor(), id, expectedVersion(req));
  }

  @Post("sources/:id/remove")
  @HttpCode(HttpStatus.OK)
  removeSource(@Param("id") id: string, @Req() req: Request): Promise<TodaySourceView> {
    return this.sources.remove(ownerActor(), id, expectedVersion(req));
  }

  @Post("sources/:id/retry")
  @HttpCode(HttpStatus.ACCEPTED)
  retrySource(@Param("id") id: string, @Req() req: Request): Promise<TodaySourceRetried> {
    return this.sync.retry(ownerActor(), id, expectedVersion(req));
  }

  @Post("sync")
  @HttpCode(HttpStatus.ACCEPTED)
  readNow(@Body() body: unknown): Promise<TodaySyncAccepted> {
    return this.sync.ask(ownerActor(), body);
  }

  @Get("sync-runs")
  listRuns(@Query("connectionId") connectionId?: string, @Query("cursor") cursor?: string, @Query("limit") limit?: string): Promise<TodaySyncRunPage> {
    return this.sync.runs(ownerActor(), { connectionId, cursor, limit });
  }

  @Get("sync-runs/:id")
  readRun(@Param("id") id: string): Promise<TodaySyncRunView> {
    return this.sync.run(ownerActor(), id);
  }
}
