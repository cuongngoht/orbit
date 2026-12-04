// Whether a time a line holds until is still to come: false from that moment on, so a page left open stops saying it
// (the API stops when it is read again) -- and false from the first draw for a time already past when the page draws.
import { useEffect, useState } from "react";

export function useStillAhead(at: string | null): boolean {
  const [passed, setPassed] = useState<string | null>(() => (at !== null && Date.parse(at) <= Date.now() ? at : null));
  useEffect(() => {
    if (at === null) return;
    const timer = setTimeout(() => setPassed(at), Math.min(Math.max(Date.parse(at) - Date.now(), 0), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [at]);
  return at !== null && passed !== at;
}
