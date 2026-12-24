# Install the DonnieFi Gateway plugin

Use the **DonnieFi v0.0.7** source pair, with the [matching Home Assistant integration](https://github.com/DonnieFi/openclaw-assist-bridge/blob/main/docs/INSTALL.md). Both use protocol **1.2**. The plugin ID, HA integration domain, existing entities and pairing do not change.

## Build and install from source

1. Use a clean checkout of this repository at the reviewed revision with version `0.0.7` in both `package.json` and `openclaw.plugin.json`. Record the commit and retain the previous working package and configuration for rollback.
2. On a build host with Node 24 or newer, validate the source and create the local archive. This does not publish an npm package.

   ```sh
   node scripts/validate-package.mjs
   npm pack --ignore-scripts
   sha256sum donniefi-openclaw-home-assistant-0.0.7.tgz
   ```

3. If you transfer the archive, verify that its SHA-256 matches. For a new archive-based installation on the Gateway host, install without enabling yet.

   ```sh
   openclaw plugins install --no-enable ./donniefi-openclaw-home-assistant-0.0.7.tgz
   ```

   If you already use a managed source path, update that installation through the same lifecycle instead of creating a second copy with the same plugin ID. Keep the existing allow/deny configuration and state.
4. Merge the [agent configuration example](../README.md#install-the-donniefi-pair). Choose an existing `agentId` and enable `hooks.allowConversationAccess` to use conversation. Validate and activate the plugin through the Gateway’s normal lifecycle. Provider credentials remain in the host’s native configuration.
5. Verify the loaded version and `openclaw_home_assistant.status` before changing an Assist pipeline. If using OpenClaw-backed TTS, confirm FFmpeg is available. Home Assistant-native speech engines do not require it on the Gateway.

## Pair and test

Install the matching [HA bridge](https://github.com/DonnieFi/openclaw-assist-bridge/blob/main/docs/INSTALL.md). For a new connection, a Gateway administrator can issue a short-lived one-use code.

```sh
openclaw gateway call openclaw_home_assistant.pairing.issue --params '{"label":"Home Assistant"}' --json
```

Enter the Gateway base URL and code in Home Assistant. Do not enter the Gateway admin credential in HA. Select a test pipeline and check a text turn first, then test a spoken turn or native satellite follow-up if you use it. Some realtime speech capabilities depend on the selected host and provider. See [compatibility](COMPATIBILITY.md), [speech reliability](SPEECH-RELIABILITY.md) and [diagnostics](LOGGING.md).

## Upgrade and rollback

Keep the existing config entry, paired credential, and persistent state. Quiesce active turns, replace the package using its existing install method and verify the loaded version. If rollback is needed, restore the last working source and config and verify the pairing and test pipeline. Keep private household voice reads off when rolling back to a pair without caller-bound history. If a turn was interrupted after acceptance, recover its status before considering a retry.

## Public upstream and credits

[Seth Ratner’s upstream plugin](https://github.com/lordratner/homeassistant-assist) has its own public releases and installation instructions. Its archives do not contain the DonnieFi changes. [Provenance and acknowledgments](../THIRD_PARTY_NOTICES.md)

### Household conversation settings

Select an explicit agent. For a shared satellite use `per_conversation` and omit `persistentSession`. With `runPolicy` the Gateway advertises only that mode and requires either OpenClaw 2026.12.6-beta.1 or 2026.12.7. Supply exact tool and skill lists and lightweight bootstrap. Empty lists stay empty. A paired client with a speaker label still has guest access to personal data. Check host compatibility independently before enabling optional household plugins.

Speech stages inherit the profile language list unless overridden. A stage can choose its own default from its list. Both primary and batch STT require a provider when selecting a model. Leave speech settings inherited when HA handles speech.
