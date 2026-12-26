import { MICROSOFT_ANSWER_KEYS, ORBIT_WEB_VERSION } from "@orbit-web/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SignOut } from "../features/auth/useSignOut";
import { fakeApi, withStatus } from "../testing/fakeApi";
import { TRIAL, authStatus, authUser, setupRequired, signedOut } from "../testing/fixtures";
import { renderUi } from "../testing/render";
import { ChangePasswordPage } from "./ChangePasswordPage";
import { SignInPage } from "./SignInPage";

const rule = (list: HTMLElement, text: RegExp) => within(list).getByText(text).closest("li") as HTMLElement;

describe("the sign-in page: Orbit's own sign-in", () => {
  test("a username and a password, nothing of any AI provider, and the version at the foot", async () => {
    const api = fakeApi().on("POST", "/api/auth/login", () => authStatus());
    const onStatus = vi.fn();
    renderUi(<SignInPage status={signedOut()} onStatus={onStatus} onReload={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Sign in to Orbit Web" })).toBeInTheDocument();
    expect(screen.getByText(`Orbit Web ${ORBIT_WEB_VERSION}`, { exact: false })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Continue with Claude|claude\.ai/);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Username" }), "  Admin ");
    await userEvent.type(screen.getByLabelText(/^Password\W*$/), "a long passphrase");
    // The password can be shown, to check it.
    await userEvent.click(screen.getByRole("button", { name: "Show the password" }));
    expect(screen.getByLabelText(/^Password\W*$/)).toHaveAttribute("type", "text");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ state: "signed_in" })));
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ method: "POST", path: "/api/auth/login", body: { username: "Admin", password: "a long passphrase" } });
    expect(api.calls[0]?.headers["x-orbit-web"]).toBe("1");
  });

  test("a login on an installation nobody set up reads the state again", async () => {
    fakeApi().on("POST", "/api/auth/login", () => withStatus(409, { error: { code: "setup_required", message: "Set up the first administrator first." } }));
    const onReload = vi.fn();
    renderUi(<SignInPage status={signedOut()} onStatus={vi.fn()} onReload={onReload} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Username" }), "admin");
    await userEvent.type(screen.getByLabelText(/^Password\W*$/), "x");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
  });

  test("the first administrator: the one-time code, username admin by default, full name, company, the browser's time zone, an optional email, and the password rules shown live", async () => {
    const api = fakeApi().on("POST", "/api/auth/setup", () => authStatus());
    const onStatus = vi.fn();
    renderUi(<SignInPage status={setupRequired()} onStatus={onStatus} onReload={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Set up Orbit Web" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Username/ })).toHaveValue("admin");
    const zone = screen.getByRole("combobox", { name: /Time zone/ });
    expect(zone).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const rules = screen.getByRole("list", { name: "Password rules" });
    // Nothing typed: no rule is said to be broken yet.
    expect(rules.textContent).not.toContain("— not met");
    const password = screen.getByLabelText(/^Password\W*$/);
    await userEvent.type(password, "123456");
    expect(rule(rules, /At least 12 characters/).textContent).toContain("— not met");
    expect(rule(rules, /keyboard or number sequence/).textContent).toContain("— not met");
    await userEvent.clear(password);
    await userEvent.type(password, "admin-river-stone-42");
    expect(rule(rules, /At least 12 characters/).textContent).toContain("— met");
    expect(rule(rules, /Does not contain the username/).textContent).toContain("— not met");
    await userEvent.clear(password);
    await userEvent.type(password, "violet harbour lantern");
    for (const li of within(rules).getAllByRole("listitem")) expect(li.textContent).toContain("— met");
    // What is wrong is said all at once, before anything is sent.
    await userEvent.click(screen.getByRole("button", { name: "Create the administrator" }));
    expect(await screen.findByRole("list", { name: "What to correct" })).toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
    await userEvent.type(screen.getByRole("textbox", { name: /One-time setup code/ }), "ABCD-EFGH-1234");
    await userEvent.type(screen.getByRole("textbox", { name: /Full name/ }), "Ann Owner");
    await userEvent.type(screen.getByRole("textbox", { name: /Company name/ }), "Octo & Co");
    await userEvent.selectOptions(zone, "Asia/Ho_Chi_Minh");
    await userEvent.type(screen.getByLabelText(/Repeat the password/), "violet harbour lantern");
    await userEvent.click(screen.getByRole("button", { name: "Create the administrator" }));
    await waitFor(() => expect(onStatus).toHaveBeenCalled());
    expect(api.calls[0]?.body).toEqual({ code: "ABCD-EFGH-1234", username: "admin", password: "violet harbour lantern", fullName: "Ann Owner", companyName: "Octo & Co", timezone: "Asia/Ho_Chi_Minh", contactEmail: null });
  });

  test("a test installation's standing setup code is filled in for the first administrator, and sent as it is", async () => {
    const api = fakeApi().on("POST", "/api/auth/setup", () => authStatus());
    const onStatus = vi.fn();
    renderUi(<SignInPage status={setupRequired({ setupCode: "ORBIT-TEST-SETUP-2026" })} onStatus={onStatus} onReload={vi.fn()} />);
    const field = screen.getByRole("textbox", { name: /^Setup code/ });
    expect(field).toHaveValue("ORBIT-TEST-SETUP-2026");
    expect(screen.getByText(/standing setup code \(ORBIT_WEB_SETUP_CODE\), filled in/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: /Full name/ }), "Ann Owner");
    await userEvent.type(screen.getByLabelText(/^Password\W*$/), "violet harbour lantern");
    await userEvent.type(screen.getByLabelText(/Repeat the password/), "violet harbour lantern");
    await userEvent.click(screen.getByRole("button", { name: "Create the administrator" }));
    await waitFor(() => expect(onStatus).toHaveBeenCalled());
    expect(api.calls[0]?.body).toMatchObject({ code: "ORBIT-TEST-SETUP-2026", username: "admin", fullName: "Ann Owner" });
  });

  test("a trial installation says its login in a red bar, and says to change it", () => {
    fakeApi();
    renderUi(<SignInPage status={signedOut({ trial: TRIAL })} onStatus={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByText("Trial login admin / 123456 — change the password, never expose this installation")).toBeInTheDocument();
  });

  test("a password set by somebody else: the new one is held to the rules, and the change answers the new sign-in", async () => {
    const api = fakeApi().on("POST", "/api/auth/password", () => authStatus());
    const onChanged = vi.fn();
    const signOut: SignOut = { signOut: vi.fn(async () => undefined), signOutEverywhere: vi.fn(async () => undefined), busy: false, error: null, clear: vi.fn() };
    renderUi(<ChangePasswordPage status={authStatus({ user: authUser({ mustChangePassword: true }), trial: TRIAL })} onChanged={onChanged} signOut={signOut} />);
    expect(screen.getByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
    expect(screen.getByText(/Trial login admin \/ 123456/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Current password/), "123456");
    await userEvent.type(screen.getByLabelText(/^New password/), "admin12345678");
    await userEvent.type(screen.getByLabelText(/Repeat the new password/), "admin12345678");
    await userEvent.click(screen.getByRole("button", { name: "Change password and continue" }));
    expect(await screen.findByText(/password must not contain the username/)).toBeInTheDocument();
    expect(api.calls).toHaveLength(0);
    await userEvent.clear(screen.getByLabelText(/^New password/));
    await userEvent.type(screen.getByLabelText(/^New password/), "violet harbour lantern");
    await userEvent.clear(screen.getByLabelText(/Repeat the new password/));
    await userEvent.type(screen.getByLabelText(/Repeat the new password/), "violet harbour lantern");
    await userEvent.click(screen.getByRole("button", { name: "Change password and continue" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ state: "signed_in" })));
    expect(api.calls[0]?.body).toEqual({ currentPassword: "123456", newPassword: "violet harbour lantern" });
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut.signOut).toHaveBeenCalled();
  });
});

describe("signing in with Microsoft", () => {
  const START = "/api/auth/microsoft/start";
  const FINISH = "/api/auth/microsoft/finish";
  const answer = (over: object = {}) => window.sessionStorage.setItem(MICROSOFT_ANSWER_KEYS.sign_in, JSON.stringify({ state: "sign_in.abc", code: "1.AVoA", error: null, ...over }));
  afterEach(() => {
    window.sessionStorage.clear();
    window.location.hash = "";
  });

  test("is offered only once somebody here let an account sign them in, beside the password and never in its place", async () => {
    fakeApi();
    const page = renderUi(<SignInPage status={signedOut()} onStatus={vi.fn()} onReload={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Sign in with Microsoft" })).toBeNull();
    page.unmount();
    renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Sign in with Microsoft" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password\W*$/)).toBeInTheDocument();
  });

  test("goes to Microsoft; a start the server refuses is said, and goes nowhere", async () => {
    const go = vi.fn();
    let refused = true;
    const api = fakeApi().on("POST", START, () => (refused ? withStatus(503, { error: { code: "microsoft_unavailable", message: "Signing in with Microsoft does not work here now: use your password." } }) : { authorizationUrl: "https://login.example/authorize", expiresAt: "2026-11-20T09:40:00.000Z" }));
    renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={vi.fn()} onReload={vi.fn()} go={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in with Microsoft" }));
    expect(await screen.findByText(/use your password/)).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
    refused = false;
    await userEvent.click(screen.getByRole("button", { name: "Sign in with Microsoft" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://login.example/authorize"));
    expect(screen.queryByText(/use your password/)).toBeNull();
    expect(api.calls.map((c) => [c.method, c.path, c.body])).toEqual([["POST", START, undefined], ["POST", START, undefined]]);
  });

  test("back from it the page finishes the sign-in once, and goes on at the address that was open before", async () => {
    window.location.hash = "#/office/today";
    const go = vi.fn();
    const api = fakeApi().on("POST", START, () => ({ authorizationUrl: "https://login.example/authorize", expiresAt: "2026-11-20T09:40:00.000Z" })).on("POST", FINISH, () => authStatus({ microsoft: true }));
    const left = renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={vi.fn()} onReload={vi.fn()} go={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in with Microsoft" }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    left.unmount();

    // Microsoft's page sends it back to the bare address.
    window.location.hash = "";
    answer();
    const onStatus = vi.fn();
    renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={onStatus} onReload={vi.fn()} go={go} />);
    expect(screen.getByText("Signing in…")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Sign in" })).toBeNull();
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ state: "signed_in" })));
    expect(window.location.hash).toBe("#/office/today");
    expect(api.calls.filter((c) => c.path === FINISH).map((c) => c.body)).toEqual([{ state: "sign_in.abc", code: "1.AVoA", error: null }]);
    expect(window.sessionStorage).toHaveLength(0);
  });

  test("somebody Orbit Web does not know is not let in, and the password is still there; an answer nobody can read says to start again", async () => {
    answer();
    const api = fakeApi().on("POST", FINISH, () => withStatus(403, { error: { code: "identity_not_allowed", message: "This Microsoft account does not sign anybody in here. Sign in with your password, then let it in under Settings › Connections." } }));
    const onStatus = vi.fn();
    const page = renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={onStatus} onReload={vi.fn()} />);
    expect(await screen.findByText(/does not sign anybody in here/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Username" })).toBeInTheDocument();
    expect(onStatus).not.toHaveBeenCalled();
    page.unmount();
    answer({ code: null });
    renderUi(<SignInPage status={signedOut({ microsoft: true })} onStatus={onStatus} onReload={vi.fn()} />);
    expect(screen.getByText(/could not be read, so you were not signed in/)).toBeInTheDocument();
    expect(api.calls).toHaveLength(1);
  });
});
