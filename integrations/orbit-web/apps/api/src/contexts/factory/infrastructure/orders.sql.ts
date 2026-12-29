// WHICH WORK ORDERS GO ON, asked of all of them in a query (Factory, infrastructure): what domain/order-end.ts says of one. `o`
// is the order, `m` its mission, `a` its root assignment.
export const ORDERS_AND_WORK = `factory.orders o
         JOIN workforce.missions m ON m.account_id = o.account_id AND m.id = o.mission_id
         JOIN workforce.assignments a ON a.account_id = o.account_id AND a.id = o.root_assignment_id`;
export const GOES_ON = "(o.state NOT IN ('ACCEPTED', 'CANCELLED', 'FAILED') AND m.state = 'open' AND a.state NOT IN ('CANCELLING', 'CANCELLED', 'FAILED_FINAL'))";
