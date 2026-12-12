"""One End User's Skill Allowlist (``skill-allowlist.ts`` in the TypeScript SDK).

The SDK returns the service's values unchanged.
"""

from __future__ import annotations

from typing import Literal, TypedDict

from ._http import HttpClient, segment
from .errors import OutcomeUnknownError

__all__ = ["SkillAllowlist", "SkillAllowlistEntry", "SkillAllowlistAddedBy"]


class SkillAllowlistAddedByOrganizationApiKey(TypedDict):
    kind: Literal["organization_api_key"]
    #: The Organization API Key that added the Skill.
    organizationApiKeyId: str


class SkillAllowlistAddedByConsole(TypedDict):
    #: A Console owner, while debugging.
    kind: Literal["console"]


SkillAllowlistAddedBy = SkillAllowlistAddedByOrganizationApiKey | SkillAllowlistAddedByConsole


class SkillAllowlistEntry(TypedDict):
    """An Organization Skill the End User may use where a Template marks it Restricted."""

    skillId: str
    #: The Skill's current name.
    name: str
    addedAt: str
    #: Who added the Skill: an Organization API Key, or a Console owner while debugging.
    addedBy: SkillAllowlistAddedBy


def _skill_path(skill_id: object) -> str:
    if not isinstance(skill_id, str):
        raise TypeError("A Skill ID is required")
    if not skill_id:
        raise ValueError("A Skill ID is required")
    return f"/skill-allowlist/{segment(skill_id)}"


class SkillAllowlist:
    """One End User's Skill Allowlist.

    The Organization Skills the End User may use where a Template marks them
    ``restricted``. A Template that does not restrict a Skill offers it to
    every End User. A change applies from the End User's next Full Agent Run,
    in every Session including running ones. Adding and removing are
    idempotent, retried automatically and safe to repeat, also after an
    :class:`OutcomeUnknownError`.
    """

    def __init__(self, http: HttpClient) -> None:
        self._http = http

    async def list(self, *, request_id: str | None = None) -> list[SkillAllowlistEntry]:
        """Every Skill on the Allowlist, with when and by whom it was added."""
        response = await self._http.get("/skill-allowlist", request_id=request_id)
        return response["skills"]  # type: ignore[no-any-return]

    async def add(self, skill_id: str, *, request_id: str | None = None) -> SkillAllowlistEntry:
        """Allow the End User an Organization Skill.

        Adding a Skill already on the Allowlist changes nothing and returns its
        existing entry. An unknown Skill is refused with
        ``skill_allowlist_skill_not_found`` (404), a Private Skill with
        ``skill_allowlist_skill_not_organization`` (409, a ``ConflictError``).
        """
        result = await self._http.response(
            _skill_path(skill_id),
            method="PUT",
            retry="safe",
            outcome_unknown=True,
            request_id=request_id,
        )
        entry = result.data.get("skill") if isinstance(result.data, dict) else None
        if not isinstance(entry, dict) or not isinstance(entry.get("skillId"), str) or not entry["skillId"]:
            raise OutcomeUnknownError(
                "Skill Allowlist addition returned no usable entry; repeat it",
                request_id=result.request_id,
            )
        return entry  # type: ignore[return-value]

    async def remove(self, skill_id: str, *, request_id: str | None = None) -> None:
        """Withdraw the Skill.

        From the End User's next Full Agent Run, Templates that restrict it no
        longer offer it. Removing a Skill the Allowlist does not hold changes
        nothing.
        """
        await self._http.response(
            _skill_path(skill_id),
            method="DELETE",
            retry="safe",
            outcome_unknown=True,
            request_id=request_id,
        )
