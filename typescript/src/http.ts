import type { BackendConnectionPool } from "./backend-pool.js";
import {
  TiDBLinkApiError,
  TiDBLinkError,
  ConflictError,
  ConnectionError,
  OutcomeUnknownError,
} from "./errors.js";

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

type RetryMode = "never" | "safe";

export interface RawRequestOptions extends Omit<RequestOptions, "body"> {
  body?: BodyInit;
  headers?: Record<string, string>;
}

/** The body, headers and duplex mode that send a byte array. */
export interface BytesRequest {
  body: BodyInit;
  headers: Record<string, string>;
  duplex?: "half";
}

/**
 * Streamed bodies from `bytesRequest()` whose bytes fetch has not read, as
 * `"unsent"`, or the local error that stopped one before it handed any over.
 */
const unsentBodies = new WeakMap<object, "unsent" | Error>();

/**
 * Classify a failed send of `body`: the local error that stopped it,
 * `"unsent"` when fetch failed before reading it, or undefined when some of it
 * may have been sent, as with any array body. A fetch can send only the bytes
 * it read, so an unsent body sent no body bytes and the service cannot have
 * received the complete request, even if fetch sent its headers.
 */
export const unsentBody = (body: unknown): Error | "unsent" | undefined =>
  typeof body === "object" && body !== null
    ? unsentBodies.get(body)
    : undefined;

const unsentFailures = new WeakSet<object>();
/** Record `error` as stopping an upload request before it sent any body bytes. */
export const markUnsent = <T>(error: T): T => {
  if (typeof error === "object" && error !== null) unsentFailures.add(error);
  return error;
};
/** Whether `error` stopped an upload request before it sent any body bytes. */
export const isUnsentFailure = (error: unknown): boolean =>
  typeof error === "object" && error !== null && unsentFailures.has(error);

const changedSize = () =>
  markUnsent(
    new TypeError("Upload bytes changed size after they were hashed"),
  );

/** Refuse bytes that no longer have the length that was hashed. */
export const requireHashedLength = (bytes: Uint8Array, length: number): void => {
  if (bytes.byteLength !== length) throw changedSize();
};

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  ifMatch?: string;
  requestId?: string;
  retry?: RetryMode;
  signal?: AbortSignal;
  outcomeUnknown?: boolean;
}

export interface ListOptions {
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
  requestId?: string;
}

export const paginationQuery = (options?: ListOptions): string => {
  if (options)
    requireKnownKeys(
      options,
      ["limit", "cursor", "signal", "requestId"],
      "List options",
    );
  const query = new URLSearchParams();
  if (options?.limit !== undefined) query.set("limit", String(options.limit));
  if (options?.cursor !== undefined) query.set("cursor", options.cursor);
  return query.size ? `?${query}` : "";
};

/** Check a stable command key; `label` names the operation in the error. */
export function requireCreationKey(
  value: unknown,
  label = "Creation",
): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)
  )
    throw new TypeError(
      `${label} requires a stable idempotencyKey (1-128 safe characters)`,
    );
}

/** Check a Template ID the SDK sends: 1-64 characters without surrounding whitespace. */
export function requireTemplateId(
  value: unknown,
  label: string,
): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 64 ||
    value.trim() !== value
  )
    throw new TypeError(
      `${label} requires a Template ID of 1-64 characters without surrounding whitespace`,
    );
}

/** Add an optional `templateId` filter under its wire name, `agentTemplateId`. */
export const setTemplateFilter = (
  query: URLSearchParams,
  templateId: unknown,
): void => {
  if (templateId === undefined) return;
  requireTemplateId(templateId, "The templateId filter");
  query.set("agentTemplateId", templateId);
};

export interface HttpResult<T> {
  data: T;
  etag: string | undefined;
  requestId: string;
}

export const requireEtag = <T>(result: HttpResult<T>): string => {
  if (!result.etag) {
    throw new TiDBLinkError("TiDB Link response omitted a required ETag", {
      requestId: result.requestId,
    });
  }
  return result.etag;
};

const requestId = (): string => crypto.randomUUID();
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export const sleep = (
  milliseconds: number,
  signal?: AbortSignal,
): Promise<void> => {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

const pauseBeforeRetry = async (
  milliseconds: number,
  options: RequestOptions,
  requestId: string,
): Promise<void> => {
  try {
    await sleep(milliseconds, options.signal);
  } catch (cause) {
    if (!options.outcomeUnknown) throw cause;
    throw new OutcomeUnknownError(
      "TiDB Link request outcome is unknown after local waiting stopped; recover with the same creation key",
      { requestId, cause },
    );
  }
};

const errorInput = async (
  response: Response,
  fallbackRequestId: string,
): Promise<ConstructorParameters<typeof TiDBLinkApiError>[0]> => {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    value = undefined;
  }
  const envelope = value as {
    error?: {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      requestId?: unknown;
    };
  };
  const error =
    typeof envelope?.error === "object" && envelope.error !== null
      ? envelope.error
      : undefined;
  return {
    status: response.status,
    code: typeof error?.code === "string" ? error.code : "http_error",
    message:
      typeof error?.message === "string"
        ? error.message
        : `TiDB Link request failed with status ${response.status}`,
    requestId:
      response.headers.get("x-request-id") ??
      (typeof error?.requestId === "string"
        ? error.requestId
        : fallbackRequestId),
    ...(error && "details" in error ? { details: error.details } : {}),
    ...(response.headers.has("retry-after")
      ? { retryAfter: response.headers.get("retry-after")! }
      : {}),
  };
};

/** The service's error answer as an error: explicit conflicts as `ConflictError`. */
export const apiErrorFrom = async (
  response: Response,
  fallbackRequestId: string,
): Promise<TiDBLinkApiError> => {
  const input = await errorInput(response, fallbackRequestId);
  return input.status === 409 || input.status === 412
    ? new ConflictError(input)
    : new TiDBLinkApiError(input);
};

export const normalizeBaseUrl = (value: string): string => {
  const url = new URL(value);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new TypeError("baseUrl must be an HTTP(S) URL without credentials");
  }
  return url.toString().replace(/\/$/, "");
};

export function requireKnownKeys(
  value: unknown,
  allowed: readonly string[],
  label: string,
): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) throw new TypeError(`${label}.${unknown} is not supported`);
}

export const requestOptions = (
  options: Pick<RequestOptions, "requestId" | "signal"> = {},
): Pick<RequestOptions, "requestId" | "signal"> => {
  requireKnownKeys(options, ["requestId", "signal"], "Request options");
  return { ...options };
};

/** A byte count the service reported: a non-negative safe integer. */
export const isByteSize = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** The response's media type, lowercased and without parameters. */
export const mediaType = (response: Response): string | undefined =>
  response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();

/** Check the frozen wire grammar without retaining or exposing the credential. */
export const isOrganizationApiKey = (value: unknown): value is string =>
  typeof value === "string" &&
  /^ti_org_[A-Za-z0-9]{1,64}_[A-Za-z0-9_-]{43}$/u.test(value);

/**
 * Sends requests under one path scope with the Organization API Key. The root
 * scope is the Organization API; `forUser` narrows it to one End User's
 * resources. Request paths are relative to the scope.
 */
export type FetchFunction = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export class HttpClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #scope: string;
  readonly #fetch: FetchFunction;
  readonly #customFetch: FetchFunction | undefined;
  /** The OrganizationClient's Backend Connections, shared by every scope. */
  readonly backend: BackendConnectionPool | undefined;
  /** The End User this scope selects, if any. */
  readonly userId: string | undefined;

  constructor(input: {
    baseUrl: string;
    apiKey: string;
    scope?: string;
    fetch?: FetchFunction | undefined;
    backend?: BackendConnectionPool | undefined;
    userId?: string | undefined;
  }) {
    if (input.fetch !== undefined && typeof input.fetch !== "function")
      throw new TypeError("fetch must be a function");
    this.#baseUrl = normalizeBaseUrl(input.baseUrl);
    this.#apiKey = input.apiKey;
    this.#scope = input.scope ?? "/api/v1/org";
    this.#customFetch = input.fetch;
    this.#fetch = input.fetch ?? ((url, init) => fetch(url, init));
    this.backend = input.backend;
    this.userId = input.userId;
  }

  /**
   * The transport every request uses, including event streams and file
   * transfers to presigned URLs. Those transfers carry no API Key.
   */
  get fetch(): FetchFunction {
    return this.#fetch;
  }

  /**
   * The request fields that send `bytes` without a copy by the SDK, with the
   * `content-length` of the `length` bytes that were hashed. Node's fetch
   * copies an array body, so with the default fetch the body is a stream of
   * the caller's array itself, with `duplex: "half"`, which fetch can read only
   * once: send it once and never retry it. A custom fetch receives the array
   * itself, a body every fetch accepts and can read again; whether it copies
   * the bytes is up to that fetch.
   */
  bytesRequest(
    bytes: Uint8Array,
    headers: Record<string, string>,
    length: number,
  ): BytesRequest {
    requireHashedLength(bytes, length);
    headers = { ...headers, "content-length": String(length) };
    if (this.#customFetch)
      return { body: bytes as Uint8Array<ArrayBuffer>, headers };
    const body: ReadableStream<Uint8Array> = new ReadableStream(
      {
        pull(controller) {
          if (bytes.byteLength !== length) {
            const error = changedSize();
            unsentBodies.set(body, error);
            controller.error(error);
            return;
          }
          unsentBodies.delete(body);
          if (length > 0) controller.enqueue(bytes);
          controller.close();
        },
      },
      // Pull only when fetch reads, so an unread body shows it sent no bytes.
      { highWaterMark: 0 },
    );
    unsentBodies.set(body, "unsent");
    return { body, headers, duplex: "half" };
  }

  forUser(userId: string): HttpClient {
    if (typeof userId !== "string" || !/^[a-z0-9_-]{1,64}$/.test(userId))
      throw new TypeError(
        "Organization resources require an explicit User ID",
      );
    return new HttpClient({
      baseUrl: this.#baseUrl,
      apiKey: this.#apiKey,
      scope: `${this.#scope}/users/${encodeURIComponent(userId)}`,
      fetch: this.#customFetch,
      backend: this.backend,
      userId,
    });
  }

  resolveUrl(value: string): URL {
    return new URL(value, `${this.#baseUrl}/`);
  }

  get<T>(
    path: string,
    options?: Pick<RequestOptions, "signal" | "requestId">,
  ): Promise<T> {
    return this.request(path, { ...options, retry: "safe" });
  }

  getResponse<T>(
    path: string,
    options?: Pick<RequestOptions, "signal" | "requestId">,
  ): Promise<HttpResult<T>> {
    return this.response(path, { ...options, retry: "safe" });
  }

  post<T>(
    path: string,
    body: unknown,
    options?: Pick<
      RequestOptions,
      "outcomeUnknown" | "requestId" | "signal"
    > & {
      idempotent?: boolean;
    },
  ): Promise<T> {
    return this.request(path, {
      ...options,
      method: "POST",
      body,
      retry: options?.idempotent ? "safe" : "never",
    });
  }

  postResponse<T>(
    path: string,
    body: unknown,
    options?: Pick<
      RequestOptions,
      "idempotencyKey" | "ifMatch" | "outcomeUnknown" | "requestId" | "signal"
    > & { idempotent?: boolean },
  ): Promise<HttpResult<T>> {
    return this.response(path, {
      ...options,
      method: "POST",
      body,
      retry: options?.idempotent ? "safe" : "never",
    });
  }

  patchResponse<T>(
    path: string,
    body: unknown,
    options: Pick<
      RequestOptions,
      "ifMatch" | "outcomeUnknown" | "requestId" | "signal"
    >,
  ): Promise<HttpResult<T>> {
    return this.response(path, { ...options, method: "PATCH", body });
  }

  deleteResponse<T>(
    path: string,
    options?: Pick<
      RequestOptions,
      "ifMatch" | "outcomeUnknown" | "requestId" | "signal"
    >,
  ): Promise<HttpResult<T>> {
    return this.response(path, { ...options, method: "DELETE" });
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await this.response<T>(path, options)).data;
  }

  async response<T>(
    path: string,
    options: RequestOptions = {},
  ): Promise<HttpResult<T>> {
    const { body, ...requestOptions } = options;
    const { response, requestId } = await this.rawResponse(path, {
      ...requestOptions,
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }),
    });
    let data: T;
    try {
      data =
        response.status === 204
          ? (undefined as T)
          : ((await response.json()) as T);
    } catch (cause) {
      const ErrorClass = options.outcomeUnknown
        ? OutcomeUnknownError
        : TiDBLinkError;
      throw new ErrorClass(
        options.outcomeUnknown
          ? "TiDB Link accepted the request but returned an unusable response"
          : "TiDB Link returned invalid JSON",
        { requestId, cause },
      );
    }
    return { data, etag: response.headers.get("etag") ?? undefined, requestId };
  }

  /** Raw bytes and event streams retain the same credential, redirect and error boundary. */
  async rawResponse(
    path: string,
    options: RawRequestOptions = {},
  ): Promise<{ response: Response; requestId: string }> {
    const stableRequestId = options.requestId ?? requestId();
    if (!REQUEST_ID.test(stableRequestId)) {
      throw new TypeError("requestId must be 1-64 safe characters");
    }
    if (
      options.idempotencyKey !== undefined &&
      (options.idempotencyKey.length > 255 ||
        !/^[\x20-\x7e]+$/.test(options.idempotencyKey))
    ) {
      throw new TypeError(
        "idempotencyKey must be 1-255 visible ASCII characters",
      );
    }
    // fetch resolves these segments, so the request would reach another resource.
    if (/\/\.{1,2}(?:[/?]|$)/.test(path))
      throw new TypeError('An ID must not be "." or ".."');
    if (options.retry === "safe" && options.body instanceof ReadableStream)
      throw new TypeError("A streamed request body cannot be retried");
    options.signal?.throwIfAborted();
    const attempts = options.retry === "safe" ? MAX_ATTEMPTS : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.#fetch(`${this.#baseUrl}${this.#scope}${path}`, {
          method: options.method ?? "GET",
          redirect: "error",
          headers: {
            accept: "application/json",
            ...options.headers,
            authorization: `Bearer ${this.#apiKey}`,
            "x-request-id": stableRequestId,
            ...(options.idempotencyKey
              ? { "idempotency-key": options.idempotencyKey }
              : {}),
            ...(options.ifMatch ? { "if-match": options.ifMatch } : {}),
          },
          ...(options.body === undefined ? {} : { body: options.body }),
          // Fetch requires it to send a stream.
          ...(options.body instanceof ReadableStream ? { duplex: "half" } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        } as RequestInit);
      } catch (cause) {
        const unsent = unsentBody(options.body);
        if (unsent instanceof Error) throw unsent;
        // The service cannot have received a request with no body bytes.
        const outcomeUnknown = options.outcomeUnknown && !unsent;
        if (options.signal?.aborted && !outcomeUnknown)
          throw unsent ? markUnsent(cause) : cause;
        if (attempt < attempts && !options.signal?.aborted) {
          await pauseBeforeRetry(
            100 * 2 ** (attempt - 1),
            options,
            stableRequestId,
          );
          continue;
        }
        const ErrorClass = outcomeUnknown
          ? OutcomeUnknownError
          : ConnectionError;
        const error = new ErrorClass(
          outcomeUnknown
            ? "TiDB Link request outcome is unknown; do not repeat it automatically"
            : "Could not reach TiDB Link",
          {
            requestId: stableRequestId,
            cause,
          },
        );
        throw unsent ? markUnsent(error) : error;
      }

      if (response.ok)
        return {
          response,
          requestId: response.headers.get("x-request-id") ?? stableRequestId,
        };

      if (attempt < attempts && RETRYABLE_STATUS.has(response.status)) {
        await response.arrayBuffer().catch(() => undefined);
        await pauseBeforeRetry(
          100 * 2 ** (attempt - 1),
          options,
          stableRequestId,
        );
        continue;
      }

      const error = await apiErrorFrom(response, stableRequestId);
      if (
        options.outcomeUnknown &&
        (error.status >= 500 || error.status === 408)
      ) {
        throw new OutcomeUnknownError(
          "TiDB Link could not confirm the mutation outcome",
          {
            ...(error.requestId === undefined
              ? {}
              : { requestId: error.requestId }),
            cause: error,
          },
        );
      }
      throw error;
    }
    throw new Error("unreachable");
  }
}
