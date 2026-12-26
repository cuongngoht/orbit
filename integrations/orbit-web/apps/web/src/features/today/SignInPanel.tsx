// A PERSON'S SIGN-IN AT A PROVIDER, FOLLOWED (0.9.0): the provider's own CLI prints a page and a one-time code, shown only
// in the browser that started it; the panel asks how it stands until it ends, and then has the page read again. A sign-in
// the server no longer knows (it restarted) is gone, and the page offers to begin another.
import { Button, Link, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Checkmark16Regular, Copy16Regular, Open16Regular } from "@fluentui/react-icons";
import type { TodayProvider, TodaySignInView } from "@orbit-web/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { flowActive } from "../../hooks/useLoginFlow";
import { useI18n } from "../../i18n";
import { ApiError } from "../../services/api";
import { today } from "./todayApi";
import { PROVIDER_NAME } from "./words";

const FOLLOW_MS = 1_500;

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0, outlineStyle: "none" },
  row: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center", minWidth: 0 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: "clamp(20px, 6vw, 28px)", letterSpacing: "3px", fontWeight: tokens.fontWeightSemibold },
  link: { overflowWrap: "anywhere" },
  muted: { color: tokens.colorNeutralForeground3 },
  waiting: { justifyContent: "flex-start" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const latest = (a: TodaySignInView | null, b: TodaySignInView | null): TodaySignInView | null => (a === null || (b !== null && b.flow.updatedAt > a.flow.updatedAt) ? b : a);

export interface FollowedSignIn {
  view: TodaySignInView | null;
  active: boolean;
  // The answer of a request that started or cancelled it.
  said: (v: TodaySignInView) => void;
}

// The sign-in as the list of connections said it, or as it was heard since; asked again while it runs.
export function useSignIn(provider: TodayProvider, listed: TodaySignInView | null, onEnded: () => void): FollowedSignIn {
  const [heard, setHeard] = useState<TodaySignInView | null>(null);
  const view = latest(listed, heard);
  const active = view !== null && flowActive(view.flow);
  const followed = useRef(false);
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });
  useEffect(() => {
    if (!active) {
      if (followed.current) ended.current();
      followed.current = false;
      return;
    }
    followed.current = true;
    const ask = (): void =>
      void today.signIn(provider).then(setHeard, (err: unknown) => {
        if (!(err instanceof ApiError) || err.status !== 404) return;
        setHeard(null);
        ended.current();
      });
    const timer = setInterval(ask, FOLLOW_MS);
    return () => clearInterval(timer);
  }, [active, provider]);
  return { view, active, said: setHeard };
}

function CopyCode({ code }: { code: string }) {
  const { t } = useI18n();
  const s = useStyles();
  const [copied, setCopied] = useState(false);
  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(code).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }, [code]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button size="small" className={s.touch} icon={copied ? <Checkmark16Regular /> : <Copy16Regular />} onClick={copy}>
      {t(copied ? "today.signIn.copied" : "today.signIn.copy")}
    </Button>
  );
}

// `focus`: the button that started it is gone from the page, so the panel that took its place holds the keyboard.
export function SignInPanel({ view, busy, focus, onCancel }: { view: TodaySignInView; busy: boolean; focus: boolean; onCancel: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) panel.current?.focus();
  }, [focus]);
  const provider = t(PROVIDER_NAME[view.provider]);
  const { flow } = view;
  const cancel = (
    <div>
      <Button size="small" className={s.touch} disabledFocusable={busy} onClick={onCancel}>
        {t(view.mine ? "today.signIn.cancel" : "today.signIn.cancelOther")}
      </Button>
    </div>
  );
  return (
    <section ref={panel} tabIndex={-1} className={s.root} aria-label={t("today.signIn.aria", { provider })} aria-live="polite">
      {!view.mine ? (
        <Text size={200}>{t("today.signIn.otherBrowser", { who: view.startedBy ?? t("today.signIn.somebody"), provider })}</Text>
      ) : flow.state === "awaiting_user" && flow.url !== null && flow.code !== null ? (
        <>
          <Text size={200} weight="semibold">
            {t("today.signIn.step1")}
          </Text>
          <div className={s.row}>
            <Link href={flow.url} target="_blank" rel="noopener noreferrer" className={s.link}>
              {flow.url}
            </Link>
            <Button size="small" appearance="primary" className={s.touch} icon={<Open16Regular />} as="a" href={flow.url} target="_blank" rel="noopener noreferrer">
              {t("today.signIn.open")}
            </Button>
          </div>
          <Text size={200} weight="semibold">
            {t("today.signIn.step2")}
          </Text>
          <div className={s.row}>
            <code className={s.code} aria-label={t("today.signIn.codeAria")}>
              {flow.code}
            </code>
            <CopyCode code={flow.code} />
          </div>
          <Text size={200} className={s.muted}>
            {t(view.provider === "github" ? "today.signIn.asWhomGithub" : "today.signIn.asWhomAzure")}
          </Text>
          <Spinner className={s.waiting} size="tiny" labelPosition="after" label={t("today.signIn.waiting", { provider })} />
        </>
      ) : (
        <Spinner className={s.waiting} size="tiny" labelPosition="after" label={t(flow.state === "verifying" ? "today.signIn.verifying" : "today.signIn.starting", { provider })} />
      )}
      {cancel}
    </section>
  );
}
