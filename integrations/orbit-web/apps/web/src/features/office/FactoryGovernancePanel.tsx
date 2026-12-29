// THE SOFTWARE FACTORY UNDER COMPANY SETTINGS → INTEGRATIONS (ADR 0065 §19.5): off, what it is and how it is turned on; on,
// what its work may use -- its projects, the databases, the pipelines, what it was taught, and the plugin of its engineer.
//
// (0.9.0) Each of these is a part of its own, in a file of its own. A part that could not be read says so and shows no
// number: in 0.8.2 it looked like one that has nothing.
import { Badge, Button, Link, Spinner, Tab, TabList, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import type { CapabilityRecordView, CompanyAccess, DatabaseConnectionView, FactoryEngineStatusView, FactoryPipelineView, FactoryReadinessView, ProjectBindingView } from "@orbit-web/contracts";
import { useRef, useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { useGoesOn } from "../today/keyboard";
import { office } from "./api";
import { TurnOffFactory } from "./FactoryActs";
import { factoryApi } from "./factoryApi";
import { FactoryBindings } from "./FactoryBindings";
import { FactoryCapabilities } from "./FactoryCapabilities";
import { FactoryDatabases } from "./FactoryDatabases";
import { FactoryPipelines } from "./FactoryPipelines";
import { FactoryPlugin } from "./FactoryPlugin";
import { Callout, ProblemBar, useAction, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  part: {
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  title: { outlineStyle: "none" },
});

const PARTS = ["all", "bindings", "databases", "pipelines", "capabilities", "plugin"] as const;
type Part = (typeof PARTS)[number];

function Parts({ at }: { at: FactoryReadinessView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [part, setPart] = useState<Part>("all");
  const bindings = useResource<ProjectBindingView[]>((signal) => factoryApi.bindings(signal), []);
  const databases = useResource<DatabaseConnectionView[]>((signal) => factoryApi.databases(signal), []);
  const pipelines = useResource<FactoryPipelineView[]>((signal) => factoryApi.pipelines(signal), []);
  const capabilities = useResource<CapabilityRecordView[]>((signal) => factoryApi.capabilities(signal), []);
  const plugin = useResource<FactoryEngineStatusView>((signal) => factoryApi.engine(signal), []);
  const company = useResource<CompanyAccess>((signal) => office.companyAccess(signal), []);
  const counts: Partial<Record<Part, number | undefined>> = { bindings: bindings.data?.length, databases: databases.data?.length, pipelines: pipelines.data?.length, capabilities: capabilities.data?.length };
  const nameOf = (x: Part): string => {
    const n = counts[x];
    return n === undefined ? t(`factory.hub.tab.${x}`) : t("factory.hub.tab.count", { name: t(`factory.hub.tab.${x}`), n });
  };
  const shows = (x: Part): boolean => part === "all" || part === x;
  return (
    <>
      {at.status === "SETUP_REQUIRED" && (
        <Callout tone="info">
          <Text size={200}>
            {t("factory.hub.noEngineer")}{" "}
            <Link inline href={officeHref("overview")}>
              {t("factory.hub.overview")}
            </Link>
          </Text>
        </Callout>
      )}
      <div className={`${o.tabStrip} orbit-hscroll`}>
        <TabList size="small" selectedValue={part} onTabSelect={(_, d) => setPart(d.value as Part)} aria-label={t("factory.hub.tabs")}>
          {PARTS.map((x) => (
            <Tab key={x} value={x}>
              {nameOf(x)}
            </Tab>
          ))}
        </TabList>
      </div>
      {shows("bindings") && (
        <div className={s.part}>
          <FactoryBindings
            bindings={bindings}
            registered={company.data?.repositories.filter((r) => r.archivedAt === null) ?? null}
            databases={databases.data}
            installationLets={plugin.data?.defaults?.automaticPullRequests ?? null}
          />
        </div>
      )}
      {shows("databases") && (
        <div className={s.part}>
          <FactoryDatabases read={databases} />
        </div>
      )}
      {shows("pipelines") && (
        <div className={s.part}>
          <FactoryPipelines read={pipelines} undeployed={at.closedTargets.filter((c) => c.by === "installation").map((c) => c.target)} />
        </div>
      )}
      {shows("capabilities") && (
        <div className={s.part}>
          <FactoryCapabilities read={capabilities} databases={databases.data ?? []} projects={bindings.data ?? []} />
        </div>
      )}
      {shows("plugin") && (
        <div className={s.part}>
          <FactoryPlugin read={plugin} />
        </div>
      )}
    </>
  );
}

export function FactoryGovernancePanel() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const readiness = useResource<FactoryReadinessView>((signal) => factoryApi.readiness(signal), []);
  const { busy, problem, run } = useAction();
  const [said, setSaid] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const goesOn = useGoesOn(() => heading.current);
  const at = readiness.data;
  const off = at?.status === "UNPROVISIONED";
  const turnOn = async (): Promise<void> => {
    const done = await run(async () => {
      await factoryApi.provision();
      await readiness.reload();
      setSaid(t("factory.hub.turnedOn"));
    });
    if (done) goesOn();
  };
  return (
    <section className={o.card} aria-label={t("factory.hub.title")}>
      <div className={o.between}>
        <div className={o.row}>
          <Text as="h2" ref={heading} tabIndex={-1} size={400} weight="semibold" className={mergeClasses(o.headingReset, s.title)}>
            {t("factory.hub.title")}
          </Text>
          {off && (
            <Badge size="small" appearance="tint" color="subtle">
              {t("factory.hub.off")}
            </Badge>
          )}
        </div>
        {off && (
          <Button size="small" appearance="primary" className={o.touch} disabledFocusable={busy} onClick={() => void turnOn()}>
            {t("factory.hub.turnOn")}
          </Button>
        )}
        {at !== null && !off && (
          <TurnOffFactory
            goesOn={goesOn}
            onDone={async () => {
              await readiness.reload();
              setSaid(t("factory.hub.turnedOff"));
            }}
          />
        )}
      </div>
      <Text size={200} className={o.muted}>
        {t(off ? "factory.off.about" : "factory.hub.about")}
      </Text>
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={readiness.error === null ? null : { text: t("factory.hub.unread", { error: readiness.error }), stale: false }} />
      <ProblemBar problem={problem} />
      {at === null && readiness.error === null && <Spinner size="tiny" label={t("office.shared.reading")} />}
      {at !== null && !off && <Parts at={at} />}
    </section>
  );
}
