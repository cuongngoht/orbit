// HOW ORBIT TODAY'S PAGES READ (0.9.0). What waits for a person comes from their providers, Needs me, Governance, their
// missions, their mail and the messages employees proposed: a change of any of them is read again, and so is a change of the policy that lets them read.
// What may not be read any more is not shown any more, whatever was read of it before.
import type { OfficeArea } from "@orbit-web/contracts";
import { useEffect, useState } from "react";
import type { Loader, Resource } from "../../hooks/useResource";
import { useAppEvent } from "../../services/events/AppEvents";
import { useOfficeRead } from "../office/api";

const AREAS: readonly OfficeArea[] = ["today", "inbox", "missions", "email", "teams", "roster"];

export interface TodayRead<T> extends Resource<T> {
  // The policy no longer lets the person read this; what was asked for is not theirs to see any more.
  denied: boolean;
  gone: boolean;
}

export function useTodayRead<T>(load: Loader<T>, deps: unknown[], keepPrevious = false): TodayRead<T> {
  const read = useOfficeRead<T>(load, deps, AREAS, null, { keepPrevious });
  const { reload } = read;
  useAppEvent("approval.changed", () => void reload());
  useAppEvent("governance.changed", (e) => e.data.area === "policy" && void reload());
  const denied = read.errorCode === "policy_denied";
  const gone = read.errorCode === "not_found";
  return { ...read, data: denied || gone ? null : read.data, denied, gone };
}

const TICK_MS = 60_000;
// A page left open is read again this often: a day ends, and what was due is overdue, without anything changing.
const OLD_MS = 10 * 60_000;

// The server's moment of a read, carried on by the time that has passed here since: "3 minutes ago" is true for as long
// as it is shown, and a browser with a wrong clock says nothing wrong.
export function useMoment(asOf: string, reload: () => Promise<void>): string {
  const [passed, setPassed] = useState({ of: asOf, ms: 0 });
  useEffect(() => {
    const from = performance.now();
    const timer = setInterval(() => {
      const ms = performance.now() - from;
      setPassed({ of: asOf, ms });
      if (ms >= OLD_MS && !document.hidden) void reload();
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [asOf, reload]);
  return passed.of === asOf ? new Date(Date.parse(asOf) + passed.ms).toISOString() : asOf;
}
