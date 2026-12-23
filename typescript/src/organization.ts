import {
  usageQuery,
  userUsagePath,
  type OrganizationUserUsageOptions,
  type OrganizationUserUsageDetailsOptions,
  type OrganizationUserUsageSummary,
  type OrganizationUserUsageDetails,
} from "./usage.js";
import { EndUserClient } from "./user.js";
import { Templates } from "./templates.js";
import { Skills } from "./skills.js";
import { Connectors } from "./connectors.js";
import { EndUserVariables } from "./end-user-variables.js";
import { McpServerRegistrations } from "./mcp.js";
import {
  serveConnector,
  type ServeConnectorOptions,
  type ServedConnector,
} from "./connector-serve.js";
import { OutcomeUnknownError } from "./errors.js";
import { BackendConnectionPool } from "./backend-pool.js";
import type { WebSocketConstructor } from "./backend-connection.js";
import {
  HttpClient,
  normalizeBaseUrl,
  type FetchFunction,
  isOrganizationApiKey,
  requireKnownKeys,
  requestOptions,
} from "./http.js";

export interface OrganizationClientOptions {
  baseUrl: string;
  apiKey: string;
  /**
   * Replaces the global `fetch` for every HTTP request the client makes,
   * including audio Turn streams and file transfers; Backend Connections use
   * `WebSocket`. Use it for proxies, custom agents,
   * instrumentation or tests. Defaults to `globalThis.fetch`.
   */
  fetch?: FetchFunction;
  /**
   * WebSocket constructor for Backend Connections (`session.connect()`).
   * Defaults to the global `WebSocket` of Node.js 22, which sends the
   * Organization API Key in the upgrade's Authorization header. A
   * replacement must accept `new WebSocket(url, { protocols, headers })`.
   */
  WebSocket?: WebSocketConstructor;
}

export interface Organization {
  organizationId: string;
  slug: string;
  name: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EndUser {
  userId: string;
  organizationId: string;
  displayName: string | null;
  externalId: string | null;
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
}

export interface CreateEndUserInput {
  displayName?: string;
  /**
   * Your application's identity for this End User. Creation with an
   * externalId is idempotent: when an End User of this Organization already
   * has exactly this externalId, the service returns it unchanged and ignores
   * the other fields. Without one, every call creates a new End User.
   */
  externalId?: string;
}

export interface RequestOptions {
  requestId?: string;
  signal?: AbortSignal;
}

/** Customer operations authorized by an Organization API Key. */
export class OrganizationClient {
  readonly #http: HttpClient;
  readonly #backend: BackendConnectionPool;
  readonly #templates: Templates;
  readonly #skills: Skills;
  readonly #connectors: Connectors;
  readonly #endUserVariables: EndUserVariables;
  readonly #mcpServers: McpServerRegistrations;

  /** Organization Agent Templates. */
  get templates(): Templates {
    return this.#templates;
  }

  /** Organization Skills that Templates reference. */
  get skills(): Skills {
    return this.#skills;
  }

  /** Read the Organization's Connectors. Serve one with `serveConnector`. */
  get connectors(): Connectors {
    return this.#connectors;
  }

  /**
   * End User Variables that Template `instructions` reference as
   * `{{user:<name>}}`. Write each End User's values with `user(userId).variables`.
   */
  get endUserVariables(): EndUserVariables {
    return this.#endUserVariables;
  }

  /**
   * MCP Server Registrations, which Templates reference in `content.tools.mcp`,
   * the Organization's MCP Authorization of each and the OAuth return URL
   * allowlist. Each End User's own are under `user(userId).mcpAuthorizations`.
   */
  get mcpServers(): McpServerRegistrations {
    return this.#mcpServers;
  }

  constructor(options: OrganizationClientOptions) {
    requireKnownKeys(
      options,
      ["baseUrl", "apiKey", "fetch", "WebSocket"],
      "OrganizationClient options",
    );
    if (!isOrganizationApiKey(options.apiKey)) {
      throw new TypeError(
        "OrganizationClient requires an Organization API Key",
      );
    }
    if (options.WebSocket !== undefined && typeof options.WebSocket !== "function")
      throw new TypeError("WebSocket must be a constructor");
    this.#backend = new BackendConnectionPool({
      baseUrl: normalizeBaseUrl(options.baseUrl),
      apiKey: options.apiKey,
      WebSocket: options.WebSocket,
    });
    this.#http = new HttpClient({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      fetch: options.fetch,
      backend: this.#backend,
    });
    this.#templates = new Templates(this.#http);
    this.#skills = new Skills(this.#http);
    this.#connectors = new Connectors(this.#http);
    this.#endUserVariables = new EndUserVariables(this.#http);
    this.#mcpServers = new McpServerRegistrations(this.#http);
  }

  /**
   * Close every Session connection opened through this client and stop
   * serving its Connectors, both with reason `closed`, and close its Backend
   * Connections. Later `connect()` and `serveConnector()` calls are refused;
   * REST calls keep working.
   */
  close(): Promise<void> {
    return this.#backend.close();
  }

  /**
   * Serve a Connector's functions from this process over its Backend
   * Connections, creating the Organization's Connector with this name if it
   * has none. Sessions whose Template references `connectorId` call them as
   * `mcp_<name>__<function>`, from any End User's Session, with the same claim,
   * deadline and result rules as Client Tools. Serving keeps a connection open
   * until `close()`.
   */
  serveConnector(options: ServeConnectorOptions): Promise<ServedConnector> {
    return serveConnector(this.#backend, options);
  }

  /** Select the End User who owns the resources; the Organization API Key remains the caller. */
  user(userId: string): EndUserClient {
    return new EndUserClient(this.#http.forUser(userId));
  }

  getUserUsage(
    userId: string,
    options: OrganizationUserUsageOptions,
  ): Promise<OrganizationUserUsageSummary> {
    const path = userUsagePath(userId, options);
    return this.#http.get(
      `${path}${usageQuery(options, ["from", "to", "interval", "templateId", "tagKey", "tagValue"])}`,
      options,
    );
  }

  getUserUsageDetails(
    userId: string,
    options: OrganizationUserUsageDetailsOptions,
  ): Promise<OrganizationUserUsageDetails> {
    const path = userUsagePath(userId, options);
    return this.#http.get(
      `${path}/details${usageQuery(options, ["from", "to", "kind", "limit", "cursor", "templateId", "tagKey", "tagValue"])}`,
      options,
    );
  }

  async getOrganization(options?: RequestOptions): Promise<Organization> {
    const response = await this.#http.get<{ organization: Organization }>(
      "",
      requestOptions(options),
    );
    return response.organization;
  }

  /**
   * Create an End User, or return the existing one with the same externalId.
   * Calls with an externalId are retried automatically and are safe to repeat
   * after an uncertain outcome. An externalId that only differs by case or
   * accents from an existing one is refused with a ConflictError.
   */
  async createEndUser(
    input: CreateEndUserInput = {},
    options?: RequestOptions,
  ): Promise<EndUser> {
    requireKnownKeys(input, ["displayName", "externalId"], "End User input");
    const result = await this.#http.postResponse<{ user?: EndUser }>(
      "/users",
      {
        ...(input.displayName === undefined
          ? {}
          : { displayName: input.displayName }),
        ...(input.externalId === undefined
          ? {}
          : { externalId: input.externalId }),
      },
      {
        ...requestOptions(options),
        outcomeUnknown: true,
        idempotent: input.externalId !== undefined,
      },
    );
    if (
      !result.data?.user ||
      typeof result.data.user.userId !== "string" ||
      !result.data.user.userId
    ) {
      throw new OutcomeUnknownError(
        "End User creation returned no usable User; repeat it with the same externalId",
        {
          requestId: result.requestId,
        },
      );
    }
    return result.data.user;
  }

  async listEndUsers(options?: RequestOptions): Promise<EndUser[]> {
    const response = await this.#http.get<{ users: EndUser[] }>(
      "/users",
      requestOptions(options),
    );
    return response.users;
  }

  async getEndUser(userId: string, options?: RequestOptions): Promise<EndUser> {
    const response = await this.#http.get<{ user: EndUser }>(
      `/users/${encodeURIComponent(userId)}`,
      requestOptions(options),
    );
    return response.user;
  }

  /**
   * Delete an End User and everything it owns: Sessions, files, Schedulers,
   * variable values, MCP Authorizations and API Keys. This cannot be undone.
   * Access ends at once and running Turns are stopped; the stored content is
   * erased in the background. Usage and audit records stay, without content.
   * The externalId can then be used again and creates a new End User. Deletion
   * is retried automatically and is safe to repeat, also after an
   * `OutcomeUnknownError`.
   */
  async deleteEndUser(userId: string, options?: RequestOptions): Promise<void> {
    await this.#http.response(`/users/${encodeURIComponent(userId)}`, {
      ...requestOptions(options),
      method: "DELETE",
      retry: "safe",
      outcomeUnknown: true,
    });
  }
}
