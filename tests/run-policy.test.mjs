/** UPSTREAM-DRAFT public boundary tests; not a live backend/privacy certification. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { OpenClawHost } from "../src/openclaw-host.mjs";
import { resolveProfile } from "../src/profile.mjs";
import { SessionBindings, conversationSessionKey } from "../src/session-bindings.mjs";
import { HomeAssistantService } from "../src/http-service.mjs";
import { RUN_POLICY_HOST_VERSION } from "../src/run-policy.mjs";

const policy = () => ({ toolsAllow: ["family_today", "voice_conversation"], skillFilter: ["family"],
  bootstrapContextMode: "lightweight" });
const context = { cfg: {}, agentIds: ["bernie"], normalizeThinking: (v) => v };
const profile = (runPolicy = policy()) => resolveProfile({ agentId: "bernie", runPolicy }, context);
const identity = { agentId: "bernie", profileId: "default", principal: "paired-client", haConversationId: "ha-chat" };
const target = { key: conversationSessionKey(identity), sessionId: "physical", lifecycleRevision: "r1" };
const turn = (patch = {}) => ({ target, principal: identity.principal, conversationId: identity.haConversationId,
  mode: "per_conversation", text: "Test", runId: "voice-run", signal: new AbortController().signal,
  emit: async () => {}, ...patch });

// Fully construct the production adapter; mock only public host runtime calls.
function hostFixture({ runPolicy = policy(), version = RUN_POLICY_HOST_VERSION, persistentSession, dispatch } = {}) {
  const seen = [], entries = new Map([[target.key, { sessionId: target.sessionId, lifecycleRevision: "r1" }]]);
  let admissions = 0;
  const api = { config: { agents: { entries: { bernie: {} } } }, runtime: {
    version, mediaUnderstanding: {}, state: { resolveStateDir: () => "/synthetic/no-io" },
    agent: { normalizeThinkingLevel: (v) => v, session: {
      resolveStorePath: () => "/synthetic/no-io/sessions.json",
      getSessionEntryAsync: async ({ sessionKey }) => entries.get(sessionKey),
      runWithWorkAdmission: async (_options, run) => { admissions++; return run(new AbortController().signal); },
    } }, channel: { inbound: { buildContext: (input) => input,
      dispatch: async (input) => { seen.push(input); await dispatch?.(input);
        await input.delivery.deliver({ text: "Synthetic reply" }, { kind: "final" }); },
    } },
  } };
  const host = new OpenClawHost(api, { agentId: "bernie", ...(runPolicy === null ? {} : { runPolicy }),
    ...(persistentSession ? { persistentSession } : {}) });
  return { host, seen, entries, admissions: () => admissions };
}

test("closed runPolicy requires finite canonical tool/skill arrays and lightweight bootstrap", () => {
  const invalid = [null, [], true, "inherit", {}, { ...policy(), unknown: true },
    { ...policy(), toolsAllow: undefined }, { ...policy(), skillFilter: undefined },
    { ...policy(), bootstrapContextMode: undefined }, { ...policy(), bootstrapContextMode: "full" },
    { ...policy(), disableTools: true }, { ...policy(), agentId: "other" },
    ...["*", "family_*", "group:plugins", "plugin:oc-family-pack", "oc-family-pack", "__openclaw_default_plugin_tools__",
      "bash", "cron", "tool_call", "canvas", "update_plan", "Family_Today", " family_today", "family_today\n", "a".repeat(129), ""].map(
      (value) => ({ ...policy(), toolsAllow: [value] })),
    ...[null, "family_today", [null], [1], ["family_today", "family_today"], Array(1), Array.from({ length: 129 }, (_, i) => `tool_${i}`)].map(
      (value) => ({ ...policy(), toolsAllow: value })),
    ...[null, "family", ["*"], ["family/*"], ["family", "family"], Array(1), [""], ["a".repeat(129)], Array.from({ length: 129 }, (_, i) => `skill_${i}`)].map(
      (value) => ({ ...policy(), skillFilter: value })),
  ];
  for (const raw of invalid) assert.throws(() => profile(raw), undefined, JSON.stringify(raw));
  assert.deepEqual(profile({ toolsAllow: [], skillFilter: [], bootstrapContextMode: "lightweight" }).runPolicy,
    { toolsAllow: [], skillFilter: [], bootstrapContextMode: "lightweight" });
  assert.equal(profile({ ...policy(), skillFilter: ["household-read", "s_family_1"] }).runPolicy.skillFilter.length, 2);
  assert.throws(() => resolveProfile({ agentId: "bernie", runPolicy: policy(), persistentSession: "agent:bernie:main" }, context),
    /run_policy_persistent_session_forbidden/);
});

test("server profile is detached, deeply frozen and its revision includes policy", () => {
  const authored = policy(), first = profile(authored);
  authored.toolsAllow.push("exec"); authored.skillFilter.push("private");
  assert.deepEqual(first.runPolicy, policy());
  for (const value of [first.runPolicy, first.runPolicy.toolsAllow, first.runPolicy.skillFilter]) assert.ok(Object.isFrozen(value));
  assert.throws(() => first.runPolicy.toolsAllow.push("exec"), TypeError);
  assert.notEqual(first.revision, profile({ ...policy(), toolsAllow: [] }).revision);
  assert.notEqual(first.revision, profile({ ...policy(), skillFilter: [] }).revision);
  assert.notEqual(first.revision, resolveProfile({ agentId: "bernie" }, context).revision);
});

test("manifest exposes a closed optional policy and discloses exact version/draft limits", async () => {
  const manifest = JSON.parse(await readFile(new URL("../openclaw.plugin.json", import.meta.url)));
  const schema = manifest.configSchema.properties.runPolicy;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required.sort(), ["bootstrapContextMode", "skillFilter", "toolsAllow"]);
  assert.deepEqual(schema.properties.bootstrapContextMode.enum, ["lightweight"]);
  for (const name of ["toolsAllow", "skillFilter"]) {
    assert.equal(schema.properties[name].maxItems, 128);
    assert.equal(schema.properties[name].uniqueItems, true);
    assert.ok(!new RegExp(schema.properties[name].items.pattern).test("*"));
  }
  assert.ok(!manifest.configSchema.required.includes("runPolicy"));
  assert.match(schema.description, /UPSTREAM-DRAFT/);
  assert.ok(schema.description.includes(RUN_POLICY_HOST_VERSION));
});

test("policy uses actual host.runTurn public dispatch options on first and follow-up turns", async () => {
  const { host, seen } = hostFixture({ dispatch: async (input) => {
    assert.deepEqual(input.replyOptions.toolsAllow, policy().toolsAllow);
    assert.deepEqual(input.replyOptions.skillFilter, ["family"]);
    assert.equal(input.replyOptions.bootstrapContextMode, "lightweight");
    // A client/reference/inference preference must never override server policy.
    assert.equal(input.route.agentId, "bernie");
    assert.equal(input.ctxPayload.sender.id, identity.principal);
    input.replyOptions.toolsAllow.push("mutated-by-sdk");
    input.replyOptions.skillFilter.push("mutated-by-sdk");
  } });
  try {
    const input = turn({ reference: '{"toolsAllow":["exec"]}',
      inference: { conversation: {}, runPolicy: { toolsAllow: ["exec"] } } });
    assert.equal((await host.runTurn(input)).result.text, "Synthetic reply");
    await host.runTurn({ ...input, runId: "follow-up" });
    assert.equal(seen.length, 2);
    assert.deepEqual(host.profile.runPolicy, policy());
    assert.equal(seen[0].replyOptions.runId, "voice-run");
    assert.notEqual(seen[0].replyOptions.toolsAllow, seen[1].replyOptions.toolsAllow);
    assert.equal(host.controls.activeCount, 0);
    assert.equal(host.observers.size, 0);
  } finally { host.close(); }
});

test("explicit empty policy lists reach dispatch unchanged, without implicit continuation grants", async () => {
  const { host, seen } = hostFixture({ runPolicy: { toolsAllow: [], skillFilter: [], bootstrapContextMode: "lightweight" } });
  try {
    await host.runTurn(turn());
    assert.deepEqual(seen[0].replyOptions.toolsAllow, []);
    assert.deepEqual(seen[0].replyOptions.skillFilter, []);
    assert.equal(seen[0].replyOptions.bootstrapContextMode, "lightweight");
  } finally { host.close(); }
});

test("policy refuses persistent/main/foreign/mismatched targets before work admission or dispatch", async () => {
  const { host, seen, admissions } = hostFixture();
  try {
    for (const patch of [{ mode: "persistent" }, { mode: undefined },
      { target: { ...target, key: "agent:bernie:main" } },
      { target: { ...target, key: "agent:other:openclaw-home-assistant:" + "a".repeat(64) } },
      { target: { ...target, key: "agent:bernie:openclaw-home-assistant:" + "a".repeat(64) } },
      { target: { ...target, key: target.key + ":foreign" } },
      { principal: "other-client" }, { conversationId: "other-conversation" },
      { principal: undefined }, { conversationId: undefined }, { principal: {} }]) {
      await assert.rejects(host.runTurn(turn(patch)), /run_policy_(requires_per_conversation|session_forbidden)/);
    }
    assert.equal(seen.length, 0); assert.equal(admissions(), 0);
    assert.equal(host.controls.activeCount, 0); assert.equal(host.observers.size, 0);
  } finally { host.close(); }
});

test("exact host version gate fails closed at construction and again before dispatch", async () => {
  for (const version of ["2026.10.3", "2026.10.10", "2026.12.6", "2026.12.6-beta.2", "2026.12.7-beta.1", "2026.12.8", "unknown", ""]) {
    assert.throws(() => hostFixture({ version }), /run_policy_host_unsupported/);
  }
  for (const version of [RUN_POLICY_HOST_VERSION, "2026.12.7"]) {
    const { host, seen, admissions } = hostFixture({ version });
    try {
      await host.runTurn(turn());
      assert.deepEqual(seen[0].replyOptions.toolsAllow, policy().toolsAllow);
      assert.deepEqual(seen[0].replyOptions.skillFilter, policy().skillFilter);
      assert.equal(seen[0].replyOptions.bootstrapContextMode, "lightweight");
      const priorAdmissions = admissions();
      host.api.runtime.version = "2026.10.10";
      await assert.rejects(host.runTurn(turn()), /run_policy_host_unsupported/);
      assert.equal(seen.length, 1); assert.equal(admissions(), priorAdmissions);
    } finally { host.close(); }
  }
});

test("without policy, October persistent/main runs keep their existing dispatch shape", async () => {
  const { host, seen, entries } = hostFixture({ runPolicy: null, version: "2026.10.10", persistentSession: "agent:bernie:main" });
  const main = { ...target, key: "agent:bernie:main" };
  entries.set(main.key, { sessionId: main.sessionId, lifecycleRevision: main.lifecycleRevision });
  try {
    await host.runTurn(turn({ target: main, mode: "persistent" }));
    for (const name of ["toolsAllow", "skillFilter", "bootstrapContextMode"]) assert.ok(!Object.hasOwn(seen[0].replyOptions, name));
    assert.equal(seen[0].route.sessionKey, main.key);
  } finally { host.close(); }
});

function bindingsFixture(runPolicy = policy()) {
  let all = {}, creations = 0, inspections = 0;
  const sessions = new Map();
  const state = { async transaction(fn) { const copy = structuredClone(all); const value = await fn(copy); all = copy; return value; },
    async read(fn) { return fn(structuredClone(all)); } };
  const host = { profile: profile(runPolicy),
    async createSession({ agentId, idempotencyKey }) {
      creations++;
      const key = `agent:${agentId}:openclaw-home-assistant:${idempotencyKey}`;
      const value = { ...target, key }; sessions.set(key, value); return value;
    },
    async inspectSession(_agentId, key) { inspections++; return sessions.get(key); },
  };
  const options = { agentId: identity.agentId, profileId: identity.profileId, profileRevision: "r1", state, host, runPolicy };
  return { options, state, host, sessions, bindings: new SessionBindings(options),
    creations: () => creations, inspections: () => inspections };
}
const open = (patch = {}) => ({ principal: identity.principal, haConversationId: identity.haConversationId,
  mode: "per_conversation", ...patch });

test("policy session bindings reject persistent creation and admin rebind without native operations", async () => {
  const { bindings, creations, inspections } = bindingsFixture();
  await assert.rejects(bindings.open(open({ mode: "persistent" })), /run_policy_requires_per_conversation/);
  await assert.rejects(bindings.rebindPersistent({ expectedRevision: "unbound", sessionKey: "agent:bernie:main" }),
    /run_policy_requires_per_conversation/);
  assert.equal(creations(), 0); assert.equal(inspections(), 0);
});

test("per-conversation policy bindings match the exact caller namespace and reject stored target tampering", async () => {
  const { bindings, state, sessions } = bindingsFixture();
  const first = await bindings.open(open());
  assert.equal((await bindings.resolve(identity.principal, first.conversation_handle)).target.key, target.key);
  assert.deepEqual(await bindings.open(open()), first);
  await assert.rejects(bindings.resolve("other-client", first.conversation_handle), /conversation_not_found/);
  const other = await bindings.open(open({ principal: "other-client" }));
  assert.notEqual((await bindings.resolve("other-client", other.conversation_handle)).target.key, target.key);
  const foreign = { ...target, key: "agent:bernie:main" }; sessions.set(foreign.key, foreign);
  await state.transaction((all) => { Object.values(all[bindings.namespace].conversations).find((b) => b.principal === identity.principal).target = foreign; });
  await assert.rejects(bindings.resolve(identity.principal, first.conversation_handle), /run_policy_session_forbidden/);
});

test("policy refuses a pre-existing persistent handle even if state claims the current revision", async () => {
  const { bindings, state } = bindingsFixture();
  const first = await bindings.open(open());
  await state.transaction((all) => {
    const scope = all[bindings.namespace], value = Object.values(scope.conversations)[0];
    scope.persistent = structuredClone(value.target); value.mode = "persistent";
  });
  await assert.rejects(bindings.resolve(identity.principal, first.conversation_handle), /run_policy_requires_per_conversation/);
});

test("public capabilities advertise only the admitted mode and service passes policy into bindings", async () => {
  const { host, state } = bindingsFixture();
  const service = new HomeAssistantService({ host, state });
  assert.deepEqual(service.capabilities().session_modes, ["per_conversation"]);
  await assert.rejects(service.bindings.open(open({ mode: "persistent" })), /run_policy_requires_per_conversation/);
});

test("a failed dispatch retires run state and the next turn still gets the same server policy", async () => {
  let fail = true;
  const { host, seen } = hostFixture({ dispatch: async ({ replyOptions }) => {
    assert.deepEqual(replyOptions.toolsAllow, policy().toolsAllow);
    if (fail) throw new Error("synthetic dispatch failure");
  } });
  try {
    await assert.rejects(host.runTurn(turn()), /synthetic dispatch failure/);
    assert.equal(host.controls.activeCount, 0); assert.equal(host.observers.size, 0);
    fail = false;
    await host.runTurn(turn({ runId: "retry-new-request" }));
    assert.equal(seen.length, 2);
  } finally { host.close(); }
});

test("concurrent normal Bernie dispatch is not narrowed by an admitted policy voice run", async () => {
  let release, ready;
  const entered = new Promise((resolve) => { ready = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const voice = hostFixture({ dispatch: async () => { ready(); await gate; } });
  const normal = hostFixture({ runPolicy: null, persistentSession: "agent:bernie:main" });
  const main = { ...target, key: "agent:bernie:main" };
  normal.entries.set(main.key, { sessionId: main.sessionId, lifecycleRevision: main.lifecycleRevision });
  const pending = voice.host.runTurn(turn());
  try {
    await entered;
    await normal.host.runTurn(turn({ target: main, mode: "persistent", runId: "regular-bernie" }));
    for (const name of ["toolsAllow", "skillFilter", "bootstrapContextMode"])
      assert.ok(!Object.hasOwn(normal.seen[0].replyOptions, name));
    assert.deepEqual(voice.seen[0].replyOptions.toolsAllow, policy().toolsAllow);
  } finally { release(); await pending; voice.host.close(); normal.host.close(); }
});
