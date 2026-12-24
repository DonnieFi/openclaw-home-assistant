![OpenClaw Home Assistant, the Gateway plugin for Home Assistant Assist](docs/assets/openclaw-home-assistant-banner.jpg)

# OpenClaw Home Assistant

**OpenClaw Gateway plugin · DonnieFi v0.0.7 source baseline** · [Install](docs/INSTALL.md) · [Changes](docs/RELEASE-NOTES.md) · [Acknowledgments](THIRD_PARTY_NOTICES.md)

Use an existing OpenClaw agent in Home Assistant Assist. This plugin runs on the **OpenClaw Gateway** and pairs with the matching [DonnieFi OpenClaw Assist Bridge](https://github.com/DonnieFi/openclaw-assist-bridge) in Home Assistant. It has no separate listener and does not replace the agent or its native tool policy.

## What it adds

- Sends Assist turns to an explicitly selected agent and returns its replies to HA. Home Assistant still owns pipelines, device exposure and playback.
- Supports text conversation and optional OpenClaw-backed speech. Keep HA’s existing STT and TTS if you prefer. FFmpeg on the Gateway is only needed for OpenClaw-backed TTS.
- Offers scoped pairing, persistent or per-conversation sessions, and optional caller forwarding. The optional server-owned `runPolicy` narrows shared-device turns on its explicitly supported host version.
- Works independently of Sovereign Voice and [oc-family-pack](https://github.com/DonnieFi/oc-family-pack). Family Pack can use a signed-in HA account in an isolated per-conversation session. Speaker hints do not grant calendar access. Family Pack’s declared OpenClaw host range does not overlap this pair’s declared Gateway peers. Co-installation is not a qualified release configuration.

## Using a Sovereign Voice puck

[Speaker greetings and ring colours](https://github.com/DonnieFi/sovereign-voice/blob/main/docs/speaker-replies.md)
are applied in Home Assistant after the agent answers. No Gateway prompt,
voice profile or session change is needed. Keep the speaker mapping and
reply key on the speech host and in Home Assistant. A greeting does not
identify a signed-in caller or authorize private reads.

## Install the DonnieFi pair

1. Build a local plugin archive from the reviewed v0.0.7 source and install it as described in the [Gateway installation guide](docs/INSTALL.md). The npm tooling packages it locally and does not publish it to a registry.
2. Select an existing agent and enable the conversation hook in your Gateway configuration. Do not replace your full config with the example.
3. Install the matching [HA-side bridge v0.0.7](https://github.com/DonnieFi/openclaw-assist-bridge/blob/main/docs/INSTALL.md), issue a one-use pairing code, then configure one test Assist pipeline.

```json
{
  "plugins": {
    "entries": {
      "openclaw-home-assistant": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true },
        "config": { "agentId": "your-existing-agent" }
      }
    }
  }
}
```

The package declares OpenClaw 2026.10.3, 2026.10.10, 2026.12.6-beta.1 and 2026.12.7 peers. The household `runPolicy` accepts only **2026.12.6-beta.1** and **2026.12.7**. See [compatibility and evidence boundaries](docs/COMPATIBILITY.md), [configuration](docs/PRODUCT.md) and [protocol](docs/PROTOCOL.md). Version 0.0.7 preserves session targets across idle recovery and bounds job replay. It retains protocol 1.2 and the existing pairing.

## Verify locally

```sh
node scripts/validate-package.mjs
npm test
npm pack --ignore-scripts --dry-run
```

See [logging and diagnostics](docs/LOGGING.md) for troubleshooting and [native Assist](docs/NATIVE-ASSIST.md) for control permissions. A paired HA instance does not confer a user’s Gateway admin authority.

## Acknowledgments

This fork retains the upstream code and MIT notice of **Seth Ratner’s [homeassistant-assist](https://github.com/lordratner/homeassistant-assist)**. Thanks also to **Vito / VACInc**, **Marvin**, and **Michał Zaniewicz** for their work on the wider Sovereign Voice stack and to the community projects reviewed during the original bridge design. [Full acknowledgments and disposition](THIRD_PARTY_NOTICES.md) · [MIT license](LICENSE)
