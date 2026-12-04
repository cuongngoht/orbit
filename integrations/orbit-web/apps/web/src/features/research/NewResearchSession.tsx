// A NEW RESEARCH SESSION: in a new research workspace (named here) or one this account already has, with the model and
// effort its account may use, and -- if wanted -- a first question, asked as soon as a selected source is ready. No
// repository, no branch and no GitHub: research needs none of them.
import { Button, Dropdown, Field, Input, Link, MessageBar, MessageBarBody, Option, Radio, RadioGroup, Spinner, Text, Textarea, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { ShieldCheckmark16Regular } from "@fluentui/react-icons";
import { DEFAULT_EFFORT, DEFAULT_MODEL, isResearchRuntime, modelOf, RESEARCH_LIMITS, type ResearchSessionDetail, type ResearchWorkspaceSummary, type RuntimeConnection, type Settings } from "@orbit-web/contracts";
import { useState } from "react";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useViewport } from "../../hooks/useViewport";
import { useI18n } from "../../i18n";
import { ApiErrorBar } from "../../components/ApiErrorBar";
import { catalogOfConnection, ModelCatalogOverride, useModelCatalog } from "../../services/models/ModelCatalog";
import { useConnections } from "../connections/AiConnectionsSection";
import { AiPicker, ModelEffortPicker } from "../composer/RunPickers";
import { research } from "./api";
import { RESEARCH_PROVIDERS } from "./labels";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "16px", width: "100%", maxWidth: "640px", textAlign: "left", minWidth: 0 },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    borderRadius: "20px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-soft-shadow)",
    paddingTop: "20px",
    paddingRight: "20px",
    paddingBottom: "20px",
    paddingLeft: "20px",
    minWidth: 0,
  },
  field: { minWidth: 0, width: "100%", maxWidth: "100%" },
  control: { minWidth: 0, width: "100%", maxWidth: "100%" },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
    paddingTop: "4px",
  },
  privacy: { display: "flex", alignItems: "flex-start", gap: "6px", flexGrow: 1, flexBasis: "260px", color: tokens.colorNeutralForeground3 },
  privacyIcon: { flexShrink: 0, marginTop: "2px" },
  start: { borderRadius: "10px", minHeight: "36px", flexShrink: 0 },
});

export function NewResearchSession({ settings, onCreated }: { settings: Settings | null; onCreated: (session: ResearchSessionDetail) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const { isMobile, isCoarse } = useViewport();
  const workspaces = useResource<ResearchWorkspaceSummary[]>(() => research.workspaces(), []);
  const connections = useConnections();
  const noAi =
    connections.data !== null &&
    !(connections.data.activation?.uses.research === true || connections.data.connections.some((c) => c.uses.research.ready));
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [existing, setExisting] = useState<string | null>(null);
  const list = workspaces.data ?? [];
  const chosen = mode === "existing" ? (existing ?? list[0]?.id ?? null) : null;
  // A workspace shared with this account is its owner's, and its sessions ask its owner's account -- never a Google
  // Antigravity sign-in, which is only ever its own account's: there research asks Claude Code.
  const shared = list.find((w) => w.id === chosen)?.access === "shared";
  // The AIs research may ask: the account's default Claude Code connection, and each Google Antigravity one, signed in
  // with models -- the default Claude Code one first. A session names the one chosen (none: the default Claude Code).
  const researchAis = (connections.data?.connections ?? []).filter((c): c is RuntimeConnection => isResearchRuntime(c.runtime) && c.uses.research.ready && (!shared || c.runtime === "claude")).sort((a, b) => Number(b.runtime === "claude") - Number(a.runtime === "claude"));
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const chosenAi = researchAis.find((c) => c.id === connectionId) ?? researchAis[0] ?? null;
  const named = chosenAi !== null && chosenAi.runtime !== "claude" ? chosenAi : null;
  const accountCatalog = useModelCatalog();
  const catalog = named === null ? accountCatalog : catalogOfConnection(named);
  const [question, setQuestion] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  // A model and effort picked are the AI's they were picked for: another one -- chosen, or the one a workspace shared
  // with this account leaves -- starts from its own defaults.
  const aiId = chosenAi?.id ?? null;
  const [pickedFor, setPickedFor] = useState(aiId);
  if (pickedFor !== aiId) {
    setPickedFor(aiId);
    setModel(null);
    setEffort(null);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const preferred = named === null ? (settings?.defaultModel ?? DEFAULT_MODEL) : catalog.recommended;
  const run = { model: model ?? (catalog.source !== "account" || modelOf(catalog, preferred) !== null ? preferred : catalog.recommended), effort: effort ?? settings?.defaultEffort ?? DEFAULT_EFFORT };
  const ready = mode === "new" ? name.trim().length > 0 : chosen !== null;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const workspaceId = mode === "new" ? (await research.createWorkspace(name.trim(), description.trim())).id : (chosen as string);
      const session = await research.createSession(workspaceId, { ...(named !== null ? { connectionId: named.id } : {}), model: run.model, effort: run.effort, ...(question.trim() ? { question: question.trim() } : {}) });
      onCreated(session);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={mergeClasses(s.form, "orbit-touch")}
      aria-label={t("research.newSession.aria")}
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <div className={s.card}>
        {noAi && (
          <MessageBar intent="warning" layout="multiline">
            <MessageBarBody>
              {t("research.newSession.noAiBanner")}{" "}
              <Link href={settingsHref("ai-connections")} inline>
                {t("research.newSession.openAiConnections")}
              </Link>
            </MessageBarBody>
          </MessageBar>
        )}
        <RadioGroup value={mode} onChange={(_, d) => setMode(d.value as "new" | "existing")} layout={isMobile ? "vertical" : "horizontal"} aria-label={t("research.newSession.workspaceAria")}>
          <Radio value="new" label={t("research.newSession.createNew")} />
          <Radio value="existing" label={t("research.newSession.useExisting")} disabled={list.length === 0} />
        </RadioGroup>
        {workspaces.data !== null && list.length === 0 && (
          <Text size={200} className={s.muted}>
            {t("research.newSession.noWorkspacesHint")}
          </Text>
        )}
        {mode === "new" ? (
          <>
            <Field className={s.field} label={t("research.newSession.workspaceName")} required>
              <Input className={s.control} value={name} onChange={(_, d) => setName(d.value)} placeholder={t("research.newSession.workspaceNamePlaceholder")} maxLength={RESEARCH_LIMITS.nameLength} autoFocus={!isMobile && !isCoarse} />
            </Field>
            <Field className={s.field} label={t("research.newSession.descriptionOptional")}>
              <Input className={s.control} value={description} onChange={(_, d) => setDescription(d.value)} maxLength={RESEARCH_LIMITS.descriptionLength} />
            </Field>
          </>
        ) : workspaces.loading && workspaces.data === null ? (
          <Spinner size="tiny" />
        ) : (
          <Field className={s.field} label={t("research.newSession.workspaceLabel")}>
            <Dropdown
              className={s.control}
              value={list.find((w) => w.id === chosen)?.name ?? ""}
              selectedOptions={chosen ? [chosen] : []}
              onOptionSelect={(_, d) => setExisting(d.optionValue ?? null)}
              aria-label={t("research.newSession.workspaceAria")}
            >
              {list.map((w) => (
                <Option key={w.id} value={w.id} text={w.name}>
                  {w.name} · {w.sourceCount} {t(w.sourceCount === 1 ? "research.newSession.sourceOne" : "research.newSession.sourceMany")}
                  {w.access === "shared" ? t("research.newSession.sharedBy", { owner: w.owner ?? "" }) : ""}
                </Option>
              ))}
            </Dropdown>
          </Field>
        )}
        <div className={s.row}>
          <Text size={200} className={s.muted}>
            {t("research.newSession.model")}
          </Text>
          <ModelCatalogOverride catalog={catalog}>
            {researchAis.length > 1 && chosenAi !== null && (
              <AiPicker choices={researchAis} value={chosenAi.id} onChange={setConnectionId} />
            )}
            <ModelEffortPicker model={run.model} effort={run.effort} onModel={setModel} onEffort={setEffort} />
          </ModelCatalogOverride>
        </div>
        <Field className={s.field} label={t("research.newSession.firstQuestion")} hint={t("research.newSession.firstQuestionHint")}>
          <Textarea
            className={s.control}
            value={question}
            onChange={(_, d) => setQuestion(d.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && ready && !busy) {
                e.preventDefault();
                void start();
              }
            }}
            rows={3}
            resize="vertical"
            maxLength={RESEARCH_LIMITS.questionLength}
            placeholder={t("research.newSession.firstQuestionPlaceholder")}
          />
        </Field>
        <ApiErrorBar error={error} />
        <div className={s.footer}>
          <div className={s.privacy}>
            <ShieldCheckmark16Regular className={s.privacyIcon} aria-hidden />
            <Text size={200}>
              {t("research.newSession.privacy", { provider: RESEARCH_PROVIDERS[named?.runtime === "agy" ? "agy" : "claude"] })}
            </Text>
          </div>
          <Button className={s.start} appearance="primary" type="submit" disabled={!ready || busy}>
            {busy ? t("research.newSession.starting") : t("research.newSession.start")}
          </Button>
        </div>
      </div>
    </form>
  );
}
