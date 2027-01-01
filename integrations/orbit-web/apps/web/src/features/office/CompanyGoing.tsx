// A COMPANY BEING DELETED (0.9.1, ADR 0068), said the same wherever it was: what is being done now, what is done and still
// to do, and what it waits for. In the office it stands in place of the company's pages; in Settings, where it was asked
// for. It goes on by itself, and nothing here stops it.
import { MessageBar, MessageBarBody, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Filled, Circle16Regular, Warning16Regular } from "@fluentui/react-icons";
import { COMPANY_DELETION_STEPS, type CompanyDeletion, type CompanyDeletionStep } from "@orbit-web/contracts";
import { useEffect, useRef, type RefObject } from "react";
import { useI18n, type MessageKey } from "../../i18n";
import { useCompanyDeletion } from "./api";
import { Callout, useOfficeStyles } from "./parts";

const STEP_KEYS: Record<CompanyDeletionStep, MessageKey> = {
  stopping: "office.deletion.step.stopping",
  volumes: "office.deletion.step.volumes",
  files: "office.deletion.step.files",
  records: "office.deletion.step.records",
};

const useStyles = makeStyles({
  held: { ":focus-visible": { outlineStyle: "none" } },
  steps: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "8px" },
  step: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 },
  mark: { width: "20px", display: "inline-flex", justifyContent: "center", flexShrink: 0 },
  done: { color: tokens.colorPaletteGreenForeground1 },
  srOnly: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" },
});

function Mark({ at }: { at: "done" | "now" | "next" }) {
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <span className={mergeClasses(s.mark, at === "done" && s.done, at === "next" && o.muted)} aria-hidden>
      {at === "done" ? <CheckmarkCircle16Filled /> : at === "now" ? <Spinner size="extra-tiny" /> : <Circle16Regular />}
    </span>
  );
}

// What takes the place of what the keyboard was at holds it (`when`), unless it went somewhere else meanwhile: a person
// would have to begin again from the top of the page.
export function useHoldsKeyboard<T extends HTMLElement>(when: boolean): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (when && (document.activeElement === null || document.activeElement === document.body)) ref.current?.focus({ preventScroll: true });
  }, [when]);
  return ref;
}

// `focus`: what asked for it is gone from the page.
export function CompanyGoing({ name, deletion, focus = false }: { name: string; deletion: CompanyDeletion; focus?: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const panel = useHoldsKeyboard<HTMLElement>(focus);
  const now = COMPANY_DELETION_STEPS.indexOf(deletion.step);
  const title = t("office.deletion.title", { name });
  return (
    <section ref={panel} tabIndex={-1} className={mergeClasses(o.heroCard, s.held)} aria-label={title}>
      <div className={o.stack}>
        <Text as="h2" weight="semibold" size={400} className={mergeClasses(o.headingReset, o.wrap)}>
          {title}
        </Text>
        <Text size={200} className={o.muted}>
          {t("office.deletion.body")}
        </Text>
      </div>
      <ol className={s.steps} aria-label={t("office.deletion.stepsAria")}>
        {COMPANY_DELETION_STEPS.map((step, i) => {
          const at = i < now ? "done" : i === now ? "now" : "next";
          return (
            <li key={step} className={s.step} aria-current={at === "now" ? "step" : undefined}>
              <Mark at={at} />
              <Text size={300} weight={at === "now" ? "semibold" : "regular"} className={at === "next" ? o.muted : undefined}>
                {t(STEP_KEYS[step])}
                <span className={s.srOnly}>{`: ${t(`office.deletion.state.${at}`)}`}</span>
              </Text>
            </li>
          );
        })}
      </ol>
      {deletion.waiting !== null && (
        <Callout tone="warn" role="status" icon={<Warning16Regular />}>
          {t("office.deletion.waiting", { reason: deletion.waiting })}
        </Callout>
      )}
    </section>
  );
}

// In place of the office's pages while it goes on.
export function CompanyGoingPage() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useCompanyDeletion();
  const view = read.data;
  return (
    <div className={o.page}>
      {view !== null && view.company !== null && view.deletion !== null ? (
        <CompanyGoing name={view.company.name} deletion={view.deletion} />
      ) : view === null && read.error !== null ? (
        <MessageBar intent="error">
          <MessageBarBody>{read.error}</MessageBarBody>
        </MessageBar>
      ) : (
        <Spinner size="tiny" label={t("office.deletion.reading")} />
      )}
    </div>
  );
}
