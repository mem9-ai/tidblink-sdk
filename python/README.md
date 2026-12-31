# `tidblink-server` (Python)

Official TiDB Link SDK for Python backends, for Python 3.11 or newer, with an
asyncio API and type hints. It uses API Keys that must stay on your backend; do
not ship it to browsers or devices.

> [!NOTE]
> This SDK is in development and not yet published to PyPI. Install it from
> this repository.

It follows the [TypeScript SDK](../typescript/README.md): the same supported
scope, behaviour, errors and recovery rules, for the same exact service
revision ([41c75356](https://github.com/mem9-ai/agent-stack/commit/41c753569e18c2de0bbd5a076e33240bd2af1e1c)).
The TypeScript README is the reference for what each capability does and how to
recover from an uncertain outcome; this README covers how that surface looks in
Python.

## Supported scope

Organization information, End User provisioning and deletion, Template and Skill
management, End User Variables, Restricted Skills and End User
Skill Allowlists, serving Connectors and reading them, MCP Server Registrations
and the Organization's and End Users' MCP Authorizations, including OAuth,
Template/model discovery, Session
management and Template switches, text submission, steering, cancellation,
checkpoint retry, original-result waiting, Client Tools, Session connections
over Backend Connections with progress and events, File Notifications and
reads of files in a Session's Drive, conversation history, file
attachments, Realtime Model/Connection preparation, prerecorded audio and User
usage reads. Every resource workflow uses an Organization API Key with an
explicitly selected End User.

## Install

```sh
pip install "git+https://github.com/mem9-ai/tidblink-sdk.git#subdirectory=python"
```

Runtime dependencies: `httpx` (HTTP) and `websockets` (Backend Connections).

## Quick start

```python
import asyncio
import os
import uuid

from tidblink_server import OrganizationClient


async def main() -> None:
    async with OrganizationClient(
        base_url=os.environ["AGENT_SERVICE_URL"],
        api_key=os.environ["ORGANIZATION_API_KEY"],
    ) as organization:
        end_user = await organization.create_end_user(external_id="your-application-user-id")
        # Safe to repeat: the same external_id returns the same End User.
        user = organization.user(end_user["userId"])
        page = await user.list_agent_templates()
        if not page["templates"]:
            raise RuntimeError("Select an available Template; follow nextCursor if hasMore")
        # Persist the selected Template and the creation key before calling.
        session = await user.create_session(
            template_id=page["templates"][0]["agentTemplateId"],
            idempotency_key=str(uuid.uuid4()),
        )
        # Retain the Session, command identity and original input before dispatch.
        client_event_id = str(uuid.uuid4())
        receipt = await session.submit_message(client_event_id=client_event_id, text="Help me plan a trip")
        result = await session.wait_for_result(receipt["inputId"])
        print(result.text)
        # Waiting again reads the same original result; it executes nothing.
        recovered = await session.wait_for_result(client_event_id)


asyncio.run(main())
```

## How the TypeScript API maps to Python

| TypeScript | Python |
| --- | --- |
| `session.submitMessage({ clientEventId, text })` | `await session.submit_message(client_event_id=..., text=...)` |
| Option objects (`{ limit, cursor, requestId }`) | Keyword-only arguments (`limit=`, `cursor=`, `request_id=`); an unknown one is a `TypeError` |
| An omitted field vs `null` | `OMIT` (the default where `None` is meaningful) vs `None`, e.g. `billing_tag=None` clears a tag |
| Records, receipts, events, Template content, tool schemas | The service's JSON, unchanged: `dict`s with the service's camelCase keys, typed as `TypedDict`s (`session.data["template"]["contentDigest"]`) |
| Results the SDK builds (`TurnResult`, `TurnState`, `SessionPage`, `AudioTurnResult`, connection ends, call contexts, `FileBytes`/`FileDownload`) | Frozen dataclasses with snake_case fields (`result.turn_id`, `page.next_cursor`) |
| `timeoutMs`, `pollIntervalMs` | `timeout`, `poll_interval`, in seconds |
| `AbortSignal` | Cancel the task: `CancelledError` propagates unchanged; cancelling after dispatch does not establish whether a mutation happened |
| `fetch` option | `http_client=httpx.AsyncClient(...)`; it carries every HTTP request, including file transfers to presigned URLs, which never receive the API Key |
| `WebSocket` option | `websocket_connect=`, replacing how Backend Connections are opened |
| `Uint8Array` bytes | `data=` as `bytes`, `bytearray` or `memoryview`, hashed and sent in place without copying the whole buffer |
| `ConnectionError` | `TiDBLinkConnectionError`, so that it does not shadow Python's builtin |
| `TypeError` for invalid input | `TypeError` for a wrong type, `ValueError` for a wrong value, raised before any request |
| `organization.close()` | `await organization.close()` or `async with OrganizationClient(...)`; it also closes the HTTP client the SDK created (one passed as `http_client` stays open), so REST calls stop afterwards |

Error classes keep their TypeScript names otherwise (`TiDBLinkApiError`,
`ConflictError`, `DriveFileVersionConflictError`, `OutcomeUnknownError`, `TurnWaitTimeoutError`,
`InputNotAppliedError`, `TurnFailedError`, `TurnInterruptedError`,
`BackendConnectionClosedError`, `BackendRequestError`, `FileUploadError`, …),
with snake_case attributes (`error.request_id`, `error.input_id`). The error an
SDK error was raised from is its `__cause__`, also available as `error.cause`.

## Templates and Sessions

```python
customer = organization.user(os.environ["END_USER_ID"])
models = await customer.list_models()
session = await customer.create_session(
    template_id=template_id,
    idempotency_key="customer-conversation-1",
    model=models["effectiveDefaultModel"],
    billing_tag={"key": "account", "value": "customer-1"},
    additional_instructions="Prefer concise answers.",
    sandbox={"workingDirectory": "projects/trip"},
)
await session.rename("Planning")
await session.set_billing_tag(None)
await session.set_model(models["effectiveDefaultModel"])  # uses the handle's model ETag
await session.set_thinking("on")  # only for a model whose thinking is "switchable"

receipt = await session.switch_template(template_id=next_template_id, idempotency_key=switch_key)
if receipt["status"] == "pending":
    handoff = await session.get_turn(receipt["handoffTurnId"])
await session.refresh()
```

Each model in `list_models()` says in `thinking` whether it is `switchable`,
`always` or `none`. Send a thinking setting only to a `switchable` model:
`"off"` for a model that always thinks, and `"on"` for one that does not think,
raise `ConflictError` with `thinking_unsupported` (409). See
[Thinking](../typescript/README.md#thinking) in the TypeScript README.

`list_sessions()` returns a `SessionPage` of `Session` handles;
`customer.session(id)` makes a handle without a request and
`customer.get_session(id)` reads it.

## Text messages, control and history

```python
result = await session.turn(client_event_id=saved_id, text="Plan the trip", timeout=60)
original = await session.reconcile_interaction(saved_id)  # None if no receipt is visible yet
stop = await session.cancel(client_event_id=cancel_id, turn_id=result.turn_id)
state = await session.get_turn_state(result.turn_id)       # TurnState(turn, stop_requested_at)
retry = await session.retry(client_event_id=retry_id, turn_id=result.turn_id)
turns = await session.history(limit=20)
timeline = await session.timeline(limit=20)
```

## Connecting a Session

`session.connect()` attaches a Session to this process's Backend Connection. It
receives the Session's events and declares and executes its Client Tools, with
the reconnection, claim-before-run and deadline rules of the
[TypeScript SDK](../typescript/README.md#connecting-a-session).

```python
from tidblink_server import ClientToolHandler


async def set_light(args, context):
    state = await ask_device(device_id, "set_light", args)  # cancelled at context.deadline_at
    return f"On at {state['brightness']}%" if state["on"] else "Off"


conn = await organization.user(user_id).session(session_id).connect(
    tools={
        "set_light": ClientToolHandler(
            description="Turn the lamp on or off, or set its brightness",
            parameters={"type": "object", "properties": {"on": {"type": "boolean"}}},
            run=set_light,
        )
    },
    cursor=await db.get_cursor(device_id),
    on_cursor=lambda cursor: db.save_cursor(device_id, cursor),
    on_file=lambda file: app.push(device_id, {"file": file["name"]}),
    on_event=forward,
)
reply = await conn.send("Turn the light on", on_progress=lambda draft: show(draft))
grant = await conn.realtime_grant()
await conn.close()
end = await conn.closed  # SessionConnectionEnd(reason="closed")
```

`conn.send()` raises the same errors as `session.turn()`. Once the message is
sent, its `timeout` never raises a plain `TimeoutError`, since the core may
already have the message: it raises `TurnWaitTimeoutError` with `input_id`;
recover with `session.wait_for_result(input_id)` or send again with the same
`client_event_id`.

A Client Tool call made while no connection executes the Session is reported to
the model as not performed at once: no `run` handler sees it, and no
`requires_action` event or audio `client_tool_calls` frame records it. Calls
are executed only by the Session's executing connection; no REST command
answers them.

`on_file` receives each file the Agent announces with a File Notification, as
the service's `{"path", "name", "version", "byteSize", "updatedAt"}` dict
(`NotifiedFile`); see [Files in a Session's Drive](#files-in-a-sessions-drive).
A File Notification the Agent could not make has no `file`: its failed
`operation_step` carries `fileRefusal`, `{"reason", "path"?}`
(`FileNotificationRefusal`), which `as_known_session_event` checks in
`on_event`, and the failed `file.notify` Operation in Turn reads carries the
same. Treat an unknown `reason` as a generic refusal.

Callbacks may be plain functions or coroutines. They run one event at a time;
an exception in one goes to `on_error`, or else to the event loop's exception
handler. At a Client Tool call's deadline the SDK cancels the `run` task and
reports the timeout.

The smart lamp example, [`examples/lamp_backend.py`](examples/lamp_backend.py),
follows the [shared specification](../examples/lamp/README.md).

## Files in a Session's Drive

`session.files` reads a file in the Session's Drive by path, pinned to the
version a File Notification announced, with the rules of the
[TypeScript SDK](../typescript/README.md#files-in-a-sessions-drive):

```python
data = await session.files.read(file["path"], version=file["version"])  # bytes
ticket = await session.files.create_download_ticket(file["path"], version=file["version"])
# ticket: {"url", "expiresAt", "byteSize"}; url is absolute, and its holder downloads without a key.
```

A file changed since its announcement raises `DriveFileVersionConflictError`, a
`ConflictError`; a missing file raises a 404 `TiDBLinkApiError` with code
`drive_file_not_found`, and a deleted or foreign Session code
`session_not_found`. Above 50 MiB, `read` follows the download ticket the
service answers with, without the API Key. `version` is opaque: an empty
`path` or `version` raises `ValueError` before anything is sent, and the
service judges the rest.

Only files in the Session's Drive can be announced: `build/`, `dist/`,
`target/`, `tmp/` and similar folders stay in the Sandbox, and `notify_file`
refuses a file there with `local_only`. Tell the model in the
Template's instructions to build files it hands over into a synced folder such
as `out/` or `firmware/`.

To have a device act on the file within the same Turn, declare a Client Tool
that takes the path and version, and tell the model in the Template's
instructions to call it after `notify_file`:

```python
async def flash_device(args, context):  # cancelled at context.deadline_at
    ticket = await session.files.create_download_ticket(args["path"], version=args["version"])
    return await device.flash(url=ticket["url"], byte_size=ticket["byteSize"])
```

[`examples/flash_device.py`](examples/flash_device.py) declares this tool in
`connect_device_flasher(session, device, on_file=...)`, with
`DownloadingDevice(save)` standing in for your device channel.

Keep the device connected until the Turn ends: a call made while no connection
executes the Session is reported to the model as not performed. A build can
take minutes, longer than `send()`'s default 60-second wait, so pass a
`timeout` that covers the build and close the connection only after `send()`
returns. `flash_device_workflow(session, device, text, timeout=600)` does so:
it connects, sends `text`, stays connected until the Turn ends and returns its
result, or raises `TurnWaitTimeoutError` and disconnects when the wait ends
first. Run as a script, the example reads that wait from
`TURN_TIMEOUT_SECONDS` (default 600), like the TypeScript example.

## Files, audio, Realtime and usage

```python
file = await customer.files.upload(
    original_name="notes.txt",
    data=Path("notes.txt").read_bytes(),
    content_type="text/plain",
    idempotency_key=saved_upload_key,
)
content = await customer.files.download(file["fileId"])

audio = await session.audio(Path("recording.wav").read_bytes(), filename="recording.wav", content_type="audio/wav")

prepared = await session.open_realtime_connection(metadata={"terminal": "kiosk-1"})

usage = await organization.get_user_usage(
    user_id, from_="2030-01-02T00:00:00.000Z", to="2030-01-03T00:00:00.000Z", interval="day"
)
```

`session.stream_audio(...)` yields the audio Turn's events. Leaving it early
should close it (`await stream.aclose()` or `contextlib.aclosing`), which may
request interruption of the Turn, as breaking the loop does in TypeScript.

## Deleting End Users, Sessions and files

```python
await organization.delete_end_user(end_user["userId"])  # with everything the End User owns
await session.delete()  # with its conversation, Drive files and settings
await customer.files.delete(file["fileId"])
```

A deletion cannot be undone. See the TypeScript README's
[Deleting End Users, Sessions and files](../typescript/README.md#deleting-end-users-sessions-and-files)
for what each one takes, what stays and what refuses it. After an
`OutcomeUnknownError`, repeat the deletion.

## End User Variables

```python
memory = await organization.end_user_variables.create(
    name="memory", description="What the child told the lamp", max_length=8192
)
nickname = await organization.end_user_variables.create(name="昵称", default_value="小朋友")
# Update and delete take the ETag you read; a stale one raises ConflictError.
await organization.end_user_variables.update("昵称", if_match=nickname["etag"], new_name="nickname")

user = organization.user(user_id)
await user.variables.patch(set={"nickname": "小明"}, unset=["memory"])
# Write the summary only if nobody wrote it since you read it.
current = next(entry for entry in await user.variables.list() if entry["name"] == memory["name"])
await user.variables.set(memory["name"], summary, expected_revision=current["revision"])
```

`organization.end_user_variables` has `list`, `create(name=..., description=...,
max_length=..., default_value=...)`, `get(name)`, `update(name, if_match=...,
new_name=..., description=..., max_length=..., default_value=...)`, where
`new_name` renames the variable, and `delete(name, if_match=...)`.
`user.variables` has `list`, `set(name, value, expected_revision=...)`,
`unset(name, expected_revision=...)` and `patch(set=..., unset=...)`. Variables
and values are dictionaries with the service's field names. Names are checked
and percent-encoded locally. See the TypeScript README's
[End User Variables](../typescript/README.md#end-user-variables) for names,
revisions, when a value applies and the refusal codes.

## Management and Connectors

```python
catalog = await organization.templates.catalog()
created = await organization.templates.create(display_name="Support assistant", content=content, idempotency_key=key)
upload = await organization.skills.upload(data=zip_bytes, idempotency_key=upload_key)
connectors = await organization.connectors.list()
```

A Template's `content["skills"]` entry with `"restricted": True` is a
[Restricted Skill](../typescript/README.md#restricted-skills-and-skill-allowlists):
a Run uses it only while the Session owner's Skill Allowlist holds it.
`user.skill_allowlist` manages that Allowlist; adding and removing are
idempotent, retried automatically and safe to repeat:

```python
content["skills"] = [{"skillId": premium_skill_id, "version": 1, "restricted": True}]
allowlist = organization.user(user_id).skill_allowlist
entry = await allowlist.add(premium_skill_id)  # the existing entry if already there
entries = await allowlist.list()  # [{"skillId", "name", "addedAt", "addedBy"}]
await allowlist.remove(premium_skill_id)
```

A Connector is a **cloud capability**: functions your backend provides to the
Sessions of every End User, such as an order lookup or a knowledge base. (Device
functions are [Client Tools](#connecting-a-session) instead.) Your backend
serves a Connector over the same Backend Connections that carry Session
connections, so it needs no public endpoint, no callback verification and no
separate registration:

```python
from tidblink_server import ClientToolHandler


async def get_order(args, context):
    # Answer only with the data of the End User whose Session made the call.
    return json.dumps(await db.orders.find(context.user_id, args["orderId"]))  # cancelled at context.deadline_at


orders = await organization.serve_connector(
    name="orders",
    tools={
        "get_order": ClientToolHandler(
            description="Read one of the current user's orders",
            parameters={
                "type": "object",
                "properties": {"orderId": {"type": "string"}},
                "required": ["orderId"],
            },
            run=get_order,
        )
    },
    on_error=lambda error: log.warning("Connector error: %s", error),
)
orders.connector_id  # reference it from a Template: content["tools"] = {"mcp": [{"serverId": ...}]}
await orders.close()  # stop serving, for example on shutdown
end = await orders.closed  # ServedConnectorEnd(reason="closed")
```

- **Serving is registration.** The first `serve_connector` with a name creates
  the Organization's Connector with that name; later ones, from any process or
  Key of the Organization, serve the same Connector and answer the same
  `connector_id`. The latest declaration served is what new Turns use.
  `organization.connectors.list()` and `get(connector_id)` read the Connectors
  declared this way, whether or not a process serves them now, as
  `{connectorId, displayName, createdAt, updatedAt}`; there is nothing to
  activate or edit. A Connector left from the retired HTTP callback or tunnel
  transports is not listed until a process serves its name, which takes it over
  with the same `connectorId`, so Templates referencing it need no change.
- **Names.** The Connector name and each function name are lowercase letters
  and digits joined by single underscores, 1 to 29 characters. The model sees
  each function as `mcp_<name>__<function>`, for example `mcp_orders__get_order`.
  At most 64 functions; `parameters` is a JSON Schema with `"type": "object"`
  that may not define or require `async`, which the platform reserves. Invalid
  arguments raise `TypeError` or `ValueError` before anything is sent. Serving a
  name this client already serves raises `TiDBLinkError`; close the first one.
- **Handlers.** `tools` is written exactly like `session.connect(tools=...)`:
  `ClientToolHandler`s or mappings with `description`, `parameters` and `run`.
  `run(args, context)` receives the `ClientToolCallContext` of a Client Tool
  (`call_id`, `session_id`, `user_id`, `turn_id`, `name`, `deadline_at`) whose
  `connector` is a `ToolCallConnector(id, name)`; on a Client Tool call it is
  `None`. Calls come from any Session whose Template references the Connector,
  of any End User; `user_id` names the Session's owner, so act for that user
  rather than trusting model arguments. Return text, or a value sent as JSON;
  raise to report a failure, whose message the model sees.
- **Claim and deadline.** The core sends each call to one connection serving
  the Connector, preferring the one executing the calling Session. The SDK
  claims it there and runs the handler only once the claim is granted, at most
  once per `call_id`, and submits the result over any connection. At
  `deadline_at`, 60 seconds after the call, the SDK cancels the `run` task, and
  the model is then told the result is unknown.
- **Availability.** Serving keeps at least one Backend Connection open, declares
  the Connector on every connection the client opens, and declares it again
  after a reconnect or `connection.drain`. When no process serves the
  Connector, its calls end at once as not performed and the Turn continues: the
  model is told the function did not run. `closed` resolves with
  `ServedConnectorEnd(reason="closed")` after `close()` or
  `organization.close()`, or `ServedConnectorEnd(reason="error", error=...)`
  when no connection can serve it any more, for example after the Key was
  revoked. `on_error` receives errors that do not end serving (a declaration a
  connection refused, an invalid call, a result the core did not accept);
  without it they go to the event loop's exception handler.

[`examples/serve_connector.py`](examples/serve_connector.py) serves an `orders`
Connector from your own order data.

## MCP servers

`organization.mcp_servers` manages the Organization's
[MCP Server Registrations](../typescript/README.md#mcp-servers) and its own MCP
Authorization of each; `organization.user(user_id).mcp_authorizations` manages
one End User's. Records are dictionaries with the service's field names;
credentials are write-only.

```python
servers = organization.mcp_servers
orders = await servers.create(
    display_name="Orders",
    endpoint_url="https://tools.example.com/mcp",
    authorization_mode="end_user_oauth",
    oauth_client={"clientId": client_id, "clientSecret": client_secret},  # optional
)
# Reference it from a Template: content["tools"] = {"mcp": [{"serverId": orders["serverId"]}]}
renamed = await servers.update(
    orders["serverId"], display_name="Order desk", expected_server_version=orders["serverVersion"]
)
await servers.disable(orders["serverId"])  # enable() restores it; both take expected_server_version
# In mode organization_static_token, or organization_client_credentials:
await servers.set_authorization(server_id, token=organization_token)
await servers.set_authorization(server_id, client_id=client_id, client_secret=client_secret)

user = organization.user(user_id).mcp_authorizations
await user.set_token(server_id, end_user_token)  # in mode end_user_static_token
needs = await user.requirements_for_template(template_id)  # or requirements_for_session(session_id)
# {"ready": False, "registrations": [{"serverId", "owner", "authorizationStatus", "satisfiedBy", ...}]}
```

[End User OAuth](../typescript/README.md#end-user-oauth) allowlists your return
pages once, starts the authorization for the End User, and confirms the value
the browser returns with for the End User signed in to your application, never
one taken from the URL. `read_mcp_oauth_return` reads the return URL, a request
target, a query string or a mapping such as a framework's parsed query:

```python
from tidblink_server import read_mcp_oauth_return

await servers.set_oauth_return_urls(["https://app.example.com/integrations/mcp/return"])
start = await user.start_oauth(
    orders["serverId"], return_url="https://app.example.com/integrations/mcp/return?state=abc"
)  # show the End User start["authorizationUrl"]

# In the return page's handler:
returned = read_mcp_oauth_return(str(request.url))
if returned is not None and returned["status"] == "pending_confirmation":
    authorization = await organization.user(signed_in_user_id).mcp_authorizations.confirm_oauth(
        returned["serverId"], confirmation=returned["confirmation"]
    )
```

The other methods are `list`, `get`, `delete(server_id)`,
`refresh_catalog(server_id)`, `revoke_authorization(server_id)`,
`start_oauth`/`confirm_oauth` for mode `organization_oauth` and
`get_oauth_return_urls()` on `mcp_servers`, and `revoke(server_id)` and
`refresh_catalog(server_id)` on `mcp_authorizations`. Refusals such as
`mcp_authorization_mode_mismatch`, `mcp_credential_rejected`,
`mcp_oauth_confirmation_invalid` and `validation_error` with
`details["reason"] == "return_url_not_allowed"` raise `TiDBLinkApiError`, a
`ConflictError` for 409, with the service's `code` and `details`; a message
that would start a Turn without a usable authorization raises `ConflictError`
with code `mcp_authorization_required` and `details["registrations"]`. Retries
and recovery follow the TypeScript SDK.

## Gated features

Features TiDB Link enables only for some Organizations live in
`tidblink_server.gated`, which `tidblink_server` neither imports nor
re-exports. They may change or be removed in any release; see the TypeScript
README's [Gated features](../typescript/README.md#gated-features) for what each
does. An Organization that is not enabled receives `FeatureNotEnabledError`, a
`TiDBLinkApiError` with `feature`, from every call.

### Agents

```python
from tidblink_server.gated import FeatureNotEnabledError, agents

user = organization.user(user_id)
agent = await agents(user).create(
    name="Support",
    session_defaults={"template_id": template_id, "additional_instructions": "Use metric units."},
    idempotency_key=agent_key,
)
session = await agents(user).create_session(agent["agentId"], idempotency_key=session_key)
```

The methods are `create`, `list`, `get`, `update(agent_id, if_match=..., name=...,
session_defaults=...)`, `delete`, `create_session` and `list_sessions`. Agents
are dictionaries with the service's field names, except that the keys of
`sessionDefaults` are `create_session`'s keyword arguments, so the same settings
create a Session without the Agent:

```python
await user.create_session(**agent["sessionDefaults"], idempotency_key=session_key)
```


[`examples/`](examples) holds the scenarios indexed in
[`../examples/README.md`](../examples/README.md). Each exports an async workflow
function and runs as a script with the same environment variables as its
TypeScript counterpart, for example:

```sh
AGENT_SERVICE_URL=... ORGANIZATION_API_KEY=... END_USER_ID=... SESSION_ID=... \
CLIENT_EVENT_ID=... MESSAGE_TEXT=... python examples/send_message.py
```

## Development

```sh
cd python
python -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/python -m pytest
```

The tests port the TypeScript SDK's simulated-service tests, using
`httpx.MockTransport`, local HTTP servers and a fake core for Backend
Connections. Not yet ported: the frozen service-contract checks and the
actual-service suite (`npm run test:service`), so this SDK has no
actual-service evidence yet.

`TIDB_LINK_API_VERSION`, `TIDB_LINK_REVISION` and `TIDB_LINK_OPENAPI_SHA256`
identify the service baseline; a test keeps them equal to the TypeScript
package's.
