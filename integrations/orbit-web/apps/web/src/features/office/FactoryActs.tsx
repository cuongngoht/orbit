// WHAT STOPS THE SOFTWARE FACTORY AND LETS IT GO ON (0.9.0): one question for each, asked the same wherever its button stands --
// on its card in the office, on its department's page and in the company's settings.
import { Button, Field, Input } from "@fluentui/react-components";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { factoryApi } from "./factoryApi";
import { AskedAct } from "./FactoryParts";
import { ProblemBar, useAction, useOfficeStyles } from "./parts";

interface Act {
  // Read again what shows how the Factory stands.
  readonly onDone: () => Promise<void> | void;
  // Where the keyboard goes on once the button is gone with what it did.
  readonly goesOn: () => void;
}

export function SuspendFactory({ onDone, goesOn }: Act) {
  const { t } = useI18n();
  const [why, setWhy] = useState("");
  const work = async (): Promise<void> => {
    await factoryApi.suspend(why);
    setWhy("");
    await onDone();
  };
  return (
    <AskedAct appearance="outline" label={t("factory.suspend.button")} title={t("factory.suspend.title")} what={t("factory.suspend.what")} go={t("factory.suspend.go")} work={work} goesOn={goesOn}>
      <Field label={t("factory.suspend.why")}>
        <Input value={why} maxLength={500} onChange={(_, x) => setWhy(x.value)} />
      </Field>
    </AskedAct>
  );
}

export function TurnOffFactory({ onDone, goesOn }: Act) {
  const { t } = useI18n();
  const work = async (): Promise<void> => {
    await factoryApi.disable();
    await onDone();
  };
  return <AskedAct appearance="subtle" label={t("factory.turnOff.button")} title={t("factory.turnOff.title")} what={t("factory.turnOff.what")} go={t("factory.turnOff.go")} work={work} goesOn={goesOn} />;
}

// (Nothing is lost by it, so it is done at once.)
export function ResumeFactory({ onDone, goesOn }: Act) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const { busy, problem, run } = useAction();
  const go = async (): Promise<void> => {
    const done = await run(async () => {
      await factoryApi.resume();
      await onDone();
    });
    if (done) goesOn();
  };
  return (
    <>
      <Button size="small" appearance="primary" className={o.touch} disabledFocusable={busy} onClick={() => void go()}>
        {t("factory.resume.button")}
      </Button>
      <ProblemBar problem={problem} />
    </>
  );
}
