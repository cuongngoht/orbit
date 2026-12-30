// ONE OF SEVERAL, EACH WITH MORE TO SAY THAN A LABEL (0.9.0): cards that work as radio buttons do -- one stop for the Tab key,
// and the arrow keys choose. In 0.8.2 each card was a stop of its own that no arrow moved.
import { makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

const useStyles = makeStyles({
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "4px",
    textAlign: "left",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    minHeight: "44px",
    minWidth: 0,
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: "var(--orbit-card-bg)",
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "2px" },
  },
  on: { ...shorthands.borderColor(tokens.colorBrandStroke1), backgroundColor: tokens.colorSubtleBackgroundSelected },
  closed: { cursor: "not-allowed", backgroundColor: tokens.colorNeutralBackground3 },
});

export interface RadioCard<V extends string> {
  readonly value: V;
  // One that cannot be chosen says why in what it shows.
  readonly closed?: boolean;
  readonly shows: ReactNode;
}

const STEP: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

export function RadioCards<V extends string>({ label, value, cards, onChoose, className }: { label: string; value: V | null; cards: readonly RadioCard<V>[]; onChoose: (value: V) => void; className?: string }) {
  const s = useStyles();
  const buttons = useRef(new Map<V, HTMLButtonElement>());
  const open = cards.filter((c) => c.closed !== true).map((c) => c.value);
  const stop = value !== null && open.includes(value) ? value : open[0];
  const move = (e: KeyboardEvent, from: V): void => {
    const by = STEP[e.key];
    const next = by === undefined ? undefined : open[(open.indexOf(from) + by + open.length) % open.length];
    if (next === undefined) return;
    e.preventDefault();
    onChoose(next);
    buttons.current.get(next)?.focus();
  };
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {cards.map((c) => (
        <button
          key={c.value}
          ref={(button) => {
            if (button === null) buttons.current.delete(c.value);
            else buttons.current.set(c.value, button);
          }}
          type="button"
          role="radio"
          aria-checked={c.value === value}
          tabIndex={c.value === stop ? 0 : -1}
          disabled={c.closed === true}
          className={mergeClasses(s.card, c.value === value && s.on, c.closed === true && s.closed)}
          onClick={() => onChoose(c.value)}
          onKeyDown={(e) => move(e, c.value)}
        >
          {c.shows}
        </button>
      ))}
    </div>
  );
}
