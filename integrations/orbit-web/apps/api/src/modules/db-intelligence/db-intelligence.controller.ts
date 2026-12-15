// GOVERNED DATABASE INTELLIGENCE HTTP ROUTES (ADR 0065 §11):
// Owner-only registration, role attestation and archival of tenant-scoped database destinations.
// Credentials are never returned by any route.
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post, Put } from "@nestjs/common";
import { ownerActor } from "../../contexts/shared/application/commands.js";
import { PgBrokerService, type DatabaseConnectionView } from "./pg-broker.service.js";
import {
  PgWriteBrokerService,
  type ConfigureWriteCredentialInput,
  type ProposeExternalDbWriteInput,
} from "./pg-write-broker.service.js";
import type { PgAttestationReport } from "./pg-attestation.js";

@Controller("factory/databases")
export class DbIntelligenceController {
  constructor(
    @Inject(PgBrokerService) private readonly broker: PgBrokerService,
    @Inject(PgWriteBrokerService) private readonly writeBroker: PgWriteBrokerService,
  ) {}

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

  @Put(":id/write-credential")
  @HttpCode(HttpStatus.OK)
  configureWriteCredential(@Param("id") id: string, @Body() body: ConfigureWriteCredentialInput) {
    return this.writeBroker.configureWriteCredential(ownerActor(), id, body);
  }

  @Post("orders/:orderId/propose-write")
  @HttpCode(HttpStatus.CREATED)
  proposeExternalWrite(@Param("orderId") orderId: string, @Body() body: ProposeExternalDbWriteInput) {
    return this.writeBroker.proposeExternalWrite(ownerActor(), orderId, body);
  }

  @Post("proposals/:proposalId/execute-write")
  @HttpCode(HttpStatus.OK)
  executeApprovedWrite(@Param("proposalId") proposalId: string, @Body() body: { params?: unknown[]; preconditionParams?: unknown[] }) {
    return this.writeBroker.executeApprovedWrite(ownerActor(), proposalId, body ?? {});
  }

  @Get(":id/write-receipts")
  listWriteReceipts(@Param("id") id: string) {
    return this.writeBroker.listWriteReceipts(ownerActor().command.orbitId, id);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  archive(@Param("id") id: string): Promise<void> {
    return this.broker.archiveConnection(ownerActor(), id);
  }
}
