// What Orbit Today says in passing (0.9.0), over whatever page is open: in one place, for as long as it takes to read it.
// Nothing is said there alone -- a reminder, a briefing, what was put off are all found on Orbit Today too.
import { Toast, ToastTitle, useToastController } from "@fluentui/react-components";
import { useCallback } from "react";

export const TOASTER = "orbit-today";
export const TOAST_MS = 10_000;

// Says that something the person did went through, where what it was done to is not in sight any more.
export function useSaid(): (text: string) => void {
  const { dispatchToast } = useToastController(TOASTER);
  return useCallback(
    (text: string) =>
      dispatchToast(
        <Toast>
          <ToastTitle>{text}</ToastTitle>
        </Toast>,
        { intent: "success", timeout: TOAST_MS },
      ),
    [dispatchToast],
  );
}
