// WHAT A REFUSAL ABOUT ONE OBJECT SAYS OF IT. Not every refusal says something: a provider that is out of order, or whose
// answer cannot be read, says nothing of the object -- and nothing is concluded. One that is the sign-in's own is thrown.
import type { TodayTrouble } from "@orbit-web/contracts";
import { ProviderError } from "../../../infra/providers/transport.js";
import { isAccessLost, refusalOf } from "../application/provider-refusals.js";

// HTTP's word for "it was here, and is no more": GitHub's for an issue that was deleted.
export const GONE = 410;

export function notRead(err: unknown): { gone: "closed" | "access_lost" } | { gone: null; why: TodayTrouble } {
  const why = refusalOf(err);
  if ((err as ProviderError).status === GONE) return { gone: "closed" };
  return isAccessLost(why) ? { gone: "access_lost" } : { gone: null, why };
}
