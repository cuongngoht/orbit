// Giving a thing away, in two steps: what the person says, then exactly what would be given. What a provider says of the thing
// is never written into the words of the work, and what is given is what was shown -- once.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayDelegationAsk, TodayDelegationChoices, TodayItemView, TodayMessageView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { delegationChoices, delegationPreview, departmentChoice, ENGINEERING, FINANCE, ITEM_ISSUE, ITEM_REVIEW, ITEM_TALK, messageView, reviewItem, TODAY_DAY, TODAY_MISSION, TODAY_NOW, talkItem, todayItem } from "../../testing/todayFixtures";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { DelegateDialog } from "./DelegateDialog";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const M = { day: TODAY_DAY, timezone: browserTimeZone(), now: TODAY_NOW };
const at = (key: string, what: string) => `/api/today/items/${encodeURIComponent(key)}/${what}`;

function open(choices: TodayDelegationChoices = delegationChoices(), item: TodayItemView = todayItem(), messages: TodayMessageView[] = []) {
  const [go, onClose, onDone] = [vi.fn(), vi.fn(), vi.fn()];
  const a = fakeApi().on("POST", at(item.key, "delegation-preview"), () => delegationPreview());
  renderLive(<DelegateDialog item={item} choices={choices} messages={messages} m={M} go={go} onClose={onClose} onDone={onDone} />);
  return { a, go, onClose, onDone, dialog: within(screen.getByRole("dialog")) };
}
const asked = (a: FakeApi, key = ITEM_ISSUE) => a.calls.filter((c) => c.path === at(key, "delegation-preview")).map((c) => c.body as TodayDelegationAsk);
const given = (a: FakeApi, key = ITEM_ISSUE) => a.calls.filter((c) => c.path === at(key, "delegate"));
const MADE = { linkId: "l1", mission: { missionId: TODAY_MISSION, assignmentId: "as1", state: "PREPARING", employeeId: "e1", resourceVersion: 1, href: "", correlationId: "c" } };

describe("who gets it, and what is wanted", () => {
  test("each department with what speaks for it, the best suggested; the words name the thing only to who may read it", async () => {
    const { a, dialog } = open();
    const engineering = dialog.getByRole("radio", { name: "Engineering" });
    expect(engineering).toBeChecked();
    expect(engineering).toHaveAccessibleDescription("Mai leads it. May read acme/app. Answers for: login. In hand: 1 open, 1 at work.");
    expect(dialog.getByRole("radio", { name: "Finance" })).toHaveAccessibleDescription("Lan leads it. May not read acme/app. Has nothing in hand.");
    expect(dialog.getAllByText("Suggested")).toHaveLength(1);
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Look into acme/app #12");
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveValue("Find out what causes this issue and what it would take to settle it.");
    expect(dialog.getByRole("checkbox", { name: /^What Orbit knows of it goes along/ })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "A copy of acme/app goes along to work in" })).not.toBeChecked();
    // To one that may not read the place nothing of it is named, and the person says what it is about.
    await userEvent.click(dialog.getByRole("radio", { name: "Finance" }));
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Look into an issue");
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveValue("");
    expect(dialog.getByText("Nothing of it goes along, so say here what it is about.")).toBeInTheDocument();
    expect(dialog.getByText(/^Finance may not read acme\/app, so nothing of it goes along\./)).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open the company's access" })).toHaveAttribute("href", "#/office/company/access");
    expect(dialog.queryByRole("checkbox")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    expect(await dialog.findByText("Say what should be done.")).toBeInTheDocument();
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveFocus();
    expect(asked(a)).toEqual([]);
  });

  test("what the person wrote stays theirs whoever gets it, and is sent as it was meant: files and criteria a line each, the day where they are", async () => {
    const { a, dialog } = open();
    await userEvent.clear(dialog.getByRole("textbox", { name: "Title" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Why the login fails");
    await userEvent.clear(dialog.getByRole("textbox", { name: "Files to hand in, one per line" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Files to hand in, one per line" }), "notes.md{enter}{enter} plan.md ");
    await userEvent.clear(dialog.getByRole("textbox", { name: "What makes it good enough, one per line" }));
    await userEvent.click(dialog.getByRole("radio", { name: "Finance" }));
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Why the login fails");
    await userEvent.click(dialog.getByRole("radio", { name: "Engineering" }));
    await userEvent.type(dialog.getByLabelText("Due day (optional)"), "2026-11-23");
    await userEvent.click(dialog.getByRole("checkbox", { name: "A copy of acme/app goes along to work in" }));
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    await waitFor(() => expect(asked(a)).toHaveLength(1));
    expect(asked(a)[0]).toEqual({
      work: { departmentId: ENGINEERING, title: "Why the login fails", goal: "Find out what causes this issue and what it would take to settle it.", deliverables: [{ name: "notes.md", required: true }, { name: "plan.md", required: true }], acceptanceCriteria: [], due: { day: "2026-11-23", time: "17:00" } },
      template: null,
      share: true,
      messages: [],
      copy: true,
    });
  });

  test("a department that cannot take work says why and is not chosen; none at all leads to where one is made", async () => {
    const closed = departmentChoice({ id: FINANCE, name: "Finance", manager: null, closed: { code: "no_manager", message: "Nobody leads Finance." }, fit: { reads: true, words: [], open: 0, executing: 0, waiting: 0, reviews: 0 } });
    const { dialog } = open(delegationChoices({ departments: [closed, departmentChoice()] }));
    expect(dialog.getByRole("radio", { name: "Finance" })).toBeDisabled();
    expect(dialog.getByText("Nobody leads Finance.")).toBeInTheDocument();
    expect(dialog.getByRole("radio", { name: "Engineering" })).toBeChecked();
    expect(dialog.queryByText("Suggested")).toBeNull();
  });

  test("a company with no department has nobody to give it to: it says where one is made, and asks for nothing", () => {
    const { dialog } = open(delegationChoices({ departments: [] }));
    expect(dialog.getByRole("link", { name: "Open the office" })).toHaveAttribute("href", "#/office");
    expect(dialog.queryByRole("textbox")).toBeNull();
    expect(dialog.getByRole("button", { name: "See what is given" })).toHaveAttribute("aria-disabled", "true");
  });

  test("a pull request's copy is of the branch it goes into; a place the company does not have is said, with where it is added", async () => {
    const { dialog } = open(delegationChoices({ key: ITEM_REVIEW }), reviewItem());
    expect(dialog.getByRole("checkbox", { name: "A copy of the branch it goes into goes along, never the code it proposes" })).toBeInTheDocument();
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Prepare my review of acme/app #34");
  });

  test("a place that is not the company's is read by no department: that is said, with where it is added", () => {
    const { dialog } = open(delegationChoices({ registered: false, departments: [departmentChoice({ fit: { ...departmentChoice().fit, reads: false } })] }));
    expect(dialog.getByText(/^acme\/app is not registered with your company, so no department may read it and nothing of it goes along\./)).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open the company's repositories" })).toHaveAttribute("href", "#/office/company/repositories");
  });

  test("of a conversation nothing goes along but what is ticked, word for word", async () => {
    const messages = [messageView("m1"), messageView("m2", { mine: true, by: "Ann Nguyen", text: "On it." }), messageView("m3", { text: null, attachments: 1 })];
    const { a, dialog } = open(delegationChoices({ key: ITEM_TALK, place: null, registered: false, departments: [departmentChoice({ fit: { ...departmentChoice().fit, reads: null } })] }), talkItem(), messages);
    const boxes = within(dialog.getByRole("group", { name: "Messages that go along, word for word" })).getAllByRole("checkbox");
    // One with nothing written in it has no words to give.
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box).not.toBeChecked();
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Prepare my answer");
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveValue("");
    await userEvent.click(boxes[0]!);
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveValue("Read the messages that go with this and prepare what I need to answer them.");
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    await waitFor(() => expect(asked(a, ITEM_TALK)).toHaveLength(1));
    expect(asked(a, ITEM_TALK)[0]).toMatchObject({ messages: ["m1"], copy: false });
    // Not even who wrote it is in the words of the work.
    expect(JSON.stringify(asked(a, ITEM_TALK)[0]!.work)).not.toMatch(/Lan|quote/);
  });

  test("from a template: its fields as they are named and typed, one of a known name filled by Orbit, and who it goes to", async () => {
    const template = { id: "7e000000-0000-4000-8000-000000000001", name: "Triage", revision: 3, title: "Triage an issue", goal: "Say what it takes.", target: { kind: "department", name: "Engineering" }, inputSchema: { type: "object", properties: { title: { type: "string" }, area: { type: "string", description: "Which part of the app", enum: ["web", "api"] }, deep: { type: "boolean" }, days: { type: "integer" } }, required: ["title", "area"], additionalProperties: false } } as unknown as TodayDelegationChoices["templates"][number];
    const { a, dialog } = open(delegationChoices({ templates: [template] }));
    await userEvent.click(dialog.getByRole("tab", { name: "From a mission template" }));
    expect(dialog.getByText("Say what it takes.")).toBeInTheDocument();
    expect(dialog.getByText("Goes to Engineering.")).toBeInTheDocument();
    expect(dialog.getByRole("textbox", { name: "title" })).toHaveAccessibleDescription("Left empty, it is filled with what is known of it.");
    // What only the person can say is asked for before anything is sent.
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    expect(await dialog.findAllByText("This has to be given.")).toHaveLength(1);
    expect(asked(a)).toEqual([]);
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: /^area/ }), "api");
    expect(dialog.queryByText("This has to be given.")).toBeNull();
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "deep" }), "Yes");
    await userEvent.type(dialog.getByRole("textbox", { name: "days" }), "3");
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    await waitFor(() => expect(asked(a)).toHaveLength(1));
    expect(asked(a)[0]).toEqual({ work: null, template: { id: template.id, revision: 3, input: { area: "api", deep: true, days: 3 } }, share: true, messages: [], copy: false });
  });
});

describe("exactly what would be given", () => {
  const toPreview = async (dialog: ReturnType<typeof within>) => {
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    await dialog.findByRole("heading", { name: "This is what is given" });
  };
  const part = (dialog: ReturnType<typeof within>, name: string) => dialog.getByRole("region", { name });

  test("who, why them, from when, the words, every field that goes along, what they may read, and what it runs with", async () => {
    const { a, dialog, onDone } = open();
    a.on("POST", at(ITEM_ISSUE, "delegation-preview"), () =>
      delegationPreview({
        starts: { now: false, behind: "Tidy the sign-in", notReady: null },
        work: { title: "Look into acme/app #12", goal: "Find out.\nThen say so.", deliverables: [{ name: "analysis.md", required: true }, { name: "log.txt", required: false }], acceptanceCriteria: ["One recommendation"], deadline: "2026-11-21T10:00:00.000Z" },
        access: { place: "acme/app", registered: true, reads: true, copies: [{ source: "github", fullName: "acme/app", branch: "main" }], notCopied: null },
        follows: { missionId: "m0", title: "The first look", state: "completed" },
      }),
    ).on("POST", at(ITEM_ISSUE, "delegate"), () => MADE);
    await toPreview(dialog);
    // The keyboard goes on from the step's heading, and nothing was given yet.
    expect(dialog.getByRole("heading", { name: "This is what is given" })).toHaveFocus();
    // There is nothing to press in what is read: it takes the keyboard itself, to be scrolled by it.
    await userEvent.tab();
    expect(dialog.getByRole("group", { name: "This is what is given" })).toHaveFocus();
    expect(dialog.getByText("Nothing was given yet.")).toBeInTheDocument();
    const who = part(dialog, "Who gets it");
    expect(who).toHaveTextContent("Goes toMai, who leads Engineering");
    expect(who).toHaveTextContent("Why themMay read acme/app. Answers for: login. In hand: 1 open, 1 at work.");
    expect(who).toHaveTextContent("Startsafter “Tidy the sign-in”, which Mai has now");
    expect(who).toHaveTextContent("FollowsThe first look: completed");
    const wanted = part(dialog, "What is wanted");
    expect(within(wanted).getByText(/Then say so\./).textContent).toBe("Find out.\nThen say so.");
    expect(within(wanted).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["analysis.md", "log.txt (if it helps)", "One recommendation"]);
    const along = part(dialog, "What goes along");
    expect(along).toHaveTextContent("Mai reads this as it is here. Read at GitHub just now.");
    expect(along).toHaveTextContent("label#12titleFix the login");
    expect(part(dialog, "What they may read")).toHaveTextContent("Where it isMai may read acme/appCopy to work inacme/app, branch main");
    expect(part(dialog, "What it runs with")).toHaveTextContent("Claude Code · sonnet · highUp to 60 minutes at a time, 1 vCPU, 2 GiB");
    expect(given(a)).toEqual([]);

    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("“Look into acme/app #12” is with Mai now."));
    const [one] = given(a);
    expect(one!.body).toEqual({ ...asked(a)[0], basis: delegationPreview().basis });
    expect(one!.headers["idempotency-key"]).toBeTruthy();
  });

  test("what does not go along is said with why, and what a person may read of it", async () => {
    const { a, dialog } = open();
    a.on("POST", at(ITEM_ISSUE, "delegation-preview"), () => delegationPreview({ shared: [], withheld: { code: "not_readable", message: "Mai may not read acme/app, so nothing of it is given." }, access: { place: "acme/app", registered: true, reads: false, copies: [], notCopied: null }, starts: { now: false, behind: null, notReady: "Their workplace is being made." } }));
    await toPreview(dialog);
    expect(part(dialog, "What goes along")).toHaveTextContent("Mai may not read acme/app, so nothing of it is given.");
    expect(part(dialog, "What they may read")).toHaveTextContent("Mai may not read acme/app");
    expect(part(dialog, "Who gets it")).toHaveTextContent("once Mai can work. Their workplace is being made.");
  });

  test("changed since it was shown, nothing is given: it is shown again with what changed, and given as it is now", async () => {
    const { a, dialog, onDone } = open();
    const now = { ...delegationPreview().basis, source: "a".repeat(64) };
    let times = 0;
    a.on("POST", at(ITEM_ISSUE, "delegate"), () => {
      times += 1;
      if (times > 1) return { ...MADE, mission: { ...MADE.mission, state: "QUEUED" } };
      return withStatus(409, { error: { code: "preview_changed", message: "It changed.", details: { changed: ["source", "shared"], preview: delegationPreview({ basis: now, shared: [{ name: "title", value: "Fix the sign-in" }] }) } } });
    });
    await toPreview(dialog);
    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    expect(await dialog.findByText("Something changed since you looked, so nothing was given. Look at it again: the thing itself, what goes along.")).toBeInTheDocument();
    expect(part(dialog, "What goes along")).toHaveTextContent("Fix the sign-in");
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("“Look into acme/app #12” waits until Mai is done with other work."));
    const [first, second] = given(a);
    expect((second!.body as { basis: unknown }).basis).toEqual(now);
    expect(second!.headers["idempotency-key"]).not.toBe(first!.headers["idempotency-key"]);
  });

  test("no answer came: pressed again, it is the same one time, so it cannot be made twice", async () => {
    const { a, dialog, onDone } = open();
    let times = 0;
    a.on("POST", at(ITEM_ISSUE, "delegate"), () => {
      times += 1;
      if (times === 1) throw new TypeError("Failed to fetch");
      return MADE;
    });
    await toPreview(dialog);
    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    expect(await dialog.findByText(/Failed to fetch|reach/i)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const keys = given(a).map((c) => c.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test("given from another tab meanwhile, it leads to that mission and gives nothing", async () => {
    const { a, dialog, onDone, go } = open();
    a.on("POST", at(ITEM_ISSUE, "delegate"), () => withStatus(409, { error: { code: "already_delegated", message: "It was given.", details: { missionId: TODAY_MISSION, title: "Look into it" } } }));
    await toPreview(dialog);
    await userEvent.click(dialog.getByRole("button", { name: "Give it to Mai" }));
    expect(await dialog.findByRole("heading", { name: "It was given already" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("link", { name: "Look into it" }));
    expect(go).toHaveBeenLastCalledWith("mission", TODAY_MISSION);
    expect(dialog.queryByRole("button", { name: /^Give it/ })).toBeNull();
    expect(dialog.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  test("gone back from, what was said is still there; refused for another reason, that is said beside it", async () => {
    const { a, dialog } = open();
    await userEvent.clear(dialog.getByRole("textbox", { name: "Title" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "Why the login fails");
    await toPreview(dialog);
    await userEvent.click(dialog.getByRole("button", { name: "Change it" }));
    expect(dialog.getByRole("heading", { name: "Give it to somebody" })).toHaveFocus();
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Why the login fails");
    a.on("POST", at(ITEM_ISSUE, "delegation-preview"), () => withStatus(422, { error: { code: "time_is_over", message: "That time is over." } }));
    await userEvent.click(dialog.getByRole("button", { name: "See what is given" }));
    expect(await dialog.findByText("That time is over.")).toBeInTheDocument();
    expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Why the login fails");
  });
});
