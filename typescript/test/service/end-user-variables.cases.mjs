import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ConflictError, OrganizationClient, TiDBLinkApiError } from "@tidblink/server";

const baseUrl = process.env.SDK_SERVICE_URL;
const apiKey = process.env.SDK_ORGANIZATION_KEY;
const foreignApiKey = process.env.SDK_FOREIGN_ORGANIZATION_KEY;
const userId = process.env.SDK_USER_ID;
assert(baseUrl && apiKey && foreignApiKey && userId, "Run this suite through npm run test:service");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 12);
const refusal = (status, code) => (error) =>
  error instanceof TiDBLinkApiError && error.status === status && error.code === code;

test("an Organization defines, renames and deletes End User Variables, protecting its Templates", async () => {
  const organization = new OrganizationClient({ baseUrl, apiKey });
  const nickname = `昵称_${suffix()}`;
  const created = await organization.endUserVariables.create({
    name: nickname,
    description: "What the lamp calls the child",
    defaultValue: "小朋友",
  });
  assert.equal(created.name, nickname);
  assert.equal(created.maxLength, 128);
  assert.deepEqual(created.templates, []);
  assert.deepEqual(await organization.endUserVariables.get(nickname), created);
  assert((await organization.endUserVariables.list()).some((variable) => variable.name === nickname));
  await assert.rejects(
    organization.endUserVariables.create({ name: nickname }),
    refusal(409, "end_user_variable_name_conflict"),
  );

  const catalog = await organization.templates.catalog();
  const sandbox = catalog.sandboxes[0];
  assert(sandbox, "The deployment must offer a Sandbox profile");
  const content = (instructions) => ({
    identity: { agentName: "SDK variables" },
    instructions,
    sandbox: { profileId: sandbox.id },
    realtime: null,
  });
  await assert.rejects(
    organization.templates.create({
      displayName: `SDK variables ${suffix()}`,
      content: content(`Call the child {{user:${nickname}x}}.`),
      idempotencyKey: `undefined_${suffix()}`,
    }),
    refusal(409, "agent_template_variable_undefined"),
  );
  const template = await organization.templates.create({
    displayName: `SDK variables ${suffix()}`,
    content: content(`Call the child {{user:${nickname}}}.`),
    idempotencyKey: `template_${suffix()}`,
  });

  const renamed = `nickname_${suffix()}`;
  const current = await organization.endUserVariables.get(nickname);
  assert.deepEqual(current.templates, [
    { id: template.template.id, displayName: template.template.displayName },
  ]);
  const updated = await organization.endUserVariables.update(
    nickname,
    { name: renamed },
    { ifMatch: current.etag },
  );
  assert.equal(updated.name, renamed);
  assert.equal(
    (await organization.templates.get(template.template.id)).content.instructions,
    `Call the child {{user:${renamed}}}.`,
  );
  await assert.rejects(
    organization.endUserVariables.update(renamed, { description: "stale" }, { ifMatch: current.etag }),
    ConflictError,
  );
  await assert.rejects(
    organization.endUserVariables.delete(renamed, { ifMatch: updated.etag }),
    refusal(409, "end_user_variable_delete_blocked"),
  );

  const archivedTemplate = await organization.templates.get(template.template.id);
  await organization.templates.archive(template.template.id, {
    ifMatch: archivedTemplate.template.etag,
    idempotencyKey: `archive_${suffix()}`,
  });
  await organization.endUserVariables.delete(renamed, { ifMatch: updated.etag });
  await assert.rejects(
    organization.endUserVariables.get(renamed),
    refusal(404, "end_user_variable_not_found"),
  );
});

test("an Organization writes an End User's values with revisions, atomically, and only its own", async () => {
  const organization = new OrganizationClient({ baseUrl, apiKey });
  const memory = `memory_${suffix()}`;
  const style = `style_${suffix()}`;
  await organization.endUserVariables.create({ name: memory, maxLength: 512 });
  await organization.endUserVariables.create({ name: style, defaultValue: "gentle" });
  const user = organization.user(userId);
  const unset = (await user.variables.list()).find((entry) => entry.name === memory);
  assert.deepEqual(unset, { name: memory, value: null, revision: 0 });

  const first = await user.variables.set(memory, "Likes dinosaurs.", { expectedRevision: 0 });
  assert.deepEqual(first, { name: memory, value: "Likes dinosaurs.", revision: 1 });
  await assert.rejects(
    user.variables.set(memory, "Late summary.", { expectedRevision: 0 }),
    ConflictError,
  );
  await assert.rejects(
    user.variables.set(memory, "x".repeat(513)),
    refusal(400, "end_user_variable_value_too_long"),
  );
  const cleared = await user.variables.unset(memory, { expectedRevision: 1 });
  assert.deepEqual(cleared, { name: memory, value: null, revision: 2 });

  await assert.rejects(
    user.variables.patch({ set: { [style]: "playful", [memory]: "x".repeat(513) } }),
    refusal(400, "end_user_variable_value_too_long"),
  );
  assert.equal((await user.variables.list()).find((entry) => entry.name === style)?.value, null);
  const patched = await user.variables.patch({ set: { [style]: "playful", [memory]: "" } });
  assert.deepEqual(
    patched.filter((entry) => entry.name === style || entry.name === memory),
    [
      { name: memory, value: "", revision: 3 },
      { name: style, value: "playful", revision: 1 },
    ],
  );

  const foreign = new OrganizationClient({ baseUrl, apiKey: foreignApiKey });
  await assert.rejects(foreign.user(userId).variables.list(), refusal(404, "resource_not_found"));
  await assert.rejects(
    foreign.endUserVariables.get(memory),
    refusal(404, "end_user_variable_not_found"),
  );
});
