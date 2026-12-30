// WHAT A PERSON ASKED THAT ENDS SOMETHING (0.9.0): said in full, and done only once they say so again.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text, makeStyles } from "@fluentui/react-components";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import { ProblemBar, type Problem } from "../office/parts";

const useStyles = makeStyles({ content: { display: "flex", flexDirection: "column", gap: "12px" } });

// `keep`: what leaving it as it is is called, where "Keep it" says something else.
export function AskAgain({ title, what, go, keep, busy, problem, onGo, onKeep, children }: { title: string; what: string; go: string; keep?: string; busy: boolean; problem: Problem | null; onGo: () => void; onKeep: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onKeep()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={s.content}>
            <Text>{what}</Text>
            {children}
            <ProblemBar problem={problem} />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabledFocusable={busy} onClick={onGo}>
              {go}
            </Button>
            <Button disabledFocusable={busy} onClick={onKeep}>
              {keep ?? t("today.connections.keep")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
