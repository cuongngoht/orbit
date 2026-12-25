// Renders a customer-friendly explanation for known infrastructure errors, keeping the exact raw error string inside
// an expandable "Technical details" block so admins/engineers never lose diagnostic context.
import { Text, tokens } from "@fluentui/react-components";
import { humanSystemError } from "../features/governance/humanize";

export function FriendlyErrorText({ raw, prefix }: { raw: string; prefix?: string }) {
  const friendly = humanSystemError(raw);
  if (friendly === null) {
    return (
      <Text size={200} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {prefix ? `${prefix}${raw}` : raw}
      </Text>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 }}>
      <Text size={200} weight="semibold" style={{ overflowWrap: "anywhere" }}>
        {friendly.summary}
      </Text>
      {friendly.action && (
        <Text size={200} style={{ overflowWrap: "anywhere" }}>
          {friendly.action}
        </Text>
      )}
      <details style={{ fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 }}>
        <summary style={{ cursor: "pointer", userSelect: "none" }}>Technical details</summary>
        <code style={{ display: "block", marginTop: "4px", fontFamily: tokens.fontFamilyMonospace, overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {friendly.technical}
        </code>
      </details>
    </div>
  );
}
