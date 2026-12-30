// THE ORBIT PLUGIN THE FACTORY'S ENGINEER WORKS WITH, AND THE OWNER'S WORD ON IT (0.9.0): the one place it is let in and taken
// away. In 0.8.2 the form that changes the engineer settled it too, without a word: saving a new model there gave back what
// the owner had taken away here.
import { Badge, Button, Text, mergeClasses, type BadgeProps } from "@fluentui/react-components";
import type { FactoryEngineStatusView } from "@orbit-web/contracts";
import { useRef, useState } from "react";
import type { Resource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { useGoesOn } from "../today/keyboard";
import { factoryApi } from "./factoryApi";
import { AskedAct, useThingStyles } from "./FactoryParts";
import { ProblemBar, short, useAction, useOfficeStyles } from "./parts";

export type PluginStanding = "missing" | "broken" | "automatic" | "allowed" | "taken" | "moved" | "asks";
const COLOR: Readonly<Record<PluginStanding, BadgeProps["color"]>> = { missing: "warning", broken: "danger", automatic: "success", allowed: "success", taken: "danger", moved: "warning", asks: "warning" };

// `moved`: the owner let another version in than the one that is here now.
export function pluginStanding(e: FactoryEngineStatusView): PluginStanding {
  if (!e.installed || e.digest === null) return "missing";
  if (!e.manifestValid || !e.hooksExcluded) return "broken";
  if (e.consent.matchesInstalled) return e.consent.autoApproved === true ? "automatic" : "allowed";
  if (!e.consent.approved && e.consent.decidedBy !== null) return "taken";
  return e.consent.approvedDigest === null ? "asks" : "moved";
}

export function FactoryPlugin({ read }: { read: Resource<FactoryEngineStatusView> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const [said, setSaid] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const goesOn = useGoesOn(() => heading.current);
  const e = read.data;
  const is = e === null ? null : pluginStanding(e);
  const has = is === "automatic" || is === "allowed";
  const settle = async (approved: boolean): Promise<void> => {
    if (e === null || e.digest === null) return;
    read.set(await factoryApi.setEngineConsent({ digest: e.digest, approved, reason: "" }));
    setSaid(t(approved ? "factory.plugin.said.allowed" : "factory.plugin.said.taken"));
  };
  const allow = async (): Promise<void> => {
    if (await run(() => settle(true))) goesOn();
  };
  return (
    <section className={s.root} aria-label={t("factory.plugin.title")}>
      <div className={s.head}>
        <Text as="h3" ref={heading} tabIndex={-1} size={300} weight="semibold" className={mergeClasses(o.headingReset, s.title)}>
          {t("factory.plugin.title")}
        </Text>
        {is !== null && (
          <Badge size="small" appearance="tint" color={COLOR[is]}>
            {t(`factory.plugin.state.${is}`)}
          </Badge>
        )}
      </div>
      <Text size={200} className={o.muted}>
        {t("factory.plugin.about")}
      </Text>
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={read.error === null ? null : { text: t("factory.unread", { error: read.error }), stale: false }} />
      <ProblemBar problem={problem} />
      {is === "broken" && (
        <Text size={200} className={o.danger}>
          {t("factory.plugin.broken", { why: e?.manifestError ?? t("factory.plugin.hooks") })}
        </Text>
      )}
      {e !== null && is !== "missing" && (
        <Text size={200}>
          {t("factory.plugin.has", { version: e.version ?? "—", skills: e.skills?.length ?? 0, agents: e.agents?.length ?? 0, commands: e.cliScripts?.length ?? 0 })} <span className={o.mono}>{short(e.digest)}</span>
        </Text>
      )}
      <div className={s.acts}>
        {has && (
          <AskedAct label={t("factory.plugin.take")} title={t("factory.plugin.take.title")} what={t("factory.plugin.take.what")} go={t("factory.plugin.take.go")} goesOn={goesOn} work={() => settle(false)} />
        )}
        {(is === "taken" || is === "moved" || is === "asks") && (
          <Button size="small" appearance="primary" className={o.touch} disabledFocusable={busy} onClick={() => void allow()}>
            {t("factory.plugin.allow")}
          </Button>
        )}
      </div>
    </section>
  );
}
