import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const bytes = await readFile(new URL("mcp.json", import.meta.url));
const contract = JSON.parse(bytes);
const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url)),
);
const metadata = JSON.parse(
  await readFile(new URL("metadata.json", import.meta.url)),
);
const servers = "/api/v1/org/mcp/servers";
const server = `${servers}/{serverId}`;
const returnUrls = "/api/v1/org/mcp/oauth/return-urls";
const user = "/api/v1/org/users/{userId}";
const owned = `${user}/mcp/servers/{serverId}/authorization`;
const templateRequirements = `${user}/agent-templates/{templateId}/mcp-authorization-requirements`;
const sessionRequirements = `${user}/sessions/{id}/mcp-authorization-requirements`;
const resolve = (schema) =>
  schema.$ref
    ? resolve(contract.components.schemas[schema.$ref.split("/").at(-1)])
    : schema;
const body = (operation) =>
  resolve(operation.requestBody.content["application/json"].schema);
const success = (operation, status) =>
  resolve(operation.responses[status].content["application/json"].schema);
const methods = (path) =>
  Object.keys(contract.paths[path]).filter((key) => key !== "parameters").sort();
const operations = () =>
  Object.values(contract.paths).flatMap((item) =>
    Object.entries(item).filter(([method]) => method !== "parameters"),
  );
const keys = (schema) => Object.keys(schema.properties).sort();

/** The modes the SDK's `McpAuthorizationMode` names. */
const MODES = [
  "none",
  "organization_static_token",
  "end_user_static_token",
  "organization_client_credentials",
  "organization_oauth",
  "end_user_oauth",
];
/** The fields the SDK's `McpServerRegistration` declares. */
const REGISTRATION = [
  "serverId",
  "organizationId",
  "displayName",
  "endpointUrl",
  "endpointVersion",
  "transport",
  "authorizationMode",
  "status",
  "serverVersion",
  "createdByUserId",
  "createdByPlatformAccountId",
  "createdByOrganizationMemberId",
  "createdAt",
  "updatedAt",
  "observation",
  "oauthClient",
  "authorization",
];
const AUTHORIZATION = [
  "owner",
  "state",
  "invalidReason",
  "requiredScope",
  "hasCredential",
  "catalog",
  "catalogFailure",
  "updatedAt",
];

test("the SDK freezes the MCP registration, authorization and requirements routes under Organization authority", () => {
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    metadata.snapshots["mcp.json"],
  );
  assert.equal(contract.revision, manifest.tidbLinkRevision);
  assert.equal(contract.sourceOpenApiSha256, manifest.tidbLinkOpenApiSha256);
  assert.deepEqual(Object.keys(contract.paths).sort(), [
    servers,
    server,
    `${server}/authorization`,
    `${server}/authorization/oauth/confirm`,
    `${server}/authorization/oauth/start`,
    `${server}/disable`,
    `${server}/enable`,
    `${server}/refresh-catalog`,
    returnUrls,
    templateRequirements,
    owned,
    `${owned}/oauth/confirm`,
    `${owned}/oauth/start`,
    `${owned}/refresh-catalog`,
    sessionRequirements,
  ].sort());
  assert.deepEqual(methods(servers), ["get", "post"]);
  assert.deepEqual(methods(server), ["delete", "get", "patch"]);
  assert.deepEqual(methods(`${server}/authorization`), ["delete", "put"]);
  assert.deepEqual(methods(returnUrls), ["get", "put"]);
  // An End User's authorization is set and revoked, never read back: its
  // status is read through the requirements routes.
  assert.deepEqual(methods(owned), ["delete", "put"]);
  for (const path of [
    `${server}/enable`,
    `${server}/disable`,
    `${server}/refresh-catalog`,
    `${server}/authorization/oauth/start`,
    `${server}/authorization/oauth/confirm`,
    `${owned}/refresh-catalog`,
    `${owned}/oauth/start`,
    `${owned}/oauth/confirm`,
  ])
    assert.deepEqual(methods(path), ["post"], path);
  assert.deepEqual(methods(templateRequirements), ["get"]);
  assert.deepEqual(methods(sessionRequirements), ["get"]);
  for (const [, operation] of operations()) {
    assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
    // No route takes a command key or a precondition header.
    assert(
      !(operation.parameters ?? []).some((parameter) => parameter.in === "header"),
      operation.operationId,
    );
  }
});

test("a registration is the record the SDK returns, changed at its serverVersion", () => {
  const record = success(contract.paths[server].get, "200");
  assert.deepEqual(record.required, REGISTRATION);
  assert.deepEqual(keys(record), [...REGISTRATION].sort());
  assert.deepEqual(record.properties.authorizationMode.enum, MODES);
  assert.deepEqual(record.properties.status.enum, ["enabled", "disabled"]);
  assert.deepEqual(record.properties.transport.enum, ["streamable_http"]);
  assert.equal(record.properties.serverId.pattern, "^mcp_[a-f0-9-]{36}$");
  assert.deepEqual(record.properties.oauthClient.required, ["clientId"]);
  assert.match(record.properties.authorization.description, /always for modes `end_user_static_token` and `end_user_oauth`/);
  for (const [path, method, status] of [
    [servers, "post", "201"],
    [server, "patch", "200"],
    [`${server}/enable`, "post", "200"],
    [`${server}/disable`, "post", "200"],
    [`${server}/refresh-catalog`, "post", "200"],
  ])
    assert.deepEqual(success(contract.paths[path][method], status).required, REGISTRATION, path);
  assert.deepEqual(
    success(contract.paths[servers].get, "200").properties.servers.items.required,
    REGISTRATION,
  );

  const create = body(contract.paths[servers].post);
  assert.deepEqual(create.required, ["displayName", "endpointUrl", "authorizationMode"]);
  assert.deepEqual(keys(create), ["authorizationMode", "displayName", "endpointUrl", "oauthClient"]);
  assert.deepEqual(create.properties.authorizationMode.enum, MODES);
  assert.deepEqual(create.properties.oauthClient.required, ["clientId", "clientSecret"]);
  assert.equal(create.additionalProperties, false);
  assert.match(contract.paths[servers].post.responses["409"].description, /mcp_server_name_conflict/);

  const update = body(contract.paths[server].patch);
  assert.deepEqual(update.required, ["expectedServerVersion"]);
  assert.equal(update.minProperties, 2);
  assert.deepEqual(keys(update), [
    "authorizationMode",
    "displayName",
    "endpointUrl",
    "expectedServerVersion",
    "oauthClient",
  ]);
  assert.equal(update.properties.oauthClient.nullable, true);
  assert.match(contract.paths[server].patch.responses["409"].description, /mcp_server_version_conflict/);
  for (const change of ["enable", "disable"]) {
    const status = body(contract.paths[`${server}/${change}`].post);
    assert.deepEqual(keys(status), ["expectedServerVersion"]);
    assert.equal(status.required, undefined);
  }
  const remove = contract.paths[server].delete;
  assert.equal(remove.responses["204"].content, undefined);
  assert.match(remove.responses["409"].description, /mcp_server_delete_blocked.*details\.templates/s);
});

test("the Organization's authorization takes a token or client credentials, and a refused one is not saved", () => {
  const put = contract.paths[`${server}/authorization`].put;
  const [token, clientCredentials] = body(put).oneOf;
  assert.deepEqual(token.required, ["token"]);
  assert.deepEqual(keys(token), ["token"]);
  assert.deepEqual(clientCredentials.required, ["clientId", "clientSecret"]);
  assert.deepEqual(keys(clientCredentials), ["clientId", "clientSecret"]);
  const authorization = success(put, "200").properties.authorization;
  assert.deepEqual(authorization.required, [...AUTHORIZATION.slice(0, 5), "clientId", ...AUTHORIZATION.slice(5)]);
  assert.deepEqual(authorization.properties.owner.properties.kind.enum, ["organization"]);
  assert.deepEqual(authorization.properties.state.enum, ["usable", "invalid", "revoked"]);
  assert.deepEqual(keys(authorization.properties.catalog), [
    "discoveredAt",
    "instructions",
    "supportsResources",
    "toolNames",
    "tools",
  ]);
  assert.deepEqual(authorization.properties.catalogFailure.properties.reason.enum, [
    "unauthorized",
    "forbidden",
    "insufficient_scope",
    "timeout",
    "unreachable",
    "token_unavailable",
    "invalid_response",
  ]);
  assert.match(put.responses["400"].description, /mcp_credential_rejected.*details\.reason/s);
  assert.match(put.responses["409"].description, /mcp_authorization_mode_mismatch/);
  const revoke = contract.paths[`${server}/authorization`].delete;
  assert.match(revoke.responses["204"].description, /already absent/);

  const refresh = contract.paths[`${server}/refresh-catalog`].post;
  assert.deepEqual(body(refresh).properties, {});
  assert.match(refresh.responses["502"].description, /mcp_catalog_discovery_failed/);
});

test("OAuth starts return the browser to an allowlisted URL with a one-time confirmation that the Application Server confirms", () => {
  for (const base of [`${server}/authorization`, owned]) {
    const start = contract.paths[`${base}/oauth/start`].post;
    assert.deepEqual(body(start).required, ["returnUrl"]);
    assert.deepEqual(keys(body(start)), ["returnUrl"]);
    assert.deepEqual(success(start, "200").required, ["authorizationUrl", "expiresAt"]);
    assert.match(start.responses["400"].description, /validation_error.*return_url_not_allowed/s);
    assert.match(start.responses["409"].description, /mcp_authorization_mode_mismatch/);
    assert.match(start.responses["409"].description, /mcp_oauth_unavailable.*callback_unconfigured/s);
    assert.match(start.responses["502"].description, /mcp_oauth_unavailable/);
    // `readMcpOAuthReturn` reads exactly these parameters.
    for (const parameter of [
      "`mcpOAuth=pending_confirmation`, `serverId` and a one-time `confirmation`",
      "`mcpOAuth=failed`, `serverId` and a `reason`",
    ])
      assert(start.description.includes(parameter), parameter);
    const confirm = contract.paths[`${base}/oauth/confirm`].post;
    assert.deepEqual(body(confirm).required, ["confirmation"]);
    assert.deepEqual(keys(body(confirm)), ["confirmation"]);
    assert.deepEqual(success(confirm, "200").required, ["authorization"]);
    assert.match(confirm.responses["400"].description, /mcp_oauth_confirmation_invalid/);
    assert.match(confirm.description, /any submission uses it up/);
  }
  assert.match(contract.paths[`${owned}/oauth/start`].post.description, /verify which End User is signed in/);

  for (const method of ["get", "put"]) {
    const allowlist = success(contract.paths[returnUrls][method], "200");
    assert.deepEqual(allowlist.required, ["returnUrls"]);
    assert.equal(allowlist.properties.returnUrls.maxItems, 20);
  }
  assert.deepEqual(body(contract.paths[returnUrls].put).required, ["returnUrls"]);
});

test("an End User's authorization is set with a token, refreshed and revoked, and reads as the End User's", () => {
  const put = contract.paths[owned].put;
  assert.deepEqual(body(put).required, ["token"]);
  assert.deepEqual(keys(body(put)), ["token"]);
  for (const operation of [
    put,
    contract.paths[`${owned}/refresh-catalog`].post,
    contract.paths[`${owned}/oauth/confirm`].post,
  ]) {
    const authorization = success(operation, "200").properties.authorization;
    assert.deepEqual(authorization.required, AUTHORIZATION, operation.operationId);
    assert.deepEqual(authorization.properties.owner.properties.kind.enum, ["end_user"]);
    assert.match(operation.responses["404"].description, /not an ordinary End User/);
  }
  const revoke = contract.paths[owned].delete;
  assert.match(revoke.responses["204"].description, /already absent/);
  assert.match(revoke.description, /`end_user_static_token` and `end_user_oauth`/);
  const refresh = contract.paths[`${owned}/refresh-catalog`].post;
  assert.deepEqual(body(refresh).properties, {});
  assert.match(refresh.responses["409"].description, /validation_error/);
  assert.match(refresh.responses["502"].description, /mcp_catalog_discovery_failed/);
});

test("authorization requirements report each referenced registration and who can make it ready", () => {
  for (const path of [templateRequirements, sessionRequirements]) {
    const read = success(contract.paths[path].get, "200");
    assert.deepEqual(read.required, ["ready", "registrations"]);
    const item = read.properties.registrations.items;
    assert.deepEqual(item.required, [
      "serverId",
      "registrationStatus",
      "authorizationMode",
      "owner",
      "authorizationStatus",
      "satisfiedBy",
    ]);
    assert.deepEqual(item.properties.registrationStatus.enum, ["enabled", "disabled", "unavailable"]);
    assert.deepEqual(item.properties.authorizationMode.enum, MODES);
    assert.deepEqual(item.properties.owner.enum, ["organization", "end_user"]);
    assert.deepEqual(item.properties.authorizationStatus.enum, [
      "usable",
      "missing",
      "invalid",
      "revoked",
      "insufficient_scope",
      "catalog_unavailable",
    ]);
    assert.deepEqual(item.properties.satisfiedBy.enum, ["organization", "end_user"]);
    for (const field of ["authorizationMode", "owner", "authorizationStatus", "satisfiedBy"])
      assert.equal(item.properties[field].nullable, true, field);
  }
  assert.match(contract.paths[templateRequirements].get.responses["404"].description, /agent_template_unavailable/);
  assert.match(contract.paths[sessionRequirements].get.responses["404"].description, /session_not_found/);

  const codes = contract.components.schemas.ErrorEnvelope.properties.error.properties.code.enum;
  for (const code of [
    "mcp_authorization_required",
    "mcp_oauth_unavailable",
    "mcp_oauth_confirmation_invalid",
    "mcp_authorization_mode_mismatch",
    "mcp_credential_rejected",
    "mcp_catalog_discovery_failed",
    "mcp_server_delete_blocked",
    "mcp_server_name_conflict",
    "mcp_server_version_conflict",
  ])
    assert(codes.includes(code), code);
});
