// WHAT KEEPS A RULE FROM STARTING ANYTHING, whichever event it is given (pure): said in a simulation, and to whoever looks at
// what goes on by itself.
export interface RuleBlock {
  of: "source" | "template" | "department" | "grant" | "limit" | "reading" | "review" | "policy";
  // Which source, template or grant (null: it is none of these, or none of this account's).
  id: string | null;
  // As a clause.
  words: string;
}
