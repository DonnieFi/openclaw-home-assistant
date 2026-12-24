import test from "node:test";
import assert from "node:assert/strict";
import { OpenClawHost } from "../src/openclaw-host.mjs";
import { AssistTools } from "../src/assist-tools.mjs";
import { VoiceContinuation, CONTINUATION_BINDING } from "../src/voice-continuation.mjs";
import { VoiceRunControls } from "../src/run-controls.mjs";

test("session inspection prefers public async reads and retains latest semantics", async () => {
  const seen = [];
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture" }, api: { runtime: { agent: { session: {
      getSessionEntryAsync: async (params) => { seen.push(params); await Promise.resolve(); return { sessionId: "new", lifecycleRevision: "r2" }; },
      getSessionEntry: () => { throw Error("deprecated sync API must not run"); },
    } } } },
  });
  assert.deepEqual(await host.inspectSession("fixture", "agent:fixture:synthetic"), {
    key: "agent:fixture:synthetic", sessionId: "new", lifecycleRevision: "r2", previousSessionId: null,
  });
  assert.deepEqual(seen, [{ agentId: "fixture", sessionKey: "agent:fixture:synthetic", readConsistency: "latest" }]);
  assert.equal(await host.inspectSession("other", "agent:other:synthetic"), undefined);
  assert.equal(seen.length, 1);
});

test("October synchronous-only hosts remain compatible with async caller contract", async () => {
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture" }, api: { runtime: { agent: { session: {
      getSessionEntry: () => ({ sessionId: "legacy" }),
    } } } },
  });
  assert.equal((await host.inspectSession("fixture", "agent:fixture:synthetic")).sessionId, "legacy");
});

test("failed async session reads never fall back to potentially stale synchronous state", async () => {
  let fallbackCalls = 0;
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture" }, api: { runtime: { agent: { session: {
      getSessionEntryAsync: async () => { throw Error("latest_read_failed"); },
      getSessionEntry: () => { fallbackCalls++; return { sessionId: "old" }; },
    } } } },
  });
  await assert.rejects(host.inspectSession("fixture", "agent:fixture:synthetic"), /latest_read_failed/);
  assert.equal(fallbackCalls, 0);
});

test("async locked-model check rejects before owner preference commit", async () => {
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture" }, model: () => ({ provider: "p", id: "different" }),
    api: { runtime: { agent: { session: {
      getSessionEntryAsync: async () => ({ sessionId: "x", modelSelectionLocked: true, modelProvider: "p", model: "locked" }),
    } } } },
  });
  await assert.rejects(host.assertSessionModel("agent:fixture:synthetic", {}), /session_model_locked/);
});

test("a stale physical session at dispatch blocks work and releases run state", async () => {
  const target = { key: "agent:fixture:synthetic", sessionId: "original" };
  let dispatches = 0;
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture", conversation: {} }, storePath: "unused",
    assist: new AssistTools(), continuation: new VoiceContinuation(), controls: new VoiceRunControls(), observers: new Map(),
    model: () => undefined, inspectSession: async () => target,
    api: { runtime: {
      agent: { session: { runWithWorkAdmission: async (_options, run) => run(new AbortController().signal),
        getSessionEntryAsync: async () => ({ sessionId: "replacement" }) } },
      channel: { inbound: { dispatch: async () => { dispatches++; } } },
    } },
  });
  await assert.rejects(host.runTurn({ target, principal: "client", conversationId: "synthetic", text: "Test",
    runId: "race", signal: new AbortController().signal, emit: async () => {} }), /session_changed/);
  assert.equal(dispatches, 0);
  assert.equal(host.observers.size, 0);
  assert.equal(host.controls.activeCount, 0);
  host.close();
});

// Contract-level negative. Native locked harness creation has a separate gate;
// this does not pretend a mocked session record is native lock acceptance.
test("host rejects conflicting locked model before dispatch and leaves session preferences intact", async () => {
  const target = { key: "agent:fixture:locked", sessionId: "physical" };
  const entry = Object.freeze({ sessionId: target.sessionId, modelSelectionLocked: true, providerOverride: "native", modelOverride: "locked" });
  let dispatches = 0;
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture", conversation: {} }, storePath: "unused",
    assist: new AssistTools(), continuation: new VoiceContinuation(), controls: new VoiceRunControls(), observers: new Map(), model: () => ({ provider: "native", id: "other" }),
    inspectSession: async () => target,
    api: { runtime: {
      agent: { session: { runWithWorkAdmission: async (_options, run) => run(new AbortController().signal), getSessionEntry: () => entry } },
      channel: { inbound: { dispatch: async () => { dispatches++; } } },
    } },
  });
  await assert.rejects(host.runTurn({ target, principal: "client", conversationId: "ha-chat", text: "Do not run",
    runId: "locked-proof", signal: new AbortController().signal, emit: async () => {} }), /session_model_locked/);
  assert.equal(dispatches, 0);
  assert.equal(entry.modelOverride, "locked");
  assert.equal(host.observers.size, 0);
  host.close();
});

test("voice clarification reaches result and terminal; next answer resets and failed dispatch retires tool", async () => {
  const target = { key: "agent:fixture:voice", sessionId: "physical" };
  let mode = "clarify", capturedTool, capturedContext;
  const continuation = new VoiceContinuation();
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture", conversation: {} }, storePath: "unused",
    assist: new AssistTools(), continuation, controls: new VoiceRunControls(), observers: new Map(), model: () => undefined,
    inspectSession: async () => target, context: () => ({}),
    api: { runtime: {
      agent: { session: { runWithWorkAdmission: async (_options, run) => run(new AbortController().signal), getSessionEntry: () => ({ sessionId: target.sessionId }) } },
      channel: { inbound: { dispatch: async ({ ctxPayload, delivery }) => {
        capturedContext = { agentId: "fixture", sessionKey: target.key, sessionId: target.sessionId,
          toolBindings: ctxPayload.GatewayRunToolBindings };
        assert.ok(capturedContext.toolBindings[CONTINUATION_BINDING]);
        capturedTool = continuation.factory(capturedContext);
        if (mode !== "answer") await capturedTool.execute("decision", { continue_conversation: true });
        if (mode === "fail") throw Error("dispatch failed");
        await delivery.deliver({ text: mode === "clarify" ? "Which room?" : "Done." }, { kind: "final" });
      } } },
    } },
  });
  const args = { target, principal: "client", conversationId: "ha-chat", text: "test",
    signal: new AbortController().signal, emit: async () => {} };
  const question = await host.runTurn({ ...args, runId: "first" });
  assert.equal(question.result.continue_conversation, true);
  assert.equal(question.terminal.continue_conversation, true);
  assert.equal(continuation.factory(capturedContext), null);
  await assert.rejects(capturedTool.execute("late", { continue_conversation: true }), /voice_turn_closed/);
  mode = "answer";
  const answer = await host.runTurn({ ...args, runId: "second" });
  assert.equal(answer.result.continue_conversation, false);
  assert.equal(answer.terminal.continue_conversation, false);
  mode = "fail";
  await assert.rejects(host.runTurn({ ...args, runId: "failed" }), /dispatch failed/);
  await assert.rejects(capturedTool.execute("late", { continue_conversation: true }), /voice_turn_closed/);
  host.close();
});

test("host dispatches directly without wrapping inbound dispatch in runWithWorkAdmission", async () => {
  const target = { key: "agent:fixture:direct", sessionId: "physical" };
  let outerAdmitted = false;
  let dispatched = 0;
  let capturedDispatch;
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture", conversation: {} }, storePath: "unused",
    assist: new AssistTools(), continuation: new VoiceContinuation(), controls: new VoiceRunControls(),
    observers: new Map(), model: () => undefined,
    inspectSession: async () => target, context: () => ({}),
    api: { runtime: {
      version: "2026.12.6-beta.1",
      agent: { session: {
        runWithWorkAdmission: async () => { outerAdmitted = true; throw new Error("must not nest"); },
        getSessionEntryAsync: async () => ({ sessionId: target.sessionId }),
      } },
      channel: { inbound: { dispatch: async (params) => {
        dispatched++;
        capturedDispatch = params;
        await params.delivery.deliver({ text: "Pong." }, { kind: "final" });
      } } },
    } },
  });
  const outcome = await host.runTurn({ target, principal: "client", conversationId: "ha-chat",
    text: "ping", runId: "direct-proof", signal: new AbortController().signal, emit: async () => {} });
  assert.equal(outerAdmitted, false);
  assert.equal(dispatched, 1);
  assert.equal(capturedDispatch.replyOptions.sourceReplyDeliveryMode, "automatic");
  assert.equal(outcome.result.text, "Pong.");
  host.close();
});

test("host distinguishes private HA users from presentation hints and shared callers", () => {
  const host = Object.assign(Object.create(OpenClawHost.prototype), {
    profile: { agentId: "fixture" },
    api: { runtime: { channel: { inbound: { buildContext: (ctx) => ctx } } } },
  });
  const context = (caller, bound = false) =>
    host.context("agent:fixture:ha:1", "hi", "paired-client", "conv-1", "msg-1", undefined, caller, bound);
  const account = { kind: "ha_user", id: "sample-account" };
  assert.equal(context(account, true).sender.id, "ha_session_user:sample-account");
  assert.equal(context(account).sender.id, "paired-client");
  assert.equal(context({ kind: "speaker", id: "sample-label" }).sender.id, "ha_speaker_hint:sample-label");
  assert.equal(context(undefined).from, "home-assistant:paired-client");
});
