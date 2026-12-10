// AN EMPLOYEE'S KEPT EXPERIENCE NOTES (0.8.2, P6-4): inspect notes taken with hand-ins, see what each rests on
// (evidence and recorded grants), read its immutable state history, and quarantine, restore or retire a note with a
// recorded reason against its optimistic version.
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  Select,
  Spinner,
  Text,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeft16Regular, BookOpen16Regular } from "@fluentui/react-icons";
import {
  EXPERIENCE_KINDS,
  EXPERIENCE_KIND_TEXT,
  EXPERIENCE_STATES,
  EXPERIENCE_STATE_TEXT,
  type ExperienceDetail,
  type ExperienceKind,
  type ExperiencePage,
  type ExperienceState,
  type ExperienceSummary,
} from "@orbit-web/contracts";
import { useState } from "react";
import type { OfficePage } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { office, useOfficeRead } from "./api";
import { Callout, EmptyState, ProblemBar, humanizeActor, useAction, useOfficeStyles, when } from "./parts";

type Go = (page: OfficePage, item?: string | null, tab?: string | null) => void;
type ModerationAction = "quarantine" | "restore" | "retire";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  counts: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" },
  filters: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" },
  search: { flexGrow: 1, minWidth: "180px", maxWidth: "340px" },
  list: { display: "flex", flexDirection: "column", gap: "8px" },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    textAlign: "left",
    cursor: "pointer",
    width: "100%",
    ":hover": { ...shorthands.borderColor(tokens.colorNeutralStroke1Hover), backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  rowTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" },
  badges: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  pre: {
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "8px",
    marginTop: 0,
    marginBottom: 0,
  },
  metaList: { display: "flex", flexDirection: "column", gap: "6px", marginTop: 0, marginBottom: 0, paddingLeft: "18px" },
  historyList: { display: "flex", flexDirection: "column", gap: "8px" },
  historyRow: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground3,
  },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
});

const STATE_COLOR: Record<ExperienceState, "success" | "warning" | "danger" | "informative" | "subtle"> = {
  active: "success",
  accepted: "informative",
  published: "informative",
  validated: "informative",
  candidate: "subtle",
  quarantined: "warning",
  retired: "subtle",
  discarded: "subtle",
  invalid: "danger",
};

const canQuarantine = (s: ExperienceState): boolean => s === "active" || s === "published";
const canRestore = (s: ExperienceState): boolean => s === "quarantined";
const canRetire = (s: ExperienceState): boolean => s === "accepted" || s === "published" || s === "active" || s === "quarantined";

function ExperienceActionDialog({
  note,
  action,
  onClose,
  onDone,
}: {
  note: ExperienceSummary;
  action: ModerationAction;
  onClose: () => void;
  onDone: (updated: ExperienceDetail) => void;
}) {
  const { t } = useI18n();
  const act = useAction();
  const [reason, setReason] = useState("");
  const titleKey = action === "quarantine" ? "office.employee.experience.actionTitleQuarantine" : action === "restore" ? "office.employee.experience.actionTitleRestore" : "office.employee.experience.actionTitleRetire";
  const hintKey = action === "quarantine" ? "office.employee.experience.actionHintQuarantine" : action === "restore" ? "office.employee.experience.actionHintRestore" : "office.employee.experience.actionHintRetire";

  const submit = () =>
    act.run(async () => {
      const trimmed = reason.trim();
      const updated =
        action === "quarantine"
          ? await office.quarantineExperience(note, trimmed)
          : action === "restore"
            ? await office.restoreExperience(note, trimmed)
            : await office.retireExperience(note, trimmed);
      onDone(updated);
    });

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t(titleKey)}</DialogTitle>
          <DialogContent>
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <Text size={200}>{t(hintKey)}</Text>
              <Field label={t("office.employee.experience.reasonLabel")} required>
                <Input
                  value={reason}
                  onChange={(_, d) => setReason(d.value)}
                  placeholder={t("office.employee.experience.reasonPlaceholder")}
                />
              </Field>
              <ProblemBar problem={act.problem} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={act.busy}>
              {t("office.employee.experience.cancel")}
            </Button>
            <Button appearance="primary" disabled={act.busy || reason.trim().length === 0} onClick={() => void submit()}>
              {t("office.employee.experience.confirm")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function ExperienceDetailView({
  experienceId,
  go,
  onBack,
  onChanged,
}: {
  experienceId: string;
  go: Go;
  onBack: () => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const detail = useOfficeRead<ExperienceDetail>((sig) => office.experience(experienceId, sig), [experienceId], ["intelligence"]);
  const [action, setAction] = useState<ModerationAction | null>(null);

  if (detail.loading && detail.data === null) return <Spinner label={t("office.employee.experience.loading")} />;
  if (detail.error && detail.data === null) return <Callout tone="danger">{detail.error}</Callout>;
  if (detail.data === null) return null;

  const d = detail.data;
  const x = d.experience;
  const ungranted = new Set(d.ungrantedDependencies);

  return (
    <div className={s.stack}>
      <div className={o.between}>
        <Button appearance="subtle" icon={<ArrowLeft16Regular />} onClick={onBack}>
          {t("office.employee.experience.back")}
        </Button>
        <div className={s.actions}>
          {canQuarantine(x.state) && (
            <Button size="small" onClick={() => setAction("quarantine")}>
              {t("office.employee.experience.quarantine")}
            </Button>
          )}
          {canRestore(x.state) && (
            <Button size="small" appearance="primary" onClick={() => setAction("restore")}>
              {t("office.employee.experience.restore")}
            </Button>
          )}
          {canRetire(x.state) && (
            <Button size="small" onClick={() => setAction("retire")}>
              {t("office.employee.experience.retire")}
            </Button>
          )}
        </div>
      </div>

      <section className={o.card}>
        <div className={s.stack}>
          <div className={s.rowTop}>
            <Text size={500} weight="semibold">
              {x.title ?? x.name}
            </Text>
            <div className={s.badges}>
              {x.kind !== null && <Badge appearance="outline">{EXPERIENCE_KIND_TEXT[x.kind]}</Badge>}
              <Badge appearance="tint" color={STATE_COLOR[x.state]}>
                {EXPERIENCE_STATE_TEXT[x.state]}
              </Badge>
            </div>
          </div>
          {x.summary && <Text size={300}>{x.summary}</Text>}
          {x.reason && (
            <Callout tone={x.state === "quarantined" || x.state === "invalid" ? "warn" : "info"}>{x.reason}</Callout>
          )}
          <div className={s.badges}>
            <Text size={200} className={o.muted}>
              {x.name}.md · {t("office.employee.experience.handIn", { revision: x.revision })} · {when(x.updatedAt)}
            </Text>
            <Link onClick={() => go("mission", x.missionId)}>{t("office.employee.experience.missionLink")}</Link>
            {x.tags.map((tag) => (
              <Badge key={tag} appearance="tint" color="subtle" size="small">
                #{tag}
              </Badge>
            ))}
          </div>
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("office.employee.experience.contentTitle")}</Text>
          {d.body !== null ? <pre className={s.pre}>{d.body}</pre> : <Text size={200} className={o.muted}>{t("office.employee.experience.noContent")}</Text>}
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("office.employee.experience.evidenceTitle")}</Text>
          {d.evidence.length === 0 ? (
            <Text size={200} className={o.muted}>
              {t("office.employee.experience.noEvidence")}
            </Text>
          ) : (
            <ul className={s.metaList}>
              {d.evidence.map((ev, i) => (
                <li key={`${ev.ref}-${i}`}>
                  <Text size={200}>{ev.ref}</Text>
                </li>
              ))}
            </ul>
          )}

          <Text weight="semibold">{t("office.employee.experience.depsTitle")}</Text>
          {x.dependencies.length === 0 ? (
            <Text size={200} className={o.muted}>
              {t("office.employee.experience.noDeps")}
            </Text>
          ) : (
            <div className={s.badges}>
              {x.dependencies.map((dep) => (
                <Badge key={dep} appearance="tint" color={ungranted.has(dep) ? "danger" : "informative"}>
                  {dep}
                  {ungranted.has(dep) ? ` · ${t("office.employee.experience.depRevoked")}` : ""}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("office.employee.experience.historyTitle")}</Text>
          <div className={s.historyList}>
            {d.history.map((h) => (
              <div key={h.seq} className={s.historyRow}>
                <div className={s.rowTop}>
                  <Badge appearance="tint" color={STATE_COLOR[h.state]} size="small">
                    {EXPERIENCE_STATE_TEXT[h.state]}
                  </Badge>
                  <Text size={100} className={o.muted}>
                    {humanizeActor(h.actor, [], t).label} · {when(h.at)}
                  </Text>
                </div>
                <Text size={200}>{h.reason}</Text>
              </div>
            ))}
          </div>
        </div>
      </section>

      {action !== null && (
        <ExperienceActionDialog
          note={x}
          action={action}
          onClose={() => setAction(null)}
          onDone={(updated) => {
            detail.set(updated);
            setAction(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

export function EmployeeExperienceTab({ employeeId, go }: { employeeId: string; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [stateFilter, setStateFilter] = useState<ExperienceState | "">("");
  const [kindFilter, setKindFilter] = useState<ExperienceKind | "">("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const queryKey = `${employeeId}|${stateFilter}|${kindFilter}|${search}`;
  const [moreState, setMoreState] = useState<{ key: string; items: ExperienceSummary[]; nextCursor: string | null } | null>(null);
  const moreAct = useAction();

  const page = useOfficeRead<ExperiencePage>(
    (sig) => office.experiences(employeeId, { state: stateFilter || null, kind: kindFilter || null, q: search }, sig),
    [employeeId, stateFilter, kindFilter, search],
    ["intelligence"],
  );

  if (selectedId !== null) {
    return (
      <ExperienceDetailView
        experienceId={selectedId}
        go={go}
        onBack={() => setSelectedId(null)}
        onChanged={() => {
          setMoreState(null);
          void page.reload();
        }}
      />
    );
  }

  const activeMore = moreState !== null && moreState.key === queryKey ? moreState : null;
  const items = [...(page.data?.items ?? []), ...(activeMore?.items ?? [])];
  const nextCursor = activeMore !== null ? activeMore.nextCursor : (page.data?.nextCursor ?? null);
  const counts = page.data?.counts;
  const filtered = stateFilter !== "" || kindFilter !== "" || search.trim() !== "";

  const loadMore = () => {
    if (nextCursor === null) return;
    void moreAct.run(async () => {
      const next = await office.experiences(employeeId, { state: stateFilter || null, kind: kindFilter || null, q: search, cursor: nextCursor });
      setMoreState((prev) => ({
        key: queryKey,
        items: [...(prev !== null && prev.key === queryKey ? prev.items : []), ...next.items],
        nextCursor: next.nextCursor,
      }));
    });
  };

  return (
    <div className={s.stack}>
      <section className={o.card}>
        <div className={s.stack}>
          <div>
            <Text size={400} weight="semibold">
              {t("office.employee.experience.title")}
            </Text>
            <Text block size={200} className={o.muted}>
              {t("office.employee.experience.intro")}
            </Text>
          </div>

          {counts && counts.total > 0 && (
            <div className={s.counts}>
              <Badge appearance="tint" color="success">
                {t("office.employee.experience.countActive", { count: counts.active })}
              </Badge>
              {counts.quarantined > 0 && (
                <Badge appearance="tint" color="warning">
                  {t("office.employee.experience.countQuarantined", { count: counts.quarantined })}
                </Badge>
              )}
              {counts.accepted + counts.waiting > 0 && (
                <Badge appearance="tint" color="informative">
                  {t("office.employee.experience.countQueued", { count: counts.accepted + counts.waiting })}
                </Badge>
              )}
              {counts.retired > 0 && (
                <Badge appearance="tint" color="subtle">
                  {t("office.employee.experience.countRetired", { count: counts.retired })}
                </Badge>
              )}
              {counts.invalid > 0 && (
                <Badge appearance="tint" color="danger">
                  {t("office.employee.experience.countInvalid", { count: counts.invalid })}
                </Badge>
              )}
            </div>
          )}

          <div className={s.filters}>
            <Select
              aria-label={t("office.employee.experience.filterState")}
              value={stateFilter}
              onChange={(_, d) => setStateFilter(d.value as ExperienceState | "")}
            >
              <option value="">{t("office.employee.experience.filterAll")}</option>
              {EXPERIENCE_STATES.map((st) => (
                <option key={st} value={st}>
                  {EXPERIENCE_STATE_TEXT[st]}
                </option>
              ))}
            </Select>
            <Select
              aria-label={t("office.employee.experience.filterKind")}
              value={kindFilter}
              onChange={(_, d) => setKindFilter(d.value as ExperienceKind | "")}
            >
              <option value="">{t("office.employee.experience.filterAll")}</option>
              {EXPERIENCE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {EXPERIENCE_KIND_TEXT[k]}
                </option>
              ))}
            </Select>
            <Input
              className={s.search}
              value={search}
              onChange={(_, d) => setSearch(d.value)}
              placeholder={t("office.employee.experience.searchPlaceholder")}
            />
          </div>

          {page.loading && page.data === null ? (
            <Spinner label={t("office.employee.experience.loading")} />
          ) : page.error && page.data === null ? (
            <Callout tone="danger">{page.error}</Callout>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<BookOpen16Regular />}
              title={filtered ? t("office.employee.experience.emptyFiltered") : t("office.employee.experience.emptyTitle")}
              body={filtered ? "" : t("office.employee.experience.emptyBody")}
            />
          ) : (
            <div className={s.list}>
              {items.map((item) => (
                <button key={item.id} type="button" className={s.row} onClick={() => setSelectedId(item.id)}>
                  <div className={s.rowTop}>
                    <Text weight="semibold">{item.title ?? `${item.name}.md`}</Text>
                    <div className={s.badges}>
                      {item.kind !== null && <Badge appearance="outline" size="small">{EXPERIENCE_KIND_TEXT[item.kind]}</Badge>}
                      <Badge appearance="tint" color={STATE_COLOR[item.state]} size="small">
                        {EXPERIENCE_STATE_TEXT[item.state]}
                      </Badge>
                    </div>
                  </div>
                  {item.summary && (
                    <Text size={200} className={o.muted}>
                      {item.summary}
                    </Text>
                  )}
                  <Text size={100} className={o.muted}>
                    {item.name}.md · {when(item.updatedAt)}
                    {item.dependencies.length > 0 ? ` · ${item.dependencies.length} grant(s)` : ""}
                  </Text>
                </button>
              ))}
              {nextCursor !== null && (
                <div>
                  <Button size="small" disabled={moreAct.busy} onClick={loadMore}>
                    {t("office.employee.experience.more")}
                  </Button>
                </div>
              )}
            </div>
          )}
          <ProblemBar problem={moreAct.problem} />
        </div>
      </section>
    </div>
  );
}
