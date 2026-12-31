# `@tidblink/server`

Official TiDB Link SDK for backends, for Node.js 22.12 or newer. ESM only, with
TypeScript declarations and no runtime dependencies. It uses API Keys that must
stay on your backend; do not ship it to browsers or devices.

## Supported scope

This package supports Organization information, End User provisioning and
deletion, Template and Skill management, End User Variables, Restricted Skills
and End User Skill Allowlists, serving Connectors and reading them, MCP Server Registrations
and the Organization's and End Users' MCP Authorizations, including OAuth,
Template/model discovery, Session management and Template switches,
text submission, steering, cancellation, checkpoint retry, original-result waiting,
continuous progress, Client Tools, Session connections over Backend Connections,
File Notifications and reads of files in a Session's Drive,
conversation history, file attachments,
Realtime Model/Connection preparation, prerecorded audio and User usage reads for [service revision
e346aafa](https://github.com/mem9-ai/agent-stack/commit/e346aafab0422cb0afea92f6bca0db429c981bd1).

Text commands return durable receipts independently of execution. Waiting reads the
original command's outcome. A Session is created directly from an explicit
Template, and there is no default Template; Agents, named presets of Session
creation settings, are a [gated feature](#gated-features) available only to
enabled Organizations. Browser, MSP, Console and device APIs are
outside this package. Every resource workflow uses an Organization API Key with
an explicitly selected End User; User API Keys are not supported.

## Quick start

Install an exact published version. Stable versions are on the `latest`
dist-tag and prereleases on `next`:

```sh
npm install --save-exact @tidblink/server
```

An application backend uses its Organization API Key (`ti_org_…`) and explicitly
selects the ordinary End User with `organization.user(userId)`. The Key remains
the caller; the User owns the resources.

```js
import { randomUUID } from "node:crypto";
import { OrganizationClient } from "@tidblink/server";
import { createSessionWorkflow } from "@tidblink/server/examples/create-session.mjs";

const baseUrl = process.env.AGENT_SERVICE_URL;
const organizationApiKey = process.env.ORGANIZATION_API_KEY;
const organization = new OrganizationClient({ baseUrl, apiKey: organizationApiKey });
const endUser = await organization.createEndUser({ externalId: "your-application-user-id" });
// Safe to repeat: the same externalId returns the same End User.
const user = organization.user(endUser.userId);
const page = await user.listAgentTemplates();
const template = page.templates[0];
if (!template) throw new Error("Select an available Template; follow nextCursor if hasMore");
const creation = {
  baseUrl, organizationApiKey, userId: endUser.userId,
  templateId: template.agentTemplateId,
  sessionCreationKey: randomUUID(),
};
// Persist the selected Template, optional model and the creation identity.
// Add acknowledgeSessionRecall: true when the Template enables cross-Session Recall.
const { session } = await createSessionWorkflow(creation);
const message = { clientEventId: randomUUID(), text: "Help me plan a trip" };
// Retain the Session, command identity and original input before dispatch.
const receipt = await session.submitMessage(message);
const result = await session.waitForResult(receipt.inputId);
console.log(result.text);
const recovered = await session.waitForResult(message.clientEventId);
```

`externalId` is unique within an Organization, and creation with it is
idempotent: a repeated `createEndUser` returns the existing End User unchanged and
does not apply the other fields, and concurrent calls create one End User. The SDK
retries such calls automatically. An `externalId` that equals an existing one only
when case and accents are ignored is refused with `resource_conflict`. Without an
`externalId`, every call creates a new End User. `deleteEndUser(userId)`
[deletes](#deleting-end-users-sessions-and-files) one with everything it owns.
A Template that enables cross-Session Recall refuses Session creation with
`agent_template_recall_acknowledgment_required` (HTTP 409) unless the input
includes `acknowledgeSessionRecall: true`. Session creation replays require the same creation key and
inputs. Reading the original message receipt or waiting again does not execute
another Turn. An HTTP request ID is diagnostic, not a creation identity.

The installed example can run with `AGENT_SERVICE_URL`,
`ORGANIZATION_API_KEY`, `END_USER_ID`, `TEMPLATE_ID` and
`SESSION_CREATION_KEY` (`MODEL_ID` and `ACKNOWLEDGE_SESSION_RECALL=true` are optional):

```sh
node node_modules/@tidblink/server/examples/create-session.mjs
```

`organization.user(userId)` returns an `EndUserClient` with that User's
Session, file, variable, MCP Authorization and catalog methods. Selecting a
User sends no request.
Usage reads stay on `organization.getUserUsage(userId, options)` and
`getUserUsageDetails`.
General Drive entry management, Template switching,
Schedulers and native Hardware APIs are not wrapped by this SDK. Use the
pinned public HTTP contract for those existing service capabilities. Building ToD,
a device gateway or management integration remains outside this package.
The SDK prepares Realtime HTTP grants; applications own WebSocket/media
transport. This change adds neither a generated full API client nor a media
client.

### Credential rotation

After Organization Key rotation or revocation, create a new `OrganizationClient`
with fresh valid authority and select the same User. Existing handles retain their
old credential. New old-authority requests, Backend Connections (closed with
4001), Realtime tokens and Organization-issued file tickets lose authority. Accepted
Turns continue, and admitted file transfers may finish. Reconnect/obtain new
grants with fresh authority and reconcile the original command before submitting
new work. Another valid Key remains usable. Disabled Users cannot start new work;
Organization authority can still read retained history/files and perform supported
cleanup. Application policies and K3 spending policy are separate concerns.

### Custom transport

Pass `fetch` to route every request through your own transport, for example a
proxy, a custom HTTP agent, instrumentation or a test double. It carries all
requests the client makes: JSON calls, event streams, and file transfers to
presigned storage URLs (which never receive the API Key). File uploads give it
the caller's `Uint8Array` as the body, not the one-shot stream the default
fetch receives; see [File attachments](#file-attachments).

```js
const organization = new OrganizationClient({
  baseUrl,
  apiKey: organizationApiKey,
  fetch: (url, init) => fetch(url, { ...init, dispatcher: proxyAgent }),
});
```

## Managing Templates and Skills

A Template defines what a Session runs: its identity, instructions, Sandbox,
voice language, Skills and Connectors. `organization.templates` manages the Organization's Templates, and
`organization.skills` uploads and publishes the Skills they reference. Both act
on the Organization; they need no End User.

```js
const catalog = await organization.templates.catalog();
const created = await organization.templates.create({
  displayName: "Support assistant",
  content: {
    identity: { agentName: "Ava" },
    instructions: "Answer support questions briefly.",
    sandbox: { profileId: catalog.sandboxes[0].id },
    realtime: { language: "en-US" },
  },
  idempotencyKey: templateCreationKey,
});
// Replace and archive take the ETag you read; a stale one is a ConflictError.
await organization.templates.replace(created.template.id, { displayName, content }, {
  ifMatch: created.template.etag,
  idempotencyKey: templateChangeKey,
});
```

`templates.catalog()` lists the models, Sandbox profiles and published Skills a
Template may reference. `templates.list()` filters by `lifecycleStatus` and `q`
and pages with `cursor`. Replacing a Template does not change Sessions already
created from it; they keep the content snapshot identified by
`session.data.template.contentDigest`. An archived Template can no longer start
Sessions. Creation, replacement and archive are retried automatically with their
idempotency key; after an `OutcomeUnknownError`, repeat the call with the same key
and input.

A Skill is a ZIP package with a `SKILL.md` at its root. Uploading validates it
asynchronously; publishing makes it the Skill's next version:

```js
const upload = await organization.skills.upload({ bytes: zipBytes, idempotencyKey });
const validated = await organization.skills.waitForUpload(upload.uploadId);
if (validated.state !== "awaiting_confirmation")
  throw new Error(validated.validation.failureCode ?? validated.state);
await organization.skills.publish(upload.uploadId, { idempotencyKey: publishKey });
const published = await organization.skills.waitForUpload(upload.uploadId, { until: ["done", "failed"] });
// Reference it from a Template: content.skills = [{ skillId, version }]
const reference = { skillId: published.skillId, version: published.version };
```

Each upload creates a new Skill, and an upload is visible only to the Organization
API Key that created it. Publish before `expiresAt`, or cancel an unpublished
upload with `cancelUpload`. `skills.list()` and `skills.get(skillId)` read
published Skills and their versions.

### Restricted Skills and Skill Allowlists

A Template offers its Skills to every End User unless it marks one
`restricted: true`. A Run uses a Restricted Skill only while the Session
owner's Skill Allowlist holds it, so one Template serves End Users with
different entitlements, such as a purchased Skill:

```js
const content = {
  identity: { agentName: "Ava" },
  sandbox: { profileId: catalog.sandboxes[0].id },
  realtime: { language: "en-US" },
  skills: [
    { skillId: basicSkillId, version: 3 },
    { skillId: premiumSkillId, version: 1, restricted: true },
  ],
};

// After the End User buys the premium Skill:
const user = organization.user(userId);
await user.skillAllowlist.add(premiumSkillId);
const allowed = await user.skillAllowlist.list();
// [{ skillId, name, addedAt, addedBy: { kind: "organization_api_key", organizationApiKeyId } }]
// After a refund:
await user.skillAllowlist.remove(premiumSkillId);
```

The mark is Template content: like any Template change, it reaches new
Sessions and Template switches, not existing Sessions. Reads omit
`restricted: false`, which the service does not store. An Allowlist change
applies from the End User's next Full Agent Run in every Session, including
running ones. Only Skills are restricted: a Connector a Restricted Skill uses
stays callable from every End User's Sessions, so check the End User of each
call.

Adding a Skill already on the Allowlist returns its existing entry, and
removing one it does not hold changes nothing, so both are retried
automatically and are safe to repeat, also after an `OutcomeUnknownError`.
An unknown Skill is refused with `skill_allowlist_skill_not_found` (404).
`addedBy` is `{ kind: "console" }` for an entry a Console owner added while
debugging.

## End User Variables

An End User Variable is a fact each End User holds its own value for, such as
what a lamp calls the child or a memory summary your service keeps. Template
`instructions` reference it as `{{user:<name>}}`. Every execution inserts the
End User's current value, or the variable's default when the End User holds
none: each Turn, including Scheduler Turns and Handoffs, and each Realtime
connection. `\{{user:<name>}}` keeps the text literally, without the backslash.

`organization.endUserVariables` manages the Organization's variables, and
`organization.user(userId).variables` reads and writes one End User's values.
Only an Organization API Key reaches values; End User devices and apps cannot.

```js
const memory = await organization.endUserVariables.create({
  name: "memory",
  description: "What the child told the lamp",
  maxLength: 8192,
});
const nickname = await organization.endUserVariables.create({ name: "昵称", defaultValue: "小朋友" });
// Update and delete take the ETag you read; a stale one is a ConflictError.
await organization.endUserVariables.update("昵称", { name: "nickname" }, { ifMatch: nickname.etag });

const user = organization.user(userId);
await user.variables.patch({ set: { nickname: "小明" }, unset: ["memory"] });
// Write the summary only if nobody wrote it since you read it.
const current = (await user.variables.list()).find((entry) => entry.name === memory.name);
await user.variables.set(memory.name, summary, { expectedRevision: current.revision });
```

| Method | Does |
|---|---|
| `endUserVariables.list()` | Every variable, in creation order. |
| `endUserVariables.create({ name, description?, maxLength?, defaultValue? })` | `maxLength` is 128 (the default), 512, 2048, 4096 or 8192 UTF-8 bytes; `defaultValue` fits in it and defaults to `""`, as does `description` (at most 1024 characters). |
| `endUserVariables.get(name)` | One variable, with its `etag` and the unarchived `templates` that reference it. |
| `endUserVariables.update(name, { name?, description?, maxLength?, defaultValue? }, { ifMatch })` | At least one field. A new `name` rewrites the references in every unarchived Template, each getting a new ETag; running Sessions keep resolving the variable, and End User values are kept. |
| `endUserVariables.delete(name, { ifMatch })` | Deletes every End User's value of it too. |
| `user.variables.list()` | `{ name, value, revision }` for every variable; `value` is null where the End User holds none. |
| `user.variables.set(name, value, { expectedRevision? })` | `""` is an explicit empty value. |
| `user.variables.unset(name, { expectedRevision? })` | Removes the value, so that executions use the default. |
| `user.variables.patch({ set?, unset? })` | Applies every entry or none and returns every value. A name may not be both set and unset. |

- **Names** are 1 to 64 letters, decimal digits, `_` or `-` in any language,
  such as `昵称`. They are case-sensitive and compared in NFC. The SDK checks
  them and percent-encodes them in paths; invalid names and arguments throw a
  `TypeError` before anything is sent.
- **When a value applies.** From the End User's next Turn. An open voice
  connection applies it before its next response where the voice provider
  supports replacing instructions, otherwise at the next connection. A
  Session's Template content stays as it was; only values are read anew.
- **Revisions.** `revision` grows with every set or unset of that End User's
  value and is 0 when it was never written. With `expectedRevision` a write
  applies only at that revision; otherwise it is a `ConflictError` with code
  `precondition_failed`, and nothing is written.
- **Uncertain outcomes.** Definition and value writes are not repeated
  automatically. After an `OutcomeUnknownError`, read the variable or the
  values before writing again.
- **Templates.** Saving a Template whose `instructions` reference an undefined
  name is refused with `agent_template_variable_undefined` (409, `details.variables`
  of `{ name, suggestion }`). Its worst case, with each reference counted at its
  variable's `maxLength`, must fit 16384 bytes, or it is refused with
  `agent_instructions_too_large`.

Refusals keep the service's `code` and `details`; 409 and 412 are
`ConflictError`:

| Code | Status | When | `details` |
|---|---|---|---|
| `end_user_variable_not_found` | 404 | The named variable is not defined | `{ names }` |
| `resource_not_found` | 404 | `userId` is not an End User of the Organization | |
| `end_user_variable_name_conflict` | 409 | Creating or renaming to an existing name | |
| `end_user_variable_default_too_long` | 400 | `defaultValue` is longer than `maxLength` | `{ maxLength, length }` |
| `end_user_variable_values_too_long` | 409 | Lowering `maxLength` below End User values | `{ count }` |
| `end_user_variable_templates_too_large` | 409 | Raising `maxLength`, or creating a name a Template already contains, would take an unarchived Template over 16384 bytes | `{ limitBytes, templates: [{ id, displayName, worstCaseBytes }] }` |
| `end_user_variable_delete_blocked` | 409 | Unarchived Templates reference the variable | `{ templates: [{ id, displayName }] }` |
| `end_user_variable_value_too_long` | 400 | A value is longer than its `maxLength` | `{ name, maxLength, length }` |
| `precondition_failed` | 412 | A stale `ifMatch` or `expectedRevision` | |
| `validation_error` | 400 | Another invalid field, such as a `maxLength` that is not an option | |

## Connectors

A Connector is a **cloud capability**: functions your backend provides to the
Sessions of every End User, such as an order lookup or a knowledge base. (Device
functions are [Client Tools](#client-tools-on-a-connection) instead.) Your
backend serves a Connector over the same Backend Connections that carry Session
connections, so it needs no public endpoint, no callback verification and no
separate registration:

```js
const orders = await organization.serveConnector({
  name: "orders",
  tools: {
    get_order: {
      description: "Read one of the current user's orders",
      parameters: {
        type: "object",
        properties: { orderId: { type: "string" } },
        required: ["orderId"],
      },
      // Answer only with the data of the End User whose Session made the call.
      run: async ({ orderId }, { userId, signal }) =>
        JSON.stringify(await db.orders.find(userId, orderId, { signal })),
    },
  },
  onError: (error) => log.warn(error),
});
orders.connectorId; // reference it from a Template: content.tools.mcp = [{ serverId }]
await orders.close(); // stop serving, for example on shutdown
```

- **Serving is registration.** The first `serveConnector` with a name creates
  the Organization's Connector with that name; later ones, from any process or
  Key of the Organization, serve the same Connector and answer the same
  `connectorId`. The latest declaration served is what new Turns use.
  `organization.connectors.list()` and `get()` read the Connectors declared this
  way, whether or not a process serves them now, as `{ connectorId,
  displayName, createdAt, updatedAt }`; there is nothing to activate or edit.
  A Connector left from the retired HTTP callback or tunnel transports is not
  listed until a process serves its name, which takes it over with the same
  `connectorId`, so Templates referencing it need no change.
- **Names.** The Connector name and each function name are lowercase letters
  and digits joined by single underscores, 1 to 29 characters. The model sees
  each function as `mcp_<name>__<function>`, for example `mcp_orders__get_order`.
  At most 64 functions; `parameters` is a JSON Schema with `type: "object"` that
  may not define or require `async`, which the platform reserves. Invalid
  options throw a `TypeError` before anything is sent. Serving a name this
  client already serves throws; close the first one.
- **Handlers.** `tools` is written exactly like `session.connect({ tools })`.
  `run` receives the call context of a Client Tool (`callId`, `sessionId`,
  `userId`, `turnId`, `name`, `deadlineAt`, `signal`) and `connector: { id,
  name }`. Calls come from any Session whose Template references the
  Connector, of any End User; `userId` names the Session's owner, so act for that
  user rather than trusting model arguments. Return text, or a value sent as
  JSON; throw to report a failure, whose message the model sees.
- **Claim and deadline.** The core sends each call to one connection serving
  the Connector, preferring the one executing the calling Session. The SDK claims
  it there and runs the handler only once the claim is granted, at most once per
  `callId`, and submits the result over any connection. `signal` aborts at
  `deadlineAt`; a call without a result by then has an unknown effect, and the
  model is told so.
- **Availability.** Serving keeps at least one Backend Connection open, declares
  the Connector on every connection the client opens, and declares it again after
  a reconnect or `connection.drain`. When no process serves the Connector, its
  calls end at once as not performed and the Turn continues: the model is told
  the function did not run. `closed` resolves with `{ reason: "closed" }` after
  `close()` or `organization.close()`, or `{ reason: "error", error }` when no
  connection can serve it any more, for example after the Key was revoked.

The packaged `serve-connector.mjs` example serves an `orders` Connector from
your own order data.

## MCP servers

An MCP Server Registration is the Organization's record of a Remote MCP
Server: its HTTPS endpoint and its MCP Authorization Mode, which says how Agent
Service authenticates there and whose MCP Authorization it uses. Templates
reference a registration as they reference a Connector, in
`content.tools.mcp`, optionally limited to some `toolNames`. Registrations
belong to the Organization; there are no personal registrations.
`organization.mcpServers` manages registrations and the Organization's
authorizations, and `organization.user(userId).mcpAuthorizations` each End
User's own.

| `authorizationMode` | Whose authorization | Usable once |
|---|---|---|
| `none` | None is sent | Created |
| `organization_static_token` | The Organization's | `setAuthorization(serverId, { token })` |
| `organization_client_credentials` | The Organization's | `setAuthorization(serverId, { clientId, clientSecret })` |
| `organization_oauth` | The Organization's, one shared account | `startOAuth` and `confirmOAuth` |
| `end_user_static_token` | Each End User's | `user.mcpAuthorizations.setToken(serverId, token)` |
| `end_user_oauth` | Each End User's own account | `user.mcpAuthorizations.startOAuth` and `confirmOAuth` |

```js
const servers = organization.mcpServers;
const orders = await servers.create({
  displayName: "Orders", // unique in the Organization
  endpointUrl: "https://tools.example.com/mcp",
  authorizationMode: "end_user_oauth",
  // Optional in the OAuth modes: your own client, whose name consent pages show.
  oauthClient: { clientId, clientSecret },
});
// Reference it from a Template: content.tools.mcp = [{ serverId: orders.serverId }]
const renamed = await servers.update(
  orders.serverId,
  { displayName: "Order desk" },
  { expectedServerVersion: orders.serverVersion },
);
await servers.disable(orders.serverId); // an emergency stop; enable() restores it
```

- **Reads.** `list()` and `get(serverId)` return `McpServerRegistration`
  records. Their `authorization` is the Organization's (`state`,
  `invalidReason`, `requiredScope`, `hasCredential`, `clientId`, `catalog` and
  `catalogFailure`); it is null until set, and always in the End User modes.
  Tokens, client secrets and OAuth tokens are write-only.
- **Changes.** `update(serverId, input, { expectedServerVersion })` applies
  only at the `serverVersion` you read, and `enable` and `disable` accept it
  too; a changed registration is refused with `mcp_server_version_conflict`.
  Changing the endpoint, the mode or the OAuth client's `clientId` invalidates
  every MCP Authorization of the registration; changing the display name does
  not, and `oauthClient: null` removes the client. `delete(serverId)` is
  refused with `mcp_server_delete_blocked` while an unarchived Template
  references the registration, naming them in `details.templates`.
- **The Organization's credential.** `setAuthorization` discovers the catalog
  with the token or client credentials before it saves them: one the server
  refuses is refused with `mcp_credential_rejected`, and the credential in use
  stays. `revokeAuthorization` revokes it, and `refreshCatalog` discovers the
  catalog again. A mode that takes no such credential refuses these with
  `mcp_authorization_mode_mismatch`.

### End User static tokens

When your Application Server already holds an End User's token for the
service, hand it over for that End User:

```js
const user = organization.user(userId);
const authorization = await user.mcpAuthorizations.setToken(orders.serverId, endUserToken);
// { owner: { kind: "end_user" }, state: "usable", catalog, catalogFailure, ... }
await user.mcpAuthorizations.revoke(orders.serverId);
```

Setting the token discovers that End User's catalog with it, so their Sessions
see the tools their token can use. When discovery fails, the authorization is
usable without a catalog and `catalogFailure` says why; their Turns are refused
with reason `catalog_unavailable` until `refreshCatalog(serverId)` succeeds.
`revoke` affects only that End User and also succeeds when there is nothing to
revoke.

### End User OAuth

In mode `end_user_oauth` each End User signs in to the service on its own
consent page; Agent Service is the OAuth client and keeps the tokens, and your
Application Server starts the authorization and confirms who came back. The
deployment must set `PUBLIC_API_URL`.

1. Once, allowlist the pages browsers may return to: up to 20 absolute
   `https` URLs (`http` only on `localhost`, `127.0.0.1` or `[::1]`) without
   credentials, query or fragment.

   ```js
   await organization.mcpServers.setOAuthReturnUrls([
     "https://app.example.com/integrations/mcp/return",
   ]);
   ```

2. Start the End User's authorization with a return URL whose origin and path
   match an entry; its query is yours and kept. Show the End User
   `authorizationUrl`, which works until `expiresAt`, ten minutes ahead.

   ```js
   const { authorizationUrl } = await organization
     .user(userId)
     .mcpAuthorizations.startOAuth(orders.serverId, {
       returnUrl: "https://app.example.com/integrations/mcp/return?state=<your-state>",
     });
   ```

3. After consent the browser comes back to your return URL with
   `mcpOAuth=pending_confirmation`, `serverId` and a one-time `confirmation`,
   or with `mcpOAuth=failed`, `serverId` and a `reason` when the End User
   declined or the exchange failed. `readMcpOAuthReturn` reads it, from the
   URL, `request.url`, `URLSearchParams` or a parsed query, and returns null
   for anything else.
4. Confirm the value for the End User signed in to your application:

   ```js
   import { readMcpOAuthReturn } from "@tidblink/server";

   const returned = readMcpOAuthReturn(request.url);
   if (returned?.status === "pending_confirmation") {
     // The End User of your own sign-in, never a user ID taken from the URL.
     const authorization = await organization
       .user(signedInUser.tidbLinkUserId)
       .mcpAuthorizations.confirmOAuth(returned.serverId, {
         confirmation: returned.confirmation,
       });
   } else if (returned?.status === "failed") {
     showRetry(returned.reason); // for example access_denied
   }
   ```

Confirmation is required because Agent Service cannot tell whose browser
consented: a forwarded link would otherwise bind someone else's account to your
End User. A value is accepted only for the End User and registration it was
issued for, works once, accepted or not, and lapses ten minutes after the
callback. Otherwise it is refused with `mcp_oauth_confirmation_invalid`, also
after the registration's endpoint, mode or OAuth client changed; start again.
Nothing is usable before confirmation, and a confirmation replaces any token
the End User held.

A start is refused with `validation_error` and `details.reason`
`return_url_not_allowed` for a return URL outside the allowlist, with
`mcp_oauth_unavailable` (`details.reason` `callback_unconfigured` or
`client_registration_unsupported`, 409; `authorization_server_unavailable`,
`authorization_server_unsupported` or `client_registration_failed`, 502) when
no authorization can be prepared, and with `mcp_authorization_mode_mismatch`
in another mode. In mode `organization_oauth`, `organization.mcpServers`
offers the same `startOAuth(serverId, { returnUrl })` and
`confirmOAuth(serverId, { confirmation })` for the Organization's shared
account: confirm once you have verified that the person who consented may
authorize it. A value issued for the Organization is refused for an End User,
and the reverse.

### MCP authorization requirements

Before an End User's first Turn, read what each registration a Template or a
Session references needs from them. The read uses the same local state as
Turn admission and contacts no server:

```js
const needs = await user.mcpAuthorizations.requirementsForTemplate(templateId);
// or user.mcpAuthorizations.requirementsForSession(sessionId)
for (const registration of needs.registrations)
  if (registration.satisfiedBy === "end_user")
    askToConnect(registration.serverId, registration.authorizationMode);
```

`ready` is true exactly when admission would refuse no new Turn for MCP. Each
entry gives the `registrationStatus` (`enabled`, `disabled` or `unavailable`
for a deleted one), the `authorizationMode`, whose authorization it uses
(`owner`), its `authorizationStatus` (`usable`, `missing`, `invalid`,
`revoked`, `insufficient_scope` or `catalog_unavailable`) and `satisfiedBy`:
`end_user` when the End User's own token, OAuth authorization or catalog
refresh makes it ready, `organization` when it needs Organization authority,
and null once ready. The Template form reads the Template's current content;
the Session form reads the references the Session fixed.

A message that would start a Turn while an authorization it needs is not
usable is refused with `mcp_authorization_required` (409, a `ConflictError`),
whose `details.registrations` (`McpAuthorizationRequiredDetails`) lists each
`{ serverId, owner, reason }`. Nothing is saved: send the same `clientEventId`
again once it is usable. On a Session connection, `conn.send()` rejects with a
`BackendRequestError` whose `reason` is `mcp_authorization_required` and whose
`details` are the same. An authorization that stops working during a Turn, for
example revoked or refused by the server, fails the Turn: `waitForResult`
throws `TurnFailedError`, and the Turn's `failure` from `session.getTurn`
carries the code and the same `details.registrations`. A disabled or deleted
registration refuses the Turn with `session_execution_dependency_unavailable`.

Refusals keep the service's `code` and `details`; 409 is `ConflictError`:

| Code | Status | When | `details` |
|---|---|---|---|
| `resource_not_found` | 404 | An unknown registration, also another Organization's, or a `userId` that is not an End User of the Organization | |
| `mcp_server_name_conflict` | 409 | Another registration has the display name | |
| `mcp_server_version_conflict` | 409 | The registration changed since `expectedServerVersion` | |
| `mcp_server_delete_blocked` | 409 | Unarchived Templates reference the registration | `{ templates: [{ templateId, templateName }] }` |
| `mcp_authorization_mode_mismatch` | 409 | The registration's mode does not take this credential or flow | |
| `mcp_credential_rejected` | 400 | The server or its authorization server refused the Organization's credential | `{ reason, requiredScope? }` |
| `mcp_catalog_discovery_failed` | 502 | A catalog refresh failed; the catalog read before is kept | `{ reason }` |
| `validation_error` | 400 | A return URL outside the allowlist, or an invalid allowlist entry | `{ reason: "return_url_not_allowed" }` |
| `validation_error` | 409 | A catalog refresh for an End User without a usable authorization | |
| `mcp_oauth_unavailable` | 409 or 502 | No OAuth authorization can be prepared | `{ reason }` |
| `mcp_oauth_confirmation_invalid` | 400 | The confirmation is unknown, used, lapsed or issued for another owner or registration | |
| `mcp_authorization_required` | 409 | A new Turn needs an authorization that is not usable | `{ registrations: [{ serverId, owner, reason }] }` |

A `mcp_catalog_discovery_failed` and a 502 `mcp_oauth_unavailable` are
definite answers, not uncertain outcomes. Refreshing a catalog and starting
OAuth are not repeated automatically and are safe to repeat; an unused start
lapses.

## Templates and Sessions

Use `organization.user(userId)` to discover available Templates and deployment models. Model
IDs are strings from the deployment catalog, including newly published models.
`listModels()` returns only the models the deployment serves. `defaultModel` is
the model a Session gets when `createSession` names none, and
`effectiveDefaultModel` is the same.

```ts
import { OrganizationClient } from "@tidblink/server";

const organization = new OrganizationClient({
  baseUrl: process.env.AGENT_SERVICE_URL!,
  apiKey: process.env.ORGANIZATION_API_KEY!,
});
const customer = organization.user(process.env.END_USER_ID!);
const page = await customer.listAgentTemplates({ limit: 20 });
const template = page.templates[0];
if (!template) throw new Error("Select an available Template");
const models = await customer.listModels();
const session = await customer.createSession({
  templateId: template.agentTemplateId,
  idempotencyKey: "customer-conversation-1",
  model: models.effectiveDefaultModel,
  billingTag: { key: "account", value: "customer-1" },
  additionalInstructions: "Prefer concise answers.",
  sandbox: { workingDirectory: "projects/trip" },
});
await session.rename("Planning");
await session.suggestName({ userText: "Plan a trip" }); // Generates and saves a name.
await session.setBillingTag(null);
```

`createSession` requires `templateId`, an active Template of the Organization;
there is no default Template. The other options belong to this Session only:

- `additionalInstructions` are added to the Template instructions. The service
  normalizes line endings to LF and trims whitespace, allows up to 4096 UTF-8
  bytes after normalization, and rejects unsupported control characters. This
  limit is separate from the Template's own 16 KiB.
- `sandbox.profileId` selects a Sandbox profile; omit it or pass `null` to use
  the Template's profile. `sandbox.workingDirectory` is a Drive-relative
  directory and defaults to `.`; creating the Session does not create it.
- `acknowledgeSessionRecall: true` is required when the Template enables
  cross-Session Recall, which can read other Sessions of the same End User;
  otherwise creation fails with `agent_template_recall_acknowledgment_required`.
- `thinking` is only for a model that can [switch it](#thinking).
- `model`, `realtimeModel`, `billingTag` and Client Tool `tools` work as
  described in their own sections.

Persist the creation key before calling. The same key and the same input recover
the original Session; reusing the key with different input raises
`ConflictError` with `session_creation_conflict`. Every option participates in
that identity. Do not generate a new key just because a response was lost.

`listAgentTemplates({ limit?, cursor? })` returns
`{ templates, hasMore, nextCursor }`; `listSessions({ limit?, cursor?, templateId? })`
returns `{ sessions, hasMore, nextCursor }`, with `Session` handles in `sessions`.
`templateId` lists only Sessions currently on that Template; keep the same
`templateId` when following a cursor.
Continue with the returned opaque cursor until `hasMore` is false, including
Template pages with no available entries. A changed Template catalog can refuse
continuation with `agent_template_list_changed`; restart discovery.
Session cursors belong to their owning User and list. Use `getSession(id)` to
read a current owned Session; `session(id)` creates a handle without a request.

Each Session freezes its Template recipe, digest and creation options.
Later Template saves do not rewrite it; `session.data.template` names the
Template and digest in use. Only an explicit
[Template switch](#switching-a-sessions-template) moves it to a Template's
current content. Session model selection is separate:

```ts
const current = await customer.getSession(session.id);
await current.setModel(models.effectiveDefaultModel);
// Another handle's intervening model change makes this handle stale.
// Refresh and make an explicit choice after a ConflictError (HTTP 412).
```

`setModel` and `setThinking` use the model ETag retained by the handle, reading
it first if needed. They never silently retry a stale update. Changes apply to
the next Turn; active execution, steering and retry retain the model and
thinking admitted for that Turn. Realtime Model selection has its own
independent revision token. Availability, Organization policy, read-only
Sessions and current ownership remain service decisions. Name and Billing Tag
changes do not change the frozen recipe.
`session.delete()` [deletes](#deleting-end-users-sessions-and-files) the Session
and its content.

The packaged example completes discovery and creation without message execution:

```js
import { createSessionWorkflow } from "@tidblink/server/examples/create-session.mjs";

const { session } = await createSessionWorkflow({
  baseUrl: process.env.AGENT_SERVICE_URL,
  organizationApiKey: process.env.ORGANIZATION_API_KEY,
  userId: process.env.END_USER_ID,
  sessionCreationKey: process.env.SESSION_CREATION_KEY,
  templateId: process.env.TEMPLATE_ID,
  model: process.env.MODEL_ID,
});
```

For direct execution, set `AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`,
`TEMPLATE_ID` and `SESSION_CREATION_KEY`; `MODEL_ID` and
`ACKNOWLEDGE_SESSION_RECALL=true` are optional. The workflow also passes
`additionalInstructions`, `sandbox` and `acknowledgeSessionRecall` through.
Select and persist the Template ID, optional model and the key before calling.
The example also returns the current Template page and model catalog. If no model
was requested, it preserves omission so the service can recover the original
creation even after the deployment default changes.

### Thinking

A model that thinks before it answers takes longer and uses more output tokens.
Each model in `listModels()` says in `thinking` how it thinks. Send a thinking
setting only to a `switchable` model:

```ts
const listed = models.models.find((item) => item.model === current.model);
if (listed?.thinking === "switchable") await current.setThinking("on");
```

`createSession`'s `thinking` sets it from the first Turn, and
`session.data.thinking` says whether the next Turn thinks. What a Session does
depends on its model:

| The model's `thinking` | Nothing sent | `"on"` | `"off"` |
| --- | --- | --- | --- |
| `switchable`: can be turned on and off | Off | On | Off |
| `always`: thinks every time and cannot be turned off | On | On | Refused |
| `none`: does not think | Off | Refused | Off |

A refusal is a `ConflictError` with `thinking_unsupported` (409), and nothing
changes. `supportsThinking` is true only for a `switchable` model.
`setModel()` keeps the Session's earlier setting. While the model always thinks,
`session.data.thinking` is `on`, and while it does not think, `off`. On the next
`switchable` model the earlier setting applies again; if thinking was never set,
it is off.

### Switching a Session's Template

`session.switchTemplate()` moves a Session to another active Template's current
content. Switching to the Template the Session is already on also applies that
Template's latest saved content. Persist a key per switch, as for creation:

```ts
const receipt = await session.switchTemplate({
  templateId: nextTemplateId,
  idempotencyKey: switchKey,
  // acknowledgeSessionRecall: true, when the target enables cross-Session Recall
});
if (receipt.status === "pending") {
  const handoff = await session.getTurn(receipt.handoffTurnId);
  if (handoff.status !== "running") await session.refresh();
} else if (receipt.status === "failed") {
  console.warn(receipt.error.code);
}
```

| `status` | Meaning |
| --- | --- |
| `unchanged` | The target's content equals the current configuration; nothing changed and no `handoffTurnId` |
| `succeeded` | The Session is on the target at the receipt's `configurationEpoch`. A first response says this only when the Session had no history, so no Handoff ran |
| `pending` | The Session has history, so the Handoff Turn `handoffTurnId` runs under the target Template |

A `pending` switch settles when its Handoff Turn does: the Session moves to the
target, or the switch fails and the Session stays on its previous Template.
Follow it like any Turn, with `session.getTurn(receipt.handoffTurnId)` or the
event stream, which reports `agent.session.template_switch.succeeded` or
`.failed`. `session.refresh()` then shows the new `template` and
`configurationEpoch`, and `switching` is `false` once it has settled. The receipt
holds no Session, so `switchTemplate()` never updates `session.data`; call
`refresh()`. While a switch is pending, new messages and another switch are
refused with `session_switch_in_progress`.

The service refuses a switch it does not record:

| Error | Cause |
| --- | --- |
| `ConflictError` `session_switch_busy` | A Turn is running or a Realtime Connection is live |
| `ConflictError` `session_switch_in_progress` | Another switch has not settled |
| `ConflictError` `agent_template_recall_acknowledgment_required` | The target enables cross-Session Recall; pass `acknowledgeSessionRecall: true` |
| `ConflictError` `session_read_only` | The Session cannot change Template, such as a Template Test Session |
| `ConflictError` `resource_conflict` | The target's Realtime language is no longer offered, or state changed during admission |
| `ConflictError` `idempotency_key_reused` | The key was used with a different Session, Template or acknowledgment |
| `TiDBLinkApiError` 404 `agent_template_unavailable` | The target is archived, missing or its dependencies are unusable |
| `TiDBLinkApiError` 404 `session_not_found` | The Session or its owner is unavailable |
| `TiDBLinkApiError` 503 `turn_admission_closed`, `skill_package_store_unavailable` | Temporarily unavailable; retry later |

After a lost response (`OutcomeUnknownError`), repeat the call with the same key
and input to recover the receipt; the service returns the command's latest
receipt and records no second switch. Do not poll this way. Commands belong to
the Organization API Key that sent them, so recover with the same key; after a
rotation, follow the Session instead. A replay after the Session is deleted or
its owner loses access is refused with `session_not_found`.

The Handoff Turn summarizes the Session so far for the target Template. History
reads return it as a Turn with `kind: "template_handoff"`, no `userMessage` and
an empty `userMessages`; when it succeeds, its assistant Message is the summary.
The service's
[ADR 0107](https://github.com/mem9-ai/agent-stack/blob/e346aafab0422cb0afea92f6bca0db429c981bd1/docs/adr/0107-switch-session-template-baselines-through-configuration-epochs.md)
describes what the Session keeps across a switch (models, Billing Tag, Client
Tools and creation options) and that cancelling the Handoff Turn fails the
switch.

## Text messages and original results

Persist the Session ID, command identity and complete input before dispatch.
`clientEventId` is required, Session-local, and contains 1–128 safe characters
(letters, digits, `_`, `.`, `:`, `-`, starting with a letter or digit). It is
separate from the diagnostic HTTP `requestId`.

```ts
const session = customer.session(savedSessionId);
const input = { clientEventId: savedCommandId, text: "Plan the trip" };
const receipt = await session.submitMessage(input);
// Accepted does not mean incorporated or completed.
const result = await session.waitForResult(receipt.inputId, {
  timeoutMs: 60_000,
  pollIntervalMs: 250,
});
console.log(result.text);
// Or submit once and wait: await session.turn(input, { timeoutMs: 60_000 });
```

`submitMessage` returns the service's `SessionInteraction`. `mode` distinguishes
started or steered work from refused inputs; `appliedAt` records actual
incorporation. `result.status` and `result.completedAt` belong to the original
execution generation, even after an explicit retry. A running Turn can accept
another message; each message needs its own identity and incorporation status.
The same identity and input recover its original receipt. A conflicting reuse
raises `ConflictError` with `interaction_input_conflict`.

Text accepts a string or a nonempty ordered array of up to nine strings for
clarification answers. `clarificationSourceTurnId` links a saved Clarification
Item. Optional `billingTag` (including null) and ready `userFileIds` are passed
through; use [file attachments](#file-attachments) to upload and verify them.
Successful `TurnResult`
contains the original `inputId`, `sessionId`, `turnId`, saved `messageId`, `text`
and `interaction`; a clarification additionally contains `clarification`.
Drafts, Session idleness, EOF and acceptance never establish success.

`waitForResult` reads receipts and the matching saved successful Turn. Its default
local deadline is 60 seconds; `pollIntervalMs` defaults to 250 milliseconds.
`TurnWaitTimeoutError` and an aborted wait (`OutcomeUnknownError`) retain
`sessionId`, `inputId`, any known `turnId`, and the HTTP request ID when available.
Neither cancels, resubmits or changes the command. `TurnFailedError` and
`TurnInterruptedError` retain the original command and Turn identity; failure
uses `turn_failed`, since a later Turn read could describe a different generation.
A refused or successful-but-unincorporated message raises `InputNotAppliedError`.
Read its receipt to inspect the original fact.

A disconnect, malformed success response, HTTP 408 or server failure during
submission raises `OutcomeUnknownError` with the original recoverable identity.
The SDK never automatically repeats text submission. Reconcile explicitly:

```ts
const original = await session.reconcileInteraction(savedCommandId);
// null means no receipt was visible at this read; an in-flight request may still arrive.
if (original) {
  const result = await session.waitForResult(savedCommandId);
}
// getInteraction(savedCommandId) returns the receipt, or interaction_not_found (404).
```

Keep the original input identity when deliberately repeating a submission; the
service deduplicates it. Generating another identity can execute the effects
again. `AbortSignal` before dispatch stops submission; after dispatch it cannot
establish whether the command was accepted.

The packaged example uses an existing owned Session and a caller-retained input:

```js
import { sendMessageWorkflow } from "@tidblink/server/examples/send-message.mjs";
const result = await sendMessageWorkflow({
  baseUrl: process.env.AGENT_SERVICE_URL,
  organizationApiKey: process.env.ORGANIZATION_API_KEY,
  userId: process.env.END_USER_ID,
  sessionId: process.env.SESSION_ID,
  clientEventId: process.env.CLIENT_EVENT_ID,
  text: process.env.MESSAGE_TEXT,
});
```

Set those five environment variables to run the installed example directly:
`node node_modules/@tidblink/server/examples/send-message.mjs`. It prints only the
final answer. Preserve the input across invocations; each new command identity
can start new work. This slice replaces the obsolete response-owned NDJSON
`streamTurn` API. Follow progress over a Session connection, below.

## Progress and Session events

Progress and events reach the application over a Session connection, not over
a per-Session stream: `conn.send(text, { onProgress })` reports a message's draft,
and `session.connect({ onEvent, cursor, onCursor })` follows every event of the
Session with a resumable cursor (see [Connecting a Session](#connecting-a-session)).
`waitForResult(inputId)` and `turn()` stay available over plain HTTP for a
process that keeps no connection, for example to recover a result after a restart.

`asKnownSessionEvent(event)` narrows an event to the types the SDK knows: Turn
lifecycle, drafts, progress, saved messages and Operation steps, including the
`file` a File Notification announces or the `fileRefusal` of one the Agent
could not make, Client Tool calls, Realtime transcripts
and responses, Template switches and `agent.session.idle`. It returns
`undefined` for anything else, which is still delivered unchanged, and for a
known type whose data lacks the fields the SDK types, such as a malformed
`file` or `fileRefusal`. A draft (`agent.session.turn.output_text.snapshot`) is a
complete snapshot: replace what you showed, including with an empty reset.

## Connecting a Session

`session.connect()` attaches a Session to this process's Backend Connection, one
WebSocket per Application Server process to the core (ADR 0109 of the service).
It is meant for a backend that stays attached to a Session, for example while
the user's device is online: it receives the Session's events, and it declares
and executes the Session's Client Tools. Each connection is one row in the
core and costs no polling, so attach when the device comes online.

```ts
const conn = await organization.user(userId).session(sessionId).connect({
  tools: lampTools(deviceId),                 // see below
  cursor: await db.getCursor(deviceId),       // resume after a restart
  onCursor: (cursor) => db.saveCursor(deviceId, cursor),
  onTranscript: (t) => app.push(deviceId, { role: "user", text: t.text }),
  onResponse: (r) => app.push(deviceId, { role: "assistant", text: r.text }),
  onFile: (file) => app.push(deviceId, { file: file.name }), // see Files in a Session's Drive
  onEvent: (event) => forward(event),         // every event, in order
  onError: (error) => log.warn(error),        // always pass one; see Errors below
});
conn.closed.then((end) => console.log("connection ended", end.reason));
// ...when the device goes offline:
await conn.close();
```

- **Events.** Callbacks run one event at a time, in the Session's order, and
  `onCursor` follows once an event's callbacks have completed. Persist that
  cursor and pass it back as `cursor` to replay what was missed; without one,
  delivery starts after the Session's latest event and history is not replayed.
  `onTranscript` and `onResponse` receive completed Realtime transcripts and
  responses, and `onFile` each file the Agent announces with a File
  Notification; `onEvent` receives every event, including types the SDK does
  not know.
- **Reconnection.** The SDK opens Backend Connections on demand, holds up to the
  `maxSessions` the core announces on each (1024 today) and opens another when
  one is full. After a lost connection, or when the core asks a connection to
  drain before a restart, it re-attaches each Session on another connection from
  the last processed event, without gaps or repeats. A connection that holds
  nothing closes after a few seconds. Liveness is checked with an application
  `ping` when a connection is silent.
- **Slow callbacks.** The callbacks run one event at a time, starting once
  `connect()` has returned, while the SDK keeps reading the core. On an
  observing connection, when more than `maxBufferedBytes` of event frames
  (default 8 MiB) wait for them, the connection stops taking events and, once
  the callbacks have caught up, attaches again from the last event they
  completed, so the core sends the rest again: nothing is skipped or repeated.
  An executing connection queues every event, because attaching again could
  take the Session from a newer executor; keep its callbacks fast.
- **One executor per Session.** A connection attaches for execution by default.
  Another process's connection to the same Session takes it over, and this one
  ends with `closed` resolving `{ reason: "superseded" }`. One `OrganizationClient`
  holds at most one connection per Session; reuse it. `observe: true` attaches
  for events only, never takes the Session over and cannot declare tools.
- **Ends.** `closed` resolves once: `closed` after `close()` or
  `organization.close()`, `superseded`, `session_deleted`, or `error` when the
  connection cannot be restored, for example after the Organization API Key was
  revoked (a `BackendConnectionClosedError` with code 4001). A refused attach
  rejects `connect()` with a `BackendRequestError` whose `reason` is the core's,
  such as `session_not_found`.
- **Errors** that do not end the connection, such as a callback that threw or
  a tool result the core refused, do not stop delivery. They go to `onError`;
  without it they are rethrown asynchronously, which by default ends a Node.js
  process with every connection in it. A long-running backend always passes
  `onError`.

### Client Tools on a connection

`tools` maps each Client Tool name to its declaration and a `run` function. Each
attach replaces the Session's whole Client Tool set with these declarations, and
the connection executes their calls:

```ts
const lampTools = (deviceId: string): ClientToolHandlers => ({
  set_light: {
    description: "Turn the lamp on or off, or set its brightness",
    parameters: {
      type: "object",
      properties: {
        on: { type: "boolean" },
        brightness: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
    run: async (args, { signal }) => {
      // Fail at once when the device is offline, so the model does not wait.
      const state = await askDevice(deviceId, "set_light", args, { signal });
      return state.on ? `On at ${state.brightness}%` : "Off";
    },
  },
});
```

- **Claim before running.** For each call the SDK first asks the core for the
  right to execute it and runs `run` only when the core grants it, so a call the
  core reports as not performed was never executed. A call that nobody claims
  within the core's claim window (5 seconds) is reported to the model as not
  performed. So is a call made while no connection executes the Session: the
  core reports it as not performed at once, never sends it, and records no
  `requires_action` event for it; it appears only as a failed Operation step.
  For a few seconds after a connection drops, the core may still count it as
  executing, and such a call gets the claim window instead.
- **Results.** A returned string is what the model receives; other values are
  sent as JSON. A thrown error becomes a failure whose message the model sees.
  A tool the connection has no handler for fails with a message saying so.
  Results go back over any Backend Connection of the Organization and are
  retried after a lost connection until the call's deadline.
- **Once per call.** A `callId` runs at most once per connection, even when the
  core sends it again after a reconnect. If the core's answer to a claim is
  lost, the SDK does not run the call and closes it as failed.
- **Deadline.** `run` receives `{ callId, sessionId, userId, turnId, name,
  deadlineAt, signal }`. At `deadlineAt`, 60 seconds after the call was
  published, `signal` aborts and the SDK reports a timeout; the core then tells
  the model the effect is unknown.
- **After `close()`** calls already running finish and their results are still
  submitted; later calls are not received.

A result the core does not accept reaches `onError` as a
`ClientToolResultRefusedError` with the core's `reason`. A device that answers
after the Turn was cancelled or the call's deadline passed gets `call_settled`,
which is expected; log it, since without `onError` it ends the process.
Calls are executed only by the Session's executing connection; no REST command
answers them. The `requires_action` event that records a call carries its
`claimBy` but authorizes nothing.

### Messages and voice on a connection

`conn.send(text, options)` sends a user message over the connection and resolves
with the same result as `session.turn()`, once the Turn finishes:

```ts
const reply = await conn.send(text, {
  clientEventId: savedMessageId,              // optional; persist it to recover after a crash
  onProgress: (draft) => app.show(deviceId, draft),
});
return reply.text;
```

- The message starts a Turn on an idle Session or steers the active one; the
  call waits for that Turn either way. Rejections, failures, interruptions and
  local timeouts raise the same errors as `session.turn()`: `InputNotAppliedError`,
  `TurnFailedError`, `TurnInterruptedError` and `TurnWaitTimeoutError` (default
  `timeoutMs` 60 seconds, which never cancels the Turn).
- The call resolves once the Session has also released the Turn
  (`agent.session.idle`), so the next `send()`, audio Turn or Template switch
  starts at once instead of steering a finished Turn or being refused as busy.
  The release normally follows the result at once; after 5 seconds without it
  the result is returned anyway.
- Progress comes from the pushed events, without polling. `onProgress` receives
  the complete draft each time it grows (today every 1,024 characters): replace
  what you showed, do not append. When the Turn finishes, the SDK reads the
  settled result once over REST.
- `clientEventId` shares the Session's command namespace with REST. Without
  one the SDK generates a UUID. If a reconnect loses the core's answer, the SDK
  sends the message again with the same `clientEventId`, which the core
  deduplicates; if it cannot, the call raises `OutcomeUnknownError` with
  `inputId`, and `session.waitForResult(inputId)` recovers the result.
- Once the message is sent, stopping the call never raises a plain timeout or
  abort, since the core may already have it: the deadline raises
  `TurnWaitTimeoutError` and `signal` raises `OutcomeUnknownError`, both with
  `inputId`. Recover with `session.waitForResult(inputId)`, or send again with
  the same `clientEventId`. Only a call stopped before sending raises the
  signal's own reason.
- A refusal of the message command, such as `session_read_only` or
  `turn_admission_closed`, raises `BackendRequestError` with that code as
  `reason` and the REST `details`.

`conn.realtimeGrant({ audio?, metadata? })` prepares the Session's Realtime
connection and returns `{ websocketUrl, connectToken, connectTokenExpiresAt }`
for a device to join it directly. When a Realtime connection is already live it
returns a new token for that one, and `audio` is not applied. The token is short
lived; ask for a new grant each time the device wants to talk.

### Example: a smart lamp

The packaged `lamp-backend.mjs` example is the backend of a lamp that users talk
to by typing in an app or by speaking to the lamp, with one Session per lamp so
both share a conversation. Each lamp model has its own Template.
`createLampBackend({ baseUrl, organizationApiKey, templates, device, store })`,
where `templates` maps each lamp model to its Template ID (for example
`{ standard, pro }`), returns:

- `bindDevice(appUserId, deviceId, model)`: one End User per app user, one
  Session per lamp, created from the Template of the lamp's model.
- `changeModel(deviceId, model, { changeId? })`: switches the lamp's Session to
  another model's Template with `session.switchTemplate()`, keeping its
  history; pass the same `changeId` to recover a lost response.
- `onDeviceOnline(deviceId)` / `onDeviceOffline(deviceId)`: keep the lamp's Session
  connected while it is online, with the lamp's tools `set_light`, `get_status`
  and `set_timer`, which forward each call to the lamp over your device channel.
- `onAppMessage(deviceId, text, { onDraft, timeoutMs })`: a typed message; when
  the lamp is not connected in this process, a temporary observing connection
  carries it, which never takes the lamp's Session from another process that
  executes it. While no process does, the lamp's tools fail at once. It waits
  up to `timeoutMs`, 3 minutes by default. On `TurnWaitTimeoutError` the Turn
  goes on; call again with the same text and the error's `inputId` as
  `clientEventId` to get its answer.
- `onDeviceWantsToTalk(deviceId)`: sends the lamp a Realtime grant.

Every TiDB Link SDK provides this example with the same behaviour and tools; see
its [specification](https://github.com/mem9-ai/tidblink-sdk/blob/main/examples/lamp/README.md).

`device` is your channel to the lamps: `isOnline(deviceId)`,
`request(deviceId, command, args, { signal })` and `send(deviceId, topic,
payload)`. Wired to MQTT, with the lamp announcing itself through a retained
presence message:

```js
const lamps = createLampBackend({
  baseUrl, organizationApiKey, templates: { standard: STANDARD_TEMPLATE_ID, pro: PRO_TEMPLATE_ID },
  device: mqttDevices(broker),
});
broker.subscribe("lamp/+/presence");
broker.subscribe("lamp/+/talk");
broker.on("message", (topic, payload) => {
  const [, deviceId, kind] = topic.split("/");
  if (kind === "presence")
    payload.toString() === "online" ? lamps.onDeviceOnline(deviceId) : lamps.onDeviceOffline(deviceId);
  if (kind === "talk") lamps.onDeviceWantsToTalk(deviceId);
});
app.post("/devices/:id/messages", async (req, res) =>
  res.json({ text: await lamps.onAppMessage(req.params.id, req.body.text) }));
```

The lamp itself does not use the SDK. Its firmware, in pseudo-code:

```c
mqtt_connect(broker, will = { "lamp/{id}/presence", "offline", retain });
mqtt_publish("lamp/{id}/presence", "online", retain);

on_message("lamp/{id}/cmd", msg) {            // a Client Tool call, forwarded
  switch (msg.command) {
    case "set_light":  apply(msg.args); reply(msg.requestId, ok, state()); break;
    case "get_status": reply(msg.requestId, ok, { ...state(), ambientLux: lux() }); break;
    case "set_timer":  timer_start(msg.args.minutes * 60, led_off); reply(msg.requestId, ok, {}); break;
    default:           reply(msg.requestId, error, "unknown command");
  }
}

on_button_press() { mqtt_publish("lamp/{id}/talk", ""); }

on_message("lamp/{id}/voice_grant", grant) {  // audio goes to TiDB Link directly
  ws = websocket_connect(grant.websocketUrl, grant.connectToken);
  while (ws.open) { ws.send(mic_read(20ms)); if (ws.has_audio()) speaker_play(ws.recv()); }
}
```

Cloud capabilities such as a warranty lookup belong in a Connector that the
backend serves with `serveConnector` and the Template references (see
[Connectors](#connectors)), not in the lamp's tools.

The connection uses the global `WebSocket` of Node.js 22, which sends the
Organization API Key in the upgrade's `Authorization` header and never in the
URL. Pass `WebSocket` to `OrganizationClient` to use another implementation; it
must accept `new WebSocket(url, { protocols, headers })`.

## Session Client Tools

Declare the application functions that a Turn may request. `connect({ tools })`
declares them on every attach; the REST methods below read or replace the set
without a connection. Parameters are JSON Schema objects. The service validates reserved
names, schema size/depth and combined tool limits; the `async` argument is reserved
for the platform and is not part of application arguments.

```ts
import type { ClientToolDeclaration } from "@tidblink/server";
const tools: ClientToolDeclaration[] = [{
  type: "function",
  name: "lookup_order",
  description: "Read an order status",
  parameters: {
    type: "object",
    properties: { orderId: { type: "string" } },
    required: ["orderId"],
    additionalProperties: false,
  },
}];
const session = await customer.createSession({
  templateId: savedTemplateId,
  idempotencyKey: savedSessionCreationKey,
  tools,
});
const current = await session.getClientTools();
await session.replaceClientTools(tools, { ifMatch: current.etag });
```

Replacement is the complete set, with `[]` clearing it. Its ETag is independent of
the Session's model ETag. Stale replacement returns `precondition_failed`; read the
set and decide again. A Turn retains the declarations admitted when it started.
An identical replacement keeps its revision. Text, voice and prerecorded-audio Turns
use the Session's declarations; Scheduler-started Turns do not.

An executing Session connection runs the calls of these tools; see
[Client Tools on a connection](#client-tools-on-a-connection). There is no REST
path to answer a call.

## Saved conversation history

```ts
const interactions = await session.listInteractions({ limit: 20 });
const turns = await session.history({ limit: 20 });
const turn = await session.getTurn(result.turnId);
const timeline = await session.timeline({ limit: 20 });
```

Each list returns its named array (`interactions`, `turns`, or `entries`) and
`hasMore` / `nextCursor`. Limits are 1–200, default 50. Continue with the opaque
cursor in the same User, Session and list; the SDK does not silently flatten or
refetch pages. Interactions are in ascending Session-local sequence. Turns are
in creation-time order and preserve Full Agent and user-input Realtime
projections, including input context, saved multiple user Messages, Operations,
failure details and interrupted speech metadata. Narration-only Realtime facts
remain in Timeline and associated `realtimeResponses` rather than independent
public Turns.

Timeline combines Turn snapshots and durable Realtime facts in event order. A
Turn moved behind the Realtime input that started it can appear again after a
cursor; replace entries by Turn ID or Realtime fact ID. Late Realtime facts can
precede an already consumed Turn-list cursor; refresh Turn history or use
Timeline for durable ordering. History is readable content, not authority for an
original request's result: use its interaction receipt for that outcome.

## Steering, cancellation and checkpoint retry

Send another `submitMessage` while a Turn is active to add requirements. Its
receipt reports `mode: "steered"` and the same `turnId`; `appliedAt` records actual
incorporation. This is the service's ordinary message admission, so a message
arriving after completion may start a new Turn. No target-locked steering command
is offered by this service. Inspect the receipt rather than assuming which Turn
accepted the message.

Cancellation targets an exact Turn and has its own stable command identity:

```ts
const stop = await session.cancel({
  clientEventId: savedCancellationId,
  turnId: original.turnId,
});
const cancellation = await session.getInteraction(stop.inputId);
```

Acceptance requests a stop; it does not establish termination or undo completed
effects. Read the cancellation receipt or the original message receipt until its
`result.status` is terminal. A completed Turn can retain success if completion won
the race. A stale target is refused rather than cancelling its successor.
`session.getTurnState(turnId)` returns the Turn with `stopRequestedAt`, when a
request to stop its current execution was accepted, or null; a Turn can still be
`running` after a stop request, so check both before acting for it. A checkpoint
retry starts a new execution of the Turn without a stop request.

Checkpoint retry deliberately starts another execution of the selected Turn:

```ts
const retry = await session.retry({
  clientEventId: savedRetryId,
  turnId: original.turnId,
});
const retried = await session.waitForResult(retry.clientEventId);
const earlier = await session.getInteraction(original.inputId);
```

The retry acceptance contains `{clientEventId, sessionId, turnId, disposition:
"retrying"}`. Its durable interaction is readable using `clientEventId`, including
through `reconcileInteraction`. Waiting accepts message and retry identities; a
successful saved answer must match that interaction's execution completion time.
Earlier failed or interrupted receipts keep their original outcome even when the
Turn later succeeds. A cancellation receipt is not an answer receipt.

Retry is disabled by default in Agent Service. `checkpoint_runtime_unavailable`
and other eligibility or authority refusals remain `TiDBLinkApiError`; the SDK
never substitutes a new message. An uncertain cancellation or retry preserves its
Session, command and Turn IDs in `OutcomeUnknownError`. Read the original receipt
before deciding whether to repeat the identical command. A new ID is a new
request, not network recovery.

The installed `@tidblink/server/examples/control-turn.mjs` exports
`controlTurnWorkflow`. It returns cancellation acceptance for `action: "cancel"`
and waits for the separate retry result for `action: "retry"`. Run it with
`AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`, `SESSION_ID`, `TURN_ID`, `CLIENT_EVENT_ID` and
`TURN_ACTION` set; retain those identities before dispatch. This example never
chooses to retry automatically.

## Realtime connection preparation

A backend can discover the published Realtime Models and prepare an existing
owned Session for a terminal. The SDK returns the one-time connect token but does
not open or implement the WebSocket transport.

```ts
import { OrganizationClient } from "@tidblink/server";

const user = new OrganizationClient({
  baseUrl: process.env.AGENT_SERVICE_URL!,
  apiKey: process.env.ORGANIZATION_API_KEY!,
}).user(process.env.END_USER_ID!);
const catalog = await user.listRealtimeModels();
const session = user.session(process.env.SESSION_ID!);
const current = await session.getRealtimeModelSelection();
const selected = catalog.models.find((model) => model.available);
if (selected && selected.id !== current.model) {
  await session.setRealtimeModel(selected.id, { ifMatch: current.etag });
}
const prepared = await session.openRealtimeConnection({
  metadata: { terminal: "kiosk-1" },
});
// Hand prepared.websocketUrl, prepared.connectToken and
// prepared.connectTokenExpiresAt directly to the intended terminal.
```

To choose a voice, read `catalog.voices` and the voice ids each model lists in
`model.voices`, then call `session.setRealtimeSelection({ voice: "calm" }, {
ifMatch: current.etag })`. It changes the model, the voice or both under one
revision; an omitted field keeps its value and `voice: null` returns to the
release default voice. The resulting model must speak the resulting voice, so
change both in one call when the new model does not speak the current voice;
otherwise the service answers `realtime_voice_unsupported`. Sessions also take
`realtimeVoice` at creation. Supplier voice names are never exposed.

`setRealtimeModel` requires the independent ETag returned by
`getRealtimeModelSelection`; a stale ETag raises `ConflictError` with code
`realtime_model_conflict`. The selection's `language` is the Session's fixed
Realtime Language (`"zh-CN"` or `"en-US"`), or `null` when its Template disables
Realtime and opening a connection fails with `realtime_not_enabled`. A
selection change applies to the next Realtime Connection. A live connection keeps the model and provider identity frozen at
its admission. Model availability, Session voice eligibility, language support,
audio support and one-live-connection admission remain service decisions.

Use `getRealtimeConnection()` to inspect the newest connection,
`createRealtimeConnectToken()` to mint another one-time credential, and
`endRealtimeConnection()` to terminate it. Connect tokens expire at the returned
`connectTokenExpiresAt` and cannot be recovered from later reads. The SDK does
not cache them. Actual media transport, audio capture/playback, codecs, browser
support and device connections are outside this package slice.

The packaged example accepts an existing Session ID and never prints the token:

```js
import { prepareRealtimeConnection } from "@tidblink/server/examples/prepare-realtime-connection.mjs";

const prepared = await prepareRealtimeConnection({
  baseUrl: process.env.AGENT_SERVICE_URL,
  organizationApiKey: process.env.ORGANIZATION_API_KEY,
  userId: process.env.END_USER_ID,
  sessionId: process.env.SESSION_ID,
  realtimeModelId: process.env.REALTIME_MODEL_ID,
});
```

Set `AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`, and `SESSION_ID` to run the example
directly. `REALTIME_MODEL_ID` is optional.

## Prerecorded audio

An existing Session can accept a recording through its separate audio entry point.
The SDK sends multipart bytes and consumes that request's own response:

```ts
import { readFile } from "node:fs/promises";

const result = await session.audio({
  bytes: await readFile("recording.wav"),
  filename: "recording.wav",
  contentType: "audio/wav",
  billingTag: null,
});
console.log(result.text);
```

Supported recordings are mp3, mp4, mpeg, mpga, m4a, wav and webm. The request must
contain nonempty bytes no larger than 25 MiB. Transcription availability, codec
validity, budget and Session eligibility remain service decisions. Omit
`billingTag` to inherit the Session default, supply one key/value pair to override,
or use `null` to clear it for this Turn. The SDK encodes that optional field as
JSON without changing the file's bytes.

`audio()` returns an `AudioTurnResult` only after the same Turn emits its final
Message and successful terminal event. It throws `TurnFailedError` or
`TurnInterruptedError` for those terminal outcomes. `streamAudio()` exposes the
actual `AudioTurnEvent` sequence: `event`, `sessionId`, `turnId`, `seq`,
`createdAt`, optional `agentRunId`, and event-specific `payload`. An
`assistant_draft` contains a complete replacement snapshot, including an empty
reset; it is separate from `progress` and the final `assistant_message`.

**The audio request owns execution's response.** Breaking its event loop, aborting
its signal or losing the connection may request interruption. This differs from
waiting for a text Turn, which never interrupts it. EOF alone is never reported as success.
`AudioTurnStoppedError` preserves the Session and any already observed Turn ID;
inspect `getTurn(turnId)` or saved history before deciding what to submit next.
Audio accepts no `clientEventId`, has no ordinary text interaction receipt and
provides no idempotent resubmission or event-position recovery promise. The SDK
does not resubmit a recording automatically. A transcription refusal may still
have consumed provider work; it does not imply a refunded charge.

The installed `submit-audio.mjs` example reads an existing file and prints the
final answer. Set `AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`, `SESSION_ID` and
`AUDIO_FILE_PATH`; `AUDIO_CONTENT_TYPE` is optional:

```sh
node node_modules/@tidblink/server/examples/submit-audio.mjs
```

The exported `submitAudioWorkflow()` accepts bytes and an optional abort signal.
This SDK does not capture, play, encode or bridge audio.

## File attachments

`user.files` manages owned uploaded files. Upload from a `Uint8Array` (including
Node.js `Buffer`) and retain a stable creation key with the exact bytes and name.
The service chooses inline or multipart transfer; the SDK supplies complete and
per-part SHA-256 digests, transfers the required bytes, and confirms whole-file
verification before returning a ready file. Empty files are supported.

```ts
import { readFile } from "node:fs/promises";

const file = await customer.files.upload({
  originalName: "notes.txt",
  bytes: await readFile("notes.txt"),
  contentType: "text/plain",
  idempotencyKey: savedUploadKey,
});
const result = await session.turn({
  clientEventId: savedMessageId,
  text: "Summarize the attached notes.",
  userFileIds: [file.fileId],
});
const downloaded = await customer.files.download(file.fileId);
```

Only ready files authorized for the Session's User may be attached. The service
checks that authority at message admission; an earlier local readiness check
cannot grant access to another User's file. File bytes remain separate from the
message text. `capabilities()` exposes current upload limits; a typed 413 requires
reading them again and explicitly deciding whether to create another upload.

`upload()`, `uploadContent()` and `uploadPart()` hash and send the bytes you pass
without copying them. Leave those bytes unchanged until the call settles; a
change made meanwhile can make the sent bytes differ from their checksum, and
bytes whose length changed after hashing are refused with a `TypeError` before
they are sent. Bytes in a `SharedArrayBuffer` are refused, because another
thread could change them.

When you pass no `fetch` option, the request body is a stream of your array,
sent with `duplex: "half"`, so Node.js's fetch does not copy the file either and
a large file is held in memory once. Such a body can be sent only once, and the
SDK never repeats a byte transfer. The stream goes to whatever
`globalThis.fetch` is at the time, so a replacement global fetch must accept a
streaming body with `duplex: "half"`; otherwise pass it as the `fetch` option.

With a [custom `fetch`](#custom-transport), the body is your own `Uint8Array`,
which any fetch implementation accepts and can read again; whether it copies
the bytes is up to that fetch, and Node.js's fetch does. The body can be a view
that starts at a non-zero `byteOffset`, as a `Buffer` often is, or a
`subarray()` of your bytes for a multipart part: send its `byteLength` bytes
from that offset, and never serialize or transfer its whole `buffer`.

For explicit recovery use `createUpload()` with the original metadata and key,
`getUpload(uploadId)`, `uploadContent()`, `presignPart()` / `uploadPart()`,
`completeUpload()`, and `cancelUpload()`. Retain each returned part number, ETag
and digest until completion. A status read never creates or transfers anything.
Create replay retains the original file and fixed upload expiry; it may renew a
short-lived inline transfer URL. An expired or failed upload requires a new key
and file. The SDK never chooses that new identity or repeats a failed transfer
automatically.

`FileUploadOutcomeUnknownError` carries `idempotencyKey` and, once creation was
acknowledged, `uploadId`. A byte transfer that fails before fetch reads any of
its body, such as a refused connection or an abort, sent no body bytes, so it
is not an unknown outcome: `uploadContent()` and `uploadPart()` throw the
`ConnectionError`, the abort or the local error, and `upload()` throws a
`FileUploadError` with the same `idempotencyKey` and `uploadId` and that error
as `cause`. So do bytes whose length changed after hashing. Only the default
fetch lets the SDK tell that nothing was sent; with a custom `fetch` such a
failure is an unknown outcome. Read the upload before deciding what to repeat.
A lost
creation response can be reconciled with `createUpload()` using the exact
original metadata and key. A pending multipart part can be signed again for its
original digest; after an uncertain completion, read status rather than assuming
failure or sending the message. Cancellation marks the incomplete file unusable;
it does not delete a previously accepted conversation.

`list({ history, limit, cursor })` returns `{ files, nextCursor }`; it has no
`hasMore` field. `get(fileId)` reads metadata. `getContent(fileId)` returns either
`{ type: "bytes", bytes, contentType }` or, for a large file,
`{ type: "download", grant }`. `downloadFromGrant(grant)` redeems the latter;
`download(fileId)` handles both forms and verifies complete size and SHA-256.
A new authorized content read obtains a fresh grant after expiry. Upload and
download grants are bearer credentials: do not log or store their URLs beyond
need. Transfers send only the grant's required headers, never an API Key.
Uploads reject redirects; a download may follow one HTTPS redirect without an
API Key. Files are held in memory while hashing or downloading, so size your
backend's concurrency for the service's advertised maximum. `delete(fileId)`
[deletes](#deleting-end-users-sessions-and-files) a File.

The packaged `upload-file.mjs` example uploads and attaches one file. Set
`AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`, `SESSION_ID`, `FILE_PATH`,
`UPLOAD_IDEMPOTENCY_KEY`, and `CLIENT_EVENT_ID`, then run:

```sh
node node_modules/@tidblink/server/examples/upload-file.mjs
```

The example returns the final conversation result; its exported
`uploadFileWorkflow()` accepts bytes directly. It does not manage general Drive
directories or write Session text files. Organization owner-scoped clients can
upload, read and attach the same ordinary Files.

## Files in a Session's Drive

The Agent can hand a file it produced in its Session's Drive, such as firmware
it built, to your backend with a **File Notification**: its `notify_file` tool
names the file and returns at once, and the tool's succeeded Operation step
carries the file. `onFile` receives it on every Session connection, executing or
observing, as `{ path, name, version, byteSize, updatedAt }` (`NotifiedFile`).
`path` is relative to the Session's Drive root, `version` is the opaque version
the file had when announced, and `updatedAt` is `null` when storage reports no
time. A File Notification asks for no reply. A resumed cursor replays it, and a
later Turn read keeps it as the `file.notify` Operation's `resultPointer` with
`kind: "file_notification"`.

When the Agent cannot announce a file, the tool's failed Operation step
carries `fileRefusal`, `{ reason, path? }` (`FileNotificationRefusal`), instead
of `file`, and `onFile` does not run; read it in `onEvent` with
`asKnownSessionEvent`. A later Turn read keeps it on the failed `file.notify`
Operation. `path` is the path the Agent tried, relative to the Session's Drive
root when it resolves inside it, and absent when the Agent gave no usable one.
`reason` is one of `not_found`, `directory`, `local_only`, `uploads`,
`reserved`, `skills`, `invalid_path`, `path_too_long`, `invalid_arguments`,
`limit_reached`, `drain_failed` (the Sandbox could not save its pending
writes) or `unavailable`. The service may add reasons: treat an unknown one as
a generic refusal.

Only files in the Session's Drive can be announced. `build/`, `dist/`,
`target/`, `tmp/` and similar folders, such as `node_modules/` and `.venv/`,
stay in the Sandbox and never reach the Drive, so `notify_file` refuses a file
there with `local_only`. Tell the model in the Template's instructions to build
files it hands over into a synced folder such as `out/` or `firmware/`, for
example with `-o out/firmware.bin`.

The file stays in the Session's Drive, where the Agent may change it, and
becomes unreadable once the Session is deleted. `session.files` reads it by
path:

```ts
const bytes = await session.files.read(file.path, { version: file.version });
const ticket = await session.files.createDownloadTicket(file.path, {
  version: file.version,
});
// ticket: { url, expiresAt, byteSize }; its holder downloads without a key.
```

- `read(path, { version })` returns exactly the announced bytes. Once the file
  has changed it throws `DriveFileVersionConflictError` (code
  `drive_file_version_conflict`), a `ConflictError`. A missing file or
  directory throws a 404 `TiDBLinkApiError` with code `drive_file_not_found`;
  a Session that is deleted or belongs to another End User throws code
  `session_not_found`. Without `version`, `read` returns the file's current
  bytes.
- The bytes are held in memory. Above 50 MiB the service answers with a
  download ticket instead of the bytes, and `read` follows it without the API
  Key and checks the size. A transfer that the file's change interrupts fails;
  read again.
- `createDownloadTicket(path, { version })` returns `{ url, expiresAt,
  byteSize }` for a device or another process that holds no API Key. `url` is
  absolute, and the ticket expires 60 seconds after it was issued. Downloading
  a pinned ticket answers `409` once the file has changed. A ticket is a bearer
  credential: do not log it. Paths longer than 192 bytes cannot be ticketed
  (`400 drive_path_too_long`).
- `path` must be relative to the Session's Drive root. Absolute paths, `..`
  segments and `.tidb-link` are refused with `400 validation_error`.
  `version` is opaque: pass it on as announced. An empty `path` or `version`
  throws a `TypeError` before anything is sent; the service judges the rest
  and refuses a malformed version with `400 validation_error`.

Files are reached through the Organization-scoped Session handle,
`organization.user(userId).session(sessionId)`, with the authority of writing
the Session's files; a read-only Session stays readable. They are neither
listed nor searchable, so keep the path a File Notification announced.

When the device must act on the file and report back within the same Turn,
declare a Client Tool that takes the `path` and `version`. Tell the model in
the Template's instructions to call it after `notify_file`. The model passes
the announced path and version as the call's arguments, and the device's
answer is the tool's result:

```ts
run: async ({ path, version }, { signal }) => {
  const ticket = await session.files.createDownloadTicket(path, { version, signal });
  return device.flash({ url: ticket.url, byteSize: ticket.byteSize }, { signal });
},
```

Keep the device connected until the Turn ends. A `flash_device` call made
while no connection executes the Session is reported to the model as not
performed. A build can take minutes, longer than `send()`'s default 60-second
wait, so pass a `timeoutMs` that covers the build and close the connection
only after `send()` returns.

The packaged `flash-device.mjs` example declares this `flash_device` tool:
`connectDeviceFlasher({ session, device, onFile })` connects the Session with
it, and `downloadingDevice(save)` stands in for your device channel.
`flashDeviceWorkflow({ session, device, text, clientEventId, timeoutMs, onFile })`
connects, sends `text`, stays connected until the Turn ends and returns its
result. It waits up to 10 minutes by default. When the wait ends first, it
throws `TurnWaitTimeoutError` and disconnects, and the Turn goes on without the
device. Set `AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY`, `END_USER_ID`,
`SESSION_ID`, `MESSAGE_TEXT` and `FIRMWARE_PATH`, where the stand-in saves the
image, and optionally `TURN_TIMEOUT_SECONDS` (default 600), then run:

```sh
node node_modules/@tidblink/server/examples/flash-device.mjs
```

The model sees `run`'s result in the same Turn and can, for example, fix the
build and call the tool again. A call has a 60-second deadline. When flashing
takes longer, return that it started and declare a second tool that reports
progress, or let the Turn end and send the device's result as the next
message.

## Deleting End Users, Sessions and files

These deletions cannot be undone.

```ts
await organization.deleteEndUser(endUser.userId);
await session.delete();
await customer.files.delete(file.fileId);
```

| Call | Deletes | Stays |
| --- | --- | --- |
| `organization.deleteEndUser(userId)` | The End User and everything it owns: Sessions, files, Schedulers, variable values, MCP Authorizations and API Keys | Usage and audit records, without content |
| `session.delete()` | The Session's conversation, the files in its Drive and its settings | The End User's Files, including those the Session produced, and Schedulers; usage and audit records, without content |
| `user.files.delete(fileId)` | One File, an upload or one a Session produced | Its name, size and SHA-256 in the Turns that used it |

- **End Users.** Access ends at once and running Turns are stopped; the stored
  content is erased in the background, the conversations after a few minutes.
  Drop your saved `userId`: the `externalId` can be used again at once and then
  creates a new End User with a new `userId`. An unknown `userId` is refused
  with `resource_not_found` (404).
- **Sessions.** Reads and lists stop finding the Session at once, and its
  content is erased a few minutes later. `session.data` then holds the deleted
  Session, with `status: "deleted"`. Repeating the deletion, or the creation
  with its original key, returns it again, without its content once that is
  erased. While a Turn is active, the deletion is refused with
  `session_has_active_turn` (409, a `ConflictError`): cancel the Turn or wait
  for it first.
- **Files.** The File can no longer be listed, read or attached, and its
  upload's `idempotencyKey` can be used again. An unfinished upload is aborted
  first; one the service is still processing is refused with
  `upload_incomplete` (409, a `ConflictError`), so repeat the deletion later.

After an `OutcomeUnknownError`, repeat the deletion. An End User and a Session
answer as they did the first time; a File that was deleted is refused with
`drive_file_not_found` (404).

## Errors and uncertain outcomes

Organization, text/progress/history and Session lifecycle methods accept
`{ requestId?, signal? }` options; creation and list options include these fields.
`TiDBLinkApiError` preserves status, service code, request identity and details;
`ConflictError` preserves explicit 409/412 conflicts, and its subclass
`DriveFileVersionConflictError` a file in a Session's Drive that changed after
its File Notification. The service's response request identity takes precedence
over the one sent.

Safe reads, keyed Session creation, Template switches, End User deletion, Skill
Allowlist changes, MCP credential and token changes and revocations, and return
URL allowlist replacements use bounded retries with the same request identity
and key. User creation, Session updates and deletion, File deletion, End User
Variable writes, MCP Server Registration changes, MCP OAuth confirmations and
Realtime mutations are never automatically replayed. Disconnects, unusable
success responses, HTTP 408 and server failures during these mutations raise
`OutcomeUnknownError`. For an HTTP failure, its `cause` retains the
`TiDBLinkApiError`. `AbortSignal` stops the local request; after dispatch it
does not establish whether a mutation happened. Redirects are refused.

After uncertain End User creation, repeat it with the same `externalId`.
After an uncertain Skill Allowlist change, repeat it: adding and removing are
idempotent. After an uncertain MCP credential or token change, revocation or
return URL allowlist replacement, repeat it. After an uncertain MCP Server
Registration change, read the registrations before changing them again: a
creation shows up by its unique `displayName`, an update or status change by
its `serverVersion`, and a deletion as `resource_not_found`. A confirmation
value is used up by any submission, so after an uncertain OAuth confirmation
read the requirements, or the registration's `authorization` for the
Organization, and start again if it is not usable.

After uncertain Session creation or Template switch, repeat the original input
with the same key. After an uncertain name, tag or model update, read the
resource before deciding on another change. After an uncertain End User, Session
or File deletion, [repeat it](#deleting-end-users-sessions-and-files).

After an uncertain Realtime Model update, read the selection again. After an
uncertain connection open or end, inspect the newest connection. An uncertain
connect-token response cannot recover that plaintext token; deliberately mint a
new token after reconciling the connection state.

## User usage

`organization.getUserUsage(userId, options)` and
`organization.getUserUsageDetails(userId, options)` read one target User's usage.

| | |
| --- | --- |
| Range | Required exact UTC timestamps with milliseconds, inclusive `from` and exclusive `to`; at most 31 days |
| Buckets | `interval: "hour"`, `"day"`, `"week"` or `"month"` |
| Details | Globally ordered `items`; optional `kind`, `limit` (1 to 500) and opaque `cursor`; `nextCursor: null` ends the stream |

Both support an exact `tagKey`/`tagValue` pair. Send both or neither. Values retain
case sensitivity and the service's normalization rules. Both also accept
`templateId`, which keeps only usage admitted under that Template; each detail
item reports it as `agentTemplateId`. Preserve the original range, kind, Template
and tag filters when following a cursor.

```ts
const page = await organization.getUserUsageDetails(targetUserId, {
  from: "2030-01-02T00:00:00.000Z",
  to: "2030-01-03T00:00:00.000Z",
  limit: 100,
});
```

The SDK returns the service's values unchanged. `costMicros: null`,
`pricingStatus: "unknown"`, `valuationStatus: "unpriced"`, and incomplete fact or
valuation counts retain different meanings. A stored numeric cost does not make
an unpriced fact billable. Priced totals exclude unpriced facts. Scalar cost totals describe platform-borne
costs; `costByBearer` preserves the separate platform, customer and unknown
categories. Public-list estimates are not supplier invoices or known final charges. Fact completeness and
valuation completeness are independent. Do not display missing costs as zero or
infer a balance from these reads.

The installed example `@tidblink/server/examples/read-usage.mjs` exports
`readUserUsage`, returning a summary and the first detail page. The CLI requires
`AGENT_SERVICE_URL`, `ORGANIZATION_API_KEY` and `END_USER_ID`. Supply
`USAGE_FROM`/`USAGE_TO` as exact UTC timestamps;
`TAG_KEY`/`TAG_VALUE` are optional. It performs reads only and does not claim that
a first detail page is complete history.

## Gated features

TiDB Link enables some features only for particular Organizations. The SDK
offers them from a separate entry, `@tidblink/server/gated`; the root entry
does not export them. A gated feature may change or be removed in any release,
without a deprecation period, and is outside the stability promise of 1.0.

An Organization that is not enabled for a feature receives
`FeatureNotEnabledError` from every call to it. It is a `TiDBLinkApiError` with
the service's `status` (403), `code` and `requestId`, plus `feature`, the name
of the feature. Nothing is created, and the same call succeeds once the
Organization is enabled. There is no separate check; call
`agents(user).list({ limit: 1 })` to find out at startup.

### Agents

An Agent is an End User's named preset of Session creation settings. Creating
a Session through it creates an ordinary Session: from then on use the
ordinary `Session` methods, and nothing on the Session, its Turns, events or
usage names the Agent.

```ts
import { agents, FeatureNotEnabledError } from "@tidblink/server/gated";

const user = organization.user(userId);
const agent = await agents(user).create({
  name: "Support",
  sessionDefaults: {
    templateId,
    additionalInstructions: "Use metric units.",
    billingTag: { key: "agent", value: "support" },
  },
  idempotencyKey: agentKey,
});
const session = await agents(user).createSession(agent.agentId, {
  idempotencyKey: sessionKey,
});
// An ordinary Session from here on.
```

`agents(user)` takes the End User client from `organization.user(userId)` and
sends no request. Its methods:

| Method | Does |
|---|---|
| `create({ name, sessionDefaults, idempotencyKey })` | Repeating the key and input returns the Agent that key created. The Template must be selectable. |
| `list({ limit, cursor })` | Newest first. Listed Agents carry no `etag`. |
| `get(agentId)` | Returns the Agent with its `etag`. |
| `update(agentId, { name?, sessionDefaults? }, { ifMatch })` | `sessionDefaults` replaces the stored defaults as a whole. A stale `ifMatch` is `ConflictError` (`precondition_failed`). |
| `delete(agentId)` | Sessions created through the Agent remain. |
| `createSession(agentId, { idempotencyKey, model?, realtimeModel?, realtimeVoice?, billingTag?, tools? })` | Returns a `Session`. The choices apply over the Agent's defaults; `realtimeVoice: null` drops the Agent's voice so the Session speaks the default voice. |
| `listSessions(agentId, { limit, cursor })` | The Sessions created through the Agent that still exist, as a `SessionPage`. |

`sessionDefaults` are the `createSession` options without `idempotencyKey`,
`tools` and request options. The SDK checks the Template ID, creation keys and
`ifMatch` locally; the service checks the rest, and Session creation checks
the defaults again each time, so a Template that is no longer selectable
refuses Session creation, not the Agent read.

Session creation keys share the namespace of `user.createSession`. A retry with
the same key and choices returns the original Session even after the Agent
changed; other choices or another Agent under that key are `ConflictError`
(`session_creation_conflict`). A refusal from Session creation is returned
unchanged and leaves the key reusable. Another End User's Agent, or one that
was deleted, is `agent_not_found`.

Edits apply to Sessions created afterwards. To read an Agent's usage, give it
a Billing Tag and filter [User usage](#user-usage) by its `tagKey` and
`tagValue`. To stop using
Agents, pass an Agent's defaults to ordinary Session creation; with the same
key it returns the Session the Agent created:

```ts
await user.createSession({ ...agent.sessionDefaults, idempotencyKey: sessionKey });
```

## Compatibility and verification

`TIDB_LINK_REVISION` / `tidbLinkRevision` identify the selected exact service
revision for every supported capability. `tidbLinkOpenApiSha256` pins that
service's `docs/openapi.yaml`. The former per-feature revision constants and
package fields have been removed; use these shared values instead.
`TIDB_LINK_API_VERSION` remains `0.0.1`; the version string alone does not establish
compatibility. This is a selective surface, not coverage of every service API.

`npm run test:service-contract` checks frozen selected SDK OpenAPI subsets from
that exact revision. The committed snapshot and metadata retain the source
fingerprint and immutable contract evidence; no live synchronization is required.
The snapshot alone does not certify service behavior.

`npm test` covers the simulated HTTP failure boundary and installs the actual
packed artifact in a clean ESM TypeScript consumer. To verify the packed SDK and
its examples against the real service, use the service's Node.js 26 runtime, install its
pinned dependencies, generate Prisma, build its Hardware contract and prepare its
current schema in a **dedicated test database**. See the selected service's
[current-schema setup](https://github.com/mem9-ai/agent-stack/blob/e346aafab0422cb0afea92f6bca0db429c981bd1/docs/prisma-first-tidb-validation-and-rollout.md).

```sh
AGENT_SERVICE_ROOT=/path/to/agent-stack \
TEST_TIDB_DATABASE_URL=mysql://root@127.0.0.1:4000/tidb_link_sdk_test \
TIDB_SSL=off npm run test:service
```

This command requires a clean service checkout at the exact revision. It builds
the service for the compiled Organization consumer and uses a dedicated TiDB
connection. Run just that consumer with:

```sh
AGENT_SERVICE_ROOT=/path/to/agent-stack \
TEST_TIDB_DATABASE_URL=mysql://root@127.0.0.1:4000/tidb_link_sdk_test \
TIDB_SSL=off npm run test:service -- organization/organization.compiled.fixture.ts
```

The compiled fixture reuses the service system harness, its isolated database,
controlled model/storage/ASR/voice dependencies and real background runner. A
separate process installs the tarball in a clean directory and calls only the
installed SDK and packaged Organization example for its application workflow.
It verifies Organization provisioning, discovery, Session
creation replay, owner isolation, file upload/download and message attachment,
text results and history, Client Tools on a Backend Connection, a Session's calls
to a Connector served with `serveConnector` and to one no process serves, audio,
Realtime HTTP grants, rotation/revocation and fresh-authority recovery. Management credential changes
and controlled suppliers are fixture actions, not claimed SDK APIs. WebSocket
redemption, live speech suppliers, physical hardware and deployment compatibility
are outside this SDK proof.

The remaining fixtures use the service's existing AppModule test seam and reset
all rows in the selected dedicated test database before and after their runs.
They use genuine credentials, real TiDB and controlled dependencies. Their scope:
Fixtures prepare identities, Templates and eligible
Realtime Sessions. A composed installed quickstart provisions one fresh User,
discovers Templates/models, creates a Session, obtains a final answer
and recovers the same original result. Public SDK methods also verify ownership,
lifecycle updates, thinking on models of each kind, End User deletion, Session deletion before and after its purge, Template switches with and without a Handoff Turn, and Realtime
operations. Text cases
exercise actual acceptance, final success/failure/interruption, local timeout and
abandoned-wait recovery, response-loss reconciliation, and paginated mixed
history through public SDK methods. Client Tool cases declare and replace tools
with ownership and stale-revision refusals. Backend Connection cases attach
Sessions, run the real Runtime's Client Tool calls through claim and result,
send messages with drafts, failures, timeouts and cancellation, resume from a
cursor, supersede connections and grant Realtime tokens. A second compiled
fixture runs two replicas behind a local load balancer: a Turn on one replica
calls the tool of an attachment on the other, a draining replica moves the
attachment to the other one, a dropped connection replays its events, and
another process supersedes the connection. A forwarding proxy drops only an actual service response to prove
uncertain-submission recovery. Control cases
verify active-Turn steering, eventual cancellation, disabled retry and an explicitly
enabled checkpoint retry with an unchanged original outcome. The enabled fixture
uses the existing controlled Drive9 and model suppliers. File cases use a separate
fixture lifecycle with real upload state and a controlled Drive9/S3 byte supplier.
They verify inline, multipart and empty uploads, cancellation, invalid content, deletion,
large-file download-ticket redemption, and a real Runtime file read whose answer
contains the uploaded content. A File Notification case runs the installed
`flash-device.mjs` example's `flashDeviceWorkflow` while the real Runtime writes
a file, first announces a path that has no file, then announces the file and
calls the example's Client Tool with its path and version: an observing
connection and the Turn read report the refusal as `fileRefusal` `not_found`,
the installed SDK receives the file through `onFile`, the stand-in device
downloads that version through a keyless ticket inside the tool, a pinned read
returns the same bytes, and after a rewrite the SDK gets
`DriveFileVersionConflictError`. A Session Drive file above 50 MiB cannot be
written through the public routes, so its ticket answer is covered by the
default HTTP tests only. The installed upload example exercises the same
public workflow. Real supplier deployment certification is outside this evidence.
Audio cases use the real transcription adapter with a controlled HTTP supplier.
They cover recorded input, malformed/unsupported recordings, supplier refusals,
model failure, active-response interruption and the installed audio example.
The public Session projection exposes the frozen Template digest but hides the
stored creation options. Those snapshots and active-Turn model freezing also rely
on the selected service's [existing persistence evidence](https://github.com/mem9-ai/agent-stack/blob/e346aafab0422cb0afea92f6bca0db429c981bd1/test/product/sessions/sessions-withorgstore.tidb.spec.ts); SDK reads alone do not
prove those hidden values.
Usage cases seed controlled facts and verify both public projections, exact filters,
paging and authority without executing messages to manufacture billing data.
MCP cases register servers at an address MCP egress never reaches, so every
discovery fails at once as `unreachable`. They verify registration changes at
their `serverVersion`, name, version, mode and deletion refusals, an End User's
static token kept without a catalog, a failed refresh, revocation, the
requirements reads and the `mcp_authorization_required` refusal of a Turn, the
return URL allowlist, and the End User OAuth refusals that need no
authorization server: a return URL outside the allowlist, a deployment without
an OAuth callback and an unknown confirmation. A consent at a real
authorization server and a successful confirmation are outside this evidence.
Gated Agent cases use their own fixture, which enables one Organization through
the service's Ops Feature Admission and leaves another not enabled. They verify
the refusal of every Agent call in the Organization that is not enabled, Agent
creation replay, reads, paging, ETag updates, deletion and owner isolation, and
that a Session created through an Agent is an ordinary Session and the same
Session that ordinary creation returns for the Agent's defaults and key.
No production supplier credentials or WebSocket redemption are needed. A
mismatch or unavailable service fails this check instead of silently skipping it.
