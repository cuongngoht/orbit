// WHAT AUTOMATION'S PAGES SHARE (0.8.2): the lists a page names things by -- the account's event sources, trigger rules,
// grants and templates, and the company's departments -- said when one could not be read; a record's state and its
// revisions; the confirmation an act that cannot be undone asks first; what an act on a record of a list answered, shown
// over an older copy of it; a new record put where the list keeps it; and a time a line holds until.
import { Badge, Button, Field, Input, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle, Spinner, Text, mergeClasses } from "@fluentui/react-components";
import type { AutomationGrantView, EventSourceView, MissionTemplateView, OfficeOperations, TriggerRuleView } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { useOfficeRead, wholeOperations } from "./api";
import { automation } from "./automationApi";
import type { PagedList } from "./pagedList";
import { ProblemBar, short, useOfficeStyles, when } from "./parts";

// ---- the names a page says things by -------------------------------------------------------------------------------

export interface AutomationLists {
  sources: readonly EventSourceView[] | null;
  rules: readonly TriggerRuleView[] | null;
  grants: readonly AutomationGrantView[] | null;
  templates: readonly MissionTemplateView[] | null;
  operations: OfficeOperations | null;
  // Why a list the page asked for is not there (its read failed, and none of it was read before), and reading again the
  // ones that failed.
  problem: string | null;
  retry: () => void;
  // (0.9.0) Every list the page asked for, read again: once that is done, what was just made is in them by its name.
  reload: () => Promise<void>;
}

export interface Wanted {
  sources?: boolean;
  rules?: boolean;
  grants?: boolean;
  templates?: boolean;
  departments?: boolean;
}

// The lists a page names, each read again when automation (or, for the departments, the office) changes.
export function useAutomationLists(want: Wanted): AutomationLists {
  const sources = useOfficeRead<EventSourceView[]>(want.sources === true ? (signal) => automation.sources(signal) : null, [want.sources === true], ["automation"]);
  const rules = useOfficeRead<TriggerRuleView[]>(want.rules === true ? (signal) => automation.rules(signal) : null, [want.rules === true], ["automation"]);
  const grants = useOfficeRead<AutomationGrantView[]>(want.grants === true ? (signal) => automation.grants(signal) : null, [want.grants === true], ["automation"]);
  const templates = useOfficeRead<MissionTemplateView[]>(want.templates === true ? (signal) => automation.templates(signal) : null, [want.templates === true], ["automation"]);
  const operations = useOfficeRead<OfficeOperations>(want.departments === true ? (signal) => wholeOperations(signal) : null, [want.departments === true], ["roster"]);
  const all = [sources, rules, grants, templates, operations];
  const failed = all.filter((r) => r.data === null && r.error !== null);
  return {
    sources: sources.data,
    rules: rules.data,
    grants: grants.data,
    templates: templates.data,
    operations: operations.data,
    problem: failed[0]?.error ?? null,
    retry: () => {
      for (const r of failed) void r.reload();
    },
    reload: async () => {
      await Promise.all(all.map((r) => r.reload()));
    },
  };
}

// A list the page names things by (and holds a new record to) that could not be read, said -- with a way to read it again,
// instead of a button left disabled without a word.
export function ListsProblem({ lists }: { lists: Pick<AutomationLists, "problem" | "retry"> }) {
  const { t } = useI18n();
  if (lists.problem === null) return null;
  return (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>
        <MessageBarTitle>{t("office.automation.listsProblem")}</MessageBarTitle>
        {lists.problem}
      </MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={lists.retry}>
          {t("office.automation.readAgain")}
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}

// A record the page made or changed, in a list kept as the API keeps it -- by name (as the database orders text), then
// id -- so the next read of the list does not move it.
export function withRecord<T extends { id: string; name: string }>(list: readonly T[], record: T): T[] {
  if (list.some((x) => x.id === record.id)) return list.map((x) => (x.id === record.id ? record : x));
  const before = (x: T): boolean => {
    const byName = x.name.toLowerCase().localeCompare(record.name.toLowerCase(), "en-US");
    return byName < 0 || (byName === 0 && x.id < record.id);
  };
  const at = list.findIndex((x) => !before(x));
  return at === -1 ? [...list, record] : [...list.slice(0, at), record, ...list.slice(at)];
}

// What stands for a name while the list it is in is read: nothing is said of it before.
export const READING = "…";

// A record's name by its id among `list` (`fallback` once the record is no longer there).
export function nameIn(list: readonly { id: string; name: string }[] | null | undefined, id: string | null, fallback: string): string {
  if (id === null) return fallback;
  return list === null || list === undefined ? READING : (list.find((x) => x.id === id)?.name ?? fallback);
}

export const departmentName = (operations: OfficeOperations | null, id: string | null, fallback: string): string => nameIn(operations?.departments, id, fallback);

// Who made a record or a revision, as the page says it.
export function useByWhom(): (label: string | null | undefined) => string {
  const { t } = useI18n();
  return (label) => {
    if (!label) return "—";
    if (label.startsWith("owner:")) return t("office.automation.byYou");
    if (label.startsWith("system:")) return t("office.automation.byOrbitWeb");
    return label;
  };
}

// ---- a record's state ------------------------------------------------------------------------------------------------

export type Tone = "success" | "informative" | "warning" | "danger" | "subtle";

export function StateBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <Badge appearance="tint" size="small" color={tone}>
      {children}
    </Badge>
  );
}

// ---- revisions -------------------------------------------------------------------------------------------------------

interface Revision {
  revision: number;
  createdAt: string;
  createdBy: string;
}

// Every revision of a record, the newest first, each with what it said in a line (`what`); read again when the record
// moved (its `version`).
export function Revisions<R extends Revision>({ load, recordId, version, name, what }: { load: (signal: AbortSignal) => Promise<R[]>; recordId: string; version: number; name: string; what: (r: R) => string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const by = useByWhom();
  const list = useResource<R[]>(load, [recordId, version]);
  if (list.data === null) return list.error !== null ? <ProblemBar problem={{ text: list.error, stale: false }} /> : <Spinner size="tiny" label={t("office.automation.readingRevisions")} />;
  return (
    <ul className={o.list} aria-label={t("office.automation.revisionsAria", { name })}>
      {list.data.map((r) => (
        <li key={r.revision}>
          <Text size={200}>{t("office.automation.revisionLine", { n: r.revision, when: when(r.createdAt), by: by(r.createdBy), what: what(r) })}</Text>
        </li>
      ))}
    </ul>
  );
}

// The button that shows a record's revisions, and them.
export function RevisionsToggle({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div>
        <Button size="small" appearance="subtle" className={o.touch} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("office.automation.hideRevisions") : t("office.automation.revisions")}
        </Button>
      </div>
      {open && children}
    </>
  );
}

// ---- an act that cannot be undone, asked first -----------------------------------------------------------------------

// The question is seen whole where it opens and takes the focus -- its reason, or else the way out of it, never the act
// itself -- and gives it back, when it closes, to what held it before it was asked, if that is still on the page and the
// focus went nowhere else meanwhile. (What held it is read as the question is first drawn, before the page changes around it.)
export function Confirm({
  title,
  body,
  confirm,
  busy,
  onConfirm,
  onCancel,
  reason,
  typed,
  danger = false,
}: {
  title: string;
  body: string;
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  // A reason the act is recorded with (required: the confirmation waits for one).
  reason?: { label: MessageKey; value: string; maxLength: number; onChange: (v: string) => void };
  // (0.9.1) What is typed back before the act may be confirmed, `right` once it is: the name of what it is about to take.
  typed?: { label: string; value: string; maxLength: number; right: boolean; onChange: (v: string) => void };
  // An act that destroys: its button is red.
  danger?: boolean;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const field = typed ?? (reason === undefined ? null : { label: t(reason.label), value: reason.value, maxLength: reason.maxLength, right: reason.value.trim() !== "", onChange: reason.onChange });
  const held = busy || field?.right === false;
  const input = useRef<HTMLInputElement>(null);
  const way = useRef<HTMLButtonElement>(null);
  const whole = useRef<HTMLElement>(null);
  const [before] = useState<Element | null>(() => document.activeElement);
  useEffect(() => {
    (input.current ?? way.current)?.focus();
    whole.current?.scrollIntoView?.({ block: "nearest" });
    return () => {
      const now = document.activeElement;
      if (before instanceof HTMLElement && before !== document.body && before.isConnected && (now === null || now === document.body)) before.focus();
    };
  }, [before]);
  return (
    <section ref={whole} className={o.form} aria-label={title}>
      <Text weight="semibold">{title}</Text>
      <Text size={200}>{body}</Text>
      {field !== null && (
        <Field label={field.label} required>
          <Input ref={input} value={field.value} maxLength={field.maxLength} onChange={(_, v) => field.onChange(v.value)} />
        </Field>
      )}
      <div className={o.row}>
        <Button appearance="primary" className={mergeClasses(o.touch, danger && !held && o.dangerButton)} disabled={held} onClick={onConfirm}>
          {confirm}
        </Button>
        <Button ref={way} className={o.touch} disabled={busy} onClick={onCancel}>
          {t("office.automation.cancel")}
        </Button>
      </div>
    </section>
  );
}

// ---- a list read a page at a time (pagedList.ts) -----------------------------------------------------------------------

// What an act on a record of a list answered, shown over the copy the list holds: the newer of the two by when what the
// record says last moved (`updatedAt`), the list's on a tie -- a list read after the act is as new, and one read before it
// (still on its way when the act was answered) is older.
export function useAnswered<T extends { id: string; updatedAt: string }>(): { over: (items: readonly T[]) => T[]; answer: (item: T) => void } {
  const [answers, setAnswers] = useState<ReadonlyMap<string, T>>(() => new Map());
  const over = (items: readonly T[]): T[] =>
    items.map((x) => {
      const a = answers.get(x.id);
      return a !== undefined && Date.parse(a.updatedAt) > Date.parse(x.updatedAt) ? a : x;
    });
  const answer = (item: T): void => setAnswers((now) => new Map(now).set(item.id, item));
  return { over, answer };
}

export function LoadMore({ paged, label }: { paged: Pick<PagedList<unknown>, "hasMore" | "error" | "loadingMore" | "loadMore">; label: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (!paged.hasMore && paged.error === null) return null;
  return (
    <div className={o.stack}>
      {paged.error !== null && <ProblemBar problem={{ text: paged.error, stale: false }} />}
      {paged.hasMore && (
        <div>
          <Button className={o.touch} disabled={paged.loadingMore} icon={paged.loadingMore ? <Spinner size="extra-tiny" /> : undefined} onClick={paged.loadMore}>
            {paged.loadingMore ? t("office.automation.loadingMore") : label}
          </Button>
        </div>
      )}
    </div>
  );
}

// A digest, shortened, with the whole of it on hover.
export function Digest({ value }: { value: string }) {
  const o = useOfficeStyles();
  return (
    <Text size={200} className={o.mono} title={value}>
      {short(value)}
    </Text>
  );
}
