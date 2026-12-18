// THE COMPANY'S RECORDS ROUTES (0.8.2 operational hardening, P10) -- a person's, in the owner's session:
//
//   GET   /api/records?scope=&departmentId=&missionId=&origin=&publication=&from=&to=&q=&cursor=&limit=   newest first
//   GET   /api/records/:id                                   one record: provenance, acceptance, files, versions
//   GET   /api/records/:id/files/:fileId/content             one file's bytes, verified against their hash
//   PATCH /api/records/:id                      (If-Match)   classification, retention (records.manage)
//   POST  /api/records/:id/publish              (If-Match)   publish again a record whose publication failed
//
// Every read is decided by the account's policy (records.read) and audited with what was read.
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req, Res, type StreamableFile } from "@nestjs/common";
import type { RecordDetail, RecordList } from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion, sendVerifiedFile } from "../../shared/presentation/http.js";
import { RecordsService } from "../application/records.service.js";

@Controller("records")
export class RecordsController {
  constructor(@Inject(RecordsService) private readonly records: RecordsService) {}

  @Get()
  list(@Query() q: Record<string, unknown>): Promise<RecordList> {
    return this.records.list(ownerActor(), q);
  }

  @Get(":id")
  detail(@Param("id") id: string): Promise<RecordDetail> {
    return this.records.detail(ownerActor(), id);
  }

  @Get(":id/files/:fileId/content")
  async content(@Param("id") id: string, @Param("fileId") fileId: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return sendVerifiedFile(res, await this.records.file(ownerActor(), id, fileId));
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<RecordDetail> {
    return this.records.update(ownerActor(), id, body, expectedVersion(req));
  }

  @Post(":id/publish")
  @HttpCode(HttpStatus.OK)
  publish(@Param("id") id: string, @Req() req: Request): Promise<RecordDetail> {
    return this.records.publishAgain(ownerActor(), id, expectedVersion(req));
  }
}
