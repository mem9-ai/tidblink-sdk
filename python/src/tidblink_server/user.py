"""Resources of one selected End User (``user.ts`` in the TypeScript SDK)."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, TypedDict

from ._http import HttpClient, pagination_query, query_string, template_filter
from ._types import OMIT, Omittable
from .client_tools import ClientToolDeclaration
from .end_user_variables import UserVariables
from .files import UserFiles
from .history import BillingTag
from .mcp import UserMcpAuthorizations
from .realtime import RealtimeModelCatalog
from .session import Session, SessionSandboxSelection, Thinking, create_session
from .skill_allowlist import SkillAllowlist


class AgentTemplate(TypedDict):
    agentTemplateId: str
    displayName: str
    description: str
    contentDigest: str


class AgentTemplatePage(TypedDict):
    templates: list[AgentTemplate]
    hasMore: bool
    nextCursor: str | None


class AgentModel(TypedDict):
    model: str
    label: str
    #: ``available`` for every listed model.
    availability: Literal["available", "provider_unconfigured"]
    #: Whether a Session can turn ``thinking`` on and off: true only for ``switchable``.
    supportsThinking: bool
    #: How the model thinks. ``switchable``: off unless the Session turns it on. ``always``: on in
    #: every Session and cannot be turned off. ``none``: the model does not think.
    thinking: Literal["switchable", "always", "none"]


class AgentModelCatalog(TypedDict):
    #: The model a Session gets when ``create_session`` names none.
    defaultModel: str
    #: The models this deployment serves.
    models: list[AgentModel]
    #: The same as ``defaultModel``.
    organizationDefaultModel: str
    #: The same as ``defaultModel``.
    effectiveDefaultModel: str
    #: The same as ``effectiveAllowedModels``.
    organizationAllowedModels: list[str]
    #: The models a Session can select: every model in ``models``, sorted by name.
    effectiveAllowedModels: list[str]


@dataclass(frozen=True)
class SessionPage:
    """A page of Sessions; ``sessions`` holds :class:`Session` handles with their records."""

    sessions: list[Session]
    has_more: bool
    next_cursor: str | None


class EndUserClient:
    """Ordinary End User resources under the Organization API Key's authority.

    Selecting a User sends no request.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http
        self._files = UserFiles(http)
        self._variables = UserVariables(http)
        self._skill_allowlist = SkillAllowlist(http)
        self._mcp_authorizations = UserMcpAuthorizations(http)

    @property
    def user_id(self) -> str:
        assert self._http.user_id is not None
        return self._http.user_id

    @property
    def files(self) -> UserFiles:
        return self._files

    @property
    def variables(self) -> UserVariables:
        """The End User's values of the Organization's End User Variables."""
        return self._variables

    @property
    def skill_allowlist(self) -> SkillAllowlist:
        """The Organization Skills this End User may use where a Template restricts them."""
        return self._skill_allowlist

    @property
    def mcp_authorizations(self) -> UserMcpAuthorizations:
        """This End User's own MCP Authorizations in End User-owned modes, and what their next Turn needs."""
        return self._mcp_authorizations

    async def create_session(
        self,
        *,
        template_id: str,
        idempotency_key: str,
        model: Omittable[str] = OMIT,
        thinking: Omittable[Thinking] = OMIT,
        realtime_model: Omittable[str] = OMIT,
        realtime_voice: Omittable[str] = OMIT,
        billing_tag: Omittable[BillingTag | None] = OMIT,
        tools: Omittable[Sequence[ClientToolDeclaration]] = OMIT,
        additional_instructions: Omittable[str | None] = OMIT,
        sandbox: Omittable[SessionSandboxSelection] = OMIT,
        acknowledge_session_recall: Omittable[bool] = OMIT,
        request_id: str | None = None,
    ) -> Session:
        """Create a Session from an explicit Template.

        The Session freezes the Template recipe, digest and these creation
        options. The same ``idempotency_key`` and input recover the original
        Session; every option takes part in that identity.

        ``thinking`` is only for a model whose ``thinking`` in :meth:`list_models` is ``switchable``, where
        omitted is off. A model that always thinks refuses ``off``, and one that does not think refuses
        ``on``, with ``thinking_unsupported``.
        """
        return await create_session(
            self._http,
            template_id=template_id,
            idempotency_key=idempotency_key,
            model=model,
            thinking=thinking,
            realtime_model=realtime_model,
            realtime_voice=realtime_voice,
            billing_tag=billing_tag,
            tools=tools,
            additional_instructions=additional_instructions,
            sandbox=sandbox,
            acknowledge_session_recall=acknowledge_session_recall,
            request_id=request_id,
        )

    async def list_agent_templates(
        self, *, limit: int | None = None, cursor: str | None = None, request_id: str | None = None
    ) -> AgentTemplatePage:
        return await self._http.get(f"/agent-templates{pagination_query(limit, cursor)}", request_id=request_id)

    async def list_models(self, *, request_id: str | None = None) -> AgentModelCatalog:
        return await self._http.get("/agent-models", request_id=request_id)

    async def list_realtime_models(self, *, request_id: str | None = None) -> RealtimeModelCatalog:
        return await self._http.get("/realtime-models", request_id=request_id)

    async def list_sessions(
        self,
        *,
        limit: int | None = None,
        cursor: str | None = None,
        template_id: str | None = None,
        request_id: str | None = None,
    ) -> SessionPage:
        """List Sessions; ``template_id`` keeps only Sessions currently on that Template."""
        pagination_query(limit, cursor)
        query = query_string({"limit": limit, "cursor": cursor, **template_filter(template_id)})
        response = await self._http.get(f"/sessions{query}", request_id=request_id)
        return SessionPage(
            sessions=[Session(self._http, record["sessionId"], record) for record in response["sessions"]],
            has_more=response["hasMore"],
            next_cursor=response["nextCursor"],
        )

    def session(self, id: str) -> Session:
        """A handle to a Session, without a request."""
        return Session(self._http, id)

    async def get_session(self, id: str, *, request_id: str | None = None) -> Session:
        return await self.session(id).refresh(request_id=request_id)
