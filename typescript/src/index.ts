/** TiDB Link OpenAPI version supported by this SDK release. */
export const TIDB_LINK_API_VERSION = "0.0.1" as const;
/** Exact service baseline for the supported refreshed SDK surface. */
export const TIDB_LINK_REVISION =
  "ec8a5aae58b0f134f88b6c5096c3bf05b8ef1937" as const;

export {
  TiDBLinkApiError,
  TiDBLinkError,
  ConflictError,
  DriveFileVersionConflictError,
  ConnectionError,
  TurnWaitTimeoutError,
  InputNotAppliedError,
  OutcomeUnknownError,
  TurnFailedError,
  TurnInterruptedError,
  BackendConnectionClosedError,
  BackendRequestError,
} from "./errors.js";
export { OrganizationClient } from "./organization.js";
export { SessionConnection } from "./session-connection.js";
export { ClientToolResultRefusedError } from "./client-tool-executor.js";
export type {
  ConnectOptions,
  ClientToolHandler,
  ClientToolHandlers,
  ClientToolCallContext,
  RealtimeTranscript,
  RealtimeResponse,
  SessionConnectionEnd,
} from "./session-connection.js";
export type { SendOptions } from "./session-send.js";
export type {
  BackendWebSocket,
  WebSocketConstructor,
} from "./backend-connection.js";
export type {
  Organization,
  EndUser,
  CreateEndUserInput,
  RequestOptions,
  OrganizationClientOptions,
} from "./organization.js";
export { Templates } from "./templates.js";
export type {
  Template,
  TemplateSummary,
  TemplateContent,
  TemplateRealtimeLanguage,
  TemplatePage,
  TemplateListOptions,
  TemplateCatalog,
  TemplateInput,
  CreateTemplateInput,
  TemplateMutationOptions,
} from "./templates.js";
export { Skills } from "./skills.js";
export type {
  SkillSummary,
  SkillVersion,
  SkillPage,
  SkillDetail,
  SkillUpload,
  SkillUploadState,
  UploadSkillInput,
  PublishSkillOptions,
  WaitForSkillUploadOptions,
} from "./skills.js";
export { Connectors } from "./connectors.js";
export type { Connector } from "./connectors.js";
export { EndUserVariables, UserVariables } from "./end-user-variables.js";
export type {
  EndUserVariable,
  EndUserVariableMaxLength,
  EndUserVariableTemplate,
  CreateEndUserVariableInput,
  UpdateEndUserVariableInput,
  EndUserVariableMutationOptions,
  EndUserVariableValue,
  EndUserVariableWriteOptions,
  EndUserVariableValuesPatch,
} from "./end-user-variables.js";
export {
  McpServerRegistrations,
  UserMcpAuthorizations,
  readMcpOAuthReturn,
} from "./mcp.js";
export type {
  McpAuthorizationMode,
  McpServerRegistration,
  McpCatalog,
  McpCatalogFailure,
  OrganizationMcpAuthorization,
  EndUserMcpAuthorization,
  McpOAuthClientInput,
  CreateMcpServerRegistrationInput,
  UpdateMcpServerRegistrationInput,
  UpdateMcpServerRegistrationOptions,
  McpServerStatusOptions,
  OrganizationMcpCredential,
  McpOAuthStartInput,
  McpOAuthStart,
  McpOAuthConfirmInput,
  McpOAuthReturn,
  McpAuthorizationRequirements,
  McpAuthorizationRequirement,
  McpAuthorizationRequiredReason,
  McpAuthorizationRequiredRegistration,
  McpAuthorizationRequiredDetails,
} from "./mcp.js";
export { ServedConnector } from "./connector-serve.js";
export type { ServeConnectorOptions, ServedConnectorEnd } from "./connector-serve.js";
export { EndUserClient } from "./user.js";
export { SkillAllowlist } from "./skill-allowlist.js";
export type {
  SkillAllowlistEntry,
  SkillAllowlistAddedBy,
} from "./skill-allowlist.js";
export type {
  AgentTemplate,
  AgentTemplatePage,
  AgentModelCatalog,
  SessionListOptions,
  SessionPage,
} from "./user.js";
export type { ListOptions, FetchFunction } from "./http.js";
export { Session } from "./session.js";
export { SessionDriveFiles } from "./session-drive-files.js";
export type {
  SessionDriveFileReadOptions,
  SessionDriveFileTicket,
} from "./session-drive-files.js";
export type {
  BillingTag,
  CreateSessionOptions,
  SessionSandboxSelection,
  SuggestSessionNameInput,
  ClarificationItem,
  SelectableSessionModel,
  SessionModel,
  SessionRecord,
  Thinking,
} from "./session.js";
export type {
  SwitchTemplateInput,
  TemplateSwitchReceipt,
  TemplateSwitchStatus,
} from "./template-switch.js";
export type {
  OpenRealtimeConnectionInput,
  OpenRealtimeConnectionResult,
  RealtimeAudioFormat,
  RealtimeAudioFormats,
  RealtimeConnectGrant,
  RealtimeConnection,
  RealtimeEndpointingMode,
  RealtimeLanguage,
  RealtimeModel,
  RealtimeModelCatalog,
  RealtimeModelSelection,
  RealtimeVoice,
  RealtimeOpusAudioFormat,
  RealtimePcm16AudioFormat,
} from "./realtime.js";
export type {
  CreateTurnInput,
  TurnResult,
  WaitForResultOptions,
} from "./turn.js";
export type {
  MessageRecord,
  MessageInputContext,
  RealtimeMessageMetadata,
  TurnRecord,
  FullAgentTurnRecord,
  RealtimeTurnRecord,
  TemplateHandoffTurnRecord,
  TurnPage,
  TurnState,
  TurnStatus,
  TurnUserFile,
  TurnFailure,
  OperationRecord,
  OperationStatus,
  OperationResultPointer,
  SessionInteraction,
  SessionInteractionPage,
  SessionRealtimeEvent,
  RealtimeResponseKind,
  SessionTimelineEntry,
  SessionTemplateSwitch,
  SessionTimelinePage,
} from "./history.js";

export type { TurnCommandInput, RetryReceipt } from "./control.js";
export {
  UserFiles,
  FileUploadError,
  FileUploadOutcomeUnknownError,
} from "./files.js";
export type {
  UserFile,
  FileUploadCapabilities,
  CreateFileUploadInput,
  UploadFileInput,
  FileUpload,
  FileUploadStatus,
  FileUploadPart,
  UploadedFilePart,
  FileListOptions,
  FilePage,
  FileDownloadGrant,
  FileContent,
} from "./files.js";
export { asKnownSessionEvent } from "./events.js";
export type {
  SessionEvent,
  KnownSessionEvent,
  TurnEventData,
  TurnStartedEvent,
  TurnDraftEvent,
  TurnProgressEvent,
  TurnItemAddedEvent,
  OperationStepPayload,
  NotifiedFile,
  FileNotificationRefusal,
  FileNotificationRefusalReason,
  TurnRequiresActionEvent,
  ClientToolCallPayload,
  TurnCompletedEvent,
  TurnCancelledEvent,
  TurnFailedEvent,
  RealtimeTranscriptEvent,
  RealtimeResponseEvent,
  TemplateSwitchEvent,
  TemplateSwitchEventData,
  SessionIdleEvent,
} from "./events.js";

export type {
  BillingUsageFactKind,
  BillingCostBearer,
  BillingPrincipalBucket,
  BillingAttributionKind,
  BillingLlmRequestPurpose,
  LlmPricingStatus,
  LlmPricingContextTier,
  SandboxUsageStatus,
  BillingUsageEvidenceStatus,
  BillingValuationStatus,
  BillingValuationSummary,
  BillingValuationBreakdown,
  BillingFactCompletenessCounters,
  BillingFactCompleteness,
  UsageTotals,
  BillingBearerCostTotals,
  BillingAttributionCounters,
  BillingAttributionBreakdown,
  LlmUsageAggregate,
  SandboxUsageAggregate,
  WebSearchUsageAggregate,
  BillingUsageSeriesInterval,
  BillingUsageSeriesRange,
  BillingUsageSeriesLlmBreakdown,
  BillingUsageSeriesSandboxBreakdown,
  BillingUsageSeriesWebSearchBreakdown,
  BillingUsageSeriesBreakdown,
  BillingUsageSeriesBreakdownGroups,
  BillingUsageSeriesPoint,
  OrganizationUserUsageSummary,
  OrganizationLlmUsage,
  OrganizationSandboxUsage,
  OrganizationWebSearchUsage,
  OrganizationUsageItem,
  OrganizationUserUsageDetails,
  OrganizationUserUsageOptions,
  OrganizationUserUsageDetailsOptions,
} from "./usage.js";
export type {
  ClientToolDeclaration,
  ClientToolSet,
  ReplaceClientToolsOptions,
} from "./client-tools.js";
export { AudioTurnStoppedError } from "./audio.js";
export type {
  AudioTurnInput,
  AudioTurnEvent,
  AudioTurnResult,
} from "./audio.js";
