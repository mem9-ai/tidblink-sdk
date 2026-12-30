import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const openApiBytes = await readFile(new URL("openapi.json", import.meta.url));
const document = JSON.parse(openApiBytes);
const metadata = JSON.parse(
  await readFile(new URL("metadata.json", import.meta.url), "utf8"),
);
const packageJson = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const sessionPath = "/api/v1/org/users/{userId}/sessions/{id}";
const schema = (name) => {
  const value = document.components.schemas[name];
  assert(value, `missing schema ${name}`);
  return value;
};
const properties = (value) => {
  if (value.$ref) return properties(schema(value.$ref.split("/").at(-1)));
  return value.properties ?? {};
};

test("text and history keep the selected immutable service contract", () => {
  assert.match(metadata.tidbLinkRevision, /^[0-9a-f]{40}$/);
  assert.equal(metadata.tidbLinkApiVersion, "0.0.1");
  assert.equal(document.info.version, metadata.tidbLinkApiVersion);
  assert.equal(packageJson.tidbLinkRevision, metadata.tidbLinkRevision);
  assert.equal(
    packageJson.tidbLinkOpenApiSha256,
    metadata.sourceOpenApiSha256,
  );
  assert.equal(packageJson.tidbLinkApiVersion, metadata.tidbLinkApiVersion);
  assert.equal(
    createHash("sha256").update(openApiBytes).digest("hex"),
    metadata.snapshots["openapi.json"],
  );
});

test("the selected commands and history reads require Organization authority", () => {
  const operations = [
    ["/events", "post"],
    ["/interactions", "get"],
    ["/interactions/{receiptId}", "get"],
    ["/turns", "get"],
    ["/turns/{turnId}", "get"],
    ["/timeline", "get"],
    ["/tools", "get"],
    ["/tools", "put"],
  ];
  for (const [route, method] of operations) {
    const operation = document.paths[`${sessionPath}${route}`][method];
    assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
  }
  const credential = document.components.securitySchemes.OrganizationApiKey;
  assert.equal(credential.type, "http");
  assert.equal(credential.scheme, "bearer");
  const submission = document.paths[`${sessionPath}/events`].post;
  assert.equal(
    submission.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/SessionEventOpenApiDto",
  );
  for (const status of ["200", "202"])
    assert(
      submission.responses[status].content[
        "application/json"
      ].schema.oneOf.some(
        (variant) =>
          variant.$ref ===
          "#/components/schemas/SessionInteractionResponseOpenApiDto",
      ),
    );
});

test("message identities, incorporation and original outcomes remain distinct", () => {
  const command = schema("SessionEventOpenApiDto").oneOf.find((variant) =>
    properties(variant).type.enum.includes("agent.session.input.message"),
  );
  assert.deepEqual(command.required, ["type", "clientEventId", "data"]);
  assert.equal(command.additionalProperties, false);
  assert.equal(
    properties(command).clientEventId.pattern,
    "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$",
  );
  const input = properties(command).data.anyOf.find((variant) =>
    variant.required.includes("text"),
  );
  assert.deepEqual(Object.keys(properties(input)).sort(), [
    "billingTag",
    "clarificationSourceTurnId",
    "content",
    "text",
    "userFileIds",
  ]);
  assert.equal(properties(input).text.oneOf[1].maxItems, 9);
  assert.equal(properties(input).billingTag.nullable, true);
  const receipt = properties(
    schema("SessionInteractionResponseOpenApiDto"),
  ).interaction;
  assert.deepEqual(receipt.required, [
    "inputId",
    "sequence",
    "kind",
    "mode",
    "turnId",
    "message",
    "createdAt",
    "appliedAt",
    "rejection",
    "result",
  ]);
  const fields = properties(receipt);
  assert.equal(fields.appliedAt.nullable, true);
  assert.equal(fields.message.nullable, true);
  assert.equal(fields.rejection.nullable, true);
  assert.deepEqual(properties(fields.result).status.enum, [
    "running",
    "succeeded",
    "failed",
    "interrupted",
  ]);
  assert.equal(properties(fields.result).completedAt.nullable, true);
  const lookup = document.paths[
    `${sessionPath}/interactions`
  ].get.parameters.find(({ name }) => name === "clientEventId");
  assert(lookup);
});

test("history pages preserve Full Agent and Realtime projections", () => {
  for (const [route, responseName, collection] of [
    ["/interactions", "SessionInteractionsResponseOpenApiDto", "interactions"],
    ["/turns", "TurnsResponseOpenApiDto", "turns"],
    ["/timeline", "SessionTimelineResponseOpenApiDto", "entries"],
  ]) {
    const page = properties(schema(responseName));
    assert.equal(page[collection].type, "array");
    assert.equal(page.hasMore.type, "boolean");
    assert.equal(page.nextCursor.nullable, true);
    const parameters = document.paths[`${sessionPath}${route}`].get.parameters;
    assert(parameters.some(({ name }) => name === "cursor"));
    assert.equal(
      parameters.find(({ name }) => name === "limit").schema.maximum,
      200,
    );
  }
  assert.deepEqual(
    schema("Turn").oneOf.map(({ $ref }) => $ref),
    [
      "#/components/schemas/UserInputTurn",
      "#/components/schemas/TemplateHandoffTurn",
    ],
  );
  const turn = properties(schema("UserInputTurn"));
  assert.deepEqual(turn.executor.enum, ["full_agent", "realtime_model"]);
  assert(schema("UserInputTurn").required.includes("agentTemplateId"));
  assert.equal(turn.agentTemplateId.nullable, true);
  const handoff = schema("TemplateHandoffTurn");
  assert.deepEqual(properties(handoff).kind.enum, ["template_handoff"]);
  assert.equal(properties(handoff).agentTemplateId.type, "string");
  assert.equal(properties(handoff).userMessage, undefined);
  assert(handoff.required.includes("userMessages"));
  assert.equal(turn.userMessages.type, "array");
  assert.equal(turn.realtimeResponses.type, "array");
  assert.deepEqual(properties(turn.realtime).linkedTurnIds.items, {
    type: "string",
  });
  const message = properties(schema("Message"));
  assert(message.inputContext);
  assert(message.realtime);
  const entries = properties(schema("SessionTimelineResponseOpenApiDto"))
    .entries.items.oneOf;
  assert.deepEqual(
    entries.map((variant) => properties(variant).type.enum[0]),
    ["turn", "realtime", "template_switch"],
  );
  assert.deepEqual(properties(entries[2]).templateSwitch.required, [
    "id",
    "commandId",
    "status",
    "configurationEpoch",
    "agentTemplateId",
    "contentDigest",
    "createdAt",
  ]);
  const facts = properties(entries[1]).realtime.oneOf;
  assert.deepEqual(
    facts.map((variant) => properties(variant).type.enum[0]),
    ["input_transcript", "response"],
  );
  assert.equal(properties(facts[1]).turnId.nullable, true);
  assert.equal(properties(facts[1]).responseId.nullable, true);
  assert.equal(properties(facts[1]).interrupted.type, "boolean");
});

test("a failed File Notification's Operation says why in Turn reads", () => {
  const resolve = (value) =>
    value.$ref ? schema(value.$ref.split("/").at(-1)) : value;
  // The exact Turn read answers a UserInputTurn or a TemplateHandoffTurn.
  const read = resolve(
    document.paths[`${sessionPath}/turns/{turnId}`].get.responses["200"]
      .content["application/json"].schema,
  );
  const exact = resolve(read.properties.turn).oneOf.map(resolve);
  const listed = properties(schema("TurnsResponseOpenApiDto")).turns.items.oneOf;
  for (const turn of [...exact, ...listed]) {
    const operation = resolve(properties(turn).operations.items);
    assert(!operation.required.includes("fileRefusal"));
    const refusal = operation.properties.fileRefusal;
    assert.deepEqual(refusal.required, ["reason"]);
    assert.deepEqual(Object.keys(refusal.properties).sort(), ["path", "reason"]);
    assert.equal(refusal.properties.reason.type, "string");
    assert(refusal.properties.reason.enum.includes("local_only"));
    assert.equal(refusal.properties.path.type, "string");
    // A succeeded one points at the file it announced.
    assert.match(operation.properties.resultPointer.description, /file_notification/);
  }
});

test("cancel and checkpoint retry keep exact command identities and distinct receipt shapes", () => {
  for (const kind of ["cancel", "retry"]) {
    const command = schema("SessionEventOpenApiDto").oneOf.find((variant) =>
      properties(variant).type.enum.includes(`agent.session.input.${kind}`),
    );
    assert.deepEqual(command.required, ["type", "clientEventId", "data"]);
    assert.equal(
      properties(command).clientEventId.pattern,
      "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$",
    );
    const data = properties(command).data;
    assert.deepEqual(Object.keys(properties(data)), ["turnId"]);
    assert.equal(properties(data).turnId.maxLength, 64);
    if (kind === "retry") assert.deepEqual(data.required, ["turnId"]);
  }
  const receipt = properties(
    schema("SessionEventRetryResponseOpenApiDto"),
  ).event;
  assert.deepEqual(receipt.required, [
    "clientEventId",
    "sessionId",
    "turnId",
    "disposition",
  ]);
  assert.deepEqual(properties(receipt).disposition.enum, ["retrying"]);
  const submission = document.paths[`${sessionPath}/events`].post;
  for (const status of ["200", "202"])
    assert(
      submission.responses[status].content[
        "application/json"
      ].schema.oneOf.some(
        (variant) =>
          variant.$ref ===
          "#/components/schemas/SessionEventRetryResponseOpenApiDto",
      ),
    );
});

test("a Turn read reports when a stop was requested", () => {
  const read = schema("TurnResponse");
  assert.deepEqual(read.required, ["turn", "stopRequestedAt"]);
  assert.equal(read.properties.stopRequestedAt.type, "string");
  assert.equal(read.properties.stopRequestedAt.nullable, true);
  const answer =
    document.paths[`${sessionPath}/turns/{turnId}`].get.responses["200"]
      .content["application/json"].schema;
  assert.equal(answer.$ref, "#/components/schemas/TurnResponse");
});

test("target-User usage preserves Organization authority, exact ranges and its result projection", () => {
  const org = document.paths["/api/v1/org/users/{userId}/billing/usage"].get;
  const orgDetails =
    document.paths["/api/v1/org/users/{userId}/billing/usage/details"].get;
  for (const operation of [org, orgDetails])
    assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
  assert.equal(org.parameters.find((p) => p.name === "from").required, true);
  assert.equal(
    org.parameters.find((p) => p.name === "from").schema.format,
    "date-time",
  );
  assert(orgDetails.parameters.some((p) => p.name === "cursor"));
  const target = orgDetails.responses["200"].content["application/json"].schema;
  assert.deepEqual(target.required, [
    "items",
    "nextCursor",
    "factCompleteness",
  ]);
  const item = properties(target).items.items.oneOf.find(
    (v) => properties(v).kind.enum[0] === "llm",
  );
  assert.equal(properties(item).costMicros.nullable, true);
  assert.deepEqual(properties(item).pricingStatus.enum, [
    "estimated",
    "unknown",
  ]);
  assert.deepEqual(properties(item).valuationStatus.enum, [
    "priced",
    "unpriced",
  ]);
});

test("Client Tools preserve declaration replacement", () => {
  const create = properties(schema("CreateTemplateSessionOpenApiDto"));
  assert(create.tools);
  const replace = document.paths[`${sessionPath}/tools`].put;
  assert(
    replace.parameters.some(
      (parameter) => parameter.name === "If-Match" && parameter.required,
    ),
  );
  assert(replace.responses["412"]);
  assert(replace.responses["428"]);
  assert(replace.responses["200"].headers.ETag);
  const set = properties(schema("SessionClientToolsResponseOpenApiDto"));
  assert.equal(set.revision.type, "integer");
  assert.equal(set.tools.type, "array");
});

test("supported Organization resources bind the explicit owner", () => {
  for (const [path, methods] of Object.entries(document.paths)) {
    if (!path.startsWith("/api/v1/org/users/{userId}/")) continue;
    for (const operation of Object.values(methods)) {
      assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
      assert(operation.parameters.some((p) => p.name === "userId" && p.in === "path" && p.required));
    }
  }
});

test("End User creation is idempotent by externalId", () => {
  const create = document.paths["/api/v1/org/users"].post;
  assert.deepEqual(create.security, [{ OrganizationApiKey: [] }]);
  assert(create.responses["200"]);
  assert(create.responses["201"]);
  assert(create.responses["409"]);
  assert.match(create.description, /Retrying a creation with the same externalId is safe/);
  assert.deepEqual(
    Object.keys(properties(schema("CreateEndUserRequestDto"))).sort(),
    ["displayName", "externalId"],
  );
});

test("Session reads expose the Configuration Epoch and Template-switch fence", () => {
  const session = properties(schema("SessionResponseOpenApiDto")).session;
  assert(session.required.includes("configurationEpoch"));
  assert(session.required.includes("switching"));
  assert.equal(properties(session).configurationEpoch.nullable, true);
  assert.equal(properties(session).switching.type, "boolean");
});

test("Sessions are created from an explicit Template with Session-level options", () => {
  const create = document.paths["/api/v1/org/users/{userId}/sessions"].post;
  assert.equal(
    create.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/CreateTemplateSessionOpenApiDto",
  );
  const body = schema("CreateTemplateSessionOpenApiDto");
  assert.deepEqual(body.required, ["agentTemplateId"]);
  assert.equal(body.additionalProperties, false);
  const fields = properties(body);
  // Every field the SDK sends; hardwareIds is deliberately not exposed.
  for (const key of [
    "agentTemplateId",
    "model",
    "realtimeModel",
    "realtimeVoice",
    "billingTag",
    "tools",
    "additionalInstructions",
    "sandbox",
    "acknowledgeSessionRecall",
  ])
    assert(fields[key], `missing Session creation field ${key}`);
  assert.equal(fields.agentId, undefined);
  assert.equal(fields.additionalInstructions.nullable, true);
  assert.deepEqual(Object.keys(properties(fields.sandbox)).sort(), [
    "profileId",
    "workingDirectory",
  ]);
  assert.equal(fields.acknowledgeSessionRecall.type, "boolean");
  const list = document.paths["/api/v1/org/users/{userId}/sessions"].get;
  assert(list.parameters.some((p) => p.name === "agentTemplateId" && p.in === "query"));
  const session = properties(schema("SessionResponseOpenApiDto")).session;
  assert.equal(properties(session).createdWithAgentId, undefined);
});

test("a keyed Template switch returns a receipt that names its Handoff Turn", () => {
  const command = document.paths[`${sessionPath}/template-switches`].post;
  assert.deepEqual(command.security, [{ OrganizationApiKey: [] }]);
  const key = command.parameters.find(
    (p) => p.in === "header" && p.name === "Idempotency-Key",
  );
  assert.equal(key.required, true);
  assert.equal(key.schema.pattern, "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$");
  assert.equal(
    command.requestBody.content["application/json"].schema.$ref,
    "#/components/schemas/SwitchSessionTemplateOpenApiDto",
  );
  const body = schema("SwitchSessionTemplateOpenApiDto");
  assert.deepEqual(body.required, ["agentTemplateId"]);
  // Exactly the fields the SDK sends.
  assert.deepEqual(Object.keys(properties(body)).sort(), [
    "acknowledgeSessionRecall",
    "agentTemplateId",
  ]);
  assert.equal(properties(body).agentTemplateId.maxLength, 64);
  assert.equal(properties(body).acknowledgeSessionRecall.type, "boolean");
  assert.deepEqual(Object.keys(command.responses).sort(), [
    "202",
    "400",
    "401",
    "403",
    "404",
    "409",
    "503",
  ]);
  assert.equal(
    command.responses["202"].content["application/json"].schema.$ref,
    "#/components/schemas/SessionTemplateSwitchResponseOpenApiDto",
  );
  for (const code of ["session_switch_busy", "session_switch_in_progress", "idempotency_key_reused"])
    assert.match(command.responses["409"].description, new RegExp(code));
  // The SDK treats these 503 refusals as definite: the service records nothing.
  for (const code of ["turn_admission_closed", "skill_package_store_unavailable"])
    assert.match(command.responses["503"].description, new RegExp(code));
  const receipt = properties(schema("SessionTemplateSwitchResponseOpenApiDto")).receipt;
  assert.deepEqual(receipt.required, [
    "commandId",
    "sessionId",
    "agentTemplateId",
    "status",
    "configurationEpoch",
    "createdAt",
  ]);
  const fields = properties(receipt);
  assert.deepEqual(Object.keys(fields).sort(), [
    "agentTemplateId",
    "commandId",
    "completedAt",
    "configurationEpoch",
    "createdAt",
    "error",
    "handoffTurnId",
    "sessionId",
    "status",
  ]);
  assert.deepEqual(fields.status.enum, ["pending", "succeeded", "failed", "unchanged"]);
  assert.equal(fields.handoffTurnId.type, "string");
  assert.deepEqual(properties(fields.error).code.enum, [
    "session_switch_conflict",
    "agent_template_unavailable",
    "session_switch_unsupported",
  ]);
});

test("the core Agent is gone from the selected contract", () => {
  for (const path of Object.keys(document.paths))
    assert.doesNotMatch(path, /\/agents(\/|$)/);
  const models = document.paths["/api/v1/org/users/{userId}/agent-models"].get;
  assert.equal(
    (models.parameters ?? []).some((p) => p.name === "agentId"),
    false,
  );
  for (const name of [
    "OpenRealtimeConnectionResponseOpenApiDto",
    "RealtimeConnectionResponseOpenApiDto",
  ])
    assert.equal(
      properties(properties(schema(name)).realtimeConnection).agentId,
      undefined,
    );
  for (const route of ["", "/details"]) {
    const read =
      document.paths[`/api/v1/org/users/{userId}/billing/usage${route}`].get;
    assert(read.parameters.some((p) => p.name === "agentTemplateId"));
  }
});

test("the per-Session subscription and REST Client Tool answers are gone", () => {
  // Session events, including agent.session.idle, reach only Backend Connections.
  assert.equal(document.paths[`${sessionPath}/events`].get, undefined);
  const commands = JSON.stringify(
    document.components.schemas.SessionEventOpenApiDto,
  );
  assert.doesNotMatch(commands, /agent\.session\.input\.client_tool_output/);
});

test("the model PATCH takes the model, thinking or both, and the model list says how each model thinks", () => {
  const body = schema("UpdateSessionModelOpenApiDto");
  assert.deepEqual(Object.keys(properties(body)).sort(), ["model", "thinking"]);
  assert.equal(body.required, undefined);
  assert.deepEqual(properties(body).thinking.enum, ["on", "off"]);
  assert.deepEqual(properties(schema("CreateTemplateSessionOpenApiDto")).thinking.enum, ["on", "off"]);
  const model = properties(schema("AgentModelsResponseOpenApiDto")).models.items;
  assert(model.required.includes("supportsThinking"));
  assert(model.required.includes("thinking"));
  assert.deepEqual(properties(model).thinking.enum, ["switchable", "always", "none"]);
  const refusals = document.paths[`${sessionPath}/model`].patch.responses["409"].description;
  assert.match(refusals, /thinking_unsupported .*does not think or always thinks/);
});

test("the realtime-model PATCH takes the model, the voice or both, and the catalog lists voices", () => {
  const patch = schema("UpdateSessionRealtimeModelOpenApiDto");
  const fields = properties(patch);
  assert.deepEqual(Object.keys(fields).sort(), ["realtimeModel", "realtimeVoice"]);
  assert.equal((patch.required ?? []).length, 0);
  assert.equal(fields.realtimeVoice.nullable, true);
  const session = properties(schema("SessionResponseOpenApiDto").properties.session ?? schema("SessionResponseOpenApiDto"));
  assert(session.realtimeVoice, "Session responses carry realtimeVoice");
  const catalog = properties(schema("RealtimeModelsResponseOpenApiDto"));
  for (const key of ["defaultVoice", "voices", "models"]) assert(catalog[key], `catalog lacks ${key}`);
  assert.deepEqual(Object.keys(properties(catalog.voices.items)).sort(), ["description", "id", "label"]);
  assert(properties(catalog.models.items).voices, "catalog models list their voices");
});

test("an End User is deleted for good by Organization authority, and a repeat answers the same", () => {
  const remove = document.paths["/api/v1/org/users/{userId}"].delete;
  assert.deepEqual(remove.security, [{ OrganizationApiKey: [] }]);
  assert.equal(remove.requestBody, undefined);
  assert.deepEqual(remove.parameters.map((p) => p.in), ["path"]);
  assert.match(remove.description, /cannot be undone/);
  assert.deepEqual(Object.keys(remove.responses).sort(), ["204", "401", "403", "404"]);
  assert.equal(remove.responses["204"].content, undefined);
  assert.match(remove.responses["204"].description, /now or by an earlier request/);
  assert.match(remove.responses["404"].description, /resource_not_found/);
});

test("deleting a Session purges its content, and a repeat returns the Session without it", () => {
  const remove = document.paths[sessionPath].delete;
  assert.equal(
    remove.responses["200"].content["application/json"].schema.$ref,
    "#/components/schemas/SessionResponseOpenApiDto",
  );
  assert.match(remove.responses["200"].description, /repeated DELETE/);
  assert.match(remove.responses["409"].description, /^session_has_active_turn/);
  const session = properties(
    properties(schema("SessionResponseOpenApiDto")).session,
  );
  for (const field of ["name", "autoTitle", "billingTag", "template", "configurationEpoch", "realtimeModel", "realtimeVoice"])
    assert.equal(session[field].nullable, true, field);
});

test("an End User's Skill Allowlist is read and changed idempotently by Organization authority", () => {
  const allowlist = "/api/v1/org/users/{userId}/skill-allowlist";
  const list = document.paths[allowlist].get;
  const add = document.paths[`${allowlist}/{skillId}`].put;
  const remove = document.paths[`${allowlist}/{skillId}`].delete;
  assert.deepEqual(Object.keys(document.paths[allowlist]), ["get"]);
  assert.deepEqual(Object.keys(document.paths[`${allowlist}/{skillId}`]).sort(), [
    "delete",
    "put",
  ]);
  for (const operation of [list, add, remove]) {
    assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
    assert.match(operation.responses["403"].description, /auth_kind_forbidden/);
    assert.match(operation.responses["404"].description, /resource_not_found/);
    // Neither change takes a key or a precondition: both are idempotent.
    assert.equal(operation.requestBody, undefined);
    assert(
      operation.parameters.every((p) => p.in === "path"),
      operation.operationId,
    );
  }
  assert.match(add.description, /already on the Allowlist changes nothing/);
  assert.match(remove.description, /does not hold changes nothing/);
  assert.match(add.responses["404"].description, /skill_allowlist_skill_not_found/);
  assert.equal(add.responses["409"], undefined);
  assert.deepEqual(Object.keys(remove.responses).sort(), ["204", "401", "403", "404"]);
  assert.equal(remove.responses["204"].content, undefined);
  const codes = schema("ErrorEnvelope").properties.error.properties.code.enum;
  assert(codes.includes("skill_allowlist_skill_not_found"));

  const listed = list.responses["200"].content["application/json"].schema;
  assert.equal(listed.$ref, "#/components/schemas/SkillAllowlistResponseOpenApiDto");
  assert.deepEqual(schema("SkillAllowlistResponseOpenApiDto").required, ["skills"]);
  const added = add.responses["200"].content["application/json"].schema;
  assert.equal(added.$ref, "#/components/schemas/SkillAllowlistEntryResponseOpenApiDto");
  assert.deepEqual(schema("SkillAllowlistEntryResponseOpenApiDto").required, ["skill"]);
  for (const entry of [
    properties(schema("SkillAllowlistResponseOpenApiDto")).skills.items,
    properties(schema("SkillAllowlistEntryResponseOpenApiDto")).skill,
  ]) {
    assert.deepEqual(entry.required, ["skillId", "name", "addedAt", "addedBy"]);
    assert.deepEqual(Object.keys(properties(entry)).sort(), [
      "addedAt",
      "addedBy",
      "name",
      "skillId",
    ]);
    assert.equal(properties(entry).addedAt.format, "date-time");
    const [key, console] = properties(entry).addedBy.oneOf;
    assert.deepEqual(properties(key).kind.enum, ["organization_api_key"]);
    assert.deepEqual(key.required, ["kind", "organizationApiKeyId"]);
    assert.deepEqual(properties(console).kind.enum, ["console"]);
    assert.deepEqual(console.required, ["kind"]);
  }
});
