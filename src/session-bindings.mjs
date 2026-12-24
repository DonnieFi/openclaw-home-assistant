/** OC-owned session routing. Host operations must enforce the selected agent policy.
 * A state transaction is durable before a handle is returned. History itself stays OC-owned.
 */
import { createHash, randomUUID } from "node:crypto";

const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const conversationReservation = (namespace, principal, conversationId, audience) =>
  audience ? hash(namespace, principal, conversationId, audience) : hash(namespace, principal, conversationId);
export const conversationSessionKey = ({ agentId, profileId, principal, haConversationId, audience }) =>
  "agent:" + agentId + ":openclaw-home-assistant:" +
    conversationReservation(hash("voice-v1", agentId, profileId), principal, haConversationId, audience);
export function policySessionError({ agentId, profileId, persistentSession }, binding) {
  if (binding.mode !== "per_conversation") return "run_policy_requires_per_conversation";
  if (persistentSession || (binding.target &&
      binding.target.key !== conversationSessionKey({ ...binding, agentId, profileId })))
    return "run_policy_session_forbidden";
}
const audienceFor = (caller) => caller?.kind === "ha_user" ? hash("ha-user", caller.id) : undefined;
const requireId = (value) => {
  if (typeof value !== "string" || !value || value.length > 512 || value.trim() !== value)
    throw new TypeError("invalid_identity");
};
const sameTarget = (a, b) => a && b && a.key === b.key && a.sessionId === b.sessionId &&
  a.lifecycleRevision === b.lifecycleRevision;

export class SessionBindingError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export class SessionBindings {
  constructor({ agentId, profileId, profileRevision, persistentSession, runPolicy, state, host,
    maxBindings = 1024, idleTtlMs = 900_000, clock = Date.now, diagnostics }) {
    [agentId, profileId, profileRevision].forEach(requireId);
    if (!Number.isInteger(maxBindings) || maxBindings < 1 || idleTtlMs <= 0) throw new TypeError("invalid_limits");
    Object.assign(this, { agentId, profileId, profileRevision, persistentSession, runPolicy,
      state, host, maxBindings, idleTtlMs, clock, diagnostics });
    // Revision changes invalidate handles, but cannot silently rebind the persistent history.
    this.namespace = hash("voice-v1", agentId, profileId);
  }

  async open({ principal, haConversationId, mode, caller }) {
    [principal, haConversationId].forEach(requireId);
    if (!["persistent", "per_conversation"].includes(mode)) throw new SessionBindingError("invalid_mode");
    this.#assertPolicy({ mode });
    const audience = mode === "per_conversation" ? audienceFor(caller) : undefined;
    return this.state.transaction(async (all) => {
      const scope = all[this.namespace] ??= { persistent: null, conversations: {} };
      const key = audience ? hash(principal, haConversationId, audience) : hash(principal, haConversationId);
      const retired = scope.retired ??= {};
      const thread = hash(principal, haConversationId);
      // Audience-specific keys allow distinct per-user histories for one HA
      // chat. They must not permit the same chat to become shared on expiry.
      if (mode === "persistent" && (Object.values(scope.conversations).some((entry) =>
          entry.principal === principal && entry.haConversationId === haConversationId && entry.audience) ||
          Object.values(retired).some((entry) => entry.thread === thread)))
        throw new SessionBindingError("conversation_mode_conflict");
      let binding = scope.conversations[key] ?? retired[key];
      let reopenedTarget;
      if (binding) {
        if (binding.mode !== mode) throw new SessionBindingError("conversation_mode_conflict");
        if (binding.mode === "persistent" && !sameTarget(binding.target, scope.persistent))
          throw new SessionBindingError("persistent_binding_changed");
        // A native satellite can reuse its HA chat ID after a voice-profile
        // change or timeout. Rotate only this transport handle, not its history.
        // Validate the original target even when profile/TTL checks would fail.
        await this.#assertTarget(binding.target);
        if (mode === "persistent" && this.persistentSession && binding.target.key !== this.persistentSession)
          throw new SessionBindingError("persistent_binding_changed");
        if (binding.handle && binding.profileRevision === this.profileRevision && binding.expires > this.clock()) {
          this.diagnostics?.event("bindings", "open", "reused", { mode }, "info");
          binding.expires = this.clock() + this.idleTtlMs;
          return this.#public(binding);
        }
        reopenedTarget = structuredClone(binding.target);
        this.diagnostics?.event("bindings", "open", "rotated", { mode,
          reason: binding.handle && binding.profileRevision !== this.profileRevision ? "profile_changed" : "conversation_expired" }, "info");
      }
      // Keep a bounded continuity record, without a usable handle, when
      // reclaiming idle leases. An unrelated open must not erase the fence.
      const now = this.clock();
      delete retired[key];
      for (const [id, value] of Object.entries(scope.conversations)) {
        if (value.expires > now) continue;
        if (id !== key) retired[id] = { mode: value.mode, target: value.target,
          ...(value.audience ? { thread: hash(value.principal, value.haConversationId) } : {}) };
        delete scope.conversations[id];
      }
      const keys = Object.keys(retired);
      for (const id of keys.slice(0, Math.max(0, keys.length - this.maxBindings))) delete retired[id];
      if (!scope.conversations[key] && Object.keys(scope.conversations).length >= this.maxBindings)
        throw new SessionBindingError("conversation_capacity");
      let target = reopenedTarget;
      if (!target && mode === "persistent") {
        target = scope.persistent;
        if (target && this.persistentSession && target.key !== this.persistentSession) {
          // An explicit owner config selection is a new target, not a reason
          // to create a replacement or rewrite anyone's native session.
          target = await this.host.inspectSession(this.agentId, this.persistentSession);
          this.#validateTarget(target);
          scope.persistent = structuredClone(target);
        }
        if (!target) {
          target = this.persistentSession
            ? await this.host.inspectSession(this.agentId, this.persistentSession)
            : await this.host.createSession({ agentId: this.agentId,
              idempotencyKey: hash(this.namespace, "persistent"), label: "Voice persistent" });
          this.#validateTarget(target);
          scope.persistent = structuredClone(target);
        }
        const current = await this.host.inspectSession(this.agentId, target.key);
        if (current && current.key === target.key && current.previousSessionId === target.sessionId && current.sessionId !== target.sessionId) {
          // Proven native reset/rollover lineage, same logical target. Existing
          // HA conversations retain their old physical target and must end.
          target = current;
          this.#validateTarget(target);
          scope.persistent = structuredClone(target);
        }
      } else if (!target) {
        target = await this.host.createSession({ agentId: this.agentId,
          idempotencyKey: conversationReservation(this.namespace, principal, haConversationId, audience), label: "Voice conversation" });
        this.#validateTarget(target);
      }
      binding = { handle: randomUUID(), principal, haConversationId, mode,
        profileRevision: this.profileRevision, target: structuredClone(target),
        expires: this.clock() + this.idleTtlMs, ...(audience ? { audience } : {}) };
      await this.#assertBinding(binding);
      scope.conversations[key] = binding;
      this.diagnostics?.event("bindings", "open", "committing", { mode });
      return this.#public(binding);
    });
  }

  async resolve(principal, handle, caller) {
    [principal, handle].forEach(requireId);
    return this.state.transaction(async (all) => {
      const scope = all[this.namespace];
      const binding = Object.values(scope?.conversations ?? {})
        .find((value) => value.handle === handle && value.principal === principal);
      if (!binding || (binding.audience && binding.audience !== audienceFor(caller)))
        throw new SessionBindingError("conversation_not_found");
      if (binding.mode === "persistent" && !sameTarget(binding.target, scope.persistent))
        throw new SessionBindingError("persistent_binding_changed");
      await this.#assertBinding(binding);
      binding.expires = this.clock() + this.idleTtlMs;
      // Internal only: transport callers must receive #public(), never raw OC keys.
      return structuredClone(binding);
    });
  }

  async close(principal, handle) {
    return this.state.transaction(async (all) => {
      const scope = all[this.namespace];
      if (!scope) return false;
      const found = Object.entries(scope.conversations)
        .find(([, value]) => value.handle === handle && value.principal === principal);
      if (!found) return false;
      delete scope.conversations[found[0]];
      return true;
    });
  }

  async describePersistent(includeTarget = false) {
    const target = await this.state.read((all) => all[this.namespace]?.persistent ?? null);
    if (!target) return { status: this.persistentSession ? "explicit_unvalidated" : "auto_pending", binding_revision: "unbound",
      ...(includeTarget && this.persistentSession ? { session_key: this.persistentSession } : {}) };
    const current = await this.host.inspectSession(this.agentId, target.key);
    return { status: sameTarget(target, current) ? "bound" : current?.previousSessionId === target.sessionId ? "rollover_pending" : "rebind_required",
      binding_revision: hash(target.key, target.sessionId, target.lifecycleRevision),
      ...(includeTarget ? { session_key: target.key } : {}) };
  }

  async rebindPersistent({ expectedRevision, sessionKey }) {
    this.#assertPolicy({ mode: "persistent" });
    if (this.persistentSession && sessionKey !== this.persistentSession)
      throw new SessionBindingError("configured_persistent_target_mismatch");
    return this.state.transaction(async (all) => {
      const scope = all[this.namespace] ??= { persistent: null, conversations: {} };
      const prior = scope.persistent;
      const revision = prior ? hash(prior.key, prior.sessionId, prior.lifecycleRevision) : "unbound";
      if (expectedRevision !== revision) throw new SessionBindingError("stale_persistent_binding");
      const target = await this.host.inspectSession(this.agentId, sessionKey);
      this.#validateTarget(target);
      scope.persistent = structuredClone(target);
      return { status: "bound", session_key: target.key,
        binding_revision: hash(target.key, target.sessionId, target.lifecycleRevision) };
    });
  }

  #validateTarget(target) {
    if (!target || typeof target.sessionId !== "string" || !target.sessionId ||
        typeof target.lifecycleRevision !== "string" || !target.lifecycleRevision ||
        !target.key?.startsWith("agent:" + this.agentId + ":"))
      throw new SessionBindingError("invalid_session_target");
  }

  async #assertBinding(binding) {
    this.#assertPolicy(binding);
    if (binding.profileRevision !== this.profileRevision)
      throw new SessionBindingError("profile_changed");
    if (binding.expires <= this.clock()) throw new SessionBindingError("conversation_expired");
    await this.#assertTarget(binding.target);
  }

  #assertPolicy(binding) {
    const error = this.runPolicy && policySessionError(this, binding);
    if (error) throw new SessionBindingError(error);
  }

  async #assertTarget(target) {
    this.#validateTarget(target);
    const current = await this.host.inspectSession(this.agentId, target.key);
    if (!sameTarget(current, target)) throw new SessionBindingError("session_missing_or_replaced");
  }

  #public(binding) {
    return { conversation_handle: binding.handle, mode: binding.mode,
      profile_revision: binding.profileRevision, agent_id: this.agentId };
  }
}
