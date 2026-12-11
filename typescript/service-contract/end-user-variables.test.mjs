import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const bytes = await readFile(new URL("end-user-variables.json", import.meta.url));
const contract = JSON.parse(bytes);
const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url)),
);
const metadata = JSON.parse(
  await readFile(new URL("metadata.json", import.meta.url)),
);
const definitions = "/api/v1/org/end-user-variables";
const definition = `${definitions}/{name}`;
const values = "/api/v1/org/users/{userId}/variables";
const value = `${values}/{name}`;
const resolve = (schema) =>
  schema.$ref
    ? resolve(contract.components.schemas[schema.$ref.split("/").at(-1)])
    : schema;
const body = (operation) =>
  resolve(operation.requestBody.content["application/json"].schema);
const success = (operation, status) =>
  resolve(operation.responses[status].content["application/json"].schema);
const header = (operation, name) =>
  operation.parameters?.find(
    (parameter) => parameter.in === "header" && parameter.name === name,
  );
const methods = (path) =>
  Object.keys(contract.paths[path]).filter((key) => key !== "parameters").sort();
const operations = () =>
  Object.values(contract.paths).flatMap((item) =>
    Object.entries(item).filter(([method]) => method !== "parameters"),
  );

test("the SDK freezes the End User Variable routes under Organization authority", () => {
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    metadata.snapshots["end-user-variables.json"],
  );
  assert.equal(contract.revision, manifest.tidbLinkRevision);
  assert.equal(contract.sourceOpenApiSha256, manifest.tidbLinkOpenApiSha256);
  assert.deepEqual(Object.keys(contract.paths).sort(), [
    definitions,
    definition,
    values,
    value,
  ]);
  assert.deepEqual(methods(definitions), ["get", "post"]);
  assert.deepEqual(methods(definition), ["delete", "get", "patch"]);
  assert.deepEqual(methods(values), ["get", "patch"]);
  assert.deepEqual(methods(value), ["delete", "put"]);
  for (const [, operation] of operations())
    assert.deepEqual(operation.security, [{ OrganizationApiKey: [] }]);
});

test("a variable is the record the SDK returns, with the ETag that update and delete require", () => {
  const record = success(contract.paths[definition].get, "200").properties.variable;
  assert.deepEqual(record.required, [
    "name",
    "description",
    "maxLength",
    "defaultValue",
    "templates",
    "etag",
    "createdAt",
    "updatedAt",
  ]);
  assert.deepEqual(record.properties.templates.items.required, ["id", "displayName"]);
  const list = success(contract.paths[definitions].get, "200");
  assert.deepEqual(list.required, ["variables"]);
  assert.deepEqual(list.properties.variables.items.required, record.required);
  for (const [operation, status] of [
    [contract.paths[definitions].post, "201"],
    [contract.paths[definition].get, "200"],
    [contract.paths[definition].patch, "200"],
  ]) {
    assert.deepEqual(success(operation, status).required, ["variable"]);
    assert(operation.responses[status].headers.ETag, status);
  }
  assert(contract.paths[definitions].post.responses["201"].headers.Location);
  assert(contract.paths[definition].delete.responses["204"]);
});

test("definition inputs are the fields the SDK sends, with the fixed maximum lengths", () => {
  const create = body(contract.paths[definitions].post);
  assert.deepEqual(create.required, ["name"]);
  assert.deepEqual(Object.keys(create.properties).sort(), [
    "defaultValue",
    "description",
    "maxLength",
    "name",
  ]);
  assert.deepEqual(
    create.properties.maxLength.oneOf.map((option) => {
      assert.equal(option.minimum, option.maximum);
      return option.minimum;
    }),
    [128, 512, 2048, 4096, 8192],
  );
  const update = body(contract.paths[definition].patch);
  assert.equal(update.required, undefined);
  assert.deepEqual(Object.keys(update.properties).sort(), Object.keys(create.properties).sort());
});

test("creation takes no idempotency key, and definition changes require If-Match", () => {
  // Without a key the SDK never repeats a creation; a lost answer is an unknown outcome.
  assert.equal(header(contract.paths[definitions].post, "Idempotency-Key"), undefined);
  for (const operation of [
    contract.paths[definition].patch,
    contract.paths[definition].delete,
  ]) {
    assert.equal(header(operation, "If-Match").required, true);
    assert.match(operation.responses["412"].description, /precondition_failed/);
    assert.match(operation.responses["428"].description, /precondition_required/);
  }
  assert.match(contract.paths[definitions].post.responses["409"].description, /end_user_variable_name_conflict/);
  assert.match(contract.paths[definition].delete.responses["409"].description, /end_user_variable_delete_blocked/);
});

test("values carry revisions, and value writes take an optional If-Match", () => {
  const record = success(contract.paths[value].put, "200").properties.variable;
  assert.deepEqual(record.required, ["name", "value", "revision"]);
  assert.equal(record.properties.value.type, "string");
  assert.equal(record.properties.value.nullable, true);
  assert.equal(record.properties.revision.type, "integer");
  assert.equal(record.properties.revision.minimum, 0);
  assert.match(record.properties.revision.description, /If-Match: \\?"<revision>\\?"/);
  for (const operation of [contract.paths[value].put, contract.paths[value].delete]) {
    assert.equal(header(operation, "If-Match").required, false);
    assert(operation.responses["200"].headers.ETag);
    assert.match(operation.responses["412"].description, /precondition_failed/);
    assert.deepEqual(success(operation, "200").properties.variable, record);
  }
  assert.deepEqual(body(contract.paths[value].put).required, ["value"]);
  assert.equal(body(contract.paths[value].put).properties.value.type, "string");
  for (const operation of [contract.paths[values].get, contract.paths[values].patch]) {
    const list = success(operation, "200");
    assert.deepEqual(list.required, ["variables"]);
    assert.deepEqual(list.properties.variables.items, record);
  }
  const patch = body(contract.paths[values].patch);
  assert.deepEqual(Object.keys(patch.properties).sort(), ["set", "unset"]);
  assert.deepEqual(patch.properties.set.additionalProperties, { type: "string" });
  assert.equal(patch.properties.unset.items.type, "string");
});

test("the refusal codes the README lists are standard error codes", () => {
  const codes = contract.components.schemas.ErrorEnvelope.properties.error.properties.code.enum;
  for (const code of [
    "validation_error",
    "resource_not_found",
    "precondition_failed",
    "precondition_required",
    "end_user_variable_not_found",
    "end_user_variable_name_conflict",
    "end_user_variable_default_too_long",
    "end_user_variable_values_too_long",
    "end_user_variable_templates_too_large",
    "end_user_variable_delete_blocked",
    "end_user_variable_value_too_long",
    "agent_template_variable_undefined",
    "agent_instructions_too_large",
  ])
    assert(codes.includes(code), code);
  assert.match(contract.paths[values].get.responses["404"].description, /resource_not_found/);
  assert.match(contract.paths[value].put.responses["400"].description, /end_user_variable_value_too_long/);
});
