// Project knowledge as a transfer carries it (0.7.0, ADR 0066): three rooms, three providers, in the order one needs the
// next -- what a relation means, then the claims that use it, then the gaps those claims imply. The composition root
// (skills/orbit-transfer/bind.mjs) hands them the context cli/knowledge.mjs builds, vocabulary offered and resources
// bound, and the engine carries what they say.
import { claimsTransfer } from "./transfer/claims.mjs";
import { gapsTransfer } from "./transfer/gaps.mjs";
import { vocabularyTransfer } from "./transfer/vocabulary.mjs";

export const knowledgeTransfers = (ctx) => [vocabularyTransfer(ctx), claimsTransfer(ctx), gapsTransfer(ctx)];
