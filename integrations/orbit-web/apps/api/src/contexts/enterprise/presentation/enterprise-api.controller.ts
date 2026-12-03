// THE ENTERPRISE API (0.8.2, /api/v1): what an external system's program asks of an account, with a key of one of its
// service accounts -- each route @ExternalApi, so the one global guard has admitted a live key whose grant holds the
// route's scope, within its rates, before anything here runs (modules/auth/external-gate.ts):
//
//   GET  /api/v1/me                                         who the key is: its service account, and what its grant holds now
//   POST /api/v1/departments/:id/missions                   ask its department for a mission from a template   missions:create
//   GET  /api/v1/requests/:id                               a request it made, as it stands                    missions:create or missions:read
//   GET  /api/v1/templates                                  the templates its grant names, with their input    missions:create
//   GET  /api/v1/missions/:id                               a mission one of its requests made                 missions:read
//   GET  /api/v1/missions/:id/events                        what happened to it, numbered by the mission       missions:read
//   GET  /api/v1/missions/:id/artifacts                     the results the owner accepted                     artifacts:read
//   GET  /api/v1/missions/:id/artifacts/:artifactId         one of their files                                 artifacts:read
//   GET  /api/v1/openapi.json                               this API, described
//
// A key reads only what its own service account asked for: another's request or mission -- in the same department, of
// the same account -- is as if it did not exist (404). Nothing here decides on a result: the owner accepts every one.
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query, Req, Res, StreamableFile } from "@nestjs/common";
import type { EnterpriseCallerView, EnterpriseRequestView, ExternalArtifactList, ExternalEventPage, ExternalMissionView, ExternalTemplateView } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { currentCorrelation } from "../../../common/request-scope.js";
import type { PresentedKey } from "../../../infra/enterprise/api-keys.js";
import { ExternalApi } from "../../../modules/auth/decorators.js";
import { PrincipalResolver } from "../../../modules/auth/principals.js";
import { externalActor } from "../../shared/application/commands.js";
import { refused } from "../../shared/domain.js";
import { EnterpriseReadsService } from "../application/external-reads.service.js";
import { EnterpriseIntakeService } from "../application/intake.service.js";
import { enterpriseOpenApi } from "./openapi.js";

// A file's name as a download names it: nothing a header could be split by, nothing a path could climb with.
const safeName = (name: string): string => name.replace(/[^\w.\- ]/g, "_").slice(0, 120) || "artifact";

@Controller("v1")
export class EnterpriseApiController {
  constructor(
    @Inject(PrincipalResolver) private readonly principals: PrincipalResolver,
    @Inject(EnterpriseIntakeService) private readonly intake: EnterpriseIntakeService,
    @Inject(EnterpriseReadsService) private readonly reads: EnterpriseReadsService,
  ) {}

  @Get("me")
  @ExternalApi(null)
  me(@Req() req: Request): EnterpriseCallerView {
    const p = this.key(req);
    return { serviceAccountId: p.serviceAccountId, name: p.name, departmentId: p.departmentId, scopes: [...p.scopes], grantRevision: p.grantRevision };
  }

  // 202 with the request as it stands (its mission made, or waiting for the owner's approval); a request the account did
  // not take answers its refusal, with the request in its details. The same key and request again answer the same request,
  // marked Idempotent-Replayed.
  @Post("departments/:departmentId/missions")
  @ExternalApi("missions:create")
  @HttpCode(HttpStatus.ACCEPTED)
  async create(@Param("departmentId") departmentId: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<EnterpriseRequestView> {
    const answer = await this.intake.ask(this.key(req), departmentId, body, req.header("idempotency-key"), currentCorrelation());
    if (answer.replayed) res.setHeader("Idempotent-Replayed", "true");
    if (answer.refusal !== null) throw answer.refusal;
    res.setHeader("Location", `/api/v1/requests/${answer.view.requestId}`);
    return answer.view;
  }

  // A request is read by the key that may make one and by one that may read what they made: a service account the owner
  // stopped asking still learns the mission a request waiting for approval was given.
  @Get("requests/:requestId")
  @ExternalApi(["missions:create", "missions:read"])
  request(@Param("requestId") requestId: string, @Req() req: Request): Promise<EnterpriseRequestView> {
    return this.reads.request(this.key(req), requestId);
  }

  @Get("templates")
  @ExternalApi("missions:create")
  templates(@Req() req: Request): Promise<ExternalTemplateView[]> {
    return this.reads.templatesOf(this.key(req));
  }

  @Get("missions/:missionId")
  @ExternalApi("missions:read")
  mission(@Param("missionId") missionId: string, @Req() req: Request): Promise<ExternalMissionView> {
    return this.reads.mission(this.key(req), missionId);
  }

  @Get("missions/:missionId/events")
  @ExternalApi("missions:read")
  events(@Param("missionId") missionId: string, @Query() query: Record<string, unknown>, @Req() req: Request): Promise<ExternalEventPage> {
    return this.reads.events(this.key(req), missionId, { after: query.after, limit: query.limit });
  }

  @Get("missions/:missionId/artifacts")
  @ExternalApi("artifacts:read")
  artifacts(@Param("missionId") missionId: string, @Req() req: Request): Promise<ExternalArtifactList> {
    const p = this.key(req);
    return this.reads.artifacts(externalActor(p, currentCorrelation()), p, missionId);
  }

  // The bytes of one accepted result, verified against their hash before they are sent; always a download, never a page.
  @Get("missions/:missionId/artifacts/:artifactId")
  @ExternalApi("artifacts:read")
  async artifact(@Param("missionId") missionId: string, @Param("artifactId") artifactId: string, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const p = this.key(req);
    const a = await this.reads.artifact(externalActor(p, currentCorrelation()), p, missionId, artifactId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName(a.name)}"`);
    res.setHeader("ETag", `"${a.sha256}"`);
    return new StreamableFile(a.bytes);
  }

  @Get("openapi.json")
  @ExternalApi(null)
  openapi(): Record<string, unknown> {
    return enterpriseOpenApi();
  }

  // The key the gate admitted (every route here is behind it: a request without one never reaches this).
  private key(req: Request): PresentedKey {
    const p = this.principals.presented(req);
    if (p === null) throw refused("api_key_required", "This route answers a live key of a service account.");
    return p;
  }
}
