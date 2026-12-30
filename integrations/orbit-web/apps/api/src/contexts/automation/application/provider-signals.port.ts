// WHAT A PROVIDER SAID HAPPENED (0.9.0, ADR 0067): an event a GitHub or an Azure DevOps source took -- signed with that
// source's secret, new, and kept -- told to whoever reads that provider for the account. It is a hint to read again now,
// and nothing more: it carries where, never what, and whoever hears it reads the provider with its own access. An event
// that never comes, comes late or comes twice changes when something is read, never what is known.
//
// Bound by the composition (office.module.ts) to those who listen. They are told once the event is kept, outside its
// transaction; one that fails is logged, and the event is taken all the same.
import type { EventPlace } from "../domain/event-place.js";

export const PROVIDER_SIGNALS = Symbol("PROVIDER_SIGNALS");

export interface ProviderSignal extends EventPlace {
  orbitId: string;
  provider: "github" | "azure_devops";
  // The provider's own word for it ("pull_request", "workitem.updated").
  eventType: string;
  // The event, as it is kept.
  eventId: string;
}

export interface ProviderSignalListener {
  heard(signal: ProviderSignal): Promise<void>;
}
