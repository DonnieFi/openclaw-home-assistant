/** Closed, credential-free configuration for one Home Assistant agent profile. */
import { resolveTtsConfig } from "openclaw/plugin-sdk/tts-runtime";
import { fingerprint } from "./request-identity.mjs";
export class ProfileError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const object = (value, keys) => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key))) throw new ProfileError("invalid_profile_fields");
  return value;
};
const optional = (value, max = 512) => {
  if (value === undefined || value === "inherit") return undefined;
  if (typeof value !== "string" || !value || value.trim() !== value || value.length > max)
    throw new ProfileError("invalid_profile_value");
  return value;
};
const pick = (value, keys) => Object.fromEntries(keys.flatMap((key) => value?.[key] === undefined ? [] : [[key, value[key]]]));

// UPSTREAM-DRAFT: operator-authored dispatch controls, never request overrides.
// Deliberately accept exact canonical names, not policy groups, globs or aliases.
const policyNames = (value, pattern, code) => {
  if (!Array.isArray(value) || value.length > 128 ||
      [...value].some((name) => typeof name !== "string" || !pattern.test(name)) ||
      new Set(value).size !== value.length) throw new ProfileError(code);
  return Object.freeze([...value]);
};
const resolveRunPolicy = (raw) => {
  if (raw === undefined) return undefined;
  object(raw, ["toolsAllow", "skillFilter", "bootstrapContextMode"]);
  const toolsAllow = policyNames(raw.toolsAllow, /^[a-z][a-z0-9_]{0,127}$/, "invalid_run_policy_tools");
  // These are SDK policy aliases rather than exact runtime tool names at the
  // pinned host version. Group selectors also fail the grammar above.
  if (toolsAllow.some((name) => ["bash", "cron", "tool_call", "canvas", "update_plan"].includes(name)))
    throw new ProfileError("invalid_run_policy_tools");
  const skillFilter = policyNames(raw.skillFilter, /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/, "invalid_run_policy_skills");
  if (raw.bootstrapContextMode !== "lightweight") throw new ProfileError("invalid_run_policy_bootstrap");
  return Object.freeze({ toolsAllow, skillFilter, bootstrapContextMode: "lightweight" });
};

export function resolveProfile(raw, { cfg, agentIds, normalizeThinking }) {
  object(raw, ["agentId", "persistentSession", "conversation", "stt", "tts", "languages", "defaultLanguage", "runPolicy"]);
  const agentId = optional(raw.agentId, 128);
  if (!agentId || !agentIds.includes(agentId)) throw new ProfileError("selected_agent_not_found");
  const conversation = object(raw.conversation ?? {}, ["model", "thinking", "fast"]);
  const stt = object(raw.stt ?? {}, ["provider", "model", "language", "batch", "languages", "defaultLanguage"]);
  const tts = object(raw.tts ?? {}, ["provider", "model", "voice", "languages", "defaultLanguage"]);
  const speech = (stage, keys, requireProvider = false) => {
    const result = {};
    for (const key of keys) {
      const value = optional(stage[key]);
      if (value !== undefined) result[key] = value;
    }
    if (requireProvider && result.model && !result.provider) throw new ProfileError("stt_provider_required_for_model");
    return result;
  };
  const batch = stt.batch === undefined ? undefined :
    Object.freeze(speech(object(stt.batch, ["provider", "model"]), ["provider", "model"], true));
  const model = optional(conversation.model);
  const thinking = optional(conversation.thinking, 32);
  if (thinking && normalizeThinking(thinking) !== thinking) throw new ProfileError("invalid_thinking_level");
  const fast = conversation.fast === "inherit" ? undefined : conversation.fast;
  if (fast !== undefined && ![true, false, "auto", "ultrafast"].includes(fast)) throw new ProfileError("invalid_fast_mode");
  const languageSettings = (stage, fallback) => {
    if (fallback && stage.languages === undefined && stage.defaultLanguage === undefined) return {};
    const values = stage.languages ?? fallback?.languages ?? ["en"];
    if (!Array.isArray(values) || !values.length || values.length > 100 || values.some((v) =>
      typeof v !== "string" || v.length > 32 || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v)))
      throw new ProfileError("invalid_languages");
    const preferred = stage.defaultLanguage ?? (values.includes(fallback?.defaultLanguage) ? fallback.defaultLanguage : values[0]);
    if (!values.includes(preferred)) throw new ProfileError("invalid_default_language");
    return { languages: Object.freeze([...new Set(values)]), defaultLanguage: preferred };
  };
  const languages = languageSettings(raw);
  const persistentSession = optional(raw.persistentSession);
  const runPolicy = resolveRunPolicy(raw.runPolicy);
  if (runPolicy && persistentSession) throw new ProfileError("run_policy_persistent_session_forbidden");
  if (persistentSession && !persistentSession.startsWith("agent:" + agentId + ":"))
    throw new ProfileError("persistent_agent_mismatch");
  const profile = { id: "default", agentId, ...(persistentSession ? { persistentSession } : {}),
    ...(runPolicy ? { runPolicy } : {}),
    conversation: { ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(fast === undefined ? {} : { fast }) },
    stt: { ...speech(stt, ["provider", "model", "language"], true), ...languageSettings(stt, languages),
      ...(batch ? { batch } : {}) },
    tts: { ...speech(tts, ["provider", "model", "voice"]), ...languageSettings(tts, languages) },
    ...languages };
  // Hash only voice-relevant, non-secret authored settings, not resolved keys.
  const resolved = resolveTtsConfig(cfg, { agentId, channelId: "openclaw-home-assistant" });
  const effective = resolved.rawConfig ?? cfg.tts ?? {};
  const provider = profile.tts.provider ?? effective.provider;
  const providerFields = ["responseFormat", "outputFormat", "speed", "languageCode",
    ...(profile.tts.voice ? [] : ["voice", "voiceId"]), ...(profile.tts.model ? [] : ["model", "modelId"])];
  const nativeFacts = {
    agent: pick(cfg.agents?.entries?.[agentId], ["model", "voiceModel", "thinkingDefault", "fastMode"]),
    defaults: pick(cfg.agents?.defaults, ["model", "voiceModel", "thinkingDefault", "fastMode"]),
    tts: { ...pick(effective, ["persona"]), ...(provider ? { provider } : {}),
      providers: Object.fromEntries(Object.entries(effective.providers ?? {})
        .filter(([id]) => !provider || provider === id)
        .map(([id, value]) => [id, pick(value, providerFields)])) },
    audio: pick(cfg.tools?.media?.audio, ["enabled", "preferredModel", "language"]),
    audioModels: (cfg.tools?.media?.models ?? []).map((value) => pick(value, ["provider", "model", "capabilities"])),
  };
  profile.revision = fingerprint({ schema: 1, profile, nativeFacts });
  Object.freeze(profile.conversation); Object.freeze(profile.stt); Object.freeze(profile.tts);
  return Object.freeze(profile);
}
