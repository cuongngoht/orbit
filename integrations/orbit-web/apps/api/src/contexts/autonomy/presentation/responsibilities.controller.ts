// WHAT EMPLOYEES LOOK AFTER BY THEMSELVES (0.9.1, ADR 0069). Every change is a signed-in person's, the policy's to allow
// (`autonomy.configure`), made against the version it was read at (`If-Match`), and recorded. One responsibility is changed at
// a time, and its employee's others stay as they are.
//
//   GET   /api/employees/:id/responsibilities?state=retired               what it looks after (or: what of it is over)
//   POST  /api/employees/:id/responsibilities         (Idempotency-Key)   a new draft { document, template }
//   POST  /api/employees/:id/responsibilities/preview                     what one may do that is not kept yet { document }
//   POST  /api/employees/:id/responsibilities/simulate                    ... and what it would: { document, days, as, examples }
//   GET   /api/responsibilities/:id
//   PUT   /api/responsibilities/:id                   (If-Match)          a new revision { document, authorize }
//   POST  /api/responsibilities/:id/preview                               what switching it on would let it { document | null }
//   POST  /api/responsibilities/:id/simulate                              what would come of it: { document | null, days, as, examples }
//   POST  /api/responsibilities/:id/enable            (If-Match)          yes to what it says now { digest, expiresInDays }
//   POST  /api/responsibilities/:id/disable           (If-Match)
//   POST  /api/responsibilities/:id/pause             (If-Match)          { until, reason }
//   POST  /api/responsibilities/:id/resume            (If-Match)
//   POST  /api/responsibilities/:id/retire            (If-Match)          for good: what it found and did stays
//   POST  /api/responsibilities/:id/owner             (If-Match)          another employee looks after it { employeeId, reason }
//   POST  /api/responsibilities/:id/duplicate         (Idempotency-Key)   a copy, switched off { employeeId, name }
//   POST  /api/responsibilities/:id/run               (Idempotency-Key)   one piece of its work, now { digest }
//   GET   /api/responsibilities/:id/history                               what it said, and every yes to it
//   GET   /api/responsibilities/:id/activity?state=&cursor=&limit=        what it found, and what became of it
//   GET   /api/responsibilities/:id/dependencies                          what it rests on, each as it is now
//   GET   /api/responsibilities/:id/effective-access                      what its work could reach now, and what says so
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Inject, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import { IDEMPOTENCY_HEADER, type AutonomyOccurrencePage, type ResponsibilityAccess, type ResponsibilityDependencies, type ResponsibilityHistory, type ResponsibilityList, type ResponsibilityPreview, type ResponsibilitySimulation, type ResponsibilityView } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion, sendStored } from "../../shared/presentation/http.js";
import { ResponsibilitiesService } from "../application/responsibilities.service.js";
import { ResponsibilityViews } from "../application/responsibility-views.js";
import { RunOnce } from "../application/run-once.service.js";
import { ResponsibilitySimulations } from "../application/simulation.service.js";

const KEY = IDEMPOTENCY_HEADER.toLowerCase();

@Controller("employees/:id/responsibilities")
export class EmployeeResponsibilitiesController {
  constructor(
    @Inject(ResponsibilitiesService) private readonly responsibilities: ResponsibilitiesService,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(ResponsibilitySimulations) private readonly simulations: ResponsibilitySimulations,
  ) {}

  @Get()
  list(@Param("id") id: string, @Query() q: Record<string, unknown>): Promise<ResponsibilityList> {
    return this.views.list(ownerActor().command.orbitId, id, q);
  }

  @Post()
  async create(@Param("id") id: string, @Body() body: unknown, @Headers(KEY) key: unknown, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.responsibilities.create(ownerActor(), id, body, key));
  }

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  preview(@Param("id") id: string, @Body() body: unknown): Promise<ResponsibilityPreview> {
    return this.views.previewNew(ownerActor().command.orbitId, id, body);
  }

  @Post("simulate")
  @HttpCode(HttpStatus.OK)
  simulate(@Param("id") id: string, @Body() body: unknown): Promise<ResponsibilitySimulation> {
    return this.simulations.ofNew(ownerActor().command.orbitId, id, body);
  }
}

@Controller("responsibilities/:id")
export class ResponsibilitiesController {
  constructor(
    @Inject(ResponsibilitiesService) private readonly responsibilities: ResponsibilitiesService,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(RunOnce) private readonly once: RunOnce,
    @Inject(ResponsibilitySimulations) private readonly simulations: ResponsibilitySimulations,
  ) {}

  @Get()
  view(@Param("id") id: string): Promise<ResponsibilityView> {
    return this.views.view(ownerActor().command.orbitId, id);
  }

  @Put()
  change(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.change(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  preview(@Param("id") id: string, @Body() body: unknown): Promise<ResponsibilityPreview> {
    return this.views.preview(ownerActor().command.orbitId, id, body);
  }

  @Post("simulate")
  @HttpCode(HttpStatus.OK)
  simulate(@Param("id") id: string, @Body() body: unknown): Promise<ResponsibilitySimulation> {
    return this.simulations.ofKept(ownerActor().command.orbitId, id, body);
  }

  @Post("enable")
  @HttpCode(HttpStatus.OK)
  enable(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.enable(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("disable")
  @HttpCode(HttpStatus.OK)
  disable(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.disable(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("pause")
  @HttpCode(HttpStatus.OK)
  pause(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.pause(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("resume")
  @HttpCode(HttpStatus.OK)
  resume(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.resume(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("retire")
  @HttpCode(HttpStatus.OK)
  retire(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.retire(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("owner")
  @HttpCode(HttpStatus.OK)
  handOver(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityView> {
    return this.responsibilities.handOver(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("duplicate")
  async duplicate(@Param("id") id: string, @Body() body: unknown, @Headers(KEY) key: unknown, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.responsibilities.duplicate(ownerActor(), id, body, key));
  }

  @Post("run")
  async run(@Param("id") id: string, @Body() body: unknown, @Headers(KEY) key: unknown, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.once.run(ownerActor(), id, body, key));
  }

  @Get("history")
  history(@Param("id") id: string): Promise<ResponsibilityHistory> {
    return this.views.history(ownerActor().command.orbitId, id);
  }

  @Get("activity")
  activity(@Param("id") id: string, @Query() q: Record<string, unknown>): Promise<AutonomyOccurrencePage> {
    return this.views.activity(ownerActor().command.orbitId, id, q);
  }

  @Get("dependencies")
  dependencies(@Param("id") id: string): Promise<ResponsibilityDependencies> {
    return this.views.dependencies(ownerActor().command.orbitId, id);
  }

  @Get("effective-access")
  effective(@Param("id") id: string): Promise<ResponsibilityAccess> {
    return this.views.effective(ownerActor().command.orbitId, id);
  }
}
