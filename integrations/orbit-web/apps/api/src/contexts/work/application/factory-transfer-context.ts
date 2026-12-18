// TRANSACTION-SCOPED FACTORY TRANSFER PROOF (Work application, ADR 0065 §6):
// Direct HTTP callers, templates, schedules, enterprise intake, automation triggers, and CEO turns
// can never forge or supply this binding; only the transactional transfer command opens it inside
// the same DB transaction before calling MissionsService.create.
import { AsyncLocalStorage } from "node:async_hooks";
import type { FactoryTransferBinding } from "../domain/factory-guard.js";

const store = new AsyncLocalStorage<FactoryTransferBinding>();

export function runWithFactoryTransfer<T>(binding: FactoryTransferBinding, fn: () => Promise<T>): Promise<T> {
  return store.run(binding, fn);
}

export function currentFactoryTransfer(): FactoryTransferBinding | null {
  return store.getStore() ?? null;
}
