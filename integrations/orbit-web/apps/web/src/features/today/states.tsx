// A page of Orbit Today that cannot be shown (0.9.0): not yet, not now, or not to this account.
import { Button, MessageBar, MessageBarActions, MessageBarBody, Spinner } from "@fluentui/react-components";
import { LockClosed20Regular } from "@fluentui/react-icons";
import type { ReactNode } from "react";
import { hrefOf } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { EmptyState } from "../office/parts";

// The account's own rules say no: that is said, with where they are changed.
export function Denied({ why }: { why: string }) {
  const { t } = useI18n();
  const policy = hrefOf({ view: { view: "governance", page: "policy", item: null }, settings: null });
  return (
    <EmptyState
      icon={<LockClosed20Regular />}
      tone="warning"
      title={t("today.page.deniedTitle")}
      body={why}
      action={
        <Button as="a" href={policy}>
          {t("today.page.deniedOpen")}
        </Button>
      }
    />
  );
}

export function NotYet({ error, reading, onAgain }: { error: string | null; reading: string; onAgain: () => void }): ReactNode {
  const { t } = useI18n();
  if (error === null) return <Spinner label={reading} />;
  return (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>{error}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={onAgain}>
          {t("today.page.tryAgain")}
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}
