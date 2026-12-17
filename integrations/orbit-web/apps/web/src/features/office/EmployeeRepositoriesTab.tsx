// AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2): its own copy of each company repository its work brought in, kept on its
// workforce volume across its missions -- one line per branch it was asked at -- as the API says it: each line's state and
// what that means, the upstream's commit and the employee's local line, how far apart they are, whether its history is
// bounded, the bytes it takes against the area's quota, what its access allowed at its last sync, the last sync and its
// error, where it came from, and the accepted work promoted into it. A person syncs one repository now, or removes the
// employee's copy of it (confirmed; a person's only). What the page already knows would be refused (the employee left, its
// sandbox is not ready, a sync is under way, the copy is archived) is not offered, and says why; any other refusal is shown
// as the API said it. Nothing here is pushed anywhere: a change reaches its source only as a pull request a person
// approves. Every read is audited, so the tab reads when it opens and when a person asks, never on its own.
import { Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Link, MessageBar, MessageBarBody, ProgressBar, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { ArrowClockwise16Regular, ArrowSync16Regular, BranchFork16Regular, Delete16Regular } from "@fluentui/react-icons";
import type { EmployeeDetail, EmployeeRepositories, ManagedRepository, ManagedRepositoryState, ManagedRepositoryVersion, PromotionOutcome, SandboxState } from "@orbit-web/contracts";
import { useState, type ReactNode } from "react";
import type { OfficePage } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { bytesText, sizeText } from "../resources/format";
import { FriendlyErrorText } from "../../components/FriendlyError";
import { office } from "./api";
import { AsOf, Callout, EmptyState, ProblemBar, short, useAction, useOfficeStyles, when } from "./parts";

type Go = (page: OfficePage, item?: string | null, tab?: string | null) => void;
type T = ReturnType<typeof useI18n>["t"];

const MiB = 1024 * 1024;

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  titleWrap: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  line: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  facts: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "8px 16px", margin: 0 },
  fact: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  label: { fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 },
  value: { margin: 0, fontSize: tokens.fontSizeBase200 },
  versions: { listStyleType: "none", margin: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px" },
  version: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 8px", minWidth: 0 },
  dialogBody: { display: "flex", flexDirection: "column", gap: "12px" },
});

const STATE_KEYS: Record<ManagedRepositoryState, MessageKey> = {
  NOT_CLONED: "office.managedRepos.state.NOT_CLONED",
  CLONING: "office.managedRepos.state.CLONING",
  READY: "office.managedRepos.state.READY",
  SYNC_REQUIRED: "office.managedRepos.state.SYNC_REQUIRED",
  SYNCING: "office.managedRepos.state.SYNCING",
  LOCAL_CHANGES: "office.managedRepos.state.LOCAL_CHANGES",
  CONFLICTED: "office.managedRepos.state.CONFLICTED",
  ACCESS_REVOKED: "office.managedRepos.state.ACCESS_REVOKED",
  FAILED: "office.managedRepos.state.FAILED",
  ARCHIVED: "office.managedRepos.state.ARCHIVED",
};

const STATE_MEANS: Record<ManagedRepositoryState, MessageKey> = {
  NOT_CLONED: "office.managedRepos.means.NOT_CLONED",
  CLONING: "office.managedRepos.means.CLONING",
  READY: "office.managedRepos.means.READY",
  SYNC_REQUIRED: "office.managedRepos.means.SYNC_REQUIRED",
  SYNCING: "office.managedRepos.means.SYNCING",
  LOCAL_CHANGES: "office.managedRepos.means.LOCAL_CHANGES",
  CONFLICTED: "office.managedRepos.means.CONFLICTED",
  ACCESS_REVOKED: "office.managedRepos.means.ACCESS_REVOKED",
  FAILED: "office.managedRepos.means.FAILED",
  ARCHIVED: "office.managedRepos.means.ARCHIVED",
};

const STATE_TONE: Record<ManagedRepositoryState, "success" | "informative" | "warning" | "danger" | "subtle" | "brand"> = {
  NOT_CLONED: "subtle",
  CLONING: "informative",
  READY: "success",
  SYNC_REQUIRED: "warning",
  SYNCING: "informative",
  LOCAL_CHANGES: "brand",
  CONFLICTED: "danger",
  ACCESS_REVOKED: "danger",
  FAILED: "danger",
  ARCHIVED: "subtle",
};

const HOW_KEYS: Record<PromotionOutcome, MessageKey> = {
  "fast-forward": "office.managedRepos.how.fastForward",
  merge: "office.managedRepos.how.merge",
  already: "office.managedRepos.how.already",
  conflicted: "office.managedRepos.how.conflicted",
};

const SANDBOX_KEYS: Record<SandboxState, MessageKey> = {
  PROVISIONING: "office.employee.sandbox.PROVISIONING",
  READY: "office.employee.sandbox.READY",
  FAILED: "office.employee.sandbox.FAILED",
  ARCHIVED: "office.employee.sandbox.ARCHIVED",
  DELETING: "office.employee.sandbox.DELETING",
  DELETED: "office.employee.sandbox.DELETED",
};

// One repository the employee keeps a copy of, with every line (branch) of it: a sync and a removal take them all.
interface Copy {
  repositoryId: string;
  fullName: string;
  source: ManagedRepository["source"];
  lines: ManagedRepository[];
}

function copiesOf(rs: readonly ManagedRepository[]): Copy[] {
  const by = new Map<string, Copy>();
  for (const r of rs) {
    const c = by.get(r.repositoryId) ?? { repositoryId: r.repositoryId, fullName: r.fullName, source: r.source, lines: [] };
    c.lines.push(r);
    by.set(r.repositoryId, c);
  }
  return [...by.values()];
}

const LEFT: ReadonlySet<EmployeeDetail["employment"]> = new Set(["archived", "deleted"]);
const underWay = (c: Copy): boolean => c.lines.some((l) => l.state === "CLONING" || l.state === "SYNCING");

// Why a sync of the copy would be refused, from what the page holds (null: it is offered, and the API decides).
function syncBlocked(e: EmployeeDetail, c: Copy, t: T): string | null {
  if (LEFT.has(e.employment)) return t("office.managedRepos.syncLeft", { name: e.name });
  if (c.lines.every((l) => l.state === "ARCHIVED")) return t("office.managedRepos.syncArchived");
  if (underWay(c)) return t("office.managedRepos.underWay");
  if (e.sandbox.state !== "READY") return t("office.managedRepos.syncNoSandbox", { state: t(SANDBOX_KEYS[e.sandbox.state]) });
  return null;
}

// What the access resolver let the employee do with the line when it was last synced.
function authorizationText(l: ManagedRepository, t: T): string {
  const a = l.authorization;
  if (a.mode === null) return t("office.managedRepos.notAuthorizedYet");
  const mode = t(a.mode === "READ_WRITE" ? "office.accessRules.mode.READ_WRITE" : "office.accessRules.mode.READ_ONLY");
  if (a.branches.length === 0) return t("office.managedRepos.authorizedEvery", { mode, at: when(a.at) });
  const lists = a.branches.map((x) => `[${x.split(",").join(", ")}]`).join(t("office.managedRepos.andIn"));
  return t("office.managedRepos.authorizedBranches", { mode, lists, at: when(a.at) });
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.fact}>
      <dt className={s.label}>{label}</dt>
      <dd className={s.value}>{children}</dd>
    </div>
  );
}

function Sha({ sha }: { sha: string | null }) {
  const o = useOfficeStyles();
  return (
    <span className={o.mono} title={sha ?? undefined}>
      {short(sha)}
    </span>
  );
}

function VersionItem({ v, go }: { v: ManagedRepositoryVersion; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const aside = v.how === "conflicted" && !v.settled;
  return (
    <li className={s.version}>
      <Text size={200} weight="semibold">
        {t("office.managedRepos.versionNumber", { version: v.version })}
      </Text>
      <Badge appearance="outline" color={aside ? "danger" : "informative"} size="small" style={{ borderRadius: "9999px" }}>
        {t(HOW_KEYS[v.how])}
      </Badge>
      <Text size={200}>
        {t("office.managedRepos.versionLine", { commit: short(v.commit), previous: short(v.previous), local: short(v.local), at: when(v.at) })}
      </Text>
      {v.how === "conflicted" && (
        <Text size={200} className={o.muted}>
          {t(v.settled ? "office.managedRepos.asideSettled" : "office.managedRepos.asideWaiting")}
        </Text>
      )}
      <Link inline onClick={() => go("mission", v.missionId)}>
        {t("office.managedRepos.openMission")}
      </Link>
    </li>
  );
}

function LineView({ l, go }: { l: ManagedRepository; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [versions, setVersions] = useState(false);
  return (
    <div className={s.line} role="group" aria-label={t("office.managedRepos.lineAria", { branch: l.branch })}>
      <div className={o.row}>
        <Text weight="semibold" className={o.mono}>
          {l.branch}
        </Text>
        <Badge appearance="tint" color={STATE_TONE[l.state]} style={{ borderRadius: "9999px" }}>
          {t(STATE_KEYS[l.state])}
        </Badge>
      </div>
      <Text size={200}>{t(STATE_MEANS[l.state])}</Text>
      <dl className={s.facts}>
        <Fact label={t("office.managedRepos.upstream")}>
          <Sha sha={l.upstreamRevision} />
        </Fact>
        <Fact label={t("office.managedRepos.local")}>
          <Sha sha={l.localRevision} />
        </Fact>
        <Fact label={t("office.managedRepos.distance")}>{t("office.managedRepos.aheadBehind", { ahead: l.ahead, behind: l.behind })}</Fact>
        <Fact label={t("office.managedRepos.history")}>{t(l.shallow ? "office.managedRepos.shallow" : "office.managedRepos.fullHistory")}</Fact>
        <Fact label={t("office.managedRepos.storage")}>{bytesText(l.storageBytes)}</Fact>
        <Fact label={t("office.managedRepos.lastSynced")}>{l.lastSyncedAt === null ? t("office.managedRepos.neverSynced") : when(l.lastSyncedAt)}</Fact>
        <Fact label={t("office.managedRepos.authorization")}>{authorizationText(l, t)}</Fact>
        <Fact label={t("office.managedRepos.broughtIn")}>
          {l.provenance.firstAssignmentId === null
            ? t("office.managedRepos.broughtInAt", { at: when(l.provenance.createdAt) })
            : t("office.managedRepos.broughtInFor", { at: when(l.provenance.createdAt), assignment: short(l.provenance.firstAssignmentId, 8) })}
        </Fact>
      </dl>
      {l.lastError !== null && (
        <Callout tone="danger">
          <FriendlyErrorText raw={l.lastError} prefix="Last error: " />
        </Callout>
      )}
      {l.versions.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t("office.managedRepos.noVersions")}
        </Text>
      ) : (
        <>
          <div>
            <Button size="small" appearance="transparent" aria-expanded={versions} onClick={() => setVersions(!versions)}>
              {t(versions ? "office.managedRepos.hideVersions" : l.versions.length === 1 ? "office.managedRepos.showVersionsOne" : "office.managedRepos.showVersions", { count: l.versions.length })}
            </Button>
          </div>
          {versions && (
            <ul className={s.versions} aria-label={t("office.managedRepos.versionsAria", { branch: l.branch })}>
              {l.versions.map((v) => (
                <VersionItem key={v.version} v={v} go={go} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function CopyCard({ e, c, go, onChanged, onRemove }: { e: EmployeeDetail; c: Copy; go: Go; onChanged: (v: EmployeeRepositories) => void; onRemove: (c: Copy) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const act = useAction();
  const syncWhy = syncBlocked(e, c, t);
  const removeWhy = underWay(c) ? t("office.managedRepos.underWay") : null;
  const sync = () => void act.run(async () => onChanged(await office.syncRepository(e.id, c.repositoryId)));
  return (
    <section className={o.card} aria-label={c.fullName}>
      <div className={o.between}>
        <div className={s.titleWrap}>
          <Text weight="semibold" size={400}>
            {c.fullName}
          </Text>
          <Text size={200} className={o.muted}>
            {t(c.source === "azure" ? "office.managedRepos.sourceAzure" : "office.managedRepos.sourceGithub")} · {t(c.lines.length === 1 ? "office.managedRepos.linesOne" : "office.managedRepos.lines", { count: c.lines.length })}
          </Text>
        </div>
        <div className={o.row}>
          <Button size="small" icon={act.busy ? <Spinner size="extra-tiny" /> : <ArrowSync16Regular />} disabled={act.busy || syncWhy !== null} onClick={sync}>
            {t(act.busy ? "office.managedRepos.syncing" : "office.managedRepos.sync")}
          </Button>
          <Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={act.busy || removeWhy !== null} onClick={() => onRemove(c)}>
            {t("office.managedRepos.remove")}
          </Button>
        </div>
      </div>
      {syncWhy !== null && (
        <div className={o.row} role="note">
          <Text size={200} className={o.muted}>
            {syncWhy}
          </Text>
          {e.sandbox.state === "FAILED" && (
            <Link inline onClick={() => go("employee", e.id, "resources")}>
              {t("office.employee.retrySandbox")}
            </Link>
          )}
        </div>
      )}
      <ProblemBar problem={act.problem} />
      {c.lines.map((l) => (
        <LineView key={l.id} l={l} go={go} />
      ))}
    </section>
  );
}

function RemoveDialog({ e, c, onClose, onRemoved }: { e: EmployeeDetail; c: Copy; onClose: () => void; onRemoved: (v: EmployeeRepositories) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const act = useAction();
  const ahead = c.lines.reduce((n, l) => n + l.ahead, 0);
  const submit = async () => {
    if (await act.run(async () => onRemoved(await office.removeRepository(e.id, c.repositoryId)))) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        if (!d.open && !act.busy) onClose();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("office.managedRepos.removeTitle", { repository: c.fullName, name: e.name })}</DialogTitle>
          <DialogContent>
            <div className={s.dialogBody}>
              <Text size={200}>{t("office.managedRepos.removeBody", { name: e.name })}</Text>
              {ahead > 0 && <Callout tone="warn">{t(ahead === 1 ? "office.managedRepos.removeAheadOne" : "office.managedRepos.removeAhead", { count: ahead })}</Callout>}
              <ProblemBar problem={act.problem} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={act.busy}>
              {t("office.managedRepos.cancel")}
            </Button>
            <Button appearance="primary" disabled={act.busy} onClick={() => void submit()}>
              {t(act.busy ? "office.managedRepos.removing" : "office.managedRepos.removeConfirm")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function EmployeeRepositoriesTab({ e, go }: { e: EmployeeDetail; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const view = useResource<EmployeeRepositories>((signal) => office.employeeRepositories(e.id, signal), [e.id]);
  const [removing, setRemoving] = useState<Copy | null>(null);
  if (view.data === null)
    return view.error ? (
      <MessageBar intent="error">
        <MessageBarBody>{view.error}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner size="tiny" label={t("office.shared.reading")} />
    );
  const v = view.data;
  const copies = copiesOf(v.repositories);
  const used = v.usedBytes === null || v.quotaMiB <= 0 ? null : v.usedBytes / (v.quotaMiB * MiB);
  return (
    <div className={s.root}>
      <Callout tone="info" icon={<BranchFork16Regular />}>
        {t("office.managedRepos.intro", { name: e.name })}{" "}
        <Link inline onClick={() => go("employee", e.id, "access")}>
          {t("office.managedRepos.accessLink")}
        </Link>
        {" · "}
        <Link inline href={`#/governance/desks/${encodeURIComponent(e.id)}`}>
          {t("office.managedRepos.deskLink")}
        </Link>
      </Callout>
      <section className={o.card} aria-label={t("office.managedRepos.areaTitle")}>
        <div className={o.between}>
          <Text weight="semibold" size={400}>
            {t("office.managedRepos.areaTitle")}
          </Text>
          <div className={o.row}>
            <AsOf at={view.loadedAt} refreshError={view.refreshError} />
            <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} disabled={view.loading} onClick={() => void view.reload()}>
              {t("office.managedRepos.readAgain")}
            </Button>
          </div>
        </div>
        <Text size={200}>{v.usedBytes === null ? t("office.managedRepos.areaNone", { quota: sizeText(v.quotaMiB) }) : t("office.managedRepos.areaUsed", { used: bytesText(v.usedBytes), quota: sizeText(v.quotaMiB) })}</Text>
        {used !== null && <ProgressBar value={Math.min(1, used)} color={used >= 1 ? "error" : used >= 0.9 ? "warning" : "brand"} thickness="large" aria-label={t("office.managedRepos.areaAria")} />}
      </section>
      {copies.length === 0 ? (
        <EmptyState icon={<BranchFork16Regular />} title={t("office.managedRepos.emptyTitle")} body={t("office.managedRepos.emptyBody", { name: e.name })} />
      ) : (
        copies.map((c) => <CopyCard key={c.repositoryId} e={e} c={c} go={go} onChanged={view.set} onRemove={setRemoving} />)
      )}
      {removing !== null && <RemoveDialog e={e} c={removing} onClose={() => setRemoving(null)} onRemoved={view.set} />}
    </div>
  );
}
