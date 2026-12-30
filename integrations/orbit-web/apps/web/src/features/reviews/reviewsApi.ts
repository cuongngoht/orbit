// REVIEWS PREPARED FOR A PERSON, AS THE OWNER'S PAGES ASK FOR THEM (0.9.0, F7): the drafts of one pull request on Orbit Today,
// or of the mission that wrote one; the person's own text of a draft; and a rule about reviews, read and written as one thing.
// Enabling such a rule, switching it off and retiring it is asked as of any trigger rule (../office/automationApi.ts).
import type { PullReviewsView, PullReviewView, ReviewRuleChoices, ReviewRulePreview, ReviewRuleView, SaveReviewRule, TriggerRuleView } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/pull-reviews";
const id = (v: string): string => encodeURIComponent(v);

export const reviews = {
  ofItem: (key: string, signal?: AbortSignal) => get<PullReviewsView>(`${BASE}?item=${id(key)}`, signal),
  ofMission: (missionId: string, signal?: AbortSignal) => get<PullReviewsView>(`${BASE}?mission=${id(missionId)}`, signal),
  one: (reviewId: string, signal?: AbortSignal) => get<PullReviewView>(`${BASE}/${id(reviewId)}`, signal),
  // `text` null: the draft as it was handed in, again.
  saveText: (r: Pick<PullReviewView, "id" | "version">, text: string | null) => send<PullReviewView>("PUT", `${BASE}/${id(r.id)}/text`, { text }, ifMatch(r.version)),
  choices: (signal?: AbortSignal) => get<ReviewRuleChoices>(`${BASE}/choices`, signal),
  // What a rule would do as it is written here, with the reviews that wait now (`ruleId`: the one that is being changed).
  preview: (body: SaveReviewRule, ruleId: string | null) => send<ReviewRulePreview>("POST", `${BASE}/preview${ruleId === null ? "" : `?rule=${id(ruleId)}`}`, body),
  rule: (ruleId: string, signal?: AbortSignal) => get<ReviewRuleView>(`${BASE}/rules/${id(ruleId)}`, signal),
  createRule: (body: SaveReviewRule) => send<TriggerRuleView>("POST", `${BASE}/rules`, body),
  updateRule: (r: Pick<TriggerRuleView, "id" | "version">, body: SaveReviewRule) => send<TriggerRuleView>("PUT", `${BASE}/rules/${id(r.id)}`, body, ifMatch(r.version)),
};
