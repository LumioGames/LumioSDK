# LumioSDK — Guide for AI Coding Agents

Concise entry for AI coding agents integrating `@lumiogames/sdk` (the source-available platform SDK for [Lumio Games（lumiogames.cn）](https://lumiogames.cn/), overseas mirror [lumio.games](https://lumio.games/)).

## Prerequisites & Installation

- **Node.js**: `>=24.18` and `<27` (Node 24 or Node 26), used for development and bundling static web outputs (Vite, esbuild, webpack, etc.).
- **Install** (pin an exact version):
  ```sh
  npm i @lumiogames/sdk@2.11.2 --save-exact
  ```

## Package Entry Points

| Entry | Purpose |
| :--- | :--- |
| `@lumiogames/sdk` | Production runtime connection: `connectLumioFromLaunch()` |
| `@lumiogames/sdk/simulator` | In-memory local simulator: `createLumioSimulator()` |
| `@lumiogames/sdk/adapters` | Lightweight adapters for Cocos, Phaser, Godot, and Unity |

## Cross-platform game services

Use the independent [@lumiogames/rhi package](packages/rhi/README.md) when one game targets multiple stores. Import `createRhiHub` from the package root and one driver from `@lumiogames/rhi/drivers/<id>` in the target entry. Game modules receive the configured Hub. For Lumio install the optional `@lumiogames/sdk@2.11.2` peer and declare native capabilities in `lumio.json`. Check `hub.canRequest('profile')` for consent UI, preserve save conflicts and follow `hub.uiHints`. Build and test from `packages/rhi` with `npm ci && npm test`. See the [RHI integration guide](docs/04-rhi-cross-platform.md).

## Local Simulator Quick Verification

Run the included Node example to test cloud saves, revision conflict handling, leaderboards, and capability errors without signing in:

```sh
cd examples/simulator-save-leaderboard
npm install
npm start
```

Reference implementation: [examples/simulator-save-leaderboard/index.mjs](examples/simulator-save-leaderboard/index.mjs).

## Available API Modules & `lumio.json` Capabilities

Declare every used capability, save slot, and leaderboard field in package-root `lumio.json`:

| Module | Key APIs | `lumio.json` capability |
| :--- | :--- | :--- |
| Sign-in state | `lumio.session` (`signedIn`, `capabilities`) | `identity.basic` |
| Player profile | `players.requestProfile()`, `players.get()` | `identity.profile` |
| Cloud saves | `save.read()`, `save.write()` (with `expectedRevision`) | `save` |
| Game data | `data.read()`, `data.write()` | `data` |
| Leaderboards | `leaderboard.submit('stats.<field>', score)`, `leaderboard.query()` | `leaderboard` |
| Achievements | `achievements.list()`, `achievements.unlock()` | `achievement` |
| Game / room chat | `chat.send()`, `chat.history()`, `chat.onMessage()` | `chat.game` |

- **Not open to third-party games yet**: friends, direct messages (`chat.direct`), and multiplayer room creation. Do not call them (they return `platform.not_granted`).

## Guardrails

1. **Verify every result**: check `res.ok`; on failure inspect `res.failure.code` (`platform.not_granted`, `platform.not_wired`, etc.); on `save.write()` also check `'conflict' in res.value`. Never fake success.
2. **Never auto-fallback to simulator**: if `connectLumioFromLaunch()` fails in production, display the error instead of falling back to `createLumioSimulator()`. Do not enable `firstParty` in third-party games.
3. **ZIP root structure**: place `index.html` and `lumio.json` directly at the ZIP root (no extra wrapper directory). Do not bundle a `lumio-bootstrap.js` file (reserved by the platform; SDK 2.11+ handles loading progress and error reporting).
4. **Author API keys (`lmo_api_…`)**: read strictly from environment variables or a user-only local file. Never hardcode, commit, log, or pack keys into the game ZIP.

## Official Docs & Links

- Repository guides: [README.md](README.md) (中文) · [README.en.md](README.en.md) (English) · [CHANGELOG.md](CHANGELOG.md)
- Lumio Games Studio & docs: [lumiogames.cn/studio](https://lumiogames.cn/studio/) · [author-api.md](https://lumiogames.cn/assets/studio/docs/author-api.md) (overseas: [lumio.games/studio](https://lumio.games/studio/))
- License: source-available (PolyForm Shield 1.0.0 + Additional Permission; see [LICENSE](LICENSE)).
