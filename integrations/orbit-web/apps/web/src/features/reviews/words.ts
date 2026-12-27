// How what is known of a prepared review is said (0.9.0, F7): one word, and where one tells more, a colour with it.
import type { PullReviewState, RanCommand, ReviewArea, ReviewOutlook, ReviewSeverity, TodayPrepared } from "@orbit-web/contracts";
import type { I18nContextValue, MessageKey } from "../../i18n";

type Colour = "danger" | "warning" | "informative" | "success" | "subtle";
export interface Word {
  key: MessageKey;
  colour: Colour;
}

export const STATE: Readonly<Record<PullReviewState, Word>> = {
  preparing: { key: "reviews.draft.state.preparing", colour: "informative" },
  asked: { key: "reviews.draft.state.asked", colour: "informative" },
  working: { key: "reviews.draft.state.working", colour: "informative" },
  checking: { key: "reviews.draft.state.checking", colour: "informative" },
  ready: { key: "reviews.draft.state.ready", colour: "success" },
  outdated: { key: "reviews.draft.state.outdated", colour: "warning" },
  stopped: { key: "reviews.draft.state.stopped", colour: "subtle" },
  let_go: { key: "reviews.draft.state.let_go", colour: "subtle" },
};

// What goes on, where the state alone does not tell it.
export const GOES_ON: Partial<Readonly<Record<PullReviewState, MessageKey>>> = {
  preparing: "reviews.draft.says.preparing",
  asked: "reviews.draft.says.asked",
  working: "reviews.draft.says.working",
  checking: "reviews.draft.says.checking",
};

export const SEVERITY: Readonly<Record<ReviewSeverity, Word>> = {
  blocker: { key: "reviews.severity.blocker", colour: "danger" },
  major: { key: "reviews.severity.major", colour: "warning" },
  minor: { key: "reviews.severity.minor", colour: "informative" },
  note: { key: "reviews.severity.note", colour: "subtle" },
};

export const AREA: Readonly<Record<ReviewArea, MessageKey>> = {
  behaviour: "reviews.area.behaviour",
  data: "reviews.area.data",
  compatibility: "reviews.area.compatibility",
  regression: "reviews.area.regression",
  tests: "reviews.area.tests",
  security: "reviews.area.security",
};

export const OUTLOOK: Readonly<Record<ReviewOutlook, Word>> = {
  prepare: { key: "reviews.outlook.prepare", colour: "success" },
  later: { key: "reviews.outlook.later", colour: "informative" },
  done: { key: "reviews.outlook.done", colour: "subtle" },
  never: { key: "reviews.outlook.never", colour: "subtle" },
};

// Beside the pull request on a list.
export const PREPARED: Readonly<Record<TodayPrepared, MessageKey>> = {
  under_way: "reviews.prepared.under_way",
  ready: "reviews.prepared.ready",
  outdated: "reviews.prepared.outdated",
};

export function ranText(c: RanCommand, t: I18nContextValue["t"]): string {
  if (c.timedOut) return t("reviews.draft.ranLate");
  return c.exitCode === null ? t("reviews.draft.ranNot") : t("reviews.draft.ranCode", { code: c.exitCode });
}
