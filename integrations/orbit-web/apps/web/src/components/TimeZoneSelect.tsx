// An IANA time zone, chosen from the ones this browser knows (the API checks the name again). The browser's own zone is
// what a new account starts from.
import { Select, type SelectProps } from "@fluentui/react-components";
import { memo, useMemo } from "react";

// Zones a browser still calls by the name IANA gave up (its names are CLDR's), and what they are called now: a person looks
// for the name they know, and is told it. The API accepts both.
const RENAMED: ReadonlyMap<string, string> = new Map([
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["America/Godthab", "America/Nuuk"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["Pacific/Truk", "Pacific/Chuuk"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
]);

const accepted = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

// The name a zone has now, where this browser knows it by that.
const nowCalled = (zone: string): string => {
  const now = RENAMED.get(zone);
  return now !== undefined && accepted(now) ? now : zone;
};

export const browserTimeZone = (): string => {
  try {
    return nowCalled(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  } catch {
    return "UTC";
  }
};

// Each zone once, by the name it has now; the one that is chosen is there however it was written down.
function zones(including: string): string[] {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const all = new Set([...known.map(nowCalled), ...[...RENAMED.values()].filter(accepted), "UTC", including]);
  return [...all].filter((z) => z.length > 0).sort((a, b) => a.localeCompare(b));
}

const ZONE_LABELS = new Map<string, string>();

const zoneLabel = (zone: string): string => {
  const cached = ZONE_LABELS.get(zone);
  if (cached !== undefined) return cached;
  let label = zone;
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName")?.value;
    if (part) label = `${zone} (${part})`;
  } catch {
    // Keep raw zone identifier when Intl lacks shortOffset support.
  }
  ZONE_LABELS.set(zone, label);
  return label;
};

export const TimeZoneSelect = memo(function TimeZoneSelect({ value, onChange, ...rest }: { value: string; onChange: (zone: string) => void } & Omit<SelectProps, "value" | "onChange">) {
  const options = useMemo(
    () =>
      zones(value).map((z) => (
        <option key={z} value={z}>
          {zoneLabel(z)}
        </option>
      )),
    [value],
  );
  return (
    <Select {...rest} value={value} onChange={(_, d) => onChange(d.value)}>
      {options}
    </Select>
  );
});
