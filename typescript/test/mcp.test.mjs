import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConflictError,
  ConnectionError,
  McpServerRegistrations,
  OrganizationClient,
  OutcomeUnknownError,
  TiDBLinkApiError,
  UserMcpAuthorizations,
  readMcpOAuthReturn,
} from "../dist/index.js";

const apiKey = "ti_org_mcp_" + "x".repeat(43);
const baseUrl = "https://tidb-link.test";
const json = (value, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const refusal = (status, code, details) =>
  json({ error: { code, message: code, ...(details ? { details } : {}) } }, status);

/** An OrganizationClient whose transport answers from `handler` and records each request. */
const service = (handler) => {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      method: init.method ?? "GET",
      path: url.pathname.replace("/api/v1/org", "") + url.search,
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { organization: new OrganizationClient({ baseUrl, apiKey, fetch }), calls };
};
const described = (calls) => calls.map((call) => `${call.method} ${call.path}`);

const serverId = "mcp_0b0f3c1e-7a51-4d7e-9a61-1f0b2c3d4e5f";
const catalog = {
  discoveredAt: "2026-12-01T00:00:00.000Z",
  toolNames: ["lookup_order"],
  tools: [{ name: "lookup_order", description: "Look up an order" }],
  instructions: null,
  supportsResources: false,
};
const organizationAuthorization = {
  owner: { kind: "organization" },
  state: "usable",
  invalidReason: null,
  requiredScope: null,
  hasCredential: true,
  clientId: null,
  catalog,
  catalogFailure: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const endUserAuthorization = {
  owner: { kind: "end_user" },
  state: "usable",
  invalidReason: null,
  requiredScope: null,
  hasCredential: true,
  catalog: null,
  catalogFailure: { failedAt: "2026-12-01T00:00:00.000Z", reason: "unreachable" },
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const registration = {
  serverId,
  organizationId: "org_1",
  displayName: "Orders",
  endpointUrl: "https://tools.example.com/mcp",
  endpointVersion: 1,
  transport: "streamable_http",
  authorizationMode: "organization_static_token",
  status: "enabled",
  serverVersion: 1,
  createdByUserId: null,
  createdByPlatformAccountId: null,
  createdByOrganizationMemberId: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  observation: null,
  oauthClient: null,
  authorization: null,
};
const requirements = {
  ready: false,
  registrations: [
    {
      serverId,
      registrationStatus: "enabled",
      authorizationMode: "end_user_oauth",
      owner: "end_user",
      authorizationStatus: "missing",
      satisfiedBy: "end_user",
    },
  ],
};
const start = {
  authorizationUrl: "https://auth.example.com/authorize?state=s",
  expiresAt: "2026-12-01T00:10:00.000Z",
};
const returnUrl = "https://app.example.com/integrations/mcp/return";

/** Answers each MCP route the way the service does. */
const answer = (call) => {
  const { method, path } = call;
  if (path === "/mcp/servers") return json(method === "GET" ? { servers: [registration] } : registration, method === "GET" ? 200 : 201);
  if (path === "/mcp/oauth/return-urls")
    return json({ returnUrls: method === "GET" ? [returnUrl] : call.body.returnUrls });
  if (path.endsWith("/mcp-authorization-requirements")) return json(requirements);
  if (path.endsWith("/oauth/start")) return json(start);
  const owned = path.startsWith("/users/");
  const authorization = owned ? endUserAuthorization : organizationAuthorization;
  if (method === "DELETE") return json(undefined, 204);
  if (path.endsWith("/oauth/confirm") || path.endsWith("/authorization/refresh-catalog"))
    return json({ authorization });
  if (path.endsWith("/authorization")) return json({ authorization });
  if (path.endsWith("/enable")) return json({ ...registration, serverVersion: 3 });
  if (path.endsWith("/disable"))
    return json({ ...registration, status: "disabled", serverVersion: 2 });
  if (method === "PATCH") return json({ ...registration, ...call.body, serverVersion: 2 });
  return json(registration);
};

test("MCP Server Registrations are created, read, changed, disabled and deleted under the Organization", async () => {
  const { organization, calls } = service(answer);
  assert(organization.mcpServers instanceof McpServerRegistrations);
  assert.equal(organization.mcpServers, organization.mcpServers);
  const servers = organization.mcpServers;

  assert.deepEqual(await servers.list(), [registration]);
  assert.deepEqual(await servers.get(serverId), registration);
  assert.deepEqual(
    await servers.create(
      {
        displayName: "Orders",
        endpointUrl: "https://tools.example.com/mcp",
        authorizationMode: "end_user_oauth",
        oauthClient: { clientId: "client_1", clientSecret: "secret_1" },
      },
      { requestId: "create-1" },
    ),
    registration,
  );
  const renamed = await servers.update(
    serverId,
    { displayName: "Order desk", oauthClient: null },
    { expectedServerVersion: 1 },
  );
  assert.equal(renamed.displayName, "Order desk");
  assert.equal(renamed.serverVersion, 2);
  assert.equal((await servers.disable(serverId, { expectedServerVersion: 2 })).status, "disabled");
  assert.equal((await servers.enable(serverId)).status, "enabled");
  assert.deepEqual(await servers.refreshCatalog(serverId), registration);
  assert.equal(await servers.delete(serverId), undefined);

  assert.deepEqual(described(calls), [
    "GET /mcp/servers",
    `GET /mcp/servers/${serverId}`,
    "POST /mcp/servers",
    `PATCH /mcp/servers/${serverId}`,
    `POST /mcp/servers/${serverId}/disable`,
    `POST /mcp/servers/${serverId}/enable`,
    `POST /mcp/servers/${serverId}/refresh-catalog`,
    `DELETE /mcp/servers/${serverId}`,
  ]);
  assert.deepEqual(calls[2].body, {
    displayName: "Orders",
    endpointUrl: "https://tools.example.com/mcp",
    authorizationMode: "end_user_oauth",
    oauthClient: { clientId: "client_1", clientSecret: "secret_1" },
  });
  assert.equal(calls[2].headers.get("x-request-id"), "create-1");
  assert.deepEqual(calls[3].body, {
    expectedServerVersion: 1,
    displayName: "Order desk",
    oauthClient: null,
  });
  assert.deepEqual(calls[4].body, { expectedServerVersion: 2 });
  assert.deepEqual(calls[5].body, {});
  assert.deepEqual(calls[6].body, {});
  for (const call of calls) {
    assert.equal(call.headers.get("authorization"), `Bearer ${apiKey}`);
    // These routes have no command replay or ETags.
    assert.equal(call.headers.get("idempotency-key"), null);
    assert.equal(call.headers.get("if-match"), null);
  }
});

test("the Organization's MCP Authorization takes a token or client credentials and is authorized with OAuth through allowlisted return URLs", async () => {
  const { organization, calls } = service(answer);
  const servers = organization.mcpServers;
  assert.deepEqual(
    await servers.setAuthorization(serverId, { token: "static-token" }),
    organizationAuthorization,
  );
  assert.deepEqual(
    await servers.setAuthorization(serverId, { clientId: "client_1", clientSecret: "secret_1" }),
    organizationAuthorization,
  );
  assert.equal(await servers.revokeAuthorization(serverId), undefined);
  assert.deepEqual(await servers.setOAuthReturnUrls([returnUrl]), [returnUrl]);
  assert.deepEqual(await servers.getOAuthReturnUrls(), [returnUrl]);
  assert.deepEqual(
    await servers.startOAuth(serverId, { returnUrl: `${returnUrl}?state=app-state` }),
    start,
  );
  assert.deepEqual(
    await servers.confirmOAuth(serverId, { confirmation: "confirmation-1" }),
    organizationAuthorization,
  );
  assert.deepEqual(described(calls), [
    `PUT /mcp/servers/${serverId}/authorization`,
    `PUT /mcp/servers/${serverId}/authorization`,
    `DELETE /mcp/servers/${serverId}/authorization`,
    "PUT /mcp/oauth/return-urls",
    "GET /mcp/oauth/return-urls",
    `POST /mcp/servers/${serverId}/authorization/oauth/start`,
    `POST /mcp/servers/${serverId}/authorization/oauth/confirm`,
  ]);
  assert.deepEqual(
    calls.map((call) => call.body),
    [
      { token: "static-token" },
      { clientId: "client_1", clientSecret: "secret_1" },
      undefined,
      { returnUrls: [returnUrl] },
      undefined,
      { returnUrl: `${returnUrl}?state=app-state` },
      { confirmation: "confirmation-1" },
    ],
  );
});

test("an End User's MCP Authorizations and requirements are reached under its owner", async () => {
  const { organization, calls } = service(answer);
  const owner = organization.user("user_1");
  assert(owner.mcpAuthorizations instanceof UserMcpAuthorizations);
  assert.equal(owner.mcpAuthorizations, owner.mcpAuthorizations);
  const authorizations = owner.mcpAuthorizations;

  assert.deepEqual(await authorizations.setToken(serverId, "end-user-token"), endUserAuthorization);
  assert.deepEqual(await authorizations.refreshCatalog(serverId), endUserAuthorization);
  assert.equal(await authorizations.revoke(serverId), undefined);
  assert.deepEqual(await authorizations.startOAuth(serverId, { returnUrl }), start);
  assert.deepEqual(
    await authorizations.confirmOAuth(serverId, { confirmation: "confirmation-1" }),
    endUserAuthorization,
  );
  assert.deepEqual(await authorizations.requirementsForTemplate("tmpl_1"), requirements);
  assert.deepEqual(await authorizations.requirementsForSession("session/1"), requirements);

  const base = `/users/user_1/mcp/servers/${serverId}/authorization`;
  assert.deepEqual(described(calls), [
    `PUT ${base}`,
    `POST ${base}/refresh-catalog`,
    `DELETE ${base}`,
    `POST ${base}/oauth/start`,
    `POST ${base}/oauth/confirm`,
    "GET /users/user_1/agent-templates/tmpl_1/mcp-authorization-requirements",
    "GET /users/user_1/sessions/session%2F1/mcp-authorization-requirements",
  ]);
  assert.deepEqual(
    calls.map((call) => call.body),
    [
      { token: "end-user-token" },
      {},
      undefined,
      { returnUrl },
      { confirmation: "confirmation-1" },
      undefined,
      undefined,
    ],
  );
});

test("idempotent credential and allowlist changes are retried with one request identity, and others are not", async () => {
  const idempotent = [
    (organization) => organization.mcpServers.setAuthorization(serverId, { token: "t" }),
    (organization) => organization.mcpServers.revokeAuthorization(serverId),
    (organization) => organization.mcpServers.setOAuthReturnUrls([returnUrl]),
    (organization) => organization.user("user_1").mcpAuthorizations.setToken(serverId, "t"),
    (organization) => organization.user("user_1").mcpAuthorizations.revoke(serverId),
  ];
  for (const operation of idempotent) {
    const flaky = service((call, count) => {
      if (count === 1) throw new TypeError("socket closed");
      if (count === 2) return refusal(503, "service_unavailable");
      return answer(call);
    });
    await operation(flaky.organization);
    assert.equal(flaky.calls.length, 3);
    assert.equal(new Set(flaky.calls.map((call) => call.headers.get("x-request-id"))).size, 1);

    const down = service(() => refusal(503, "service_unavailable"));
    await assert.rejects(operation(down.organization), (error) => {
      assert(error instanceof OutcomeUnknownError);
      assert.equal(error.cause.status, 503);
      return true;
    });
    assert.equal(down.calls.length, 3);
  }

  // A change the service cannot replay is sent once; an unconfirmed one is uncertain.
  const once = [
    (organization) =>
      organization.mcpServers.create({
        displayName: "Orders",
        endpointUrl: "https://tools.example.com/mcp",
        authorizationMode: "none",
      }),
    (organization) =>
      organization.mcpServers.update(serverId, { displayName: "Desk" }, { expectedServerVersion: 1 }),
    (organization) => organization.mcpServers.enable(serverId),
    (organization) => organization.mcpServers.disable(serverId),
    (organization) => organization.mcpServers.delete(serverId),
    (organization) => organization.mcpServers.confirmOAuth(serverId, { confirmation: "c" }),
    (organization) =>
      organization.user("user_1").mcpAuthorizations.confirmOAuth(serverId, { confirmation: "c" }),
  ];
  for (const operation of once) {
    for (const failure of [
      () => refusal(503, "service_unavailable"),
      () => {
        throw new TypeError("socket closed");
      },
    ]) {
      const { organization, calls } = service(failure);
      await assert.rejects(operation(organization), OutcomeUnknownError);
      assert.equal(calls.length, 1);
    }
  }

  // Refreshing a catalog and starting OAuth are safe to repeat by hand; the SDK sends them once.
  const repeatable = [
    (organization) => organization.mcpServers.refreshCatalog(serverId),
    (organization) => organization.mcpServers.startOAuth(serverId, { returnUrl }),
    (organization) => organization.user("user_1").mcpAuthorizations.refreshCatalog(serverId),
    (organization) => organization.user("user_1").mcpAuthorizations.startOAuth(serverId, { returnUrl }),
  ];
  for (const operation of repeatable) {
    const unreachable = service(() => {
      throw new TypeError("socket closed");
    });
    await assert.rejects(operation(unreachable.organization), ConnectionError);
    assert.equal(unreachable.calls.length, 1);
  }

  const reads = [
    (organization) => organization.mcpServers.list(),
    (organization) => organization.mcpServers.getOAuthReturnUrls(),
    (organization) => organization.user("user_1").mcpAuthorizations.requirementsForTemplate("tmpl_1"),
  ];
  for (const operation of reads) {
    const flaky = service((call, count) =>
      count === 1 ? refusal(503, "service_unavailable") : answer(call),
    );
    await operation(flaky.organization);
    assert.equal(flaky.calls.length, 2);
  }
});

test("MCP refusals keep the service's codes and details, and a failed discovery is a definite answer", async () => {
  const servers = (organization) => organization.mcpServers;
  const user = (organization) => organization.user("user_1").mcpAuthorizations;
  const cases = [
    [(o) => servers(o).setAuthorization(serverId, { token: "t" }), 400, "mcp_credential_rejected", { reason: "insufficient_scope", requiredScope: "orders:read" }, TiDBLinkApiError],
    [(o) => user(o).setToken(serverId, "t"), 409, "mcp_authorization_mode_mismatch", undefined, ConflictError],
    [(o) => user(o).startOAuth(serverId, { returnUrl: "https://elsewhere.example.com/" }), 400, "validation_error", { reason: "return_url_not_allowed" }, TiDBLinkApiError],
    [(o) => user(o).startOAuth(serverId, { returnUrl }), 409, "mcp_oauth_unavailable", { reason: "callback_unconfigured" }, ConflictError],
    [(o) => servers(o).startOAuth(serverId, { returnUrl }), 502, "mcp_oauth_unavailable", { reason: "authorization_server_unavailable" }, TiDBLinkApiError],
    [(o) => user(o).confirmOAuth(serverId, { confirmation: "used" }), 400, "mcp_oauth_confirmation_invalid", undefined, TiDBLinkApiError],
    [(o) => servers(o).refreshCatalog(serverId), 502, "mcp_catalog_discovery_failed", { reason: "timeout" }, TiDBLinkApiError],
    [(o) => user(o).refreshCatalog(serverId), 502, "mcp_catalog_discovery_failed", { reason: "unauthorized" }, TiDBLinkApiError],
    [(o) => user(o).refreshCatalog(serverId), 409, "validation_error", undefined, ConflictError],
    [(o) => servers(o).update(serverId, { displayName: "Desk" }, { expectedServerVersion: 1 }), 409, "mcp_server_version_conflict", undefined, ConflictError],
    [(o) => servers(o).create({ displayName: "Orders", endpointUrl: "https://tools.example.com/mcp", authorizationMode: "none" }), 409, "mcp_server_name_conflict", undefined, ConflictError],
    [(o) => servers(o).delete(serverId), 409, "mcp_server_delete_blocked", { templates: [{ templateId: "tmpl_1", templateName: "Orders" }] }, ConflictError],
    [(o) => servers(o).get(serverId), 404, "resource_not_found", undefined, TiDBLinkApiError],
    [(o) => user(o).requirementsForTemplate("tmpl_1"), 404, "agent_template_unavailable", undefined, TiDBLinkApiError],
    [(o) => user(o).requirementsForSession("session_1"), 404, "session_not_found", undefined, TiDBLinkApiError],
    [(o) => servers(o).list(), 403, "auth_kind_forbidden", undefined, TiDBLinkApiError],
  ];
  for (const [operation, status, code, details, ErrorClass] of cases) {
    const { organization, calls } = service(() => refusal(status, code, details));
    await assert.rejects(operation(organization), (error) => {
      assert(error instanceof ErrorClass, code);
      assert(!(error instanceof OutcomeUnknownError), code);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.deepEqual(error.details, details);
      return true;
    });
    assert.equal(calls.length, 1, code);
  }
});

test("a message that would start a Turn without a usable MCP Authorization is a ConflictError naming the registrations", async () => {
  const details = {
    registrations: [{ serverId, owner: "end_user", reason: "missing" }],
  };
  const { organization, calls } = service(() => refusal(409, "mcp_authorization_required", details));
  const session = organization.user("user_1").session("session_1");
  await assert.rejects(
    session.submitMessage({ clientEventId: "message-1", text: "Where is my order?" }),
    (error) => {
      assert(error instanceof ConflictError);
      assert.equal(error.code, "mcp_authorization_required");
      assert.deepEqual(error.details, details);
      return true;
    },
  );
  assert.equal(calls.length, 1);
});

test("MCP inputs are checked before any request", async () => {
  const { organization, calls } = service(answer);
  const servers = organization.mcpServers;
  const user = organization.user("user_1").mcpAuthorizations;
  const valid = {
    displayName: "Orders",
    endpointUrl: "https://tools.example.com/mcp",
    authorizationMode: "none",
  };
  const refused = [
    () => servers.get(""),
    () => servers.get(undefined),
    () => servers.create({ ...valid, displayName: "" }),
    () => servers.create({ displayName: "Orders", endpointUrl: valid.endpointUrl }),
    () => servers.create({ ...valid, oauthClient: null }),
    () => servers.create({ ...valid, oauthClient: { clientId: "c" } }),
    () => servers.create({ ...valid, scope: "personal" }),
    () => servers.create(valid, { idempotencyKey: "k" }),
    () => servers.update(serverId, {}, { expectedServerVersion: 1 }),
    () => servers.update(serverId, { displayName: "Desk" }, {}),
    () => servers.update(serverId, { displayName: "Desk" }, { expectedServerVersion: 0 }),
    () => servers.update(serverId, { displayName: "Desk" }, { expectedServerVersion: "1" }),
    () => servers.enable(serverId, { expectedServerVersion: 1.5 }),
    () => servers.disable(serverId, { ifMatch: "1" }),
    () => servers.setAuthorization(serverId, {}),
    () => servers.setAuthorization(serverId, { token: "" }),
    () => servers.setAuthorization(serverId, { token: "t", clientId: "c" }),
    () => servers.setAuthorization(serverId, { clientId: "c" }),
    () => servers.startOAuth(serverId, {}),
    () => servers.confirmOAuth(serverId, { confirmation: "" }),
    () => servers.setOAuthReturnUrls(returnUrl),
    () => servers.setOAuthReturnUrls([new URL(returnUrl)]),
    () => user.setToken(serverId, ""),
    () => user.setToken(serverId, { token: "t" }),
    () => user.startOAuth(serverId, { returnUrl, userId: "user_2" }),
    () => user.confirmOAuth(serverId, "confirmation-1"),
    () => user.requirementsForTemplate(" tmpl_1"),
    () => user.requirementsForSession(""),
  ];
  for (const operation of refused) await assert.rejects(operation(), TypeError);
  assert.equal(calls.length, 0);
});

test("an unusable answer to a change is an uncertain outcome", async () => {
  const { organization, calls } = service(() => json({}));
  const user = organization.user("user_1").mcpAuthorizations;
  for (const operation of [
    () =>
      organization.mcpServers.create({
        displayName: "Orders",
        endpointUrl: "https://tools.example.com/mcp",
        authorizationMode: "none",
      }),
    () => organization.mcpServers.update(serverId, { displayName: "Desk" }, { expectedServerVersion: 1 }),
    () => organization.mcpServers.enable(serverId),
    () => organization.mcpServers.setAuthorization(serverId, { token: "t" }),
    () => organization.mcpServers.confirmOAuth(serverId, { confirmation: "c" }),
    () => organization.mcpServers.setOAuthReturnUrls([returnUrl]),
    () => user.setToken(serverId, "t"),
    () => user.confirmOAuth(serverId, { confirmation: "c" }),
  ])
    await assert.rejects(operation(), OutcomeUnknownError);
  assert.equal(calls.length, 8);
});

test("readMcpOAuthReturn reads what the service added to a return URL", () => {
  const pending = { status: "pending_confirmation", serverId, confirmation: "c-1" };
  const query = `mcpOAuth=pending_confirmation&serverId=${serverId}&confirmation=c-1`;
  // The application's own query is kept beside the service's parameters.
  const url = `${returnUrl}?state=app-state&${query}`;
  assert.deepEqual(readMcpOAuthReturn(url), pending);
  assert.deepEqual(readMcpOAuthReturn(new URL(url)), pending);
  assert.deepEqual(readMcpOAuthReturn(new URL(url).searchParams), pending);
  assert.deepEqual(readMcpOAuthReturn(`?${query}`), pending);
  // Node's request.url is the request target: a path with its query.
  assert.deepEqual(readMcpOAuthReturn(`/integrations/mcp/return?state=app-state&${query}#top`), pending);
  assert.deepEqual(readMcpOAuthReturn(query), pending);
  assert.deepEqual(
    readMcpOAuthReturn({ state: "app-state", mcpOAuth: "pending_confirmation", serverId, confirmation: "c-1" }),
    pending,
  );
  assert.deepEqual(
    readMcpOAuthReturn(`${returnUrl}?mcpOAuth=failed&serverId=${serverId}&reason=access_denied`),
    { status: "failed", serverId, reason: "access_denied" },
  );
  assert.deepEqual(
    readMcpOAuthReturn({ mcpOAuth: ["failed"], serverId: [serverId], reason: ["token_rejected"] }),
    { status: "failed", serverId, reason: "token_rejected" },
  );

  for (const notAReturn of [
    returnUrl,
    "",
    {},
    `mcpOAuth=authorized&serverId=${serverId}`,
    `mcpOAuth=pending_confirmation&serverId=${serverId}`,
    `mcpOAuth=pending_confirmation&confirmation=c-1`,
    `mcpOAuth=pending_confirmation&serverId=&confirmation=c-1`,
    `mcpOAuth=failed&serverId=${serverId}`,
    `${query}&confirmation=c-2`,
    `${query}&reason=access_denied`,
    `mcpOAuth=failed&serverId=${serverId}&reason=x&confirmation=c-1`,
    { mcpOAuth: "pending_confirmation", serverId, confirmation: ["c-1", "c-2"] },
    { mcpOAuth: "pending_confirmation", serverId, confirmation: 1 },
  ])
    assert.equal(readMcpOAuthReturn(notAReturn), null, JSON.stringify(notAReturn));
  for (const invalid of [undefined, null, 1, ["mcpOAuth=failed"]])
    assert.throws(() => readMcpOAuthReturn(invalid), TypeError);
});
