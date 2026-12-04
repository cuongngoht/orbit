// (0.8.2) THE DELIVERY A `delivery.send` APPROVAL WOULD LET GO, read from the delivery itself -- and read again whenever
// it moves, so the card that stays open once it is approved says where it stands now. While the approval covers it,
// it is shown exactly as Orbit Web would send it: the accepted result it carries, the destination at the revision the
// approval binds, whom it goes to, and the very body or mail, whose digest the fingerprint binds. An approval no longer
// covers its delivery once the delivery is under another (it was sent again, and what it sends decided anew) or sends
// something else than the approval binds: the card then says so and shows nothing the delivery sends now -- that is not
// this approval's to let go, and approving it sends nothing. Approving lets Orbit Web send it once: a webhook's 2xx answer
// is its receiver's receipt; a mail its mailbox's provider took is said taken, which says nothing of whether it reached
// anyone.
import { Link, MessageBar, MessageBarBody, Text, makeStyles } from "@fluentui/react-components";
import type { ApprovalView, DeliveryDetail, DeliveryView } from "@orbit-web/contracts";
import { useState } from "react";
import { hrefOf, officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { office, useOfficeRead } from "../office/api";
import { Digest, StateBadge } from "../office/AutomationParts";
import { SentContent } from "../office/DeliveryCard";
import { DELIVERY_STATE_KEYS, DELIVERY_STATE_TONES, DESTINATION_KIND_KEYS } from "../office/deliveryWords";
import { useParts } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  line: { overflowWrap: "anywhere" },
});

// How the approval stands to the delivery as it is now:
//   covers       the delivery is under this approval and sends what it binds
//   elsewhere    the delivery is under another approval, or none (it was sent again: what it sends was decided anew)
//   differs      under this approval, but what it sends or where is not what the approval binds
//   waitsNoMore  this approval still waits, the delivery no longer does (a person called it off): approving sends nothing
export type Cover = "covers" | "elsewhere" | "differs" | "waitsNoMore";

export function coverOf(approval: Pick<ApprovalView, "id" | "state" | "params">, d: DeliveryView): Cover {
  const p = approval.params;
  if (d.approvalId !== approval.id) return "elsewhere";
  const bound = (d.destination?.id ?? null) === (p.destination ?? null) && (d.destination?.revision ?? null) === (p.destinationRevision ?? null) && d.payloadDigest === (p.payloadDigest ?? null);
  if (!bound) return "differs";
  return approval.state === "pending" && d.state !== "AWAITING_APPROVAL" ? "waitsNoMore" : "covers";
}

const NOT_COVERED: Record<Exclude<Cover, "covers">, { pending: MessageKey; decided: MessageKey }> = {
  elsewhere: { pending: "governance.approval.delivery.elsewhere", decided: "governance.approval.delivery.elsewhereDecided" },
  differs: { pending: "governance.approval.delivery.differs", decided: "governance.approval.delivery.differsDecided" },
  waitsNoMore: { pending: "governance.approval.delivery.waitsNoMore", decided: "governance.approval.delivery.waitsNoMore" },
};

const approvalHref = (approvalId: string): string => hrefOf({ view: { view: "governance", page: "approvals", item: approvalId }, settings: null });

export function DeliverySendDetail({ approval }: { approval: Pick<ApprovalView, "id" | "state" | "params"> }) {
  const { t } = useI18n();
  const s = useParts();
  const deliveryId = String(approval.params.deliveryId);
  // Every move of a delivery says which mission's it is: once that is known, the card reads it again only when that
  // mission's deliveries move, not whenever any delivery of the account does (a page of these cards would read them all).
  const [missionId, setMissionId] = useState<string | null>(null);
  const read = useOfficeRead<DeliveryDetail>((signal) => office.delivery(deliveryId, signal), [deliveryId], missionId === null ? ["automation"] : [], missionId);
  const known = read.data?.delivery.missionId ?? null;
  if (known !== null && known !== missionId) setMissionId(known);
  if (read.data === null)
    return (
      <Text size={200} className={s.muted}>
        {read.error !== null ? t("governance.approval.delivery.unreadable", { error: read.error }) : t("governance.approval.delivery.reading")}
      </Text>
    );
  return <DeliveryShown x={read.data} cover={coverOf(approval, read.data.delivery)} pending={approval.state === "pending"} />;
}

function DeliveryShown({ x, cover, pending }: { x: DeliveryDetail; cover: Cover; pending: boolean }) {
  const { t } = useI18n();
  const s = useParts();
  const c = useStyles();
  const d = x.delivery;
  // What the delivery sends now is shown only while it is what this approval binds.
  const sends = cover === "covers" || cover === "waitsNoMore";
  const state = t(DELIVERY_STATE_KEYS[d.state]);
  return (
    <section className={c.root} aria-label={t("governance.approval.delivery.aria")}>
      <div className={c.head}>
        <Text weight="semibold" className={c.line}>
          {t("governance.approval.delivery.what")} <Link href={officeHref("mission", d.missionId)}>{d.missionTitle}</Link>
        </Text>
        <StateBadge tone={DELIVERY_STATE_TONES[d.state]}>{state}</StateBadge>
      </div>
      {cover !== "covers" && (
        <MessageBar intent="warning">
          <MessageBarBody>
            <Text size={200}>{t(NOT_COVERED[cover][pending ? "pending" : "decided"], { state: state.toLowerCase() })}</Text>
            {cover === "elsewhere" && d.approvalId !== null && (
              <>
                {" "}
                <Link href={approvalHref(d.approvalId)}>{t(d.state === "AWAITING_APPROVAL" ? "governance.approval.delivery.waitsOnNow" : "governance.approval.delivery.underNow")}</Link>
              </>
            )}
          </MessageBarBody>
        </MessageBar>
      )}
      {sends && d.destination !== null && (
        <Text size={200} className={c.line}>
          {t("governance.approval.delivery.by")} <Link href={officeHref("automation", "destinations", d.destination.id)}>{d.destination.name}</Link>{" "}
          <Text size={200} className={s.muted}>
            {t("governance.approval.delivery.at", { kind: t(DESTINATION_KIND_KEYS[d.destination.kind]), n: d.destination.revision })}
          </Text>
        </Text>
      )}
      {sends && (
        <>
          <Text size={200} className={c.line}>
            {t("governance.approval.delivery.to", { recipient: d.recipient })}
          </Text>
          <SentContent content={x.content} route={d.route} />
          <Text size={200} className={s.muted}>
            {t("governance.approval.delivery.result")} <Digest value={d.digest} />
            {d.payloadDigest !== null && (
              <>
                {" · "}
                {t("governance.approval.delivery.payload")} <Digest value={d.payloadDigest} />
              </>
            )}
          </Text>
        </>
      )}
      {cover === "covers" && (
        <Text size={200} className={s.muted}>
          {t(d.route === "email" ? "governance.approval.delivery.noteEmail" : "governance.approval.delivery.noteWebhook")}
        </Text>
      )}
    </section>
  );
}
