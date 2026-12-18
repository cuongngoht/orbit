// WHEN AN AI CONNECTION MOVES (Workforce, 0.8.2): an employee's readiness is read from its connection, so a connection
// created, changed, checked, disconnected or removed moves the office -- its version, and `office.changed` naming
// "connections" -- and every page that shows who is ready, or how many are not, reads it again. Before, the pages waited
// for an area nothing ever named, and went on saying "available" until something else moved the office.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { ConnectionHooks } from "../../../modules/connections/connection-hooks.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";

@Injectable()
export class ConnectionReadiness implements OnModuleInit {
  constructor(
    @Inject(ConnectionHooks) private readonly hooks: ConnectionHooks,
    @Inject(Outbox) private readonly outbox: Outbox,
  ) {}

  onModuleInit(): void {
    this.hooks.onChanged(async (e) => {
      await this.outbox.touched(e.accountId, ["connections"]);
    });
  }
}
