// WORK THAT WAS GIVEN A DATABASE TO READ (0.9.1, ADR 0069), beside the work orders of the Software Factory: which databases one
// attempt may ask, by their ids. That its employee may read a database is not enough: the work itself has to have been given
// it, by a person, by name -- and where it was, its employee still has to be let read it. Reading is all there is to it.
import type { RunToolScope } from "../../contexts/execution/application/connector-tools.port.js";

export const DATABASES_GIVEN = Symbol("DATABASES_GIVEN");

export interface DatabasesGiven {
  // (None: this work was given none.)
  databasesOf(orbitId: string, scope: RunToolScope): Promise<readonly string[]>;
}
