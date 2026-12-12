import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConflictError,
  ConnectionError,
  OrganizationClient,
  OutcomeUnknownError,
  SkillAllowlist,
  TiDBLinkApiError,
} from "../dist/index.js";

const apiKey = "ti_org_allow_" + "x".repeat(43);
const baseUrl = "https://tidb-link.test";
const json = (value, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const refusal = (status, code) =>
  json({ error: { code, message: code } }, status);

/** An End User whose transport answers from `handler` and records each request. */
const user = (handler) => {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      method: init.method ?? "GET",
      path: url.pathname.replace("/api/v1/org/users/user_1", "") + url.search,
      headers: new Headers(init.headers),
      body: init.body,
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  const organization = new OrganizationClient({ baseUrl, apiKey, fetch });
  return { user: organization.user("user_1"), calls };
};

const entry = {
  skillId: "skill_1",
  name: "Refunds",
  addedAt: "2026-12-01T00:00:00.000Z",
  addedBy: { kind: "organization_api_key", organizationApiKeyId: "key_1" },
};
const fromConsole = {
  skillId: "skill_2",
  name: "Diagnostics",
  addedAt: "2026-12-02T00:00:00.000Z",
  addedBy: { kind: "console" },
};

test("an End User's Skill Allowlist is listed, added to and removed from under its owner", async () => {
  const { user: owner, calls } = user((call) => {
    if (call.method === "GET") return json({ skills: [entry, fromConsole] });
    if (call.method === "PUT") return json({ skill: entry });
    return json(undefined, 204);
  });
  assert(owner.skillAllowlist instanceof SkillAllowlist);
  assert.equal(owner.skillAllowlist, owner.skillAllowlist);

  assert.deepEqual(await owner.skillAllowlist.list(), [entry, fromConsole]);
  assert.deepEqual(
    await owner.skillAllowlist.add("skill_1", { requestId: "allow-1" }),
    entry,
  );
  // Adding again returns the existing entry; the SDK sends the same request.
  assert.deepEqual(await owner.skillAllowlist.add("skill_1"), entry);
  assert.equal(await owner.skillAllowlist.remove("skill_1"), undefined);
  assert.equal(await owner.skillAllowlist.remove("skill/2"), undefined);

  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      "GET /skill-allowlist",
      "PUT /skill-allowlist/skill_1",
      "PUT /skill-allowlist/skill_1",
      "DELETE /skill-allowlist/skill_1",
      "DELETE /skill-allowlist/skill%2F2",
    ],
  );
  for (const call of calls) {
    assert.equal(call.headers.get("authorization"), `Bearer ${apiKey}`);
    assert.equal(call.body, undefined);
    assert.equal(call.headers.get("idempotency-key"), null);
  }
  assert.equal(calls[1].headers.get("x-request-id"), "allow-1");
});

test("adding and removing are retried with one request identity, and an unconfirmed change is uncertain", async () => {
  for (const operation of [
    (allowlist) => allowlist.add("skill_1"),
    (allowlist) => allowlist.remove("skill_1"),
  ]) {
    const flaky = user((call, count) => {
      if (count === 1) throw new TypeError("socket closed");
      if (count === 2) return refusal(503, "service_unavailable");
      return call.method === "PUT" ? json({ skill: entry }) : json(undefined, 204);
    });
    await operation(flaky.user.skillAllowlist);
    assert.equal(flaky.calls.length, 3);
    assert.equal(
      new Set(flaky.calls.map((call) => call.headers.get("x-request-id"))).size,
      1,
    );

    const down = user(() => refusal(503, "service_unavailable"));
    await assert.rejects(operation(down.user.skillAllowlist), (error) => {
      assert(error instanceof OutcomeUnknownError);
      assert(error.cause instanceof TiDBLinkApiError);
      assert.equal(error.cause.status, 503);
      return true;
    });
    assert.equal(down.calls.length, 3);
  }

  const unreachable = user(() => {
    throw new TypeError("socket closed");
  });
  await assert.rejects(unreachable.user.skillAllowlist.list(), ConnectionError);
  assert.equal(unreachable.calls.length, 3);
});

test("Skill Allowlist refusals keep the service's codes and are not retried", async () => {
  const cases = [
    [404, "skill_allowlist_skill_not_found", TiDBLinkApiError],
    [409, "skill_allowlist_skill_not_organization", ConflictError],
    [404, "resource_not_found", TiDBLinkApiError],
    [403, "auth_kind_forbidden", TiDBLinkApiError],
  ];
  for (const [status, code, ErrorClass] of cases) {
    const { user: owner, calls } = user(() => refusal(status, code));
    await assert.rejects(owner.skillAllowlist.add("skill_1"), (error) => {
      assert(error instanceof ErrorClass);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      return true;
    });
    assert.equal(calls.length, 1);
  }
  const { user: owner } = user(() => refusal(404, "resource_not_found"));
  await assert.rejects(owner.skillAllowlist.list(), { code: "resource_not_found" });
  await assert.rejects(owner.skillAllowlist.remove("skill_1"), {
    code: "resource_not_found",
  });
});

test("Skill IDs and options are checked before any request, and an unusable entry is uncertain", async () => {
  const { user: owner, calls } = user(() => json({}));
  for (const skillId of ["", undefined, null, 1])
    for (const operation of ["add", "remove"])
      await assert.rejects(owner.skillAllowlist[operation](skillId), TypeError);
  await assert.rejects(owner.skillAllowlist.list({ limit: 1 }), TypeError);
  await assert.rejects(
    owner.skillAllowlist.add("skill_1", { idempotencyKey: "k" }),
    TypeError,
  );
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    owner.skillAllowlist.remove("skill_1", { signal: aborted.signal }),
  );
  assert.equal(calls.length, 0);

  await assert.rejects(owner.skillAllowlist.add("skill_1"), OutcomeUnknownError);
  assert.equal(calls.length, 1);
});
