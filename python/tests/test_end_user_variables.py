"""Ported from typescript/test/end-user-variables.test.mjs."""

from __future__ import annotations

from typing import Any
from urllib.parse import unquote

import httpx
import pytest

from core_support import KEY, disconnect
from support import Call, Service, error_response, json_response, serve
from tidblink_server import (
    ConflictError,
    EndUserVariables,
    OutcomeUnknownError,
    TiDBLinkApiError,
    UserVariables,
)

NICKNAME = "昵称"
ENCODED = "%E6%98%B5%E7%A7%B0"
VARIABLE = {
    "name": NICKNAME,
    "description": "What the lamp calls the child",
    "maxLength": 128,
    "defaultValue": "小朋友",
    "templates": [{"id": "agtpl_1", "displayName": "Lamp"}],
    "etag": '"cvc1.' + "a" * 43 + '"',
    "createdAt": "2026-12-10T00:00:00.000Z",
    "updatedAt": "2026-12-10T00:00:00.000Z",
}
RENAMED = {**VARIABLE, "name": "nickname", "etag": '"cvc1.' + "b" * 43 + '"'}
VALUES = "/users/user_1/variables"


def value(name: str, current: str | None, revision: int) -> dict[str, Any]:
    return {"name": name, "value": current, "revision": revision}


def org_path(call: Call) -> str:
    """The request path and query below the Organization API, still percent-encoded."""
    return call.path.removeprefix("/api/v1/org")


def described(calls: list[Call]) -> list[str]:
    return [f"{call.method} {org_path(call)}" for call in calls]


def answers(*items):
    """Answer requests in order."""
    queue = list(items)

    def handler(request, service):
        item = queue.pop(0)
        return item() if callable(item) else item

    return handler


async def test_end_user_variables_are_listed_created_read_updated_and_deleted_with_their_etag() -> None:
    def handler(request: httpx.Request, service: Service) -> httpx.Response:
        path = org_path(service.calls[-1])
        if request.method == "GET" and path == "/end-user-variables":
            return json_response({"variables": [VARIABLE]})
        if request.method == "POST":
            return json_response(
                {"variable": VARIABLE},
                201,
                {"etag": VARIABLE["etag"], "location": f"/api/v1/org/end-user-variables/{ENCODED}"},
            )
        if request.method == "PATCH":
            return json_response({"variable": RENAMED}, 200, {"etag": RENAMED["etag"]})
        if request.method == "DELETE":
            return httpx.Response(204)
        return json_response({"variable": VARIABLE}, 200, {"etag": VARIABLE["etag"]})

    organization, service = serve(handler)
    async with organization:
        variables = organization.end_user_variables
        assert isinstance(variables, EndUserVariables)
        assert organization.end_user_variables is variables

        assert await variables.list() == [VARIABLE]
        created = await variables.create(name=NICKNAME, description=VARIABLE["description"], default_value="小朋友")
        assert created == VARIABLE
        await variables.create(name="memory", max_length=8192, request_id="create_memory")
        assert await variables.get(NICKNAME) == VARIABLE
        assert await variables.update(NICKNAME, if_match=VARIABLE["etag"], new_name="nickname") == RENAMED
        await variables.update(
            "nickname", if_match=RENAMED["etag"], description="", max_length=512, default_value=""
        )
        assert await variables.delete("nickname", if_match=RENAMED["etag"]) is None

    calls = service.calls
    assert described(calls) == [
        "GET /end-user-variables",
        "POST /end-user-variables",
        "POST /end-user-variables",
        f"GET /end-user-variables/{ENCODED}",
        f"PATCH /end-user-variables/{ENCODED}",
        "PATCH /end-user-variables/nickname",
        "DELETE /end-user-variables/nickname",
    ]
    assert calls[1].json() == {"name": NICKNAME, "description": VARIABLE["description"], "defaultValue": "小朋友"}
    assert calls[2].json() == {"name": "memory", "maxLength": 8192}
    assert calls[2].headers["x-request-id"] == "create_memory"
    assert "if-match" not in calls[1].headers
    assert calls[4].json() == {"name": "nickname"}
    assert calls[4].headers["if-match"] == VARIABLE["etag"]
    assert calls[5].json() == {"description": "", "maxLength": 512, "defaultValue": ""}
    assert calls[6].headers["if-match"] == RENAMED["etag"]
    assert calls[6].body == b""
    assert all(call.headers["authorization"] == f"Bearer {KEY}" for call in calls)


async def test_end_user_variable_mutations_are_not_repeated_after_a_lost_answer() -> None:
    organization, service = serve(disconnect)
    async with organization:
        variables = organization.end_user_variables
        for mutation in [
            lambda: variables.create(name=NICKNAME),
            lambda: variables.update(NICKNAME, if_match=VARIABLE["etag"], max_length=512),
            lambda: variables.delete(NICKNAME, if_match=VARIABLE["etag"]),
        ]:
            with pytest.raises(OutcomeUnknownError):
                await mutation()
    assert [call.method for call in service.calls] == ["POST", "PATCH", "DELETE"]


async def test_an_unusable_definition_receipt_is_an_uncertain_outcome() -> None:
    organization, _ = serve(
        answers(
            json_response({"variable": None}, 201, {"x-request-id": "create_receipt"}),
            json_response({"variable": {**VARIABLE, "etag": None}}),
        )
    )
    async with organization:
        with pytest.raises(OutcomeUnknownError) as caught:
            await organization.end_user_variables.create(name=NICKNAME)
        assert caught.value.request_id == "create_receipt"
        with pytest.raises(OutcomeUnknownError):
            await organization.end_user_variables.update(NICKNAME, if_match='"e"', new_name="n")


async def test_definition_refusals_keep_the_services_code_and_details() -> None:
    templates = [{"id": "agtpl_1", "displayName": "Lamp"}]
    refusals: list[tuple[int, str, Any, type[Exception]]] = [
        (409, "end_user_variable_name_conflict", None, ConflictError),
        (400, "end_user_variable_default_too_long", {"maxLength": 128, "length": 200}, TiDBLinkApiError),
        (409, "end_user_variable_values_too_long", {"count": 2}, ConflictError),
        (
            409,
            "end_user_variable_templates_too_large",
            {"limitBytes": 16384, "templates": [{**templates[0], "worstCaseBytes": 17000}]},
            ConflictError,
        ),
        (409, "end_user_variable_delete_blocked", {"templates": templates}, ConflictError),
        (412, "precondition_failed", None, ConflictError),
        (404, "end_user_variable_not_found", {"names": [NICKNAME]}, TiDBLinkApiError),
    ]
    organization, service = serve(
        answers(
            *[
                error_response(status, code, **({} if details is None else {"details": details}))
                for status, code, details, _ in refusals
            ]
        )
    )
    async with organization:
        variables = organization.end_user_variables
        operations = [
            lambda: variables.create(name=NICKNAME),
            lambda: variables.create(name=NICKNAME, default_value="x" * 200),
            lambda: variables.update(NICKNAME, if_match=VARIABLE["etag"], max_length=128),
            lambda: variables.update(NICKNAME, if_match=VARIABLE["etag"], max_length=8192),
            lambda: variables.delete(NICKNAME, if_match=VARIABLE["etag"]),
            lambda: variables.delete(NICKNAME, if_match='"stale"'),
            lambda: variables.get("missing"),
        ]
        for operation, (status, code, details, error_class) in zip(operations, refusals, strict=True):
            with pytest.raises(error_class) as caught:
                await operation()
            assert isinstance(caught.value, TiDBLinkApiError)
            assert caught.value.status == status
            assert caught.value.code == code
            assert caught.value.details == details
    # A refusal is final, so nothing is repeated.
    assert len(service.calls) == len(operations)


INVALID_NAMES: list[tuple[Any, type[Exception]]] = [
    ("", ValueError),
    ("a b", ValueError),
    ("a/b", ValueError),
    ("..", ValueError),
    ("名字.", ValueError),
    ("{{user:x}}", ValueError),
    ("x" * 65, ValueError),
    (1, TypeError),
    (None, TypeError),
]


async def test_names_and_definition_inputs_are_checked_before_any_request() -> None:
    organization, service = serve(lambda request, service: json_response({"variable": VARIABLE}))
    variables: Any = organization.end_user_variables
    async with organization:
        for name, expected in INVALID_NAMES:
            with pytest.raises(expected):
                await variables.get(name)
            with pytest.raises(expected):
                await variables.create(name=name)
            with pytest.raises(expected):
                await variables.update(name, if_match='"e"', description="")
            with pytest.raises(expected):
                await variables.update(NICKNAME, if_match='"e"', new_name=name)
            with pytest.raises(expected):
                await variables.delete(name, if_match='"e"')
        for arguments, expected in [
            ({"name": NICKNAME, "maxLength": 128}, TypeError),
            ({"name": NICKNAME, "max_length": "128"}, TypeError),
            ({"name": NICKNAME, "max_length": True}, TypeError),
            ({"name": NICKNAME, "description": None}, TypeError),
            ({"name": NICKNAME, "default_value": 1}, TypeError),
            ({"description": "no name"}, TypeError),
            ({"name": NICKNAME, "if_match": '"e"'}, TypeError),
        ]:
            with pytest.raises(expected):
                await variables.create(**arguments)
        for arguments, expected in [
            ({"if_match": '"e"'}, TypeError),
            ({"description": "x"}, TypeError),
            ({"description": "x", "if_match": ""}, ValueError),
            ({"description": "x", "if_match": None}, TypeError),
            ({"description": "x", "if_match": '"e"', "idempotency_key": "k"}, TypeError),
            ({"name": "nickname", "if_match": '"e"'}, TypeError),
        ]:
            with pytest.raises(expected):
                await variables.update(NICKNAME, **arguments)
        with pytest.raises(TypeError):
            await variables.delete(NICKNAME)
        with pytest.raises(ValueError):
            await variables.delete(NICKNAME, if_match="")
        assert service.calls == []

        # Names are letters and digits of any script, up to 64 code points,
        # compared in NFC, so the decomposed "e\u0301" is accepted, and sent as given.
        accepted = ["名", "a" * 64, "𠀀" * 64, "\u00e9", "e\u0301", "user_name-2", "١٢٣"]
        for name in accepted:
            await variables.get(name)
    assert [unquote(call.path.rsplit("/", 1)[-1]) for call in service.calls] == accepted


async def test_an_end_users_values_are_listed_set_unset_and_patched_under_that_end_user() -> None:
    def handler(request: httpx.Request, service: Service) -> httpx.Response:
        call = service.calls[-1]
        if request.method in ("GET", "PATCH"):
            return json_response({"variables": [value(NICKNAME, "小明", 4), value("memory", None, 1)]})
        if request.method == "PUT":
            return json_response({"variable": value(NICKNAME, call.json()["value"], 4)}, 200, {"etag": '"4"'})
        return json_response({"variable": value(NICKNAME, None, 5)}, 200, {"etag": '"5"'})

    organization, service = serve(handler)
    async with organization:
        user = organization.user("user_1")
        assert isinstance(user.variables, UserVariables)
        assert user.variables is user.variables
        values = user.variables

        assert await values.list() == [value(NICKNAME, "小明", 4), value("memory", None, 1)]
        assert await values.set(NICKNAME, "小明") == value(NICKNAME, "小明", 4)
        await values.set(NICKNAME, "", expected_revision=3, request_id="write_1")
        await values.set(NICKNAME, "小红", expected_revision=0)
        assert await values.unset(NICKNAME) == value(NICKNAME, None, 5)
        await values.unset(NICKNAME, expected_revision=4)
        assert await values.patch(set={NICKNAME: "小明", "memory": ""}, unset=["mood"]) == [
            value(NICKNAME, "小明", 4),
            value("memory", None, 1),
        ]
        await values.patch(unset=("memory",))

    calls = service.calls
    assert described(calls) == [
        f"GET {VALUES}",
        f"PUT {VALUES}/{ENCODED}",
        f"PUT {VALUES}/{ENCODED}",
        f"PUT {VALUES}/{ENCODED}",
        f"DELETE {VALUES}/{ENCODED}",
        f"DELETE {VALUES}/{ENCODED}",
        f"PATCH {VALUES}",
        f"PATCH {VALUES}",
    ]
    assert [call.headers.get("if-match") for call in calls] == [None, None, '"3"', '"0"', None, '"4"', None, None]
    assert calls[1].json() == {"value": "小明"}
    # An empty string is a value, not an unset.
    assert calls[2].json() == {"value": ""}
    assert calls[2].headers["x-request-id"] == "write_1"
    assert calls[4].body == b""
    assert calls[6].json() == {"set": {NICKNAME: "小明", "memory": ""}, "unset": ["mood"]}
    assert calls[7].json() == {"unset": ["memory"]}


async def test_value_writes_are_not_repeated_and_stale_revisions_and_long_values_keep_their_refusal() -> None:
    organization, service = serve(
        answers(
            disconnect,
            error_response(412, "precondition_failed"),
            error_response(
                400,
                "end_user_variable_value_too_long",
                details={"name": NICKNAME, "maxLength": 128, "length": 300},
            ),
            error_response(404, "end_user_variable_not_found", details={"names": ["mood"]}),
            error_response(404, "resource_not_found"),
            json_response({"variable": {"name": NICKNAME, "value": "x"}}),
            json_response({"variables": None}),
            error_response(503, "service_unavailable"),
        )
    )
    async with organization:
        values = organization.user("user_1").variables
        with pytest.raises(OutcomeUnknownError):
            await values.set(NICKNAME, "小明")
        with pytest.raises(ConflictError) as stale:
            await values.set(NICKNAME, "小明", expected_revision=2)
        assert stale.value.status == 412
        assert stale.value.code == "precondition_failed"
        with pytest.raises(TiDBLinkApiError) as too_long:
            await values.set(NICKNAME, "x" * 300)
        assert too_long.value.code == "end_user_variable_value_too_long"
        assert too_long.value.details == {"name": NICKNAME, "maxLength": 128, "length": 300}
        with pytest.raises(TiDBLinkApiError) as missing:
            await values.patch(unset=["mood"])
        assert missing.value.code == "end_user_variable_not_found"
        assert missing.value.details == {"names": ["mood"]}
        with pytest.raises(TiDBLinkApiError) as no_user:
            await values.list()
        assert (no_user.value.status, no_user.value.code) == (404, "resource_not_found")
        # A receipt without a revision, or without values, leaves the outcome unknown.
        with pytest.raises(OutcomeUnknownError):
            await values.unset(NICKNAME)
        with pytest.raises(OutcomeUnknownError):
            await values.patch(set={"memory": ""})
        with pytest.raises(OutcomeUnknownError) as unknown:
            await values.patch(set={"memory": ""})
        assert isinstance(unknown.value.cause, TiDBLinkApiError)
        assert unknown.value.cause.code == "service_unavailable"
    assert len(service.calls) == 8


async def test_value_inputs_are_checked_before_any_request() -> None:
    organization, service = serve(lambda request, service: json_response({"variables": []}))
    values: Any = organization.user("user_1").variables
    async with organization:
        for name, expected in [("", ValueError), ("a b", ValueError), ("..", ValueError), ("x" * 65, ValueError), (None, TypeError)]:
            with pytest.raises(expected):
                await values.set(name, "x")
            with pytest.raises(expected):
                await values.unset(name)
            with pytest.raises(expected):
                await values.patch(unset=[name])
            with pytest.raises(expected):
                await values.patch(set={name: "x"})
        for revision, expected in [(-1, ValueError), (1.5, TypeError), ("3", TypeError), (True, TypeError)]:
            with pytest.raises(expected):
                await values.set(NICKNAME, "x", expected_revision=revision)
            with pytest.raises(expected):
                await values.unset(NICKNAME, expected_revision=revision)
        for current in [None, 1, {"text": "x"}]:
            with pytest.raises(TypeError):
                await values.set(NICKNAME, current)
        with pytest.raises(TypeError):
            await values.set(NICKNAME, "x", if_match='"1"')
        for arguments, expected in [
            ({}, TypeError),
            ({"set": {}}, ValueError),
            ({"unset": []}, ValueError),
            ({"set": {}, "unset": []}, ValueError),
            ({"set": {NICKNAME: "x"}, "unset": [NICKNAME]}, ValueError),
            ({"set": {NICKNAME: None}}, TypeError),
            ({"set": [("memory", "x")]}, TypeError),
            ({"unset": "memory"}, TypeError),
            ({"values": {"memory": "x"}}, TypeError),
            ({"unset": ["memory"], "expected_revision": 1}, TypeError),
        ]:
            with pytest.raises(expected):
                await values.patch(**arguments)
    assert service.calls == []
