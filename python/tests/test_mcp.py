"""MCP Server Registrations and MCP Authorizations (``mcp.test.mjs`` in the TypeScript SDK)."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest

from support import ORGANIZATION_API_KEY, Call, Service, error_response, json_response, serve
from tidblink_server import (
    ConflictError,
    McpServerRegistrations,
    OrganizationClient,
    OutcomeUnknownError,
    TiDBLinkApiError,
    TiDBLinkConnectionError,
    UserMcpAuthorizations,
    read_mcp_oauth_return,
)

SERVER_ID = "mcp_0b0f3c1e-7a51-4d7e-9a61-1f0b2c3d4e5f"
RETURN_URL = "https://app.example.com/integrations/mcp/return"
catalog = {
    "discoveredAt": "2026-12-01T00:00:00.000Z",
    "toolNames": ["lookup_order"],
    "tools": [{"name": "lookup_order", "description": "Look up an order"}],
    "instructions": None,
    "supportsResources": False,
}
organization_authorization = {
    "owner": {"kind": "organization"},
    "state": "usable",
    "invalidReason": None,
    "requiredScope": None,
    "hasCredential": True,
    "clientId": None,
    "catalog": catalog,
    "catalogFailure": None,
    "updatedAt": "2026-12-01T00:00:00.000Z",
}
end_user_authorization = {
    "owner": {"kind": "end_user"},
    "state": "usable",
    "invalidReason": None,
    "requiredScope": None,
    "hasCredential": True,
    "catalog": None,
    "catalogFailure": {"failedAt": "2026-12-01T00:00:00.000Z", "reason": "unreachable"},
    "updatedAt": "2026-12-01T00:00:00.000Z",
}
registration = {
    "serverId": SERVER_ID,
    "organizationId": "org_1",
    "displayName": "Orders",
    "endpointUrl": "https://tools.example.com/mcp",
    "endpointVersion": 1,
    "transport": "streamable_http",
    "authorizationMode": "organization_static_token",
    "status": "enabled",
    "serverVersion": 1,
    "createdByUserId": None,
    "createdByPlatformAccountId": None,
    "createdByOrganizationMemberId": None,
    "createdAt": "2026-12-01T00:00:00.000Z",
    "updatedAt": "2026-12-01T00:00:00.000Z",
    "observation": None,
    "oauthClient": None,
    "authorization": None,
}
requirements = {
    "ready": False,
    "registrations": [
        {
            "serverId": SERVER_ID,
            "registrationStatus": "enabled",
            "authorizationMode": "end_user_oauth",
            "owner": "end_user",
            "authorizationStatus": "missing",
            "satisfiedBy": "end_user",
        }
    ],
}
start = {"authorizationUrl": "https://auth.example.com/authorize?state=s", "expiresAt": "2026-12-01T00:10:00.000Z"}


def path_of(call: Call) -> str:
    return call.path.removeprefix("/api/v1/org")


def described(calls: list[Call]) -> list[str]:
    return [f"{call.method} {path_of(call)}" for call in calls]


def bodies(calls: list[Call]) -> list[Any]:
    return [call.json() if call.body else None for call in calls]


def answer(request: httpx.Request, service: Service) -> httpx.Response:
    call = service.calls[-1]
    method, path = call.method, path_of(call)
    if path == "/mcp/servers":
        return json_response({"servers": [registration]}) if method == "GET" else json_response(registration, 201)
    if path == "/mcp/oauth/return-urls":
        return json_response({"returnUrls": [RETURN_URL] if method == "GET" else call.json()["returnUrls"]})
    if path.endswith("/mcp-authorization-requirements"):
        return json_response(requirements)
    if path.endswith("/oauth/start"):
        return json_response(start)
    authorization = end_user_authorization if path.startswith("/users/") else organization_authorization
    if method == "DELETE":
        return httpx.Response(204)
    if path.endswith("/oauth/confirm") or path.endswith("/authorization") or path.endswith(
        "/authorization/refresh-catalog"
    ):
        return json_response({"authorization": authorization})
    if path.endswith("/enable"):
        return json_response({**registration, "serverVersion": 3})
    if path.endswith("/disable"):
        return json_response({**registration, "status": "disabled", "serverVersion": 2})
    if method == "PATCH":
        return json_response({**registration, **call.json(), "serverVersion": 2})
    return json_response(registration)


async def test_mcp_server_registrations_are_created_read_changed_disabled_and_deleted_under_the_organization() -> None:
    organization, service = serve(answer)
    async with organization:
        servers = organization.mcp_servers
        assert isinstance(servers, McpServerRegistrations)
        assert servers is organization.mcp_servers
        assert await servers.list() == [registration]
        assert await servers.get(SERVER_ID) == registration
        assert (
            await servers.create(
                display_name="Orders",
                endpoint_url="https://tools.example.com/mcp",
                authorization_mode="end_user_oauth",
                oauth_client={"clientId": "client_1", "clientSecret": "secret_1"},
                request_id="create-1",
            )
            == registration
        )
        renamed = await servers.update(
            SERVER_ID, expected_server_version=1, display_name="Order desk", oauth_client=None
        )
        assert renamed["displayName"] == "Order desk"
        assert (await servers.disable(SERVER_ID, expected_server_version=2))["status"] == "disabled"
        assert (await servers.enable(SERVER_ID))["status"] == "enabled"
        assert await servers.refresh_catalog(SERVER_ID) == registration
        assert await servers.delete(SERVER_ID) is None

    assert described(service.calls) == [
        "GET /mcp/servers",
        f"GET /mcp/servers/{SERVER_ID}",
        "POST /mcp/servers",
        f"PATCH /mcp/servers/{SERVER_ID}",
        f"POST /mcp/servers/{SERVER_ID}/disable",
        f"POST /mcp/servers/{SERVER_ID}/enable",
        f"POST /mcp/servers/{SERVER_ID}/refresh-catalog",
        f"DELETE /mcp/servers/{SERVER_ID}",
    ]
    assert bodies(service.calls)[2:7] == [
        {
            "displayName": "Orders",
            "endpointUrl": "https://tools.example.com/mcp",
            "authorizationMode": "end_user_oauth",
            "oauthClient": {"clientId": "client_1", "clientSecret": "secret_1"},
        },
        {"expectedServerVersion": 1, "displayName": "Order desk", "oauthClient": None},
        {"expectedServerVersion": 2},
        {},
        {},
    ]
    assert service.calls[2].headers["x-request-id"] == "create-1"
    for call in service.calls:
        assert call.headers["authorization"] == f"Bearer {ORGANIZATION_API_KEY}"
        assert "idempotency-key" not in call.headers
        assert "if-match" not in call.headers


async def test_the_organizations_authorization_takes_a_token_or_client_credentials_and_is_authorized_with_oauth() -> None:
    organization, service = serve(answer)
    async with organization:
        servers = organization.mcp_servers
        assert await servers.set_authorization(SERVER_ID, token="static-token") == organization_authorization
        assert (
            await servers.set_authorization(SERVER_ID, client_id="client_1", client_secret="secret_1")
            == organization_authorization
        )
        assert await servers.revoke_authorization(SERVER_ID) is None
        assert await servers.set_oauth_return_urls([RETURN_URL]) == [RETURN_URL]
        assert await servers.get_oauth_return_urls() == [RETURN_URL]
        assert await servers.start_oauth(SERVER_ID, return_url=f"{RETURN_URL}?state=app") == start
        assert await servers.confirm_oauth(SERVER_ID, confirmation="c-1") == organization_authorization
    assert described(service.calls) == [
        f"PUT /mcp/servers/{SERVER_ID}/authorization",
        f"PUT /mcp/servers/{SERVER_ID}/authorization",
        f"DELETE /mcp/servers/{SERVER_ID}/authorization",
        "PUT /mcp/oauth/return-urls",
        "GET /mcp/oauth/return-urls",
        f"POST /mcp/servers/{SERVER_ID}/authorization/oauth/start",
        f"POST /mcp/servers/{SERVER_ID}/authorization/oauth/confirm",
    ]
    assert bodies(service.calls) == [
        {"token": "static-token"},
        {"clientId": "client_1", "clientSecret": "secret_1"},
        None,
        {"returnUrls": [RETURN_URL]},
        None,
        {"returnUrl": f"{RETURN_URL}?state=app"},
        {"confirmation": "c-1"},
    ]


async def test_an_end_users_mcp_authorizations_and_requirements_are_reached_under_its_owner() -> None:
    organization, service = serve(answer)
    async with organization:
        owner = organization.user("user_1")
        assert isinstance(owner.mcp_authorizations, UserMcpAuthorizations)
        assert owner.mcp_authorizations is owner.mcp_authorizations
        authorizations = owner.mcp_authorizations
        assert await authorizations.set_token(SERVER_ID, "end-user-token") == end_user_authorization
        assert await authorizations.refresh_catalog(SERVER_ID) == end_user_authorization
        assert await authorizations.revoke(SERVER_ID) is None
        assert await authorizations.start_oauth(SERVER_ID, return_url=RETURN_URL) == start
        assert await authorizations.confirm_oauth(SERVER_ID, confirmation="c-1") == end_user_authorization
        assert await authorizations.requirements_for_template("tmpl_1") == requirements
        assert await authorizations.requirements_for_session("session/1") == requirements
    base = f"/users/user_1/mcp/servers/{SERVER_ID}/authorization"
    assert described(service.calls) == [
        f"PUT {base}",
        f"POST {base}/refresh-catalog",
        f"DELETE {base}",
        f"POST {base}/oauth/start",
        f"POST {base}/oauth/confirm",
        "GET /users/user_1/agent-templates/tmpl_1/mcp-authorization-requirements",
        "GET /users/user_1/sessions/session%2F1/mcp-authorization-requirements",
    ]
    assert bodies(service.calls) == [
        {"token": "end-user-token"},
        {},
        None,
        {"returnUrl": RETURN_URL},
        {"confirmation": "c-1"},
        None,
        None,
    ]


Operation = Callable[[OrganizationClient], Awaitable[Any]]

IDEMPOTENT: list[Operation] = [
    lambda o: o.mcp_servers.set_authorization(SERVER_ID, token="t"),
    lambda o: o.mcp_servers.revoke_authorization(SERVER_ID),
    lambda o: o.mcp_servers.set_oauth_return_urls([RETURN_URL]),
    lambda o: o.user("user_1").mcp_authorizations.set_token(SERVER_ID, "t"),
    lambda o: o.user("user_1").mcp_authorizations.revoke(SERVER_ID),
]
ONCE: list[Operation] = [
    lambda o: o.mcp_servers.create(
        display_name="Orders", endpoint_url="https://tools.example.com/mcp", authorization_mode="none"
    ),
    lambda o: o.mcp_servers.update(SERVER_ID, expected_server_version=1, display_name="Desk"),
    lambda o: o.mcp_servers.enable(SERVER_ID),
    lambda o: o.mcp_servers.disable(SERVER_ID),
    lambda o: o.mcp_servers.delete(SERVER_ID),
    lambda o: o.mcp_servers.confirm_oauth(SERVER_ID, confirmation="c"),
    lambda o: o.user("user_1").mcp_authorizations.confirm_oauth(SERVER_ID, confirmation="c"),
]
REPEATABLE: list[Operation] = [
    lambda o: o.mcp_servers.refresh_catalog(SERVER_ID),
    lambda o: o.mcp_servers.start_oauth(SERVER_ID, return_url=RETURN_URL),
    lambda o: o.user("user_1").mcp_authorizations.refresh_catalog(SERVER_ID),
    lambda o: o.user("user_1").mcp_authorizations.start_oauth(SERVER_ID, return_url=RETURN_URL),
]


@pytest.mark.parametrize("operation", IDEMPOTENT)
async def test_idempotent_credential_and_allowlist_changes_are_retried_with_one_request_identity(
    operation: Operation,
) -> None:
    def flaky(request: httpx.Request, service: Service) -> httpx.Response:
        if len(service.calls) == 1:
            raise httpx.ConnectError("socket closed")
        if len(service.calls) == 2:
            return error_response(503, "service_unavailable")
        return answer(request, service)

    organization, service = serve(flaky)
    async with organization:
        await operation(organization)
    assert len(service.calls) == 3
    assert len({call.headers["x-request-id"] for call in service.calls}) == 1

    organization, service = serve(lambda request, service: error_response(503, "service_unavailable"))
    async with organization:
        with pytest.raises(OutcomeUnknownError) as raised:
            await operation(organization)
    assert isinstance(raised.value.__cause__, TiDBLinkApiError)
    assert len(service.calls) == 3


@pytest.mark.parametrize("operation", ONCE)
async def test_changes_the_service_cannot_replay_are_sent_once_and_an_unconfirmed_one_is_uncertain(
    operation: Operation,
) -> None:
    def disconnect(request: httpx.Request, service: Service) -> httpx.Response:
        raise httpx.ConnectError("socket closed")

    for handler in (lambda request, service: error_response(503, "service_unavailable"), disconnect):
        organization, service = serve(handler)
        async with organization:
            with pytest.raises(OutcomeUnknownError):
                await operation(organization)
        assert len(service.calls) == 1


@pytest.mark.parametrize("operation", REPEATABLE)
async def test_refreshing_a_catalog_and_starting_oauth_are_sent_once(operation: Operation) -> None:
    def disconnect(request: httpx.Request, service: Service) -> httpx.Response:
        raise httpx.ConnectError("socket closed")

    organization, service = serve(disconnect)
    async with organization:
        with pytest.raises(TiDBLinkConnectionError):
            await operation(organization)
    assert len(service.calls) == 1


@pytest.mark.parametrize(
    ("operation", "status", "code", "details", "error_class"),
    [
        (
            lambda o: o.mcp_servers.set_authorization(SERVER_ID, token="t"),
            400,
            "mcp_credential_rejected",
            {"reason": "insufficient_scope", "requiredScope": "orders:read"},
            TiDBLinkApiError,
        ),
        (
            lambda o: o.user("user_1").mcp_authorizations.set_token(SERVER_ID, "t"),
            409,
            "mcp_authorization_mode_mismatch",
            None,
            ConflictError,
        ),
        (
            lambda o: o.user("user_1").mcp_authorizations.start_oauth(
                SERVER_ID, return_url="https://elsewhere.example.com/"
            ),
            400,
            "validation_error",
            {"reason": "return_url_not_allowed"},
            TiDBLinkApiError,
        ),
        (
            lambda o: o.user("user_1").mcp_authorizations.start_oauth(SERVER_ID, return_url=RETURN_URL),
            409,
            "mcp_oauth_unavailable",
            {"reason": "callback_unconfigured"},
            ConflictError,
        ),
        (
            lambda o: o.mcp_servers.start_oauth(SERVER_ID, return_url=RETURN_URL),
            502,
            "mcp_oauth_unavailable",
            {"reason": "authorization_server_unavailable"},
            TiDBLinkApiError,
        ),
        (
            lambda o: o.user("user_1").mcp_authorizations.confirm_oauth(SERVER_ID, confirmation="used"),
            400,
            "mcp_oauth_confirmation_invalid",
            None,
            TiDBLinkApiError,
        ),
        (
            lambda o: o.mcp_servers.refresh_catalog(SERVER_ID),
            502,
            "mcp_catalog_discovery_failed",
            {"reason": "timeout"},
            TiDBLinkApiError,
        ),
        (
            lambda o: o.user("user_1").mcp_authorizations.refresh_catalog(SERVER_ID),
            502,
            "mcp_catalog_discovery_failed",
            {"reason": "unauthorized"},
            TiDBLinkApiError,
        ),
        (
            lambda o: o.mcp_servers.update(SERVER_ID, expected_server_version=1, display_name="Desk"),
            409,
            "mcp_server_version_conflict",
            None,
            ConflictError,
        ),
        (
            lambda o: o.mcp_servers.delete(SERVER_ID),
            409,
            "mcp_server_delete_blocked",
            {"templates": [{"templateId": "tmpl_1", "templateName": "Orders"}]},
            ConflictError,
        ),
        (lambda o: o.mcp_servers.get(SERVER_ID), 404, "resource_not_found", None, TiDBLinkApiError),
        (
            lambda o: o.user("user_1").mcp_authorizations.requirements_for_template("tmpl_1"),
            404,
            "agent_template_unavailable",
            None,
            TiDBLinkApiError,
        ),
    ],
)
async def test_mcp_refusals_keep_the_services_codes_and_details_and_a_failed_discovery_is_definite(
    operation: Operation, status: int, code: str, details: Any, error_class: type[TiDBLinkApiError]
) -> None:
    extra = {} if details is None else {"details": details}
    organization, service = serve(lambda request, service: error_response(status, code, **extra))
    async with organization:
        with pytest.raises(error_class) as raised:
            await operation(organization)
    assert not isinstance(raised.value, OutcomeUnknownError)
    assert raised.value.status == status
    assert raised.value.code == code
    assert raised.value.details == details
    assert len(service.calls) == 1


async def test_a_message_refused_for_mcp_authorization_is_a_conflict_naming_the_registrations() -> None:
    details = {"registrations": [{"serverId": SERVER_ID, "owner": "end_user", "reason": "missing"}]}
    organization, service = serve(
        lambda request, service: error_response(409, "mcp_authorization_required", details=details)
    )
    async with organization:
        session = organization.user("user_1").session("session_1")
        with pytest.raises(ConflictError) as raised:
            await session.submit_message(client_event_id="message-1", text="Where is my order?")
    assert raised.value.code == "mcp_authorization_required"
    assert raised.value.details == details
    assert len(service.calls) == 1


async def test_mcp_inputs_are_checked_before_any_request() -> None:
    organization, service = serve(answer)
    async with organization:
        servers: Any = organization.mcp_servers
        user: Any = organization.user("user_1").mcp_authorizations
        valid = {"display_name": "Orders", "endpoint_url": "https://tools.example.com/mcp", "authorization_mode": "none"}
        refused: list[tuple[Callable[[], Awaitable[Any]], type[Exception]]] = [
            (lambda: servers.get(""), ValueError),
            (lambda: servers.get(None), TypeError),
            (lambda: servers.create(**{**valid, "display_name": ""}), ValueError),
            (lambda: servers.create(display_name="Orders", endpoint_url="https://tools.example.com/mcp"), TypeError),
            (lambda: servers.create(**valid, oauth_client=None), TypeError),
            (lambda: servers.create(**valid, oauth_client={"clientId": "c"}), TypeError),
            (lambda: servers.create(**valid, oauth_client={"clientId": "c", "clientSecret": "s", "x": 1}), ValueError),
            (lambda: servers.create(**valid, idempotency_key="k"), TypeError),
            (lambda: servers.update(SERVER_ID, expected_server_version=1), ValueError),
            (lambda: servers.update(SERVER_ID, display_name="Desk"), TypeError),
            (lambda: servers.update(SERVER_ID, expected_server_version=0, display_name="Desk"), ValueError),
            (lambda: servers.update(SERVER_ID, expected_server_version="1", display_name="Desk"), TypeError),
            (lambda: servers.enable(SERVER_ID, expected_server_version=True), TypeError),
            (lambda: servers.disable(SERVER_ID, if_match="1"), TypeError),
            (lambda: servers.set_authorization(SERVER_ID), ValueError),
            (lambda: servers.set_authorization(SERVER_ID, token=""), ValueError),
            (lambda: servers.set_authorization(SERVER_ID, token="t", client_id="c"), ValueError),
            (lambda: servers.set_authorization(SERVER_ID, client_id="c"), TypeError),
            (lambda: servers.start_oauth(SERVER_ID), TypeError),
            (lambda: servers.confirm_oauth(SERVER_ID, confirmation=""), ValueError),
            (lambda: servers.set_oauth_return_urls(RETURN_URL), TypeError),
            (lambda: servers.set_oauth_return_urls([httpx.URL(RETURN_URL)]), TypeError),
            (lambda: user.set_token(SERVER_ID, ""), ValueError),
            (lambda: user.set_token(SERVER_ID, {"token": "t"}), TypeError),
            (lambda: user.start_oauth(SERVER_ID, return_url=RETURN_URL, user_id="user_2"), TypeError),
            (lambda: user.confirm_oauth(SERVER_ID, "c-1"), TypeError),
            (lambda: user.requirements_for_template(" tmpl_1"), ValueError),
            (lambda: user.requirements_for_session(""), ValueError),
        ]
        for operation, error in refused:
            with pytest.raises(error):
                await operation()
    assert service.calls == []


async def test_an_unusable_answer_to_a_change_is_an_uncertain_outcome() -> None:
    organization, service = serve(lambda request, service: json_response({}))
    async with organization:
        user = organization.user("user_1").mcp_authorizations
        for operation in [
            lambda: organization.mcp_servers.create(
                display_name="Orders", endpoint_url="https://tools.example.com/mcp", authorization_mode="none"
            ),
            lambda: organization.mcp_servers.update(SERVER_ID, expected_server_version=1, display_name="Desk"),
            lambda: organization.mcp_servers.enable(SERVER_ID),
            lambda: organization.mcp_servers.set_authorization(SERVER_ID, token="t"),
            lambda: organization.mcp_servers.confirm_oauth(SERVER_ID, confirmation="c"),
            lambda: organization.mcp_servers.set_oauth_return_urls([RETURN_URL]),
            lambda: user.set_token(SERVER_ID, "t"),
            lambda: user.confirm_oauth(SERVER_ID, confirmation="c"),
        ]:
            with pytest.raises(OutcomeUnknownError):
                await operation()
    assert len(service.calls) == 8


class MultiDict:
    """A multi-value query mapping, like Starlette's ``QueryParams``."""

    def __init__(self, items: list[tuple[str, str]]) -> None:
        self._items = items

    def getlist(self, key: str) -> list[str]:
        return [value for name, value in self._items if name == key]


def test_read_mcp_oauth_return_reads_what_the_service_added_to_a_return_url() -> None:
    pending = {"status": "pending_confirmation", "serverId": SERVER_ID, "confirmation": "c-1"}
    query = f"mcpOAuth=pending_confirmation&serverId={SERVER_ID}&confirmation=c-1"
    # The application's own query is kept beside the service's parameters.
    url = f"{RETURN_URL}?state=app-state&{query}"
    assert read_mcp_oauth_return(url) == pending
    assert read_mcp_oauth_return(f"/integrations/mcp/return?state=app-state&{query}#top") == pending
    assert read_mcp_oauth_return(f"?{query}") == pending
    assert read_mcp_oauth_return(query) == pending
    assert (
        read_mcp_oauth_return(
            {"state": "app-state", "mcpOAuth": "pending_confirmation", "serverId": SERVER_ID, "confirmation": "c-1"}
        )
        == pending
    )
    assert (
        read_mcp_oauth_return(
            MultiDict([("mcpOAuth", "failed"), ("serverId", SERVER_ID), ("reason", "access_denied")])  # type: ignore[arg-type]
        )
        == {"status": "failed", "serverId": SERVER_ID, "reason": "access_denied"}
    )
    assert read_mcp_oauth_return(
        {"mcpOAuth": ["failed"], "serverId": [SERVER_ID], "reason": ["token_rejected"]}
    ) == {"status": "failed", "serverId": SERVER_ID, "reason": "token_rejected"}

    for not_a_return in [
        RETURN_URL,
        "",
        {},
        f"mcpOAuth=authorized&serverId={SERVER_ID}",
        f"mcpOAuth=pending_confirmation&serverId={SERVER_ID}",
        "mcpOAuth=pending_confirmation&confirmation=c-1",
        "mcpOAuth=pending_confirmation&serverId=&confirmation=c-1",
        f"mcpOAuth=failed&serverId={SERVER_ID}",
        f"{query}&confirmation=c-2",
        f"{query}&reason=access_denied",
        f"mcpOAuth=failed&serverId={SERVER_ID}&reason=x&confirmation=c-1",
        {"mcpOAuth": "pending_confirmation", "serverId": SERVER_ID, "confirmation": ["c-1", "c-2"]},
        {"mcpOAuth": "pending_confirmation", "serverId": SERVER_ID, "confirmation": 1},
    ]:
        assert read_mcp_oauth_return(not_a_return) is None, not_a_return  # type: ignore[arg-type]
    for invalid in [None, 1, ["mcpOAuth=failed"]]:
        with pytest.raises(TypeError):
            read_mcp_oauth_return(invalid)  # type: ignore[arg-type]
