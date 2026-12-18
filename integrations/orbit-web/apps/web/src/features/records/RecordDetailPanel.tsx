// ONE RECORD of the company (0.8.2, P10): where it came from (the mission, the part, the hand-in and its digest, who
// produced it and where the mission came from), who accepted it and when, whether it is published (every file read back
// and matched against its hash) -- with "Publish again" when that failed -- its files to preview or download, the text
// kept of them for search, and the other versions of its series. A person may change its classification and retention,
// each against the version read; Orbit Web never deletes a record, whatever its retention says.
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
  Radio,
  RadioGroup,
  Select,
  Spinner,
  Text,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownload16Regular, ArrowSync16Regular, CheckmarkCircle16Regular, Edit16Regular, ErrorCircle16Regular, LockClosed16Regular, Open16Regular } from "@fluentui/react-icons";
import { RECORD_CLASSIFICATIONS, type RecordClassification, type RecordDetail, type RecordFile } from "@orbit-web/contracts";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { Digest } from "../office/AutomationParts";
import { AsOf, Callout, ProblemBar, problemOf, useAction, useOfficeStyles, when, type Problem } from "../office/parts";
import { PREVIEWABLE, records, sizeText, useRecordsRead } from "./api";
import { acceptorText, keptInText, originText, producerText, publicationColor, publicationText } from "./words";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", flexWrap: "wrap", minWidth: 0 },
  badges: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  grid: { display: "grid", gridTemplateColumns: "minmax(140px, max-content) 1fr", columnGap: "16px", rowGap: "8px", alignItems: "baseline", minWidth: 0 },
  files: { display: "flex", flexDirection: "column", gap: "10px", listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0 },
  file: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  actions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  text: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: "320px",
    overflowY: "auto",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    marginTop: 0,
    marginBottom: 0,
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground3,
  },
  versions: { display: "flex", flexDirection: "column", gap: "6px", listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0 },
});

export function RecordDetailPanel({ recordId, open, goMission }: { recordId: string; open: (recordId: string) => void; goMission: (missionId: string) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const detail = useRecordsRead<RecordDetail>((sig) => records.detail(recordId, sig), [recordId]);
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const r = detail.data;
  if (detail.loading && r === null) return <Spinner label={t("records.loadingDetail")} />;
  if (r === null) return <Callout tone="danger">{detail.error ?? t("records.loadingDetail")}</Callout>;
  const publishAgain = (): void => {
    void action.run(async () => detail.set(await records.publishAgain(r)));
  };

  return (
    <>
      <section className={o.card} aria-labelledby="record-title">
        <div className={s.head}>
          <Text as="h2" id="record-title" weight="semibold" size={500} className={`${o.headingReset} ${o.wrap}`}>
            {r.title}
          </Text>
          <div className={s.badges}>
            <Badge appearance="tint" color={r.scope === "company" ? "brand" : "informative"}>
              {keptInText(t, r)}
            </Badge>
            <Badge appearance="tint" color={publicationColor(r.publication.state)}>
              {publicationText(t, r.publication.state)}
            </Badge>
            {r.classification === "restricted" && (
              <Badge appearance="tint" color="severe" icon={<LockClosed16Regular />}>
                {t("records.classification.restricted")}
              </Badge>
            )}
          </div>
        </div>
        <AsOf at={detail.loadedAt} refreshError={detail.refreshError} />
        <ProblemBar problem={action.problem} onLoadLatest={() => void detail.reload()} />
        {r.publication.state === "published" ? (
          <Callout tone="info" icon={<CheckmarkCircle16Regular />}>
            {t("records.detail.published", { when: when(r.publication.publishedAt) })}
          </Callout>
        ) : r.publication.state === "pending" ? (
          <Callout tone="warn" icon={<ArrowSync16Regular />} role="status">
            {t("records.detail.pending", { attempts: r.publication.attempts })}
          </Callout>
        ) : (
          <Callout tone="danger" icon={<ErrorCircle16Regular />}>
            <Text block>{t("records.detail.failed", { attempts: r.publication.attempts, error: r.publication.lastError ?? "—" })}</Text>
            <Text block size={200}>
              {t("records.detail.failedNote")}
            </Text>
            <div className={s.actions}>
              <Button size="small" appearance="primary" disabled={action.busy} icon={action.busy ? <Spinner size="extra-tiny" /> : <ArrowSync16Regular />} onClick={publishAgain}>
                {t("records.detail.publishAgain")}
              </Button>
            </div>
          </Callout>
        )}
      </section>

      <section className={o.card} aria-labelledby="record-provenance">
        <Text as="h3" id="record-provenance" weight="semibold" className={o.headingReset}>
          {t("records.detail.provenance")}
        </Text>
        <div className={s.grid}>
          <Text size={200} className={o.muted}>
            {t("records.detail.mission")}
          </Text>
          <span className={s.actions}>
            <Text className={o.wrap}>{r.missionTitle}</Text>
            <Button size="small" appearance="subtle" icon={<Open16Regular />} onClick={() => goMission(r.missionId)}>
              {t("records.detail.openMission")}
            </Button>
          </span>
          {r.unitKey !== null && (
            <>
              <Text size={200} className={o.muted}>
                {t("records.detail.part")}
              </Text>
              <Text className={o.mono}>{r.unitKey}</Text>
            </>
          )}
          <Text size={200} className={o.muted}>
            {t("records.detail.handoff")}
          </Text>
          <Text className={o.mono}>{t("records.detail.handoffLine", { id: r.handoff.id, revision: r.handoff.revision })}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.digest")}
          </Text>
          <Digest value={r.handoff.digest} />
          <Text size={200} className={o.muted}>
            {t("records.detail.producer")}
          </Text>
          <Text>{t("records.detail.producerDepartment", { name: producerText(t, r), department: r.producedBy.departmentName ?? t("records.detail.noDepartment") })}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.origin")}
          </Text>
          <Text>{originText(t, r.origin.kind)}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.keptIn")}
          </Text>
          <Text>{keptInText(t, r)}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.series")}
          </Text>
          <Text className={o.mono}>{r.seriesKey}</Text>
        </div>
      </section>

      <section className={o.card} aria-labelledby="record-acceptance">
        <Text as="h3" id="record-acceptance" weight="semibold" className={o.headingReset}>
          {t("records.detail.acceptance")}
        </Text>
        <div className={s.grid}>
          <Text size={200} className={o.muted}>
            {t("records.detail.acceptedBy")}
          </Text>
          <Text>{acceptorText(t, r)}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.acceptedAt")}
          </Text>
          <Text>{when(r.acceptedAt)}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.classification")}
          </Text>
          <Text>{r.classification === "restricted" ? t("records.classification.restricted") : t("records.classification.internal")}</Text>
          <Text size={200} className={o.muted}>
            {t("records.detail.retention")}
          </Text>
          <Text>{r.retention.kind === "permanent" ? t("records.detail.retentionPermanent") : t("records.detail.retentionUntil", { date: when(r.retention.until) })}</Text>
        </div>
        <Text size={200} className={o.muted}>
          {t("records.detail.retentionNote")}
        </Text>
        <div className={s.actions}>
          <Button size="small" icon={<Edit16Regular />} onClick={() => setEditing(true)}>
            {t("records.detail.edit")}
          </Button>
        </div>
      </section>

      <section className={o.card} aria-labelledby="record-files">
        <Text as="h3" id="record-files" weight="semibold" className={o.headingReset}>
          {t("records.detail.files")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("records.detail.untrusted")}
        </Text>
        <ul className={s.files}>
          {r.files.map((f) => (
            <FileRow key={f.id} recordId={r.id} f={f} />
          ))}
        </ul>
      </section>

      <section className={o.card} aria-labelledby="record-text">
        <Text as="h3" id="record-text" weight="semibold" className={o.headingReset}>
          {t("records.detail.text")}
        </Text>
        {r.excerpt === null || r.excerpt === "" ? (
          <Text size={200} className={o.muted}>
            {t("records.detail.noText")}
          </Text>
        ) : (
          <pre className={s.text}>{r.excerpt}</pre>
        )}
      </section>

      <section className={o.card} aria-labelledby="record-versions">
        <Text as="h3" id="record-versions" weight="semibold" className={o.headingReset}>
          {t("records.detail.versions")}
        </Text>
        {r.versions.length <= 1 ? (
          <Text size={200} className={o.muted}>
            {t("records.detail.versionsNone")}
          </Text>
        ) : (
          <ul className={s.versions}>
            {r.versions.map((v) => {
              const line = t("records.detail.versionLine", { revision: v.handoffRevision, mission: v.missionTitle, when: when(v.acceptedAt) });
              return (
                <li key={v.id} className={s.row}>
                  {v.id === r.id ? (
                    <Text weight="semibold">
                      {line} · {t("records.detail.thisVersion")}
                    </Text>
                  ) : (
                    <Link onClick={() => open(v.id)}>{line}</Link>
                  )}
                  <Badge appearance="tint" color={publicationColor(v.publication)}>
                    {publicationText(t, v.publication)}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {editing && (
        <RecordEditDialog
          r={r}
          onClose={() => setEditing(false)}
          onSaved={(next) => {
            detail.set(next);
            setEditing(false);
          }}
          onLoadLatest={() => void detail.reload()}
        />
      )}
    </>
  );
}

function FileRow({ recordId, f }: { recordId: string; f: RecordFile }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const href = records.fileHref(recordId, f.id);
  return (
    <li className={s.file}>
      <div className={s.row}>
        <Text weight="semibold" className={o.wrap}>
          {f.name}
        </Text>
        <div className={s.actions}>
          {PREVIEWABLE.includes(f.mediaType) && (
            <Button as="a" size="small" appearance="subtle" icon={<Open16Regular />} href={href} target="_blank" rel="noopener noreferrer" aria-label={t("records.detail.previewAria", { name: f.name })}>
              {t("records.detail.preview")}
            </Button>
          )}
          <Button as="a" size="small" icon={<ArrowDownload16Regular />} href={href} download={f.name} aria-label={t("records.detail.downloadAria", { name: f.name })}>
            {t("records.detail.download")}
          </Button>
        </div>
      </div>
      <Text size={200} className={o.muted}>
        {f.mediaType} · {sizeText(f.size)} · {f.verifiedAt === null ? t("records.detail.notVerified") : t("records.detail.verified", { when: when(f.verifiedAt) })}
      </Text>
      <span title={f.sha256}>
        <Text size={200} className={o.mono}>
          {t("records.detail.sha", { sha: f.sha256 })}
        </Text>
      </span>
    </li>
  );
}

// A local calendar day as the instant it ends: a record is kept "until" the whole of that day.
const endOfDay = (day: string): string => new Date(`${day}T23:59:59.999`).toISOString();
const dayOf = (iso: string | null): string => {
  if (iso === null) return "";
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function RecordEditDialog({ r, onClose, onSaved, onLoadLatest }: { r: RecordDetail; onClose: () => void; onSaved: (next: RecordDetail) => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [classification, setClassification] = useState<RecordClassification>(r.classification);
  const [kind, setKind] = useState<"permanent" | "until">(r.retention.kind);
  const [day, setDay] = useState(dayOf(r.retention.until));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The day the dialog opened on: a review date must come after it (the API refuses one already past, too).
  const [today] = useState(() => dayOf(new Date().toISOString()));
  const untilMissing = kind === "until" && (day === "" || day < today);
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await records.update(r, { classification, retention: kind === "permanent" ? { kind: "permanent", until: null } : { kind: "until", until: endOfDay(day) } }));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogBody>
            <DialogTitle>{t("records.edit.title")}</DialogTitle>
            <DialogContent className={o.form}>
              <Field label={t("records.edit.classification")} hint={t("records.edit.classificationHint")}>
                <Select value={classification} onChange={(_, d) => setClassification(d.value as RecordClassification)}>
                  {RECORD_CLASSIFICATIONS.map((c) => (
                    <option key={c} value={c}>
                      {c === "restricted" ? t("records.classification.restricted") : t("records.classification.internal")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("records.edit.retention")}>
                <RadioGroup value={kind} onChange={(_, d) => setKind(d.value as "permanent" | "until")}>
                  <Radio value="permanent" label={t("records.edit.permanent")} />
                  <Radio value="until" label={t("records.edit.until")} />
                </RadioGroup>
              </Field>
              {kind === "until" && (
                <Field label={t("records.edit.untilDate")} validationMessage={untilMissing ? t("records.edit.untilRequired") : undefined}>
                  <Input type="date" value={day} onChange={(_, d) => setDay(d.value)} />
                </Field>
              )}
              <Text size={200} className={o.muted}>
                {t("records.detail.retentionNote")}
              </Text>
              <ProblemBar problem={problem} onLoadLatest={onLoadLatest} />
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose}>{t("records.edit.cancel")}</Button>
              <Button appearance="primary" type="submit" disabled={busy || untilMissing}>
                {t("records.edit.save")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
