// WHAT THE SOFTWARE FACTORY'S PAGES ARE MADE OF (0.9.0, ADR 0067 F8). Its projects, databases, pipelines and capabilities are
// lists of things: each with its name, how it stands, what is true of it, and what may be done with it. (0.8.2 had three of
// them as tables wider than a phone, which nobody could scroll with a keyboard.) An act that ends something is asked again
// first, and what it does is said in full there.
import { Button, Label, Text, makeStyles, mergeClasses, shorthands, tokens, useId, type ButtonProps } from "@fluentui/react-components";
import { Add16Regular } from "@fluentui/react-icons";
import { useRef, useState, type ReactNode } from "react";
import type { Resource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { AskAgain } from "../today/AskAgain";
import { useGoesOn, useOpener } from "../today/keyboard";
import { ProblemBar, useAction, useOfficeStyles } from "./parts";

export const useThingStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  title: { outlineStyle: "none" },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "10px" },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  fields: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "10px 14px", alignItems: "start" },
  // A name, and under it what it is the name of or what is said of it.
  named: { display: "flex", flexDirection: "column", minWidth: 0 },
  acts: { display: "flex", gap: "8px", flexWrap: "wrap" },
  plain: { marginTop: 0, marginBottom: 0 },
  together: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
});

// ---- what is true of a thing -------------------------------------------------------------------------------------------------

export type Fact = readonly [what: string, is: ReactNode];

export function Facts({ facts }: { facts: readonly Fact[] }) {
  const o = useOfficeStyles();
  return (
    <dl className={o.dl}>
      {facts.map(([what, is]) => (
        <div key={what} style={{ display: "contents" }}>
          <dt className={o.dt}>{what}</dt>
          <dd className={o.dd}>{is}</dd>
        </div>
      ))}
    </dl>
  );
}

// `beside`: how it stands, or which of it this is.
export function Thing({ name, beside, children }: { name: string; beside: ReactNode; children: ReactNode }) {
  const o = useOfficeStyles();
  const s = useThingStyles();
  return (
    <li className={s.item} aria-label={name}>
      <div className={s.head}>
        <Text as="h4" size={300} weight="semibold" className={o.headingReset}>
          {name}
        </Text>
        {beside}
      </div>
      {children}
    </li>
  );
}

// Fields of a form that say something only together.
export function Together({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  const o = useOfficeStyles();
  const s = useThingStyles();
  const id = useId("together");
  return (
    <div className={s.together} role="group" aria-labelledby={id} aria-describedby={`${id}-about`}>
      <div className={s.named}>
        <Label id={id}>{title}</Label>
        <Text as="p" id={`${id}-about`} size={200} className={mergeClasses(o.muted, s.plain)}>
          {about}
        </Text>
      </div>
      <div className={s.fields}>{children}</div>
    </div>
  );
}

// ---- a list of them ----------------------------------------------------------------------------------------------------------

export interface Section {
  // Something was done with one of them: they are read again, and what was done is said.
  readonly did: (what: string) => Promise<void>;
  // The keyboard goes on from the list's title, where what had it is gone with what it did.
  readonly goesOn: () => void;
}

// `adding`: how a new one is made here (absent: they are not). `about` and `empty`: what they are, and what it means that there
// is none.
export function Things<X extends { readonly id: string }>({
  title,
  about,
  read,
  empty,
  adding,
  children,
}: {
  title: string;
  about: ReactNode;
  read: Resource<X[]>;
  empty: ReactNode;
  adding?: { label: string; form: (close: () => void, section: Section) => ReactNode };
  children: (x: X, section: Section) => ReactNode;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const opener = useOpener(open);
  const heading = useRef<HTMLHeadingElement>(null);
  const goesOn = useGoesOn(() => heading.current);
  const all = read.data;
  const section: Section = {
    did: async (what) => {
      await read.reload();
      setSaid(what);
    },
    goesOn,
  };
  return (
    <section className={s.root} aria-label={title}>
      <div className={s.head}>
        <Text as="h3" ref={heading} tabIndex={-1} size={300} weight="semibold" className={mergeClasses(o.headingReset, s.title)}>
          {title}
        </Text>
        {adding !== undefined && !open && (
          <Button
            ref={opener}
            size="small"
            icon={<Add16Regular />}
            className={o.touch}
            onClick={() => {
              setSaid(null);
              setOpen(true);
            }}
          >
            {adding.label}
          </Button>
        )}
      </div>
      <Text size={200} className={o.muted}>
        {about}
      </Text>
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={read.error === null ? null : { text: t("factory.unread", { error: read.error }), stale: false }} />
      {all === null && read.error === null && (
        <Text size={200} className={o.muted}>
          {t("office.shared.reading")}
        </Text>
      )}
      {adding !== undefined && open && <div className={s.item}>{adding.form(() => setOpen(false), section)}</div>}
      {all !== null && all.length === 0 && !open && (
        <Text size={200} className={o.muted}>
          {empty}
        </Text>
      )}
      {all !== null && all.length > 0 && (
        <ul className={s.list} aria-label={title}>
          {all.map((x) => children(x, section))}
        </ul>
      )}
    </section>
  );
}

// ---- an act that ends something ------------------------------------------------------------------------------------------------

// Pressed, it is asked again; done once they say so. The keyboard comes back to it where it is still there, and goes on
// (`goesOn`) where it is not. `children`: what else is asked with it.
export function AskedAct({
  label,
  name,
  title,
  what,
  go,
  work,
  goesOn,
  children,
  ...button
}: { label: string; name?: string; title: string; what: string; go: string; work: () => Promise<unknown>; goesOn?: () => void; children?: ReactNode } & Pick<ButtonProps, "appearance" | "icon">) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [asked, setAsked] = useState(false);
  const opener = useOpener(asked);
  const { busy, problem, setProblem, run } = useAction();
  const goOn = async (): Promise<void> => {
    if (!(await run(work))) return;
    setAsked(false);
    goesOn?.();
  };
  return (
    <>
      <Button
        {...button}
        ref={opener}
        size="small"
        className={o.touch}
        aria-label={name}
        onClick={() => {
          setProblem(null);
          setAsked(true);
        }}
      >
        {label}
      </Button>
      {asked && (
        <AskAgain title={title} what={what} go={go} keep={t("factory.pr.notNow")} busy={busy} problem={problem} onGo={() => void goOn()} onKeep={() => !busy && setAsked(false)}>
          {children}
        </AskAgain>
      )}
    </>
  );
}
