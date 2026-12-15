import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  ConflictError,
  OrganizationClient,
  OutcomeUnknownError,
  TiDBLinkApiError,
  readMcpOAuthReturn,
} from "@tidblink/server";

const baseUrl = process.env.SDK_SERVICE_URL;
const apiKey = process.env.SDK_ORGANIZATION_KEY;
const foreignApiKey = process.env.SDK_FOREIGN_ORGANIZATION_KEY;
const userId = process.env.SDK_USER_ID;
const strangerId = process.env.SDK_FOREIGN_USER_ID;
assert(baseUrl && apiKey && foreignApiKey && userId && strangerId, "Run this suite through npm run test:service");

const id = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`;
// A documentation address MCP egress never reaches, so every discovery fails at
// once as `unreachable` without a remote server or a name lookup.
const endpointUrl = "https://192.0.2.10/mcp";
const refused = (status, code, check = () => true) => (error) =>
  error instanceof TiDBLinkApiError &&
  !(error instanceof OutcomeUnknownError) &&
  error.status === status &&
  error.code === code &&
  check(error);

/** An active Template whose Sessions need the registration. */
const templateFor = async (organization, serverId) => {
  const catalog = await organization.templates.catalog();
  const sandbox = catalog.sandboxes[0];
  assert(sandbox, "The deployment must offer a Sandbox profile");
  return organization.templates.create({
    displayName: `SDK MCP ${randomUUID()}`,
    content: {
      identity: { agentName: "SDK MCP" },
      instructions: "Reply with SDK_FIXTURE.",
      sandbox: { profileId: sandbox.id },
      realtime: { language: "en-US" },
      tools: { mcp: [{ serverId }] },
    },
    idempotencyKey: id("template"),
  });
};
const archive = (organization, template) =>
  organization.templates.archive(template.template.id, {
    ifMatch: template.template.etag,
    idempotencyKey: id("archive"),
  });

test("an Organization registers an MCP server, changes it at its serverVersion, and deletes it once no Template references it", async () => {
  const organization = new OrganizationClient({ baseUrl, apiKey });
  const servers = organization.mcpServers;
  const displayName = `SDK Orders ${randomUUID()}`;
  const created = await servers.create({
    displayName,
    endpointUrl,
    authorizationMode: "end_user_static_token",
  });
  assert.match(created.serverId, /^mcp_[a-f0-9-]{36}$/);
  assert.equal(created.status, "enabled");
  assert.equal(created.authorizationMode, "end_user_static_token");
  // Each End User holds their own authorization in this mode.
  assert.equal(created.authorization, null);
  assert.equal(created.endpointUrl, endpointUrl);
  assert.deepEqual(await servers.get(created.serverId), created);
  assert((await servers.list()).some((server) => server.serverId === created.serverId));
  await assert.rejects(
    servers.create({ displayName, endpointUrl, authorizationMode: "none" }),
    (error) => error instanceof ConflictError && error.code === "mcp_server_name_conflict",
  );

  const renamed = await servers.update(
    created.serverId,
    { displayName: `${displayName} desk` },
    { expectedServerVersion: created.serverVersion },
  );
  assert(renamed.serverVersion > created.serverVersion);
  await assert.rejects(
    servers.update(created.serverId, { displayName }, { expectedServerVersion: created.serverVersion }),
    (error) => error instanceof ConflictError && error.code === "mcp_server_version_conflict",
  );
  const disabled = await servers.disable(created.serverId, {
    expectedServerVersion: renamed.serverVersion,
  });
  assert.equal(disabled.status, "disabled");
  assert.equal((await servers.enable(created.serverId)).status, "enabled");

  // The Organization holds no credential in an End User mode.
  for (const operation of [
    () => servers.setAuthorization(created.serverId, { token: "organization-token" }),
    () => servers.refreshCatalog(created.serverId),
    () => servers.startOAuth(created.serverId, { returnUrl: "https://app.example.com/return" }),
  ])
    await assert.rejects(operation(), refused(409, "mcp_authorization_mode_mismatch"));

  const template = await templateFor(organization, created.serverId);
  await assert.rejects(
    servers.delete(created.serverId),
    refused(409, "mcp_server_delete_blocked", (error) =>
      error.details.templates.some((entry) => entry.templateId === template.template.id),
    ),
  );
  await archive(organization, template);
  await servers.delete(created.serverId);
  await assert.rejects(servers.get(created.serverId), refused(404, "resource_not_found"));

  const foreign = new OrganizationClient({ baseUrl, apiKey: foreignApiKey });
  const other = await servers.create({
    displayName: `SDK Other ${randomUUID()}`,
    endpointUrl,
    authorizationMode: "organization_static_token",
  });
  await assert.rejects(foreign.mcpServers.get(other.serverId), refused(404, "resource_not_found"));
  assert(!(await foreign.mcpServers.list()).some((server) => server.serverId === other.serverId));
  await servers.delete(other.serverId);
});

test("an End User's static token, its catalog and revocation are what their requirements and Turns see", async () => {
  const organization = new OrganizationClient({ baseUrl, apiKey });
  const registration = await organization.mcpServers.create({
    displayName: `SDK End User token ${randomUUID()}`,
    endpointUrl,
    authorizationMode: "end_user_static_token",
  });
  const { serverId } = registration;
  const template = await templateFor(organization, serverId);
  const user = organization.user(userId);
  const requirement = (authorizationStatus) => ({
    ready: false,
    registrations: [
      {
        serverId,
        registrationStatus: "enabled",
        authorizationMode: "end_user_static_token",
        owner: "end_user",
        authorizationStatus,
        satisfiedBy: "end_user",
      },
    ],
  });
  assert.deepEqual(
    await user.mcpAuthorizations.requirementsForTemplate(template.template.id),
    requirement("missing"),
  );
  // Creating the Session needs no authorization; its first Turn does.
  const session = await user.createSession({
    templateId: template.template.id,
    idempotencyKey: id("session"),
  });
  assert.deepEqual(
    await user.mcpAuthorizations.requirementsForSession(session.id),
    requirement("missing"),
  );
  const message = { clientEventId: id("message"), text: "Where is my order?" };
  await assert.rejects(session.submitMessage(message), (error) => {
    assert(error instanceof ConflictError);
    assert.equal(error.code, "mcp_authorization_required");
    assert.deepEqual(error.details.registrations, [{ serverId, owner: "end_user", reason: "missing" }]);
    return true;
  });

  const authorization = await user.mcpAuthorizations.setToken(serverId, `token-${randomUUID()}`);
  assert.equal(authorization.owner.kind, "end_user");
  assert.equal(authorization.state, "usable");
  assert.equal(authorization.hasCredential, true);
  // The server cannot be reached, so the token is kept without a catalog.
  assert.equal(authorization.catalog, null);
  assert.equal(authorization.catalogFailure?.reason, "unreachable");
  assert(!JSON.stringify(authorization).includes("token-"));
  assert.deepEqual(
    await user.mcpAuthorizations.requirementsForSession(session.id),
    requirement("catalog_unavailable"),
  );
  // Nothing was saved, so the same message is sent again.
  await assert.rejects(session.submitMessage(message), (error) => {
    assert(error instanceof ConflictError);
    assert.deepEqual(error.details.registrations, [
      { serverId, owner: "end_user", reason: "catalog_unavailable" },
    ]);
    return true;
  });
  await assert.rejects(
    user.mcpAuthorizations.refreshCatalog(serverId),
    refused(502, "mcp_catalog_discovery_failed", (error) => error.details.reason === "unreachable"),
  );
  // Another End User of the Organization is unaffected.
  assert.deepEqual(
    (await organization.user(strangerId).mcpAuthorizations.requirementsForTemplate(template.template.id))
      .registrations[0].authorizationStatus,
    "missing",
  );

  await user.mcpAuthorizations.revoke(serverId);
  // Revoking again changes nothing.
  await user.mcpAuthorizations.revoke(serverId);
  assert.deepEqual(
    await user.mcpAuthorizations.requirementsForTemplate(template.template.id),
    requirement("revoked"),
  );
  await assert.rejects(user.mcpAuthorizations.refreshCatalog(serverId), refused(409, "validation_error"));
  await assert.rejects(
    organization.user("sdk_missing_user").mcpAuthorizations.setToken(serverId, "token"),
    refused(404, "resource_not_found"),
  );
  await assert.rejects(
    user.mcpAuthorizations.startOAuth(serverId, { returnUrl: "https://app.example.com/return" }),
    refused(409, "mcp_authorization_mode_mismatch"),
  );

  await session.delete();
  await archive(organization, template);
  await organization.mcpServers.delete(serverId);
});

test("End User OAuth starts only toward an allowlisted return URL and confirms only a value issued for that End User", async () => {
  const organization = new OrganizationClient({ baseUrl, apiKey });
  const servers = organization.mcpServers;
  const before = await servers.getOAuthReturnUrls();
  const returnUrl = "https://app.example.com/integrations/mcp/return";
  try {
    assert.deepEqual(await servers.setOAuthReturnUrls([returnUrl, returnUrl]), [returnUrl]);
    assert.deepEqual(await servers.getOAuthReturnUrls(), [returnUrl]);
    await assert.rejects(
      servers.setOAuthReturnUrls([`${returnUrl}?tab=mcp`]),
      refused(400, "validation_error"),
    );

    const registration = await servers.create({
      displayName: `SDK End User OAuth ${randomUUID()}`,
      endpointUrl,
      authorizationMode: "end_user_oauth",
    });
    const { serverId } = registration;
    const user = organization.user(userId).mcpAuthorizations;
    await assert.rejects(
      user.startOAuth(serverId, { returnUrl: "https://elsewhere.example.com/integrations/mcp/return" }),
      refused(400, "validation_error", (error) => error.details.reason === "return_url_not_allowed"),
    );
    // The allowlisted page with its own query passes the allowlist; this
    // deployment has no public URL, so it has no OAuth callback.
    await assert.rejects(
      user.startOAuth(serverId, { returnUrl: `${returnUrl}?state=${id("state")}` }),
      refused(409, "mcp_oauth_unavailable", (error) => error.details.reason === "callback_unconfigured"),
    );
    await assert.rejects(
      servers.startOAuth(serverId, { returnUrl }),
      refused(409, "mcp_authorization_mode_mismatch"),
    );
    await assert.rejects(
      user.setToken(serverId, "token"),
      refused(409, "mcp_authorization_mode_mismatch"),
    );

    // What a browser would bring back is read from the return URL, but the
    // confirmation is submitted for the End User signed in to the application.
    const returned = readMcpOAuthReturn(
      `${returnUrl}?state=app&mcpOAuth=pending_confirmation&serverId=${serverId}&confirmation=${id("forged")}`,
    );
    assert.equal(returned?.status, "pending_confirmation");
    await assert.rejects(
      user.confirmOAuth(returned.serverId, { confirmation: returned.confirmation }),
      refused(400, "mcp_oauth_confirmation_invalid"),
    );
    await assert.rejects(
      servers.confirmOAuth(serverId, { confirmation: returned.confirmation }),
      refused(400, "mcp_oauth_confirmation_invalid"),
    );

    const template = await templateFor(organization, serverId);
    const requirements = await user.requirementsForTemplate(template.template.id);
    assert.equal(requirements.ready, false);
    assert.deepEqual(requirements.registrations.map((entry) => entry.authorizationStatus), ["missing"]);
    assert.deepEqual(requirements.registrations.map((entry) => entry.satisfiedBy), ["end_user"]);
    await archive(organization, template);
    await servers.delete(serverId);
  } finally {
    await servers.setOAuthReturnUrls(before);
  }
});
