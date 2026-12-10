// OBJECTIVES DIALOGS (0.8.2, P8): create/edit objective, add key result, record manual measurement, propose work, and
// reject proposal with reason.
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Select,
  Textarea,
  makeStyles,
} from "@fluentui/react-components";
import {
  KEY_RESULT_METRIC_KINDS,
  KEY_RESULT_METRIC_TEXT,
  OBJECTIVE_CADENCES,
  OBJECTIVE_CADENCE_TEXT,
  OBJECTIVE_SCOPES,
  OBJECTIVE_STATES,
  OBJECTIVE_STATE_TEXT,
  PERFORMANCE_WINDOWS,
  PERFORMANCE_WINDOW_TEXT,
  type Department,
  type EmployeeCard,
  type KeyResultDirection,
  type KeyResultMetricKind,
  type KeyResultView,
  type MissionTarget,
  type ObjectiveCadence,
  type ObjectiveDetail,
  type ObjectiveScope,
  type ObjectiveState,
  type ObjectiveSummary,
  type PerformanceWindow,
  type WorkProposalView,
} from "@orbit-web/contracts";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { errorText } from "../../services/api";
import { Callout } from "../office/parts";
import { objectivesApi } from "./api";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "12px", paddingTop: "6px" },
  row: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", "@media (max-width: 520px)": { gridTemplateColumns: "1fr" } },
});

const dateInputOf = (iso: string | null): string => (iso ? iso.slice(0, 10) : "");
const isoOfDateInput = (raw: string): string | null => (raw.trim() === "" ? null : `${raw.trim()}T23:59:59.000Z`);

export function ObjectiveFormDialog({
  editing,
  departments,
  employees,
  onClose,
  onSaved,
}: {
  editing: ObjectiveSummary | null;
  departments: Department[];
  employees: EmployeeCard[];
  onClose: () => void;
  onSaved: (detail: ObjectiveDetail) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const [title, setTitle] = useState(editing?.title ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [scope, setScope] = useState<ObjectiveScope>(editing?.scope ?? "company");
  const [departmentId, setDepartmentId] = useState(editing?.departmentId ?? (departments[0]?.id ?? ""));
  const [ownerEmployeeId, setOwnerEmployeeId] = useState(editing?.ownerEmployeeId ?? "");
  const [state, setState] = useState<ObjectiveState>(editing?.state ?? "active");
  const [cadence, setCadence] = useState<ObjectiveCadence>(editing?.cadence ?? "weekly");
  const [targetDate, setTargetDate] = useState(dateInputOf(editing?.targetAt ?? null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const detail = editing
        ? await objectivesApi.update(editing.id, editing.version, {
            title: title.trim(),
            description: description.trim(),
            ownerEmployeeId: ownerEmployeeId === "" ? null : ownerEmployeeId,
            state,
            cadence,
            targetAt: isoOfDateInput(targetDate),
          })
        : await objectivesApi.create({
            title: title.trim(),
            description: description.trim(),
            scope,
            departmentId: scope === "department" ? departmentId : null,
            ownerEmployeeId: ownerEmployeeId === "" ? null : ownerEmployeeId,
            state: state === "draft" ? "draft" : "active",
            cadence,
            targetAt: isoOfDateInput(targetDate),
          });
      onSaved(detail);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = title.trim().length > 0 && (editing !== null || scope === "company" || departmentId !== "");

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{editing ? t("objectives.editObjective") : t("objectives.newObjective")}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              {err && <Callout tone="danger">{err}</Callout>}
              <Field label={t("objectives.fieldTitle")} required>
                <Input value={title} onChange={(_, d) => setTitle(d.value)} maxLength={160} />
              </Field>
              <Field label={t("objectives.fieldDescription")}>
                <Textarea value={description} onChange={(_, d) => setDescription(d.value)} rows={3} />
              </Field>
              {editing === null && (
                <div className={s.row}>
                  <Field label={t("objectives.fieldScope")}>
                    <Select value={scope} onChange={(_, d) => setScope(d.value as ObjectiveScope)}>
                      {OBJECTIVE_SCOPES.map((sc) => (
                        <option key={sc} value={sc}>
                          {sc === "company" ? t("objectives.scopeCompany") : t("objectives.scopeDepartment")}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {scope === "department" && (
                    <Field label={t("objectives.fieldDepartment")} required>
                      <Select value={departmentId} onChange={(_, d) => setDepartmentId(d.value)}>
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                </div>
              )}
              <div className={s.row}>
                <Field label={t("objectives.fieldOwner")}>
                  <Select value={ownerEmployeeId} onChange={(_, d) => setOwnerEmployeeId(d.value)}>
                    <option value="">{t("objectives.noneOption")}</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("objectives.fieldCadence")}>
                  <Select value={cadence} onChange={(_, d) => setCadence(d.value as ObjectiveCadence)}>
                    {OBJECTIVE_CADENCES.map((c) => (
                      <option key={c} value={c}>
                        {OBJECTIVE_CADENCE_TEXT[c]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className={s.row}>
                <Field label={t("objectives.fieldState")}>
                  <Select value={state} onChange={(_, d) => setState(d.value as ObjectiveState)}>
                    {(editing ? OBJECTIVE_STATES : (["active", "draft"] as const)).map((st) => (
                      <option key={st} value={st}>
                        {OBJECTIVE_STATE_TEXT[st]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("objectives.fieldTargetDate")}>
                  <Input type="date" value={targetDate} onChange={(_, d) => setTargetDate(d.value)} />
                </Field>
              </div>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              {t("objectives.cancel")}
            </Button>
            <Button appearance="primary" onClick={() => void submit()} disabled={busy || !canSubmit}>
              {editing ? t("objectives.save") : t("objectives.create")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function AddKeyResultDialog({
  objectiveId,
  onClose,
  onSaved,
}: {
  objectiveId: string;
  onClose: () => void;
  onSaved: (detail: ObjectiveDetail) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const [title, setTitle] = useState("");
  const [metricKind, setMetricKind] = useState<KeyResultMetricKind>("manual");
  const [metricWindow, setMetricWindow] = useState<PerformanceWindow>("30d");
  const [direction, setDirection] = useState<KeyResultDirection>("increase");
  const [startValue, setStartValue] = useState("0");
  const [targetValue, setTargetValue] = useState("100");
  const [unit, setUnit] = useState("%");
  const [weight, setWeight] = useState("1");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const detail = await objectivesApi.addKeyResult(objectiveId, {
        title: title.trim(),
        metricKind,
        metricWindow,
        direction,
        startValue: Number(startValue),
        targetValue: Number(targetValue),
        unit: unit.trim(),
        weight: Number(weight),
      });
      onSaved(detail);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("objectives.addKeyResult")}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              {err && <Callout tone="danger">{err}</Callout>}
              <Field label={t("objectives.fieldTitle")} required>
                <Input value={title} onChange={(_, d) => setTitle(d.value)} maxLength={160} />
              </Field>
              <div className={s.row}>
                <Field label={t("objectives.fieldMetricKind")}>
                  <Select value={metricKind} onChange={(_, d) => setMetricKind(d.value as KeyResultMetricKind)}>
                    {KEY_RESULT_METRIC_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KEY_RESULT_METRIC_TEXT[k]}
                      </option>
                    ))}
                  </Select>
                </Field>
                {metricKind !== "manual" && (
                  <Field label={t("objectives.fieldMetricWindow")}>
                    <Select value={metricWindow} onChange={(_, d) => setMetricWindow(d.value as PerformanceWindow)}>
                      {PERFORMANCE_WINDOWS.map((w) => (
                        <option key={w} value={w}>
                          {PERFORMANCE_WINDOW_TEXT[w]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
              <div className={s.row}>
                <Field label={t("objectives.fieldStartValue")}>
                  <Input type="number" value={startValue} onChange={(_, d) => setStartValue(d.value)} />
                </Field>
                <Field label={t("objectives.fieldTargetValue")} required>
                  <Input type="number" value={targetValue} onChange={(_, d) => setTargetValue(d.value)} />
                </Field>
              </div>
              <div className={s.row}>
                <Field label={t("objectives.fieldDirection")}>
                  <Select value={direction} onChange={(_, d) => setDirection(d.value as KeyResultDirection)}>
                    <option value="increase">{t("objectives.directionIncrease")}</option>
                    <option value="decrease">{t("objectives.directionDecrease")}</option>
                  </Select>
                </Field>
                <Field label={t("objectives.fieldUnit")}>
                  <Input value={unit} onChange={(_, d) => setUnit(d.value)} maxLength={40} />
                </Field>
              </div>
              <Field label={t("objectives.fieldWeight")}>
                <Input type="number" min={1} max={100} value={weight} onChange={(_, d) => setWeight(d.value)} />
              </Field>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              {t("objectives.cancel")}
            </Button>
            <Button appearance="primary" onClick={() => void submit()} disabled={busy || title.trim().length === 0}>
              {t("objectives.create")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function MeasureKeyResultDialog({
  objectiveId,
  kr,
  onClose,
  onSaved,
}: {
  objectiveId: string;
  kr: KeyResultView;
  onClose: () => void;
  onSaved: (detail: ObjectiveDetail) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const [value, setValue] = useState(kr.currentValue === null ? String(kr.startValue) : String(kr.currentValue));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const detail = await objectivesApi.measureKeyResult(objectiveId, kr.id, { value: Number(value) });
      onSaved(detail);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{kr.title}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              {err && <Callout tone="danger">{err}</Callout>}
              <Field label={t("objectives.fieldCurrentValue")} required>
                <Input type="number" value={value} onChange={(_, d) => setValue(d.value)} />
              </Field>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              {t("objectives.cancel")}
            </Button>
            <Button appearance="primary" onClick={() => void submit()} disabled={busy || value.trim() === "" || Number.isNaN(Number(value))}>
              {t("objectives.save")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function ProposeWorkDialog({
  objectiveId,
  departments,
  employees,
  onClose,
  onSaved,
}: {
  objectiveId: string;
  departments: Department[];
  employees: EmployeeCard[];
  onClose: () => void;
  onSaved: (detail: ObjectiveDetail) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [rationale, setRationale] = useState("");
  const [targetKind, setTargetKind] = useState<"employee" | "department" | "ceo">(employees.length > 0 ? "employee" : departments.length > 0 ? "department" : "ceo");
  const [employeeId, setEmployeeId] = useState(employees[0]?.id ?? "");
  const [departmentId, setDepartmentId] = useState(departments[0]?.id ?? "");
  const [priority, setPriority] = useState("5");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const buildTarget = (): MissionTarget => {
    if (targetKind === "employee") return { kind: "employee", employeeId };
    if (targetKind === "department") return { kind: "department", departmentId };
    return { kind: "ceo" };
  };

  const canSubmit =
    title.trim().length > 0 &&
    goal.trim().length > 0 &&
    rationale.trim().length > 0 &&
    (targetKind === "ceo" || (targetKind === "employee" && employeeId !== "") || (targetKind === "department" && departmentId !== ""));

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const detail = await objectivesApi.propose(objectiveId, {
        title: title.trim(),
        goal: goal.trim(),
        rationale: rationale.trim(),
        target: buildTarget(),
        priority: Number(priority),
      });
      onSaved(detail);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("objectives.proposeWork")}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              {err && <Callout tone="danger">{err}</Callout>}
              <Field label={t("objectives.fieldTitle")} required>
                <Input value={title} onChange={(_, d) => setTitle(d.value)} maxLength={160} />
              </Field>
              <Field label={t("objectives.fieldGoal")} required>
                <Textarea value={goal} onChange={(_, d) => setGoal(d.value)} rows={3} />
              </Field>
              <Field label={t("objectives.fieldRationale")} required>
                <Textarea value={rationale} onChange={(_, d) => setRationale(d.value)} rows={2} />
              </Field>
              <div className={s.row}>
                <Field label={t("objectives.fieldTarget")}>
                  <Select value={targetKind} onChange={(_, d) => setTargetKind(d.value as "employee" | "department" | "ceo")}>
                    <option value="employee">{t("objectives.targetEmployee")}</option>
                    <option value="department">{t("objectives.targetDepartment")}</option>
                    <option value="ceo">{t("objectives.targetCeo")}</option>
                  </Select>
                </Field>
                {targetKind === "employee" && (
                  <Field label={t("objectives.targetEmployee")} required>
                    <Select value={employeeId} onChange={(_, d) => setEmployeeId(d.value)}>
                      {employees.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {targetKind === "department" && (
                  <Field label={t("objectives.targetDepartment")} required>
                    <Select value={departmentId} onChange={(_, d) => setDepartmentId(d.value)}>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
              <Field label={t("objectives.fieldPriority")}>
                <Input type="number" min={1} max={10} value={priority} onChange={(_, d) => setPriority(d.value)} />
              </Field>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              {t("objectives.cancel")}
            </Button>
            <Button appearance="primary" onClick={() => void submit()} disabled={busy || !canSubmit}>
              {t("objectives.submit")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function RejectProposalDialog({
  objectiveId,
  proposal,
  onClose,
  onSaved,
}: {
  objectiveId: string;
  proposal: WorkProposalView;
  onClose: () => void;
  onSaved: (detail: ObjectiveDetail) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const detail = await objectivesApi.decideProposal(objectiveId, proposal.id, proposal.version, {
        decision: "reject",
        reason: reason.trim(),
      });
      onSaved(detail);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("objectives.rejectProposal")}</DialogTitle>
          <DialogContent>
            <div className={s.form}>
              {err && <Callout tone="danger">{err}</Callout>}
              <Field label={t("objectives.fieldReason")} required>
                <Input value={reason} onChange={(_, d) => setReason(d.value)} placeholder={t("objectives.reasonPlaceholder")} maxLength={1000} />
              </Field>
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              {t("objectives.cancel")}
            </Button>
            <Button appearance="primary" onClick={() => void submit()} disabled={busy || reason.trim().length === 0}>
              {t("objectives.rejectProposal")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
