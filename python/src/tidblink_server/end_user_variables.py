"""End User Variables and one End User's values (``end-user-variables.ts`` in the TypeScript SDK).

Template ``instructions`` reference a variable as ``{{user:<name>}}``; each
execution inserts the End User's current value, or the variable's default when
the End User holds none. The SDK returns the service's values unchanged.
"""

from __future__ import annotations

import builtins
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Any, Literal, TypedDict

from ._http import HttpClient, HttpResult, segment
from ._types import OMIT, Omittable
from .errors import OutcomeUnknownError

__all__ = [
    "EndUserVariables",
    "UserVariables",
    "EndUserVariable",
    "EndUserVariableMaxLength",
    "EndUserVariableTemplate",
    "EndUserVariableValue",
]

#: The maximum lengths a variable may choose, in UTF-8 bytes.
EndUserVariableMaxLength = Literal[128, 512, 2048, 4096, 8192]


class EndUserVariableTemplate(TypedDict):
    """An unarchived Template whose current ``instructions`` reference the variable."""

    id: str
    displayName: str


class EndUserVariable(TypedDict):
    """A fact every End User of the Organization may hold a value for."""

    name: str
    description: str
    #: The longest value, in UTF-8 bytes.
    maxLength: EndUserVariableMaxLength
    defaultValue: str
    templates: list[EndUserVariableTemplate]
    #: Pass this exact value as ``if_match`` to update or delete the variable.
    etag: str
    createdAt: str
    updatedAt: str


class EndUserVariableValue(TypedDict):
    """One End User's value of a variable."""

    name: str
    #: The End User's value, or None when it holds none and executions use the
    #: variable's ``defaultValue``. ``""`` is an explicit empty value.
    value: str | None
    #: Grows with every set or unset of this End User's value; 0 when never written.
    revision: int


def _is_name_character(character: str) -> bool:
    category = unicodedata.category(character)
    return character in "_-" or category[0] == "L" or category == "Nd"


def _require_name(name: object, label: str) -> str:
    """Check a variable name before it goes into a path or body.

    The service compares names in NFC, so the check does too; the name is sent
    as given.
    """
    if not isinstance(name, str):
        raise TypeError(f"{label} requires a variable name")
    normalized = unicodedata.normalize("NFC", name)
    if not 1 <= len(normalized) <= 64 or not all(_is_name_character(character) for character in normalized):
        raise ValueError(f'{label} requires a variable name of 1-64 letters, digits, "_" or "-"')
    return name


def _definition_path(name: object, label: str) -> str:
    return f"/end-user-variables/{segment(_require_name(name, label))}"


def _value_path(name: object, label: str) -> str:
    return f"/variables/{segment(_require_name(name, label))}"


def _text(value: object, field: str, label: str) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{label} {field} must be text")
    return value


def _definition_body(
    label: str,
    *,
    name: Omittable[str],
    description: Omittable[str],
    max_length: Omittable[EndUserVariableMaxLength],
    default_value: Omittable[str],
) -> dict[str, Any]:
    body: dict[str, Any] = {}
    if name is not OMIT:
        body["name"] = _require_name(name, label)
    if description is not OMIT:
        body["description"] = _text(description, "description", label)
    if max_length is not OMIT:
        if isinstance(max_length, bool) or not isinstance(max_length, int):
            raise TypeError(f"{label} max_length must be an integer")
        body["maxLength"] = max_length
    if default_value is not OMIT:
        body["defaultValue"] = _text(default_value, "default_value", label)
    return body


def _require_if_match(if_match: object, label: str) -> str:
    if not isinstance(if_match, str):
        raise TypeError(f"{label} requires if_match")
    if not if_match:
        raise ValueError(f"{label} requires if_match")
    return if_match


def _variable_receipt(result: HttpResult, missing: str) -> EndUserVariable:
    variable = result.data.get("variable") if isinstance(result.data, dict) else None
    if (
        not isinstance(variable, dict)
        or not isinstance(variable.get("name"), str)
        or not variable["name"]
        or not isinstance(variable.get("etag"), str)
        or not variable["etag"]
    ):
        raise OutcomeUnknownError(missing, request_id=result.request_id)
    return variable  # type: ignore[return-value]


class EndUserVariables:
    """The Organization's End User Variables: what Template ``instructions`` may reference as ``{{user:<name>}}``.

    Each End User's values are written through
    ``organization.user(user_id).variables``.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http

    async def list(self, *, request_id: str | None = None) -> list[EndUserVariable]:
        """Every variable, in creation order."""
        response = await self._http.get("/end-user-variables", request_id=request_id)
        return response["variables"]  # type: ignore[no-any-return]

    async def create(
        self,
        *,
        name: str,
        description: Omittable[str] = OMIT,
        max_length: Omittable[EndUserVariableMaxLength] = OMIT,
        default_value: Omittable[str] = OMIT,
        request_id: str | None = None,
    ) -> EndUserVariable:
        """Define a variable. ``max_length`` defaults to 128 bytes, ``description`` and ``default_value`` to ``""``.

        A lost answer is not repeated: read the variable with :meth:`get`
        before creating it again.
        """
        body = _definition_body(
            "End User Variable creation",
            name=name,
            description=description,
            max_length=max_length,
            default_value=default_value,
        )
        return _variable_receipt(
            await self._http.post_response(
                "/end-user-variables", body, outcome_unknown=True, request_id=request_id
            ),
            "End User Variable creation returned no usable variable; read it before creating it again",
        )

    async def get(self, name: str, *, request_id: str | None = None) -> EndUserVariable:
        response = await self._http.get(_definition_path(name, "End User Variable read"), request_id=request_id)
        return response["variable"]  # type: ignore[no-any-return]

    async def update(
        self,
        name: str,
        *,
        if_match: str,
        new_name: Omittable[str] = OMIT,
        description: Omittable[str] = OMIT,
        max_length: Omittable[EndUserVariableMaxLength] = OMIT,
        default_value: Omittable[str] = OMIT,
        request_id: str | None = None,
    ) -> EndUserVariable:
        """Change the name, description, maximum length or default; at least one.

        ``new_name`` renames the variable and rewrites its references in every
        unarchived Template; running Sessions keep resolving it and End User
        values are kept. A stale ``if_match`` raises :class:`ConflictError`.
        """
        label = "End User Variable update"
        path = _definition_path(name, label)
        body = _definition_body(
            label, name=new_name, description=description, max_length=max_length, default_value=default_value
        )
        if not body:
            raise TypeError(f"{label} requires at least one field")
        _require_if_match(if_match, label)
        return _variable_receipt(
            await self._http.patch_response(
                path, body, if_match=if_match, outcome_unknown=True, request_id=request_id
            ),
            "End User Variable update returned no usable variable; read it before changing it again",
        )

    async def delete(self, name: str, *, if_match: str, request_id: str | None = None) -> None:
        """Delete the variable and every End User's value of it.

        Refused while an unarchived Template references it.
        """
        label = "End User Variable deletion"
        path = _definition_path(name, label)
        _require_if_match(if_match, label)
        await self._http.delete_response(path, if_match=if_match, outcome_unknown=True, request_id=request_id)


def _revision_header(expected_revision: object, label: str) -> str | None:
    if expected_revision is None:
        return None
    if isinstance(expected_revision, bool) or not isinstance(expected_revision, int):
        raise TypeError(f"{label} expected_revision must be an integer")
    if expected_revision < 0:
        raise ValueError(f"{label} expected_revision must be at least 0")
    return f'"{expected_revision}"'


def _value_receipt(result: HttpResult) -> EndUserVariableValue:
    variable = result.data.get("variable") if isinstance(result.data, dict) else None
    revision = variable.get("revision") if isinstance(variable, dict) else None
    if (
        not isinstance(variable, dict)
        or not isinstance(variable.get("name"), str)
        or isinstance(revision, bool)
        or not isinstance(revision, int)
        or revision < 0
    ):
        raise OutcomeUnknownError(
            "End User Variable write returned no usable value; read the values before writing again",
            request_id=result.request_id,
        )
    return variable  # type: ignore[return-value]


class UserVariables:
    """One End User's values of the Organization's End User Variables.

    Only an Organization API Key reads or writes them.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http

    async def list(self, *, request_id: str | None = None) -> list[EndUserVariableValue]:
        """The End User's value of every variable, with None where it holds none."""
        response = await self._http.get("/variables", request_id=request_id)
        return response["variables"]  # type: ignore[no-any-return]

    async def set(
        self,
        name: str,
        value: str,
        *,
        expected_revision: int | None = None,
        request_id: str | None = None,
    ) -> EndUserVariableValue:
        """Set the End User's value; it applies from the End User's next execution.

        With ``expected_revision``, write only if the value's ``revision`` is
        still that one; a stale one raises :class:`ConflictError`.
        """
        label = "End User Variable write"
        path = _value_path(name, label)
        _text(value, "value", label)
        if_match = _revision_header(expected_revision, label)
        return _value_receipt(
            await self._http.response(
                path,
                method="PUT",
                body={"value": value},
                if_match=if_match,
                outcome_unknown=True,
                request_id=request_id,
            )
        )

    async def unset(
        self, name: str, *, expected_revision: int | None = None, request_id: str | None = None
    ) -> EndUserVariableValue:
        """Remove the End User's value, so that executions use the default."""
        label = "End User Variable unset"
        path = _value_path(name, label)
        if_match = _revision_header(expected_revision, label)
        return _value_receipt(
            await self._http.delete_response(path, if_match=if_match, outcome_unknown=True, request_id=request_id)
        )

    async def patch(
        self,
        *,
        set: Mapping[str, str] | None = None,
        unset: Sequence[str] | None = None,
        request_id: str | None = None,
    ) -> builtins.list[EndUserVariableValue]:
        """Set and unset several values at once: all apply or none.

        Returns the End User's value of every variable.
        """
        label = "End User Variable patch"
        values, names = set, unset
        if values is None and names is None:
            raise TypeError(f"{label} requires set or unset")
        body: dict[str, Any] = {}
        if values is not None:
            if not isinstance(values, Mapping):
                raise TypeError(f"{label} set must be a mapping of values by name")
            body["set"] = {_require_name(key, label): _text(item, "set values", label) for key, item in values.items()}
        if names is not None:
            if isinstance(names, (str, bytes)) or not isinstance(names, Sequence):
                raise TypeError(f"{label} unset must be a sequence of names")
            body["unset"] = [_require_name(item, label) for item in names]
        if not body.get("set") and not body.get("unset"):
            raise ValueError(f"{label} requires at least one name to set or unset")
        if any(item in body.get("set", {}) for item in body.get("unset", [])):
            raise ValueError(f"{label} cannot both set and unset a name")
        result = await self._http.patch_response("/variables", body, outcome_unknown=True, request_id=request_id)
        variables = result.data.get("variables") if isinstance(result.data, dict) else None
        if not isinstance(variables, list):
            raise OutcomeUnknownError(
                "End User Variable patch returned no usable values; read the values before writing again",
                request_id=result.request_id,
            )
        return variables
