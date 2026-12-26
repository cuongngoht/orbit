// Copies a text, and says so for a moment. A browser that keeps the clipboard from the page copies nothing, and nothing is
// said: a text a person must have is shown beside its button too.
import { Button, type ButtonProps } from "@fluentui/react-components";
import { Checkmark16Regular, Copy16Regular } from "@fluentui/react-icons";
import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n";

const SAID_MS = 1_500;

export function CopyButton({ text, say, size = "small", ...button }: { text: string; say?: string } & Pick<ButtonProps, "size" | "appearance" | "className" | "aria-label">) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }, [text]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), SAID_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button size={size} icon={copied ? <Checkmark16Regular /> : <Copy16Regular />} onClick={copy} {...button} {...(copied ? { "aria-label": undefined } : {})}>
      {copied ? t("common.codeBlock.copied") : (say ?? t("common.codeBlock.copy"))}
    </Button>
  );
}
