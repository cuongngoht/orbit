// ACTIVATING THE COMPANY (ADR 0061 §8), shown where the office would be while the account has no company yet.
import { Button, Field, Input, Link, MessageBar, MessageBarBody, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { PlugDisconnected16Regular } from "@fluentui/react-icons";
import { AUTH_STATE_TEXT, RUNTIME_LABELS, type AuthAccount } from "@orbit-web/contracts";
import { useState } from "react";
import { IconBadge, OfficeIcon } from "../../components/SectionIcons";
import { settingsHref } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { errorText } from "../../services/api";
import { useAppEvent } from "../../services/events/AppEvents";
import { useConnections } from "../connections/AiConnectionsSection";
import { office } from "./api";
import { Callout, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  setupWrap: { maxWidth: "600px", width: "100%", marginLeft: "auto", marginRight: "auto", marginTop: "8px" },
  useList: { listStyleType: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "8px" },
  useItem: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    paddingTop: "8px",
    paddingRight: "12px",
    paddingBottom: "8px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
  },
});

// The three uses a connection is read for, in the order a card says them.
const USES = ["chat", "research", "employee"] as const;
const USE_KEYS = { chat: "office.overview.activate.useChat", research: "office.overview.activate.useResearch", employee: "office.overview.activate.useEmployee" } as const;

// ACTIVATING THE COMPANY (ADR 0061 §8): the company starts EMPTY -- no department, employee, mission or CEO -- and is
// activated only once one AI connection of this account can be used for chat, research or an employee. What each
// connection can be used for is the server's answer (uses), shown as it says it; a use its runtime does not have is left
// out. The way to connect one is a link away, and the card reads the connections again when they change.
export function ActivateCompany({ account, onDone }: { account: AuthAccount | null; onDone: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const connections = useConnections();
  useAppEvent("connections.changed", () => void connections.reload());
  const [name, setName] = useState(account?.companyName || account?.displayName || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = connections.data;
  const activation = view?.activation ?? null;
  const ready = activation?.ready === true && name.trim() !== "";
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await office.setUp({ name: name.trim() });
      onDone();
    } catch (err) {
      setError(errorText(err));
      void connections.reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.setupWrap}>
      <form
        className={o.heroCard}
        aria-label={t("office.overview.activate.aria")}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void save();
        }}
      >
        <div className={o.row}>
          <IconBadge icon={<OfficeIcon size={22} active />} tone="brand" size="lg" />
          <div className={o.stack}>
            <Text weight="semibold" size={500} as="h2">
              {t("office.overview.activate.title")}
            </Text>
            <Text size={200} className={o.muted}>
              {t("office.overview.activate.lead")}
            </Text>
          </div>
        </div>
        <div className={o.divider} />
        <Field label={t("office.overview.activate.nameLabel")} hint={t("office.overview.activate.nameHint")}>
          <Input value={name} maxLength={80} placeholder={account?.displayName || t("office.overview.activate.nameLabel")} onChange={(_, d) => setName(d.value)} />
        </Field>
        <section aria-label={t("office.overview.activate.connectionsAria")} className={o.stack}>
          <Text weight="semibold" size={300}>
            {t("office.overview.activate.connectionsTitle")}
          </Text>
          {view === null ? (
            <Spinner size="tiny" label={t("office.overview.checkingConnections")} />
          ) : view.connections.length === 0 ? (
            <Text size={200} className={o.muted}>
              {t("office.overview.activate.noConnection")}
            </Text>
          ) : (
            <ul className={s.useList}>
              {view.connections.map((c) => {
                const shown = USES.filter((u) => c.uses[u].reasonCode !== "runtime_not_supported");
                return (
                  <li key={c.id} className={s.useItem} aria-label={c.label}>
                    <Text weight="semibold" size={200}>
                      {c.label} · {RUNTIME_LABELS[c.runtime]} · {AUTH_STATE_TEXT[c.auth]}
                    </Text>
                    {shown.length === 0 ? (
                      <Text size={200} className={o.muted}>
                        {t("office.overview.activate.runsNothing", { runtime: RUNTIME_LABELS[c.runtime] })}
                      </Text>
                    ) : (
                      shown.map((u) => (
                        <Text key={u} size={200} className={c.uses[u].ready ? undefined : o.muted}>
                          {c.uses[u].ready ? t("office.overview.activate.usable", { use: t(USE_KEYS[u]) }) : t("office.overview.activate.notUsable", { use: t(USE_KEYS[u]), reason: c.uses[u].reason ?? "" })}
                        </Text>
                      ))
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <Link href={settingsHref("ai-connections")}>{t("office.overview.openAiConnections")}</Link>
        </section>
        {activation !== null && !activation.ready && (
          <Callout tone="warn" icon={<PlugDisconnected16Regular />} role="status">
            {activation.reason}
          </Callout>
        )}
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <div className={o.row}>
          <Button appearance="primary" type="submit" disabled={busy || !ready}>
            {busy ? t("office.overview.activate.activating") : t("office.overview.activate.submit")}
          </Button>
        </div>
      </form>
    </div>
  );
}
