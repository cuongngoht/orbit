// SOFTWARE FACTORY SETTINGS: CAPABILITY REGISTRY, PIPELINES & DATABASE ATTESTATION (ADR 0065 §19.5):
// Displays governed capabilities (trust/policy verdict, version, pinned digest, conformance status,
// Activate / Rollback / Retire / Revoke actions), registered deployment pipelines, and database attestations.
import { Badge, Button, MessageBar, MessageBarBody, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { useState } from "react";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import {
  factoryApi,
  type FactoryCapabilityView,
  type FactoryDatabaseView,
  type FactoryPipelineView,
} from "./factoryApi";
import { useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  section: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  table: { width: "100%", borderCollapse: "collapse", fontSize: tokens.fontSizeBase200 },
  cell: {
    textAlign: "left",
    paddingTop: "6px",
    paddingRight: "8px",
    paddingBottom: "6px",
    paddingLeft: "0",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3),
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100 },
  actions: { display: "flex", gap: "6px", flexWrap: "wrap" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

function capColor(state: FactoryCapabilityView["state"]): "success" | "warning" | "danger" | "informative" | "subtle" {
  if (state === "active") return "success";
  if (state === "validated") return "informative";
  if (state === "revoked") return "danger";
  if (state === "retired" || state === "rolled_back") return "subtle";
  return "warning";
}

export function FactoryGovernancePanel() {
  const o = useOfficeStyles();
  const s = useStyles();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const capabilities = useResource<FactoryCapabilityView[]>((signal) => factoryApi.listCapabilitiesOptional(signal), []);
  const pipelines = useResource<FactoryPipelineView[]>((signal) => factoryApi.listPipelinesOptional(signal), []);
  const databases = useResource<FactoryDatabaseView[]>((signal) => factoryApi.listDatabasesOptional(signal), []);

  const caps = capabilities.data ?? [];
  const pipes = pipelines.data ?? [];
  const dbs = databases.data ?? [];

  if (caps.length === 0 && pipes.length === 0 && dbs.length === 0) return null;

  const actCap = async (work: () => Promise<unknown>, id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await work();
      await capabilities.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const attestDb = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await factoryApi.attestDatabase(id);
      await databases.reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={o.card} aria-labelledby="factory-settings-registry-heading">
      <div className={s.section}>
        <Text as="h2" id="factory-settings-registry-heading" size={400} weight="semibold" className={o.headingReset}>
          Software Factory Registry, Pipelines &amp; Database Attestations
        </Text>

        {error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}

        {caps.length > 0 && (
          <div>
            <Text as="h3" size={300} weight="semibold">
              Governed Capability Registry
            </Text>
            <table className={s.table} aria-label="Capability registry">
              <thead>
                <tr>
                  <th className={s.cell}>Capability</th>
                  <th className={s.cell}>Kind / Transport</th>
                  <th className={s.cell}>Digest</th>
                  <th className={s.cell}>Policy / State</th>
                  <th className={s.cell}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {caps.map((c) => (
                  <tr key={c.id}>
                    <td className={s.cell}>
                      {c.capabilityKey}@{c.version}
                    </td>
                    <td className={s.cell}>
                      {c.kind} · {c.transport}
                    </td>
                    <td className={s.cell}>
                      <span className={s.mono}>{c.digest.slice(0, 12)}</span>
                    </td>
                    <td className={s.cell}>
                      <Badge size="small" appearance="tint" color={capColor(c.state)}>
                        {c.state}
                      </Badge>{" "}
                      <Text size={100} className={o.muted}>
                        ({c.policyVerdict})
                      </Text>
                    </td>
                    <td className={s.cell}>
                      <div className={s.actions}>
                        {c.state === "validated" && (
                          <Button size="small" appearance="primary" className={s.touch} disabled={busyId === c.id} onClick={() => void actCap(() => factoryApi.activateCapability(c.id, c.digest), c.id)}>
                            Activate
                          </Button>
                        )}
                        {c.state === "active" && (
                          <>
                            <Button size="small" appearance="secondary" className={s.touch} disabled={busyId === c.id} onClick={() => void actCap(() => factoryApi.revokeCapability(c.id, "rolled_back", "Rolled back by owner"), c.id)}>
                              Rollback
                            </Button>
                            <Button size="small" appearance="subtle" className={s.touch} disabled={busyId === c.id} onClick={() => void actCap(() => factoryApi.revokeCapability(c.id, "retired", "Retired by owner"), c.id)}>
                              Retire
                            </Button>
                            <Button size="small" appearance="subtle" className={s.touch} disabled={busyId === c.id} onClick={() => void actCap(() => factoryApi.revokeCapability(c.id, "revoked", "Revoked by owner"), c.id)}>
                              Revoke
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pipes.length > 0 && (
          <div>
            <Text as="h3" size={300} weight="semibold">
              Registered Deployment Pipelines
            </Text>
            <table className={s.table} aria-label="Deployment pipelines">
              <thead>
                <tr>
                  <th className={s.cell}>Pipeline</th>
                  <th className={s.cell}>Provider / Env</th>
                  <th className={s.cell}>Pinned Workflow Rev</th>
                  <th className={s.cell}>Known-Good Baseline</th>
                </tr>
              </thead>
              <tbody>
                {pipes.map((p) => (
                  <tr key={p.id}>
                    <td className={s.cell}>{p.name}</td>
                    <td className={s.cell}>
                      {p.provider} · {p.environment}
                    </td>
                    <td className={s.cell}>
                      <span className={s.mono}>{p.workflowRevision.slice(0, 12)}</span>
                    </td>
                    <td className={s.cell}>
                      {p.lastVerifiedRevision ? <span className={s.mono}>{p.lastVerifiedRevision.slice(0, 12)}</span> : "None"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {dbs.length > 0 && (
          <div>
            <Text as="h3" size={300} weight="semibold">
              Governed Database Destinations &amp; Attestations
            </Text>
            <table className={s.table} aria-label="Database attestations">
              <thead>
                <tr>
                  <th className={s.cell}>Database</th>
                  <th className={s.cell}>Engine / Env</th>
                  <th className={s.cell}>Attestation</th>
                  <th className={s.cell}>Export</th>
                  <th className={s.cell}>Action</th>
                </tr>
              </thead>
              <tbody>
                {dbs.map((db) => (
                  <tr key={db.id}>
                    <td className={s.cell}>
                      {db.name} ({db.databaseName})
                    </td>
                    <td className={s.cell}>
                      {db.engine} · {db.environment}
                    </td>
                    <td className={s.cell}>
                      {db.lastAttestation === null ? (
                        <Badge size="small" color="warning">Not attested</Badge>
                      ) : db.lastAttestation.passed ? (
                        <Badge size="small" color="success">Passed ({db.lastAttestation.effectiveRole ?? "restricted"})</Badge>
                      ) : (
                        <Badge size="small" color="danger">Failed ({db.lastAttestation.rejectionReasons.join(", ")})</Badge>
                      )}
                    </td>
                    <td className={s.cell}>{db.allowProviderExport ? "Allowed" : "Broker only"}</td>
                    <td className={s.cell}>
                      <Button size="small" appearance="secondary" className={s.touch} disabled={busyId === db.id} onClick={() => void attestDb(db.id)}>
                        Attest now
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
