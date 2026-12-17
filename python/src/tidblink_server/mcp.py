"""MCP Server Registrations and MCP Authorizations (``mcp.ts`` in the TypeScript SDK).

The SDK returns the service's values unchanged.
"""

from __future__ import annotations

import builtins
from collections.abc import Mapping, Sequence
from typing import Any, Literal, TypedDict
from urllib.parse import parse_qs, urlsplit

from ._http import HttpClient, HttpResult, require_template_id, segment
from ._types import OMIT, Omittable
from .errors import OutcomeUnknownError

__all__ = [
    "McpServerRegistrations",
    "UserMcpAuthorizations",
    "read_mcp_oauth_return",
    "McpAuthorizationMode",
    "McpServerRegistration",
    "McpCatalog",
    "McpCatalogFailure",
    "OrganizationMcpAuthorization",
    "EndUserMcpAuthorization",
    "McpOAuthClientInput",
    "McpOAuthStart",
    "McpOAuthReturn",
    "McpOAuthPendingConfirmation",
    "McpOAuthFailure",
    "McpAuthorizationRequirements",
    "McpAuthorizationRequirement",
    "McpAuthorizationRequiredReason",
    "McpAuthorizationRequiredRegistration",
    "McpAuthorizationRequiredDetails",
]

#: How a registration authenticates, which also fixes whose MCP Authorization it uses.
McpAuthorizationMode = Literal[
    "none",
    "organization_static_token",
    "end_user_static_token",
    "organization_client_credentials",
    "organization_oauth",
    "end_user_oauth",
]

#: Why ``mcp_authorization_required`` names a registration.
McpAuthorizationRequiredReason = Literal[
    "missing", "invalid", "revoked", "insufficient_scope", "catalog_unavailable"
]


class McpCatalogTool(TypedDict):
    name: str
    #: Cut to 1024 UTF-8 bytes for reading; None when the server gave none.
    description: str | None


class McpCatalog(TypedDict):
    """The tools, resource support and instructions last listed under one MCP Authorization."""

    discoveredAt: str
    toolNames: list[str]
    tools: list[McpCatalogTool]
    instructions: str | None
    supportsResources: bool


class McpCatalogFailure(TypedDict):
    """Why the last catalog discovery under an authorization failed."""

    failedAt: str
    reason: Literal[
        "unauthorized",
        "forbidden",
        "insufficient_scope",
        "timeout",
        "unreachable",
        "token_unavailable",
        "invalid_response",
    ]


class _OrganizationOwner(TypedDict):
    kind: Literal["organization"]


class _EndUserOwner(TypedDict):
    kind: Literal["end_user"]


_InvalidReason = Literal[
    "endpoint_changed",
    "mode_changed",
    "unauthorized",
    "forbidden",
    "insufficient_scope",
    "token_rejected",
    "client_changed",
]


class OrganizationMcpAuthorization(TypedDict):
    """The Organization's MCP Authorization of a registration. Its credential is write-only."""

    owner: _OrganizationOwner
    state: Literal["usable", "invalid", "revoked"]
    invalidReason: _InvalidReason | None
    requiredScope: str | None
    hasCredential: bool
    #: The client ID of the OAuth client credentials in mode ``organization_client_credentials``.
    clientId: str | None
    catalog: McpCatalog | None
    catalogFailure: McpCatalogFailure | None
    updatedAt: str


class EndUserMcpAuthorization(TypedDict):
    """One End User's MCP Authorization of a registration. Its credential is write-only."""

    owner: _EndUserOwner
    state: Literal["usable", "invalid", "revoked"]
    invalidReason: _InvalidReason | None
    requiredScope: str | None
    hasCredential: bool
    catalog: McpCatalog | None
    catalogFailure: McpCatalogFailure | None
    updatedAt: str


class McpServerObservation(TypedDict):
    era: Literal["modern", "legacy"]
    protocolVersion: str


class McpOAuthClient(TypedDict):
    clientId: str


class McpServerRegistration(TypedDict):
    """The Organization's record of one Remote MCP Server and how Agent Service connects to it."""

    serverId: str
    organizationId: str
    displayName: str
    endpointUrl: str
    endpointVersion: int
    transport: Literal["streamable_http"]
    authorizationMode: McpAuthorizationMode
    status: Literal["enabled", "disabled"]
    #: Pass it as ``expected_server_version`` to change the registration.
    serverVersion: int
    createdByUserId: str | None
    createdByPlatformAccountId: str | None
    createdByOrganizationMemberId: str | None
    createdAt: str
    updatedAt: str
    observation: McpServerObservation | None
    oauthClient: McpOAuthClient | None
    #: The Organization's MCP Authorization; None while it has none, and always
    #: in the End User modes, where each End User holds their own.
    authorization: OrganizationMcpAuthorization | None


class McpOAuthClientInput(TypedDict):
    """An OAuth client you registered with the service's authorization server. The secret is write-only."""

    clientId: str
    clientSecret: str


class McpOAuthStart(TypedDict):
    """Where to send the browser."""

    authorizationUrl: str
    #: The callback accepts the authorization until then, ten minutes ahead.
    expiresAt: str


class McpAuthorizationRequiredRegistration(TypedDict):
    serverId: str
    owner: Literal["organization", "end_user"]
    reason: McpAuthorizationRequiredReason


class McpAuthorizationRequiredDetails(TypedDict):
    """The ``details`` of a ``mcp_authorization_required`` refusal or Turn failure."""

    registrations: list[McpAuthorizationRequiredRegistration]


class McpAuthorizationRequirement(TypedDict):
    """What one referenced registration needs before the End User's next Turn."""

    serverId: str
    registrationStatus: Literal["enabled", "disabled", "unavailable"]
    authorizationMode: McpAuthorizationMode | None
    owner: Literal["organization", "end_user"] | None
    authorizationStatus: Literal[
        "usable", "missing", "invalid", "revoked", "insufficient_scope", "catalog_unavailable"
    ] | None
    #: ``end_user`` when the End User's own authorization makes it ready,
    #: ``organization`` when it needs Organization authority; None when ready.
    satisfiedBy: Literal["organization", "end_user"] | None


class McpAuthorizationRequirements(TypedDict):
    #: True exactly when Turn admission would refuse no new Turn for MCP.
    ready: bool
    registrations: list[McpAuthorizationRequirement]


class McpOAuthPendingConfirmation(TypedDict):
    """A consent whose tokens wait for your confirmation."""

    status: Literal["pending_confirmation"]
    serverId: str
    #: Confirm it for the End User signed in to your application.
    confirmation: str


class McpOAuthFailure(TypedDict):
    """A consent the End User declined, or whose exchange failed."""

    status: Literal["failed"]
    serverId: str
    #: For example ``access_denied``, ``token_rejected`` or ``registration_changed``.
    reason: str


#: What the service added to your return URL after the End User's consent.
McpOAuthReturn = McpOAuthPendingConfirmation | McpOAuthFailure


def _text(value: object, label: str) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{label} must be text")
    if not value:
        raise ValueError(f"{label} must not be empty")
    return value


def _server_path(server_id: object, label: str) -> str:
    return f"/mcp/servers/{segment(_text(server_id, f'{label} server_id'))}"


def _version(value: object, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"{label} expected_server_version must be an integer")
    if value < 1:
        raise ValueError(f"{label} expected_server_version must be positive")
    return value


def _oauth_client(value: object, label: str) -> dict[str, str]:
    if not isinstance(value, Mapping):
        raise TypeError(f"{label} oauth_client must be a mapping of clientId and clientSecret")
    unknown = set(value) - {"clientId", "clientSecret"}
    if unknown:
        raise ValueError(f"{label} oauth_client.{sorted(unknown)[0]} is not supported")
    return {
        "clientId": _text(value.get("clientId"), f"{label} oauth_client.clientId"),
        "clientSecret": _text(value.get("clientSecret"), f"{label} oauth_client.clientSecret"),
    }


def _registration_body(
    label: str,
    *,
    display_name: Omittable[str],
    endpoint_url: Omittable[str],
    authorization_mode: Omittable[McpAuthorizationMode],
    oauth_client: Omittable[McpOAuthClientInput | None],
) -> dict[str, Any]:
    body: dict[str, Any] = {}
    for field, value in (
        ("displayName", display_name),
        ("endpointUrl", endpoint_url),
        ("authorizationMode", authorization_mode),
    ):
        if value is not OMIT:
            body[field] = _text(value, f"{label} {field}")
    if oauth_client is None:
        body["oauthClient"] = None
    elif oauth_client is not OMIT:
        body["oauthClient"] = _oauth_client(oauth_client, label)
    return body


def _registration_receipt(result: HttpResult, missing: str) -> McpServerRegistration:
    data = result.data
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("serverId"), str)
        or not data["serverId"]
        or isinstance(data.get("serverVersion"), bool)
        or not isinstance(data.get("serverVersion"), int)
    ):
        raise OutcomeUnknownError(missing, request_id=result.request_id)
    return data  # type: ignore[return-value]


def _authorization_receipt(result: HttpResult, missing: str) -> Any:
    authorization = result.data.get("authorization") if isinstance(result.data, dict) else None
    if not isinstance(authorization, dict) or not isinstance(authorization.get("state"), str) or not authorization["state"]:
        raise OutcomeUnknownError(missing, request_id=result.request_id)
    return authorization


async def _start_oauth(http: HttpClient, path: str, return_url: str, request_id: str | None) -> McpOAuthStart:
    body = {"returnUrl": _text(return_url, "MCP OAuth start return_url")}
    return await http.post(f"{path}/authorization/oauth/start", body, request_id=request_id)  # type: ignore[no-any-return]


async def _confirm_oauth(http: HttpClient, path: str, confirmation: str, request_id: str | None, missing: str) -> Any:
    body = {"confirmation": _text(confirmation, "MCP OAuth confirmation")}
    return _authorization_receipt(
        await http.post_response(
            f"{path}/authorization/oauth/confirm", body, outcome_unknown=True, request_id=request_id
        ),
        missing,
    )


class McpServerRegistrations:
    """The Organization's MCP Server Registrations and its MCP Authorization of each.

    Also the return URL allowlist of the OAuth flows your Application Server
    starts. Each End User's own authorizations are under
    ``organization.user(user_id).mcp_authorizations``.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http

    async def list(self, *, request_id: str | None = None) -> builtins.list[McpServerRegistration]:
        response = await self._http.get("/mcp/servers", request_id=request_id)
        return response["servers"]  # type: ignore[no-any-return]

    async def get(self, server_id: str, *, request_id: str | None = None) -> McpServerRegistration:
        return await self._http.get(_server_path(server_id, "MCP server read"), request_id=request_id)  # type: ignore[no-any-return]

    async def create(
        self,
        *,
        display_name: str,
        endpoint_url: str,
        authorization_mode: McpAuthorizationMode,
        oauth_client: Omittable[McpOAuthClientInput] = OMIT,
        request_id: str | None = None,
    ) -> McpServerRegistration:
        """Register a Remote MCP Server, enabled.

        Mode ``none`` is usable at once and its catalog is discovered now;
        other modes become usable when their authorization is set. A lost
        answer is not repeated: list the registrations and look for the
        display name, unique in the Organization, before creating it again.
        """
        label = "MCP server creation"
        if oauth_client is None:
            raise TypeError(f"{label} oauth_client must be a mapping")
        body = _registration_body(
            label,
            display_name=display_name,
            endpoint_url=endpoint_url,
            authorization_mode=authorization_mode,
            oauth_client=oauth_client,
        )
        return _registration_receipt(
            await self._http.post_response("/mcp/servers", body, outcome_unknown=True, request_id=request_id),
            "MCP server creation returned no usable registration; list the registrations before creating it again",
        )

    async def update(
        self,
        server_id: str,
        *,
        expected_server_version: int,
        display_name: Omittable[str] = OMIT,
        endpoint_url: Omittable[str] = OMIT,
        authorization_mode: Omittable[McpAuthorizationMode] = OMIT,
        oauth_client: Omittable[McpOAuthClientInput | None] = OMIT,
        request_id: str | None = None,
    ) -> McpServerRegistration:
        """Change the display name, endpoint, mode or OAuth client at ``expected_server_version``.

        Changing the endpoint, the mode or the OAuth client's ``clientId``
        invalidates every MCP Authorization of the registration;
        ``oauth_client=None`` removes the client. A lost answer is not
        repeated: read the registration before changing it again.
        """
        label = "MCP server update"
        path = _server_path(server_id, label)
        body = _registration_body(
            label,
            display_name=display_name,
            endpoint_url=endpoint_url,
            authorization_mode=authorization_mode,
            oauth_client=oauth_client,
        )
        if not body:
            raise ValueError(f"{label} requires at least one field")
        return _registration_receipt(
            await self._http.patch_response(
                path,
                {"expectedServerVersion": _version(expected_server_version, label), **body},
                outcome_unknown=True,
                request_id=request_id,
            ),
            "MCP server update returned no usable registration; read it before changing it again",
        )

    async def enable(
        self, server_id: str, *, expected_server_version: int | None = None, request_id: str | None = None
    ) -> McpServerRegistration:
        """Let Template saves, Sessions and Turns use the registration again."""
        return await self._set_status(server_id, "enable", expected_server_version, request_id)

    async def disable(
        self, server_id: str, *, expected_server_version: int | None = None, request_id: str | None = None
    ) -> McpServerRegistration:
        """An emergency stop: Template saves, Session creation and Turns that reference the registration are refused."""
        return await self._set_status(server_id, "disable", expected_server_version, request_id)

    async def _set_status(
        self,
        server_id: str,
        change: Literal["enable", "disable"],
        expected_server_version: int | None,
        request_id: str | None,
    ) -> McpServerRegistration:
        label = "MCP server enabling" if change == "enable" else "MCP server disabling"
        path = _server_path(server_id, label)
        body = (
            {}
            if expected_server_version is None
            else {"expectedServerVersion": _version(expected_server_version, label)}
        )
        return _registration_receipt(
            await self._http.post_response(f"{path}/{change}", body, outcome_unknown=True, request_id=request_id),
            f"{label} returned no usable registration; read it before changing it again",
        )

    async def delete(self, server_id: str, *, request_id: str | None = None) -> None:
        """Delete a registration no unarchived Template references, with its MCP Authorizations.

        While one does, ``mcp_server_delete_blocked`` (409) lists them in
        ``details["templates"]``. A lost answer is not repeated: a read that
        answers ``resource_not_found`` shows it was deleted.
        """
        path = _server_path(server_id, "MCP server deletion")
        await self._http.delete_response(path, outcome_unknown=True, request_id=request_id)

    async def refresh_catalog(self, server_id: str, *, request_id: str | None = None) -> McpServerRegistration:
        """Discover the catalog of the Organization's MCP Authorization again.

        A failed discovery is refused with ``mcp_catalog_discovery_failed``
        (502) and keeps the catalog read before. Safe to repeat; not retried
        automatically.
        """
        path = _server_path(server_id, "MCP catalog refresh")
        return await self._http.post(f"{path}/refresh-catalog", {}, request_id=request_id)  # type: ignore[no-any-return]

    async def set_authorization(
        self,
        server_id: str,
        *,
        token: Omittable[str] = OMIT,
        client_id: Omittable[str] = OMIT,
        client_secret: Omittable[str] = OMIT,
        request_id: str | None = None,
    ) -> OrganizationMcpAuthorization:
        """Set or replace the Organization's static ``token``, or its OAuth ``client_id`` and ``client_secret``.

        The catalog is discovered with them before they are saved: a credential
        the server refuses is refused with ``mcp_credential_rejected`` (400,
        with ``details["reason"]``) and the one in use stays. Retried
        automatically and safe to repeat.
        """
        label = "MCP Authorization change"
        path = _server_path(server_id, label)
        if token is not OMIT:
            if client_id is not OMIT or client_secret is not OMIT:
                raise ValueError(f"{label} takes a token, or a client_id and client_secret, not both")
            body: dict[str, str] = {"token": _text(token, f"{label} token")}
        elif client_id is OMIT and client_secret is OMIT:
            raise ValueError(f"{label} requires a token, or a client_id and client_secret")
        else:
            body = {
                "clientId": _text(client_id, f"{label} client_id"),
                "clientSecret": _text(client_secret, f"{label} client_secret"),
            }
        return _authorization_receipt(  # type: ignore[no-any-return]
            await self._http.response(
                f"{path}/authorization",
                method="PUT",
                body=body,
                retry="safe",
                outcome_unknown=True,
                request_id=request_id,
            ),
            "MCP Authorization change returned no usable authorization; set it again",
        )

    async def revoke_authorization(self, server_id: str, *, request_id: str | None = None) -> None:
        """Revoke the Organization's credential, also when there is none. Retried automatically."""
        path = _server_path(server_id, "MCP Authorization revocation")
        await self._http.response(
            f"{path}/authorization", method="DELETE", retry="safe", outcome_unknown=True, request_id=request_id
        )

    async def start_oauth(
        self, server_id: str, *, return_url: str, request_id: str | None = None
    ) -> McpOAuthStart:
        """Start authorizing the Organization's shared account in mode ``organization_oauth``.

        Send the browser to ``authorizationUrl``; it returns to ``return_url``
        for :meth:`confirm_oauth`. Not retried automatically; an unused start
        lapses, so start again after a failure.
        """
        return await _start_oauth(self._http, _server_path(server_id, "MCP OAuth start"), return_url, request_id)

    async def confirm_oauth(
        self, server_id: str, *, confirmation: str, request_id: str | None = None
    ) -> OrganizationMcpAuthorization:
        """Confirm the value the browser returned with.

        Call it once you have verified that the person who consented may
        authorize the Organization's shared account. Any submission uses the
        value up, so a lost answer is not repeated: read the registration's
        ``authorization``, and start again if it is not usable.
        """
        return await _confirm_oauth(  # type: ignore[no-any-return]
            self._http,
            _server_path(server_id, "MCP OAuth confirmation"),
            confirmation,
            request_id,
            "MCP OAuth confirmation returned no usable authorization; read the registration before starting again",
        )

    async def get_oauth_return_urls(self, *, request_id: str | None = None) -> builtins.list[str]:
        """The pages browsers may return to after consent."""
        response = await self._http.get("/mcp/oauth/return-urls", request_id=request_id)
        return response["returnUrls"]  # type: ignore[no-any-return]

    async def set_oauth_return_urls(
        self, return_urls: Sequence[str], *, request_id: str | None = None
    ) -> builtins.list[str]:
        """Replace the allowlist: up to 20 absolute ``https`` URLs without credentials, query or fragment.

        ``http`` is accepted only on ``localhost``, ``127.0.0.1`` or ``[::1]``.
        Retried automatically and safe to repeat.
        """
        if isinstance(return_urls, str) or not isinstance(return_urls, Sequence):
            raise TypeError("The return URL allowlist must be a sequence of URLs")
        urls = builtins.list(return_urls)
        if not all(isinstance(url, str) for url in urls):
            raise TypeError("The return URL allowlist must be a sequence of URLs")
        result = await self._http.response(
            "/mcp/oauth/return-urls",
            method="PUT",
            body={"returnUrls": urls},
            retry="safe",
            outcome_unknown=True,
            request_id=request_id,
        )
        allowlist = result.data.get("returnUrls") if isinstance(result.data, dict) else None
        if not isinstance(allowlist, builtins.list):
            raise OutcomeUnknownError(
                "Return URL allowlist replacement returned no usable allowlist; read it before replacing it again",
                request_id=result.request_id,
            )
        return allowlist


class UserMcpAuthorizations:
    """One End User's MCP Authorizations in modes ``end_user_static_token`` and ``end_user_oauth``.

    Also what the End User's next Turn needs. Only an Organization API Key
    sets them.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http

    async def set_token(self, server_id: str, token: str, *, request_id: str | None = None) -> EndUserMcpAuthorization:
        """Set or replace the End User's static token; their catalog is discovered with it.

        A failed discovery leaves it usable without a catalog, and
        ``catalogFailure`` says why. Retried automatically and safe to repeat.
        """
        path = _server_path(server_id, "End User MCP token change")
        body = {"token": _text(token, "End User MCP token change token")}
        return _authorization_receipt(  # type: ignore[no-any-return]
            await self._http.response(
                f"{path}/authorization",
                method="PUT",
                body=body,
                retry="safe",
                outcome_unknown=True,
                request_id=request_id,
            ),
            "End User MCP token change returned no usable authorization; set it again",
        )

    async def revoke(self, server_id: str, *, request_id: str | None = None) -> None:
        """Revoke the End User's authorization, also when there is none. Retried automatically."""
        path = _server_path(server_id, "End User MCP Authorization revocation")
        await self._http.response(
            f"{path}/authorization", method="DELETE", retry="safe", outcome_unknown=True, request_id=request_id
        )

    async def refresh_catalog(self, server_id: str, *, request_id: str | None = None) -> EndUserMcpAuthorization:
        """Discover the End User's catalog again with their credential.

        A failed discovery is refused with ``mcp_catalog_discovery_failed``
        (502). Safe to repeat; not retried automatically.
        """
        path = _server_path(server_id, "End User MCP catalog refresh")
        response = await self._http.post(f"{path}/authorization/refresh-catalog", {}, request_id=request_id)
        return response["authorization"]  # type: ignore[no-any-return]

    async def start_oauth(
        self, server_id: str, *, return_url: str, request_id: str | None = None
    ) -> McpOAuthStart:
        """Start the End User's OAuth authorization in mode ``end_user_oauth``.

        Show them ``authorizationUrl``; after consent their browser returns to
        ``return_url``, which :func:`read_mcp_oauth_return` reads. Not retried
        automatically; an unused start lapses, so start again after a failure.
        """
        return await _start_oauth(self._http, _server_path(server_id, "MCP OAuth start"), return_url, request_id)

    async def confirm_oauth(
        self, server_id: str, *, confirmation: str, request_id: str | None = None
    ) -> EndUserMcpAuthorization:
        """Confirm the value the browser returned with.

        Call it on the handle of the End User signed in to your application,
        never one named by the return URL. Any submission uses the value up,
        so a lost answer is not repeated: read the requirements, and start
        again if the authorization is not usable.
        """
        return await _confirm_oauth(  # type: ignore[no-any-return]
            self._http,
            _server_path(server_id, "MCP OAuth confirmation"),
            confirmation,
            request_id,
            "MCP OAuth confirmation returned no usable authorization; read the requirements before starting again",
        )

    async def requirements_for_template(
        self, template_id: str, *, request_id: str | None = None
    ) -> McpAuthorizationRequirements:
        """What the first Turn of a Session this End User creates from the Template now would need."""
        template_id = require_template_id(template_id, "MCP authorization requirements")
        return await self._http.get(  # type: ignore[no-any-return]
            f"/agent-templates/{segment(template_id)}/mcp-authorization-requirements", request_id=request_id
        )

    async def requirements_for_session(
        self, session_id: str, *, request_id: str | None = None
    ) -> McpAuthorizationRequirements:
        """What the Session's next Turn would need, for the references the Session fixed."""
        session_id = _text(session_id, "MCP authorization requirements session_id")
        return await self._http.get(  # type: ignore[no-any-return]
            f"/sessions/{segment(session_id)}/mcp-authorization-requirements", request_id=request_id
        )


_RETURN_FIELDS = ("mcpOAuth", "serverId", "confirmation", "reason")


def _return_values(query: object) -> dict[str, builtins.list[object]]:
    if isinstance(query, str):
        # A whole URL or request target keeps its query after "?"; otherwise it is the query.
        text = urlsplit(query).query if "?" in query else query.split("#", 1)[0]
        parsed = parse_qs(text, keep_blank_values=True)
        return {field: builtins.list(parsed.get(field, [])) for field in _RETURN_FIELDS}
    getlist = getattr(query, "getlist", None)
    if callable(getlist):
        # Multi-value mappings such as Starlette's QueryParams.
        return {field: builtins.list(getlist(field)) for field in _RETURN_FIELDS}
    if isinstance(query, Mapping):
        values: dict[str, builtins.list[object]] = {}
        for field in _RETURN_FIELDS:
            value = query.get(field)
            if value is None:
                values[field] = []
            elif isinstance(value, (builtins.list, tuple)):
                values[field] = builtins.list(value)
            else:
                values[field] = [value]
        return values
    raise TypeError("The return URL query must be a URL, a query string or a mapping of parameters")


def read_mcp_oauth_return(query: str | Mapping[str, Any]) -> McpOAuthReturn | None:
    """Read what the service added to your return URL after an OAuth consent you started.

    Returns ``{"status": "pending_confirmation", "serverId", "confirmation"}``
    to pass to ``confirm_oauth``, ``{"status": "failed", "serverId",
    "reason"}``, or None when the query is not such a return, for example a
    page opened directly. Accepts the whole URL, a request target, the query
    string, or a mapping of parameters such as a framework's parsed query.
    Each field must appear exactly once.

    The query never says who consented: confirm for the End User signed in
    to your application.
    """
    values = _return_values(query)

    def one(field: str) -> str | None:
        found = values[field]
        return found[0] if len(found) == 1 and isinstance(found[0], str) and found[0] else None

    status = one("mcpOAuth")
    server_id = one("serverId")
    if server_id is None:
        return None
    if status == "pending_confirmation" and not values["reason"]:
        confirmation = one("confirmation")
        return (
            {"status": "pending_confirmation", "serverId": server_id, "confirmation": confirmation}
            if confirmation
            else None
        )
    if status == "failed" and not values["confirmation"]:
        reason = one("reason")
        return {"status": "failed", "serverId": server_id, "reason": reason} if reason else None
    return None
