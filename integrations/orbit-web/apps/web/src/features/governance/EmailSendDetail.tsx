// (0.8.2) THE MAIL AN `email.send` APPROVAL WOULD LET GO, read from the mail itself -- and read again whenever the
// account's mail changes, so the card that stays open once it is approved says where the mail stands now: the approval's
// own words name only who proposes it, from which mailbox and to whom. Shown here as plain text, exactly as Orbit Web would hand it to the
// provider -- its mailbox, its recipients, its subject and its text, all the employee's words and none of them able to
// change what is approved (the fingerprint binds them). Approving lets Orbit Web hand it to the provider once; what the
// provider does with it after it took it is the provider's, so nothing here ever says it was delivered.
import { Badge, Text, makeStyles, tokens } from "@fluentui/react-components";
import type { EmailOutboundView } from "@orbit-web/contracts";
import { useI18n } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { email } from "../settings/emailApi";
import { OUTBOUND_STATE, PROVIDER_NAME } from "../settings/emailWords";
import { useParts } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  line: { overflowWrap: "anywhere" },
  body: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase300,
    marginTop: 0,
    marginBottom: 0,
    maxHeight: "320px",
    overflowY: "auto",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
  },
});

export function EmailSendDetail({ outboundId }: { outboundId: string }) {
  const { t } = useI18n();
  const s = useParts();
  const mail = useOfficeRead((signal) => email.outboundOne(outboundId, signal), [outboundId], ["email"]);
  if (mail.data === null && mail.error !== null) {
    return (
      <Text size={200} className={s.muted}>
        {t("governance.approval.email.unreadable", { error: mail.error })}
      </Text>
    );
  }
  if (mail.data === null) {
    return (
      <Text size={200} className={s.muted}>
        {t("governance.approval.email.reading")}
      </Text>
    );
  }
  return <MailShown o={mail.data} />;
}

function MailShown({ o }: { o: EmailOutboundView }) {
  const { t } = useI18n();
  const s = useParts();
  const c = useStyles();
  const state = OUTBOUND_STATE[o.state];
  const provider = t(PROVIDER_NAME[o.provider]);
  return (
    <section className={c.root} aria-label={t("governance.approval.email.aria")}>
      <div className={c.head}>
        <Text weight="semibold" className={c.line}>
          {t(o.operation === "reply" ? "governance.approval.email.reply" : "governance.approval.email.send", { employee: o.employeeName, mailbox: o.mailbox, provider })}
        </Text>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <Text size={200} className={c.line}>
        {t("governance.approval.email.to", { to: o.to.join(", ") })}
      </Text>
      {o.cc.length > 0 && (
        <Text size={200} className={c.line}>
          {t("governance.approval.email.cc", { cc: o.cc.join(", ") })}
        </Text>
      )}
      {o.inReplyTo !== null && (
        <Text size={200} className={`${c.line} ${s.muted}`}>
          {t("governance.approval.email.inReplyTo", { messageId: o.inReplyTo })}
        </Text>
      )}
      <Text size={200} className={c.line}>
        {t("governance.approval.email.subject", { subject: o.subject === "" ? t("governance.approval.email.noSubject") : o.subject })}
      </Text>
      {o.body === null ? (
        <Text size={200} className={s.muted}>
          {t("governance.approval.email.textGone")}
        </Text>
      ) : (
        <pre className={c.body} aria-label={t("governance.approval.email.textAria")}>
          {o.body}
        </pre>
      )}
      <Text size={200} className={s.muted}>
        {t("governance.approval.email.note", { provider })}
      </Text>
    </section>
  );
}
