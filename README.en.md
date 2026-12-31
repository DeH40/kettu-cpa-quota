# CPA Quota for Kettu

[![Test](https://github.com/DeH40/kettu-cpa-quota/actions/workflows/test.yml/badge.svg)](https://github.com/DeH40/kettu-cpa-quota/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A local [Kettu](https://github.com/KettuAI/Kettu) plugin that shows the remaining quota of every **Codex** account in a **CLIProxyAPI (CPA) / CPA Manager Plus** pool under **Usage › Plan quotas**.

> Read-only. It never calls a model and never consumes quota.

## Features

- One card per enabled Codex account, with 5-hour and weekly windows.
- Reads `quota.signals` from `GET /v0/management/auth-files` (`X-Codex-Primary-*`, `X-Codex-Secondary-*`).
- Windows whose reset time has already passed are marked stale and their old percentage is hidden.
- Accounts without quota signals (for example Antigravity) are skipped; disabled Codex accounts are optional.
- The admin key is stored in Kettu's keychain and sent only to the CPA URL you configure.

## Requirements

- Kettu `>= 0.1.98` (tested with 0.2.1).
- CLIProxyAPI v8.x with CPA Manager Plus 1.x (tested with CLIProxyAPI v8.0.40 + CPAMP 1.14.9).
- The CPAMP site must expose `/v0/management/auth-files` to Kettu and accept the **CPAMP admin key**.

The key needed here is the **CPA Manager Plus admin key** (`cpamp_admin_key`), not a model API key and usually not the CPA Management Key.

## Install

1. Get the source: clone this repository, or use **Code → Download ZIP** on GitHub (source archives are also available under [Releases](https://github.com/DeH40/kettu-cpa-quota/releases)).
2. If you downloaded an archive, extract it first.
3. In Kettu open **Marketplace → Installed → Add → Folder or file**.
4. Pick the `kettu-cpa-quota` folder that contains `plugin.json`.
5. Select **CPA Quota** and install.

> Kettu 0.2.1 has incomplete support for importing plugin `.zip` files; selecting the extracted folder is recommended.

## Configure

| Setting | Required | Description |
| --- | --- | --- |
| CPA address | Yes | Root URL of your CPA / CPA Manager Plus site, e.g. `https://cpa.example.com` (no trailing slash). |
| CPAMP admin key | Yes | Admin key of CPA Manager Plus; stored locally in Kettu's keychain. |
| Show disabled accounts | No | Off by default. When enabled, disabled Codex accounts are shown too. |

Save, then open **Usage → Plan quotas**. The CPA group appears below your other subscriptions.

## How it works

The plugin declares a Kettu `quotaSource` (`id: cpa`) and handles `quota.read`:

```http
GET <CPA address>/v0/management/auth-files
Authorization: Bearer <CPAMP admin key>
Accept: application/json
```

For every account with `provider == "codex"` and non-empty `quota.signals`, it emits one Kettu quota card:

- `X-Codex-Primary-Used-Percent` / `-Reset-At` / `-Window-Minutes` → 5-hour window (`window: primary`)
- `X-Codex-Secondary-Used-Percent` / `-Reset-At` / `-Window-Minutes` → weekly window (`window: secondary`)
- `X-Codex-Plan-Type` → card tier label
- `quota.observed_at` → observation time. A window whose reset time is in the past gets `usedPercent: null` and makes the card `stale`.

The reply follows Kettu's external quota v1 shape: `{ version: 1, nextRefreshSeconds: 60, cards: [...] }`.

## Security and privacy

- Only the `network.custom` permission is requested; the plugin may connect only to the CPA URL entered in its URL setting.
- The admin key stays in Kettu's local keychain; it is never written to the repository, logs, or telemetry.
- Account emails, plan names and quota readings stay on your computer.

## Limitations

- Only Codex accounts are parsed; providers without unified quota signals (such as Antigravity) are skipped.
- Readings come from the last response headers CPA observed. If an account has not been used recently, the card shows its observation time.
- In Kettu 0.2.1 external quota sources are read when the page opens or you refresh manually; `minRefreshSeconds` is a hint, not a strict timer.

## Development

```bash
npm test
```

The tests use Node's built-in test runner and synthetic data, with no network access. After installing from a local folder, use **More actions → Reload** on the plugin page to apply changes (new permissions need confirmation again).

## License

[MIT](LICENSE)
