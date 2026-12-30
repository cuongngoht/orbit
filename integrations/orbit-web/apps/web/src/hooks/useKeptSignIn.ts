// THE END OF A SIGN-IN THAT WENT THROUGH A PROVIDER'S OWN PAGE: the answer waiting for this tab (services/signInAnswer.ts)
// is taken when the page it is for is first drawn, and finished once.
import type { SignInAnswer } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../services/api";
import { takeKeptAnswer, type KeptAnswer } from "../services/signInAnswer";

export type KeptSignIn<T> = { kind: "finishing" } | { kind: "done"; value: T } | { kind: "failed"; text: string } | { kind: "unusable" };

const begun = (kept: KeptAnswer): KeptSignIn<never> | null => (kept === null ? null : kept.kind === "unusable" ? { kind: "unusable" } : { kind: "finishing" });

export function useKeptSignIn<T>(key: string, finish: (answer: SignInAnswer) => Promise<T>, onFinished: (value: T) => void): KeptSignIn<T> | null {
  const [kept] = useState<KeptAnswer>(() => takeKeptAnswer(key));
  const [signIn, setSignIn] = useState<KeptSignIn<T> | null>(() => begun(kept));
  const sent = useRef(false);
  const latest = useRef({ finish, onFinished });
  useEffect(() => {
    latest.current = { finish, onFinished };
  });
  useEffect(() => {
    if (kept === null || kept.kind === "unusable" || sent.current) return;
    sent.current = true;
    latest.current.finish(kept.answer).then(
      (value) => {
        setSignIn({ kind: "done", value });
        latest.current.onFinished(value);
      },
      (err: unknown) => setSignIn({ kind: "failed", text: errorText(err) }),
    );
  }, [kept]);
  return signIn;
}
