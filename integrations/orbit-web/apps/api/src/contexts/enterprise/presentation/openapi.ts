// THE ENTERPRISE API'S OPENAPI DOCUMENT (0.8.2, GET /api/v1/openapi.json): every route under /api/v1, and nothing else
// -- a test holds it to the routes the application declares. Written by hand, from the contracts, so it says what the
// API promises (its errors, its headers, its limits), not what a generator could guess.
import { ENTERPRISE_LIMITS, ENTERPRISE_REQUEST_STATES, ENTERPRISE_SCOPES, EXTERNAL_EVENT_TYPES, EXTERNAL_MISSION_STATUSES, TEMPLATE_FIELD_TYPES } from "@orbit-web/contracts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ "application/json": { schema } });
const error = (description: string) => ({ description, content: json(ref("Error")) });
const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], ...extra });
const uuid = { type: "string", format: "uuid" };
const at = { type: "string", format: "date-time" };
const ID_PATH = (name: string, what: string) => ({ name, in: "path", required: true, description: what, schema: uuid });

const COMMON = {
  "401": { ...error("No key, or not a live key of an active service account."), headers: { "WWW-Authenticate": { schema: { type: "string" } } } },
  "429": { ...error("Too many requests (the key's or the account's rate), or a limit of the service account's grant."), headers: { "Retry-After": { description: "Seconds until a request may fit again, when that is known.", schema: { type: "integer" } } } },
};

const READ_ERRORS = { ...COMMON, "403": error("The key's grant does not hold this route's scope, or the account's policy refused the read."), "404": error("Not one of this service account's requests or missions.") };

export function enterpriseOpenApi(): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "Orbit Web Enterprise API",
      version: "1",
      description:
        "Ask ONE department of an Orbit Web office for missions made from the templates the account's owner wrote, and read what became of them. A key belongs to a service account whose grant names its department, its scopes, the templates it may use and its limits. The owner accepts every result; a key decides on none.",
    },
    servers: [{ url: "/api/v1" }],
    security: [{ apiKey: [] }],
    paths: {
      "/departments/{departmentId}/missions": {
        post: {
          operationId: "createMission",
          summary: "Ask the department for a mission made from a template",
          description: "One request per Idempotency-Key, for ever: the same key and request again answer the request as it stands (Idempotent-Replayed: true); another request under the key is refused. The input is held to the template's schema and given to the mission as data, never as its words. Needs missions:create.",
          parameters: [ID_PATH("departmentId", "The department of the key's grant."), { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 8, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" } }],
          requestBody: { required: true, content: json(ref("MissionRequest")) },
          responses: {
            "202": { description: "Taken: its mission made (queued behind its employee's work), or waiting for the owner's approval.", headers: { Location: { schema: { type: "string" } }, "Idempotent-Replayed": { schema: { type: "string", enum: ["true"] } } }, content: json(ref("Request")) },
            "400": error("Not a request: its body, or no Idempotency-Key."),
            "403": error("The key's grant does not hold missions:create; or the account's policy refused it (details.request names the decision)."),
            "404": error("Not the key's department, or not a template its grant names."),
            "409": error("The key was used for another request; the reference is held by another request; the template is retired or no longer for this department; or the request was not taken (details.request says why)."),
            "422": error("The input does not fit the template's schema, or holds something shaped like a key."),
            ...COMMON,
          },
        },
      },
      "/requests/{requestId}": {
        get: { operationId: "getRequest", summary: "A request this service account made, as it stands", description: "Needs missions:create.", parameters: [ID_PATH("requestId", "The request.")], responses: { "200": { description: "The request.", content: json(ref("Request")) }, ...READ_ERRORS } },
      },
      "/templates": {
        get: { operationId: "listTemplates", summary: "The templates this key may make missions from", description: "Needs missions:create.", responses: { "200": { description: "Each template, with the input it takes.", content: json({ type: "array", items: ref("Template") }) }, ...READ_ERRORS } },
      },
      "/missions/{missionId}": {
        get: { operationId: "getMission", summary: "A mission one of this service account's requests made", description: "Needs missions:read.", parameters: [ID_PATH("missionId", "The mission.")], responses: { "200": { description: "Where it stands.", content: json(ref("Mission")) }, ...READ_ERRORS } },
      },
      "/missions/{missionId}/events": {
        get: {
          operationId: "listMissionEvents",
          summary: "What happened to the mission, in order",
          description: "Numbered by the mission itself from 1. Send nextCursor as `after` to read what happened since. Needs missions:read.",
          parameters: [ID_PATH("missionId", "The mission."), { name: "after", in: "query", schema: { type: "integer", minimum: 0 } }, { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 500 } }],
          responses: { "200": { description: "A page of events.", content: json(ref("EventPage")) }, "400": error("Not a cursor this feed gave, or not a limit."), ...READ_ERRORS },
        },
      },
      "/missions/{missionId}/artifacts": {
        get: {
          operationId: "listMissionArtifacts",
          summary: "The results the owner accepted",
          description: "The files of the hand-in the account's owner accepted. Every read is decided under the account's policy. Needs artifacts:read.",
          parameters: [ID_PATH("missionId", "The mission.")],
          responses: { "200": { description: "The accepted results.", content: json(ref("ArtifactList")) }, "409": error("The mission has no accepted result yet."), ...READ_ERRORS },
        },
      },
      "/missions/{missionId}/artifacts/{artifactId}": {
        get: {
          operationId: "getMissionArtifact",
          summary: "One accepted result's bytes",
          description: "Checked against its SHA-256 before it is sent (also its ETag). Needs artifacts:read.",
          parameters: [ID_PATH("missionId", "The mission."), ID_PATH("artifactId", "One of its accepted results.")],
          responses: { "200": { description: "The file.", headers: { ETag: { schema: { type: "string" } } }, content: { "application/octet-stream": { schema: { type: "string", contentMediaType: "application/octet-stream" } } } }, "409": error("The mission has no accepted result yet, or the file is not available now."), ...READ_ERRORS },
        },
      },
      "/openapi.json": {
        get: { operationId: "getOpenApi", summary: "This document", responses: { "200": { description: "The OpenAPI document.", content: json({ type: "object" }) }, ...COMMON } },
      },
      "/me": {
        get: { operationId: "getCaller", summary: "Who this key is, and what its grant holds", responses: { "200": { description: "The key's service account.", content: json(ref("Caller")) }, ...COMMON } },
      },
    },
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "A key of one of the account's service accounts: Authorization: Bearer orbk_<key id>_<secret>. Shown once, when it is issued." } },
      schemas: {
        Error: { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, details: {} } } } },
        Caller: { type: "object", required: ["serviceAccountId", "name", "departmentId", "scopes", "grantRevision"], properties: { serviceAccountId: uuid, name: { type: "string" }, departmentId: uuid, scopes: { type: "array", items: { type: "string", enum: [...ENTERPRISE_SCOPES] } }, grantRevision: { type: "integer" } } },
        MissionRequest: {
          type: "object",
          additionalProperties: false,
          required: ["templateId"],
          properties: { templateId: uuid, input: { type: "object", description: "The template's fields (GET /templates says which)." }, externalRef: nullable("string", { minLength: 1, maxLength: ENTERPRISE_LIMITS.externalRefLength, description: "What the calling system knows it by: one mission per reference, for this service account." }) },
        },
        Request: {
          type: "object",
          required: ["requestId", "state", "missionId", "queuePosition", "departmentId", "templateId", "templateRevision", "externalRef", "decisionId", "reason", "createdAt", "updatedAt"],
          properties: {
            requestId: uuid,
            state: { type: "string", enum: [...ENTERPRISE_REQUEST_STATES] },
            missionId: nullable("string", { format: "uuid" }),
            queuePosition: nullable("integer", { description: "1 and up while its mission waits in its employee's queue, 0 while it is worked on, null otherwise." }),
            departmentId: uuid,
            templateId: uuid,
            templateRevision: { type: "integer" },
            externalRef: nullable("string"),
            decisionId: nullable("string", { description: "The policy decision that refused it, when one did." }),
            reason: { oneOf: [{ type: "null" }, { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } }] },
            createdAt: at,
            updatedAt: at,
          },
        },
        Template: {
          type: "object",
          required: ["id", "name", "revision", "inputSchema"],
          properties: {
            id: uuid,
            name: { type: "string" },
            revision: { type: "integer" },
            inputSchema: { type: "object", description: `A JSON Schema object of named fields, each of type ${TEMPLATE_FIELD_TYPES.join(", ")}.` },
          },
        },
        Mission: {
          type: "object",
          required: ["id", "requestId", "externalRef", "departmentId", "template", "title", "status", "queuePosition", "createdAt", "updatedAt", "completedAt"],
          properties: {
            id: uuid,
            requestId: nullable("string", { format: "uuid" }),
            externalRef: nullable("string"),
            departmentId: nullable("string", { format: "uuid" }),
            template: { oneOf: [{ type: "null" }, { type: "object", required: ["id", "revision"], properties: { id: uuid, revision: { type: "integer" } } }] },
            title: { type: "string" },
            status: { type: "string", enum: [...EXTERNAL_MISSION_STATUSES] },
            queuePosition: nullable("integer"),
            createdAt: at,
            updatedAt: at,
            completedAt: nullable("string", { format: "date-time" }),
          },
        },
        EventPage: {
          type: "object",
          required: ["events", "nextCursor"],
          properties: {
            events: { type: "array", items: { type: "object", required: ["seq", "type", "at", "revision"], properties: { seq: { type: "integer", minimum: 1 }, type: { type: "string", enum: [...EXTERNAL_EVENT_TYPES] }, at, revision: nullable("integer") } } },
            nextCursor: nullable("string"),
          },
        },
        ArtifactList: {
          type: "object",
          required: ["missionId", "revision", "artifacts"],
          properties: {
            missionId: uuid,
            revision: { type: "integer", description: "The revision of the result the owner accepted." },
            artifacts: { type: "array", items: { type: "object", required: ["id", "name", "mediaType", "size", "sha256"], properties: { id: uuid, name: { type: "string" }, mediaType: { type: "string" }, size: { type: "integer" }, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" } } } },
          },
        },
      },
    },
  };
}
