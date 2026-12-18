// THE PAGE A MAILBOX PROVIDER SENDS A PERSON BACK TO (0.8.2), its script run against a window the test makes: it keeps
// the state and the code -- or the provider's own word for why there is none -- for this tab alone, bounded as the
// finish route bounds them and nothing else the address says, takes them out of the address bar and the history, and
// hands over to Settings › Connectors; a browser that keeps nothing is told, and the code leaves the address bar all
// the same. The page loads its one script from Orbit Web itself (the CSP allows no other) and sends no referrer.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EMAIL_CALLBACK_PATH, EMAIL_LIMITS, EMAIL_SIGN_IN_ANSWER_KEY } from "@orbit-web/contracts";
import { describe, expect, it } from "vitest";

// The app's folder, wherever the suite runs from (as responsive.spec finds the theme): a file it serves as it is written.
const WEB = ["", "apps/web", "integrations/orbit-web/apps/web"].map((p) => resolve(process.cwd(), p)).find((p) => existsSync(resolve(p, "public/orbit.svg"))) as string;
const at = (path: string): string => resolve(WEB, `public${path}`);
const SCRIPT = readFileSync(at("/oauth/email/callback.js"), "utf8");
const PAGE = readFileSync(at(EMAIL_CALLBACK_PATH), "utf8");

function arrive(search: string, o: { storage?: "works" | "refuses" } = {}) {
  const stored = new Map<string, string>();
  const went: string[] = [];
  const rewritten: unknown[][] = [];
  const said = { textContent: "Finishing the mailbox sign-in…" };
  const w = {
    URLSearchParams,
    location: { search, pathname: EMAIL_CALLBACK_PATH, replace: (to: string) => void went.push(to) },
    sessionStorage: {
      setItem: (k: string, v: string) => {
        if (o.storage === "refuses") throw new DOMException("The operation is insecure.", "SecurityError");
        stored.set(k, v);
      },
    },
    history: { replaceState: (...args: unknown[]) => void rewritten.push(args) },
    document: { getElementById: (id: string) => (id === "said" ? said : null) },
  };
  new Function("window", SCRIPT)(w);
  const kept = stored.get(EMAIL_SIGN_IN_ANSWER_KEY);
  return { kept: kept === undefined ? undefined : (JSON.parse(kept) as Record<string, unknown>), raw: kept ?? "", went, rewritten, said };
}

describe("the mailbox sign-in's callback page", () => {
  it("keeps the provider's state and code for this tab, and hands over to Settings › Connectors in place of itself", () => {
    const r = arrive("?code=M.C507_BAY.2.U.0a1b&state=Zm9vYmFy&session_state=abc");
    expect(r.kept).toEqual({ state: "Zm9vYmFy", code: "M.C507_BAY.2.U.0a1b", error: null });
    expect(r.went).toEqual(["/#/settings/connectors"]);
    expect(r.rewritten).toEqual([]);
  });

  it("keeps the provider's word when there is no code -- never its description, nor anything else the address says", () => {
    const r = arrive("?state=Zm9v&error=access_denied&error_description=AADSTS65004%3A+leaked+text&iss=https%3A%2F%2Fleaked.example");
    expect(r.kept).toEqual({ state: "Zm9v", code: null, error: "access_denied" });
    expect(r.raw).not.toMatch(/leaked|AADSTS/);
    expect(r.went).toEqual(["/#/settings/connectors"]);
  });

  it("keeps no value longer than the finish route takes, and none that is empty", () => {
    const over = (n: number) => "a".repeat(n + 1);
    expect(arrive(`?state=${over(EMAIL_LIMITS.stateLength)}&code=${over(EMAIL_LIMITS.codeLength)}&error=${over(EMAIL_LIMITS.errorLength)}`).kept).toEqual({ state: null, code: null, error: null });
    const fits = (n: number) => "a".repeat(n);
    expect(arrive(`?state=${fits(EMAIL_LIMITS.stateLength)}&code=${fits(EMAIL_LIMITS.codeLength)}`).kept).toEqual({ state: fits(EMAIL_LIMITS.stateLength), code: fits(EMAIL_LIMITS.codeLength), error: null });
    expect(arrive("?state=&code=").kept).toEqual({ state: null, code: null, error: null });
  });

  it("in a browser that keeps nothing for the page, takes the code out of the address bar and says the mailbox was not connected", () => {
    const r = arrive("?code=c-123&state=s", { storage: "refuses" });
    expect(r.kept).toBeUndefined();
    expect(r.went).toEqual([]);
    expect(r.rewritten).toEqual([[null, "", EMAIL_CALLBACK_PATH]]);
    expect(r.said.textContent).toMatch(/not connected/);
  });

  it("is a page of Orbit Web's own: its one script from Orbit Web, deferred, no inline script, and no referrer sent on", () => {
    expect(EMAIL_CALLBACK_PATH).toBe("/oauth/email/callback.html");
    expect(existsSync(at(EMAIL_CALLBACK_PATH))).toBe(true);
    expect(PAGE).toContain('<script src="/oauth/email/callback.js" defer></script>');
    expect(PAGE.match(/<script\b[^>]*>/g)).toEqual(['<script src="/oauth/email/callback.js" defer>']);
    expect(PAGE).toContain('<meta name="referrer" content="no-referrer" />');
    expect(PAGE).toContain('id="said"');
    expect(SCRIPT).toContain(`var KEY = "${EMAIL_SIGN_IN_ANSWER_KEY}";`);
  });
});
