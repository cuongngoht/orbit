// GOVERNED DATABASE INTELLIGENCE HTTP ROUTES (ADR 0065 §11):
// Owner-only registration, role attestation and archival of tenant-scoped database destinations.
// Credentials are never returned by any route.
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post } from "@nestjs/common";
import { ownerActor } from "../../contexts/shared/application/commands.js";
import { PgBrokerService, type DatabaseConnectionView } from "./pg-broker.service.js";
import type { PgAttestationReport } from "./pg-attestation.js";

@Controller("factory/databases")
export class DbIntelligenceController {
  constructor(@Inject(PgBrokerService) private readonly broker: PgBrokerService) {}

  @Get()
  list(): Promise<DatabaseConnectionView[]> {
    return this.broker.listConnections(ownerActor().command.orbitId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  register(@Body() body: unknown): Promise<DatabaseConnectionView> {
    return this.broker.registerConnection(ownerActor(), body);
  }

  @Post(":id/attest")
  @HttpCode(HttpStatus.OK)
  attest(@Param("id") id: string): Promise<PgAttestationReport> {
    return this.broker.attestConnection(ownerActor(), id);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  archive(@Param("id") id: string): Promise<void> {
    return this.broker.archiveConnection(ownerActor(), id);
  }
}
