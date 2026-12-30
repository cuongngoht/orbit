// ANOTHER WAY A USER SIGNS IN TO ORBIT WEB (0.9.0, ADR 0067 F9): an account of theirs at Microsoft. Off until its own person
// allows it, with their Orbit Web password, for an account they proved is theirs by signing in to it; stopped by them
// whenever they like, without it. It is known by Microsoft's own ids of it, never by an address, and signs in to one user of
// this installation. The password goes on working.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { ExternalIdentityProvider, ExternalIdentityView } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { ApiError, notFound } from "../../common/errors.js";
import { ExternalIdentityStore } from "../../infra/accounts/stores.js";
import { Db } from "../../infra/db/db.js";
import { AuthHooks } from "./auth-hooks.js";
import { IdentityService } from "./identity.service.js";
import { contextOf, type Owner } from "./principal.js";

// The account at the provider, as its person proved it.
export interface ProvenIdentity {
  provider: ExternalIdentityProvider;
  key: string;
  label: string;
}

@Injectable()
export class ExternalIdentities {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ExternalIdentityStore) private readonly store: ExternalIdentityStore,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(AuthHooks) private readonly hooks: AuthHooks,
  ) {}

  async list(owner: Owner): Promise<ExternalIdentityView[]> {
    return (await this.store.ofUser(owner.accountId, owner.userId)).map((i) => ({ id: i.id, provider: i.provider, label: i.label, createdAt: i.createdAt, lastUsedAt: i.lastUsedAt }));
  }

  // `proven`: the account as whoever keeps it finds it now, in the transaction the choice is kept in -- one that was removed
  // meanwhile signs nobody in. It takes the account's audit chain before anything else, as everything that ends one does.
  async allow(owner: Owner, password: string, proven: () => Promise<ProvenIdentity>): Promise<void> {
    await this.identity.confirm(owner, password);
    await this.db.tx(async () => {
      const who = await proven();
      const made = await this.store.insert({ id: randomUUID(), accountId: owner.accountId, userId: owner.userId, provider: who.provider, key: who.key, label: who.label.slice(0, 320), createdAt: new Date().toISOString() });
      if (made) return this.hooks.identity(contextOf(owner), { kind: "way_in", did: "allowed", provider: who.provider, label: who.label });
      if ((await this.store.byKey(who.key))?.userId === owner.userId) return;
      throw new ApiError(HttpStatus.CONFLICT, "identity_in_use", `${who.label} already signs in to another account of this Orbit Web. Stop it there first (Settings › Account).`);
    });
  }

  // By its key, for whoever keeps the account it is; nothing when it signed nobody in.
  async stop(owner: Owner, key: string): Promise<void> {
    const held = await this.store.byKey(key);
    if (held !== null && held.userId === owner.userId) await this.remove(owner, held.id);
  }

  // Recorded first and then done, in one transaction: the record takes the account's audit chain, and nothing here waits for
  // that with one of these rows held.
  async remove(owner: Owner, id: string): Promise<void> {
    await this.db.tx(async () => {
      const held = (await this.store.ofUser(owner.accountId, owner.userId)).find((i) => i.id === id);
      if (held === undefined) throw notFound("The way to sign in");
      await this.hooks.identity(contextOf(owner), { kind: "way_in", did: "stopped", provider: held.provider, label: held.label });
      if ((await this.store.remove(owner.accountId, owner.userId, id)) === null) throw notFound("The way to sign in");
    });
  }
}
