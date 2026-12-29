// A SOFTWARE REQUIREMENT, AND WHETHER THE FACTORY MAKES IT (ADR 0065 §§19.2, 19.3). Two decisions that are never one press:
//   1. what is wanted is accepted: it is frozen as it says now, and nothing starts;
//   2. exactly that is given to the Software Factory: one work order is made of it, once.
// What was drafted is kept as soon as it was: a step that is refused after it goes on with that requirement, and never drafts
// a second one. It can be left as a draft and gone on with later (`drafted`), and said in other words, which is a new revision
// and a draft again. A thing of Orbit Today drafts it by its own command, which keeps which thing it came from (`draftWith`).
//
// (0.9.0) It says what its owner says, and nothing besides. In 0.8.2 it came with an exclusion, a risk, a criterion and two
// reasons that nobody had written, and kept them as its owner's word.
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  Select,
  Spinner,
  Text,
  Textarea,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkCircle16Filled, LockClosed16Regular } from "@fluentui/react-icons";
import {
  DELIVERY_TARGETS,
  type Deliverable,
  type DeliveryTarget,
  type FactoryReadinessView,
  type FactoryRequirementDraftRequest,
  type FactoryRequirementRevisionView,
  type FactoryRequirementView,
  type FactoryTargetClosedBy,
  type FactoryTransferRequest,
  type FactoryTransferResult,
  type ProjectBindingView,
} from "@orbit-web/contracts";
import { useState, type FormEvent } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useOnce } from "../../hooks/useOnce";
import { useResource, type Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { factoryApi } from "../office/factoryApi";
import { Facts, type Fact } from "../office/FactoryParts";
import { blockerWords, eitherTarget } from "../office/factoryWords";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { RadioCards } from "../office/RadioCards";
import { useStepped } from "../today/keyboard";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  surface: { width: "min(680px, 95vw)", maxWidth: "min(680px, 95vw)" },
  form: { display: "contents" },
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  steps: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", gap: "8px" },
  step: {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  now: { backgroundColor: tokens.colorBrandBackground2, ...shorthands.borderColor(tokens.colorBrandStroke1) },
  done: { backgroundColor: tokens.colorPaletteGreenBackground1, ...shorthands.borderColor(tokens.colorPaletteGreenBorder1) },
  stepWords: { display: "flex", flexDirection: "column", minWidth: 0 },
  targets: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "8px" },
  // (Set after the fields around it: without this what is said of them stands against them.)
  why: { display: "block", marginTop: "6px", marginBottom: 0 },
  title: { ":focus-visible": { outlineStyle: "none" } },
});

export interface FactoryTransferDialogProps {
  open: boolean;
  onClose: () => void;
  conversationId?: string | null;
  initialObjective?: string;
  initialCriteria?: string;
  sourceMissionIds?: string[];
  sourceRecordIds?: string[];
  sourceRecordTitles?: string[];
  // (0.9.0) One that was drafted before, to go on with where it stands.
  drafted?: FactoryRequirementView | null;
  // (0.9.0) How it is drafted (absent: as a requirement of its own), under the key of the one time that is meant.
  draftWith?: (body: FactoryRequirementDraftRequest, key: string) => Promise<FactoryRequirementView>;
  onTransferred?: (result: FactoryTransferResult) => void;
}

// ---- what is wanted -----------------------------------------------------------------------------------------------------------

interface Words {
  readonly objective: string;
  readonly criteria: string;
  readonly exclusions: string;
  readonly risks: string;
  readonly outputs: string;
  // (null: nobody chose. The only project there is, is offered then.)
  readonly project: string | null;
}

const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const saidBy = (r: FactoryRequirementRevisionView): Words => ({
  objective: r.objective,
  criteria: r.acceptanceCriteria.map((c) => c.description).join("\n"),
  exclusions: r.exclusions.join("\n"),
  risks: r.risks.join("\n"),
  outputs: r.deliverables.map((d) => d.name).join("\n"),
  project: r.projectBindingId ?? "",
});

// What a revision says, as a new one of the same requirement would say it: also what this dialog has no field for.
const saidIn = (r: FactoryRequirementRevisionView): FactoryRequirementDraftRequest => ({
  sourceKind: r.sourceKind,
  conversationId: r.conversationId,
  proposalId: r.proposalId,
  sourceMissionIds: r.sourceMissionIds,
  sourceRecordIds: r.sourceRecordIds,
  handoffHashes: r.handoffHashes,
  fileHashes: r.fileHashes,
  objective: r.objective,
  functionalRequirements: r.functionalRequirements,
  nonFunctionalRequirements: r.nonFunctionalRequirements,
  acceptanceCriteria: r.acceptanceCriteria,
  constraints: r.constraints,
  exclusions: r.exclusions,
  risks: r.risks,
  deliverables: r.deliverables,
  projectBindingId: r.projectBindingId,
});

// The criteria as lines; one that says what it said before keeps its id.
function criteriaOf(text: string, before: readonly { id: string; description: string }[]): { id: string; description: string }[] {
  const lines = linesOf(text);
  const kept = lines.map((description) => before.find((c) => c.description === description));
  let next = before.length;
  return lines.map((description, i) => kept[i] ?? { id: `AC-${(next += 1)}`, description });
}

// The files by their names; one that was there before stays as needed as it was.
const outputsOf = (text: string, before: readonly Deliverable[]): Deliverable[] => linesOf(text).map((name) => before.find((d) => d.name === name) ?? { name, required: true });

const MISSING = ["objective", "criteria", "outputs"] as const;
const missingIn = (w: Words): (typeof MISSING)[number][] => MISSING.filter((k) => linesOf(w[k]).length === 0);

function Lines({ name, value, wrong, onChange, rows = 2, required = false }: { name: string; value: string; wrong?: string | undefined; onChange: (v: string) => void; rows?: number; required?: boolean }) {
  return (
    <Field label={name} required={required} validationMessage={wrong}>
      <Textarea value={value} rows={Math.min(8, Math.max(rows, value.split("\n").length))} resize="vertical" onChange={(_, d) => onChange(d.value)} />
    </Field>
  );
}

function Wanted({ words: w, project, tried, bindings, records, onChange }: { words: Words; project: string; tried: boolean; bindings: Resource<ProjectBindingView[]>; records: { titles: readonly string[]; along: boolean; onAlong: (yes: boolean) => void } | null; onChange: (w: Words) => void }) {
  const { t } = useI18n();
  const missing = tried ? missingIn(w) : [];
  const wrong = (k: (typeof MISSING)[number]): string | undefined => (missing.includes(k) ? t(`factory.transfer.${k}.missing`) : undefined);
  const set = (change: Partial<Words>): void => onChange({ ...w, ...change });
  return (
    <>
      <Lines name={t("factory.transfer.objective")} required value={w.objective} rows={3} wrong={wrong("objective")} onChange={(objective) => set({ objective })} />
      <Lines name={t("factory.transfer.criteria")} required value={w.criteria} rows={3} wrong={wrong("criteria")} onChange={(criteria) => set({ criteria })} />
      <Lines name={t("factory.transfer.outputs")} required value={w.outputs} rows={1} wrong={wrong("outputs")} onChange={(outputs) => set({ outputs })} />
      <Lines name={t("factory.transfer.exclusions")} value={w.exclusions} onChange={(exclusions) => set({ exclusions })} />
      <Lines name={t("factory.transfer.risks")} value={w.risks} onChange={(risks) => set({ risks })} />
      <Field label={t("factory.transfer.project")} hint={t("factory.transfer.projectHint")} validationState={bindings.error === null ? "none" : "warning"} validationMessage={bindings.error === null ? undefined : t("factory.transfer.unread", { error: bindings.error })}>
        <Select value={project} onChange={(_, d) => set({ project: d.value })}>
          <option value="">{t("factory.transfer.project.none")}</option>
          {/* (One that is chosen already stays named, also where the projects could not be read.) */}
          {project !== "" && !(bindings.data ?? []).some((b) => b.id === project) && <option value={project}>{t("factory.transfer.project.chosen")}</option>}
          {(bindings.data ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
      {records !== null && <Checkbox checked={records.along} onChange={(_, d) => records.onAlong(d.checked === true)} label={t(records.titles.length === 1 ? "factory.transfer.records.one" : "factory.transfer.records", { n: records.titles.length, titles: records.titles.slice(0, 3).join(", ") })} />}
    </>
  );
}

// ---- giving it to the Factory ------------------------------------------------------------------------------------------------

// What of the work waits for its owner. (`installationLets`: whether this installation lets a project's verified pull request go
// without them; null: not known.)
function approvalsText(target: DeliveryTarget, project: ProjectBindingView | null, installationLets: boolean | null, t: T): string {
  if (target === "LOCAL_VERIFIED") return t("factory.transfer.pulls.none");
  const asked = project === null || !project.config.automaticPullRequests || installationLets === false;
  const pulls = asked ? t("factory.transfer.pulls.asks") : t(installationLets === null ? "factory.transfer.pulls.unknown" : "factory.transfer.pulls.automatic", { project: project.name });
  return target === "PR_VERIFIED" ? pulls : `${pulls} ${t("factory.transfer.pulls.releases")}`;
}

// Which checks at its provider have to pass before its result can be accepted: the project names them. (null: the target asks
// for none there.)
function checksText(target: DeliveryTarget, project: ProjectBindingView | null, t: T): string | null {
  if (target === "LOCAL_VERIFIED" || project === null) return null;
  const { requiredWorkflows, allowedRepositoryIds } = project.config;
  if (requiredWorkflows.length === 0) return t("factory.transfer.checks.none", { project: project.name });
  const without = allowedRepositoryIds.filter((id) => !requiredWorkflows.some((w) => w.repositoryId === id)).length;
  const checks = [...new Set(requiredWorkflows.map((w) => w.name))].join(", ");
  return without === 0 ? t("factory.transfer.checks.named", { checks }) : t("factory.transfer.checks.some", { checks, n: without, project: project.name });
}

// The targets no work can be brought to now, by what keeps them closed.
function closedTo(r: FactoryReadinessView): { by: FactoryTargetClosedBy; targets: DeliveryTarget[] }[] {
  return [...new Set(r.closedTargets.map((c) => c.by))].map((by) => ({ by, targets: r.closedTargets.filter((c) => c.by === by).map((c) => c.target) }));
}

function Targets({ r, target, onChoose, onLeave }: { r: FactoryReadinessView; target: DeliveryTarget; onChoose: (t: DeliveryTarget) => void; onLeave: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const closed = closedTo(r);
  return (
    <div>
      <Field label={t("factory.transfer.target")}>
        <RadioCards
          className={s.targets}
          label={t("factory.transfer.target")}
          value={target}
          onChoose={onChoose}
          cards={DELIVERY_TARGETS.map((x) => {
            const by = closed.find((c) => c.targets.includes(x))?.by ?? null;
            return {
              value: x,
              closed: !r.supportedTargets.includes(x),
              shows: (
                <>
                  <span className={o.row}>
                    <Text size={200} weight="semibold">
                      {t(`factory.target.${x}`)}
                    </Text>
                    {by !== null && (
                      <Badge size="small" appearance="tint" color="subtle" icon={<LockClosed16Regular />}>
                        {t(`factory.transfer.closed.${by}`)}
                      </Badge>
                    )}
                  </span>
                  <Text size={200} className={o.muted}>
                    {t(`factory.target.about.${x}`)}
                  </Text>
                </>
              ),
            };
          })}
        />
      </Field>
      {closed.map(({ by, targets }) => (
        <Text key={by} as="p" size={200} className={mergeClasses(o.muted, s.why)}>
          {t(`factory.transfer.closed.${by}.why`, { targets: eitherTarget(targets, t) })}{" "}
          {by === "policy" && (
            <Link inline href={officeHref("company", "policies")} onClick={onLeave}>
              {t("factory.transfer.closed.policies")}
            </Link>
          )}
        </Text>
      ))}
    </div>
  );
}

function Giving({ accepted, r, target, project, bindings, installationLets, note, onTarget, onNote, onLeave }: { accepted: FactoryRequirementView; r: FactoryReadinessView; target: DeliveryTarget; project: ProjectBindingView | null; bindings: Resource<ProjectBindingView[]>; installationLets: boolean | null; note: string; onTarget: (t: DeliveryTarget) => void; onNote: (v: string) => void; onLeave: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  // What goes to a repository's provider needs the project that says where to, and what has to pass there.
  const unbound = target !== "LOCAL_VERIFIED" && project === null;
  const passes = [t(`factory.target.passes.${target}`), checksText(target, project, t)].filter((x) => x !== null).join(" ");
  const facts: Fact[] = [
    [t("factory.transfer.by"), r.employeeName ?? t("factory.card.engineer.none")],
    [t("factory.transfer.project"), project === null ? t("factory.transfer.project.none") : project.name],
    [t("factory.bindings.export"), t(project?.config.dataExportPolicy.allowRawDataExport === true ? "factory.bindings.export.on" : "factory.bindings.export.off")],
    [t("factory.transfer.passes"), passes],
    [t("factory.engineer.takes"), t(`factory.strategy.${r.resourceStrategy}`)],
    [t("factory.transfer.waits"), approvalsText(target, project, installationLets, t)],
    [
      t("factory.transfer.digest"),
      <span key="digest" className={o.mono}>
        {accepted.digest}
      </span>,
    ],
  ];
  return (
    <>
      <MessageBar intent="info" layout="multiline">
        <MessageBarBody>
          {t("factory.transfer.accepted", { n: accepted.revisionNo })}
          {r.activeOrderId === null ? "" : ` ${t("factory.transfer.queues")}`}
        </MessageBarBody>
      </MessageBar>
      <Targets r={r} target={target} onChoose={onTarget} onLeave={onLeave} />
      {unbound && !bindings.loading && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {bindings.data === null ? t("factory.transfer.unread", { error: bindings.error ?? "" }) : t("factory.transfer.needsProject", { target: t(`factory.target.${target}`) })}{" "}
            {bindings.data !== null && (
              <Link inline href={officeHref("company", "integrations")} onClick={onLeave}>
                {t("factory.transfer.projects")}
              </Link>
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      <Facts facts={facts} />
      <Field label={t("factory.transfer.note")}>
        <Input value={note} maxLength={500} onChange={(_, d) => onNote(d.value)} />
      </Field>
    </>
  );
}

// ---- the two of them -----------------------------------------------------------------------------------------------------------

function Steps({ second }: { second: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const step = (n: 1 | 2, now: boolean, done: boolean) => (
    <li className={mergeClasses(s.step, now && s.now, done && s.done)} aria-current={now ? "step" : undefined}>
      {done ? (
        <CheckmarkCircle16Filled aria-hidden />
      ) : (
        <Badge size="small" appearance={now ? "filled" : "outline"} color={now ? "brand" : "informative"}>
          {n}
        </Badge>
      )}
      <span className={s.stepWords}>
        <Text size={200} weight="semibold">
          {t(`factory.transfer.step.${n}`)}
        </Text>
        <Text size={200} className={o.muted}>
          {t(`factory.transfer.step.${n}.about`)}
        </Text>
      </span>
    </li>
  );
  return (
    <ol className={s.steps} aria-label={t("factory.transfer.steps")}>
      {step(1, !second, second)}
      {step(2, second, false)}
    </ol>
  );
}

// Why the Factory takes no work now -- or that nobody could say whether it does.
function NotReady({ readiness, onLeave }: { readiness: Resource<FactoryReadinessView>; onLeave: () => void }) {
  const { t } = useI18n();
  const r = readiness.data;
  if (r === null) return <ProblemBar problem={readiness.error === null ? null : { text: t("factory.transfer.unreadReadiness", { error: readiness.error }), stale: false }} />;
  if (r.status === "READY") return null;
  const why = r.blockers.map((b) => blockerWords(b, r.suspendedReason, t)).map((b) => `${b.title}. ${b.what}`);
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {t("factory.transfer.notReady")} {why.join(" ")}{" "}
        <Link inline href={officeHref("overview")} onClick={onLeave}>
          {t("factory.transfer.office")}
        </Link>
      </MessageBarBody>
    </MessageBar>
  );
}

const takesWork = (r: FactoryReadinessView): boolean => r.status === "READY" && !r.suspended && r.departmentId !== null && r.employeeId !== null && r.appointmentId !== null && r.slotRevision !== null;

export function FactoryTransferDialog({ open, onClose, conversationId = null, initialObjective = "", initialCriteria = "", sourceMissionIds = [], sourceRecordIds = [], sourceRecordTitles = [], drafted = null, draftWith, onTransferred }: FactoryTransferDialogProps) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const once = useOnce();
  const { busy, problem, run } = useAction();
  const [words, setWords] = useState<Words>(() => (drafted === null ? { objective: initialObjective, criteria: initialCriteria, exclusions: "", risks: "", outputs: "delivery-report.md", project: null } : saidBy(drafted.current)));
  const [tried, setTried] = useState(false);
  const [along, setAlong] = useState(true);
  const [chosen, setChosen] = useState<DeliveryTarget | null>(null);
  const [note, setNote] = useState("");
  // The requirement as far as it got: drafted, or accepted; and whether an accepted one is being said in other words.
  const [requirement, setRequirement] = useState<FactoryRequirementView | null>(drafted);
  const [changing, setChanging] = useState(false);
  const accepted = requirement?.state === "accepted" && !changing ? requirement : null;
  // Each step begins with its heading: what accepted a requirement is never what the next press gives it away with.
  const top = useStepped<HTMLHeadingElement>(accepted === null ? "accept" : "transfer");

  const readiness = useResource<FactoryReadinessView>(open ? (signal) => factoryApi.readiness(signal) : null, [open]);
  const bindings = useResource<ProjectBindingView[]>(open ? (signal) => factoryApi.bindings(signal) : null, [open]);
  const engine = useResource(open ? (signal) => factoryApi.engine(signal) : null, [open]);

  const r = readiness.data;
  const projects = bindings.data ?? [];
  const projectId = words.project ?? (projects.length === 1 ? projects[0]!.id : "");
  const project = projects.find((b) => b.id === projectId) ?? null;
  const target = chosen ?? (project !== null && r?.supportedTargets.includes("PR_VERIFIED") === true ? "PR_VERIFIED" : "LOCAL_VERIFIED");
  const unbound = target !== "LOCAL_VERIFIED" && project === null;
  const canGive = r !== null && takesWork(r) && !unbound && r.supportedTargets.includes(target);

  // The requirement with what the dialog says now: drafted, or -- once there is one -- a new revision of it, when it says
  // something else. As soon as there is one it is the one the dialog goes on with, whatever comes after.
  const saved = async (): Promise<FactoryRequirementView> => {
    const said = { objective: words.objective.trim(), exclusions: linesOf(words.exclusions), risks: linesOf(words.risks), projectBindingId: projectId === "" ? null : projectId };
    if (requirement !== null) {
      const now = saidIn(requirement.current);
      const next = { ...now, ...said, acceptanceCriteria: criteriaOf(words.criteria, now.acceptanceCriteria), deliverables: outputsOf(words.outputs, now.deliverables) };
      if (JSON.stringify(next) === JSON.stringify(now)) return requirement;
      const revised = await factoryApi.reviseRequirement(requirement.id, requirement.version, next);
      setRequirement(revised);
      return revised;
    }
    const body: FactoryRequirementDraftRequest = {
      sourceKind: conversationId === null ? "direct" : "ceo_research",
      conversationId,
      proposalId: null,
      sourceMissionIds,
      sourceRecordIds: along ? sourceRecordIds : [],
      handoffHashes: [],
      fileHashes: [],
      ...said,
      functionalRequirements: [],
      nonFunctionalRequirements: [],
      acceptanceCriteria: criteriaOf(words.criteria, []),
      constraints: [],
      deliverables: outputsOf(words.outputs, []),
    };
    const kept = draftWith === undefined ? await factoryApi.draftRequirement(body) : await once(body, (key) => draftWith(body, key));
    setRequirement(kept);
    return kept;
  };

  // (What is missing is said at its field, and nothing goes out.)
  const whole = (): boolean => {
    setTried(true);
    return !busy && missingIn(words).length === 0;
  };
  const saveDraft = async (): Promise<void> => {
    if (whole() && (await run(saved))) onClose();
  };
  const accept = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!whole()) return;
    await run(async () => {
      const kept = await saved();
      if (kept.state !== "accepted") setRequirement(await factoryApi.acceptRequirement(kept.id, kept.version, { revisionId: kept.revisionId, digest: kept.digest, note: "" }));
      setChanging(false);
    });
  };
  const give = async (): Promise<void> => {
    if (busy || accepted === null || !canGive) return;
    const body: FactoryTransferRequest = {
      revisionId: accepted.revisionId,
      requirementDigest: accepted.digest,
      projectBindingId: project?.id ?? null,
      bindingRevision: project?.revision ?? null,
      bindingDigest: project?.digest ?? null,
      deliveryTarget: target,
      expectedAssignee: { employeeId: r.employeeId!, appointmentId: r.appointmentId!, appointmentRevision: r.slotRevision! },
      priority: 1,
      deadline: null,
      workOrderCpuCeilingMillis: null,
      workOrderMemoryCeilingMiB: null,
      note: note.trim(),
    };
    const given = await run(async () => {
      const result = await once(body, (key) => factoryApi.transferRequirement(accepted.id, accepted.version, key, body));
      onTransferred?.(result);
    });
    if (given) onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className={`${s.surface} orbit-touch`}>
        <form className={s.form} noValidate onSubmit={(e) => void accept(e)}>
          <DialogBody>
            <DialogTitle ref={top} tabIndex={-1} className={s.title}>
              {t(accepted === null ? "factory.transfer.step.1" : "factory.transfer.step.2")}
            </DialogTitle>
            <DialogContent>
              <div className={s.stack}>
                <Steps second={accepted !== null} />
                <NotReady readiness={readiness} onLeave={onClose} />
                {accepted === null ? (
                  <Wanted words={words} project={projectId} tried={tried} bindings={bindings} records={requirement === null && sourceRecordIds.length > 0 ? { titles: sourceRecordTitles.length > 0 ? sourceRecordTitles : sourceRecordIds, along, onAlong: setAlong } : null} onChange={setWords} />
                ) : r === null ? (
                  readiness.error === null && <Spinner size="tiny" label={t("factory.transfer.reading")} />
                ) : (
                  <Giving accepted={accepted} r={r} target={target} project={project} bindings={bindings} installationLets={engine.data?.defaults?.automaticPullRequests ?? null} note={note} onTarget={setChosen} onNote={setNote} onLeave={onClose} />
                )}
                <ProblemBar problem={problem} />
              </div>
            </DialogContent>
            <DialogActions fluid>
              {accepted === null ? (
                <Button key="accept" type="submit" appearance="primary" className={o.touch} disabledFocusable={busy}>
                  {t("factory.transfer.accept")}
                </Button>
              ) : (
                <Button key="give" type="button" appearance="primary" className={o.touch} disabledFocusable={busy || !canGive} onClick={() => void give()}>
                  {t("factory.transfer.give")}
                </Button>
              )}
              {accepted !== null && (
                <Button type="button" className={o.touch} disabledFocusable={busy} onClick={() => setChanging(true)}>
                  {t("executive.transfer.change")}
                </Button>
              )}
              {accepted === null && draftWith !== undefined && (
                <Button type="button" className={o.touch} disabledFocusable={busy} onClick={() => void saveDraft()}>
                  {t("executive.transfer.saveDraft")}
                </Button>
              )}
              <Button type="button" className={o.touch} disabledFocusable={busy} onClick={onClose}>
                {t(accepted === null ? "factory.bindings.form.cancel" : "factory.transfer.notNow")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
