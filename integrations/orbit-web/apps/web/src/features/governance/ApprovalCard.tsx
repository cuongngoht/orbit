// ONE PROTECTED ACTION waiting for -- or decided by -- the account's owner: exactly what it is (the action's bound
// parameters and their fingerprint), what it would change (read from Orbit Web's own copy of the repository, never the
// agent's workspace), and the decision, which is the owner's alone (an agent never decides one). Approving binds the
// fingerprint shown here; for a push, Orbit Web then pushes at once; for an external system's request or a trigger
// rule's match (0.8.2), its mission is made at once; for a mail an employee proposed (0.8.2), the card shows the mail
// itself, and Orbit Web hands it to its mailbox's provider once -- which never says it was delivered; for an accepted
// result delivered outside the office (0.8.2), the card shows exactly what is sent where, and Orbit Web sends it once; for
// a message an employee proposed to a Teams chat (0.9.0), the card shows the message, which the owner may first write in
// their own words, and Orbit Web sends it once; for a pull request of a software work order (0.9.0), the card shows it as it
// would be opened, and Orbit Web makes its branch and opens it, once.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Link, MessageBar, MessageBarBody, MessageBarTitle, Text, tokens } from "@fluentui/react-components";
import type { ApprovalView } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { errorText, send } from "../../services/api";
import { TeamsSendDetail } from "../teams/TeamsSendDetail";
import { DeliverySendDetail } from "./DeliverySendDetail";
import { EmailSendDetail } from "./EmailSendDetail";
import { BodyText, PatchText, PullRequestDetail, SHOWN_HERE } from "./PullRequestDetail";
import { Card, ErrorBar, Word, byWhom, useParts, when } from "./parts";

const EMPLOYEE_PARAM_KEYS: Record<string, string> = {
  employeeId: "employee",
  targetEmployeeId: "target employee",
  fromEmployeeId: "from employee",
};

// (0.8.2) The words of the parameters of an external system's request and of a trigger rule's match: what it asks for,
// by name where the account has one.
const INTAKE = "enterprise.mission.create";
const AUTOMATION = "automation.execute";
const EMAIL_SEND = "email.send";
const DELIVERY_SEND = "delivery.send";
const TEAMS_SEND = "teams.send";
const PULL_REQUEST = "repository.pull_request";
// What the Software Factory does outside in one step.
const FACTORY_EXTERNAL_ACTIONS = new Set([
  "repository.merge",
  "deployment.staging",
  "deployment.production",
  "deployment.rollback",
  "database.external.write",
  "database.production.migrate",
]);
const PARAM_LABELS: Readonly<Record<string, MessageKey>> = {
  requestId: "governance.approval.param.request",
  executionId: "governance.approval.param.execution",
  grant: "governance.approval.param.grant",
  rule: "governance.approval.param.rule",
  serviceAccount: "governance.approval.param.serviceAccount",
  department: "governance.approval.param.department",
  template: "governance.approval.param.template",
  templateRevision: "governance.approval.param.templateRevision",
  inputDigest: "governance.approval.param.inputDigest",
  outboundId: "governance.approval.param.outboundId",
  connection: "governance.approval.param.connection",
  mailbox: "governance.approval.param.mailbox",
  operation: "governance.approval.param.operation",
  recipients: "governance.approval.param.recipients",
  contentDigest: "governance.approval.param.contentDigest",
  inReplyTo: "governance.approval.param.inReplyTo",
  deliveryId: "governance.approval.param.delivery",
  destination: "governance.approval.param.destination",
  destinationRevision: "governance.approval.param.destinationRevision",
  recipient: "governance.approval.param.recipient",
  artifactDigest: "governance.approval.param.artifactDigest",
  payloadDigest: "governance.approval.param.payloadDigest",
  orderId: "governance.approval.param.order",
  proposalId: "governance.approval.param.proposal",
  headCommit: "governance.approval.param.headCommit",
  baseCommit: "governance.approval.param.baseCommit",
  candidateTree: "governance.approval.param.tree",
  commitMessage: "governance.approval.param.commitMessage",
  operationDigest: "governance.approval.param.operationDigest",
};
// What a message to a Teams chat calls the same parameters.
const TEAMS_PARAM_LABELS: Readonly<Record<string, MessageKey>> = {
  outboundId: "governance.approval.param.message",
  connection: "governance.approval.param.teamsAccount",
  conversation: "governance.approval.param.conversation",
  people: "governance.approval.param.people",
  textDigest: "governance.approval.param.textDigest",
};
const paramLabel = (action: string, key: string): MessageKey | undefined => (action === TEAMS_SEND ? TEAMS_PARAM_LABELS[key] : PARAM_LABELS[key]);
// What a parameter that holds nothing means, by its key: a mail that answers none (a push's parameter that holds nothing
// is a branch the remote does not have yet).
const NONE_WORDS: Readonly<Record<string, MessageKey>> = {
  inReplyTo: "governance.approval.param.inReplyToNone",
};

// The names a card shows ids by: the account's employees, departments, service accounts, templates, automation grants,
// trigger rules and delivery destinations.
export interface ApprovalNames {
  employees?: ReadonlyMap<string, string>;
  departments?: ReadonlyMap<string, string>;
  serviceAccounts?: ReadonlyMap<string, string>;
  templates?: ReadonlyMap<string, string>;
  grants?: ReadonlyMap<string, string>;
  rules?: ReadonlyMap<string, string>;
  destinations?: ReadonlyMap<string, string>;
}

const nameOf = (key: string, value: string, names: ApprovalNames, employeeNames?: ReadonlyMap<string, string>): string | undefined => {
  if (key === "serviceAccount") return names.serviceAccounts?.get(value);
  if (key === "department") return names.departments?.get(value);
  if (key === "template") return names.templates?.get(value);
  if (key === "grant") return names.grants?.get(value);
  if (key === "rule") return names.rules?.get(value);
  if (key === "destination") return names.destinations?.get(value);
  return (employeeNames ?? names.employees)?.get(value);
};

// How carrying it out ended: the word the server keeps (0.8.2); an approval carried out before then has only its words,
// and the one action carried out then was a push.
const wentWell = (a: ApprovalView): boolean =>
  a.result !== null && a.result !== undefined
    ? a.result === "ok"
    : (a.outcome ?? "").startsWith("pushed") || (a.outcome ?? "").startsWith("pending:dispatch_intent:");

// `inline`: the card is already the confirmation (a chat's Push dialog), so approving asks nothing more.
export function ApprovalCard({
  approval,
  employeeNames,
  names = {},
  onChanged,
  inline = false,
}: {
  approval: ApprovalView;
  employeeNames?: ReadonlyMap<string, string>;
  names?: ApprovalNames;
  onChanged: (a: ApprovalView) => void;
  inline?: boolean;
}) {
  const { t } = useI18n();
  const s = useParts();
  const [confirm, setConfirm] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The owner is writing what is to be approved in their own words: nothing is approved before that is saved or dropped.
  const [changing, setChanging] = useState(false);
  const act = (path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    void send<ApprovalView>("POST", `/api/governance/approvals/${approval.id}/${path}`, body)
      .then(onChanged)
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => {
        setBusy(false);
        setConfirm(false);
        setConfirmReject(false);
      });
  };
  const p = approval.params;
  const rawPatch = typeof p.patch === "string" && p.patch.length > 0 ? p.patch : null;
  const rawLongBody = typeof p.body === "string" && p.body.length > 400 ? p.body : null;
  const verifiedTree = typeof p.verifiedCandidateTree === "string" && p.verifiedCandidateTree.length > 0 ? p.verifiedCandidateTree : null;
  const verificationSummary = typeof p.verificationSummary === "string" && p.verificationSummary.length > 0 ? p.verificationSummary : null;
  const params = Object.entries(p).filter(
    ([k]) =>
      ![
        "sourceRef",
        "sessionId",
        "patch",
        ...(rawLongBody !== null ? ["body"] : []),
        ...(approval.action === PULL_REQUEST ? SHOWN_HERE : []),
        ...(verifiedTree !== null ? ["verifiedCandidateTree", "verificationSummary"] : []),
      ].includes(k),
  );
  const timingExtra =
    approval.state === "pending"
      ? t("governance.approval.waitsUntil", { at: when(approval.expiresAt) })
      : approval.decidedAt
        ? t("governance.approval.decided", { at: when(approval.decidedAt) })
        : "";
  return (
    <Card
      title={
        <>
          {approval.summary} <Word value={approval.state} />
        </>
      }
      description={t("governance.approval.desc", {
        action: approval.action,
        askedAt: when(approval.requestedAt),
        by: byWhom(approval.requestedBy, employeeNames ?? names.employees, names),
        extra: timingExtra,
      })}
    >
      {approval.action === PULL_REQUEST && <PullRequestDetail approval={approval} />}
      <div className={s.inset}>
        <table aria-label={t("governance.approval.paramsAria")} style={{ width: "100%", borderCollapse: "collapse" }}>
          <tbody>
            {params.map(([k, v]) => {
              const label = paramLabel(approval.action, k);
              const labelKey = label !== undefined ? t(label) : (EMPLOYEE_PARAM_KEYS[k] ?? k);
              const resolvedName = typeof v === "string" ? nameOf(k, v, names, employeeNames) : undefined;
              return (
                <tr key={k}>
                  <td style={{ paddingRight: 14, paddingTop: 3, paddingBottom: 3, verticalAlign: "top", width: "120px" }}>
                    <Text size={200} className={s.muted}>
                      {labelKey}
                    </Text>
                  </td>
                  <td style={{ paddingTop: 3, paddingBottom: 3 }}>
                    <Text size={200} className={resolvedName ? undefined : s.mono} title={resolvedName && typeof v === "string" ? v : undefined}>
                      {v === null ? t(NONE_WORDS[k] ?? "governance.approval.noneNewBranch") : (resolvedName ?? String(v))}
                    </Text>
                  </td>
                </tr>
              );
            })}
            <tr>
              <td style={{ paddingRight: 14, paddingTop: 4, paddingBottom: 2, verticalAlign: "top" }}>
                <Text size={200} weight="semibold">
                  {t("governance.approval.fingerprint")}
                </Text>
              </td>
              <td style={{ paddingTop: 4, paddingBottom: 2 }}>
                <span className={s.codeChip}>{approval.fingerprint}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {verifiedTree !== null && (
        <MessageBar intent="success">
          <MessageBarBody>
            <MessageBarTitle>{t("governance.approval.verified")}</MessageBarTitle>
            {t("governance.approval.verifiedTree")} <span className={s.codeChip}>{verifiedTree.slice(0, 12)}</span>
            {verificationSummary ? ` · ${verificationSummary}` : ""}
          </MessageBarBody>
        </MessageBar>
      )}
      {approval.change && (
        <>
          <Text size={200}>
            {t("governance.approval.diffStats", { commits: approval.change.commits, files: approval.change.files })}
            <span style={{ color: tokens.colorPaletteGreenForeground1 }}>+{approval.change.insertions}</span>{" "}
            <span style={{ color: tokens.colorPaletteRedForeground1 }}>−{approval.change.deletions}</span>
          </Text>
          {approval.change.diffstat && <pre className={s.pre}>{approval.change.diffstat}</pre>}
        </>
      )}
      {rawLongBody !== null && approval.action !== PULL_REQUEST && <BodyText body={rawLongBody} />}
      {rawPatch !== null && <PatchText patch={rawPatch} />}
      {approval.action === INTAKE && (
        <Text size={200} className={s.muted}>
          {t("governance.approval.intakeNote")}
        </Text>
      )}
      {approval.action === AUTOMATION && (
        <Text size={200} className={s.muted}>
          {t("governance.approval.automationNote")}{" "}
          {typeof p.executionId === "string" && (
            <Link href={officeHref("automation", "history", p.executionId)}>{t("governance.approval.openExecution")}</Link>
          )}
        </Text>
      )}
      {approval.action === EMAIL_SEND && typeof p.outboundId === "string" && <EmailSendDetail outboundId={p.outboundId} />}
      {approval.action === DELIVERY_SEND && typeof p.deliveryId === "string" && <DeliverySendDetail approval={approval} />}
      {approval.action === TEAMS_SEND && typeof p.outboundId === "string" && <TeamsSendDetail approval={approval} messageId={p.outboundId} onChanging={setChanging} />}
      {FACTORY_EXTERNAL_ACTIONS.has(approval.action) && (
        <Text size={200} className={s.muted}>
          {t("governance.approval.factoryNote")}
        </Text>
      )}
      {approval.outcome && (
        <MessageBar intent={wentWell(approval) ? "success" : "warning"}>
          <MessageBarBody>
            <MessageBarTitle>{wentWell(approval) ? t("governance.approval.resultOk") : t("governance.approval.resultFailed")}</MessageBarTitle>
            {approval.outcome}
          </MessageBarBody>
        </MessageBar>
      )}
      <ErrorBar text={error} />
      {approval.state === "pending" && (
        <div className={s.row}>
          <Button appearance="primary" disabled={busy || changing} onClick={() => (inline ? act("grant", { fingerprint: approval.fingerprint }) : setConfirm(true))}>
            {inline
              ? approval.action === "repository.push"
                ? busy
                  ? t("governance.approval.pushing")
                  : t("governance.approval.approveAndPush")
                : t("governance.approval.approve")
              : t("governance.approval.approveEllipsis")}
          </Button>
          <Button disabled={busy} onClick={() => setConfirmReject(true)}>
            {t("governance.approval.reject")}
          </Button>
          {changing && (
            <Text size={200} className={s.muted}>
              {t("teams.approval.unsaved")}
            </Text>
          )}
        </div>
      )}
      {approval.state === "granted" && (
        <div>
          <Button disabled={busy} onClick={() => act("execute")}>
            {t("governance.approval.carryItOut")}
          </Button>
        </div>
      )}
      <Dialog open={confirm} onOpenChange={(_, d) => setConfirm(d.open)}>
        <DialogSurface className="orbit-touch">
          <DialogBody>
            <DialogTitle>{t("governance.approval.confirmTitle")}</DialogTitle>
            <DialogContent>
              <Text block>{approval.summary}.</Text>
              <Text block size={200} style={{ marginTop: 8 }}>
                {t("governance.approval.confirmBodyBefore")}
                <span className={s.mono}>{approval.fingerprint}</span>
                {approval.action === "repository.push"
                  ? t("governance.approval.confirmBodyAfter")
                  : approval.action === INTAKE
                    ? t("governance.approval.confirmIntake")
                    : approval.action === AUTOMATION
                      ? t("governance.approval.confirmAutomation")
                      : approval.action === EMAIL_SEND
                        ? t("governance.approval.confirmEmail")
                        : approval.action === DELIVERY_SEND
                          ? t("governance.approval.confirmDelivery")
                          : approval.action === TEAMS_SEND
                            ? t("governance.approval.confirmTeams")
                            : approval.action === PULL_REQUEST
                              ? t("governance.approval.confirmPull")
                              : t("governance.approval.confirmGeneric")}
              </Text>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setConfirm(false)}>{t("governance.approval.cancel")}</Button>
              <Button appearance="primary" disabled={busy} onClick={() => act("grant", { fingerprint: approval.fingerprint })}>
                {approval.action === "repository.push" ? t("governance.approval.approveAndPush") : approval.action === TEAMS_SEND ? t("governance.approval.approveAndSend") : t("governance.approval.approve")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={confirmReject} onOpenChange={(_, d) => !busy && setConfirmReject(d.open)}>
        <DialogSurface className="orbit-touch">
          <DialogBody>
            <DialogTitle>{t("governance.approval.rejectConfirmTitle")}</DialogTitle>
            <DialogContent>
              <Text block>{t("governance.approval.rejectConfirmBody", { summary: approval.summary })}</Text>
            </DialogContent>
            <DialogActions>
              <Button disabled={busy} onClick={() => setConfirmReject(false)}>
                {t("governance.approval.cancel")}
              </Button>
              <Button
                appearance="primary"
                disabled={busy}
                style={{ backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand }}
                onClick={() => act("reject", { fingerprint: approval.fingerprint })}
              >
                {t("governance.approval.reject")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </Card>
  );
}
