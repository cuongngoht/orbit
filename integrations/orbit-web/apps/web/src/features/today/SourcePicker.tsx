// CHOOSING WHAT TODAY WATCHES (0.9.0): the repositories -- and, at Azure DevOps, the projects -- the connected person can
// read, as the provider lists them now. Each can be looked into first. Several are chosen at once; the server reads each
// again before it is watched, and says of each it could not why. One not in the list is named by hand.
import { Badge, Button, Checkbox, Field, Input, MessageBar, MessageBarBody, SearchBox, Select, Spinner, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { TODAY_SOURCE_LIMITS, type ChosenTodaySources, type TodayConnectionView, type TodayScopePage, type TodayScopeRef, type TodayScopeView, type TodaySourceKind } from "@orbit-web/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { ProblemBar, useAction } from "../office/parts";
import { usePagedList } from "../office/pagedList";
import { ScopePreview } from "./ScopePreview";
import { placeOf } from "./SourceList";
import { today } from "./todayApi";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0, paddingTop: "12px", paddingRight: "14px", paddingBottom: "14px", paddingLeft: "14px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), backgroundColor: tokens.colorNeutralBackground2 },
  list: { display: "flex", flexDirection: "column", maxHeight: "320px", overflowY: "auto", minWidth: 0 },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  // What can be done with one of them stays on its own line, however long its name is.
  scope: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 },
  aside: { flexShrink: 0 },
  choice: { minWidth: 0, overflowWrap: "anywhere" },
  form: { display: "flex", alignItems: "flex-end", gap: "8px", flexWrap: "wrap" },
  field: { flexGrow: 1, flexBasis: "200px", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  waiting: { justifyContent: "flex-start" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

// Beyond this many, a list is easier to search than to read.
const SEARCH_FROM = 8;

const GROUPS: ReadonlyArray<{ kind: TodaySourceKind; title: MessageKey }> = [
  { kind: "github_repository", title: "today.picker.group.githubRepository" },
  { kind: "azure_project", title: "today.picker.group.azureProject" },
  { kind: "azure_repository", title: "today.picker.group.azureRepository" },
];

type Chosen = ReadonlyMap<string, TodayScopeRef>;
const refOf = (s: TodayScopeView): TodayScopeRef => ({ kind: s.kind, organization: s.organization, project: s.project, name: s.name, scopeKey: s.scopeKey });

// Inside one organization of Azure DevOps, its name is not said again on every row.
const shortly = (x: TodayScopeView): string => placeOf(x.kind === "github_repository" ? x : { ...x, organization: null });

// Looked into one at a time: each look is read at the provider.
function ScopeRows({ connectionId, scopes, chosen, looked, onToggle, onLook }: { connectionId: string; scopes: TodayScopeView[]; chosen: Chosen; looked: string | null; onToggle: (s: TodayScopeView, on: boolean) => void; onLook: (scopeKey: string | null) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <>
      {scopes.map((x) => (
        <Fragment key={x.scopeKey}>
          <div className={s.scope}>
            <Checkbox className={s.choice} checked={x.sourceId !== null || chosen.has(x.scopeKey)} disabled={x.sourceId !== null || (!chosen.has(x.scopeKey) && chosen.size >= TODAY_SOURCE_LIMITS.choose)} label={shortly(x)} onChange={(_, d) => onToggle(x, d.checked === true)} />
            {x.sourceId !== null && (
              <Badge className={s.aside} appearance="tint" color="informative">
                {t("today.picker.watched")}
              </Badge>
            )}
            {x.archived && (
              <Badge className={s.aside} appearance="tint" color="subtle">
                {t("today.picker.archived")}
              </Badge>
            )}
            <Button size="small" appearance="subtle" className={mergeClasses(s.aside, s.touch)} aria-expanded={looked === x.scopeKey} aria-label={t("today.picker.previewAria", { source: shortly(x) })} onClick={() => onLook(looked === x.scopeKey ? null : x.scopeKey)}>
              {t("today.picker.preview")}
            </Button>
          </div>
          {looked === x.scopeKey && <ScopePreview connectionId={connectionId} scope={refOf(x)} />}
        </Fragment>
      ))}
    </>
  );
}

function Scopes({ connectionId, first, chosen, onToggle }: { connectionId: string; first: TodayScopePage; chosen: Chosen; onToggle: (s: TodayScopeView, on: boolean) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const [filter, setFilter] = useState("");
  const [looked, setLooked] = useState<string | null>(null);
  const paged = usePagedList(first, {
    itemsOf: (p: TodayScopePage) => p.scopes,
    cursorOf: (p: TodayScopePage) => p.nextCursor,
    fetchPage: (cursor, signal) => today.scopes(connectionId, { organization: first.organization, cursor }, signal),
    idOf: (x: TodayScopeView) => x.scopeKey,
  });
  const wanted = filter.trim().toLowerCase();
  const shown = paged.items.filter((x) => placeOf(x).toLowerCase().includes(wanted));
  if (paged.items.length === 0)
    return (
      <Text size={200} className={s.muted}>
        {t("today.picker.empty")}
      </Text>
    );
  return (
    <>
      {paged.items.length > SEARCH_FROM && <SearchBox size="small" placeholder={t("today.picker.filter")} aria-label={t("today.picker.filter")} value={filter} onChange={(_, d) => setFilter(d.value)} />}
      <div className={s.list} role="group" aria-label={t("today.picker.listAria")}>
        {GROUPS.map((g) => ({ ...g, scopes: shown.filter((x) => x.kind === g.kind) }))
          .filter((g) => g.scopes.length > 0)
          .map((g) => (
            <div key={g.kind} role="group" aria-label={t(g.title)}>
              <Text size={200} weight="semibold">
                {t(g.title)}
              </Text>
              <ScopeRows connectionId={connectionId} scopes={g.scopes} chosen={chosen} looked={looked} onToggle={onToggle} onLook={setLooked} />
            </div>
          ))}
        {shown.length === 0 && (
          <Text size={200} className={s.muted}>
            {t(paged.hasMore ? "today.picker.noMatchYet" : "today.picker.noMatch")}
          </Text>
        )}
      </div>
      {paged.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{paged.error}</MessageBarBody>
        </MessageBar>
      )}
      {paged.hasMore && (
        <div>
          <Button size="small" className={s.touch} disabledFocusable={paged.loadingMore} onClick={paged.loadMore}>
            {t(paged.loadingMore ? "today.picker.loading" : "today.picker.more")}
          </Button>
        </div>
      )}
    </>
  );
}

// Something the list does not show, named by hand: a repository as owner/name, or an organization to look in.
function ByName({ label, hint, action, busy, valid, onName }: { label: string; hint: string; action: string; busy: boolean; valid: (v: string) => boolean; onName: (v: string) => void }) {
  const s = useStyles();
  const [name, setName] = useState("");
  const typed = name.trim();
  return (
    <form
      className={s.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid(typed)) return;
        onName(typed);
        setName("");
      }}
    >
      <Field className={s.field} label={label}>
        <Input value={name} placeholder={hint} autoComplete="off" spellCheck={false} onChange={(_, d) => setName(d.value)} />
      </Field>
      <Button type="submit" className={s.touch} disabled={!valid(typed)} disabledFocusable={busy}>
        {action}
      </Button>
    </form>
  );
}

const REPOSITORY = /^[^/\s]+\/[^/\s]+$/;

export function SourcePicker({ connection, onChanged, onClose }: { connection: TodayConnectionView; onChanged: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const azure = connection.provider === "azure_devops";
  const [organization, setOrganization] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen>(new Map());
  const [refused, setRefused] = useState<ChosenTodaySources["refused"]>([]);
  const { busy, problem, run } = useAction();
  const top = useResource<TodayScopePage>((signal) => today.scopes(connection.id, {}, signal), [connection.id]);
  const organizations = [...new Set([...(top.data?.organizations ?? []), ...(organization === null ? [] : [organization])])];
  // The only one there is needs no choosing.
  const at = organization ?? (organizations.length === 1 ? (organizations[0] as string) : null);
  const inside = useResource<TodayScopePage>(azure && at !== null ? (signal) => today.scopes(connection.id, { organization: at }, signal) : null, [connection.id, at], { keepPrevious: false });
  const list = azure ? inside : top;
  // The button that opened this is gone from the page: the keyboard is here now, and what there is to choose is in view.
  const root = useRef<HTMLElement>(null);
  const listed = list.data !== null;
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    void root.current?.scrollIntoView?.({ block: "nearest" });
  }, [listed]);

  const toggle = (x: TodayScopeView, on: boolean): void => {
    const next = new Map(chosen);
    if (on) next.set(x.scopeKey, refOf(x));
    else next.delete(x.scopeKey);
    setChosen(next);
  };
  const watch = (scopes: TodayScopeRef[]) =>
    run(async () => {
      const said = await today.choose(connection.id, scopes);
      setRefused(said.refused);
      setChosen(new Map());
      onChanged();
      if (said.refused.length === 0) return onClose();
      await list.reload();
    });

  return (
    <section ref={root} tabIndex={-1} className={s.root} aria-label={t("today.picker.aria")}>
      <Text weight="semibold">{t(azure ? "today.picker.titleAzure" : "today.picker.titleGithub")}</Text>
      <Text size={200} className={s.muted}>
        {t(azure ? "today.picker.aboutAzure" : "today.picker.aboutGithub")}
      </Text>
      {azure && top.data !== null && organizations.length > 0 && (
        <Field label={t("today.picker.organization")}>
          <Select value={at ?? ""} onChange={(_, d) => setOrganization(d.value === "" ? null : d.value)}>
            {at === null && <option value="">{t("today.picker.chooseOrganization")}</option>}
            {organizations.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {azure && top.data !== null && organizations.length === 0 && (
        <Text size={200} className={s.muted}>
          {t("today.picker.noOrganizations")}
        </Text>
      )}
      {[top.error, azure ? inside.error : null].map((e, i) =>
        e === null ? null : (
          <MessageBar key={i} intent="error">
            <MessageBarBody>{e}</MessageBarBody>
          </MessageBar>
        ),
      )}
      {list.data !== null ? <Scopes key={list.data.organization ?? ""} connectionId={connection.id} first={list.data} chosen={chosen} onToggle={toggle} /> : list.loading && <Spinner className={s.waiting} size="tiny" label={t("today.picker.loading")} />}
      {azure ? (
        <ByName label={t("today.picker.otherOrganization")} hint="contoso" action={t("today.picker.look")} busy={busy} valid={(v) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(v)} onName={setOrganization} />
      ) : (
        <ByName
          label={t("today.picker.otherRepository")}
          hint={t("today.picker.repositoryHint")}
          action={t("today.picker.add")}
          busy={busy}
          valid={(v) => REPOSITORY.test(v)}
          onName={(v) => {
            const [owner, name] = v.split("/") as [string, string];
            void watch([{ kind: "github_repository", organization: owner, project: null, name, scopeKey: null }]);
          }}
        />
      )}
      {refused.length > 0 && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {t("today.picker.refused")} {refused.map((r) => `${placeOf(r.scope)}: ${r.message}`).join(" ")}
          </MessageBarBody>
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <div className={s.row}>
        <Button appearance="primary" className={s.touch} icon={busy ? <Spinner size="extra-tiny" /> : undefined} disabled={chosen.size === 0} disabledFocusable={busy} onClick={() => void watch([...chosen.values()])}>
          {t(chosen.size === 0 ? "today.picker.watchNone" : "today.picker.watch", { n: chosen.size })}
        </Button>
        <Button className={s.touch} disabledFocusable={busy} onClick={onClose}>
          {t("today.picker.close")}
        </Button>
        {chosen.size >= TODAY_SOURCE_LIMITS.choose && (
          <Text size={200} className={s.muted}>
            {t("today.picker.most", { n: TODAY_SOURCE_LIMITS.choose })}
          </Text>
        )}
      </div>
    </section>
  );
}
