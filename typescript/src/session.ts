import {
  audioTurn,
  streamAudio,
  type AudioTurnInput,
  type AudioTurnEvent,
  type AudioTurnResult,
} from "./audio.js";
import {
  getClientTools,
  replaceClientTools,
  validateClientTools,
  type ClientToolDeclaration,
  type ClientToolSet,
  type ReplaceClientToolsOptions,
} from "./client-tools.js";
import {
  submitTurnCommand,
  type TurnCommandInput,
  type RetryReceipt,
} from "./control.js";
import { OutcomeUnknownError } from "./errors.js";
import {
  switchTemplate,
  type SwitchTemplateInput,
  type TemplateSwitchReceipt,
} from "./template-switch.js";
import type { RequestOptions } from "./organization.js";
import { SessionDriveFiles } from "./session-drive-files.js";
import {
  connectSession,
  type ConnectOptions,
  type SessionConnection,
} from "./session-connection.js";
import {
  requestOptions,
  HttpClient,
  requireEtag,
  requireKnownKeys,
  requireCreationKey,
  requireTemplateId,
} from "./http.js";
import {
  realtimeModelSelectionFrom,
  requireOpenRealtimeConnectionReceipt,
  requireRealtimeConnectGrantReceipt,
  requireRealtimeConnectionReceipt,
  requireRealtimeModelSelectionReceipt,
  type OpenRealtimeConnectionInput,
  type OpenRealtimeConnectionResult,
  type RealtimeConnectGrant,
  type RealtimeConnection,
  type RealtimeModelSelection,
  type RealtimeSessionSelectionFields,
} from "./realtime.js";
import {
  submitMessage,
  waitForResult,
  validateWaitOptions,
  type CreateTurnInput,
  type TurnResult,
  type WaitForResultOptions,
} from "./turn.js";
import {
  getInteraction,
  reconcileInteraction,
  listInteractions,
  history,
  getTurn,
  getTurnState,
  timeline,
  type SessionInteraction,
  type SessionInteractionPage,
  type TurnRecord,
  type TurnPage,
  type TurnState,
  type SessionTimelinePage,
} from "./history.js";
import type { ListOptions } from "./http.js";

/** Model IDs come from the deployment catalog, including newly published models. */
export type SelectableSessionModel = string;
export type SessionModel = string;

/** The Sandbox a Session runs in, chosen at creation. */
export interface SessionSandboxSelection {
  /** A selectable Sandbox profile; omitted or null uses the Template's profile. */
  profileId?: string | null;
  /** A Drive-relative working directory; defaults to `.`. Creation does not make it. */
  workingDirectory?: string;
}

/** Whether a Session's model thinks before it answers. */
export type Thinking = "on" | "off";

export interface CreateSessionOptions extends RequestOptions {
  /** The active Template the Session runs. Required: there is no default Template. */
  templateId: string;
  /** Keep the same key and input when recovering an uncertain creation. */
  idempotencyKey: string;
  model?: string;
  /**
   * Only for a model whose `thinking` is `switchable`, where omitted is off. A
   * model that always thinks refuses `off`, and one that does not think refuses
   * `on`, with `thinking_unsupported`.
   */
  thinking?: Thinking;
  realtimeModel?: string;
  /** A Realtime Voice the selected (or default) Realtime Model speaks; omitted speaks the default voice. */
  realtimeVoice?: string;
  billingTag?: BillingTag | null;
  tools?: ClientToolDeclaration[];
  /** Added to the Template instructions for this Session only; at most 4096 UTF-8 bytes. */
  additionalInstructions?: string | null;
  sandbox?: SessionSandboxSelection;
  /** Required as `true` when the Template enables cross-Session Recall. */
  acknowledgeSessionRecall?: boolean;
}

export interface SuggestSessionNameInput {
  userText: string;
  assistantText?: string;
}

export interface BillingTag {
  key: string;
  value: string;
}

export interface SessionRecord {
  organizationId: string;
  sessionId: string;
  name: string | null;
  autoTitle: string | null;
  ownerUserId: string;
  startedByUserId: string;
  createdByType: "user" | "scheduler" | "template_preview";
  readOnly: boolean;
  sourceSchedulerId: string | null;
  sourceSchedulerFireId: string | null;
  billingTag: BillingTag | null;
  model: SessionModel;
  modelRevision: number;
  /**
   * Whether the next Turn thinks; shares the model's revision and ETag. Always
   * `on` for a model that always thinks, and `off` for one that does not think.
   */
  thinking: Thinking;
  realtimeModel: string | null;
  realtimeVoice: string | null;
  realtimeModelRevision: number;
  realtimeModelEtag: string;
  realtimeLanguage: import("./realtime.js").RealtimeLanguage | null;
  template?: { templateId: string; contentDigest: string } | null;
  realtime: {
    id: string;
    status: "connecting" | "active" | "paused";
    audio: import("./realtime.js").RealtimeAudioFormats;
    startedAt: string;
  } | null;
  /** Current Session Configuration Epoch; null for read-only or provider-owned snapshots. */
  configurationEpoch: number | null;
  /** True while a Template switch fences new interaction. */
  switching: boolean;
  modelPolicyStatus: "allowed" | "organization_disallowed";
  status: "active" | "deleted";
  activeTurnId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export type ClarificationItem =
  | {
      prompt: string;
      selectionMode: "single";
      answerChoices: [string, string, string?];
      response?: { answers: [string]; responseTurnId: string };
    }
  | {
      prompt: string;
      selectionMode: "multiple";
      answerChoices: [string, string, ...string[]];
      response?: { answers: [string, ...string[]]; responseTurnId: string };
    };

export class Session {
  readonly #http: HttpClient;
  readonly id: string;
  #etag: string | undefined;
  #record: SessionRecord | undefined;
  #files: SessionDriveFiles | undefined;

  constructor(
    http: HttpClient,
    id: string,
    record?: SessionRecord,
    etag?: string,
  ) {
    if (!id) throw new TypeError("Session id is required");
    this.#http = http;
    this.id = id;
    this.#record = record;
    this.#etag = etag;
  }

  get data(): Readonly<SessionRecord> | undefined {
    return this.#record;
  }

  get model(): SessionModel | undefined {
    return this.#record?.model;
  }

  /**
   * Files in this Session's Drive, read by path, such as the files File
   * Notifications announce.
   */
  get files(): SessionDriveFiles {
    return (this.#files ??= new SessionDriveFiles(this.#http, this.id));
  }

  async refresh(options?: RequestOptions): Promise<this> {
    options = requestOptions(options);
    const result = await this.#http.getResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}`,
      options,
    );
    const etag = requireEtag(result);
    this.#record = result.data.session;
    this.#etag = etag;
    return this;
  }

  /**
   * Changes the next Turn's model and keeps the earlier thinking setting.
   * `data.thinking` is `on` while the model always thinks and `off` while it does
   * not think; a `switchable` model follows the setting, which is off if never set.
   */
  setModel(
    model: SelectableSessionModel,
    options?: RequestOptions,
  ): Promise<this> {
    return this.#updateModel({ model }, options);
  }

  /**
   * Turns the next Turn's thinking on or off, under the same ETag as the model.
   * Only for a model whose `thinking` is `switchable`: a model that always thinks
   * refuses `off`, and one that does not think refuses `on`, with
   * `thinking_unsupported`.
   */
  setThinking(thinking: Thinking, options?: RequestOptions): Promise<this> {
    return this.#updateModel({ thinking }, options);
  }

  async #updateModel(
    change: { model: SelectableSessionModel } | { thinking: Thinking },
    options?: RequestOptions,
  ): Promise<this> {
    options = requestOptions(options);
    if (!this.#etag) await this.refresh(options);
    const result = await this.#http.patchResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}/model`,
      change,
      {
        ifMatch: this.#etag as string,
        outcomeUnknown: true,
        ...options,
      },
    );
    if (!result.etag)
      throw new OutcomeUnknownError(
        "Session model update returned no model ETag; read the Session before changing it again",
        { requestId: result.requestId },
      );
    this.#record = sessionReceipt(result.data, result.requestId);
    const etag = result.etag;
    this.#etag = etag;
    return this;
  }

  async rename(name: string, options?: RequestOptions): Promise<this> {
    options = requestOptions(options);
    const result = await this.#http.postResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}/name`,
      { name },
      { ...options, outcomeUnknown: true },
    );
    this.#record = sessionReceipt(result.data, result.requestId);
    return this;
  }

  async suggestName(
    input: SuggestSessionNameInput,
    options?: RequestOptions,
  ): Promise<this> {
    options = requestOptions(options);
    requireKnownKeys(
      input,
      ["userText", "assistantText"],
      "Session naming input",
    );
    const result = await this.#http.postResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}/name/suggest`,
      input,
      { ...options, outcomeUnknown: true },
    );
    this.#record = sessionReceipt(result.data, result.requestId);
    return this;
  }

  async setBillingTag(
    billingTag: BillingTag | null,
    options?: RequestOptions,
  ): Promise<this> {
    options = requestOptions(options);
    const result = await this.#http.patchResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}/billing-tag`,
      { billingTag },
      { ...options, outcomeUnknown: true },
    );
    this.#record = sessionReceipt(result.data, result.requestId);
    return this;
  }

  /**
   * Delete the Session with its conversation, Drive files and settings. This
   * cannot be undone. Reads stop finding the Session at once, and its content
   * is erased a few minutes later. The owner's Files, including those the
   * Session produced, and Schedulers stay. `data` then holds the deleted
   * Session; repeating the deletion or the original creation returns it again,
   * without its content once that is erased. While a Turn is active, deletion is
   * refused with `session_has_active_turn` (409, a `ConflictError`).
   */
  async delete(options?: RequestOptions): Promise<this> {
    options = requestOptions(options);
    const result = await this.#http.deleteResponse<{ session: SessionRecord }>(
      `/sessions/${encodeURIComponent(this.id)}`,
      { ...options, outcomeUnknown: true },
    );
    this.#record = sessionReceipt(result.data, result.requestId);
    return this;
  }

  async openRealtimeConnection(
    input: OpenRealtimeConnectionInput = {},
    options?: { signal?: AbortSignal },
  ): Promise<OpenRealtimeConnectionResult> {
    options = requestOptions(options);
    requireKnownKeys(input, ["audio", "metadata"], "Realtime Connection input");
    const result = await this.#http.postResponse<unknown>(
      `/sessions/${encodeURIComponent(this.id)}/realtime`,
      input,
      {
        outcomeUnknown: true,
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    return requireOpenRealtimeConnectionReceipt(result.data, result.requestId);
  }

  async getRealtimeConnection(options?: {
    signal?: AbortSignal;
  }): Promise<RealtimeConnection> {
    options = requestOptions(options);
    const response = await this.#http.get<{
      realtimeConnection: RealtimeConnection;
    }>(
      `/sessions/${encodeURIComponent(this.id)}/realtime`,
      options,
    );
    return response.realtimeConnection;
  }

  async createRealtimeConnectToken(options?: {
    signal?: AbortSignal;
  }): Promise<RealtimeConnectGrant> {
    options = requestOptions(options);
    const result = await this.#http.postResponse<unknown>(
      `/sessions/${encodeURIComponent(this.id)}/realtime/connect-tokens`,
      undefined,
      {
        outcomeUnknown: true,
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    return requireRealtimeConnectGrantReceipt(result.data, result.requestId);
  }

  async endRealtimeConnection(options?: {
    signal?: AbortSignal;
  }): Promise<RealtimeConnection> {
    options = requestOptions(options);
    const result = await this.#http.deleteResponse<unknown>(
      `/sessions/${encodeURIComponent(this.id)}/realtime`,
      {
        outcomeUnknown: true,
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    return requireRealtimeConnectionReceipt(result.data, result.requestId);
  }

  async getRealtimeModelSelection(options?: {
    signal?: AbortSignal;
  }): Promise<RealtimeModelSelection> {
    options = requestOptions(options);
    const response = await this.#http.get<{
      session: RealtimeSessionSelectionFields;
    }>(`/sessions/${encodeURIComponent(this.id)}`, options);
    return realtimeModelSelectionFrom(response.session);
  }

  /** Selects only the Realtime Model; the voice is kept and must be one the model speaks. */
  async setRealtimeModel(
    model: string,
    options: { ifMatch: string; signal?: AbortSignal },
  ): Promise<RealtimeModelSelection> {
    if (typeof model !== "string" || !model || model.length > 128)
      throw new TypeError("Realtime Model ID must contain 1-128 characters");
    return this.setRealtimeSelection({ model }, options);
  }

  /**
   * Selects the Realtime Model, the Realtime Voice or both under one revision. An omitted field keeps its value;
   * `voice: null` returns to the release default voice. The resulting model must speak the resulting voice, or the
   * service refuses with `realtime_voice_unsupported`.
   */
  async setRealtimeSelection(
    selection: { model?: string; voice?: string | null },
    options: { ifMatch: string; signal?: AbortSignal },
  ): Promise<RealtimeModelSelection> {
    requireKnownKeys(selection, ["model", "voice"], "Realtime selection");
    requireKnownKeys(
      options,
      ["ifMatch", "signal"],
      "Realtime Model selection options",
    );
    const { model, voice } = selection;
    if (model === undefined && voice === undefined)
      throw new TypeError("Realtime selection requires model, voice or both");
    if (
      model !== undefined &&
      (typeof model !== "string" || !model || model.length > 128)
    )
      throw new TypeError("Realtime Model ID must contain 1-128 characters");
    if (
      voice !== undefined &&
      voice !== null &&
      (typeof voice !== "string" || !voice || voice.length > 64)
    )
      throw new TypeError("Realtime Voice ID must contain 1-64 characters");
    if (!options.ifMatch)
      throw new TypeError("Realtime Model selection requires ifMatch");
    const result = await this.#http.patchResponse<unknown>(
      `/sessions/${encodeURIComponent(this.id)}/realtime-model`,
      {
        ...(model !== undefined ? { realtimeModel: model } : {}),
        ...(voice !== undefined ? { realtimeVoice: voice } : {}),
      },
      {
        ifMatch: options.ifMatch,
        outcomeUnknown: true,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    const receipt = result.data as { session?: unknown } | null | undefined;
    return requireRealtimeModelSelectionReceipt(
      receipt?.session,
      result.requestId,
    );
  }

  /**
   * Move this idle Session to another Template. After a lost response, repeat
   * with the same input to recover the receipt. The receipt holds no Session,
   * so `data` is not updated: call `refresh()` to read the new Template.
   */
  switchTemplate(input: SwitchTemplateInput): Promise<TemplateSwitchReceipt> {
    return switchTemplate(this.#http, this.id, input);
  }

  /**
   * Attach this Session to the process's Backend Connection: receive its
   * events and, unless `observe` is set, declare and execute its Client
   * Tools. Resolves once the attach took effect. One connection per Session
   * per OrganizationClient; a connection on another process or client takes
   * the Session over and this one ends with `superseded`.
   */
  connect(options?: ConnectOptions): Promise<SessionConnection> {
    return connectSession(this.#http, this.#http.backend, this.#http.userId, this.id, options);
  }

  streamAudio(input: AudioTurnInput): AsyncGenerator<AudioTurnEvent> {
    return streamAudio(this.#http, this.id, input);
  }

  audio(input: AudioTurnInput): Promise<AudioTurnResult> {
    return audioTurn(this.#http, this.id, input);
  }

  getClientTools(options?: RequestOptions): Promise<ClientToolSet> {
    return getClientTools(this.#http, this.id, options);
  }

  replaceClientTools(
    tools: readonly ClientToolDeclaration[],
    options: ReplaceClientToolsOptions,
  ): Promise<ClientToolSet> {
    return replaceClientTools(this.#http, this.id, tools, options);
  }



  history(options?: ListOptions): Promise<TurnPage> {
    return history(this.#http, this.id, options);
  }

  getTurn(turnId: string, options?: RequestOptions): Promise<TurnRecord> {
    return getTurn(this.#http, this.id, turnId, options);
  }

  /**
   * Read a Turn with `stopRequestedAt`, when a request to stop its current
   * execution was accepted. A Turn can still be running after a stop request.
   */
  getTurnState(turnId: string, options?: RequestOptions): Promise<TurnState> {
    return getTurnState(this.#http, this.id, turnId, options);
  }

  timeline(options?: ListOptions): Promise<SessionTimelinePage> {
    return timeline(this.#http, this.id, options);
  }

  listInteractions(options?: ListOptions): Promise<SessionInteractionPage> {
    return listInteractions(this.#http, this.id, options);
  }

  getInteraction(
    inputId: string,
    options?: RequestOptions,
  ): Promise<SessionInteraction> {
    return getInteraction(this.#http, this.id, inputId, options);
  }

  reconcileInteraction(
    clientEventId: string,
    options?: RequestOptions,
  ): Promise<SessionInteraction | null> {
    return reconcileInteraction(this.#http, this.id, clientEventId, options);
  }

  /** Acceptance requests cancellation; read the receipt for the eventual outcome. */
  cancel(input: TurnCommandInput): Promise<SessionInteraction> {
    return submitTurnCommand(this.#http, this.id, "cancel", input);
  }

  /** Explicit checkpoint retry has its own identity and original execution result. */
  retry(input: TurnCommandInput): Promise<RetryReceipt> {
    return submitTurnCommand(this.#http, this.id, "retry", input);
  }

  submitMessage(input: CreateTurnInput): Promise<SessionInteraction> {
    return submitMessage(this.#http, this.id, input);
  }

  waitForResult(
    inputId: string,
    options?: WaitForResultOptions,
  ): Promise<TurnResult> {
    return waitForResult(this.#http, this.id, inputId, options);
  }

  async turn(
    input: CreateTurnInput,
    options?: WaitForResultOptions,
  ): Promise<TurnResult> {
    validateWaitOptions(options);
    const waitOptions = {
      ...(input.signal ? { signal: input.signal } : {}),
      ...options,
    };
    const accepted = await this.submitMessage(input);
    return this.waitForResult(accepted.inputId, waitOptions);
  }
}

const sessionReceipt = (
  value: { session?: SessionRecord },
  requestId: string,
): SessionRecord => {
  if (
    typeof value?.session?.sessionId !== "string" ||
    !value.session.sessionId
  ) {
    throw new OutcomeUnknownError(
      "Session mutation returned no usable Session; reconcile before retrying",
      { requestId },
    );
  }
  return value.session;
};

export const createSession = async (
  http: HttpClient,
  options: CreateSessionOptions,
): Promise<Session> => {
  requireKnownKeys(
    options,
    [
      "templateId",
      "idempotencyKey",
      "model",
      "thinking",
      "realtimeModel",
      "realtimeVoice",
      "billingTag",
      "tools",
      "additionalInstructions",
      "sandbox",
      "acknowledgeSessionRecall",
      "signal",
      "requestId",
    ],
    "Session options",
  );
  requireTemplateId(options.templateId, "Session creation");
  requireCreationKey(options.idempotencyKey);
  if (options.tools !== undefined) validateClientTools(options.tools);
  const instructions = options.additionalInstructions;
  if (
    instructions !== undefined &&
    instructions !== null &&
    typeof instructions !== "string"
  )
    throw new TypeError("additionalInstructions must be text or null");
  if (options.sandbox !== undefined) {
    requireKnownKeys(
      options.sandbox,
      ["profileId", "workingDirectory"],
      "Session Sandbox selection",
    );
    const { profileId, workingDirectory } = options.sandbox;
    if (
      profileId !== undefined &&
      profileId !== null &&
      typeof profileId !== "string"
    )
      throw new TypeError("sandbox.profileId must be text or null");
    if (workingDirectory !== undefined && typeof workingDirectory !== "string")
      throw new TypeError("sandbox.workingDirectory must be text");
  }
  const { templateId, idempotencyKey, signal, requestId, ...body } = options;
  const result = await http.postResponse<{ session: SessionRecord }>(
    "/sessions",
    { agentTemplateId: templateId, ...body },
    {
      idempotencyKey,
      idempotent: true,
      outcomeUnknown: true,
      ...(signal ? { signal } : {}),
      ...(requestId ? { requestId } : {}),
    },
  );
  const record = sessionReceipt(result.data, result.requestId);
  if (!result.etag)
    throw new OutcomeUnknownError(
      "Session creation returned no model ETag; recover with the same creation key",
      { requestId: result.requestId },
    );
  return new Session(http, record.sessionId, record, result.etag);
};
