"""An End User's Skill Allowlist (``skill-allowlist.test.mjs`` in the TypeScript SDK)."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from support import ORGANIZATION_API_KEY, Call, Service, error_response, json_response, serve
from tidblink_server import (
    ConflictError,
    OutcomeUnknownError,
    SkillAllowlist,
    TiDBLinkApiError,
    TiDBLinkConnectionError,
)

entry = {
    "skillId": "skill_1",
    "name": "Refunds",
    "addedAt": "2026-12-01T00:00:00.000Z",
    "addedBy": {"kind": "organization_api_key", "organizationApiKeyId": "key_1"},
}
from_console = {
    "skillId": "skill_2",
    "name": "Diagnostics",
    "addedAt": "2026-12-02T00:00:00.000Z",
    "addedBy": {"kind": "console"},
}


def described(calls: list[Call]) -> list[str]:
    return [f"{call.method} {call.path.removeprefix('/api/v1/org/users/user_1')}" for call in calls]


def answer(request: httpx.Request) -> httpx.Response:
    if request.method == "GET":
        return json_response({"skills": [entry, from_console]})
    if request.method == "PUT":
        return json_response({"skill": entry})
    return httpx.Response(204)


async def test_an_end_users_skill_allowlist_is_listed_added_to_and_removed_from_under_its_owner() -> None:
    organization, service = serve(lambda request, service: answer(request))
    async with organization:
        owner = organization.user("user_1")
        assert isinstance(owner.skill_allowlist, SkillAllowlist)
        assert owner.skill_allowlist is owner.skill_allowlist
        allowlist = owner.skill_allowlist

        assert await allowlist.list() == [entry, from_console]
        assert await allowlist.add("skill_1", request_id="allow-1") == entry
        # Adding again returns the existing entry; the SDK sends the same request.
        assert await allowlist.add("skill_1") == entry
        assert await allowlist.remove("skill_1") is None
        assert await allowlist.remove("skill/2") is None

    assert described(service.calls) == [
        "GET /skill-allowlist",
        "PUT /skill-allowlist/skill_1",
        "PUT /skill-allowlist/skill_1",
        "DELETE /skill-allowlist/skill_1",
        "DELETE /skill-allowlist/skill%2F2",
    ]
    for call in service.calls:
        assert call.headers["authorization"] == f"Bearer {ORGANIZATION_API_KEY}"
        assert call.body == b""
        assert "idempotency-key" not in call.headers
    assert service.calls[1].headers["x-request-id"] == "allow-1"


@pytest.mark.parametrize("operation", ["add", "remove"])
async def test_adding_and_removing_are_retried_with_one_request_identity_and_an_unconfirmed_change_is_uncertain(
    operation: str,
) -> None:
    def flaky(request: httpx.Request, service: Service) -> httpx.Response:
        if len(service.calls) == 1:
            raise httpx.ConnectError("socket closed")
        if len(service.calls) == 2:
            return error_response(503, "service_unavailable")
        return answer(request)

    organization, service = serve(flaky)
    async with organization:
        await getattr(organization.user("user_1").skill_allowlist, operation)("skill_1")
    assert len(service.calls) == 3
    assert len({call.headers["x-request-id"] for call in service.calls}) == 1

    organization, service = serve(lambda request, service: error_response(503, "service_unavailable"))
    async with organization:
        with pytest.raises(OutcomeUnknownError) as raised:
            await getattr(organization.user("user_1").skill_allowlist, operation)("skill_1")
    assert isinstance(raised.value.__cause__, TiDBLinkApiError)
    assert raised.value.__cause__.status == 503
    assert len(service.calls) == 3


async def test_reading_an_unreachable_allowlist_is_a_connection_error() -> None:
    def unreachable(request: httpx.Request, service: Service) -> httpx.Response:
        raise httpx.ConnectError("socket closed")

    organization, service = serve(unreachable)
    async with organization:
        with pytest.raises(TiDBLinkConnectionError):
            await organization.user("user_1").skill_allowlist.list()
    assert len(service.calls) == 3


@pytest.mark.parametrize(
    ("status", "code", "error_class"),
    [
        (404, "skill_allowlist_skill_not_found", TiDBLinkApiError),
        (409, "skill_allowlist_skill_not_organization", ConflictError),
        (404, "resource_not_found", TiDBLinkApiError),
        (403, "auth_kind_forbidden", TiDBLinkApiError),
    ],
)
async def test_skill_allowlist_refusals_keep_the_services_codes_and_are_not_retried(
    status: int, code: str, error_class: type[TiDBLinkApiError]
) -> None:
    organization, service = serve(
        lambda request, service: error_response(status, code, details={"skillId": "skill_1"})
    )
    async with organization:
        allowlist = organization.user("user_1").skill_allowlist
        with pytest.raises(error_class) as raised:
            await allowlist.add("skill_1")
        assert raised.value.status == status
        assert raised.value.code == code
        assert raised.value.details == {"skillId": "skill_1"}
        assert len(service.calls) == 1
        if code == "resource_not_found":
            for read in (allowlist.list(), allowlist.remove("skill_1")):
                with pytest.raises(TiDBLinkApiError, match="Refused"):
                    await read


async def test_skill_ids_and_options_are_checked_before_any_request_and_an_unusable_entry_is_uncertain() -> None:
    organization, service = serve(lambda request, service: json_response({}))
    async with organization:
        allowlist: Any = organization.user("user_1").skill_allowlist
        for operation in ("add", "remove"):
            with pytest.raises(ValueError):
                await getattr(allowlist, operation)("")
            for skill_id in (None, 1, ["skill_1"]):
                with pytest.raises(TypeError):
                    await getattr(allowlist, operation)(skill_id)
        with pytest.raises(TypeError):
            await allowlist.list(limit=1)
        with pytest.raises(TypeError):
            await allowlist.add("skill_1", idempotency_key="k")
        with pytest.raises(ValueError):
            await allowlist.remove("skill_1", request_id="bad id")
        assert service.calls == []

        with pytest.raises(OutcomeUnknownError):
            await allowlist.add("skill_1")
        assert len(service.calls) == 1
