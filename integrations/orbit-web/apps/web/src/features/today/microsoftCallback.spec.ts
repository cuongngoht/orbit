// THE PAGE MICROSOFT SENDS A PERSON BACK TO (0.9.0), its script run against a window the test makes: what the state begins
// with decides which part of Orbit Web the answer is kept for, and nothing else of the address is kept; an administrator
// who allowed Orbit Web for their organization reads one sentence, and nothing is kept; a browser that keeps nothing is
// told, and the code leaves the address bar all the same. The page loads its one script from Orbit Web itself (the CSP
// allows no other) and sends no referrer.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EMAIL_SIGN_IN_ANSWER_KEY, MICROSOFT_ANSWER_KEYS, MICROSOFT_CALLBACK_PATH, MICROSOFT_ERRANDS, SIGN_IN_ANSWER_LIMITS } from "@orbit-web/contracts";
import { describe, expect, it } from "vitest";

// The app's folder, wherever the suite runs from: a file it serves as it is written.
const WEB = ["", "apps/web", "integrations/orbit-web/apps/web"].map((p) => resolve(process.cwd(), p)).find((p) => existsSync(resolve(p, "public/orbit.svg"))) as string;
const at = (path: string): string => resolve(WEB, `public${path}`);
const SCRIPT = readFileSync(at("/oauth/microsoft/callback.js"), "utf8");
const PAGE = readFileSync(at(MICROSOFT_CALLBACK_PATH), "utf8");

function arrive(search: string, o: { storage?: "works" | "refuses" } = {}) {
  const stored = new Map<string, string>();
  const went: string[] = [];
  const rewritten: unknown[][] = [];
  const said = { textContent: "Finishing the sign-in at Microsoft…" };
  const back = { hidden: true };
  const w = {
    URLSearchParams,
    location: { search, pathname: MICROSOFT_CALLBACK_PATH, replace: (to: string) => void went.push(to) },
    sessionStorage: {
      setItem: (k: string, v: string) => {
        if (o.storage === "refuses") throw new DOMException("The operation is insecure.", "SecurityError");
        stored.set(k, v);
      },
    },
    history: { replaceState: (...args: unknown[]) => void rewritten.push(args) },
    document: { getElementById: (id: string) => (id === "said" ? said : id === "back" ? back : null) },
  };
  new Function("window", SCRIPT)(w);
  return { stored, went, rewritten, said: said.textContent, back };
}

const kept = (stored: Map<string, string>): Record<string, unknown> => Object.fromEntries([...stored].map(([k, v]) => [k, JSON.parse(v) as unknown]));

describe("the page Microsoft sends a person back to", () => {
  it("keeps the state and the code for the part of Orbit Web the person left from, and hands over to it", () => {
    for (const [errand, key, page] of [
      ["teams", MICROSOFT_ANSWER_KEYS.teams, "/#/settings/connections"],
      ["mailbox", EMAIL_SIGN_IN_ANSWER_KEY, "/#/settings/connectors"],
      ["sign_in", MICROSOFT_ANSWER_KEYS.sign_in, "/"],
    ] as const) {
      const r = arrive(`?code=1.AVoA-x_y&state=${errand}.Zm9vYmFy&session_state=abc`);
      expect(kept(r.stored)).toEqual({ [key]: { state: `${errand}.Zm9vYmFy`, code: "1.AVoA-x_y", error: null } });
      expect([r.went, r.rewritten]).toEqual([[page], []]);
    }
  });

  it("knows every errand there is, and no other", () => {
    for (const errand of MICROSOFT_ERRANDS) expect(arrive(`?code=c&state=${errand}.x&admin_consent=True`).said).not.toMatch(/none to finish/);
    for (const state of ["", "state=Zm9vYmFy", "state=elsewhere.x", "state=constructor.x", "state=__proto__.x"]) {
      const r = arrive(`?code=c-123&${state}`);
      expect([r.stored.size, r.went, r.rewritten, r.back.hidden]).toEqual([0, [], [[null, "", MICROSOFT_CALLBACK_PATH]], false]);
      expect(r.said).toMatch(/There is none to finish here/);
    }
  });

  it("keeps Microsoft's word when there is no code -- never its description, nor anything else the address says", () => {
    const r = arrive("?state=teams.Zm9v&error=access_denied&error_description=AADSTS65004%3A+leaked+text&error_uri=https%3A%2F%2Fleaked.example");
    expect(kept(r.stored)).toEqual({ [MICROSOFT_ANSWER_KEYS.teams]: { state: "teams.Zm9v", code: null, error: "access_denied" } });
    expect([...r.stored.values()].join()).not.toMatch(/leaked|AADSTS/);
  });

  it("keeps no value longer than the finish routes take", () => {
    const fits = (n: number) => "a".repeat(n);
    const state = `teams.${fits(SIGN_IN_ANSWER_LIMITS.state - 6)}`;
    expect(kept(arrive(`?state=${state}&code=${fits(SIGN_IN_ANSWER_LIMITS.code)}`).stored)).toEqual({ [MICROSOFT_ANSWER_KEYS.teams]: { state, code: fits(SIGN_IN_ANSWER_LIMITS.code), error: null } });
    expect(kept(arrive(`?state=${state}&code=${fits(SIGN_IN_ANSWER_LIMITS.code + 1)}&error=${fits(SIGN_IN_ANSWER_LIMITS.error + 1)}`).stored)).toEqual({ [MICROSOFT_ANSWER_KEYS.teams]: { state, code: null, error: null } });
    expect(arrive(`?state=${state}a&code=c`).stored.size).toBe(0);
  });

  it("thanks an administrator who allowed Orbit Web for their organization, and says when they did not; nothing is kept", () => {
    const allowed = arrive("?admin_consent=True&tenant=7d1c2f4e-0000-4000-8000-00000000000a&state=approval.organization&scope=https%3A%2F%2Fgraph.microsoft.com%2FChat.Read");
    expect(allowed.said).toMatch(/Orbit Web is allowed for your organization/);
    const declined = arrive("?error=access_denied&error_description=AADSTS65004&admin_consent=True&tenant=x&state=approval.mailboxes");
    expect(declined.said).toMatch(/was not allowed for your organization, and nothing was changed/);
    for (const r of [allowed, declined]) expect([r.stored.size, r.went, r.rewritten, r.back.hidden]).toEqual([0, [], [[null, "", MICROSOFT_CALLBACK_PATH]], true]);
  });

  it("in a browser that keeps nothing for the page, takes the code out of the address bar and says where to start again", () => {
    for (const [errand, where] of [["teams", "Settings › Connections"], ["mailbox", "Settings › Connectors"], ["sign_in", "the sign-in page"]] as const) {
      const r = arrive(`?code=c-123&state=${errand}.x`, { storage: "refuses" });
      expect([r.stored.size, r.went, r.rewritten, r.back.hidden]).toEqual([0, [], [[null, "", MICROSOFT_CALLBACK_PATH]], false]);
      expect(r.said).toContain("the sign-in was not finished");
      expect(r.said).toContain(where);
    }
  });

  it("is a page of Orbit Web's own: its one script from Orbit Web, deferred, no inline script or style, and no referrer sent on", () => {
    expect(MICROSOFT_CALLBACK_PATH).toBe("/oauth/microsoft/callback.html");
    expect(PAGE.match(/<script\b[^>]*>/g)).toEqual(['<script src="/oauth/microsoft/callback.js" defer>']);
    expect(PAGE.match(/<link\b[^>]*rel="stylesheet"[^>]*>/g)).toEqual(['<link rel="stylesheet" href="/oauth/microsoft/callback.css" />']);
    expect(existsSync(at("/oauth/microsoft/callback.css"))).toBe(true);
    expect(PAGE).not.toMatch(/<style|\son[a-z]+=/);
    expect(PAGE).toContain('<meta name="referrer" content="no-referrer" />');
    for (const id of ["said", "back"]) expect(PAGE).toContain(`id="${id}"`);
  });
});
