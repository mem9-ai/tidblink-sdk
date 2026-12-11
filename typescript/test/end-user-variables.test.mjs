import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConflictError,
  EndUserVariables,
  OrganizationClient,
  OutcomeUnknownError,
  TiDBLinkApiError,
  UserVariables,
} from "../dist/index.js";

const apiKey = "ti_org_vars_" + "x".repeat(43);
const baseUrl = "https://tidb-link.test";
const json = (value, status = 200, headers = {}) =>
  new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const refusal = (status, code, details) =>
  json(
    { error: { code, message: "Refused", ...(details ? { details } : {}) } },
    status,
  );

/** A client whose transport answers from `handler` and records each request. */
const client = (handler) => {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const call = {
      method: init.method ?? "GET",
      path: url.pathname.replace("/api/v1/org", "") + url.search,
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    };
    calls.push(call);
    return handler(call, calls.length);
  };
  return { organization: new OrganizationClient({ baseUrl, apiKey, fetch }), calls };
};

const nickname = "昵称";
const encoded = "%E6%98%B5%E7%A7%B0";
const variable = {
  name: nickname,
  description: "What the lamp calls the child",
  maxLength: 128,
  defaultValue: "小朋友",
  templates: [{ id: "agtpl_1", displayName: "Lamp" }],
  etag: '"cvc1.' + "a".repeat(43) + '"',
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
};
const renamed = { ...variable, name: "nickname", etag: '"cvc1.' + "b".repeat(43) + '"' };
const value = (name, current, revision) => ({ name, value: current, revision });

test("End User Variables are listed, created, read, updated and deleted with their ETag", async () => {
  const { organization, calls } = client((call) => {
    if (call.method === "GET" && call.path === "/end-user-variables")
      return json({ variables: [variable] });
    if (call.method === "POST")
      return json({ variable }, 201, {
        etag: variable.etag,
        location: `/api/v1/org/end-user-variables/${encoded}`,
      });
    if (call.method === "PATCH")
      return json({ variable: renamed }, 200, { etag: renamed.etag });
    if (call.method === "DELETE") return json(undefined, 204);
    return json({ variable }, 200, { etag: variable.etag });
  });
  const variables = organization.endUserVariables;
  assert(variables instanceof EndUserVariables);
  assert.strictEqual(organization.endUserVariables, variables);

  assert.deepEqual(await variables.list(), [variable]);
  assert.deepEqual(
    await variables.create({
      name: nickname,
      description: variable.description,
      defaultValue: "小朋友",
    }),
    variable,
  );
  await variables.create({ name: "memory", maxLength: 8192 }, { requestId: "create_memory" });
  assert.deepEqual(await variables.get(nickname), variable);
  assert.deepEqual(
    await variables.update(nickname, { name: "nickname" }, { ifMatch: variable.etag }),
    renamed,
  );
  await variables.update(
    "nickname",
    { description: "", maxLength: 512, defaultValue: "" },
    { ifMatch: renamed.etag },
  );
  assert.equal(await variables.delete("nickname", { ifMatch: renamed.etag }), undefined);

  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      "GET /end-user-variables",
      "POST /end-user-variables",
      "POST /end-user-variables",
      `GET /end-user-variables/${encoded}`,
      `PATCH /end-user-variables/${encoded}`,
      "PATCH /end-user-variables/nickname",
      "DELETE /end-user-variables/nickname",
    ],
  );
  assert.deepEqual(calls[1].body, {
    name: nickname,
    description: variable.description,
    defaultValue: "小朋友",
  });
  assert.deepEqual(calls[2].body, { name: "memory", maxLength: 8192 });
  assert.equal(calls[2].headers.get("x-request-id"), "create_memory");
  assert.equal(calls[1].headers.get("if-match"), null);
  assert.deepEqual(calls[4].body, { name: "nickname" });
  assert.equal(calls[4].headers.get("if-match"), variable.etag);
  assert.deepEqual(calls[5].body, { description: "", maxLength: 512, defaultValue: "" });
  assert.equal(calls[6].headers.get("if-match"), renamed.etag);
  assert.equal(calls[6].body, undefined);
  for (const call of calls)
    assert.equal(call.headers.get("authorization"), `Bearer ${apiKey}`);
});

test("End User Variable mutations are not repeated after a lost answer", async () => {
  const { organization, calls } = client((call) => {
    if (call.method === "GET") return json({ variables: [] });
    throw new TypeError("socket closed");
  });
  const variables = organization.endUserVariables;
  for (const mutation of [
    () => variables.create({ name: nickname }),
    () => variables.update(nickname, { maxLength: 512 }, { ifMatch: variable.etag }),
    () => variables.delete(nickname, { ifMatch: variable.etag }),
  ])
    await assert.rejects(mutation(), OutcomeUnknownError);
  assert.deepEqual(
    calls.map((call) => call.method),
    ["POST", "PATCH", "DELETE"],
  );
});

test("an unusable definition receipt is an uncertain outcome", async () => {
  const { organization } = client((call) =>
    call.method === "POST"
      ? json({ variable: null }, 201, { "x-request-id": "create_receipt" })
      : json({ variable: { ...variable, etag: undefined } }),
  );
  await assert.rejects(
    organization.endUserVariables.create({ name: nickname }),
    (error) => {
      assert(error instanceof OutcomeUnknownError);
      assert.equal(error.requestId, "create_receipt");
      return true;
    },
  );
  await assert.rejects(
    organization.endUserVariables.update(nickname, { name: "n" }, { ifMatch: '"e"' }),
    OutcomeUnknownError,
  );
});

test("definition refusals keep the service's code and details", async () => {
  const templates = [{ id: "agtpl_1", displayName: "Lamp" }];
  const refusals = [
    [409, "end_user_variable_name_conflict", undefined, ConflictError],
    [400, "end_user_variable_default_too_long", { maxLength: 128, length: 200 }, TiDBLinkApiError],
    [409, "end_user_variable_values_too_long", { count: 2 }, ConflictError],
    [
      409,
      "end_user_variable_templates_too_large",
      { limitBytes: 16384, templates: [{ ...templates[0], worstCaseBytes: 17000 }] },
      ConflictError,
    ],
    [409, "end_user_variable_delete_blocked", { templates }, ConflictError],
    [412, "precondition_failed", undefined, ConflictError],
    [404, "end_user_variable_not_found", { names: [nickname] }, TiDBLinkApiError],
  ];
  const queue = [...refusals];
  const { organization, calls } = client(() => {
    const [status, code, details] = queue.shift();
    return refusal(status, code, details);
  });
  const variables = organization.endUserVariables;
  const operations = [
    () => variables.create({ name: nickname }),
    () => variables.create({ name: nickname, defaultValue: "x".repeat(200) }),
    () => variables.update(nickname, { maxLength: 128 }, { ifMatch: variable.etag }),
    () => variables.update(nickname, { maxLength: 8192 }, { ifMatch: variable.etag }),
    () => variables.delete(nickname, { ifMatch: variable.etag }),
    () => variables.delete(nickname, { ifMatch: '"stale"' }),
    () => variables.get("missing"),
  ];
  for (const [index, operation] of operations.entries()) {
    const [status, code, details, ErrorClass] = refusals[index];
    await assert.rejects(operation(), (error) => {
      assert(error instanceof ErrorClass);
      assert.equal(error.status, status);
      assert.equal(error.code, code);
      assert.deepEqual(error.details, details);
      return true;
    });
  }
  // A refusal is final, so nothing is repeated.
  assert.equal(calls.length, operations.length);
});

test("names and definition inputs are checked before any request", async () => {
  const { organization, calls } = client(() => json({ variable }));
  const variables = organization.endUserVariables;
  const invalidNames = ["", "a b", "a/b", "..", "名字.", "{{user:x}}", "x".repeat(65), 1, null, undefined];
  for (const name of invalidNames) {
    await assert.rejects(async () => variables.get(name), TypeError);
    await assert.rejects(async () => variables.create({ name }), TypeError);
    await assert.rejects(
      async () => variables.update(name, { description: "" }, { ifMatch: '"e"' }),
      TypeError,
    );
    await assert.rejects(
      async () => variables.update(nickname, { name }, { ifMatch: '"e"' }),
      TypeError,
    );
    await assert.rejects(async () => variables.delete(name, { ifMatch: '"e"' }), TypeError);
  }
  for (const [input, options] of [
    [{ name: nickname, max_length: 128 }, undefined],
    [{ name: nickname, maxLength: "128" }, undefined],
    [{ name: nickname, maxLength: 128.5 }, undefined],
    [{ name: nickname, description: null }, undefined],
    [{ name: nickname, defaultValue: 1 }, undefined],
    [{ description: "no name" }, undefined],
    [{ name: nickname }, { ifMatch: '"e"' }],
  ])
    await assert.rejects(async () => variables.create(input, options), TypeError);
  for (const [input, options] of [
    [{}, { ifMatch: '"e"' }],
    [{ name: undefined }, { ifMatch: '"e"' }],
    [{ description: "x" }, {}],
    [{ description: "x" }, { ifMatch: "" }],
    [{ description: "x" }, { ifMatch: '"e"', idempotencyKey: "k" }],
    [{ etag: '"e"' }, { ifMatch: '"e"' }],
  ])
    await assert.rejects(async () => variables.update(nickname, input, options), TypeError);
  await assert.rejects(async () => variables.delete(nickname, {}), TypeError);
  await assert.rejects(async () => variables.delete(nickname), TypeError);
  assert.equal(calls.length, 0);

  // Names are letters and digits of any script, up to 64 code points, compared
  // in NFC, so the decomposed "e\u0301" is accepted, and sent as given.
  const accepted = ["名", "a".repeat(64), "𠀀".repeat(64), "\u00e9", "e\u0301", "user_name-2", "١٢٣"];
  for (const name of accepted) await variables.get(name);
  assert.deepEqual(
    calls.map((call) => decodeURIComponent(call.path.split("/").at(-1))),
    accepted,
  );
});

test("an End User's values are listed, set, unset and patched under that End User", async () => {
  const { organization, calls } = client((call) => {
    if (call.method === "GET" || call.method === "PATCH")
      return json({
        variables: [value(nickname, "小明", 4), value("memory", null, 1)],
      });
    if (call.method === "PUT")
      return json({ variable: value(nickname, call.body.value, 4) }, 200, { etag: '"4"' });
    return json({ variable: value(nickname, null, 5) }, 200, { etag: '"5"' });
  });
  const user = organization.user("user_1");
  assert(user.variables instanceof UserVariables);
  assert.strictEqual(user.variables, user.variables);

  assert.deepEqual(await user.variables.list(), [
    value(nickname, "小明", 4),
    value("memory", null, 1),
  ]);
  assert.deepEqual(await user.variables.set(nickname, "小明"), value(nickname, "小明", 4));
  await user.variables.set(nickname, "", { expectedRevision: 3, requestId: "write_1" });
  await user.variables.set(nickname, "小红", { expectedRevision: 0 });
  assert.deepEqual(await user.variables.unset(nickname), value(nickname, null, 5));
  await user.variables.unset(nickname, { expectedRevision: 4 });
  assert.deepEqual(
    await user.variables.patch({ set: { [nickname]: "小明", memory: "" }, unset: ["mood"] }),
    [value(nickname, "小明", 4), value("memory", null, 1)],
  );
  await user.variables.patch({ unset: ["memory"] });

  const prefix = "/users/user_1/variables";
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      `GET ${prefix}`,
      `PUT ${prefix}/${encoded}`,
      `PUT ${prefix}/${encoded}`,
      `PUT ${prefix}/${encoded}`,
      `DELETE ${prefix}/${encoded}`,
      `DELETE ${prefix}/${encoded}`,
      `PATCH ${prefix}`,
      `PATCH ${prefix}`,
    ],
  );
  assert.deepEqual(
    calls.map((call) => call.headers.get("if-match")),
    [null, null, '"3"', '"0"', null, '"4"', null, null],
  );
  assert.deepEqual(calls[1].body, { value: "小明" });
  // An empty string is a value, not an unset.
  assert.deepEqual(calls[2].body, { value: "" });
  assert.equal(calls[2].headers.get("x-request-id"), "write_1");
  assert.equal(calls[4].body, undefined);
  assert.deepEqual(calls[6].body, { set: { [nickname]: "小明", memory: "" }, unset: ["mood"] });
  assert.deepEqual(calls[7].body, { unset: ["memory"] });
});

test("value writes are not repeated, and stale revisions and long values keep their refusal", async () => {
  const answers = [
    () => {
      throw new TypeError("socket closed");
    },
    () => refusal(412, "precondition_failed"),
    () =>
      refusal(400, "end_user_variable_value_too_long", {
        name: nickname,
        maxLength: 128,
        length: 300,
      }),
    () => refusal(404, "end_user_variable_not_found", { names: ["mood"] }),
    () => refusal(404, "resource_not_found"),
    () => json({ variable: { name: nickname, value: "x" } }),
    () => json({ variables: null }),
    () => refusal(503, "service_unavailable"),
  ];
  const { organization, calls } = client(() => answers.shift()());
  const values = organization.user("user_1").variables;
  await assert.rejects(values.set(nickname, "小明"), OutcomeUnknownError);
  await assert.rejects(values.set(nickname, "小明", { expectedRevision: 2 }), (error) => {
    assert(error instanceof ConflictError);
    assert.equal(error.status, 412);
    assert.equal(error.code, "precondition_failed");
    return true;
  });
  await assert.rejects(values.set(nickname, "x".repeat(300)), (error) => {
    assert(error instanceof TiDBLinkApiError);
    assert.equal(error.code, "end_user_variable_value_too_long");
    assert.deepEqual(error.details, { name: nickname, maxLength: 128, length: 300 });
    return true;
  });
  await assert.rejects(values.patch({ unset: ["mood"] }), (error) => {
    assert.equal(error.code, "end_user_variable_not_found");
    assert.deepEqual(error.details, { names: ["mood"] });
    return true;
  });
  await assert.rejects(values.list(), (error) => {
    assert.equal(error.status, 404);
    assert.equal(error.code, "resource_not_found");
    return true;
  });
  // A receipt without a revision, or without values, leaves the outcome unknown.
  await assert.rejects(values.unset(nickname), OutcomeUnknownError);
  await assert.rejects(values.patch({ set: { memory: "" } }), OutcomeUnknownError);
  await assert.rejects(values.patch({ set: { memory: "" } }), (error) => {
    assert(error instanceof OutcomeUnknownError);
    assert.equal(error.cause.code, "service_unavailable");
    return true;
  });
  assert.equal(calls.length, 8);
});

test("value inputs are checked before any request", async () => {
  const { organization, calls } = client(() => json({ variables: [] }));
  const values = organization.user("user_1").variables;
  for (const name of ["", "a b", "..", "x".repeat(65), null]) {
    await assert.rejects(async () => values.set(name, "x"), TypeError);
    await assert.rejects(async () => values.unset(name), TypeError);
    await assert.rejects(async () => values.patch({ unset: [name] }), TypeError);
    if (typeof name === "string")
      await assert.rejects(async () => values.patch({ set: { [name]: "x" } }), TypeError);
  }
  for (const revision of [-1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(async () => values.set(nickname, "x", { expectedRevision: revision }), TypeError);
    await assert.rejects(async () => values.unset(nickname, { expectedRevision: revision }), TypeError);
  }
  for (const current of [null, undefined, 1, { text: "x" }])
    await assert.rejects(async () => values.set(nickname, current), TypeError);
  await assert.rejects(async () => values.set(nickname, "x", { ifMatch: '"1"' }), TypeError);
  for (const input of [
    {},
    { set: {} },
    { unset: [] },
    { set: {}, unset: [] },
    { set: { [nickname]: "x" }, unset: [nickname] },
    { set: { [nickname]: null } },
    { set: [["memory", "x"]] },
    { set: null },
    { unset: "memory" },
    { values: { memory: "x" } },
  ])
    await assert.rejects(async () => values.patch(input), TypeError);
  await assert.rejects(async () => values.patch({ unset: ["memory"] }, { expectedRevision: 1 }), TypeError);
  assert.equal(calls.length, 0);
});
