// GIVING A THING TO SOMEBODY (0.9.0, F5), in two steps. First the person says who gets it, what is wanted, and what of the
// thing goes along. Then they see exactly what would be given, as the server has it (DelegationPreview.tsx), and only then
// give it. What they saw is what is given: if anything it stands on changed since, nothing is, and they are shown it again.
//
// The words of the work are the person's own. What a provider says of the thing is never written into them: it goes beside
// them, to who may read it. So a suggestion names the thing only to those, and to anybody else the person says in their own
// words what it is about.
import { Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Link, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Tab, TabList, Text, Textarea, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { checkTodayDelegation, type TemplateInput, type TemplateInputField, type TodayBasisPart, type TodayDelegationAsk, type TodayDelegationChoices, type TodayDelegationPreview, type TodayDepartmentChoice, type TodayItemView, type TodayMessageView, type TodayPreviewChanged, type TodayTemplateChoice } from "@orbit-web/contracts";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useOnce } from "../../hooks/useOnce";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { ApiError } from "../../services/api";
import { problemOf, ProblemBar, useOfficeStyles, type Problem } from "../office/parts";
import { DelegationPreview } from "./DelegationPreview";
import { OfficeLink } from "./ItemRow";
import { useStepped } from "./keyboard";
import { today } from "./todayApi";
import { fitTexts, localIn, momentText, type Moment } from "./words";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  surface: { width: "min(760px, 96vw)", maxWidth: "min(760px, 96vw)" },
  // On a phone the dialog is the page: what is asked scrolls in it, and what is pressed stays in sight.
  phone: { width: "100vw", maxWidth: "100vw", height: "var(--orbit-app-height, 100dvh)", maxHeight: "var(--orbit-app-height, 100dvh)", marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, borderRadius: 0 },
  form: { display: "contents" },
  content: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  part: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  receivers: { display: "flex", flexDirection: "column", alignItems: "stretch", gap: "8px", minWidth: 0 },
  receiver: { display: "flex", flexDirection: "column", paddingTop: "4px", paddingRight: "12px", paddingBottom: "8px", paddingLeft: "4px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  chosen: { ...shorthands.borderColor(tokens.colorBrandStroke1), backgroundColor: tokens.colorBrandBackground2 },
  facts: { display: "flex", flexDirection: "column", gap: "2px", paddingLeft: "36px", overflowWrap: "anywhere" },
  due: { display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: "10px" },
  input: { minWidth: 0, width: "100%" },
  message: { display: "block", overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  title: { ":focus-visible": { outlineStyle: "none" } },
});

const lines = (text: string): string[] => text.split("\n").map((x) => x.trim()).filter((x) => x !== "");
const END_OF_DAY = "17:00";

// ---- what the person says ------------------------------------------------------------------------------------------------------------

interface Words {
  title: string;
  goal: string;
  // One file, one thing to hold it to, a line each.
  outputs: string;
  criteria: string;
}

type How = "own" | "template";

interface Form {
  how: How;
  departmentId: string;
  // What they wrote themselves; what they did not is as it is suggested.
  words: Partial<Words>;
  day: string;
  time: string;
  share: boolean;
  messages: readonly string[];
  copy: boolean;
  templateId: string;
  // The template's fields as they were typed ("": left empty).
  typed: Record<string, string>;
}

// A field of a template takes a number or a yes as one, not as a text.
function typedAs(f: TemplateInputField, v: string): string | number | boolean {
  if (f.type === "string") return v;
  return f.type === "boolean" ? v === "true" : Number(v);
}

const inputOf = ({ inputSchema: { properties } }: TodayTemplateChoice, typed: Form["typed"]): TemplateInput =>
  Object.fromEntries(Object.entries(properties).flatMap(([name, f]) => (typed[name] === undefined || typed[name] === "" ? [] : [[name, typedAs(f, typed[name])]])));

// Whether anything of the thing goes with the work, as far as is known before it is asked.
function goesAlong(f: Form, c: TodayDelegationChoices, to: TodayDepartmentChoice | null): boolean {
  if (!f.share) return false;
  return c.place === null ? f.messages.length > 0 : f.how === "template" || (c.registered && to?.fit.reads === true);
}

function suggestedFor(item: TodayItemView, along: boolean, t: T): Words {
  const what = [item.place, item.label].filter((x) => x !== null).join(" ");
  const kind = item.kind as "issue" | "pull_request" | "work_item" | "conversation";
  return {
    title: along && what !== "" ? t(`today.give.title.${kind}`, { what }) : t(`today.give.titleOnly.${kind}`),
    goal: along ? t(`today.give.goal.${kind}`) : "",
    outputs: t(`today.give.output.${kind}`),
    criteria: t("today.give.criteria.suggested"),
  };
}

function askOf(f: Form, words: Words, template: TodayTemplateChoice | null, mayCopy: boolean): TodayDelegationAsk {
  const along = { share: f.share, messages: [...f.messages] };
  if (f.how === "template") return { ...along, work: null, template: template === null ? null : { id: template.id, revision: template.revision, input: inputOf(template, f.typed) }, copy: false };
  const work = { departmentId: f.departmentId, title: words.title.trim(), goal: words.goal.trim(), deliverables: lines(words.outputs).map((name) => ({ name, required: true })), acceptanceCriteria: lines(words.criteria), due: f.day === "" ? null : { day: f.day, time: f.time } };
  return { ...along, work, template: null, copy: f.copy && mayCopy };
}

// ---- who gets it ------------------------------------------------------------------------------------------------------------------------

function Receiver({ d, place, suggested, chosen }: { d: TodayDepartmentChoice; place: string | null; suggested: boolean; chosen: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <div className={mergeClasses(s.receiver, chosen && s.chosen)}>
      <span className={o.row}>
        <Radio value={d.id} label={d.name} disabled={d.closed !== null} input={{ "aria-describedby": id }} />
        {suggested && (
          <Badge appearance="tint" color="brand" style={{ borderRadius: "9999px" }}>
            {t("today.give.suggested")}
          </Badge>
        )}
      </span>
      <div id={id} className={s.facts}>
        {d.closed !== null && (
          <Text size={200} className={o.warn}>
            {d.closed.message}
          </Text>
        )}
        {[...(d.manager === null ? [] : [t("today.give.lead", { name: d.manager.name })]), ...fitTexts(d.fit, place, t)].map((x) => (
          <Text key={x} size={200}>
            {x}
          </Text>
        ))}
      </div>
    </div>
  );
}

function Receivers({ c, departmentId, onChoose }: { c: TodayDelegationChoices; departmentId: string; onChoose: (id: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const best = c.departments[0];
  // They come in the order that speaks for them; only one that something speaks for is called the one to take.
  const suggested = best !== undefined && c.departments.length > 1 && best.closed === null && (best.fit.reads === true || best.fit.words.length > 0) ? best.id : null;
  return (
    <Field label={t("today.give.who")} required>
      <RadioGroup className={s.receivers} value={departmentId} onChange={(_, d) => onChoose(d.value)}>
        {c.departments.map((d) => (
          <Receiver key={d.id} d={d} place={c.place} suggested={d.id === suggested} chosen={d.id === departmentId} />
        ))}
      </RadioGroup>
    </Field>
  );
}

// ---- what is wanted -----------------------------------------------------------------------------------------------------------------------

function OwnWords({ f, words, along, m, missing, set }: { f: Form; words: Words; along: boolean; m: Moment; missing: boolean; set: (x: Partial<Form>) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const say = (x: Partial<Words>): void => set({ words: { ...f.words, ...x } });
  return (
    <div className={s.part}>
      <Field label={t("today.give.name")}>
        <Input value={words.title} onChange={(_, d) => say({ title: d.value })} />
      </Field>
      <Field label={t("today.give.goal")} required hint={along ? t("today.give.goalHint") : t("today.give.goalAlone")} validationState={missing ? "error" : "none"} validationMessage={missing ? t("today.give.goalMissing") : undefined}>
        <Textarea value={words.goal} rows={4} resize="vertical" onChange={(_, d) => say({ goal: d.value })} />
      </Field>
      <div className={o.formGrid}>
        <Field label={t("today.give.outputs")}>
          <Textarea value={words.outputs} rows={4} resize="vertical" onChange={(_, d) => say({ outputs: d.value })} />
        </Field>
        <Field label={t("today.give.criteria")}>
          <Textarea value={words.criteria} rows={4} resize="vertical" onChange={(_, d) => say({ criteria: d.value })} />
        </Field>
      </div>
      <div className={s.due}>
        <Field label={t("today.give.day")}>
          <Input type="date" className={s.input} min={localIn(m.now, m.timezone).day} value={f.day} onChange={(_, d) => set({ day: d.value })} />
        </Field>
        <Field label={t("today.plan.time")}>
          <Input type="time" className={s.input} value={f.time} disabled={f.day === ""} onChange={(_, d) => set({ time: d.value })} />
        </Field>
      </div>
      {f.day !== "" && m.timezone !== browserTimeZone() && (
        <Text size={200} className={o.muted}>
          {t("today.page.times", { timezone: m.timezone })}
        </Text>
      )}
    </div>
  );
}

// The names the thing's own facts go by: a template's field of one of these is filled with it when it is left empty.
const KNOWN: readonly string[] = ["provider", "kind", "type", "label", "title", "place", "url", "state", "due", "draft", "baseBranch", "headCommit", "fork", "messages"];
const isTheirs = (x: TodayTemplateChoice, name: string): boolean => x.inputSchema.required.includes(name) && !KNOWN.includes(name);
const lacks = (x: TodayTemplateChoice, typed: Form["typed"]): boolean => Object.keys(x.inputSchema.properties).some((name) => isTheirs(x, name) && (typed[name] ?? "") === "");

// `missing`: it has to be given, and was not.
function TemplateField({ name, f, required, value, missing, onChange }: { name: string; f: TemplateInputField; required: boolean; value: string; missing: boolean; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const hint = [f.description, KNOWN.includes(name) ? t("today.give.fieldKnown") : undefined].filter((x) => x !== undefined && x !== "").join(" ");
  const options = f.type === "boolean" ? ["true", "false"] : f.enum;
  return (
    <Field label={name} required={required} hint={hint === "" ? undefined : hint} validationState={missing ? "error" : "none"} validationMessage={missing ? t("today.give.fieldMissing") : undefined}>
      {options === undefined ? (
        <Input value={value} inputMode={f.type === "string" ? undefined : "decimal"} maxLength={f.maxLength} onChange={(_, d) => onChange(d.value)} />
      ) : (
        <Select value={value} onChange={(_, d) => onChange(d.value)}>
          <option value="">{t("today.give.fieldEmpty")}</option>
          {options.map((x) => (
            <option key={x} value={x}>
              {f.type === "boolean" ? t(x === "true" ? "today.give.yes" : "today.give.no") : x}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function FromTemplate({ templates, template: x, typed, missing, set }: { templates: readonly TodayTemplateChoice[]; template: TodayTemplateChoice; typed: Form["typed"]; missing: boolean; set: (x: Partial<Form>) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <div className={s.part}>
      <Field label={t("today.give.template")}>
        <Select value={x.id} onChange={(_, d) => set({ templateId: d.value, typed: {} })}>
          {templates.map((y) => (
            <option key={y.id} value={y.id}>
              {y.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className={o.inset}>
        <Text weight="semibold">{x.title}</Text>
        <Text className={s.message}>{x.goal}</Text>
        <Text size={200} className={x.target.name === null ? o.warn : o.muted}>
          {x.target.name === null ? t("today.give.templateToNobody") : t("today.give.templateTo", { name: x.target.name })}
        </Text>
      </div>
      {Object.entries(x.inputSchema.properties).map(([name, f]) => (
        <TemplateField key={`${x.id} ${name}`} name={name} f={f} required={isTheirs(x, name)} value={typed[name] ?? ""} missing={missing && isTheirs(x, name) && (typed[name] ?? "") === ""} onChange={(v) => set({ typed: { ...typed, [name]: v } })} />
      ))}
    </div>
  );
}

// ---- what goes along -------------------------------------------------------------------------------------------------------------------------

// Of a conversation, which is nobody's to read but its person's: what they tick, word for word, and nothing they did not.
function Messages({ messages, chosen, m, set }: { messages: readonly TodayMessageView[]; chosen: readonly string[]; m: Moment; set: (x: Partial<Form>) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={s.part} style={{ gap: "4px" }}>
      <Text id={id} weight="semibold">
        {t("today.give.messages")}
      </Text>
      <Text size={200} className={o.muted}>
        {t("today.give.messagesAbout")}
      </Text>
      {messages
        .filter((x) => x.text !== null && x.text !== "")
        .map((x) => (
          <Checkbox
            key={x.id}
            checked={chosen.includes(x.id)}
            onChange={(_, d) => set({ messages: d.checked === true ? [...chosen, x.id] : chosen.filter((y) => y !== x.id) })}
            label={
              <span className={s.message}>
                <Text size={200} className={o.muted}>
                  {x.mine ? t("today.talk.you") : (x.by ?? t("today.talk.somebody"))}, {momentText(x.at, m, t)}
                </Text>
                {"\n"}
                {x.text}
              </span>
            }
          />
        ))}
    </div>
  );
}

function Along({ item, c, to, f, mayCopy, set }: { item: TodayItemView; c: TodayDelegationChoices; to: TodayDepartmentChoice | null; f: Form; mayCopy: boolean; set: (x: Partial<Form>) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const place = c.place as string;
  // Of a template's receiver only the preview says what they may read.
  const may = f.how === "template" || (c.registered && to?.fit.reads === true);
  const closed: { text: MessageKey; open: MessageKey; section: "repositories" | "access" } = c.registered ? { text: "today.give.unread", open: "today.give.openAccess", section: "access" } : { text: "today.give.unregistered", open: "today.give.openRepositories", section: "repositories" };
  if (!may)
    return (
      <MessageBar intent="info" layout="multiline">
        <MessageBarBody>
          {t(closed.text, { place, department: to?.name ?? "" })}{" "}
          <Link inline href={officeHref("company", closed.section)}>
            {t(closed.open)}
          </Link>
        </MessageBarBody>
      </MessageBar>
    );
  return (
    <div className={s.part} style={{ gap: "0" }}>
      <Checkbox checked={f.share} onChange={(_, d) => set({ share: d.checked === true })} label={t(item.kind === "pull_request" ? "today.give.sharePull" : "today.give.share")} />
      {mayCopy && <Checkbox checked={f.copy} onChange={(_, d) => set({ copy: d.checked === true })} label={t(item.kind === "pull_request" ? "today.give.copyPull" : "today.give.copy", { place })} />}
    </div>
  );
}

// ---- the dialog ---------------------------------------------------------------------------------------------------------------------------------

interface Shown {
  ask: TodayDelegationAsk;
  preview: TodayDelegationPreview;
  // Refused with it: what it stands on changed since the one before was shown.
  changed: TodayBasisPart[];
}

interface Already {
  missionId: string;
  title: string;
}

export interface DelegateDialogProps {
  item: TodayItemView;
  choices: TodayDelegationChoices;
  // The department it is meant for, when somebody named one: it is chosen already, if it can take the work.
  meant?: string | null;
  messages: readonly TodayMessageView[];
  m: Moment;
  go: OfficeGo;
  onClose: () => void;
  // It was given: what is said of that.
  onDone: (word: string) => void;
}

const receiverOf = ({ departments }: TodayDelegationChoices, meant: string | null): string => {
  const able = departments.filter((d) => d.closed === null);
  return (able.find((d) => d.id === meant) ?? able[0])?.id ?? "";
};

export function DelegateDialog({ item, choices: c, meant = null, messages, m, go, onClose, onDone }: DelegateDialogProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { isMobile } = useViewport();
  const once = useOnce();
  const [f, setF] = useState<Form>(() => ({ how: c.departments.length > 0 ? "own" : "template", departmentId: receiverOf(c, meant), words: {}, day: "", time: END_OF_DAY, share: true, messages: [], copy: false, templateId: c.templates[0]?.id ?? "", typed: {} }));
  const [shown, setShown] = useState<Shown | null>(null);
  const [already, setAlready] = useState<Already | null>(null);
  // How often they went on without something that has to be said, since they last changed anything.
  const [missed, setMissed] = useState(0);
  const missing = missed > 0;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // The first thing that is missing takes the keyboard: on a phone it may be out of sight.
  useEffect(() => {
    if (missed > 0) form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [missed]);
  const top = useStepped<HTMLHeadingElement>(already !== null ? "already" : shown === null ? "say" : "check");
  const to = c.departments.find((d) => d.id === f.departmentId) ?? null;
  const template = c.templates.find((x) => x.id === f.templateId) ?? null;
  const along = goesAlong(f, c, to);
  const words: Words = { ...suggestedFor(item, along, t), ...f.words };
  // Of a repository a copy can be made; a project of Azure DevOps is none.
  const mayCopy = f.how === "own" && c.registered && to?.fit.reads === true && item.kind !== "work_item";
  const set = (x: Partial<Form>): void => {
    setMissed(0);
    setF((now) => ({ ...now, ...x }));
  };

  const refused = (err: unknown): void => {
    const code = err instanceof ApiError ? err.code : null;
    if (code === "already_delegated") return setAlready((err as ApiError).details as Already);
    if (code === "preview_changed" && shown !== null) return setShown({ ask: shown.ask, ...((err as ApiError).details as TodayPreviewChanged) });
    setProblem(problemOf(err));
  };
  const work = async (what: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await what();
    } catch (err) {
      refused(err);
    } finally {
      setBusy(false);
    }
  };

  const check = (e: FormEvent): void => {
    e.preventDefault();
    if (busy) return;
    if (f.how === "own" ? words.goal.trim() === "" : template !== null && lacks(template, f.typed)) return setMissed((n) => n + 1);
    const asked = checkTodayDelegation(askOf(f, words, template, mayCopy));
    if (!asked.ok) return setProblem({ text: asked.errors.join("; "), stale: false });
    void work(async () => setShown({ ask: asked.value, preview: await today.delegationPreview(item.key, asked.value), changed: [] }));
  };
  const give = ({ ask, preview }: Shown): void =>
    void work(async () => {
      const body = { ...ask, basis: preview.basis };
      const { mission } = await once(body, (key) => today.delegate(item.key, body, key));
      const said = { title: preview.work.title, name: preview.receiver.employee.name };
      onDone(t(mission.state === "QUEUED" ? "today.give.saidQueued" : "today.give.saidGiven", said));
    });
  const back = (): void => {
    setProblem(null);
    setShown(null);
  };

  const title = already !== null ? t("today.give.already") : t(shown === null ? "today.give.heading" : "today.give.check");
  const none = c.departments.length === 0 && c.templates.length === 0;
  // What is shown to be read has nothing in it to press: it takes the keyboard itself, to be scrolled by it.
  const read = already === null && shown !== null ? { tabIndex: 0, role: "group", "aria-label": title } : {};
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface className={mergeClasses("orbit-touch", isMobile ? s.phone : s.surface)}>
        <form ref={form} className={s.form} onSubmit={check} noValidate>
          <DialogBody style={isMobile ? { maxHeight: "100%", height: "100%" } : undefined}>
            <DialogTitle ref={top} tabIndex={-1} className={s.title}>
              {title}
            </DialogTitle>
            <DialogContent className={mergeClasses("orbit-vscroll", s.content)} {...read}>
              {already !== null ? (
                <Text>
                  {t("today.give.alreadyIs")}{" "}
                  <OfficeLink to={["mission", already.missionId]} go={go}>
                    {already.title}
                  </OfficeLink>
                </Text>
              ) : shown !== null ? (
                <DelegationPreview preview={shown.preview} changed={shown.changed} item={item} place={c.place} m={m} />
              ) : (
                <>
                  <Text>
                    {item.label !== null && `${item.label} `}
                    {item.title}
                  </Text>
                  {none && (
                    <Text className={o.warn}>
                      {t("today.give.none")} <Link href={officeHref("overview")}>{t("today.give.openOffice")}</Link>
                    </Text>
                  )}
                  {c.templates.length > 0 && c.departments.length > 0 && (
                    <TabList size="small" selectedValue={f.how} onTabSelect={(_, d) => set({ how: d.value as How })} aria-label={t("today.give.how")}>
                      <Tab value="own">{t("today.give.own")}</Tab>
                      <Tab value="template">{t("today.give.byTemplate")}</Tab>
                    </TabList>
                  )}
                  {f.how === "own" && c.departments.length > 0 && (
                    <>
                      <Receivers c={c} departmentId={f.departmentId} onChoose={(departmentId) => set({ departmentId })} />
                      <OwnWords f={f} words={words} along={along} m={m} missing={missing} set={set} />
                    </>
                  )}
                  {f.how === "template" && template !== null && <FromTemplate templates={c.templates} template={template} typed={f.typed} missing={missing} set={set} />}
                  {!none && (c.place === null ? <Messages messages={messages} chosen={f.messages} m={m} set={set} /> : <Along item={item} c={c} to={to} f={f} mayCopy={mayCopy} set={set} />)}
                </>
              )}
              <ProblemBar problem={problem} />
            </DialogContent>
            <DialogActions fluid={isMobile}>
              {already === null && shown !== null && (
                <Button type="button" appearance="primary" disabledFocusable={busy} onClick={() => give(shown)}>
                  {t("today.give.go", { name: shown.preview.receiver.employee.name })}
                </Button>
              )}
              {already === null && shown !== null && (
                <Button type="button" disabledFocusable={busy} onClick={back}>
                  {t("today.give.back")}
                </Button>
              )}
              {already === null && shown === null && (
                <Button type="submit" appearance="primary" disabledFocusable={busy || none || (f.how === "own" && to === null)}>
                  {t(busy ? "today.give.checking" : "today.give.next")}
                </Button>
              )}
              <Button type="button" disabledFocusable={busy} onClick={onClose}>
                {t(already === null ? "today.plan.cancel" : "today.give.close")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
