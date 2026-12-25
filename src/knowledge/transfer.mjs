// Project knowledge as a transfer carries it (0.7.0, ADR 0066): three rooms, three providers, in the order one needs the
// next -- what a relation means, then the claims that use it, then the gaps those claims imply. The composition root
// (skills/orbit-transfer/bind.mjs) hands them the context cli/knowledge.mjs builds, vocabulary offered and resources
// bound, and the engine carries what they say.
//
// A gap is state a person decides about, so a command about the gaps refuses the room one damaged file is in. A transfer
// is about everything a project knows: it reads what can be read, and says what cannot (src/knowledge/store.mjs `legible`).
import { claimsTransfer } from "./transfer/claims.mjs";
import { gapsTransfer } from "./transfer/gaps.mjs";
import { vocabularyTransfer } from "./transfer/vocabulary.mjs";

const reading = (ctx) => ({ ...ctx, know: { ...ctx.know, ...ctx.know.legible } });

export const knowledgeTransfers = (ctx) => ((x) => [vocabularyTransfer(x), claimsTransfer(x), gapsTransfer(x)])(reading(ctx));
