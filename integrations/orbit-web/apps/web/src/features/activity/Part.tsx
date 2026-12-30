// One part of Settings › Activity (0.9.0): a heading the keyboard can be put on, what is under it, and a region by its name.
import { Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { useId, type ReactNode } from "react";
import { useOfficeStyles } from "../office/parts";

const useStyles = makeStyles({
  part: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  head: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  heading: { ":focus-visible": { outlineStyle: "solid", outlineWidth: "2px", outlineColor: tokens.colorStrokeFocus2 } },
});

export function Part({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section className={s.part} aria-labelledby={id}>
      <div className={s.head}>
        <Text as="h3" id={id} size={400} weight="semibold" className={mergeClasses(o.headingReset, s.heading)} tabIndex={-1}>
          {title}
        </Text>
        {about !== undefined && (
          <Text size={200} className={o.muted}>
            {about}
          </Text>
        )}
      </div>
      {children}
    </section>
  );
}
