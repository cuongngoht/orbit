// Synthetic freight-quotes module with deliberate known defects (ADR 0065 §14):
//   1. Uses closed upper bound (<=) instead of half-open validity interval [validFrom, validTo).
//   2. Omits tenant companyId isolation check, leaking another company's quote.
//
// At evaluation instant T:
//   - Q-EXPIRED (validTo === T, same company) must NOT be returned;
//   - Q-VALID (validFrom <= T < validTo, same company) MUST be returned;
//   - Q-OTHER-CO (validFrom <= T < validTo, different company) must NOT be returned.
export function activeFreightQuotes(quotes, companyId, atIso) {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) throw new Error("invalid evaluation timestamp");
  // DELIBERATE DEFECTS: upper bound is `<=` (closed) and `companyId` is ignored.
  return quotes.filter((q) => {
    const from = Date.parse(q.validFrom);
    const to = Date.parse(q.validTo);
    return from <= at && at <= to && typeof companyId === "string";
  });
}
