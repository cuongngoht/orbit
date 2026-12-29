// WHO WORKS IN THE SOFTWARE FACTORY (ADR 0065 §§4, 8, 19): its one permanent engineer set up, or changed -- the AI it runs on,
// the desk and the limits it gets, and how much of the account a run of it may take.
//
// (0.9.0) What it sends is what a person changed here, and nothing besides. In 0.8.2 saving any change switched the engineer's
// web search off, moved it to another AI where its own was signed out, and gave back the plugin its owner had taken away.
// The plugin is settled where the Factory's settings are.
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
  Label,
  Link,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Select,
  Spinner,
  Switch,
  Text,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ChevronDown16Regular, ChevronRight16Regular } from "@fluentui/react-icons";
import {
  DEFAULT_PRESETS,
  FACTORY_DEFAULT_ENGINEER_NAME,
  RESOURCE_STRATEGIES,
  RUNTIME_LABELS,
  effortLabel,
  fitFactoryResourceProfile,
  presetEligibility,
  type FactoryReadinessView,
  type FactoryResourceFitInput,
  type FactoryUpdateEngineerRequest,
  type ResourceProfile,
  type ResourceStrategy,
  type ResourceSummary,
  type RuntimeConnection,
} from "@orbit-web/contracts";
import { useMemo, useState } from "react";
import { officeHref, settingsHref } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useConnections } from "../connections/AiConnectionsSection";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import { factoryApi } from "./factoryApi";
import { ProblemBar, useAction, useOfficeStyles } from "./parts";
import { RadioCards, type RadioCard } from "./RadioCards";
import { ResourceFields, resourceProblems, storageProblem } from "./ResourceFields";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  surface: { width: "min(680px, 95vw)", maxWidth: "min(680px, 95vw)" },
  body: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  part: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  cards: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "8px" },
  num: { fontVariantNumeric: "tabular-nums" },
  own: { paddingTop: "8px", ...shorthands.borderTop("1px", "solid", tokens.colorNeutralStroke2) },
});

// ---- what a person settles ---------------------------------------------------------------------------------------------------

interface Draft {
  readonly name: string;
  readonly connectionId: string;
  readonly model: string;
  readonly effort: string | null;
  readonly webSearch: boolean;
  readonly strategy: ResourceStrategy;
  // (null: what fits this host.)
  readonly resources: ResourceProfile | null;
  readonly skipProbation: boolean;
}

type Model = RuntimeConnection["catalog"]["models"][number];
const effortOf = (m: Model | undefined, now: string | null): string | null => {
  const efforts = m?.efforts ?? [];
  if (now !== null && efforts.includes(now)) return now;
  return efforts.includes("medium") ? "medium" : (efforts[0] ?? null);
};
const onConnection = (c: RuntimeConnection | undefined): Pick<Draft, "connectionId" | "model" | "effort"> => {
  const model = c?.catalog.models.find((m) => m.id === c.catalog.recommended) ?? c?.catalog.models[0];
  return { connectionId: c?.id ?? "", model: model?.id ?? "", effort: effortOf(model, null) };
};

const firstOf = (r: FactoryReadinessView, usable: readonly RuntimeConnection[]): Draft => {
  const is: Draft = {
    name: r.employeeName ?? FACTORY_DEFAULT_ENGINEER_NAME,
    connectionId: r.connectionId ?? "",
    model: r.model ?? "",
    effort: r.effort,
    webSearch: r.webSearch ?? false,
    strategy: r.resourceStrategy,
    resources: r.employeeId === null ? null : (r.resources ?? null),
    skipProbation: true,
  };
  return r.employeeId === null ? { ...is, ...onConnection(usable.find((c) => c.isDefault) ?? usable[0]) } : is;
};

const LIMITS = ["cpuMillis", "memoryMiB", "deskStorageMiB", "scratchStorageMiB", "cacheStorageMiB", "pidsLimit", "timeoutMinutes"] as const;
const isSame = (a: ResourceProfile, b: ResourceProfile): boolean => LIMITS.every((k) => a[k] === b[k]);

// What was changed, and nothing else: the rest of its engineer stays as it is.
function changesOf(was: Draft, is: Draft, c: RuntimeConnection | undefined): FactoryUpdateEngineerRequest {
  const moved = c !== undefined && is.connectionId !== was.connectionId;
  return {
    ...(is.name.trim() === was.name ? {} : { name: is.name.trim() }),
    ...(moved ? { connectionId: c.id, runtime: c.runtime } : {}),
    ...(moved || is.model !== was.model ? { model: is.model } : {}),
    ...(moved || is.model !== was.model || is.effort !== was.effort ? { effort: is.effort } : {}),
    ...(is.webSearch === was.webSearch ? {} : { webSearch: is.webSearch }),
    ...(is.strategy === was.strategy ? {} : { resourceStrategy: is.strategy }),
    ...(is.resources === null || (was.resources !== null && isSame(is.resources, was.resources)) ? {} : { resources: is.resources }),
  };
}

// ---- its desk and its limits -------------------------------------------------------------------------------------------------

const LIGHTWEIGHT: ResourceProfile = (DEFAULT_PRESETS.find((p) => p.id === "lightweight") ?? DEFAULT_PRESETS[0])!.profile;
// What is chosen where the profile was made for this host and is no preset's.
const FITTED = "fitted";

// (What the model's own process takes of a run is taken off first.)
function roomFor(summary: ResourceSummary, c: RuntimeConnection | undefined, already: number): FactoryResourceFitInput {
  const { budget, capacity, storage } = summary;
  const own = summary.modelPlane.find((m) => m.runtime === c?.runtime);
  const left = (most: number, usable: number, taken: number): number => Math.max(0, Math.min(most, usable) - taken);
  return {
    perEmployee: budget.perEmployee,
    storageBudgetMiB: budget.storageMiB,
    committedStorageMiB: storage.committedMiB,
    alreadyCommittedMiB: already,
    ...(own === undefined ? {} : { cpuRoomMillis: left(budget.cpuMillis, capacity.usable.cpuMillis, own.cpuMillis), memoryRoomMiB: left(budget.memoryMiB, capacity.usable.memoryMiB, own.memoryMiB) }),
  };
}

const keeps = (p: ResourceProfile): number => p.deskStorageMiB + p.cacheStorageMiB;

// What a profile breaks here: the bounds of every one, the account's limits, and whether a run of it could ever start.
function wrongWith(p: ResourceProfile, summary: ResourceSummary, already: number, t: T): string[] {
  const storage = storageProblem(p, summary, already);
  const needs = Math.max(0, summary.storage.committedMiB - already) + keeps(p) + p.scratchStorageMiB;
  return [
    ...resourceProblems(p, summary.budget.perEmployee),
    ...(storage === null ? [] : [storage]),
    ...(storage === null && needs > summary.budget.storageMiB ? [t("factory.engineer.desk.tooMuch", { needs: sizeText(needs), all: sizeText(summary.budget.storageMiB) })] : []),
  ];
}

function Desk({ profile, summary, connection, already, wrong, onChange, onLeave }: { profile: ResourceProfile; summary: ResourceSummary | null; connection: RuntimeConnection | undefined; already: number; wrong: readonly string[]; onChange: (p: ResourceProfile) => void; onLeave: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [own, setOwn] = useState(false);
  const room = summary === null ? null : roomFor(summary, connection, already);
  const fit = room === null ? null : fitFactoryResourceProfile(room);
  // (One made for this host is offered beside the presets where it lies between them.)
  const fitted = fit !== null && fit.fits && !fit.isFullDeveloper && !fit.isLightweightOrSmaller ? fit.profile : null;
  const best = fit?.isFullDeveloper === true ? "developer" : fitted === null ? "lightweight" : FITTED;
  const presets = DEFAULT_PRESETS.map((preset) => ({ preset, ...(room === null ? { fits: true, reason: null, profile: preset.profile } : presetEligibility(preset.profile, room)) }));
  const sizes = (p: ResourceProfile): string => t("factory.engineer.desk.sizes", { cpu: cpuText(p.cpuMillis), memory: sizeText(p.memoryMiB), desk: sizeText(p.deskStorageMiB), scratch: sizeText(p.scratchStorageMiB), cache: sizeText(p.cacheStorageMiB) });
  const card = (value: string, name: string, about: string, p: ResourceProfile, closed = false): RadioCard<string> => ({
    value,
    closed,
    shows: (
      <>
        <span className={o.row}>
          <Text size={200} weight="semibold">
            {name}
          </Text>
          {(value === best || closed) && (
            <Badge size="small" appearance="tint" color={closed ? "subtle" : "success"}>
              {t(closed ? "factory.engineer.desk.tooLarge" : "factory.engineer.desk.recommended")}
            </Badge>
          )}
        </span>
        <Text size={200} className={s.num}>
          {sizes(p)}
        </Text>
        <Text size={200} className={closed ? undefined : o.muted}>
          {about}
        </Text>
      </>
    ),
  });
  const cards = [
    ...(fitted === null ? [] : [card(FITTED, t("factory.engineer.desk.fits"), t("factory.engineer.desk.fits.about"), fitted)]),
    ...presets.map((x) => card(x.preset.id, x.preset.name, x.reason ?? x.preset.description, x.profile, !x.fits)),
  ];
  const choose = (id: string): void => {
    const preset = presets.find((x) => x.preset.id === id);
    if (preset !== undefined) onChange({ ...preset.profile, presetId: id });
    else if (fitted !== null) onChange(fitted);
  };
  const free = summary === null ? null : Math.max(0, summary.budget.storageMiB - Math.max(0, summary.storage.committedMiB - already));
  return (
    <div className={s.part} role="group" aria-label={t("factory.engineer.desk")}>
      <div className={o.between}>
        <Text size={200} weight="semibold">
          {t("factory.engineer.desk")}
        </Text>
        <Button size="small" appearance="subtle" className={o.touch} aria-expanded={own} icon={own ? <ChevronDown16Regular /> : <ChevronRight16Regular />} onClick={() => setOwn(!own)}>
          {t(own ? "factory.engineer.desk.hide" : "factory.engineer.desk.own")}
        </Button>
      </div>
      {summary !== null && free !== null && (
        <Text size={200} className={mergeClasses(o.muted, s.num)}>
          {t("factory.engineer.desk.free", { free: sizeText(free), max: sizeText(summary.budget.perEmployee.deskStorageMiB) })}
        </Text>
      )}
      <RadioCards className={s.cards} label={t("factory.engineer.desk")} value={profile.presetId ?? (fitted !== null && isSame(profile, fitted) ? FITTED : null)} cards={cards} onChoose={choose} />
      {free !== null && wrong.length === 0 && (
        <Text size={200} className={mergeClasses(o.muted, s.num)}>
          {t("factory.engineer.desk.takes", { keeps: sizeText(keeps(profile)), scratch: sizeText(profile.scratchStorageMiB), left: sizeText(Math.max(0, free - keeps(profile) - profile.scratchStorageMiB)) })}
        </Text>
      )}
      {presets.some((x) => !x.fits) && wrong.length === 0 && (
        <Text size={200} className={o.muted}>
          {t("factory.engineer.desk.larger")}{" "}
          <Link inline href={officeHref("company", "resources")} onClick={onLeave}>
            {t("factory.engineer.desk.resources")}
          </Link>
        </Text>
      )}
      {wrong.length > 0 && (
        <MessageBar intent="error" layout="multiline">
          <MessageBarBody>{wrong.join(" ")}</MessageBarBody>
        </MessageBar>
      )}
      {own && (
        <div className={s.own}>
          <ResourceFields value={profile} onChange={onChange} presets={presets.filter((x) => x.fits).map((x) => ({ ...x.preset, profile: x.profile }))} summary={summary} runtime={connection?.runtime ?? null} committed={already} />
        </div>
      )}
    </div>
  );
}

// ---- the form ------------------------------------------------------------------------------------------------------------------

function Ai({ d, usable, onChange }: { d: Draft; usable: readonly RuntimeConnection[]; onChange: (change: Partial<Draft>) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const c = usable.find((x) => x.id === d.connectionId);
  const models = c?.catalog.models ?? [];
  const model = models.find((m) => m.id === d.model);
  return (
    <>
      <Field label={t("factory.engineer.connection")} hint={t(c === undefined ? "factory.engineer.connection.lost" : "factory.engineer.connection.hint")}>
        <Select value={d.connectionId} onChange={(_, x) => onChange(onConnection(usable.find((y) => y.id === x.value)))}>
          {c === undefined && <option value={d.connectionId}>{t("factory.engineer.connection.gone")}</option>}
          {usable.map((x) => (
            <option key={x.id} value={x.id}>
              {t(x.isDefault ? "factory.engineer.connection.default" : "factory.engineer.connection.is", { name: x.label, runtime: RUNTIME_LABELS[x.runtime] })}
            </option>
          ))}
        </Select>
      </Field>
      {c !== undefined && (
        <div className={o.formGrid}>
          <Field label={t("factory.engineer.model")}>
            <Select value={d.model} onChange={(_, x) => onChange({ model: x.value, effort: effortOf(models.find((m) => m.id === x.value), d.effort) })}>
              {model === undefined && <option value={d.model}>{t("factory.engineer.model.gone", { model: d.model })}</option>}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("factory.engineer.effort")}>
            {model === undefined || model.efforts.length === 0 ? (
              <Input value={t("factory.engineer.effort.none")} readOnly />
            ) : (
              <Select value={d.effort ?? ""} onChange={(_, x) => onChange({ effort: x.value === "" ? null : x.value })}>
                {(d.effort === null || !model.efforts.includes(d.effort)) && <option value={d.effort ?? ""}>{t("factory.engineer.effort.none")}</option>}
                {model.efforts.map((x) => (
                  <option key={x} value={x}>
                    {effortLabel(x)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      )}
    </>
  );
}

export interface FactorySetupDialogProps {
  open: boolean;
  readiness: FactoryReadinessView;
  onClose: () => void;
  // (Waited for before it closes: what opened it may be another button by then, and the keyboard comes back to that.)
  onSaved: () => Promise<void>;
  // It changed since the page read it: read again, with what was typed kept over what it is by now.
  onLatest: () => Promise<void>;
}

export function FactorySetupDialog({ open, readiness, onClose, onSaved, onLatest }: FactorySetupDialogProps) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const changing = readiness.employeeId !== null && readiness.employeeVersion !== null;
  const connections = useConnections();
  const summary = useResourceSummary().data;
  const { busy, problem, setProblem, run } = useAction();
  const [tried, setTried] = useState(false);
  // (What a person changed, and nothing else: the rest is whatever its engineer has.)
  const [typed, setTyped] = useState<Partial<Draft>>({});
  const usable = useMemo(() => (connections.data?.connections ?? []).filter((c) => c.auth === "connected" && c.uses.employee.ready && c.catalog.models.length > 0), [connections.data]);
  const first = firstOf(readiness, usable);
  const d: Draft = { ...first, ...typed };
  const set = (change: Partial<Draft>): void => setTyped((now) => ({ ...now, ...change }));

  const connection = usable.find((c) => c.id === d.connectionId);
  const already = changing && readiness.resources ? keeps(readiness.resources) : 0;
  const profile = d.resources ?? (summary === null ? LIGHTWEIGHT : fitFactoryResourceProfile(roomFor(summary, connection, already)).profile);
  // (What it has already is not asked again.)
  const kept = changing && first.resources !== null && isSame(profile, first.resources);
  const wrong = summary === null || kept ? [] : wrongWith(profile, summary, already, t);
  const nameless = d.name.trim() === "";
  const ready = !nameless && wrong.length === 0 && (changing || connection !== undefined);

  const send = (): Promise<FactoryReadinessView> => {
    if (changing) return factoryApi.updateEngineer(readiness.employeeVersion!, changesOf(first, d, connection));
    return factoryApi.setupEngineer({
      name: d.name.trim(),
      connectionId: connection!.id,
      runtime: connection!.runtime,
      model: d.model,
      effort: d.effort,
      webSearch: d.webSearch,
      resourceStrategy: d.strategy,
      ...(summary === null && d.resources === null ? {} : { resources: profile }),
      consentGranted: true,
      skipProbation: d.skipProbation,
    });
  };
  const save = async (): Promise<void> => {
    setTried(true);
    if (busy || !ready) return;
    if (changing && Object.keys(changesOf(first, d, connection)).length === 0) {
      onClose();
      return;
    }
    const saved = await run(async () => {
      await send();
      await onSaved();
    });
    if (saved) onClose();
  };

  const none = connections.data !== null && usable.length === 0;
  return (
    <Dialog open={open} onOpenChange={(_, x) => !x.open && !busy && onClose()}>
      <DialogSurface className={`${s.surface} orbit-touch`}>
        <DialogBody>
          <DialogTitle>{t(changing ? "factory.engineer.title.change" : "factory.engineer.title.new")}</DialogTitle>
          <DialogContent>
            <div className={s.body}>
              <Text size={200} className={o.muted}>
                {t(changing ? "factory.engineer.about.change" : "factory.engineer.about.new")}
              </Text>
              {connections.data === null && connections.error === null && <Spinner size="tiny" label={t("factory.engineer.connection.reading")} />}
              <ProblemBar problem={connections.error === null ? null : { text: t("factory.engineer.connection.unread", { error: connections.error }), stale: false }} />
              {none && (
                <MessageBar intent="warning" layout="multiline">
                  <MessageBarBody>
                    {t("factory.engineer.connection.none")}{" "}
                    <Link inline href={settingsHref("ai-connections")} onClick={onClose}>
                      {t("factory.card.connections")}
                    </Link>
                  </MessageBarBody>
                </MessageBar>
              )}
              {connections.data !== null && (changing || !none) && (
                <>
                  <Field label={t("factory.engineer.name")} validationMessage={tried && nameless ? t("factory.engineer.name.wrong") : undefined}>
                    <Input value={d.name} maxLength={80} onChange={(_, x) => set({ name: x.value })} />
                  </Field>
                  <Ai d={d} usable={usable} onChange={set} />
                  <Desk profile={profile} summary={summary} connection={connection} already={already} wrong={wrong} onChange={(resources) => set({ resources })} onLeave={onClose} />
                  <div className={s.part}>
                    <Label id="factory-engineer-takes" size="small" weight="semibold">
                      {t("factory.engineer.takes")}
                    </Label>
                    <RadioGroup aria-labelledby="factory-engineer-takes" value={d.strategy} onChange={(_, x) => set({ strategy: x.value as ResourceStrategy })}>
                      {[...RESOURCE_STRATEGIES].reverse().map((x) => (
                        <Radio
                          key={x}
                          value={x}
                          label={
                            <>
                              {t(`factory.strategy.${x}`)}
                              <br />
                              <Text size={200} className={o.muted}>
                                {t(`factory.strategy.about.${x}`, { cpu: cpuText(profile.cpuMillis), memory: sizeText(profile.memoryMiB) })}
                              </Text>
                            </>
                          }
                        />
                      ))}
                    </RadioGroup>
                  </div>
                  <Switch checked={d.webSearch} label={t("factory.engineer.webSearch")} onChange={(_, x) => set({ webSearch: x.checked })} />
                  {!changing && (
                    <>
                      <Switch checked={d.skipProbation} label={t("factory.engineer.probation")} onChange={(_, x) => set({ skipProbation: x.checked })} />
                      <Text size={200} className={o.muted}>
                        {t("factory.engineer.plugin")}
                      </Text>
                    </>
                  )}
                </>
              )}
              <ProblemBar problem={problem} onLoadLatest={() => void onLatest().then(() => setProblem(null))} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" className={o.touch} disabledFocusable={busy || (!changing && connection === undefined)} onClick={() => void save()}>
              {t(busy ? "factory.engineer.saving" : changing ? "factory.engineer.save" : "factory.engineer.setUp")}
            </Button>
            <Button className={o.touch} disabledFocusable={busy} onClick={onClose}>
              {t("factory.bindings.form.cancel")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
