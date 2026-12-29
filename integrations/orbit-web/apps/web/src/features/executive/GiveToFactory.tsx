// WORK FOR THE SOFTWARE FACTORY, FROM THE CEO'S CHAT (ADR 0065 §19): the one way a conversation leads there -- a requirement
// its owner accepts, and then gives to the Factory in a press of its own. Offered where the Factory is on; where nobody could
// say whether it is, it is offered too, and the dialog says that.
import { Button } from "@fluentui/react-components";
import { useMemo, useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { factoryApi } from "../office/factoryApi";
import { useOpener } from "../today/keyboard";
import type { ExecutiveView } from "./executiveReducer";
import { FactoryTransferDialog } from "./FactoryTransferDialog";
import { transferDraftOf } from "./transfer-draft";

const NOTHING_SAID = { links: [], messages: [] };

// `said`: the conversation it comes from (absent: from none, so nothing is filled in).
export function GiveToFactory({ said, busy }: { said?: { id: string; view: ExecutiveView }; busy: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const opener = useOpener(open);
  const readiness = useResource((signal) => factoryApi.readiness(signal), []);
  const view = said?.view;
  const draft = useMemo(() => transferDraftOf(view ?? NOTHING_SAID), [view]);
  const offered = readiness.data === null ? readiness.error !== null : readiness.data.status !== "UNPROVISIONED";
  if (!offered) return null;
  const first = draft.recordTitles[0];
  return (
    <div>
      <Button ref={opener} size="small" appearance="outline" disabledFocusable={busy} onClick={() => setOpen(true)}>
        {t("factory.transfer.button")}
      </Button>
      {open && (
        <FactoryTransferDialog
          open
          onClose={() => setOpen(false)}
          conversationId={said?.id ?? null}
          initialObjective={draft.objective ?? (first === undefined ? "" : t("factory.transfer.objective.record", { title: first }))}
          initialCriteria={draft.criteria}
          sourceMissionIds={draft.missionIds}
          sourceRecordIds={draft.recordIds}
          sourceRecordTitles={draft.recordTitles}
          onTransferred={(made) => {
            window.location.hash = officeHref("mission", made.missionId);
          }}
        />
      )}
    </div>
  );
}
