// LIVE SCHEMA DRIFT & EVIDENCE CONFLICT DETECTOR (Factory context, pure domain; ADR 0065 §10):
// Zero Node/framework imports (enforced by boundaries.spec.ts).
// Compares application-declared schema hypotheses against live observed database metadata.
// Never overwrites either observation: emits explicit structured drift records so both observations are preserved.

export interface DeclaredColumnSpec {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  readonly dataType?: string;
}

export interface ObservedColumnSpec {
  readonly table_schema: string;
  readonly table_name: string;
  readonly column_name: string;
  readonly data_type: string;
}

export interface SchemaDriftFinding {
  readonly kind: "missing_in_live" | "type_mismatch";
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  readonly declared: string;
  readonly observed: string | null;
  readonly summary: string;
}

export function detectSchemaDrift(
  declared: readonly DeclaredColumnSpec[],
  observed: readonly ObservedColumnSpec[],
): SchemaDriftFinding[] {
  const byKey = new Map<string, ObservedColumnSpec>();
  for (const col of observed) {
    byKey.set(`${col.table_schema.toLowerCase()}.${col.table_name.toLowerCase()}.${col.column_name.toLowerCase()}`, col);
  }
  const findings: SchemaDriftFinding[] = [];
  for (const d of declared) {
    const key = `${d.schema.toLowerCase()}.${d.table.toLowerCase()}.${d.column.toLowerCase()}`;
    const live = byKey.get(key);
    if (live === undefined) {
      findings.push({
        kind: "missing_in_live",
        schema: d.schema,
        table: d.table,
        column: d.column,
        declared: d.dataType ?? "declared",
        observed: null,
        summary: `Schema drift: application declares ${d.schema}.${d.table}.${d.column}, which is absent in live database observation.`,
      });
      continue;
    }
    if (d.dataType !== undefined && live.data_type.toLowerCase() !== d.dataType.toLowerCase()) {
      findings.push({
        kind: "type_mismatch",
        schema: d.schema,
        table: d.table,
        column: d.column,
        declared: d.dataType,
        observed: live.data_type,
        summary: `Schema drift: application declares ${d.schema}.${d.table}.${d.column} as ${d.dataType}, but live database observes ${live.data_type}.`,
      });
    }
  }
  return findings;
}
