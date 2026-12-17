import { OutcomeUnknownError } from "./errors.js";
import {
  HttpClient,
  requestOptions,
  requireKnownKeys,
  requireTemplateId,
  type HttpResult,
} from "./http.js";
import type { RequestOptions } from "./organization.js";

/**
 * How a registration authenticates, which also fixes whose MCP Authorization
 * it uses: none, the Organization's (static token, OAuth client credentials or
 * OAuth), or each End User's own (static token or OAuth).
 */
export type McpAuthorizationMode =
  | "none"
  | "organization_static_token"
  | "end_user_static_token"
  | "organization_client_credentials"
  | "organization_oauth"
  | "end_user_oauth";

/** The tools, resource support and instructions last listed under one MCP Authorization. */
export interface McpCatalog {
  /** When the server's tools were last listed, by discovery or before a call. */
  discoveredAt: string;
  /** The names of `tools`, in the same order. */
  toolNames: string[];
  /** In the server's order; a description is cut to 1024 UTF-8 bytes for reading. */
  tools: { name: string; description: string | null }[];
  /** The server's instructions for its tools, or null when it gave none. */
  instructions: string | null;
  supportsResources: boolean;
}

/** Why the last catalog discovery under an authorization failed. */
export interface McpCatalogFailure {
  failedAt: string;
  reason:
    | "unauthorized"
    | "forbidden"
    | "insufficient_scope"
    | "timeout"
    | "unreachable"
    | "token_unavailable"
    | "invalid_response";
}

interface McpAuthorizationBase {
  state: "usable" | "invalid" | "revoked";
  /** Why an invalid authorization stopped being usable; null otherwise. */
  invalidReason:
    | "endpoint_changed"
    | "mode_changed"
    | "unauthorized"
    | "forbidden"
    | "insufficient_scope"
    | "token_rejected"
    | "client_changed"
    | null;
  /** The scope the server required when it refused the credential with `insufficient_scope`. */
  requiredScope: string | null;
  hasCredential: boolean;
  /** The catalog new Runs copy; null until a discovery succeeds. */
  catalog: McpCatalog | null;
  /** The last failed discovery; null once one succeeds or the authorization changes. */
  catalogFailure: McpCatalogFailure | null;
  updatedAt: string;
}

/** The Organization's MCP Authorization of a registration. Its credential is write-only. */
export interface OrganizationMcpAuthorization extends McpAuthorizationBase {
  owner: { kind: "organization" };
  /**
   * The client ID of the OAuth client credentials in mode
   * `organization_client_credentials`; null otherwise.
   */
  clientId: string | null;
}

/** One End User's MCP Authorization of a registration. Its credential is write-only. */
export interface EndUserMcpAuthorization extends McpAuthorizationBase {
  owner: { kind: "end_user" };
}

/** The Organization's record of one Remote MCP Server and how Agent Service connects to it. */
export interface McpServerRegistration {
  serverId: string;
  organizationId: string;
  displayName: string;
  endpointUrl: string;
  endpointVersion: number;
  transport: "streamable_http";
  authorizationMode: McpAuthorizationMode;
  status: "enabled" | "disabled";
  /** Pass it as `expectedServerVersion` to change the registration. */
  serverVersion: number;
  createdByUserId: string | null;
  createdByPlatformAccountId: string | null;
  createdByOrganizationMemberId: string | null;
  createdAt: string;
  updatedAt: string;
  /** The protocol era last detected at the endpoint; diagnostic only. */
  observation: { era: "modern" | "legacy"; protocolVersion: string } | null;
  /** The pre-registered OAuth client, by its client ID; its secret is write-only. */
  oauthClient: { clientId: string } | null;
  /**
   * The Organization's MCP Authorization; null while it has none, and always
   * in modes `end_user_static_token` and `end_user_oauth`, where each End User
   * holds their own.
   */
  authorization: OrganizationMcpAuthorization | null;
}

/**
 * An OAuth client you registered with the service's authorization server, for
 * modes `organization_oauth` and `end_user_oauth`. Register Agent Service's
 * callback, `https://<PUBLIC_API_URL host>/api/v1/mcp/oauth/callback`, as one
 * of its redirect URIs. The secret is write-only.
 */
export interface McpOAuthClientInput {
  clientId: string;
  clientSecret: string;
}

export interface CreateMcpServerRegistrationInput {
  /** Unique in the Organization. */
  displayName: string;
  /** An HTTPS URL without credentials or fragment; several registrations may share one. */
  endpointUrl: string;
  authorizationMode: McpAuthorizationMode;
  oauthClient?: McpOAuthClientInput;
}

/**
 * At least one field. Changing the endpoint, the mode or the OAuth client's
 * `clientId` invalidates the registration's MCP Authorizations; `oauthClient:
 * null` removes the pre-registered client.
 */
export interface UpdateMcpServerRegistrationInput {
  displayName?: string;
  endpointUrl?: string;
  authorizationMode?: McpAuthorizationMode;
  oauthClient?: McpOAuthClientInput | null;
}

export interface UpdateMcpServerRegistrationOptions extends RequestOptions {
  /**
   * The `serverVersion` you read. A registration changed since then is
   * refused with `mcp_server_version_conflict`.
   */
  expectedServerVersion: number;
}

export interface McpServerStatusOptions extends RequestOptions {
  /** When present, the change applies only at this `serverVersion`. */
  expectedServerVersion?: number;
}

/**
 * The Organization's credential: a static token in mode
 * `organization_static_token`, or OAuth client credentials in mode
 * `organization_client_credentials`.
 */
export type OrganizationMcpCredential =
  | { token: string; clientId?: never; clientSecret?: never }
  | { clientId: string; clientSecret: string; token?: never };

export interface McpOAuthStartInput {
  /**
   * Where the browser returns after consent: its origin and path must match an
   * entry of the Organization's return URL allowlist. Its query is kept, and
   * Agent Service adds `mcpOAuth`, `serverId` and `confirmation` or `reason`.
   */
  returnUrl: string;
}

/** Where to send the browser. */
export interface McpOAuthStart {
  authorizationUrl: string;
  /** The callback accepts the authorization until then, ten minutes ahead. */
  expiresAt: string;
}

export interface McpOAuthConfirmInput {
  /** The one-time `confirmation` the browser returned with; see `readMcpOAuthReturn`. */
  confirmation: string;
}

/** Why `mcp_authorization_required` names a registration. */
export type McpAuthorizationRequiredReason =
  | "missing"
  | "invalid"
  | "revoked"
  | "insufficient_scope"
  | "catalog_unavailable";

/** A registration a Turn needs whose MCP Authorization is not usable. */
export interface McpAuthorizationRequiredRegistration {
  serverId: string;
  /** Whose MCP Authorization the registration's mode uses. */
  owner: "organization" | "end_user";
  reason: McpAuthorizationRequiredReason;
}

/**
 * The `details` of a `mcp_authorization_required` refusal: a `ConflictError`
 * (409) when a message would start a Turn, or a failed Turn's `failure`.
 */
export interface McpAuthorizationRequiredDetails {
  registrations: McpAuthorizationRequiredRegistration[];
}

/** What one referenced registration needs before the End User's next Turn. */
export interface McpAuthorizationRequirement {
  serverId: string;
  /** `unavailable` for a deleted registration, whose mode, owner and status read null. */
  registrationStatus: "enabled" | "disabled" | "unavailable";
  authorizationMode: McpAuthorizationMode | null;
  /** Whose MCP Authorization the mode uses. */
  owner: "organization" | "end_user" | null;
  /** `usable`, or the reason `mcp_authorization_required` would name. */
  authorizationStatus: "usable" | McpAuthorizationRequiredReason | null;
  /**
   * `end_user` when the End User's own authorization makes it ready,
   * `organization` when it needs Organization authority; null when ready.
   */
  satisfiedBy: "organization" | "end_user" | null;
}

export interface McpAuthorizationRequirements {
  /** True exactly when Turn admission would refuse no new Turn for MCP. */
  ready: boolean;
  /** Every referenced registration, in `serverId` order. */
  registrations: McpAuthorizationRequirement[];
}

/** What the service added to your return URL after the End User's consent. */
export type McpOAuthReturn =
  | {
      status: "pending_confirmation";
      serverId: string;
      /** Confirm it for the End User signed in to your application. */
      confirmation: string;
    }
  | {
      status: "failed";
      serverId: string;
      /** For example `access_denied`, `token_rejected` or `registration_changed`. */
      reason: string;
    };

const requireId = (value: unknown, label: string, kind: string): string => {
  if (typeof value !== "string" || !value)
    throw new TypeError(`${label} requires ${kind}`);
  return value;
};

const serverPath = (serverId: unknown, label: string): string =>
  `/mcp/servers/${encodeURIComponent(requireId(serverId, label, "an MCP server ID"))}`;

const requireText = (value: unknown, field: string, label: string): string => {
  if (typeof value !== "string" || !value)
    throw new TypeError(`${label}.${field} must be a non-empty string`);
  return value;
};

const requireVersion = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new TypeError(`${label} expectedServerVersion must be a positive integer`);
  return value as number;
};

const oauthClientBody = (value: unknown, label: string): McpOAuthClientInput => {
  requireKnownKeys(value, ["clientId", "clientSecret"], `${label}.oauthClient`);
  const client = value as McpOAuthClientInput;
  return {
    clientId: requireText(client.clientId, "oauthClient.clientId", label),
    clientSecret: requireText(client.clientSecret, "oauthClient.clientSecret", label),
  };
};

/** The registration fields of `input` that are present, checked by type. */
const registrationBody = (
  input: UpdateMcpServerRegistrationInput,
  label: string,
): Record<string, unknown> => {
  requireKnownKeys(
    input,
    ["displayName", "endpointUrl", "authorizationMode", "oauthClient"],
    label,
  );
  const body: Record<string, unknown> = {};
  for (const field of ["displayName", "endpointUrl", "authorizationMode"] as const)
    if (input[field] !== undefined) body[field] = requireText(input[field], field, label);
  if (input.oauthClient === null) body.oauthClient = null;
  else if (input.oauthClient !== undefined)
    body.oauthClient = oauthClientBody(input.oauthClient, label);
  return body;
};

const statusOptions = (
  options: McpServerStatusOptions = {},
  label: string,
): { body: { expectedServerVersion?: number }; request: RequestOptions } => {
  requireKnownKeys(
    options,
    ["expectedServerVersion", "requestId", "signal"],
    `${label} options`,
  );
  const { expectedServerVersion, ...request } = options;
  return {
    body:
      expectedServerVersion === undefined
        ? {}
        : { expectedServerVersion: requireVersion(expectedServerVersion, label) },
    request,
  };
};

const credentialBody = (credential: unknown): OrganizationMcpCredential => {
  const label = "MCP Authorization credential";
  if (typeof credential === "object" && credential !== null && "token" in credential) {
    requireKnownKeys(credential, ["token"], label);
    return { token: requireText((credential as { token: unknown }).token, "token", label) };
  }
  requireKnownKeys(credential, ["clientId", "clientSecret"], label);
  const { clientId, clientSecret } = credential as Record<string, unknown>;
  if (clientId === undefined && clientSecret === undefined)
    throw new TypeError(`${label} requires a token, or a clientId and clientSecret`);
  return {
    clientId: requireText(clientId, "clientId", label),
    clientSecret: requireText(clientSecret, "clientSecret", label),
  };
};

const startBody = (input: McpOAuthStartInput, label: string) => {
  requireKnownKeys(input, ["returnUrl"], label);
  return { returnUrl: requireText(input.returnUrl, "returnUrl", label) };
};

const confirmBody = (input: McpOAuthConfirmInput, label: string) => {
  requireKnownKeys(input, ["confirmation"], label);
  return { confirmation: requireText(input.confirmation, "confirmation", label) };
};

const registrationReceipt = (
  result: HttpResult<McpServerRegistration | undefined>,
  missing: string,
): McpServerRegistration => {
  const registration = result.data;
  if (
    typeof registration?.serverId !== "string" ||
    !registration.serverId ||
    !Number.isSafeInteger(registration.serverVersion)
  )
    throw new OutcomeUnknownError(missing, { requestId: result.requestId });
  return registration;
};

const authorizationReceipt = <T extends McpAuthorizationBase>(
  result: HttpResult<{ authorization?: T } | undefined>,
  missing: string,
): T => {
  const authorization = result.data?.authorization;
  if (typeof authorization?.state !== "string" || !authorization.state)
    throw new OutcomeUnknownError(missing, { requestId: result.requestId });
  return authorization;
};

const returnUrlsReceipt = (
  result: HttpResult<{ returnUrls?: string[] } | undefined>,
): string[] => {
  const returnUrls = result.data?.returnUrls;
  if (!Array.isArray(returnUrls))
    throw new OutcomeUnknownError(
      "Return URL allowlist replacement returned no usable allowlist; read it before replacing it again",
      { requestId: result.requestId },
    );
  return returnUrls;
};

/** Start an OAuth authorization: never repeated automatically, and safe to start again. */
const startOAuth = async (
  http: HttpClient,
  path: string,
  input: McpOAuthStartInput,
  options: RequestOptions | undefined,
): Promise<McpOAuthStart> =>
  http.post(`${path}/authorization/oauth/start`, startBody(input, "MCP OAuth start"), {
    ...requestOptions(options),
  });

/**
 * The Organization's MCP Server Registrations, its MCP Authorization of each,
 * and the return URL allowlist of OAuth flows your Application Server starts.
 * Each End User's own authorizations are under
 * `organization.user(userId).mcpAuthorizations`.
 */
export class McpServerRegistrations {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  async list(options?: RequestOptions): Promise<McpServerRegistration[]> {
    const response = await this.#http.get<{ servers: McpServerRegistration[] }>(
      "/mcp/servers",
      requestOptions(options),
    );
    return response.servers;
  }

  async get(serverId: string, options?: RequestOptions): Promise<McpServerRegistration> {
    return this.#http.get(
      serverPath(serverId, "MCP server read"),
      requestOptions(options),
    );
  }

  /**
   * Register a Remote MCP Server, enabled. Mode `none` is usable at once and
   * its catalog is discovered now; other modes become usable when their
   * authorization is set. A lost answer is not repeated: list the
   * registrations and look for the display name before creating it again.
   */
  async create(
    input: CreateMcpServerRegistrationInput,
    options?: RequestOptions,
  ): Promise<McpServerRegistration> {
    const label = "MCP server creation";
    const body = registrationBody(input, label);
    for (const field of ["displayName", "endpointUrl", "authorizationMode"])
      if (body[field] === undefined) throw new TypeError(`${label} requires ${field}`);
    if (body.oauthClient === null)
      throw new TypeError(`${label}.oauthClient must be an object`);
    return registrationReceipt(
      await this.#http.postResponse<McpServerRegistration>("/mcp/servers", body, {
        ...requestOptions(options),
        outcomeUnknown: true,
      }),
      "MCP server creation returned no usable registration; list the registrations before creating it again",
    );
  }

  /**
   * Change the display name, endpoint, mode or OAuth client at
   * `expectedServerVersion`. A lost answer is not repeated: read the
   * registration before changing it again.
   */
  async update(
    serverId: string,
    input: UpdateMcpServerRegistrationInput,
    options: UpdateMcpServerRegistrationOptions,
  ): Promise<McpServerRegistration> {
    const label = "MCP server update";
    const path = serverPath(serverId, label);
    const body = registrationBody(input, label);
    if (!Object.keys(body).length)
      throw new TypeError(`${label} requires at least one field`);
    requireKnownKeys(
      options,
      ["expectedServerVersion", "requestId", "signal"],
      `${label} options`,
    );
    const { expectedServerVersion, ...request } = options;
    return registrationReceipt(
      await this.#http.patchResponse<McpServerRegistration>(
        path,
        { expectedServerVersion: requireVersion(expectedServerVersion, label), ...body },
        { ...requestOptions(request), outcomeUnknown: true },
      ),
      "MCP server update returned no usable registration; read it before changing it again",
    );
  }

  /** Let Template saves, Sessions and Turns use the registration again. */
  async enable(
    serverId: string,
    options?: McpServerStatusOptions,
  ): Promise<McpServerRegistration> {
    return this.#setStatus(serverId, "enable", options);
  }

  /**
   * An emergency stop: Template saves, Session creation and Turns that
   * reference the registration are refused, and running Runs call it no more.
   */
  async disable(
    serverId: string,
    options?: McpServerStatusOptions,
  ): Promise<McpServerRegistration> {
    return this.#setStatus(serverId, "disable", options);
  }

  async #setStatus(
    serverId: string,
    change: "enable" | "disable",
    options: McpServerStatusOptions | undefined,
  ): Promise<McpServerRegistration> {
    const label = change === "enable" ? "MCP server enabling" : "MCP server disabling";
    const path = serverPath(serverId, label);
    const { body, request } = statusOptions(options, label);
    return registrationReceipt(
      await this.#http.postResponse<McpServerRegistration>(`${path}/${change}`, body, {
        ...requestOptions(request),
        outcomeUnknown: true,
      }),
      `${label} returned no usable registration; read it before changing it again`,
    );
  }

  /**
   * Delete a registration no unarchived Template references, with its MCP
   * Authorizations. While one does, `mcp_server_delete_blocked` (409) lists
   * them in `details.templates`. A lost answer is not repeated: a read that
   * answers `resource_not_found` shows it was deleted.
   */
  async delete(serverId: string, options?: RequestOptions): Promise<void> {
    const path = serverPath(serverId, "MCP server deletion");
    await this.#http.deleteResponse(path, {
      ...requestOptions(options),
      outcomeUnknown: true,
    });
  }

  /**
   * Discover the catalog of the Organization's MCP Authorization again. A
   * failed discovery is refused with `mcp_catalog_discovery_failed` (502) and
   * keeps the catalog read before. Safe to repeat; not retried automatically.
   */
  async refreshCatalog(
    serverId: string,
    options?: RequestOptions,
  ): Promise<McpServerRegistration> {
    const path = serverPath(serverId, "MCP catalog refresh");
    return this.#http.post(`${path}/refresh-catalog`, {}, requestOptions(options));
  }

  /**
   * Set or replace the Organization's static token or OAuth client
   * credentials. The catalog is discovered with them before they are saved: a
   * credential the server refuses is refused with `mcp_credential_rejected`
   * (400, with `details.reason`) and the one in use stays. Retried
   * automatically and safe to repeat.
   */
  async setAuthorization(
    serverId: string,
    credential: OrganizationMcpCredential,
    options?: RequestOptions,
  ): Promise<OrganizationMcpAuthorization> {
    const path = serverPath(serverId, "MCP Authorization change");
    const body = credentialBody(credential);
    return authorizationReceipt(
      await this.#http.response<{ authorization?: OrganizationMcpAuthorization }>(
        `${path}/authorization`,
        {
          ...requestOptions(options),
          method: "PUT",
          body,
          retry: "safe",
          outcomeUnknown: true,
        },
      ),
      "MCP Authorization change returned no usable authorization; set it again",
    );
  }

  /** Revoke the Organization's credential, also when there is none. Retried automatically. */
  async revokeAuthorization(serverId: string, options?: RequestOptions): Promise<void> {
    const path = serverPath(serverId, "MCP Authorization revocation");
    await this.#http.response(`${path}/authorization`, {
      ...requestOptions(options),
      method: "DELETE",
      retry: "safe",
      outcomeUnknown: true,
    });
  }

  /**
   * Start authorizing the Organization's shared account in mode
   * `organization_oauth`. Send the browser to `authorizationUrl`; it returns
   * to `returnUrl` for `confirmOAuth`. Not retried automatically; an unused
   * start lapses, so start again after a failure.
   */
  async startOAuth(
    serverId: string,
    input: McpOAuthStartInput,
    options?: RequestOptions,
  ): Promise<McpOAuthStart> {
    return startOAuth(this.#http, serverPath(serverId, "MCP OAuth start"), input, options);
  }

  /**
   * Confirm the value the browser returned with, once you have verified that
   * the person who consented may authorize the Organization's shared account.
   * Any submission uses the value up, so a lost answer is not repeated: read
   * the registration's `authorization`, and start again if it is not usable.
   */
  async confirmOAuth(
    serverId: string,
    input: McpOAuthConfirmInput,
    options?: RequestOptions,
  ): Promise<OrganizationMcpAuthorization> {
    const path = serverPath(serverId, "MCP OAuth confirmation");
    const body = confirmBody(input, "MCP OAuth confirmation");
    return authorizationReceipt(
      await this.#http.postResponse<{ authorization?: OrganizationMcpAuthorization }>(
        `${path}/authorization/oauth/confirm`,
        body,
        { ...requestOptions(options), outcomeUnknown: true },
      ),
      "MCP OAuth confirmation returned no usable authorization; read the registration before starting again",
    );
  }

  /** The pages browsers may return to after consent. */
  async getOAuthReturnUrls(options?: RequestOptions): Promise<string[]> {
    const response = await this.#http.get<{ returnUrls: string[] }>(
      "/mcp/oauth/return-urls",
      requestOptions(options),
    );
    return response.returnUrls;
  }

  /**
   * Replace the allowlist: up to 20 absolute `https` URLs (`http` only on
   * `localhost`, `127.0.0.1` or `[::1]`) without credentials, query or
   * fragment. Retried automatically and safe to repeat.
   */
  async setOAuthReturnUrls(
    returnUrls: string[],
    options?: RequestOptions,
  ): Promise<string[]> {
    if (!Array.isArray(returnUrls) || returnUrls.some((url) => typeof url !== "string"))
      throw new TypeError("The return URL allowlist must be an array of URLs");
    return returnUrlsReceipt(
      await this.#http.response<{ returnUrls?: string[] }>("/mcp/oauth/return-urls", {
        ...requestOptions(options),
        method: "PUT",
        body: { returnUrls: [...returnUrls] },
        retry: "safe",
        outcomeUnknown: true,
      }),
    );
  }
}

/**
 * One End User's MCP Authorizations of the Organization's registrations in
 * modes `end_user_static_token` and `end_user_oauth`, and what the End User's
 * next Turn needs. Only an Organization API Key sets them.
 */
export class UserMcpAuthorizations {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /**
   * Set or replace the End User's static token in mode
   * `end_user_static_token`; their catalog is discovered with it. A failed
   * discovery leaves it usable without a catalog, and `catalogFailure` says
   * why. Retried automatically and safe to repeat.
   */
  async setToken(
    serverId: string,
    token: string,
    options?: RequestOptions,
  ): Promise<EndUserMcpAuthorization> {
    const path = serverPath(serverId, "End User MCP token change");
    if (typeof token !== "string" || !token)
      throw new TypeError("End User MCP token change requires a token");
    return authorizationReceipt(
      await this.#http.response<{ authorization?: EndUserMcpAuthorization }>(
        `${path}/authorization`,
        {
          ...requestOptions(options),
          method: "PUT",
          body: { token },
          retry: "safe",
          outcomeUnknown: true,
        },
      ),
      "End User MCP token change returned no usable authorization; set it again",
    );
  }

  /**
   * Revoke the End User's authorization, also when there is none; an OAuth
   * one's tokens are revoked at the authorization server too. Other End Users
   * are unaffected. Retried automatically.
   */
  async revoke(serverId: string, options?: RequestOptions): Promise<void> {
    const path = serverPath(serverId, "End User MCP Authorization revocation");
    await this.#http.response(`${path}/authorization`, {
      ...requestOptions(options),
      method: "DELETE",
      retry: "safe",
      outcomeUnknown: true,
    });
  }

  /**
   * Discover the End User's catalog again with their credential, for example
   * when requirements report `catalog_unavailable`. A failed discovery is
   * refused with `mcp_catalog_discovery_failed` (502). Safe to repeat; not
   * retried automatically.
   */
  async refreshCatalog(
    serverId: string,
    options?: RequestOptions,
  ): Promise<EndUserMcpAuthorization> {
    const path = serverPath(serverId, "End User MCP catalog refresh");
    const response = await this.#http.post<{ authorization: EndUserMcpAuthorization }>(
      `${path}/authorization/refresh-catalog`,
      {},
      requestOptions(options),
    );
    return response.authorization;
  }

  /**
   * Start the End User's OAuth authorization in mode `end_user_oauth`. Show
   * them `authorizationUrl`; after consent their browser returns to
   * `returnUrl`, which `readMcpOAuthReturn` reads. Not retried automatically;
   * an unused start lapses, so start again after a failure.
   */
  async startOAuth(
    serverId: string,
    input: McpOAuthStartInput,
    options?: RequestOptions,
  ): Promise<McpOAuthStart> {
    return startOAuth(this.#http, serverPath(serverId, "MCP OAuth start"), input, options);
  }

  /**
   * Confirm the value the browser returned with. Call it on the handle of the
   * End User signed in to your application, never one named by the return
   * URL: a value issued for another End User binds nobody. Any submission
   * uses the value up, so a lost answer is not repeated: read the
   * requirements, and start again if the authorization is not usable.
   */
  async confirmOAuth(
    serverId: string,
    input: McpOAuthConfirmInput,
    options?: RequestOptions,
  ): Promise<EndUserMcpAuthorization> {
    const path = serverPath(serverId, "MCP OAuth confirmation");
    const body = confirmBody(input, "MCP OAuth confirmation");
    return authorizationReceipt(
      await this.#http.postResponse<{ authorization?: EndUserMcpAuthorization }>(
        `${path}/authorization/oauth/confirm`,
        body,
        { ...requestOptions(options), outcomeUnknown: true },
      ),
      "MCP OAuth confirmation returned no usable authorization; read the requirements before starting again",
    );
  }

  /**
   * What the first Turn of a Session this End User creates from the Template
   * now would need, from local state only. Creating the Session needs no
   * authorization.
   */
  async requirementsForTemplate(
    templateId: string,
    options?: RequestOptions,
  ): Promise<McpAuthorizationRequirements> {
    requireTemplateId(templateId, "MCP authorization requirements");
    return this.#http.get(
      `/agent-templates/${encodeURIComponent(templateId)}/mcp-authorization-requirements`,
      requestOptions(options),
    );
  }

  /** What the Session's next Turn would need, for the references the Session fixed. */
  async requirementsForSession(
    sessionId: string,
    options?: RequestOptions,
  ): Promise<McpAuthorizationRequirements> {
    requireId(sessionId, "MCP authorization requirements", "a Session ID");
    return this.#http.get(
      `/sessions/${encodeURIComponent(sessionId)}/mcp-authorization-requirements`,
      requestOptions(options),
    );
  }
}

const RETURN_FIELDS = ["mcpOAuth", "serverId", "confirmation", "reason"] as const;

/** Each return field's values in `query`. */
const returnValues = (
  query: string | URL | URLSearchParams | Record<string, unknown>,
): Record<(typeof RETURN_FIELDS)[number], unknown[]> => {
  let params: URLSearchParams | undefined;
  if (query instanceof URLSearchParams) params = query;
  else if (query instanceof URL) params = query.searchParams;
  else if (typeof query === "string") {
    if (URL.canParse(query)) params = new URL(query).searchParams;
    else {
      // A request target such as `/return?mcpOAuth=…`, or the query alone.
      const fragment = query.indexOf("#");
      const target = fragment === -1 ? query : query.slice(0, fragment);
      params = new URLSearchParams(target.slice(target.indexOf("?") + 1));
    }
  } else if (typeof query !== "object" || query === null || Array.isArray(query))
    throw new TypeError(
      "The return URL query must be a URL, a query string, URLSearchParams or an object of parameters",
    );
  const values = {} as Record<(typeof RETURN_FIELDS)[number], unknown[]>;
  for (const field of RETURN_FIELDS) {
    if (params) values[field] = params.getAll(field);
    else {
      const value = (query as Record<string, unknown>)[field];
      values[field] = value === undefined ? [] : Array.isArray(value) ? value : [value];
    }
  }
  return values;
};

/**
 * Read what the service added to your return URL after an OAuth consent you
 * started: `pending_confirmation` with the `serverId` and one-time
 * `confirmation` to pass to `confirmOAuth`, or `failed` with the `serverId`
 * and a `reason`. Returns null when the query is not such a return, for
 * example a page opened directly. Accepts the whole URL, a request target such
 * as Node's `request.url`, the query string, `URLSearchParams`, or an object
 * of parameters such as a framework's parsed query. Each field must appear
 * exactly once.
 *
 * The query never says who consented: confirm for the End User signed in to
 * your application.
 */
export function readMcpOAuthReturn(
  query: string | URL | URLSearchParams | Record<string, unknown>,
): McpOAuthReturn | null {
  const values = returnValues(query);
  const one = (field: (typeof RETURN_FIELDS)[number]): string | undefined => {
    const [value, ...rest] = values[field];
    return typeof value === "string" && value && !rest.length ? value : undefined;
  };
  const status = one("mcpOAuth");
  const serverId = one("serverId");
  if (!serverId) return null;
  if (status === "pending_confirmation" && !values.reason.length) {
    const confirmation = one("confirmation");
    return confirmation ? { status, serverId, confirmation } : null;
  }
  if (status === "failed" && !values.confirmation.length) {
    const reason = one("reason");
    return reason ? { status, serverId, reason } : null;
  }
  return null;
}
