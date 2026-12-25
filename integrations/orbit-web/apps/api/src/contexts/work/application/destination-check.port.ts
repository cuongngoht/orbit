// WHERE A TEMPLATE'S RESULTS GO (0.8.2): a mission template names the destinations its missions' accepted results are
// delivered to. The delivery context keeps them, and says here whether each is one of this account's that still takes
// deliveries -- held so until the template's transaction ends, so none is retired while it is being named.
export const DESTINATION_CHECK = Symbol("DESTINATION_CHECK");

export interface DestinationCheck {
  // Refuses (422) a destination that is not one of this account's, or that is retired -- unless the template already
  // named it (`named`: the destinations of the revision in force), which a person may leave where it is until they
  // take it out (nothing is delivered to it meanwhile).
  assertDestinations(orbitId: string, ids: readonly string[], named?: readonly string[]): Promise<void>;
}
