// WHAT AN EMPLOYEE IS TO LOOK AFTER, IN SOMEBODY'S OWN WORDS (0.9.1, ADR 0069). A draft does nothing: what it says is kept, or
// changes what is there, where a form sends it (responsibilities.controller.ts), and is switched on there by a person's yes.
//
//   GET    /api/employees/:id/responsibilities/drafts                     an employee's, and why its AI could read nothing now
//   POST   /api/employees/:id/responsibilities/drafts  (Idempotency-Key)  its AI reads this { words, repositories, responsibilityId }
//   GET    /api/responsibility-drafts/:id                                 what came of it, as things are now
//   POST   /api/responsibility-drafts/:id/say          (If-Match)         more words about the same { words, repositories | null }
//   POST   /api/responsibility-drafts/:id/settle       (If-Match)         what is meant { key, choice | null: it is left out }
//   POST   /api/responsibility-drafts/:id/again        (If-Match)         the same words, where nothing came of them
//   POST   /api/responsibility-drafts/:id/stop         (If-Match)         nobody waits for it any more
//   DELETE /api/responsibility-drafts/:id              (If-Match)
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { IDEMPOTENCY_HEADER, type ResponsibilityDraftList, type ResponsibilityDraftView } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion, sendStored } from "../../shared/presentation/http.js";
import { ResponsibilityDrafts } from "../application/responsibility-drafts.service.js";

const KEY = IDEMPOTENCY_HEADER.toLowerCase();

@Controller("employees/:id/responsibilities/drafts")
export class EmployeeDraftsController {
  constructor(@Inject(ResponsibilityDrafts) private readonly drafts: ResponsibilityDrafts) {}

  @Get()
  list(@Param("id") id: string): Promise<ResponsibilityDraftList> {
    return this.drafts.list(ownerActor().command.orbitId, id);
  }

  @Post()
  async create(@Param("id") id: string, @Body() body: unknown, @Headers(KEY) key: unknown, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    return sendStored(res, await this.drafts.create(ownerActor(), id, body, key));
  }
}

@Controller("responsibility-drafts/:id")
export class ResponsibilityDraftsController {
  constructor(@Inject(ResponsibilityDrafts) private readonly drafts: ResponsibilityDrafts) {}

  @Get()
  view(@Param("id") id: string): Promise<ResponsibilityDraftView> {
    return this.drafts.view(ownerActor().command.orbitId, id);
  }

  @Post("say")
  @HttpCode(HttpStatus.OK)
  say(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityDraftView> {
    return this.drafts.say(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("settle")
  @HttpCode(HttpStatus.OK)
  settle(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityDraftView> {
    return this.drafts.settle(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("again")
  @HttpCode(HttpStatus.OK)
  again(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityDraftView> {
    return this.drafts.again(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("stop")
  @HttpCode(HttpStatus.OK)
  stop(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ResponsibilityDraftView> {
    return this.drafts.stop(ownerActor(), id, body, expectedVersion(req));
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param("id") id: string, @Req() req: Request): Promise<void> {
    return this.drafts.remove(ownerActor(), id, expectedVersion(req));
  }
}
