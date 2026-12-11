import { OutcomeUnknownError } from "./errors.js";
import {
  HttpClient,
  requestOptions,
  requireKnownKeys,
  type HttpResult,
} from "./http.js";
import type { RequestOptions } from "./organization.js";

/** The maximum lengths a variable may choose, in UTF-8 bytes. */
export type EndUserVariableMaxLength = 128 | 512 | 2048 | 4096 | 8192;

/** An unarchived Template whose current `instructions` reference the variable. */
export interface EndUserVariableTemplate {
  id: string;
  displayName: string;
}

/**
 * A fact every End User of the Organization may hold a value for. Template
 * `instructions` reference it as `{{user:<name>}}`; each execution inserts the
 * End User's current value, or `defaultValue` when the End User has none.
 */
export interface EndUserVariable {
  name: string;
  description: string;
  /** The longest value, in UTF-8 bytes. */
  maxLength: EndUserVariableMaxLength;
  defaultValue: string;
  templates: EndUserVariableTemplate[];
  /** Pass this exact value as `ifMatch` to update or delete the variable. */
  etag: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEndUserVariableInput {
  /** 1-64 letters, decimal digits, `_` or `-`, in any language. Case-sensitive. */
  name: string;
  /** At most 1024 characters; defaults to `""`. */
  description?: string;
  /** Defaults to 128. */
  maxLength?: EndUserVariableMaxLength;
  /** At most `maxLength` UTF-8 bytes; defaults to `""`. */
  defaultValue?: string;
}

/** At least one field. A new `name` renames the variable in every unarchived Template. */
export type UpdateEndUserVariableInput = Partial<CreateEndUserVariableInput>;

export interface EndUserVariableMutationOptions extends RequestOptions {
  /** The `etag` of the variable you read. A stale value is refused with ConflictError. */
  ifMatch: string;
}

/** One End User's value of a variable. */
export interface EndUserVariableValue {
  name: string;
  /**
   * The End User's value, or null when it holds none and executions use the
   * variable's `defaultValue`. `""` is an explicit empty value.
   */
  value: string | null;
  /** Grows with every set or unset of this End User's value; 0 when never written. */
  revision: number;
}

export interface EndUserVariableWriteOptions extends RequestOptions {
  /**
   * Write only if the value's `revision` is still this one. A stale revision
   * is refused with ConflictError.
   */
  expectedRevision?: number;
}

/** Values to set and names to return to their default, applied all or none. */
export interface EndUserVariableValuesPatch {
  set?: Record<string, string>;
  unset?: string[];
}

const NAME = /^[\p{L}\p{Nd}_-]{1,64}$/u;

/**
 * Check a variable name before it goes into a path or body. The service
 * compares names in NFC, so the check does too; the name is sent as given.
 */
const requireName = (name: unknown, label: string): string => {
  if (typeof name !== "string" || !NAME.test(name.normalize("NFC")))
    throw new TypeError(
      `${label} requires a variable name of 1-64 letters, digits, "_" or "-"`,
    );
  return name;
};

const definitionPath = (name: unknown, label: string) =>
  `/end-user-variables/${encodeURIComponent(requireName(name, label))}`;

const valuePath = (name: unknown, label: string) =>
  `/variables/${encodeURIComponent(requireName(name, label))}`;

const request = ({
  signal,
  requestId,
}: {
  signal?: AbortSignal | undefined;
  requestId?: string | undefined;
}) => ({
  ...(signal ? { signal } : {}),
  ...(requestId ? { requestId } : {}),
});

const FIELDS = ["name", "description", "maxLength", "defaultValue"] as const;

/** The definition fields of `input` that are present, checked by type. */
const definitionBody = (
  input: UpdateEndUserVariableInput,
  label: string,
): Record<string, string | number> => {
  requireKnownKeys(input, FIELDS, label);
  const body: Record<string, string | number> = {};
  if (input.name !== undefined) body.name = requireName(input.name, label);
  for (const field of ["description", "defaultValue"] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "string")
      throw new TypeError(`${label}.${field} must be a string`);
    body[field] = value;
  }
  if (input.maxLength !== undefined) {
    if (!Number.isSafeInteger(input.maxLength))
      throw new TypeError(`${label}.maxLength must be an integer`);
    body.maxLength = input.maxLength;
  }
  return body;
};

const requireMutationOptions = (
  options: EndUserVariableMutationOptions,
  label: string,
): void => {
  requireKnownKeys(options, ["ifMatch", "signal", "requestId"], `${label} options`);
  if (typeof options.ifMatch !== "string" || !options.ifMatch)
    throw new TypeError(`${label} requires ifMatch`);
};

const variableReceipt = (
  result: HttpResult<{ variable?: EndUserVariable }>,
  missing: string,
): EndUserVariable => {
  const variable = result.data?.variable;
  if (
    typeof variable?.name !== "string" ||
    !variable.name ||
    typeof variable.etag !== "string" ||
    !variable.etag
  )
    throw new OutcomeUnknownError(missing, { requestId: result.requestId });
  return variable;
};

/**
 * The Organization's End User Variables: what Template `instructions` may
 * reference as `{{user:<name>}}`. Each End User's values are written through
 * `organization.user(userId).variables`.
 */
export class EndUserVariables {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** Every variable, in creation order. */
  async list(options?: RequestOptions): Promise<EndUserVariable[]> {
    const response = await this.#http.get<{ variables: EndUserVariable[] }>(
      "/end-user-variables",
      requestOptions(options),
    );
    return response.variables;
  }

  /**
   * Define a variable. A lost answer is not repeated: read it with `get(name)`
   * before creating it again.
   */
  async create(
    input: CreateEndUserVariableInput,
    options?: RequestOptions,
  ): Promise<EndUserVariable> {
    const body = definitionBody(input, "End User Variable creation");
    if (body.name === undefined)
      throw new TypeError("End User Variable creation requires a name");
    return variableReceipt(
      await this.#http.postResponse<{ variable?: EndUserVariable }>(
        "/end-user-variables",
        body,
        { ...requestOptions(options), outcomeUnknown: true },
      ),
      "End User Variable creation returned no usable variable; read it before creating it again",
    );
  }

  async get(name: string, options?: RequestOptions): Promise<EndUserVariable> {
    const response = await this.#http.get<{ variable: EndUserVariable }>(
      definitionPath(name, "End User Variable read"),
      requestOptions(options),
    );
    return response.variable;
  }

  /**
   * Change the name, description, maximum length or default. A rename
   * rewrites the references in every unarchived Template, and running
   * Sessions keep resolving the variable; End User values are kept.
   */
  async update(
    name: string,
    input: UpdateEndUserVariableInput,
    options: EndUserVariableMutationOptions,
  ): Promise<EndUserVariable> {
    const path = definitionPath(name, "End User Variable update");
    const body = definitionBody(input, "End User Variable update");
    if (!Object.keys(body).length)
      throw new TypeError("End User Variable update requires at least one field");
    requireMutationOptions(options, "End User Variable update");
    return variableReceipt(
      await this.#http.patchResponse<{ variable?: EndUserVariable }>(
        path,
        body,
        { ifMatch: options.ifMatch, outcomeUnknown: true, ...request(options) },
      ),
      "End User Variable update returned no usable variable; read it before changing it again",
    );
  }

  /**
   * Delete the variable and every End User's value of it. Refused while an
   * unarchived Template references it.
   */
  async delete(
    name: string,
    options: EndUserVariableMutationOptions,
  ): Promise<void> {
    const path = definitionPath(name, "End User Variable deletion");
    requireMutationOptions(options, "End User Variable deletion");
    await this.#http.deleteResponse(path, {
      ifMatch: options.ifMatch,
      outcomeUnknown: true,
      ...request(options),
    });
  }
}

const requireWriteOptions = (
  options: EndUserVariableWriteOptions = {},
  label: string,
): { ifMatch?: string; signal?: AbortSignal; requestId?: string } => {
  requireKnownKeys(
    options,
    ["expectedRevision", "signal", "requestId"],
    `${label} options`,
  );
  const { expectedRevision } = options;
  if (expectedRevision === undefined) return request(options);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw new TypeError(`${label} expectedRevision must be an integer of at least 0`);
  return { ifMatch: `"${expectedRevision}"`, ...request(options) };
};

const valueReceipt = (
  result: HttpResult<{ variable?: EndUserVariableValue }>,
): EndUserVariableValue => {
  const variable = result.data?.variable;
  if (
    typeof variable?.name !== "string" ||
    !Number.isSafeInteger(variable.revision) ||
    variable.revision < 0
  )
    throw new OutcomeUnknownError(
      "End User Variable write returned no usable value; read the values before writing again",
      { requestId: result.requestId },
    );
  return variable;
};

/**
 * One End User's values of the Organization's End User Variables. Only an
 * Organization API Key reads or writes them.
 */
export class UserVariables {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** The End User's value of every variable, with null where it holds none. */
  async list(options?: RequestOptions): Promise<EndUserVariableValue[]> {
    const response = await this.#http.get<{
      variables: EndUserVariableValue[];
    }>("/variables", requestOptions(options));
    return response.variables;
  }

  /** Set the End User's value; it applies from the End User's next execution. */
  async set(
    name: string,
    value: string,
    options?: EndUserVariableWriteOptions,
  ): Promise<EndUserVariableValue> {
    const path = valuePath(name, "End User Variable write");
    if (typeof value !== "string")
      throw new TypeError("End User Variable write requires a string value");
    const sent = requireWriteOptions(options, "End User Variable write");
    return valueReceipt(
      await this.#http.response<{ variable?: EndUserVariableValue }>(path, {
        method: "PUT",
        body: { value },
        outcomeUnknown: true,
        ...sent,
      }),
    );
  }

  /** Remove the End User's value, so that executions use the default. */
  async unset(
    name: string,
    options?: EndUserVariableWriteOptions,
  ): Promise<EndUserVariableValue> {
    const path = valuePath(name, "End User Variable unset");
    const sent = requireWriteOptions(options, "End User Variable unset");
    return valueReceipt(
      await this.#http.deleteResponse<{ variable?: EndUserVariableValue }>(
        path,
        { outcomeUnknown: true, ...sent },
      ),
    );
  }

  /**
   * Set and unset several values at once: all apply or none. Returns the End
   * User's value of every variable.
   */
  async patch(
    input: EndUserVariableValuesPatch,
    options?: RequestOptions,
  ): Promise<EndUserVariableValue[]> {
    const label = "End User Variable patch";
    requireKnownKeys(input, ["set", "unset"], label);
    const body: { set?: Record<string, string>; unset?: string[] } = {};
    if (input.set !== undefined) {
      if (typeof input.set !== "object" || input.set === null || Array.isArray(input.set))
        throw new TypeError(`${label}.set must be an object of values by name`);
      body.set = {};
      for (const [name, value] of Object.entries(input.set)) {
        requireName(name, label);
        if (typeof value !== "string")
          throw new TypeError(`${label}.set values must be strings`);
        body.set[name] = value;
      }
    }
    if (input.unset !== undefined) {
      if (!Array.isArray(input.unset))
        throw new TypeError(`${label}.unset must be an array of names`);
      body.unset = input.unset.map((name) => requireName(name, label));
    }
    const set = body.set ?? {};
    if (!Object.keys(set).length && !body.unset?.length)
      throw new TypeError(`${label} requires at least one name to set or unset`);
    if (body.unset?.some((name) => Object.hasOwn(set, name)))
      throw new TypeError(`${label} cannot both set and unset a name`);
    const result = await this.#http.patchResponse<{
      variables?: EndUserVariableValue[];
    }>("/variables", body, { ...requestOptions(options), outcomeUnknown: true });
    if (!Array.isArray(result.data?.variables))
      throw new OutcomeUnknownError(
        "End User Variable patch returned no usable values; read the values before writing again",
        { requestId: result.requestId },
      );
    return result.data.variables;
  }
}
