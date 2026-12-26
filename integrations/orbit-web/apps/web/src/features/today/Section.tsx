// One part of a page of Orbit Today (0.9.0): what it is called, how many things are in it, a line about it, and the things;
// and one thing that is known, by its name, in a list of them (<dl>).
import { Badge, Text } from "@fluentui/react-components";
import { useId, type ReactNode } from "react";
import { useOfficeStyles } from "../office/parts";

export function Section({ title, count, about, aside, children }: { title: string; count?: number; about?: string; aside?: ReactNode; children: ReactNode }) {
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section className={o.card} aria-labelledby={id}>
      <div className={o.stack}>
        <div className={o.between}>
          <span className={o.row}>
            <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
              {title}
            </Text>
            {count !== undefined && (
              <Badge appearance="tint" color="informative" style={{ borderRadius: "9999px" }}>
                {count}
              </Badge>
            )}
          </span>
          {aside}
        </div>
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

export function Fact({ name, children }: { name: string; children: ReactNode }) {
  const o = useOfficeStyles();
  return (
    <>
      <dt className={o.dt}>
        <Text size={200}>{name}</Text>
      </dt>
      <dd className={o.dd}>
        <Text size={300}>{children}</Text>
      </dd>
    </>
  );
}
