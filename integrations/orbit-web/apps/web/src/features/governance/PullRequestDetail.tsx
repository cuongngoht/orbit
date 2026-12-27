// THE PULL REQUEST A `repository.pull_request` APPROVAL WOULD LET GO (0.9.0, ADR 0067 F8): what it is called, where it goes,
// why the owner is asked, which files of it are held apart, and its description and its change in full -- all of it as the
// proposal pinned it, so that what is read here is what is made. The words are the engineer's, shown as plain text.
import { Badge, Link, MessageBar, MessageBarBody, Text, makeStyles, tokens } from "@fluentui/react-components";
import type { ApprovalView } from "@orbit-web/contracts";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { useParts } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  wrap: { overflowWrap: "anywhere", minWidth: 0 },
  files: { marginTop: "4px", marginRight: 0, marginBottom: 0, marginLeft: 0, paddingLeft: "18px", fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
});

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const linesOf = (v: string): number => v.replace(/\n$/, "").split("\n").length;

// What stands here, and so not again among the parameters.
export const SHOWN_HERE: readonly string[] = ["connector", "repository", "baseBranch", "headBranch", "title", "body", "draft", "guardedPaths", "missionId", "why"];

// Text of any length, behind what it is and how long it is: read with the keyboard too.
export function Folded({ label, aria, text: shown, wraps = false }: { label: string; aria: string; text: string; wraps?: boolean }) {
  const s = useParts();
  return (
    <details>
      <summary style={{ cursor: "pointer", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 }}>{label}</summary>
      <pre className={s.pre} role="region" aria-label={aria} tabIndex={0} style={{ maxHeight: 360, overflowY: "auto", ...(wraps ? { whiteSpace: "pre-wrap" } : {}) }}>
        {shown}
      </pre>
    </details>
  );
}

export function PatchText({ patch }: { patch: string }) {
  const { t } = useI18n();
  return <Folded label={t("governance.approval.pull.showPatch", { size: Math.max(1, Math.round(patch.length / 1024)), count: linesOf(patch) })} aria={t("governance.approval.pull.patchAria")} text={patch} />;
}

export function BodyText({ body }: { body: string }) {
  const { t } = useI18n();
  const count = linesOf(body);
  return <Folded label={t(count === 1 ? "governance.approval.pull.showBody.one" : "governance.approval.pull.showBody.many", { count })} aria={t("governance.approval.pull.bodyAria")} text={body} wraps />;
}

export function PullRequestDetail({ approval }: { approval: ApprovalView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useParts();
  const p = approval.params;
  const held = text(p.guardedPaths) === "" ? [] : text(p.guardedPaths).split("\n");
  return (
    <section className={s.root} aria-label={t("governance.approval.pull.aria")}>
      <div className={s.head}>
        <Text weight="semibold" className={s.wrap}>
          {text(p.title)}
        </Text>
        {p.draft === true && (
          <Badge size="small" appearance="outline">
            {t("governance.approval.pull.draft")}
          </Badge>
        )}
      </div>
      <Text size={200} className={s.wrap}>
        {t("governance.approval.pull.where", { repository: text(p.repository), head: text(p.headBranch), base: text(p.baseBranch) })}
      </Text>
      {text(p.why) !== "" && (
        <Text size={200} className={o.muted}>
          {t("governance.approval.pull.why", { why: text(p.why) })}
        </Text>
      )}
      {held.length > 0 && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            {t("governance.approval.pull.held")}
            <ul className={s.files}>
              {held.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </MessageBarBody>
        </MessageBar>
      )}
      {text(p.body) !== "" && <BodyText body={text(p.body)} />}
      {text(p.missionId) !== "" && (
        <div>
          <Link href={officeHref("mission", text(p.missionId))}>{t("governance.approval.pull.mission")}</Link>
        </div>
      )}
      <Text size={200} className={o.muted}>
        {t("governance.approval.pull.note")}
      </Text>
    </section>
  );
}
