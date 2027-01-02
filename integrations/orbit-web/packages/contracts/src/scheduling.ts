// SCHEDULING (0.8.2): why a run exists -- its PURPOSE, typed by whoever asks for it -- and the CLASS admission orders it
// by. A run's purpose is written once, when it is asked for, and never changes; its class follows from it (and from
// whether its assignment ran before), so admission and every view read one word, never a sentence.
//
//   SECURITY_RECOVERY           work brought back after a run whose end was not known, or after a security stop a
//                               person reviewed and let retry
//   CRITICAL_INCIDENT           work an employee began by itself for what a person marked as critical, and everything
//                               that comes of it (0.9.1): before everything that does not run yet
//   REVIEW                      a lead deciding on what its team handed in
//   REVISION_UNBLOCK            work that waits on it: a revision asked for, an answer a part waits for, an answer given
//   FINALIZATION_PUBLICATION    a lead integrating its team's ended parts into the result it hands in
//   EXISTING_WORK_CONTINUATION  work already under way: resumed, retried, handed over, an answer in CEO Chat
//   NEW_WORK                    the first attempt of work given (by a person, a schedule, the Enterprise API, an
//                               automation, email, an objective, a lead's plan)
//   BACKGROUND                  what runs by itself and nobody waits for: the CEO's plan of the owner's day (0.9.0), and the
//                               first attempt of what an employee begins by itself (0.9.1). Last -- until it waited for days
//
// Admission orders an account's waiting runs by class first, so a review never queues behind new work whatever path
// that work came by; and holds back, for every review that can start, the capacity it needs (domain/admission.ts).
export const RUN_PURPOSES = ["work", "review", "integration", "answer", "revision", "information", "resume", "retry", "recovery"] as const;
export type RunPurpose = (typeof RUN_PURPOSES)[number];

export const SCHEDULING_CLASSES = ["SECURITY_RECOVERY", "CRITICAL_INCIDENT", "REVIEW", "REVISION_UNBLOCK", "FINALIZATION_PUBLICATION", "EXISTING_WORK_CONTINUATION", "NEW_WORK", "BACKGROUND"] as const;
export type SchedulingClass = (typeof SCHEDULING_CLASSES)[number];

export const isRunPurpose = (v: unknown): v is RunPurpose => typeof v === "string" && (RUN_PURPOSES as readonly string[]).includes(v);
export const isSchedulingClass = (v: unknown): v is SchedulingClass => typeof v === "string" && (SCHEDULING_CLASSES as readonly string[]).includes(v);

// Its place in the order: 0 first.
export const schedulingRank = (c: SchedulingClass): number => SCHEDULING_CLASSES.indexOf(c);

// The class of a run of this purpose. `attemptNo`: which attempt of its assignment it is (1: the first) -- work asked for
// again after an earlier attempt (handed over, say) continues existing work. `own`: its employee began the work by itself and
// nobody waits for it -- what anybody gives them goes before it. `critical`: whatever it is for, it is part of work that
// comes before everything else.
export function schedulingClassOf(o: { purpose: RunPurpose; attemptNo: number; own?: boolean; critical?: boolean }): SchedulingClass {
  const byPurpose: Record<RunPurpose, SchedulingClass> = {
    recovery: "SECURITY_RECOVERY",
    review: "REVIEW",
    revision: "REVISION_UNBLOCK",
    answer: "REVISION_UNBLOCK",
    information: "REVISION_UNBLOCK",
    integration: "FINALIZATION_PUBLICATION",
    resume: "EXISTING_WORK_CONTINUATION",
    retry: "EXISTING_WORK_CONTINUATION",
    work: o.attemptNo > 1 ? "EXISTING_WORK_CONTINUATION" : o.own === true ? "BACKGROUND" : "NEW_WORK",
  };
  const c = byPurpose[o.purpose];
  return o.critical === true && c !== "SECURITY_RECOVERY" ? "CRITICAL_INCIDENT" : c;
}

// WHAT A BOUNDED ANSWER OF AN EMPLOYEE IS FOR (0.9.0): it has no tool and no assignment, so it is no RunPurpose. A person
// waits in CEO Chat for the CEO's; the plan of a day is prepared by itself, after every review and all work -- and so is
// (0.9.1) what an employee's AI is asked about something one of their responsibilities found. And a person waits while it reads
// what they wrote an employee is to look after (`draft`): that is no work of the employee's, so it waits for none of theirs,
// and none of theirs waits for it.
export const CONVERSATION_PURPOSES = ["answer", "day_plan", "triage", "draft"] as const;
export type ConversationPurpose = (typeof CONVERSATION_PURPOSES)[number];

const CONVERSATION_CLASSES: Record<ConversationPurpose, SchedulingClass> = { answer: "EXISTING_WORK_CONTINUATION", day_plan: "BACKGROUND", triage: "BACKGROUND", draft: "EXISTING_WORK_CONTINUATION" };
// (`critical`: it is about something a person marked as critical, and that waits until it is answered.)
export const conversationClassOf = (purpose: ConversationPurpose, critical = false): SchedulingClass => (critical ? "CRITICAL_INCIDENT" : CONVERSATION_CLASSES[purpose]);

// The words a person reads for a class.
export const SCHEDULING_CLASS_TEXT: Record<SchedulingClass, string> = {
  SECURITY_RECOVERY: "Recovery",
  CRITICAL_INCIDENT: "Critical",
  REVIEW: "Review",
  REVISION_UNBLOCK: "Revision or answer",
  FINALIZATION_PUBLICATION: "Integration",
  EXISTING_WORK_CONTINUATION: "Continuing work",
  NEW_WORK: "New work",
  BACKGROUND: "Background",
};

// Classes that wait while reviews that could start hold the capacity they need: what is new, never what is under way.
export const HELD_FOR_REVIEWS: readonly SchedulingClass[] = ["NEW_WORK", "BACKGROUND"];
