// THE MESSAGE A `teams.send` APPROVAL WOULD LET GO (0.9.0, ADR 0067 F9), read from the message itself, and read again whenever
// one changes: the approval's own words, above it, name only who proposes it, from which account and to how many. Shown as
// plain text, exactly as Orbit Web would send it -- the chat, who is in it, and the text -- and none of it can change what is
// approved (the fingerprint binds them).
//
// The person may write it in their own words first. An approval is of one text, so the one that was asked for is turned down
// and the new text waits as a request of its own; while a text is being changed nothing can be approved here (`onChanging`),
// so nobody lets the old words go believing they were the new ones.
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Text, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import { TEAMS_LIMITS, teamsTextOf, teamsTextProblem, type ApprovalView, type TeamsOutboundView } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { hrefOf, officeHref } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { useOpener } from "../today/keyboard";
import { teams } from "./teamsApi";
import { MESSAGE_STATE, readersText, whereText } from "./words";

export const useMessageStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  line: { overflowWrap: "anywhere" },
  text: {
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
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  status: { outlineStyle: "none" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

// The text as it is sent: nothing in it is rendered, and nothing it names is fetched. One longer than is shown at once is
// read with the keyboard too.
export function MessageText({ m }: { m: TeamsOutboundView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useMessageStyles();
  if (m.text === null)
    return (
      <Text size={200} className={o.muted}>
        {t("teams.message.textGone")}
      </Text>
    );
  return (
    <pre className={s.text} role="region" aria-label={t("teams.message.textAria")} tabIndex={0}>
      {m.text}
    </pre>
  );
}

const approvalHref = (id: string): string => hrefOf({ view: { view: "governance", page: "approvals", item: id }, settings: null });

function ChangeText({ m, onSaved, onKeep }: { m: TeamsOutboundView; onSaved: (next: TeamsOutboundView) => void; onKeep: () => void }) {
  const { t } = useI18n();
  const s = useMessageStyles();
  const [text, setText] = useState(m.text ?? "");
  const { busy, problem, run } = useAction();
  const said = teamsTextOf(text);
  const same = said === m.text;
  const save = () => void run(async () => onSaved(await teams.write(m, said)));
  return (
    <div className={s.root}>
      <Field label={t("teams.approval.newText")} hint={t("teams.approval.changeWhat")}>
        <Textarea value={text} rows={6} resize="vertical" autoFocus maxLength={TEAMS_LIMITS.textChars} onChange={(_, d) => setText(d.value)} />
      </Field>
      <ProblemBar problem={problem} />
      <div className={s.row}>
        <Button appearance="primary" className={s.touch} disabledFocusable={busy || same || teamsTextProblem(said) !== null} onClick={save}>
          {t("teams.approval.save")}
        </Button>
        <Button className={s.touch} disabledFocusable={busy} onClick={onKeep}>
          {t("teams.approval.keep")}
        </Button>
      </div>
    </div>
  );
}

// The words waited for are others by now: this request is about none that would be sent.
function Moved({ approvalId, focus }: { approvalId: string; focus: boolean }) {
  const { t } = useI18n();
  const s = useMessageStyles();
  const bar = useRef<HTMLDivElement>(null);
  // What the person saved took the field and its buttons with it.
  useEffect(() => {
    if (focus) bar.current?.focus();
  }, [focus]);
  return (
    <div ref={bar} tabIndex={-1} className={s.status}>
      <MessageBar intent="info" layout="multiline">
        <MessageBarBody>
          {t("teams.approval.moved")} <Link href={approvalHref(approvalId)}>{t("teams.approval.openNew")}</Link>
        </MessageBarBody>
      </MessageBar>
    </div>
  );
}

function Shown({ m, approval, onRead, onChanging }: { m: TeamsOutboundView; approval: ApprovalView; onRead: (m: TeamsOutboundView) => void; onChanging: (on: boolean) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useMessageStyles();
  const [changing, setChanging] = useState(false);
  const [saved, setSaved] = useState(false);
  const change = useOpener(changing);
  const state = MESSAGE_STATE[m.state];
  const waits = m.state === "awaiting_approval";
  // The request that is waited for: this one, another (its text was changed), or none any more (it was called off).
  const thisOne = waits && m.approvalId === approval.id;
  const close = (): void => {
    setChanging(false);
    onChanging(false);
  };
  return (
    <section className={s.root} aria-label={t("teams.approval.aria")}>
      <div className={s.head}>
        <Text weight="semibold" className={s.line}>
          {whereText(m.conversation, t)}
        </Text>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <Text size={200} className={s.line}>
        {t("teams.approval.readers", { people: readersText(m, t) })}
      </Text>
      {m.mission !== null && (
        <Text size={200} className={s.line}>
          <Link href={officeHref("mission", m.mission.id)}>{t("teams.message.mission", { title: m.mission.title })}</Link>
        </Text>
      )}
      {m.reason !== null && (
        <Text size={200} className={s.line}>
          {m.reason}
        </Text>
      )}
      {waits && !thisOne && m.approvalId !== null ? (
        <Moved approvalId={m.approvalId} focus={saved} />
      ) : changing ? (
        <ChangeText
          m={m}
          onSaved={(next) => {
            setSaved(true);
            close();
            onRead(next);
          }}
          onKeep={close}
        />
      ) : (
        <>
          <MessageText m={m} />
          {m.edited && (
            <Text size={200} className={o.muted}>
              {t("teams.message.yours", { employee: m.employeeName })}
            </Text>
          )}
          {!thisOne && approval.state === "pending" && (
            <MessageBar intent="warning" layout="multiline">
              <MessageBarBody>{t("teams.approval.waitsNoMore")}</MessageBarBody>
            </MessageBar>
          )}
          {thisOne && approval.state === "pending" && m.text !== null && (
            <>
              <div>
                <Button
                  ref={change}
                  size="small"
                  className={s.touch}
                  onClick={() => {
                    setChanging(true);
                    onChanging(true);
                  }}
                >
                  {t("teams.approval.change")}
                </Button>
              </div>
              <Text size={200} className={o.muted}>
                {t("teams.approval.note")}
              </Text>
            </>
          )}
        </>
      )}
    </section>
  );
}

export function TeamsSendDetail({ approval, messageId, onChanging }: { approval: ApprovalView; messageId: string; onChanging: (on: boolean) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const m = useOfficeRead<TeamsOutboundView>((signal) => teams.message(messageId, signal), [messageId], ["teams"]);
  if (m.data === null)
    return (
      <Text size={200} className={o.muted}>
        {m.error === null ? t("teams.approval.reading") : t("teams.approval.unreadable", { error: m.error })}
      </Text>
    );
  return <Shown m={m.data} approval={approval} onRead={m.set} onChanging={onChanging} />;
}
