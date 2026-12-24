/** UPSTREAM-DRAFT dispatch seam, NOT a complete household privacy boundary.
 * Public GetReplyOptions on the two tested December builds provides toolsAllow,
 * skillFilter and bootstrapContextMode. October support is not assumed.
 * Bootstrap/prompt hooks, standing intents, private native resume state and
 * live caller/Family Pack authorization still require independent proof.
 */
import { JobError } from "./jobs.mjs";
import { policySessionError } from "./session-bindings.mjs";

export const RUN_POLICY_HOST_VERSION = "2026.12.6-beta.1";
const supportedHosts = new Set([RUN_POLICY_HOST_VERSION, "2026.12.7"]);

export function assertRunPolicyHost(profile, version) {
  if (profile.runPolicy && !supportedHosts.has(version))
    throw new JobError("run_policy_host_unsupported");
}

export function runPolicyReplyOptions(profile, version, { target, mode, principal, conversationId, audience }) {
  if (!profile.runPolicy) return {};
  assertRunPolicyHost(profile, version);
  const error = policySessionError({ ...profile, profileId: profile.id },
    { target, mode, principal, haConversationId: conversationId, audience });
  if (error || !target || !principal || !conversationId) throw new JobError(error ?? "run_policy_session_forbidden");
  // Fresh arrays for each dispatch: SDK ownership/mutation must not change the
  // frozen server profile or affect the next turn. Empty arrays stay explicit.
  return { toolsAllow: [...profile.runPolicy.toolsAllow], skillFilter: [...profile.runPolicy.skillFilter],
    bootstrapContextMode: "lightweight" };
}
