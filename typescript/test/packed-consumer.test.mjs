import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

test("the packed SDK installs and typechecks in a clean ESM consumer", async (context) => {
  const temporary = await mkdtemp(
    path.join(tmpdir(), "tidb-link-sdk-consumer-"),
  );
  context.after(() => rm(temporary, { recursive: true, force: true }));

  const pack = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", temporary], {
      cwd: packageRoot,
      encoding: "utf8",
    }),
  )[0];
  const files = pack.files.map(({ path: file }) => file).sort();
  assert(files.includes("LICENSE"));
  assert(files.includes("README.md"));
  assert(files.includes("package.json"));
  assert(files.includes("dist/index.js"));
  assert(files.includes("dist/index.d.ts"));
  assert(files.includes("examples/prepare-realtime-connection.mjs"));
  assert(files.includes("examples/create-session.mjs"));
  assert(files.includes("examples/send-message.mjs"));
  assert(files.includes("examples/read-usage.mjs"));
  assert(files.includes("examples/control-turn.mjs"));
  assert(files.includes("examples/serve-connector.mjs"));
  assert(files.includes("examples/lamp-backend.mjs"));
  assert(files.includes("examples/upload-file.mjs"));
  assert(files.includes("examples/submit-audio.mjs"));
  assert(files.includes("examples/flash-device.mjs"));
  assert(!files.some((file) => file.includes("workspace")));
  assert(
    files.every(
      (file) =>
        file === "LICENSE" ||
        file === "README.md" ||
        file === "package.json" ||
        file === "examples/prepare-realtime-connection.mjs" ||
        file === "examples/create-session.mjs" ||
        file === "examples/send-message.mjs" ||
        file === "examples/read-usage.mjs" ||
        file === "examples/serve-connector.mjs" ||
        file === "examples/lamp-backend.mjs" ||
        file === "examples/control-turn.mjs" ||
        file === "examples/upload-file.mjs" ||
        file === "examples/submit-audio.mjs" ||
        file === "examples/flash-device.mjs" ||
        /^dist\/.+\.(?:js|d\.ts|map)$/.test(file),
    ),
  );

  const tarball = path.join(temporary, pack.filename);
  await writeFile(
    path.join(temporary, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball],
    {
      cwd: temporary,
      stdio: "pipe",
    },
  );

  await writeFile(
    path.join(temporary, "consumer.ts"),
    `import type {
      AudioTurnInput, AudioTurnEvent, AudioTurnResult,
      UserFile, FileUploadCapabilities, FileUpload, FileUploadStatus,
      FileUploadPart, UploadedFilePart, FilePage, FileContent, FileDownloadGrant,
      EndUserClient, BillingPrincipalBucket,
      AgentTemplatePage,
      AgentModelCatalog,
      SessionPage,
      CreateSessionOptions,
      SessionListOptions,
      SessionSandboxSelection,
      SwitchTemplateInput,
      TemplateSwitchReceipt,
      TemplateSwitchStatus,
      TurnRecord,
      TurnState,
      OperationRecord,
      Organization,
      EndUser,
      Session,
      RealtimeAudioFormats,
      RealtimeConnectGrant,
      RealtimeConnection,
      RealtimeModelCatalog,
      RealtimeModelSelection,
      OpenRealtimeConnectionResult,
      TurnResult,
      CreateTurnInput,
      SessionInteraction,
      SessionInteractionPage,
      SessionTimelinePage,
      TurnPage,
      WaitForResultOptions,
      OrganizationUserUsageSummary, OrganizationUserUsageDetails,
      OrganizationUserUsageOptions, OrganizationUserUsageDetailsOptions,
      TurnCommandInput,
      RetryReceipt,
      SessionEvent, SessionIdleEvent,
      ClientToolDeclaration, ClientToolSet, ReplaceClientToolsOptions,
      ConnectOptions, ClientToolHandlers, SendOptions, SessionConnectionEnd, SessionConnection,
      Template, TemplateContent, TemplateCatalog, TemplatePage, SkillUpload, SkillDetail,
      SkillAllowlist, SkillAllowlistEntry, SkillAllowlistAddedBy,
      McpServerRegistrations, UserMcpAuthorizations, McpServerRegistration, McpAuthorizationMode,
      OrganizationMcpAuthorization, EndUserMcpAuthorization, McpCatalog, McpOAuthStart, McpOAuthReturn,
      McpAuthorizationRequirements, McpAuthorizationRequiredDetails, OrganizationMcpCredential,
      KnownSessionEvent,
      Connector, ServeConnectorOptions, ServedConnector, ServedConnectorEnd,
      NotifiedFile, FileNotificationRefusal, SessionDriveFiles, SessionDriveFileReadOptions, SessionDriveFileTicket,
      OperationResultPointer,
      EndUserVariable, EndUserVariableMaxLength, EndUserVariableValue,
      CreateEndUserVariableInput, UpdateEndUserVariableInput, EndUserVariableValuesPatch,
    } from "@tidblink/server";
    import {
      TIDB_LINK_API_VERSION,
      TIDB_LINK_REVISION,
      OutcomeUnknownError,
      TurnWaitTimeoutError,
      TurnFailedError,
      TurnInterruptedError,
      InputNotAppliedError,
      TiDBLinkApiError,
      TiDBLinkError,
      OrganizationClient,
      asKnownSessionEvent,
      ConflictError,
      DriveFileVersionConflictError,
      readMcpOAuthReturn,
    } from "@tidblink/server";
    // @ts-expect-error HTTP callback Connectors were retired; serve Connectors over Backend Connections.
    import { ConnectorKeySet, verifyConnectorCallback, readConnectorCallContext } from "@tidblink/server";
    // @ts-expect-error Connector transports were retired with registration.
    import type { ConnectorTransport } from "@tidblink/server";
    // @ts-expect-error Connector registration types were removed with registration.
    import type { RegisterConnectorInput, UpdateConnectorInput, ConnectorVersionOptions } from "@tidblink/server";
    // @ts-expect-error Previous compatibility constants and error exports have no aliases.
    import { AGENT_SERVICE_API_VERSION, AGENT_SERVICE_REVISION, AgentStackError, AgentStackApiError } from "@tidblink/server";
    // @ts-expect-error Workspace authority was removed from the supported SDK.
    import { WorkspaceClient } from "@tidblink/server";
    // @ts-expect-error User API Key authority was removed from the supported SDK.
    import { UserClient } from "@tidblink/server";
    // @ts-expect-error The core Agent was retired; Sessions are created from a Template.
    import { Agent } from "@tidblink/server";
    // @ts-expect-error Agent records were retired with the core Agent.
    import type { AgentRecord, CreateAgentInput, UpdateAgentInput } from "@tidblink/server";

    declare const baseUrl: string;
    declare const organizationApiKey: string;
    const organization = new OrganizationClient({ baseUrl, apiKey: organizationApiKey });
    const owner: EndUserClient = organization.user("user_1");
    // @ts-expect-error The core Agent was retired.
    owner.getAgent("agent_1");
    // @ts-expect-error The core Agent was retired.
    owner.listAgents();
    // @ts-expect-error The core Agent was retired.
    owner.createAgent({ agentTemplateId: "template_1", idempotencyKey: "agent-1" });
    // @ts-expect-error The core Agent was retired, and with it the Organization unlink.
    organization.unlinkAgent("user_1", "agent_1");
    // @ts-expect-error Schedulers are not part of the supported SDK.
    owner.schedulers.list();
    const principal: BillingPrincipalBucket = "organization_user";
    // @ts-expect-error User API Key management was removed with User authority.
    organization.createUserApiKey("user_1", { name: "backend" });
    async function provisionEndUser(): Promise<EndUser> {
      const current: Organization = await organization.getOrganization();
      const created: EndUser = await organization.createEndUser({
        externalId: "customer_1", displayName: "Customer",
      });
      const users: EndUser[] = await organization.listEndUsers();
      const found: EndUser = await organization.getEndUser(created.userId);
      const deleted: void = await organization.deleteEndUser(created.userId);
      void deleted;
      void current; void users;
      return found;
    }
    async function managementWorkflow(zipBytes: Uint8Array): Promise<Template> {
      const catalog: TemplateCatalog = await organization.templates.catalog();
      const content: TemplateContent = {
        identity: { agentName: "Ava" },
        sandbox: { profileId: catalog.sandboxes[0]!.id },
        realtime: { language: "en-US" },
      };
      const silent: TemplateContent = { ...content, realtime: null };
      void silent;
      const created: Template = await organization.templates.create({ displayName: "Ava", content, idempotencyKey: "template-1" });
      const page: TemplatePage = await organization.templates.list({ lifecycleStatus: "active" });
      // @ts-expect-error Replacement requires the ETag and an idempotency key.
      await organization.templates.replace(created.template.id, { displayName: "Ava", content }, {});
      const upload: SkillUpload = await organization.skills.upload({ bytes: zipBytes, idempotencyKey: "skill-1" });
      const done: SkillUpload = await organization.skills.waitForUpload(upload.uploadId, { until: ["done"] });
      const detail: SkillDetail = await organization.skills.get(done.skillId);
      const restricted: TemplateContent = {
        ...content,
        skills: [{ skillId: done.skillId, version: done.version!, restricted: true }],
      };
      const marked: boolean | undefined = restricted.skills?.[0]?.restricted;
      void page; void detail; void marked;
      return organization.templates.archive(created.template.id, { ifMatch: created.template.etag, idempotencyKey: "archive-1" });
    }
    async function connectorWorkflow(handlers: ClientToolHandlers): Promise<string> {
      const options: ServeConnectorOptions = {
        name: "orders",
        tools: {
          ...handlers,
          get_order: {
            description: "Read one of the user's orders",
            parameters: { type: "object", properties: { orderId: { type: "string" } } },
            run: async (args, context) => {
              const connector: { id: string; name: string } | undefined = context.connector;
              void connector;
              return { orderId: args.orderId, userId: context.userId };
            },
          },
        },
        onError: (error: unknown) => void error,
      };
      const served: ServedConnector = await organization.serveConnector(options);
      const end: ServedConnectorEnd = await served.closed;
      void end;
      await served.close();
      const listed: Connector[] = await organization.connectors.list();
      const name: string = (await organization.connectors.get(served.connectorId)).displayName;
      void listed; void name;
      // @ts-expect-error A Connector record has no transport or registration fields.
      void (await organization.connectors.get(served.connectorId)).transport;
      // @ts-expect-error Connectors are created by serving them, not registered.
      await organization.connectors.register({ displayName: "Orders", endpointUrl: "https://orders.example.com/mcp" });
      // @ts-expect-error Connectors are not activated; serving one makes it callable.
      await organization.connectors.activate(served.connectorId, { expectedConnectorVersion: 1 });
      return served.connectorId;
    }
    async function endUserVariablesWorkflow(user: EndUserClient): Promise<EndUserVariableValue[]> {
      const maxLength: EndUserVariableMaxLength = 8192;
      const input: CreateEndUserVariableInput = { name: "memory", description: "What the child told the lamp", maxLength };
      const created: EndUserVariable = await organization.endUserVariables.create(input);
      const listed: EndUserVariable[] = await organization.endUserVariables.list();
      const read: EndUserVariable = await organization.endUserVariables.get("昵称");
      const templateName: string | undefined = read.templates[0]?.displayName;
      const change: UpdateEndUserVariableInput = { name: "nickname" };
      const renamed: EndUserVariable = await organization.endUserVariables.update(read.name, change, { ifMatch: read.etag });
      // @ts-expect-error An update needs the variable's ETag.
      await organization.endUserVariables.update(read.name, change, {});
      // @ts-expect-error The maximum length is one of the fixed options.
      await organization.endUserVariables.create({ name: "mood", maxLength: 100 });
      await organization.endUserVariables.delete(renamed.name, { ifMatch: renamed.etag });
      const values: EndUserVariableValue[] = await user.variables.list();
      const memory = values.find((value) => value.name === created.name)!;
      const current: string | null = memory.value;
      const written: EndUserVariableValue = await user.variables.set(memory.name, "Likes dinosaurs", { expectedRevision: memory.revision });
      const unset: EndUserVariableValue = await user.variables.unset("nickname");
      // @ts-expect-error A revision is a number; the SDK sends it as If-Match.
      await user.variables.set("nickname", "Ming", { expectedRevision: '"3"' });
      // @ts-expect-error Values are strings; unset returns a variable to its default.
      await user.variables.set("nickname", null);
      const patch: EndUserVariableValuesPatch = { set: { nickname: "Ming" }, unset: ["mood"] };
      void listed; void templateName; void current; void written; void unset;
      return user.variables.patch(patch);
    }
    async function connectionWorkflow(session: Session) {
      const tools: ClientToolHandlers = {
        set_light: {
          description: "Turn the lamp on or off",
          parameters: { type: "object", properties: { on: { type: "boolean" } } },
          run: async (args, context) => { const signal: AbortSignal = context.signal; void signal; return args.on ? "on" : "off"; },
        },
      };
      const options: ConnectOptions = {
        tools,
        cursor: "12",
        onCursor: async (cursor: string) => { void cursor; },
        onTranscript: (transcript) => { const text: string = transcript.text; void text; },
        onFile: async (file: NotifiedFile) => {
          const updatedAt: string | null = file.updatedAt;
          const bytes: Uint8Array = await session.files.read(file.path, { version: file.version });
          void updatedAt; void bytes;
        },
        onEvent: (event: SessionEvent) => {
          const known: KnownSessionEvent | undefined = asKnownSessionEvent(event);
          if (known?.type === "agent.session.turn.item.added" && known.data.event === "operation_step") { const file: NotifiedFile | undefined = known.data.payload.file; const refusal: FileNotificationRefusal | undefined = known.data.payload.fileRefusal; void file; void refusal; }
          if (known?.type === "agent.session.turn.requires_action") { const callId: string = known.data.payload.calls[0]!.callId; void callId; }
          if (known?.type === "agent.session.idle") { const idle: SessionIdleEvent = known; const turnId: string | null = idle.data.turnId; void turnId; }
        },
      };
      const conn: SessionConnection = await session.connect(options);
      const send: SendOptions = { clientEventId: "msg-1", onProgress: (draft: string) => { void draft; } };
      const reply: TurnResult = await conn.send("Too bright", send);
      const grant = await conn.realtimeGrant({ metadata: { device: "lamp-1" } });
      const token: string = grant.connectToken;
      const end: SessionConnectionEnd = await conn.closed;
      if (end.reason === "error") { const cause: unknown = end.error; void cause; }
      const files: SessionDriveFiles = session.files;
      const readOptions: SessionDriveFileReadOptions = { version: "v1", requestId: "read-1" };
      const ticket: SessionDriveFileTicket = await files.createDownloadTicket("build/firmware.bin", readOptions);
      const ticketUrl: string = ticket.url;
      try { await files.read("build/firmware.bin", readOptions); } catch (error) {
        if (error instanceof DriveFileVersionConflictError) { const conflict: ConflictError = error; void conflict; }
      }
      const turn = await session.getTurn("turn_1");
      for (const operation of turn.operations) {
        const pointer: OperationResultPointer | null | undefined = operation.resultPointer;
        if (operation.kind === "file.notify" && pointer?.kind === "file_notification") { const version: string = pointer.version; void version; }
        if (operation.kind === "file.notify" && operation.fileRefusal) { const reason: string = operation.fileRefusal.reason; const tried: string | undefined = operation.fileRefusal.path; void reason; void tried; }
      }
      // @ts-expect-error A Session file read has no other options.
      await files.read("a.bin", { ifMatch: "x" });
      void ticketUrl;
      // @ts-expect-error observe is a boolean.
      await session.connect({ observe: "yes" });
      // @ts-expect-error The SSE subscription APIs are removed; use connect().
      session.subscribe();
      // @ts-expect-error The SSE event stream is removed; use connect({ onEvent }).
      session.events();
      // @ts-expect-error REST Client Tool results are removed; tools run on a connection.
      session.submitClientToolOutput({});
      void reply; void token;
    }
    async function clientToolsWorkflow(session: Session, user: EndUserClient) {
      const tool: ClientToolDeclaration = {type:"function",name:"lookup_order",description:"Read an order",parameters:{type:"object",properties:{orderId:{type:"string"}}}};
      const created: Session = await user.createSession({templateId:"template_1",idempotencyKey:"tools-session",tools:[tool]});
      const set: ClientToolSet = await session.getClientTools();
      const options: ReplaceClientToolsOptions = {ifMatch:set.etag};
      const replaced: ClientToolSet = await session.replaceClientTools([],options);
      void created; void replaced;
    }
    async function controlWorkflow(session: Session): Promise<TurnResult> {
      const input: TurnCommandInput = { clientEventId: "cancel-command", turnId: "turn" };
      const cancellation: SessionInteraction = await session.cancel(input);
      const retried: RetryReceipt = await session.retry({ ...input, clientEventId: "retry-command" });
      void cancellation;
      return session.waitForResult(retried.clientEventId);
    }
    async function audioWorkflow(session: Session): Promise<AudioTurnResult> {
      const input: AudioTurnInput = {bytes:new Uint8Array([1]),filename:"voice.wav",contentType:"audio/wav",billingTag:null};
      for await (const event of session.streamAudio(input)) {
        const typed: AudioTurnEvent = event;
        if (typed.event === "turn_finished") { const status: "succeeded" | "failed" | "interrupted" = typed.payload.status; void status; }
      }
      // @ts-expect-error Audio does not accept ordinary input identities or promise text replay.
      session.audio({...input,clientEventId:"text-only"});
      return session.audio(input);
    }
    async function skillAllowlistWorkflow(user: EndUserClient): Promise<SkillAllowlistEntry[]> {
      const allowlist: SkillAllowlist = user.skillAllowlist;
      const added: SkillAllowlistEntry = await allowlist.add("skill_1", { requestId: "allow-1" });
      const addedBy: SkillAllowlistAddedBy = added.addedBy;
      if (addedBy.kind === "organization_api_key") { const keyId: string = addedBy.organizationApiKeyId; void keyId; }
      const removed: void = await allowlist.remove("skill_1", { signal: AbortSignal.timeout(1000) });
      // @ts-expect-error The Allowlist names one Skill per change.
      await allowlist.add(["skill_1"]);
      // @ts-expect-error Allowlist changes are idempotent and take no key.
      await allowlist.add("skill_1", { idempotencyKey: "allow-1" });
      void removed;
      return allowlist.list();
    }
    void skillAllowlistWorkflow;
    async function mcpWorkflow(user: EndUserClient, returnPage: URL): Promise<EndUserMcpAuthorization | null> {
      const servers: McpServerRegistrations = organization.mcpServers;
      const mode: McpAuthorizationMode = "end_user_oauth";
      const created: McpServerRegistration = await servers.create({ displayName: "Orders", endpointUrl: "https://tools.example.com/mcp", authorizationMode: mode });
      const renamed: McpServerRegistration = await servers.update(created.serverId, { oauthClient: null }, { expectedServerVersion: created.serverVersion });
      await servers.disable(renamed.serverId, { expectedServerVersion: renamed.serverVersion });
      await servers.enable(renamed.serverId);
      const credential: OrganizationMcpCredential = { clientId: "client_1", clientSecret: "secret_1" };
      const shared: OrganizationMcpAuthorization = await servers.setAuthorization(created.serverId, credential);
      const tools: string[] | undefined = shared.catalog?.toolNames;
      const urls: string[] = await servers.setOAuthReturnUrls([returnPage.origin + returnPage.pathname]);
      // @ts-expect-error A credential is a token or client credentials, not both.
      await servers.setAuthorization(created.serverId, { token: "t", clientId: "c", clientSecret: "s" });
      // @ts-expect-error An update applies at the serverVersion read.
      await servers.update(created.serverId, { displayName: "Desk" });
      // @ts-expect-error These routes have no command replay.
      await servers.create({ displayName: "Orders", endpointUrl: "https://tools.example.com/mcp", authorizationMode: mode }, { idempotencyKey: "k" });
      // @ts-expect-error Registrations belong to the Organization; there is no personal scope.
      await servers.create({ displayName: "Orders", endpointUrl: "https://tools.example.com/mcp", authorizationMode: "personal_static_token" });
      const authorizations: UserMcpAuthorizations = user.mcpAuthorizations;
      const needs: McpAuthorizationRequirements = await authorizations.requirementsForTemplate("template_1");
      const sessionNeeds: McpAuthorizationRequirements = await authorizations.requirementsForSession("session_1");
      const start: McpOAuthStart = await authorizations.startOAuth(created.serverId, { returnUrl: returnPage.toString() });
      const tokenSet: EndUserMcpAuthorization = await authorizations.setToken(created.serverId, "token");
      const owner: "end_user" = tokenSet.owner.kind;
      void renamed; void tools; void urls; void needs.registrations[0]?.satisfiedBy; void sessionNeeds.ready; void start.authorizationUrl; void owner;
      const returned: McpOAuthReturn | null = readMcpOAuthReturn(returnPage);
      if (returned?.status === "failed") { const reason: string = returned.reason; void reason; return null; }
      if (!returned) return null;
      // @ts-expect-error A pending return carries a confirmation, not a reason.
      void returned.reason;
      try {
        return await authorizations.confirmOAuth(returned.serverId, { confirmation: returned.confirmation });
      } catch (error) {
        if (error instanceof ConflictError && error.code === "mcp_authorization_required") {
          const details = error.details as McpAuthorizationRequiredDetails;
          void details.registrations[0]?.reason;
        }
        throw error;
      } finally {
        await authorizations.revoke(created.serverId);
        await servers.delete(created.serverId);
      }
    }
    void mcpWorkflow;
    async function fileWorkflow(user: EndUserClient): Promise<UserFile> {
      const capabilities: FileUploadCapabilities = await user.files.capabilities();
      const intent: FileUpload = await user.files.createUpload({originalName:"empty", byteSize:0, sha256:"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", contentType:null,idempotencyKey:"empty-file"});
      const status: FileUploadStatus = await user.files.getUpload(intent.uploadId);
      const part: FileUploadPart = await user.files.presignPart(intent.uploadId,1,"a".repeat(64));
      const uploaded: UploadedFilePart = await user.files.uploadPart(part,new Uint8Array());
      await user.files.completeUpload(intent.uploadId,[uploaded]);
      const page: FilePage = await user.files.list({history:true,limit:1});
      const content: FileContent = await user.files.getContent(intent.file.fileId);
      if(content.type === "download") { const grant: FileDownloadGrant = content.grant; await user.files.downloadFromGrant(grant); }
      await user.files.download(intent.file.fileId);
      const deleted: void = await user.files.delete(intent.file.fileId);
      void deleted;
      await user.files.cancelUpload(intent.uploadId);
      void capabilities; void status; void page;
      return user.files.upload({originalName:"empty",bytes:new Uint8Array(),idempotencyKey:"another-file"});
    }
    async function usageWorkflow() {
      const range: OrganizationUserUsageOptions = {from:"2030-01-02T00:00:00.000Z",to:"2030-01-03T00:00:00.000Z",interval:"hour",templateId:"template_1"};
      const target: OrganizationUserUsageSummary = await organization.getUserUsage("user_1",range);
      const pageOptions: OrganizationUserUsageDetailsOptions = {from:range.from,to:range.to,kind:"llm",limit:1};
      const page: OrganizationUserUsageDetails = await organization.getUserUsageDetails("user_1",pageOptions);
      const cost: number | null | undefined = page.items[0]?.costMicros;
      const cursor: string | null = page.nextCursor;
      // @ts-expect-error Usage is read through the Organization client with an explicit target.
      await owner.getUsage(range);
      // @ts-expect-error Organization aggregate requires an explicit target User.
      await organization.getUserUsage(range);
      void target;void cost;void cursor;
    }
    async function lifecycleWorkflow(): Promise<Session> {
      const user = owner;
      const templates: AgentTemplatePage = await user.listAgentTemplates({limit:1});
      const models: AgentModelCatalog = await user.listModels();
      const sandbox: SessionSandboxSelection = {profileId:null,workingDirectory:"work"};
      const options: CreateSessionOptions = {templateId:templates.templates[0]!.agentTemplateId,idempotencyKey:"session-1",model:models.effectiveDefaultModel,additionalInstructions:"Concise",sandbox,acknowledgeSessionRecall:true};
      const session: Session = await user.createSession(options);
      await session.rename("My Session");
      await session.suggestName({userText:"Hello"});
      await session.setBillingTag({key:"account",value:"customer"});
      await session.setModel("dynamic.model");
      const current = session;
      // The README's thinking example, as written.
      const listed = models.models.find((item) => item.model === current.model);
      if (listed?.thinking === "switchable") await current.setThinking("on");
      else if (listed && listed.thinking !== "always") { const none: "none" = listed.thinking; void none; }
      const listOptions: SessionListOptions = {limit:1,templateId:"template_1"};
      const page: SessionPage = await user.listSessions(listOptions);
      // @ts-expect-error Retired Template versions are not creation selectors.
      user.createSession({templateId:"template_1",idempotencyKey:"a",templateVersion:1});
      // @ts-expect-error Session creation requires a recoverable identity.
      user.createSession({templateId:"template_1"});
      // @ts-expect-error Session creation requires an explicit Template; there is no default.
      user.createSession({idempotencyKey:"s"});
      // @ts-expect-error Sessions are no longer created from an Agent.
      user.createSession({agentId:"agent_1",idempotencyKey:"s"});
      // @ts-expect-error Native Hardware binding is not part of the SDK.
      user.createSession({templateId:"template_1",idempotencyKey:"s",hardwareIds:["hw_1"]});
      // @ts-expect-error Models no longer depend on an Agent.
      user.listModels({agentId:"agent_1"});
      const turns: TurnPage = await session.history();
      const bound: NonNullable<OperationRecord["source"]> = {type:"hardware",method:"turn_on",hardwareBindingId:"hb_1"};
      const historical: NonNullable<OperationRecord["source"]> = {type:"hardware",method:"turn_on",hardwareRequirementId:"lamp"};
      void bound; void historical;
      for (const turn of turns.turns as TurnRecord[]) {
        // @ts-expect-error A Template Handoff Turn has no user Message; narrow on kind first.
        void turn.userMessage.content;
        if (turn.kind === "template_handoff") { const target: string = turn.agentTemplateId; void target; }
        else { const text: string = turn.userMessage.content; const frozen: string | null = turn.agentTemplateId; void text; void frozen; }
      }
      // The README's switch example, as written.
      const nextTemplateId = "template_2"; const switchKey = "switch-1";
      const receipt = await session.switchTemplate({
        templateId: nextTemplateId,
        idempotencyKey: switchKey,
      });
      if (receipt.status === "pending") {
        const handoff = await session.getTurn(receipt.handoffTurnId);
        if (handoff.status !== "running") await session.refresh();
        const state: TurnState = await session.getTurnState(receipt.handoffTurnId);
        const stopRequestedAt: string | null = state.stopRequestedAt;
        void stopRequestedAt;
      } else if (receipt.status === "failed") {
        console.warn(receipt.error.code);
      }
      const switchInput: SwitchTemplateInput = {templateId:"template_2",idempotencyKey:"switch-1",acknowledgeSessionRecall:true};
      const switched: TemplateSwitchReceipt = await session.switchTemplate(switchInput);
      const switchStatus: TemplateSwitchStatus = switched.status;
      const pendingHandoff: string = switched.status === "pending" ? switched.handoffTurnId : "";
      // @ts-expect-error Only a pending receipt guarantees a Handoff Turn.
      const anyHandoff: string = switched.handoffTurnId;
      // @ts-expect-error An unchanged switch runs no Handoff Turn.
      const noHandoff: string = switched.status === "unchanged" ? switched.handoffTurnId : "";
      void switchStatus; void pendingHandoff; void anyHandoff; void noHandoff;
      // @ts-expect-error A Template switch requires a recoverable identity.
      session.switchTemplate({templateId:"template_2"});
      // @ts-expect-error The SDK names the target templateId, not the wire field.
      session.switchTemplate({agentTemplateId:"template_2",idempotencyKey:"switch-1"});
      void page;
      return session.delete();
    }
    async function realtimeWorkflow(session: Session): Promise<RealtimeConnection> {
      const user = owner;
      const catalog: RealtimeModelCatalog = await user.listRealtimeModels();
      const current: RealtimeModelSelection = await session.getRealtimeModelSelection();
      const selected: RealtimeModelSelection = await session.setRealtimeModel(catalog.models[0]!.id, { ifMatch: current.etag });
      const audio: RealtimeAudioFormats = {
        input: { encoding: "pcm16", sampleRate: 16000, channels: 1 },
        output: { encoding: "opus", sampleRate: 24000, channels: 1, packetDurationMs: 20, bitrate: 24000 },
      };
      const prepared: OpenRealtimeConnectionResult = await session.openRealtimeConnection({ audio });
      const grant: RealtimeConnectGrant = await session.createRealtimeConnectToken();
      void selected; void prepared; void grant;
      const inspected: RealtimeConnection = await session.getRealtimeConnection();
      return session.endRealtimeConnection().then(() => inspected);
    }
    // @ts-expect-error Retired Service User handles are not an Organization capability.
    organization.serviceUser("user_1");
    // @ts-expect-error Native End User creation replaces the retired Service User operation.
    organization.createServiceUser({ displayName: "Customer" });
    // @ts-expect-error The owner is selected with organization.user(), not a client option.
    new OrganizationClient({ baseUrl, apiKey: organizationApiKey, userId: "user_1" });
    // @ts-expect-error Runtime selection is not an Agent configuration capability.
    const removedRuntime: CreateSessionOptions = { templateId:"template_1", idempotencyKey:"a", runtime: { backend: "codex", authId: "removed" } };
    declare const session: Session;
    session.setModel("deployment.model");
    // @ts-expect-error Structured Turn output is not supported.
    session.turn({ clientEventId:"input_1", text: "Hello", outputSchema: { type: "object" } });
    async function textWorkflow(session: Session): Promise<TurnResult> {
      const input: CreateTurnInput = {clientEventId:"input_1",text:"Hello"};
      const accepted: SessionInteraction = await session.submitMessage(input);
      const recovered: SessionInteraction | null = await session.reconcileInteraction(input.clientEventId);
      const interactions: SessionInteractionPage = await session.listInteractions({limit:1});
      const turns: TurnPage = await session.history({cursor:"opaque"});
      const timeline: SessionTimelinePage = await session.timeline({limit:1});
      for(const turn of turns.turns) {
        if(turn.executor === "realtime_model") { const id: string = turn.realtime.connectionId; void id; }
      }
      const options: WaitForResultOptions = {timeoutMs:1000,pollIntervalMs:50};
      void accepted; void recovered; void interactions; void timeline;
      // @ts-expect-error A caller-persisted input identity is required.
      session.turn({text:"Hello"});
      // @ts-expect-error The obsolete response-owned Turn stream is removed.
      session.streamTurn(input);
      return session.waitForResult(input.clientEventId,options);
    }
    function recover(error: unknown) {
      if(error instanceof OutcomeUnknownError || error instanceof TurnWaitTimeoutError || error instanceof TurnFailedError || error instanceof TurnInterruptedError || error instanceof InputNotAppliedError) {
        const inputId: string | undefined = error.inputId;
        const sessionId: string | undefined = error.sessionId;
        void inputId; void sessionId;
      }
    }
    void textWorkflow; void recover;
    void TIDB_LINK_API_VERSION;
    void TIDB_LINK_REVISION;
    const apiError: TiDBLinkError = new TiDBLinkApiError({ status: 400, code: "test", message: "safe" });
    void apiError;
    void WorkspaceClient;
    void UserClient;
    void Agent;
    void removedRuntime;
    void provisionEndUser;
    void endUserVariablesWorkflow;
    void lifecycleWorkflow;
    void realtimeWorkflow;
    `,
  );
  // Gated features have their own entry; the root entry's types stay as they are.
  await writeFile(
    path.join(temporary, "gated.ts"),
    `import { OrganizationClient, TiDBLinkApiError, type Session, type SessionPage } from "@tidblink/server";
    import { agents, FeatureNotEnabledError } from "@tidblink/server/gated";
    import type { Agent, AgentPage, AgentSessionDefaults, GatedFeature } from "@tidblink/server/gated";
    // @ts-expect-error Gated features are not exported from the root entry.
    import { FeatureNotEnabledError as RootFeatureNotEnabledError, agents as rootAgents } from "@tidblink/server";
    declare const organization: OrganizationClient;
    async function agentWorkflow(): Promise<Session> {
      const user = organization.user("user_1");
      const sessionDefaults: AgentSessionDefaults = { templateId: "template_1", additionalInstructions: "Use metric units." };
      try {
        const agent: Agent = await agents(user).create({ name: "Support", sessionDefaults, idempotencyKey: "agent-1" });
        const page: AgentPage = await agents(user).list({ limit: 10 });
        // @ts-expect-error Listed Agents carry no ETag; get one to update it.
        void page.agents[0]!.etag;
        const updated: Agent = await agents(user).update(agent.agentId, { name: "Help" }, { ifMatch: agent.etag });
        // @ts-expect-error An update needs the Agent's ETag.
        await agents(user).update(agent.agentId, { name: "Help" }, {});
        // @ts-expect-error The Agent supplies the Template.
        await agents(user).createSession(agent.agentId, { idempotencyKey: "session-1", templateId: "template_2" });
        const sessions: SessionPage = await agents(user).listSessions(agent.agentId);
        void updated; void sessions;
        // Without the Agent, the same settings create the same kind of Session.
        await user.createSession({ ...agent.sessionDefaults, idempotencyKey: "session-2" });
        return agents(user).createSession(agent.agentId, { idempotencyKey: "session-1", model: "model_1" });
      } catch (error) {
        if (error instanceof FeatureNotEnabledError) {
          const feature: GatedFeature = error.feature;
          const ordinary: TiDBLinkApiError = error;
          void feature; void ordinary;
        }
        throw error;
      }
    }
    // @ts-expect-error agents() takes the End User client, not the Organization client.
    agents(organization);
    void agentWorkflow; void RootFeatureNotEnabledError; void rootAgents;
    `,
  );
  const tsc = path.join(
    repositoryRoot,
    "node_modules",
    "typescript",
    "bin",
    "tsc",
  );
  execFileSync(
    process.execPath,
    [
      tsc,
      "--noEmit",
      "--strict",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--target",
      "ES2023",
      "--lib",
      "ES2023,DOM,DOM.Iterable",
      "consumer.ts",
      "gated.ts",
    ],
    { cwd: temporary, encoding: "utf8", stdio: "pipe" },
  );

  const installedRoot = path.join(
    temporary,
    "node_modules",
    "@tidblink",
    "server",
  );
  const installedPackage = JSON.parse(
    await readFile(path.join(installedRoot, "package.json"), "utf8"),
  );
  assert.equal(installedPackage.dependencies, undefined);
  assert.equal(installedPackage.tidbLinkApiVersion, "0.0.1");
  const sourcePackage = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.match(installedPackage.tidbLinkRevision, /^[0-9a-f]{40}$/);
  assert.equal(
    installedPackage.tidbLinkRevision,
    sourcePackage.tidbLinkRevision,
  );
  assert.equal(
    installedPackage.tidbLinkOpenApiSha256,
    sourcePackage.tidbLinkOpenApiSha256,
  );
  for (const prefix of ["Provisioning", "Realtime", "Lifecycle", "Text"]) {
    assert.equal("tidbLink" + prefix + "Revision" in installedPackage, false);
    assert.equal("tidbLink" + prefix + "OpenApiSha256" in installedPackage, false);
  }
  assert.equal(installedPackage.name, "@tidblink/server");
  assert.match(installedPackage.version, /^0\./);
  assert.equal(installedPackage.type, "module");
  assert.equal(installedPackage.engines.node, ">=22.12");
  assert.deepEqual((await readdir(installedRoot)).sort(), [
    "LICENSE",
    "README.md",
    "dist",
    "examples",
    "package.json",
  ]);

  const publishedFiles = await readdir(installedRoot, {
    recursive: true,
    withFileTypes: true,
  });
  const credentialPattern =
    /ti_(?:org|user)_[A-Za-z0-9]{1,64}_[A-Za-z0-9_-]{43}|rct_[A-Za-z0-9_-]{16,}|ag9_oak\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{32,}|ag9_uak_[A-Za-z0-9]{1,64}_[A-Za-z0-9_-]{32,}/;
  for (const file of publishedFiles) {
    if (!file.isFile()) continue;
    const contents = await readFile(
      path.join(file.parentPath, file.name),
      "utf8",
    );
    assert.doesNotMatch(contents, credentialPattern);
  }

  await writeFile(
    path.join(temporary, "consumer.mjs"),
    `
    import assert from "node:assert/strict";
    import { createServer } from "node:http";
    import * as sdk from "@tidblink/server";
    import * as gated from "@tidblink/server/gated";
    assert.deepEqual(Object.keys(gated).sort(), ["Agents", "FeatureNotEnabledError", "agents"]);
    assert(!("agents" in sdk) && !("FeatureNotEnabledError" in sdk));
    assert(new gated.FeatureNotEnabledError({ status: 403, code: "x", message: "x", feature: "agents" }) instanceof sdk.TiDBLinkApiError);
    assert.equal(sdk.TIDB_LINK_API_VERSION, "0.0.1");
    assert.equal(sdk.TIDB_LINK_REVISION, ${JSON.stringify(installedPackage.tidbLinkRevision)});
    const { prepareRealtimeConnection } = await import("@tidblink/server/examples/prepare-realtime-connection.mjs");
    const { readUserUsage } = await import("@tidblink/server/examples/read-usage.mjs");
    assert.equal(typeof readUserUsage,"function");
    const { sendMessageWorkflow } = await import("@tidblink/server/examples/send-message.mjs");
    assert.equal(typeof sendMessageWorkflow,"function");
    const { uploadFileWorkflow } = await import("@tidblink/server/examples/upload-file.mjs");
    assert.equal(typeof uploadFileWorkflow,"function");
    const { submitAudioWorkflow } = await import("@tidblink/server/examples/submit-audio.mjs");
    assert.equal(typeof submitAudioWorkflow,"function");
    const { createLampBackend, memoryStore } = await import("@tidblink/server/examples/lamp-backend.mjs");
    assert.equal(typeof createLampBackend, "function");
    assert.equal(typeof memoryStore, "function");
    const { connectDeviceFlasher, downloadingDevice, flashDeviceWorkflow } = await import("@tidblink/server/examples/flash-device.mjs");
    assert.equal(typeof connectDeviceFlasher, "function");
    assert.equal(typeof downloadingDevice, "function");
    assert.equal(typeof flashDeviceWorkflow, "function");
    const { createSessionWorkflow } = await import("@tidblink/server/examples/create-session.mjs");
    assert.equal(typeof createSessionWorkflow, "function");
    assert.equal(typeof prepareRealtimeConnection, "function");
    assert.equal(sdk.ServiceUser, undefined);
    assert.equal(sdk.UserClient, undefined);
    assert.equal(sdk.Agent, undefined);
    for (const name of ["parseSessionEvent", "StreamIdleError", "ObservationStoppedError"])
      assert.equal(sdk[name], undefined, name);
    for (const name of ["AGENT_SERVICE_API_VERSION", "AGENT_SERVICE_REVISION", "AgentStackError", "AgentStackApiError", "TIDB_LINK_PROVISIONING_REVISION", "TIDB_LINK_REALTIME_REVISION", "TIDB_LINK_LIFECYCLE_REVISION", "TIDB_LINK_TEXT_REVISION"]) {
      assert.equal(sdk[name], undefined);
    }
    const orgKey = "ti_org_key_" + "x".repeat(43);
    const userKey = "ti_user_key_" + "y".repeat(43);
    const requests = [];
    const server = createServer((request, response) => {
      requests.push({ method: request.method, url: request.url, key: request.headers.authorization });
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/v1/org/users/user_1/sessions") {
        response.end(JSON.stringify({ sessions: [], hasMore: false, nextCursor: null }));
      } else if (request.url === "/api/v1/org/users/user_1/realtime-models") {
        response.end(JSON.stringify({
          defaultModel: "voice-a",
          models: [{ id: "voice-a", label: "Voice A", available: true, isDefault: true, languages: ["en-US"], endpointingModes: ["client"], audio: { input: [], output: [] } }],
        }));
      } else if (request.url === "/api/v1/org/users/user_1/sessions/session_1") {
        response.end(JSON.stringify({ session: {
          realtimeModel: "voice-a", realtimeModelRevision: 1,
          realtimeModelEtag: "realtime-v1", realtimeLanguage: "en-US",
        } }));
      } else if (request.url === "/api/v1/org/users/user_1/sessions/session_1/realtime") {
        response.writeHead(201).end(JSON.stringify({
          realtimeConnection: {
            object: "realtime_connection", id: "rtc_1", sessionId: "session_1",
            provider: { name: "mock", region: "test", model: "voice-a" }, status: "connecting",
            audio: { input: { encoding: "pcm16", sampleRate: 16000, channels: 1 }, output: { encoding: "pcm16", sampleRate: 24000, channels: 1 } },
            activeTaskTurnId: null, usage: { inputAudioSec: 0, outputAudioSec: 0, thoughtTokens: 0, textTokens: 0 },
            metadata: {}, createdAt: "2026-10-27T00:00:00.000Z", endedAt: null,
          },
          websocketUrl: "wss://voice.example/ws",
          connectToken: "rct_" + "p".repeat(43),
          connectTokenExpiresAt: "2026-10-27T00:01:00.000Z",
        }));
      } else {
        response.writeHead(404).end(JSON.stringify({ error: { code: "not_found", message: "Not found" } }));
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const baseUrl = "http://127.0.0.1:" + server.address().port;
      const org = new sdk.OrganizationClient({ baseUrl, apiKey: orgKey });
      const user = org.user("user_1");
      assert.deepEqual(await user.listSessions(), { sessions: [], hasMore: false, nextCursor: null });
      const prepared = await prepareRealtimeConnection({
        baseUrl,
        organizationApiKey: orgKey,
        userId: "user_1",
        sessionId: "session_1",
      });
      assert.equal(prepared.realtimeConnection.id, "rtc_1");
      assert.match(prepared.connectToken, /^rct_/);
      assert.equal(JSON.stringify(user).includes(prepared.connectToken), false);
      assert.deepEqual(requests, [
        {method:"GET",url:"/api/v1/org/users/user_1/sessions",key:"Bearer " + orgKey},
        {method:"GET",url:"/api/v1/org/users/user_1/realtime-models",key:"Bearer " + orgKey},
        {method:"GET",url:"/api/v1/org/users/user_1/sessions/session_1",key:"Bearer " + orgKey},
        {method:"POST",url:"/api/v1/org/users/user_1/sessions/session_1/realtime",key:"Bearer " + orgKey},
      ]);
      for (const apiKey of [userKey, "ag9_oak." + "key." + "x".repeat(32)]) {
        assert.throws(() => new sdk.OrganizationClient({baseUrl,apiKey}), (error) => {
          assert(error instanceof TypeError);
          assert(!String(error).includes(apiKey));
          assert(!JSON.stringify(error).includes(apiKey));
          return true;
        });
      }
      assert.equal(requests.length, 4);
      for (const client of [org, user]) assert(!JSON.stringify(client).includes(orgKey));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  `,
  );
  execFileSync(process.execPath, ["consumer.mjs"], {
    cwd: temporary,
    stdio: "pipe",
  });
});
