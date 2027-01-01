// WORK's routes: giving work, deciding on its results, and what needs the owner. Every route is the owner's (the
// session's account). A new mission names its request once (Idempotency-Key); a command on an assignment names the
// version it was made against (If-Match → 412), and a review names the handoff digest the person looked at (→ 409).
//
//   GET  /api/missions?state=open|closed&employee=&cursor=     missions, newest change first
//   POST /api/missions                                         give work: 201 claimed now · 202 queued · 409 busy
//   GET  /api/missions/target?kind=employee|department|ceo&employeeId=&departmentId=   who is responsible now, or why nobody
//   GET  /api/missions/:id                                     one mission in full (assignments, handoffs, timeline)
//   POST /api/assignments/:id/accept                           { handoffDigest, note? }
//   POST /api/assignments/:id/request-revision                 { handoffDigest, criteria }
//   POST /api/assignments/:id/cancel | pause                   { reason? }
//   POST /api/assignments/:id/resume | retry                   {}
//   POST /api/assignments/:id/priority                         { priority }: its place among what waits to begin
//   POST /api/assignments/:id/answer                           { answer }
//   GET  /api/inbox?state=open|history&cursor=&category=       Needs me (`all` is every open decision; `notices` apart)
//   POST /api/inbox/:id/acknowledge                            a notice read
//   GET  /api/artifacts/:id/content                            an artifact's bytes (verified against its hash)
//   GET  /api/missions/:id/data-shares                         what each lead shared with its parts (§9)
//   POST /api/data-shares/:id/revoke                           take a share back: attempts holding it are stopped
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import { INBOX_CATEGORIES, isWorkforceId, type CommandResult, type Inbox, type InboxCategory, type InboxItem, type MissionDetail, type MissionList, type MissionMessages, type MissionTarget, type MissionTargetPreview } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ApiError, notFound } from "../../../common/errors.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion, sendStored, sendVerifiedFile } from "../../shared/presentation/http.js";
import { NoticesService } from "../application/notices.service.js";
import { MissionQueries } from "../application/mission.queries.js";
import { MissionsService } from "../application/missions.service.js";
import { TeamService } from "../application/team.service.js";
import { BY_A_PERSON } from "../domain/origin.js";


@Controller()
export class MissionsController {
  constructor(
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(MissionQueries) private readonly queries: MissionQueries,
    @Inject(ArtifactStore) private readonly artifacts: ArtifactStore,
    @Inject(TeamService) private readonly team: TeamService,
    @Inject(NoticesService) private readonly notices: NoticesService,
  ) {}

  @Get("missions")
  list(@Query("state") state?: string, @Query("employee") employee?: string, @Query("cursor") cursor?: string): Promise<MissionList> {
    return this.queries.list(ownerActor().command.orbitId, { state, employee, cursor });
  }

  @Post("missions")
  async create(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    const answer = await this.missions.create(ownerActor(), body, req.headers["idempotency-key"], BY_A_PERSON);
    return sendStored(res, answer);
  }

  // Who a target would go to now (an employee, a department's manager in office, the CEO), as a person sees it before
  // sending: what to name as `expectedAssignee`.
  @Get("missions/target")
  target(@Query("kind") kind?: string, @Query("employeeId") employeeId?: string, @Query("departmentId") departmentId?: string): Promise<MissionTargetPreview> {
    const t: MissionTarget | null = kind === "ceo" ? { kind: "ceo" } : kind === "department" && isWorkforceId(departmentId) ? { kind: "department", departmentId } : kind === "employee" && isWorkforceId(employeeId) ? { kind: "employee", employeeId } : null;
    if (t === null) throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, "invalid_target", "Name a target: kind=ceo, kind=department&departmentId=..., or kind=employee&employeeId=...");
    return this.missions.preview(ownerActor().command.orbitId, t);
  }

  @Get("missions/:id")
  mission(@Param("id") id: string): Promise<MissionDetail> {
    return this.queries.detail(ownerActor().command.orbitId, id);
  }

  // The mission's exchanges as one thread: the work given, questions and answers, hand-ins with their files, reviews.
  @Get("missions/:id/messages")
  messages(@Param("id") id: string): Promise<MissionMessages> {
    return this.queries.conversation(ownerActor().command.orbitId, id);
  }

  // What changed in the mission's team room, and which employee's attempt changed it.
  @Get("missions/:id/team-room")
  teamRoom(@Param("id") id: string) {
    if (!isWorkforceId(id)) throw notFound("The mission");
    return this.team.roomHistory(ownerActor().command.orbitId, id);
  }

  // What each lead of the mission shared with its parts, on purpose: what, to whom, from where, and whether it holds.
  @Get("missions/:id/data-shares")
  dataShares(@Param("id") id: string) {
    if (!isWorkforceId(id)) throw notFound("The mission");
    return this.team.missionShares(ownerActor().command.orbitId, id);
  }

  @Post("data-shares/:id/revoke")
  @HttpCode(HttpStatus.OK)
  revokeShare(@Param("id") id: string) {
    return this.team.revokeShare(ownerActor(), id);
  }

  @Post("assignments/:id/accept")
  @HttpCode(HttpStatus.OK)
  accept(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.accept(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("assignments/:id/request-revision")
  @HttpCode(HttpStatus.OK)
  requestRevision(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.requestRevision(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("assignments/:id/cancel")
  @HttpCode(HttpStatus.OK)
  cancel(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.cancel(ownerActor(), id, body ?? {}, expectedVersion(req));
  }

  @Post("assignments/:id/pause")
  @HttpCode(HttpStatus.OK)
  pause(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.pause(ownerActor(), id, body ?? {}, expectedVersion(req));
  }

  @Post("assignments/:id/resume")
  @HttpCode(HttpStatus.OK)
  resume(@Param("id") id: string, @Req() req: Request): Promise<CommandResult> {
    return this.missions.resume(ownerActor(), id, expectedVersion(req));
  }

  @Post("assignments/:id/retry")
  @HttpCode(HttpStatus.OK)
  retry(@Param("id") id: string, @Req() req: Request): Promise<CommandResult> {
    return this.missions.retry(ownerActor(), id, expectedVersion(req));
  }

  @Post("assignments/:id/priority")
  @HttpCode(HttpStatus.OK)
  prioritize(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.prioritize(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("assignments/:id/answer")
  @HttpCode(HttpStatus.OK)
  answer(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.answer(ownerActor(), id, body, expectedVersion(req));
  }

  // Open work handed to another employee (a person's act; a replaced appointment moves none by itself).
  @Post("assignments/:id/hand-over")
  @HttpCode(HttpStatus.OK)
  handOver(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<CommandResult> {
    return this.missions.handOver(ownerActor(), id, body, expectedVersion(req));
  }

  // Blocked or paused work continued on its employee's profile in effect now (after a provider changed, say).
  @Post("assignments/:id/repin")
  @HttpCode(HttpStatus.OK)
  repin(@Param("id") id: string, @Req() req: Request): Promise<CommandResult> {
    return this.missions.repin(ownerActor(), id, expectedVersion(req));
  }

  @Get("inbox")
  inbox(@Query("state") state?: string, @Query("cursor") cursor?: string, @Query("category") category?: string): Promise<Inbox> {
    const cat: InboxCategory = category !== undefined && (INBOX_CATEGORIES as readonly string[]).includes(category) ? (category as InboxCategory) : "all";
    return this.queries.inbox(ownerActor().command.orbitId, { open: state !== "history", cursor: cursor !== undefined && isWorkforceId(cursor) ? cursor : null, category: cat });
  }

  // A notice (a report delivered to Needs me) read: it leaves the open items.
  @Post("inbox/:id/acknowledge")
  @HttpCode(HttpStatus.OK)
  acknowledge(@Param("id") id: string): Promise<InboxItem> {
    return this.notices.acknowledge(ownerActor(), id);
  }

  // The bytes of an artifact of the session's account, verified against their hash before they are sent. Never shown as
  // a page that could run script: a type a browser may show is sent sandboxed; anything else downloads.
  @Get("artifacts/:id/content")
  async content(@Param("id") id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const orbitId = ownerActor().command.orbitId;
    const a = await this.queries.artifact(orbitId, id);
    if (a === null) throw notFound("The artifact");
    const bytes = this.artifacts.read(orbitId, a.sha256);
    if (bytes === null) throw new ApiError(HttpStatus.CONFLICT, "artifact_unavailable", "The artifact's bytes are missing or do not match their hash: restore them from a backup.");
    return sendVerifiedFile(res, { name: a.name, mediaType: a.mediaType, sha256: a.sha256, bytes });
  }
}
