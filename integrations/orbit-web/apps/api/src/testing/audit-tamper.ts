// What somebody with the database's own password could do to an audit chain behind its triggers' back -- for the specs
// that show such a change is found. Never part of the build (src/testing is excluded).
import { seal } from "@orbit-web/governance-core";
import type { Db } from "../infra/db/db.js";
import { AuditStore, sha256 } from "../infra/governance/stores.js";

const chainOf = (accountId: string): string => `account:${accountId}`;

// Each change runs with the trigger that refuses it switched off, in one transaction: an append waits for it.
async function behindTheTriggers(db: Db, change: () => Promise<void>): Promise<void> {
  await db.tx(async () => {
    await db.query("ALTER TABLE governance.audit_events DISABLE TRIGGER audit_never_updated");
    await change();
    await db.query("ALTER TABLE governance.audit_events ENABLE TRIGGER audit_never_updated");
  });
}

// One record's outcome rewritten in place, its hash left as it was: the chain breaks AT it.
export async function rewriteInPlace(db: Db, accountId: string, seq: number, outcome: string): Promise<void> {
  await behindTheTriggers(db, async () => {
    await db.query("UPDATE governance.audit_events SET outcome = $3 WHERE chain_id = $1 AND seq = $2", [chainOf(accountId), seq, outcome]);
  });
}

// One record's outcome rewritten and every record from it RE-SEALED to the head (the chain's head row too, so what is
// appended next links on): the chain holds again from its first record.
export async function resealFrom(db: Db, accountId: string, seq: number, outcome: string): Promise<void> {
  const chain = chainOf(accountId);
  await behindTheTriggers(db, async () => {
    await db.query("SELECT 1 FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [chain]);
    let previous: string | null = null;
    for (const e of await new AuditStore(db).all(accountId)) {
      if (e.seq >= seq) {
        const { seq: at, previousHash: _previous, hash: _hash, ...body } = e;
        const sealed = seal({ ...body, outcome: at === seq ? outcome : body.outcome }, at, previous, sha256);
        await db.query("UPDATE governance.audit_events SET outcome = $3, previous_hash = $4, hash = $5 WHERE chain_id = $1 AND seq = $2", [chain, at, sealed.outcome, sealed.previousHash, sealed.hash]);
        previous = sealed.hash;
      } else previous = e.hash;
    }
    await db.query("UPDATE governance.audit_chains SET head_hash = $2 WHERE id = $1", [chain, previous]);
  });
}
