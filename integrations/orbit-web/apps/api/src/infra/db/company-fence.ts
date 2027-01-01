// NOTHING OF A COMPANY BEING DELETED BEGINS (0.9.1, ADR 0068). A person's command is refused (enterCompany,
// contexts/shared/application/commands.ts). What Orbit Web does by its own clock asks nobody: each of those looks for rows
// that are due, of any account -- and leaves out, with this, those of a company its owner is deleting; so is a key or a
// webhook of one unknown. What is already under way is ended by the deletion itself, so what ends things (a run stopped, a
// container removed) never asks.
//
// `account` is the SQL, in the query this is put into, for the account a row is of.
export const notDeleting = (account: string): string => `NOT EXISTS (SELECT 1 FROM workforce.offices being_deleted WHERE being_deleted.account_id = ${account} AND being_deleted.deletion_id IS NOT NULL)`;
