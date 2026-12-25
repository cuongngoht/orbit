// (0.8.2) WHICH FOLDER AN EMAIL SOURCE WATCHES: one of the account's connected mailboxes whose sign-in may read it, and
// one of its folders (Microsoft) or labels (Gmail) -- never junk or trash, which nothing of Orbit Web reads. Fixed once
// the source is made. A mailbox is connected at Settings › Connectors, and connecting it there lets no employee read it:
// a rule that starts work from the source's mail needs a template whose employee was let read this folder.
import { Field, Link, Select, Text } from "@fluentui/react-components";
import { settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { email } from "../settings/emailApi";
import { PROVIDER_NAME } from "../settings/emailWords";
import { useOfficeStyles } from "./parts";

export function MailboxFolderPicker({ connectionId, folderId, onChange }: { connectionId: string; folderId: string; onChange: (connectionId: string, folderId: string) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useResource((signal) => email.connections(signal), []);
  if (list.data === null) {
    return (
      <Text size={200} className={o.muted}>
        {list.error === null ? t("office.source.mailbox.reading") : t("office.source.mailbox.unreadable", { error: list.error })}
      </Text>
    );
  }
  const usable = list.data.filter((c) => c.state === "connected" && c.canRead);
  if (usable.length === 0) {
    return (
      <Text size={200}>
        {t("office.source.mailbox.noneBefore")}
        <Link href={settingsHref("connectors")}>{t("office.source.mailbox.settingsConnectors")}</Link>
        {t("office.source.mailbox.noneAfter")}
      </Text>
    );
  }
  return (
    <div className={o.formGrid}>
      <Field label={t("office.source.mailbox.connection")} required>
        <Select value={connectionId} onChange={(_, v) => onChange(v.value, "")}>
          <option value="">{t("office.source.mailbox.chooseConnection")}</option>
          {usable.map((c) => (
            <option key={c.id} value={c.id}>
              {t("office.source.mailbox.connectionOption", { mailbox: c.mailbox, provider: t(PROVIDER_NAME[c.provider]) })}
            </option>
          ))}
        </Select>
      </Field>
      {connectionId !== "" && <FolderSelect key={connectionId} connectionId={connectionId} folderId={folderId} onChange={(f) => onChange(connectionId, f)} />}
    </div>
  );
}

function FolderSelect({ connectionId, folderId, onChange }: { connectionId: string; folderId: string; onChange: (folderId: string) => void }) {
  const { t } = useI18n();
  const folders = useResource((signal) => email.folders(connectionId, signal), [connectionId], { keepPrevious: false });
  const data = folders.data;
  const hint = data?.truncated === true ? t("office.source.mailbox.truncated", { count: data.folders.length }) : t("office.source.mailbox.folderHint");
  const placeholder = data !== null ? t("office.source.mailbox.chooseFolder") : folders.error !== null ? t("office.source.mailbox.noFolder") : t("office.source.mailbox.readingFolders");
  return (
    <Field label={t("office.source.mailbox.folder")} required hint={hint} validationMessage={data === null && folders.error !== null ? folders.error : undefined}>
      <Select value={folderId} disabled={data === null} onChange={(_, v) => onChange(v.value)}>
        <option value="">{placeholder}</option>
        {(data?.folders ?? []).map((f) => (
          <option key={f.id} value={f.id} disabled={!f.grantable}>
            {f.grantable ? f.name : t("office.source.mailbox.never", { name: f.name })}
          </option>
        ))}
      </Select>
    </Field>
  );
}
