// WHETHER A CONNECTOR'S PROVIDER WAS ASKED during one employee's call of a connector's tool (Employee intelligence,
// 0.8.2). The call carries its own mark through the asynchronous work it starts, and the mark is set only where Orbit Web
// is about to ask GitHub or Azure DevOps: a read, a work item's project check, a write, or a pull request's
// preparation. A call refused before any of them (a bad argument, no grant, the policy's word) marks nothing, so its
// grant is not told as used (ToolAnswer.uses). An approved write run later for the person who approved it runs outside
// any call, so asking there marks nothing.
import { AsyncLocalStorage } from "node:async_hooks";

export interface Asks {
  asked: boolean;
}

const calls = new AsyncLocalStorage<Asks>();

// Runs one call with its mark.
export const asking = <T>(asks: Asks, fn: () => Promise<T>): Promise<T> => calls.run(asks, fn);

// Orbit Web is about to ask the provider, for the call this runs in (if any).
export const asked = (): void => {
  const asks = calls.getStore();
  if (asks !== undefined) asks.asked = true;
};
