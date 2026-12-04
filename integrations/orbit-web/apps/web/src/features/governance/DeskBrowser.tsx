// AN EMPLOYEE'S DESK, LOOKED INTO AND CLEANED UP (Governance → Employee desks → one desk). Read only: one folder at a
// time, the biggest first, with what each folder holds; a file opens as text -- shown, never run (a page's markup is
// text here) -- and a file that is not text is only named and sized. Every look is the account policy's to decide and is
// recorded in the audit. The desk is cleaned up -- chosen paths, everything but the toolbox, the dependency cache --
// only when its employee holds no work, and only at the version the person chose at: each clean is said in full first.
//
// ACCEPTED WORK ITS DESK COULD NOT TAKE (0.8.2) is listed first, read apart from the desk's listing (a desk that cannot be
// listed still shows it): each tree kept for the person, with why. One the quota could not hold is published once the
// desk has room (the employee's resources); one made from an older desk, or holding what its employee cannot read, can
// only be let go -- as can every one of an employee who left. A tree being published (asked by the person, or by Orbit on
// its own) is shown with how its last try went, and nothing can be done to it meanwhile; the list follows the office
// while one is, so the page shows how it ends. Each answer names the version read, and what it did stays said after the
// list it was asked from is gone.
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Link, MessageBar, MessageBarBody, Spinner, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Text, tokens } from "@fluentui/react-components";
import { ArrowLeft16Regular, ArrowUpload16Regular, ChevronRight12Regular, Delete16Regular, Dismiss20Regular, Document16Regular, Folder16Regular, Link16Regular, Warning16Regular } from "@fluentui/react-icons";
import { DESK_TOOLBOX_DIRS, type DeskCleanRequest, type DeskCleanResult, type DeskEntry, type DeskFile, type DeskKept, type DeskKeptResult, type DeskKeptTree, type DeskTree } from "@orbit-web/contracts";
import { useState } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { DesksIcon } from "../../components/SectionIcons";
import { officeHref, type GovernancePage } from "../../hooks/useHashRoute";
import { useResource, type Resource } from "../../hooks/useResource";
import { t as tr, useI18n, type MessageKey } from "../../i18n";
import { errorText, get, ifMatch, isStale, send } from "../../services/api";
import { useOfficeRead } from "../office/api";
import { bytesText, sizeText } from "../resources/format";
import { Card, ErrorBar, Word, plural, useParts, when } from "./parts";

// Past this, a file's text is shown plain: highlighting it would slow the page down.
const HIGHLIGHT_MAX = 64 * 1024;
const languageOf = (path: string): string | null => /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? null;
const kept = (e: DeskEntry): boolean => e.path === null || (DESK_TOOLBOX_DIRS as readonly string[]).includes(e.path);

type Ask = { kind: "remove"; paths: string[] } | { kind: "empty" } | { kind: "cache" };

const ASK_KEYS: Record<Ask["kind"], { titleKey: MessageKey; actKey: MessageKey }> = {
  remove: { titleKey: "governance.desk.ask.removeTitle", actKey: "governance.desk.ask.removeAct" },
  empty: { titleKey: "governance.desk.ask.emptyTitle", actKey: "governance.desk.ask.emptyAct" },
  cache: { titleKey: "governance.desk.ask.cacheTitle", actKey: "governance.desk.ask.cacheAct" },
};

const resultText = (r: DeskCleanResult): string => {
  const paths = r.paths.length > 0 ? ` (${r.paths.slice(0, 5).join(", ")}${r.paths.length > 5 ? ", …" : ""})` : "";
  const removed = tr("governance.desk.result.removed", {
    count: r.removed,
    word: tr(r.removed === 1 ? "governance.desk.result.entryOne" : "governance.desk.result.entryMany"),
    paths,
  });
  return `${removed}${r.cacheEmptied ? tr("governance.desk.result.cacheEmptied") : ""}${r.missing.length > 0 ? tr("governance.desk.result.missing", { missing: r.missing.join(", ") }) : ""}`;
};

function FileView({ base, path, onClose }: { base: string; path: string; onClose: () => void }) {
  const { t } = useI18n();
  const s = useParts();
  const file = useResource<DeskFile>(() => get(`${base}/file?path=${encodeURIComponent(path)}`), [base, path]);
  const f = file.data;
  return (
    <Card
      title={path}
      icon={<Document16Regular />}
      tone="neutral"
      description={f === null ? undefined : t("governance.desk.fileMeta", { bytes: bytesText(f.bytes), at: when(f.modifiedAt) })}
      actions={<Button appearance="subtle" size="small" icon={<Dismiss20Regular />} aria-label={t("governance.desk.closeFileAria")} onClick={onClose} />}
    >
      {f === null ? (
        file.error ? <ErrorBar text={file.error} /> : <Spinner size="tiny" label={t("governance.desk.readingFile")} />
      ) : f.text === null ? (
        <Text className={s.muted}>{t("governance.desk.notText", { bytes: bytesText(f.bytes) })}</Text>
      ) : (
        <>
          {f.truncated && <Text className={s.muted}>{t("governance.desk.truncatedFile", { shown: bytesText(f.text.length), total: bytesText(f.bytes) })}</Text>}
          <CodeBlock code={f.text} language={f.text.length <= HIGHLIGHT_MAX ? languageOf(path) : null} />
        </>
      )}
    </Card>
  );
}

type Said = { intent: "success" | "warning" | "info"; text: string };

// A tree being published changes on its own (Orbit asks the desk until it answers): the list follows the office then.
const beingPublished = (k: DeskKept): boolean => k.kept.some((tree) => tree.state === "publishing");

// An employee that left the office keeps its desk read only: what was kept for it can only be let go.
const leftOffice = (employment: string): boolean => employment === "archived" || employment === "deleted";

// What a person reads about one kept tree before answering it: why the desk did not take it, and what can be done.
function keptWhy(k: DeskKeptTree, name: string, left: boolean): string {
  if (k.refusal === "moved") return tr("governance.desk.kept.moved");
  if (k.refusal === "unreadable") return tr("governance.desk.kept.unreadable", { name });
  if (left) return tr("governance.desk.kept.quotaLeft", { name });
  return k.canPublish ? tr("governance.desk.kept.quota", { name }) : tr("governance.desk.kept.quotaNotNow", { name });
}

// A tree being published: nothing can be done to it until the desk has answered, and Orbit asks until it does.
const publishingText = (k: DeskKeptTree): string => (k.lastError === null ? tr("governance.desk.kept.publishing") : tr("governance.desk.kept.publishingRetry", { error: k.lastError }));

// What an answer did: published, let go, or asked of a desk that has not answered yet (202).
function answered(r: DeskKeptResult, title: string): Said {
  if (r.state === "published") return { intent: "success", text: tr("governance.desk.kept.publishedSaid", { title, version: r.deskVersion }) };
  if (r.state === "publishing") return { intent: "info", text: tr("governance.desk.kept.publishingSaid", { title }) };
  return { intent: "success", text: tr("governance.desk.kept.letGoSaid", { title }) };
}

// The trees kept for the person, each answered at the version read: published (once the desk can hold it) or let go.
function KeptTrees({ kept, base, onSaid, onAnswered }: { kept: DeskKept; base: string; onSaid: (said: Said | null) => void; onAnswered: () => void }) {
  const { t } = useI18n();
  const s = useParts();
  const [busy, setBusy] = useState(false);
  const [letGo, setLetGo] = useState<DeskKeptTree | null>(null);
  const name = kept.employee.name;
  const left = leftOffice(kept.employee.employment);
  const answer = async (k: DeskKeptTree, what: "publish" | "let-go") => {
    setLetGo(null);
    setBusy(true);
    onSaid(null);
    try {
      onSaid(answered(await send<DeskKeptResult>("POST", `${base}/kept/${encodeURIComponent(k.assignmentId)}/${what}`, {}, ifMatch(k.version)), k.missionTitle));
    } catch (err) {
      onSaid({ intent: "warning", text: isStale(err) ? t("governance.desk.kept.stale") : errorText(err) });
    } finally {
      setBusy(false);
      onAnswered();
    }
  };
  return (
    <Card title={t("governance.desk.kept.title", { count: kept.kept.length })} icon={<Warning16Regular />} tone="warning" label={t("governance.desk.kept.aria")} description={left ? t("governance.desk.kept.descriptionLeft", { name }) : t("governance.desk.kept.description", { name })}>
      <ul role="list" className={s.page} style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {kept.kept.map((k) => (
          <li key={k.assignmentId} aria-label={k.missionTitle} className={s.page}>
            <Link href={officeHref("mission", k.missionId)} inline>
              {k.missionTitle}
            </Link>
            {k.reason !== "" && <Text size={200}>{k.reason}</Text>}
            <Text size={200} className={s.muted}>
              {k.state === "publishing" ? publishingText(k) : keptWhy(k, name, left)}{" "}
              {k.refusal === null ? t("governance.desk.kept.askedAt", { at: when(k.keptAt), version: k.deskVersion }) : t("governance.desk.kept.keptAt", { at: when(k.keptAt), version: k.deskVersion })}
            </Text>
            {k.state === "kept" && (
              <div className={s.row}>
                {k.refusal === "quota" && !left && (
                  <Button size="small" appearance="primary" icon={<ArrowUpload16Regular />} disabled={busy || !k.canPublish} onClick={() => void answer(k, "publish")}>
                    {t("governance.desk.kept.publish")}
                  </Button>
                )}
                <Button size="small" icon={<Delete16Regular />} disabled={busy} onClick={() => setLetGo(k)}>
                  {t("governance.desk.kept.letGo")}
                </Button>
                {k.refusal === "quota" && !left && (
                  <Link href={officeHref("employee", kept.employee.id, "resources")} inline>
                    {t("governance.desk.kept.resources", { name })}
                  </Link>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {letGo !== null && (
        <Dialog open onOpenChange={(_, v) => !v.open && setLetGo(null)}>
          <DialogSurface className="orbit-touch">
            <DialogBody>
              <DialogTitle>{t("governance.desk.kept.letGoTitle", { title: letGo.missionTitle })}</DialogTitle>
              <DialogContent>
                <p>{t("governance.desk.kept.letGoWarning", { name })}</p>
                <p>{left ? t("governance.desk.kept.letGoUndoneLeft") : t("governance.desk.kept.letGoUndone", { name })}</p>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setLetGo(null)}>{t("governance.approval.cancel")}</Button>
                <Button appearance="primary" style={{ backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand }} onClick={() => void answer(letGo, "let-go")}>
                  {t("governance.desk.kept.letGoAct")}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </Card>
  );
}

// Accepted work not on the desk, and what the last answer to it did: shown whether or not the desk could be listed.
function KeptSection({ kept, said, base, onSaid, onAnswered }: { kept: Resource<DeskKept>; said: Said | null; base: string; onSaid: (said: Said | null) => void; onAnswered: () => void }) {
  return (
    <>
      {said !== null && (
        <MessageBar intent={said.intent}>
          <MessageBarBody>{said.text}</MessageBarBody>
        </MessageBar>
      )}
      {kept.data === null ? kept.error !== null && <ErrorBar text={kept.error} /> : kept.data.kept.length > 0 && <KeptTrees kept={kept.data} base={base} onSaid={onSaid} onAnswered={onAnswered} />}
    </>
  );
}

export function DeskBrowser({ employeeId, go }: { employeeId: string; go: (page: GovernancePage, item?: string | null) => void }) {
  const { t } = useI18n();
  const s = useParts();
  const [dir, setDir] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [keptSaid, setKeptSaid] = useState<Said | null>(null);
  const base = `/api/employees/${encodeURIComponent(employeeId)}/desk`;
  const tree = useResource<DeskTree>(() => get(dir === "" ? base : `${base}?dir=${encodeURIComponent(dir)}`), [base, dir]);
  const keptRead = useOfficeRead<DeskKept>((signal) => get<DeskKept>(`${base}/kept`, signal), [base], ["roster"], null, { followWhile: beingPublished });
  const back = (
    <div>
      <Button appearance="subtle" shape="circular" icon={<ArrowLeft16Regular />} onClick={() => go("desks")}>
        {t("governance.desk.allDesks")}
      </Button>
    </div>
  );
  const keptSection = (
    <KeptSection
      kept={keptRead}
      said={keptSaid}
      base={base}
      onSaid={setKeptSaid}
      onAnswered={() => {
        void keptRead.reload();
        void tree.reload();
      }}
    />
  );
  if (tree.data === null)
    return (
      <div className={s.page}>
        {back}
        {keptSection}
        {tree.error ? <ErrorBar text={tree.error} /> : <Spinner label={t("governance.desk.readingDesk")} />}
      </div>
    );
  const desk = tree.data;
  const into = (d: string) => {
    setDir(d);
    setOpen(null);
    setChosen([]);
  };
  const clean = async (a: Ask) => {
    setAsk(null);
    setBusy(true);
    setSaid(null);
    const body: DeskCleanRequest = a.kind === "remove" ? { remove: a.paths } : a.kind === "empty" ? { empty: true } : { cache: true };
    try {
      setSaid({ intent: "success", text: resultText(await send<DeskCleanResult>("POST", `${base}/clean`, body, ifMatch(desk.deskVersion))) });
      setChosen([]);
      setChoosing(false);
      setOpen(null);
    } catch (err) {
      setSaid({ intent: "warning", text: isStale(err) ? t("governance.desk.staleClean") : errorText(err) });
    } finally {
      setBusy(false);
      void tree.reload();
    }
  };
  const segments = desk.dir === "" ? [] : desk.dir.split("/");
  const used = desk.storage;
  const cachePart = used.cacheUsedMiB !== null && used.cacheQuotaMiB > 0 ? t("governance.desk.measuredCache", { used: sizeText(used.cacheUsedMiB), quota: sizeText(used.cacheQuotaMiB) }) : "";
  const measured =
    used.deskUsedMiB === null
      ? t("governance.desk.notMeasuredYet")
      : t("governance.desk.measuredSummary", {
          used: sizeText(used.deskUsedMiB),
          quota: sizeText(used.deskQuotaMiB),
          cache: cachePart,
          at: when(used.measuredAt),
        });
  const can = desk.clean.allowed && !busy;
  const toggle = (path: string, on: boolean) => setChosen((c) => (on ? [...c, path] : c.filter((p) => p !== path)));
  return (
    <div className={s.page}>
      {back}
      {keptSection}
      <Card
        title={
          <>
            {t("governance.desk.title", { name: desk.employee.name })}
            <Word value={desk.employee.employment} />
          </>
        }
        icon={<DesksIcon size={18} />}
        tone="neutral"
        description={t("governance.desk.description", { measured, version: desk.deskVersion })}
        actions={
          <>
            <Button size="small" disabled={!can} onClick={() => (setChoosing((c) => !c), setChosen([]))}>
              {choosing ? t("governance.desk.doneChoosing") : t("governance.desk.cleanUp")}
            </Button>
            <Button size="small" disabled={!can} onClick={() => setAsk({ kind: "empty" })}>
              {t("governance.desk.emptyKeepToolbox")}
            </Button>
            {(used.cacheQuotaMiB > 0 || (used.cacheUsedMiB ?? 0) > 0) && (
              <Button size="small" disabled={!can} onClick={() => setAsk({ kind: "cache" })}>
                {t("governance.desk.emptyCache")}
              </Button>
            )}
          </>
        }
      >
        {!desk.clean.allowed && desk.clean.why !== null && <Text className={s.muted}>{t("governance.desk.notCleanedNow", { why: desk.clean.why })}</Text>}
        {said !== null && (
          <MessageBar intent={said.intent}>
            <MessageBarBody>{said.text}</MessageBarBody>
          </MessageBar>
        )}
        <nav aria-label={t("governance.desk.folderAria")} className={s.row}>
          <Button size="small" appearance="transparent" onClick={() => into("")}>
            {t("governance.desk.rootName")}
          </Button>
          {segments.map((seg, i) => (
            <span key={`${i}:${seg}`} className={s.row}>
              <ChevronRight12Regular aria-hidden />
              <Button size="small" appearance="transparent" onClick={() => into(segments.slice(0, i + 1).join("/"))}>
                {seg}
              </Button>
            </span>
          ))}
        </nav>
        <Text size={200} className={s.muted}>
          {t("governance.desk.fileCount", {
            bytes: bytesText(desk.bytes),
            count: desk.files,
            word: t(desk.files === 1 ? "governance.desk.fileOne" : "governance.desk.fileMany"),
            truncated: desk.truncated ? t("governance.desk.biggestShown", { count: desk.entries.length }) : "",
          })}
        </Text>
        <div className={s.tableWrap}>
          <Table size="small" aria-label={t("governance.desk.holdsAria")}>
            <TableHeader>
              <TableRow>
                <TableHeaderCell>{t("governance.desk.colName")}</TableHeaderCell>
                <TableHeaderCell>{t("governance.desk.colSize")}</TableHeaderCell>
                <TableHeaderCell>{t("governance.desk.colFiles")}</TableHeaderCell>
                <TableHeaderCell>{t("governance.desk.colChanged")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {desk.entries.map((e) => (
                <TableRow key={e.path ?? `?${e.name}`}>
                  <TableCell>
                    <span className={s.row}>
                      {choosing && e.path !== null && !kept(e) && <Checkbox aria-label={t("governance.desk.chooseAria", { name: e.name })} checked={chosen.includes(e.path)} onChange={(_, d) => toggle(e.path as string, d.checked === true)} />}
                      {e.type === "dir" ? <Folder16Regular aria-hidden /> : e.type === "link" ? <Link16Regular aria-hidden /> : <Document16Regular aria-hidden />}
                      {e.path === null || e.type === "link" || e.type === "other" ? (
                        <Text>{e.type === "link" ? `${e.name} → ${e.target ?? ""}` : e.name}</Text>
                      ) : (
                        <Button size="small" appearance="transparent" onClick={() => (e.type === "dir" ? into(e.path as string) : setOpen(e.path))}>
                          {e.name}
                        </Button>
                      )}
                    </span>
                  </TableCell>
                  <TableCell>{e.type === "link" ? "—" : bytesText(e.bytes)}</TableCell>
                  <TableCell>{e.type === "dir" ? e.files : ""}</TableCell>
                  <TableCell>{when(e.modifiedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {desk.entries.length === 0 && <Text className={s.muted}>{t("governance.desk.emptyFolder")}</Text>}
        {choosing && (
          <div className={s.row}>
            <Button
              size="small"
              appearance="primary"
              style={chosen.length > 0 && can ? { backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand } : undefined}
              icon={<Delete16Regular />}
              disabled={chosen.length === 0 || !can}
              onClick={() => setAsk({ kind: "remove", paths: chosen })}
            >
              {t("governance.desk.removeCount", { count: chosen.length })}
            </Button>
            <Text size={200} className={s.muted}>
              {t("governance.desk.toolboxFoldersStay")}
            </Text>
          </div>
        )}
      </Card>
      {open !== null && <FileView key={open} base={base} path={open} onClose={() => setOpen(null)} />}
      {ask !== null && (
        <Dialog open onOpenChange={(_, v) => !v.open && setAsk(null)}>
          <DialogSurface className="orbit-touch">
            <DialogBody>
              <DialogTitle>
                {t(ASK_KEYS[ask.kind].titleKey, {
                  name: desk.employee.name,
                  count: ask.kind === "remove" ? plural(ask.paths.length, t("governance.desk.result.entryOne"), t("governance.desk.result.entryMany")).split(" ")[0] ? ask.paths.length : 0 : 0,
                })}
              </DialogTitle>
              <DialogContent>
                {ask.kind === "remove" && (
                  <ul>
                    {ask.paths.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                )}
                {ask.kind === "empty" && <p>{t("governance.desk.emptyWarning")}</p>}
                {ask.kind === "cache" && <p>{t("governance.desk.cacheWarning")}</p>}
                <p>{t("governance.desk.cannotBeUndone")}</p>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setAsk(null)}>{t("governance.approval.cancel")}</Button>
                <Button
                  appearance="primary"
                  style={{ backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand }}
                  onClick={() => void clean(ask)}
                >
                  {t(ASK_KEYS[ask.kind].actKey)}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}
