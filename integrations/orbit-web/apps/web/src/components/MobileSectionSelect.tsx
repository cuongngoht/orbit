// Compact native-friendly section picker for mobile viewports (< 640px), replacing wide multi-tab horizontal bars
// that otherwise clip or create stacked scroll strips on phones.
import { Select, makeStyles } from "@fluentui/react-components";

export interface SectionOption<T extends string> {
  value: T;
  label: string;
}

const useStyles = makeStyles({
  wrap: {
    width: "100%",
    minWidth: 0,
  },
  select: {
    width: "100%",
    "& select": {
      minHeight: "40px",
    },
  },
});

export function MobileSectionSelect<T extends string>({
  value,
  options,
  ariaLabel,
  onChange,
}: {
  value: T;
  options: readonly SectionOption<T>[];
  ariaLabel: string;
  onChange: (next: T) => void;
}) {
  const s = useStyles();
  return (
    <div className={s.wrap}>
      <Select
        className={s.select}
        aria-label={ariaLabel}
        value={value}
        onChange={(_, data) => onChange(data.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
