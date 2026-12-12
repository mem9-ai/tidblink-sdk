import { OutcomeUnknownError } from "./errors.js";
import { HttpClient, requestOptions } from "./http.js";
import type { RequestOptions } from "./organization.js";

/** Who added a Skill: an Organization API Key, or a Console owner while debugging. */
export type SkillAllowlistAddedBy =
  | { kind: "organization_api_key"; organizationApiKeyId: string }
  | { kind: "console" };

/** An Organization Skill the End User may use where a Template marks it Restricted. */
export interface SkillAllowlistEntry {
  skillId: string;
  /** The Skill's current name. */
  name: string;
  addedAt: string;
  addedBy: SkillAllowlistAddedBy;
}

const skillPath = (skillId: unknown): string => {
  if (typeof skillId !== "string" || !skillId)
    throw new TypeError("A Skill ID is required");
  return `/skill-allowlist/${encodeURIComponent(skillId)}`;
};

/**
 * One End User's Skill Allowlist: the Organization Skills the End User may use
 * where a Template marks them `restricted`. A Template that does not restrict a
 * Skill offers it to every End User. A change applies from the End User's next
 * Full Agent Run, in every Session including running ones. Adding and removing
 * are idempotent, retried automatically and safe to repeat, also after an
 * `OutcomeUnknownError`.
 */
export class SkillAllowlist {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  /** Every Skill on the Allowlist, with when and by whom it was added. */
  async list(options?: RequestOptions): Promise<SkillAllowlistEntry[]> {
    const response = await this.#http.get<{ skills: SkillAllowlistEntry[] }>(
      "/skill-allowlist",
      requestOptions(options),
    );
    return response.skills;
  }

  /**
   * Allow the End User an Organization Skill. Adding a Skill already on the
   * Allowlist changes nothing and returns its existing entry. An unknown Skill
   * is refused with `skill_allowlist_skill_not_found` (404), a Private Skill
   * with `skill_allowlist_skill_not_organization` (409, a `ConflictError`).
   */
  async add(
    skillId: string,
    options?: RequestOptions,
  ): Promise<SkillAllowlistEntry> {
    const path = skillPath(skillId);
    const result = await this.#http.response<{ skill?: SkillAllowlistEntry }>(
      path,
      {
        ...requestOptions(options),
        method: "PUT",
        retry: "safe",
        outcomeUnknown: true,
      },
    );
    const entry = result.data?.skill;
    if (typeof entry?.skillId !== "string" || !entry.skillId)
      throw new OutcomeUnknownError(
        "Skill Allowlist addition returned no usable entry; repeat it",
        { requestId: result.requestId },
      );
    return entry;
  }

  /**
   * Withdraw the Skill: from the End User's next Full Agent Run, Templates
   * that restrict it no longer offer it. Removing a Skill the Allowlist does
   * not hold changes nothing.
   */
  async remove(skillId: string, options?: RequestOptions): Promise<void> {
    const path = skillPath(skillId);
    await this.#http.response(path, {
      ...requestOptions(options),
      method: "DELETE",
      retry: "safe",
      outcomeUnknown: true,
    });
  }
}
