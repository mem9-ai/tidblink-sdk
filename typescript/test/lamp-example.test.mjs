import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";
import { TurnWaitTimeoutError } from "../dist/index.js";
import { createLampBackend, memoryStore } from "../examples/lamp-backend.mjs";
import { backendServer } from "./support/backend-server.mjs";

/** The lamp's tools every SDK's lamp example declares: examples/lamp/tools.json. */
const lampToolDeclarations = JSON.parse(
  await readFile(new URL("../../examples/lamp/tools.json", import.meta.url), "utf8"),
);

const apiKey = "ti_org_lamp_" + "x".repeat(43);
const servers = [];
const clients = [];
after(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await Promise.all(servers.map((server) => server.close()));
});

/** A core stand-in: records messages in `peer.log`, answers attach and detach. */
const start = async ({ respond, ...options } = {}) => {
  let count = 0;
  const server = await backendServer({
    ...options,
    onConnection: (peer) => {
      const index = count++;
      peer.log = [];
      options.onConnection?.(peer);
      void (async () => {
        for (;;) {
          const message = await peer.next();
          peer.log.push(message);
          const answer =
            (await respond?.(message, peer, index)) ??
            (message.method === "session.attach"
              ? { result: { generation: 4, cursor: "10" } }
              : message.method === "session.detach"
                ? { result: {} }
                : undefined);
          if (answer && answer !== "silent")
            peer.send({ jsonrpc: "2.0", id: message.id, ...answer });
        }
      })();
    },
  });
  servers.push(server);
  return server;
};
const clientFor = (server) => {
  const client = new OrganizationClient({ baseUrl: server.baseUrl, apiKey });
  clients.push(client);
  return client;
};
const sessionOf = (server, sessionId = "sess_1") =>
  clientFor(server).user("user_1").session(sessionId);
const until = async (predicate, timeoutMs = 5000) => {
  const end = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await delay(10);
  }
};
const at = "2026-11-13T00:00:00.000Z";
const done = "2026-11-13T00:00:02.000Z";
const receipt = (overrides = {}) => ({
  inputId: "msg_1",
  sequence: 1,
  kind: "message",
  mode: "started",
  turnId: "turn_1",
  message: { id: "um_1", role: "user", content: "Too bright", createdAt: at },
  createdAt: at,
  appliedAt: null,
  rejection: null,
  result: { status: "running", completedAt: null },
  ...overrides,
});
const settled = (overrides = {}) =>
  receipt({ appliedAt: at, result: { status: "succeeded", completedAt: done }, ...overrides });
const savedTurn = {
  id: "turn_1",
  sessionId: "sess_1",
  status: "succeeded",
  billingTag: null,
  userMessage: { id: "um_1", role: "user", content: "Too bright", sessionId: "sess_1", turnId: "turn_1", createdAt: at },
  operations: [],
  assistantMessage: { id: "am_1", role: "assistant", content: "Dimmed to 40%.", sessionId: "sess_1", turnId: "turn_1", createdAt: done },
  createdAt: at,
  completedAt: done,
};
const json = (res, value, status = 200) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
/** REST of the stand-in core: the settled interaction and its saved Turn. */
const rest = (calls, interaction = settled()) => (req, res) => {
  calls.push(`${req.method} ${req.url}`);
  if (req.url.endsWith("/turns/turn_1")) return json(res, { turn: savedTurn });
  if (req.url.includes("/interactions/")) return json(res, { interaction });
  res.writeHead(404).end();
};
const turnEvent = (cursor, type, event, payload, turnId = "turn_1") => ({
  jsonrpc: "2.0",
  method: "session.event",
  params: {
    sessionId: "sess_1",
    cursor,
    event: {
      type,
      sessionId: "sess_1",
      turnId,
      createdAt: at,
      data: { event, turnId, sessionId: "sess_1", seq: Number(cursor), createdAt: at, payload },
    },
  },
});
const draft = (cursor, text, turnId) =>
  turnEvent(cursor, "agent.session.turn.output_text.snapshot", "assistant_draft", { text }, turnId);
const finished = (cursor, turnId) =>
  turnEvent(cursor, "agent.session.turn.completed", "turn_finished", { status: "succeeded" }, turnId);
const idle = (cursor, turnId = "turn_1") => ({
  jsonrpc: "2.0",
  method: "session.event",
  params: {
    sessionId: "sess_1",
    cursor,
    event: {
      type: "agent.session.idle",
      sessionId: "sess_1",
      turnId,
      createdAt: done,
      data: { id: `idle_${cursor}`, turnId, createdAt: done },
    },
  },
});
const methodOf = (peer, method) => peer.log.filter((m) => m.method === method);


const grant = {
  websocketUrl: "wss://voice.example/realtime/ws",
  connectToken: "rct_" + "a".repeat(43),
  connectTokenExpiresAt: "2026-11-13T00:01:00.000Z",
};
const lampServer = (respond) =>
  start({
    respond,
    http: async (req, res) => {
      for await (const _ of req) {
      }
      if (req.url.endsWith("/realtime"))
        return json(res, { error: { code: "realtime_connection_live", message: "Live" } }, 409);
      if (req.url.endsWith("/connect-tokens")) return json(res, grant, 201);
      return rest([])(req, res);
    },
  });
const fakeLamps = (onlineIds) => {
  const requests = [];
  const sent = [];
  return {
    requests,
    sent,
    isOnline: (id) => onlineIds.has(id),
    request: async (id, command, args) => {
      requests.push([id, command, args]);
      return { on: true, brightness: args.brightness ?? 100, colorTemp: 4000 };
    },
    send: (id, topic, payload) => sent.push([id, topic, payload]),
  };
};
const boundStore = async () => {
  const store = memoryStore();
  await store.bind("lamp-1", { userId: "user_1", sessionId: "sess_1" });
  await store.saveCursor("lamp-1", "7");
  return store;
};
const toolCall = (callId, name, args) => ({
  jsonrpc: "2.0",
  method: "tool.call",
  params: {
    callId,
    sessionId: "sess_1",
    userId: "user_1",
    turnId: "turn_1",
    name,
    arguments: args,
    claimBy: new Date(Date.now() + 5000).toISOString(),
    deadlineAt: new Date(Date.now() + 60000).toISOString(),
  },
});
const templates = { standard: "template_standard", pro: "template_pro" };
const backends = [];
after(() => Promise.all(backends.map((backend) => backend.close())));
const lampBackend = async (server, device, store) => {
  const backend = createLampBackend({
    baseUrl: server.baseUrl,
    organizationApiKey: apiKey,
    templates,
    device,
    store: store ?? (await boundStore()),
  });
  backends.push(backend);
  return backend;
};

test("an online lamp's Session declares the lamp's tools and forwards their calls to the lamp", async (t) => {
  const server = await lampServer((message) =>
    message.method === "tool.claim"
      ? { result: { claimed: true } }
      : message.method === "tool.result"
        ? {
            result:
              message.params.callId === "call_late"
                ? { accepted: false, reason: "call_settled" }
                : { accepted: true },
          }
        : undefined,
  );
  const warn = t.mock.method(console, "warn", () => {});
  const device = fakeLamps(new Set(["lamp-1"]));
  const backend = await lampBackend(server, device);
  await backend.onDeviceOnline("lamp-1");
  const peer = server.peers[0];
  const attach = methodOf(peer, "session.attach")[0].params;
  assert.equal(attach.cursor, "7");
  assert.deepEqual(attach.tools, lampToolDeclarations);
  peer.send(toolCall("call_1", "set_light", { brightness: 40 }));
  await until(() => methodOf(peer, "tool.result").length === 1);
  assert.deepEqual(device.requests, [["lamp-1", "set_light", { brightness: 40 }]]);
  assert.deepEqual(methodOf(peer, "tool.result")[0].params, {
    callId: "call_1",
    output: "The lamp is on at 40% and 4000 K",
  });
  // The lamp answered after the Turn was cancelled: the core refuses the result.
  // It is logged, and the backend and the lamp's connection carry on.
  peer.send(toolCall("call_late", "get_status", {}));
  await until(() => warn.mock.callCount() === 1);
  assert.match(warn.mock.calls[0].arguments[0], /lamp-1 .*call_late after it was settled/);
  // The lamp drops off the device channel: its tools fail at once.
  device.isOnline = () => false;
  peer.send(toolCall("call_2", "get_status", {}));
  await until(() => methodOf(peer, "tool.result").length === 3);
  assert.deepEqual(methodOf(peer, "tool.result")[2].params, {
    callId: "call_2",
    error: { message: "The lamp is offline" },
  });
  await backend.onDeviceOffline("lamp-1");
  assert.equal(methodOf(peer, "session.detach").length, 1);
});

test("typing while the lamp is not connected here uses a temporary observing connection; talking hands the lamp a voice grant", async () => {
  const server = await lampServer((message, peer) => {
    if (message.method !== "session.send") return undefined;
    setTimeout(() => {
      peer.send(finished("20"));
      peer.send(idle("21"));
    }, 10);
    return { result: { interaction: receipt(), replayed: false } };
  });
  const device = fakeLamps(new Set());
  const store = await boundStore();
  const backend = await lampBackend(server, device, store);
  assert.equal(
    await backend.onAppMessage("lamp-1", "Too bright", { clientEventId: "msg_1" }),
    "Dimmed to 40%.",
  );
  const peer = server.peers[0];
  assert.deepEqual(
    peer.log.map((message) => message.method),
    ["session.attach", "session.send", "session.detach"],
  );
  // Observing, without tools or cursor: it never takes the lamp's Session from
  // another process that executes it, and leaves the lamp's cursor alone.
  assert.deepEqual(methodOf(peer, "session.attach")[0].params, {
    userId: "user_1",
    sessionId: "sess_1",
    kind: "observing",
  });
  assert.equal(await store.cursor("lamp-1"), "7");
  await assert.rejects(backend.onDeviceWantsToTalk("lamp-1"), /not online/);
  await backend.onDeviceOnline("lamp-1");
  const attach = methodOf(peer, "session.attach")[1].params;
  assert.equal(attach.kind, undefined);
  assert.equal(attach.cursor, "7");
  assert.deepEqual(await backend.onDeviceWantsToTalk("lamp-1"), grant);
  assert.deepEqual(device.sent, [["lamp-1", "voice_grant", grant]]);
});

test("a typed message whose Turn outlasts the wait fails with its inputId; sending it again returns the answer", { timeout: 10_000 }, async () => {
  let sends = 0;
  // The Turn is still running when the first wait ends; the core deduplicates
  // the second send, by which time the Turn has finished.
  const server = await lampServer((message) =>
    message.method !== "session.send"
      ? undefined
      : sends++ === 0
        ? { result: { interaction: receipt(), replayed: false } }
        : { result: { interaction: settled(), replayed: true } },
  );
  const backend = await lampBackend(server, fakeLamps(new Set()));
  const error = await backend
    .onAppMessage("lamp-1", "Too bright", { clientEventId: "msg_1", timeoutMs: 100 })
    .then(() => assert.fail("the wait should end first"), (thrown) => thrown);
  assert.ok(error instanceof TurnWaitTimeoutError);
  assert.equal(error.inputId, "msg_1");
  assert.equal(
    await backend.onAppMessage("lamp-1", "Too bright", { clientEventId: error.inputId }),
    "Dimmed to 40%.",
  );
  const sent = server.peers.flatMap((peer) => methodOf(peer, "session.send"));
  assert.deepEqual(
    sent.map((message) => message.params.clientEventId),
    ["msg_1", "msg_1"],
  );
});

test("a lamp that another process took over is no longer online here", async () => {
  const server = await lampServer();
  const backend = await lampBackend(server, fakeLamps(new Set(["lamp-1"])));
  await backend.onDeviceOnline("lamp-1");
  server.peers[0].send({
    jsonrpc: "2.0",
    method: "session.detached",
    params: { sessionId: "sess_1", reason: "superseded" },
  });
  await delay(50);
  await assert.rejects(backend.onDeviceWantsToTalk("lamp-1"), /not online/);
  await assert.rejects(backend.onDeviceOnline("lamp-unbound"), /not bound/);
});

test("a lamp's Session starts on its model's Template and switches Template when the model changes", async () => {
  const calls = [];
  const server = await start({
    http: async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ method: req.method, url: req.url, key: req.headers["idempotency-key"], body });
      if (req.url.endsWith("/users"))
        return json(res, { user: { userId: "user_1", externalId: body.externalId } }, 201);
      if (req.url.endsWith("/users/user_1/sessions")) {
        res.setHeader("etag", '"session-v1"');
        return json(res, { session: { sessionId: "sess_1", template: { templateId: body.agentTemplateId } } }, 201);
      }
      if (req.url.endsWith("/sessions/sess_1/template-switches"))
        return json(res, {
          receipt: {
            commandId: "cmd_1",
            sessionId: "sess_1",
            agentTemplateId: body.agentTemplateId,
            configurationEpoch: 1,
            status: "pending",
            handoffTurnId: "turn_handoff",
            createdAt: at,
          },
        }, 202);
      res.writeHead(404).end();
    },
  });
  const store = memoryStore();
  const backend = await lampBackend(server, fakeLamps(new Set()), store);

  await assert.rejects(backend.bindDevice("app-user-1", "lamp-1", "mini"), /Unknown lamp model mini/);
  assert.equal(calls.length, 0);
  assert.equal(await backend.bindDevice("app-user-1", "lamp-1", "standard"), "sess_1");
  assert.deepEqual(await store.binding("lamp-1"), { userId: "user_1", sessionId: "sess_1" });
  const created = calls.find((call) => call.url.endsWith("/sessions"));
  assert.equal(created.key, "lamp.lamp-1");
  assert.equal(created.body.agentTemplateId, "template_standard");

  await assert.rejects(backend.changeModel("lamp-1", "mini"), /Unknown lamp model mini/);
  const receipt = await backend.changeModel("lamp-1", "pro", { changeId: "upgrade-1" });
  assert.equal(receipt.status, "pending");
  assert.equal(receipt.handoffTurnId, "turn_handoff");
  const switched = calls.at(-1);
  assert.match(switched.url, /\/sessions\/sess_1\/template-switches$/);
  assert.equal(switched.key, "lamp.lamp-1.upgrade-1");
  assert.deepEqual(switched.body, { agentTemplateId: "template_pro" });
  await assert.rejects(backend.changeModel("lamp-unbound", "pro"), /not bound/);
});
