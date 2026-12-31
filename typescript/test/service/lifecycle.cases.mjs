import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { OrganizationClient, TiDBLinkApiError, ConflictError } from "@tidblink/server";
import { createSessionWorkflow } from "@tidblink/server/examples/create-session.mjs";

const baseUrl = process.env.SDK_SERVICE_URL;
const templateId = process.env.SDK_TEMPLATE_ID;
const otherTemplateId = process.env.SDK_OTHER_TEMPLATE_ID;
assert(
  baseUrl && templateId && otherTemplateId,
  "Run through npm run test:service",
);
const user = new OrganizationClient({
  baseUrl,
  apiKey: process.env.SDK_ORGANIZATION_KEY,
}).user(process.env.SDK_USER_ID);
const stranger = new OrganizationClient({
  baseUrl,
  apiKey: process.env.SDK_ORGANIZATION_KEY,
}).user(process.env.SDK_FOREIGN_USER_ID);
const foreignOrg = new OrganizationClient({
  baseUrl,
  apiKey: process.env.SDK_FOREIGN_ORGANIZATION_KEY,
});
const refusal = (status, code) => (error) =>
  error instanceof TiDBLinkApiError &&
  error.status === status &&
  error.code === code &&
  !!error.requestId;

/** The Session released its last Turn (agent.session.idle): the next Turn or switch may start. */
const untilIdle = async (session) => {
  const end = Date.now() + 15000;
  for (;;) {
    await session.refresh();
    if (session.data.activeTurnId === null) return;
    if (Date.now() > end) throw new Error("The Session did not release its Turn");
    await delay(25);
  }
};

test("the installed SDK selects Templates and creates Sessions with Session options", async () => {
  const templates = [];
  let cursor;
  do {
    const page = await user.listAgentTemplates({
      limit: 1,
      ...(cursor ? { cursor } : {}),
    });
    templates.push(...page.templates);
    if (!page.hasMore) {
      assert.equal(page.nextCursor, null);
      break;
    }
    assert(page.nextCursor);
    assert.notEqual(cursor, page.nextCursor);
    cursor = page.nextCursor;
  } while (cursor);
  assert(templates.some((t) => t.agentTemplateId === templateId));
  assert(templates.some((t) => t.agentTemplateId === otherTemplateId));
  assert(templates.every((t) => /^[0-9a-f]{64}$/.test(t.contentDigest)));
  const models = await user.listModels();
  assert(models.models.every((m) => m.availability === "available"));
  assert(models.models.some((m) => m.model === models.defaultModel));
  assert.equal(models.effectiveDefaultModel, models.defaultModel);
  const input = {
    templateId,
    idempotencyKey: randomUUID(),
    additionalInstructions: "  Concise\r\nanswers.  ",
    sandbox: { profileId: null, workingDirectory: "work" },
  };
  const first = await user.createSession(input);
  const recovered = await user.createSession(input);
  const second = await user.createSession({
    ...input,
    idempotencyKey: randomUUID(),
  });
  assert.equal(recovered.id, first.id);
  assert.notEqual(second.id, first.id);
  assert.equal(first.data.template.templateId, templateId);
  assert.equal(first.model, models.defaultModel);
  await assert.rejects(
    user.createSession({ ...input, templateId: otherTemplateId }),
    refusal(409, "session_creation_conflict"),
  );
  await assert.rejects(
    user.createSession({
      templateId,
      idempotencyKey: randomUUID(),
      additionalInstructions: "中".repeat(1366),
    }),
    refusal(400, "validation_error"),
  );
  const other = await user.createSession({
    templateId: otherTemplateId,
    idempotencyKey: randomUUID(),
    additionalInstructions: null,
  });
  assert.equal(other.data.template.templateId, otherTemplateId);
  const onTemplate = await user.listSessions({ templateId, limit: 200 });
  assert(onTemplate.sessions.some((item) => item.id === first.id));
  assert(onTemplate.sessions.every((item) => item.data.template.templateId === templateId));
  const onOther = await user.listSessions({ templateId: otherTemplateId, limit: 200 });
  assert.deepEqual(
    onOther.sessions.map((item) => item.id).filter((id) => id === first.id),
    [],
  );
  assert(onOther.sessions.some((item) => item.id === other.id));
  await assert.rejects(
    stranger.getSession(first.id),
    refusal(404, "session_not_found"),
  );
  const foreignHandle = stranger.session("missing");
  await assert.rejects(
    foreignHandle.refresh(),
    refusal(404, "session_not_found"),
  );
  await assert.rejects(
    foreignOrg
      .user(process.env.SDK_USER_ID)
      .createSession({ templateId, idempotencyKey: randomUUID() }),
    (error) => error instanceof TiDBLinkApiError && error.status === 404,
  );
});

test("a thinking setting applies to a switchable model, and a model that always thinks refuses off", async () => {
  const { models } = await user.listModels();
  for (const item of models)
    assert.equal(item.supportsThinking, item.thinking === "switchable");
  const [switchable, always, none] = ["switchable", "always", "none"].map(
    (kind) => models.find((item) => item.thinking === kind).model,
  );
  const create = (options) =>
    user.createSession({ templateId, idempotencyKey: randomUUID(), ...options });
  const alwaysThinks = (error) =>
    refusal(409, "thinking_unsupported")(error) &&
    error instanceof ConflictError &&
    /always thinks/.test(error.message);

  for (const [model, setting, thinking] of [
    [switchable, {}, "off"],
    [switchable, { thinking: "on" }, "on"],
    [switchable, { thinking: "off" }, "off"],
    [always, {}, "on"],
    [always, { thinking: "on" }, "on"],
    [none, {}, "off"],
    [none, { thinking: "off" }, "off"],
  ])
    assert.equal((await create({ model, ...setting })).data.thinking, thinking);
  await assert.rejects(create({ model: always, thinking: "off" }), alwaysThinks);
  await assert.rejects(
    create({ model: none, thinking: "on" }),
    refusal(409, "thinking_unsupported"),
  );

  const session = await create({ model: switchable, thinking: "on" });
  assert.equal(session.data.thinking, "on");
  await session.setModel(none);
  assert.equal(session.data.thinking, "off");
  await assert.rejects(
    session.setThinking("on"),
    refusal(409, "thinking_unsupported"),
  );
  await session.setModel(always);
  assert.equal(session.data.thinking, "on");
  await assert.rejects(session.setThinking("off"), alwaysThinks);
  // The setting from before both models applies again.
  await session.setModel(switchable);
  assert.equal(session.data.thinking, "on");
  await session.setThinking("off");
  assert.equal((await user.getSession(session.id)).data.thinking, "off");

  // Without a setting, passing through a model that always thinks leaves none.
  const unset = await create({ model: switchable });
  await unset.setModel(always);
  assert.equal(unset.data.thinking, "on");
  await unset.setModel(switchable);
  assert.equal(unset.data.thinking, "off");
  assert.equal((await user.getSession(unset.id)).data.thinking, "off");
});

test("owned Sessions preserve creation identity, paging, conditional model edits, names and tags", async () => {
  const models = await user.listModels();
  const model = models.effectiveDefaultModel;
  const nextModel = models.effectiveAllowedModels.find((id) => id !== model);
  assert(nextModel, "Controlled release must serve two models");
  const options = {
    templateId,
    idempotencyKey: randomUUID(),
    model,
    billingTag: { key: "customer", value: "one" },
  };
  const session = await user.createSession(options);
  assert.equal((await user.createSession(options)).id, session.id);
  assert.equal(session.data.template.templateId, templateId);
  const digest = session.data.template.contentDigest;
  await assert.rejects(
    user.createSession({ ...options, model: nextModel }),
    refusal(409, "session_creation_conflict"),
  );
  const stale = await user.getSession(session.id);
  await session.setModel(nextModel);
  assert.equal(session.model, nextModel);
  await assert.rejects(
    stale.setModel(model),
    (error) => error instanceof ConflictError && error.status === 412,
  );
  assert.equal(stale.model, model);
  assert.equal((await user.getSession(session.id)).model, nextModel);
  // Creation identity retains the original requested model even after selection changes.
  assert.equal((await user.createSession(options)).id, session.id);
  await session.suggestName({
    userText: "Plan a trip",
    assistantText: "Choose the destination",
  });
  assert(session.data.name);
  assert.equal(
    (await user.getSession(session.id)).data.name,
    session.data.name,
  );
  await session.rename("  Customer conversation  ");
  assert.equal(session.data.name, "Customer conversation");
  await session.setBillingTag({ key: "customer", value: "two" });
  assert.deepEqual(session.data.billingTag, { key: "customer", value: "two" });
  await session.setBillingTag(null);
  await session.setModel(model);
  assert.equal((await user.getSession(session.id)).data.billingTag, null);
  const later = await user.createSession({
    templateId,
    idempotencyKey: randomUUID(),
  });
  assert.equal(
    (await user.getSession(session.id)).data.template.contentDigest,
    digest,
  );
  const firstPage = await user.listSessions({ limit: 1 });
  assert.equal(firstPage.hasMore, true);
  assert(firstPage.nextCursor);
  const secondPage = await user.listSessions({
    limit: 1,
    cursor: firstPage.nextCursor,
  });
  assert.notEqual(secondPage.sessions[0].id, firstPage.sessions[0].id);
  await assert.rejects(
    stranger.listSessions({ cursor: firstPage.nextCursor }),
    (error) => error instanceof TiDBLinkApiError && error.status === 400,
  );
  await assert.rejects(
    stranger.getSession(session.id),
    refusal(404, "session_not_found"),
  );
  await assert.rejects(
    stranger.session(session.id).rename("foreign"),
    refusal(404, "session_not_found"),
  );
  const retained = await user.getSession(session.id);
  assert.equal(retained.data.template.contentDigest, digest);
  await retained.rename("Retained conversation");
  assert.equal(
    (await user.getSession(session.id)).data.name,
    "Retained conversation",
  );
  await later.delete();
  assert.equal(later.data.status, "deleted");
  await assert.rejects(
    user.getSession(later.id),
    refusal(404, "session_not_found"),
  );
});

test("the installed SDK deletes a Session once its Turn ended, and a repeated deletion or creation answers without purged content", async () => {
  const creation = { templateId, idempotencyKey: randomUUID() };
  const session = await user.createSession(creation);
  const { inputId } = await session.submitMessage({
    clientEventId: randomUUID(),
    text: "SDK_FIXTURE_PAUSE before the deletion",
  });
  const end = Date.now() + 15000;
  while ((await session.refresh()).data.activeTurnId === null) {
    if (Date.now() > end) throw new Error("The Turn did not start");
    await delay(25);
  }
  await assert.rejects(
    session.delete(),
    (error) =>
      error instanceof ConflictError &&
      refusal(409, "session_has_active_turn")(error),
  );
  await session.waitForResult(inputId, { timeoutMs: 15000, pollIntervalMs: 25 });
  await untilIdle(session);
  const deleted = (await session.delete()).data;
  assert.equal(deleted.status, "deleted");
  assert(deleted.deletedAt);
  assert.deepEqual((await session.delete()).data, deleted);
  const repeated = await user.createSession(creation);
  assert.equal(repeated.id, session.id);
  assert.equal(repeated.data.status, "deleted");
  for (const read of [
    () => user.getSession(session.id),
    () => session.history(),
    () => session.files.read("note.txt"),
  ])
    await assert.rejects(read(), refusal(404, "session_not_found"));

  // The fixture deleted this Session and ran its purge.
  const purged = user.session(process.env.SDK_PURGED_SESSION_ID);
  await purged.delete();
  assert.equal(purged.data.status, "deleted");
  assert.equal(purged.data.template, null);
  assert.equal(purged.data.configurationEpoch, null);
  const recreated = await user.createSession({
    templateId,
    idempotencyKey: process.env.SDK_PURGED_SESSION_KEY,
  });
  assert.equal(recreated.id, purged.id);
  assert.deepEqual(recreated.data, purged.data);
});

test("the installed Template-to-Session example is runnable and recoverable without message execution", async () => {
  const options = {
    baseUrl,
    organizationApiKey: process.env.SDK_ORGANIZATION_KEY,
    userId: process.env.SDK_USER_ID,
    templateId,
    sessionCreationKey: randomUUID(),
  };
  const first = await createSessionWorkflow(options);
  const second = await createSessionWorkflow(options);
  assert.equal(first.session.id, second.session.id);
  assert.equal(
    (await user.getSession(first.session.id)).data.template.templateId,
    templateId,
  );
  const executable = fileURLToPath(
    import.meta.resolve("@tidblink/server/examples/create-session.mjs"),
  );
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    [executable],
    {
      env: {
        ...process.env,
        AGENT_SERVICE_URL: baseUrl,
        ORGANIZATION_API_KEY: options.organizationApiKey,
        END_USER_ID: options.userId,
        TEMPLATE_ID: options.templateId,
        SESSION_CREATION_KEY: options.sessionCreationKey,
      },
    },
  );
  assert.equal(JSON.parse(stdout).sessionId, first.session.id);
  assert(!(stdout + stderr).includes(options.organizationApiKey));
});

test("the installed SDK switches an idle Session's Template, through a Handoff Turn once it has history", async () => {
  // Both fixture Templates are creatable for this owner (first case); the
  // acknowledgment keeps the case independent of their Session Recall setting.
  const ack = { acknowledgeSessionRecall: true };
  const session = await user.createSession({
    templateId,
    idempotencyKey: randomUUID(),
  });
  // Without incorporated history the switch commits at once.
  const direct = { templateId: otherTemplateId, idempotencyKey: randomUUID(), ...ack };
  const first = await session.switchTemplate(direct);
  assert.equal(first.status, "succeeded");
  assert.equal(first.sessionId, session.id);
  assert.equal(first.agentTemplateId, otherTemplateId);
  assert.equal(first.configurationEpoch, 2);
  assert.equal(first.handoffTurnId, undefined);
  assert.deepEqual(await session.switchTemplate(direct), first);
  await assert.rejects(
    session.switchTemplate({ ...direct, templateId }),
    refusal(409, "idempotency_key_reused"),
  );
  await session.refresh();
  assert.equal(session.data.template.templateId, otherTemplateId);
  assert.equal(session.data.configurationEpoch, 2);
  const same = await session.switchTemplate({
    templateId: otherTemplateId,
    idempotencyKey: randomUUID(),
    ...ack,
  });
  assert.equal(same.status, "unchanged");
  assert.equal(same.configurationEpoch, 2);

  // The controlled model holds any Turn whose prompt carries this marker for
  // two seconds, so the Handoff Turn stays running while refusals are checked.
  await session.turn(
    { clientEventId: randomUUID(), text: "SDK_FIXTURE_PAUSE before the switch" },
    { timeoutMs: 15000, pollIntervalMs: 25 },
  );
  // The Turn's result is visible before the Session releases it.
  await untilIdle(session);
  const back = { templateId, idempotencyKey: randomUUID(), ...ack };
  const pending = await session.switchTemplate(back);
  assert.equal(pending.status, "pending");
  assert(pending.handoffTurnId);
  await assert.rejects(
    session.submitMessage({ clientEventId: randomUUID(), text: "During the switch" }),
    refusal(409, "session_switch_in_progress"),
  );
  await assert.rejects(
    session.switchTemplate({ ...back, idempotencyKey: randomUUID() }),
    refusal(409, "session_switch_in_progress"),
  );
  assert.equal((await user.getSession(session.id)).data.switching, true);

  // Follow the Handoff Turn, not the switch command.
  const deadline = Date.now() + 30000;
  let handoff = await session.getTurn(pending.handoffTurnId);
  while (handoff.status === "running" && Date.now() < deadline) {
    await delay(100);
    handoff = await session.getTurn(pending.handoffTurnId);
  }
  assert.equal(handoff.kind, "template_handoff");
  assert.equal(handoff.agentTemplateId, templateId);
  assert.equal(handoff.status, "succeeded", JSON.stringify(handoff));
  await session.refresh();
  assert.equal(session.data.switching, false);
  assert.equal(session.data.template.templateId, templateId);
  assert.equal(session.data.configurationEpoch, 3);
  // A lost response is recovered with the same key and input: the latest receipt.
  const recovered = await session.switchTemplate(back);
  assert.equal(recovered.status, "succeeded");
  assert.equal(recovered.commandId, pending.commandId);
  assert.equal(recovered.handoffTurnId, pending.handoffTurnId);
  assert.equal(recovered.configurationEpoch, 3);
  await assert.rejects(
    stranger.session(session.id).switchTemplate({
      templateId: otherTemplateId,
      idempotencyKey: randomUUID(),
    }),
    refusal(404, "session_not_found"),
  );
});
