// THE REQUESTS EXTERNAL SYSTEMS MADE, as the owner reads them (0.8.2, Settings › API access):
//
//   GET /api/enterprise/requests?serviceAccountId=&cursor=&limit=   every service account's requests (or one's), newest
//                                                                  first, a page at a time
//
// A person's route, in their own browser: a key is never taken here. What a request asked for is not shown -- its input
// went to its mission (or waits, unread, for the owner's approval, whose card names it).
import { Controller, Get, Inject, Query } from "@nestjs/common";
import type { EnterpriseRequestPage } from "@orbit-web/contracts";
import { ownerActor } from "../../shared/application/commands.js";
import { EnterpriseReadsService } from "../application/external-reads.service.js";

@Controller("enterprise/requests")
export class EnterpriseRequestsController {
  constructor(@Inject(EnterpriseReadsService) private readonly reads: EnterpriseReadsService) {}

  @Get()
  list(@Query() query: Record<string, unknown>): Promise<EnterpriseRequestPage> {
    return this.reads.ownerPage(ownerActor().command.orbitId, { serviceAccountId: query.serviceAccountId, cursor: query.cursor, limit: query.limit });
  }
}
