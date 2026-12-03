---
title: "@lumiogames/sdk 开发参考"
slug: lumio-sdk-reference
summary: "Lumio Games（lumiogames.cn）官方 H5 游戏接入 SDK（@lumiogames/sdk@2.11.2）完整开发参考：登录状态、玩家资料授权、云存档与冲突处理、游戏数据、排行榜、成就、游戏公屏与房间聊天、本地模拟器、引擎适配及权限边界。"
visibility: public
searchable: true
seo_indexable: true
rss_includable: false
featured_on_home: false
created_at: "2026-12-03"
published_at: "2026-12-03"
tags:
  - 开发者文档
  - Lumio Games
  - Lumio SDK
  - AI 游戏开发
doc_group: SDK 参考
doc_order: 3
---

# @lumiogames/sdk 开发参考

**`@lumiogames/sdk`**（源码仓库：[github.com/LumioGames/LumioSDK](https://github.com/LumioGames/LumioSDK)，源码公开，PolyForm Shield 1.0.0 + LumioGames 附加许可）是 **Lumio Games（lumiogames.cn）** 为 H5 / Web 游戏提供的官方平台 SDK。

游戏运行在 Lumio Games 游玩页的独立沙箱中，通过 `@lumiogames/sdk` 与平台通信：玩家登录与资料授权由平台统一托管，游戏只拿到本作品内的匿名玩家号（`gp_…`）及玩家同意授权的昵称与头像；云存档、游戏数据、排行榜、成就与游戏聊天均由平台承载，开发者无需自备后端服务器。

---

## 一、安装与入口

### 1.1 版本与环境要求

- **推荐版本**：`@lumiogames/sdk@2.11.2`（ESM 包，内置完整 TypeScript `.d.ts` 类型声明，不依赖平台或引擎源码）。
- **开发 / 构建期 Node 版本**：`>=24.18.0 <27`（支持 Node 24 与 Node 26 LTS，暂不支持 Node 27+）。仅在本地开发与打包时使用，上线后玩家浏览器加载的是你的构建产物，不读 `node_modules`。
- **请勿使用 `2.11.1` 之前的版本**：`2.11.1` 修复了 iPhone Safari 与微信内置浏览器中 `document.referrer` 为空导致连接返回 `platform.not_granted` 的问题（改为回退使用 `location.ancestorOrigins` 校验平台来源白名单）。

安装命令（推荐锁定精确版本）：

```bash
npm i --save-exact @lumiogames/sdk@2.11.2
```

### 1.2 导出的子路径入口

| 入口路径 | 核心导出 | 使用场景 |
| :--- | :--- | :--- |
| `@lumiogames/sdk` | `connectLumioFromLaunch()`、`connectLumio()`、`SDK_LIMITS`、`LumioSdk` 等类型 | 正式上线连接 Lumio Games 游玩页 |
| `@lumiogames/sdk/simulator` | `createLumioSimulator()`、`createSimulatorBridge()` | 本地开发与自动化测试（内存模拟、无需联网或登录） |
| `@lumiogames/sdk/adapters` | `connectPhaser`、`connectCocos`、`createGodotAdapter`、`createUnityAdapter`、`createJsonEngineAdapter` | 引擎生命周期与 JSON 桥接轻量适配 |

---

## 二、能力开放矩阵（请务必核对权限边界）

`@lumiogames/sdk` 发行包中包含平台全部契约类型与方法，**但包里有方法定义不代表第三方游戏全部拥有权限**。调用任何未开放或未授权能力时，SDK 会如实返回 `{ ok: false, failure: { code: 'platform.not_granted' } }`，不会静默伪造成功。

### 2.1 当前对第三方游戏开放的能力

| 能力 | 核心接口 | `lumio.json` 声明 (`capabilities`) | 说明 |
| :--- | :--- | :--- | :--- |
| **登录状态与会话** | `lumio.session`（`signedIn`、`self`、`capabilities`、`locale`、`gameLocale`、`jurisdiction`）、`lumio.onSessionChange()`、`lumio.onLocaleChange()` | `identity.basic` | 游客（`signedIn === false`）可正常游玩，但不能写云存档、排行榜和社交数据 |
| **玩家资料** | `lumio.players.requestProfile()`、`lumio.players.get(playerIds)` | `identity.profile` | 经平台弹窗征得玩家同意后返回真实昵称与头像；否则为临时昵称 |
| **云存档** | `lumio.save.read(slot)`、`lumio.save.write(slot, value, { expectedRevision })`、`lumio.save.importLocal(slots)`、`lumio.save.files.put()` / `get()` | `save` | 带 `revision` 乐观并发控制，冲突时返回 `value.conflict` 而不覆盖云端；存档槽须在 `data.slots` 声明 |
| **游戏数据** | `lumio.data.read(playerId)`、`lumio.data.write(fields, { expectedRevision })` | `data` | 结构化字段须在 `lumio.json` 的 `data.fields` 中声明 |
| **排行榜** | `lumio.leaderboard.submit('stats.<字段>', score)`、`lumio.leaderboard.query('stats.<字段>', { kind, limit, cursor? })` | `leaderboard` | 字段须在 `data.fields` 声明范围与 `maxSubmitPerMinute`；客户端提交的 `verified` 为 `false` |
| **成就** | `lumio.achievements.list()`、`lumio.achievements.unlock(name)` | `achievement` | 成就名须在 `lumio.json` 的 `achievements` 中声明 |
| **游戏公屏与房间聊天** | `lumio.chat.send(channel, text)`、`lumio.chat.history(channel, opts)`、`lumio.chat.onMessage(cb)`、`lumio.chat.retract()`、`lumio.chat.onRetracted()`、`lumio.chat.onClosed()` | `chat.game` | `channel` 为 `'global'`（当前游戏公屏）或 `'room'`（需玩家实际位于房间内） |
| **加载页进度控制** | `lumio.loading.progress(loaded, total, unit?)`、`lumio.loading.ready()` | 无需声明 | SDK 2.11+ 自动上报资源字节进度与页面报错类别；传 `{ loading: 'manual' }` 时由游戏手动收起加载页 |

### 2.2 暂不对第三方开放的能力（平台一方专用 / 预留）

| 能力 | 对应命名空间 | 当前状态与说明 |
| :--- | :--- | :--- |
| **好友系统** | `lumio.friends.*`（`list`、`lookup`、`request`、`accept` 等） | 仅平台自有应用可用；第三方调用返回 `platform.not_granted` |
| **私信** | `lumio.dm.*`（`inbox`、`open`、`send`、`history` 等） | 仅平台自有应用可用；在 `lumio.json` 声明 `chat.direct` 也不会获得授权 |
| **联机房间** | `lumio.rooms.*`（`quickStart`、`create`、`join`、`send`、`lobby.*`） | 暂不对第三方游戏开放（且 `multiplayer.ds` 仅面向 Lumio Games 引擎游戏）；房间聊天无法用于创建联机房间 |
| **商业化与广告** | `lumio.commerce.*`、`lumio.ads.*` | 预留接口，当前未对第三方开放 |

---

## 三、接入正式平台与会话管理

在 Lumio Games 游玩页内，推荐使用 `connectLumioFromLaunch()` 自动从启动上下文读取当前作品键（`gameKey`）与版本 ID（`versionId`），无需在上传前硬编码版本号：

```ts
import { connectLumioFromLaunch } from '@lumiogames/sdk';

// 默认模式：SDK 自动按已下载字节向平台汇报加载进度
const lumio = await connectLumioFromLaunch();

// 如需等异步资源加载完毕再隐藏平台加载页，可传 loading: 'manual'
// const lumio = await connectLumioFromLaunch({ loading: 'manual' });
// lumio.loading.progress(3, 10, 'items');
// await lumio.loading.ready();

console.log('playerId:', lumio.session.self.playerId);     // 形如 gp_...，仅在本游戏内稳定
console.log('signedIn:', lumio.session.signedIn);          // false 表示游客
console.log('jurisdiction:', lumio.session.jurisdiction);  // 'cn' | 'global'
console.log('capabilities:', lumio.session.capabilities);  // 'available' | 'not_granted' | 'not_wired'

// 监听语言切换或会话变化
const offLocale = lumio.onLocaleChange((locale, gameLocale) => {
  console.log('locale changed:', locale, gameLocale);
});

// 场景销毁或游戏卸载时释放连接与订阅
function cleanup() {
  offLocale();
  lumio.dispose();
}
```

### 隐私与游客约束

- 游戏**没有**账号密码登录 API，也不接触账号 UID、邮箱、Cookie 或入局票据。
- 玩家标识 `playerId`（`gp_…`）按游戏隔离：同一玩家在不同游戏里拥有不同的 `playerId`。
- 游戏必须保证游客（`lumio.session.signedIn === false`）可以正常体验基础玩法；当游客触发云存档或上榜时，检查 `signedIn` 或 `failure.code === 'platform.not_granted'`，给出清晰提示而非报错崩溃。

---

## 四、核心能力调用示例

所有异步接口均返回统一判别联合类型 `SdkResult<T>`：

```ts
type SdkResult<T> = (
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: SdkFailure }
) & { readonly simulated?: true };
```

### 4.1 请求玩家资料授权（昵称与头像）

```ts
const profileRes = await lumio.players.requestProfile();
if (profileRes.ok) {
  const { playerId, nickname, avatar } = profileRes.value;
  console.log(playerId, nickname, avatar.url);
} else {
  // 玩家拒绝、未登录或未声明 identity.profile
  console.warn('profile unavailable:', profileRes.failure.code);
}

// 批量查询排行榜或聊天中出现的其他玩家资料（单批上限 SDK_LIMITS.playersPerBatch = 50）
const peers = await lumio.players.get(['gp_example_1', 'gp_example_2']);
if (peers.ok) {
  for (const p of peers.value) {
    console.log(p.playerId, p.nickname, p.avatar.url);
  }
}
```

### 4.2 云存档读写与并发冲突处理

写存档时**必须**传入上次 `read()` 拿到的 `revision`（新存档槽传 `null`）。即使 `ok === true`，返回值中仍可能包含 `conflict` 字段——这表示云端已被其他设备更新，此时**绝不能静默覆盖云端**，而应保留本地进度、展示冲突信息由玩家决定：

```ts
const readRes = await lumio.save.read('progress');
if (!readRes.ok) {
  throw new Error(`read save failed: ${readRes.failure.code}`);
}

const currentData = (readRes.value?.value as { level?: number } | null) ?? { level: 1 };
const expectedRevision = readRes.value?.revision ?? null;

const writeRes = await lumio.save.write(
  'progress',
  { level: (currentData.level ?? 1) + 1 },
  { expectedRevision },
);

if (!writeRes.ok) {
  throw new Error(`write save failed: ${writeRes.failure.code}`);
}

if ('conflict' in writeRes.value) {
  // 云端已有更新版本：writeRes.value.conflict.value / revision / updatedAt
  console.warn('Save conflict! Cloud revision:', writeRes.value.conflict.revision);
} else {
  console.log('Saved cleanly at revision:', writeRes.value.revision);
}
```

> 除 JSON 槽位外，SDK 还提供 `lumio.save.importLocal(slots)`（游客转登录导入本地存档）与 `lumio.save.files.put(name, bytes, { expectedRevision, originalName? })` / `get(name)`（二进制存档文件直传对象存储）。

### 4.3 游戏数据（`data`）

```ts
const viewRes = await lumio.data.read(lumio.session.self.playerId);
if (viewRes.ok) {
  const { fields, revision } = viewRes.value;
  const writeDataRes = await lumio.data.write(
    { stats: { bestScore: 250 } },
    { expectedRevision: revision },
  );
  if (!writeDataRes.ok) {
    console.warn('data write failed:', writeDataRes.failure.code);
  }
}
```

### 4.4 排行榜提交与查询

在 `lumio.json` 的 `data.fields` 中声明 `bestScore` 后，SDK 中的排行榜标识固定为 **`stats.bestScore`**：

```ts
const submitRes = await lumio.leaderboard.submit('stats.bestScore', 1280);
if (submitRes.ok) {
  console.log('stored:', submitRes.value.stored, 'improved:', submitRes.value.improved);
}

// 查询前 10 名（kind: 'top'）或自己周边排名（kind: 'around'），支持 cursor 分页
const boardRes = await lumio.leaderboard.query('stats.bestScore', {
  kind: 'top',
  limit: 10,
});
if (boardRes.ok) {
  for (const entry of boardRes.value.entries) {
    console.log(`#${entry.rank}`, entry.playerId, entry.score, 'self:', entry.isSelf, 'verified:', entry.verified);
  }
}
```

> 提示：客户端直接提交的成绩 `entry.verified` 为 `false`；仅平台服务端（DS）结算写入的成绩才会标记为已验证（`verified: true`）。

### 4.5 成就查询与解锁

```ts
const listRes = await lumio.achievements.list();
if (listRes.ok) {
  const alreadyUnlocked = listRes.value.some(
    (a) => a.achievement === 'first_win' && a.unlockedAt !== null,
  );
  if (!alreadyUnlocked) {
    const unlockRes = await lumio.achievements.unlock('first_win');
    if (unlockRes.ok) {
      console.log('Unlocked at:', unlockRes.value.unlockedAt);
    }
  }
}
```

### 4.6 游戏公屏聊天（`chat.game`）

```ts
const historyRes = await lumio.chat.history('global', { limit: 20 });
if (historyRes.ok) {
  console.log('Recent messages:', historyRes.value);
}

const offMsg = lumio.chat.onMessage((channel, msg) => {
  if (channel === 'global') {
    console.log(`[${msg.seq}] ${msg.nickname}: ${msg.body}`);
  }
});

const sendRes = await lumio.chat.send('global', '通关啦！');
if (!sendRes.ok) {
  // 常见失败码：platform.chat.muted / platform.chat.content_rejected / platform.chat.unavailable
  console.warn('Chat send failed:', sendRes.failure.code);
}
```

---

## 五、本地模拟器与 30 秒可运行示例

无需注册或联网，用 `@lumiogames/sdk/simulator` 即可在 Node.js 或本地浏览器里跑通存档、冲突、排行榜与权限拒绝测试。

### 5.1 运行官方模拟器示例

```bash
git clone https://github.com/LumioGames/LumioSDK.git
cd LumioSDK/examples/simulator-save-leaderboard
npm install
npm start
```

核心代码（摘自官方 `examples/simulator-save-leaderboard/index.mjs`）：

```js
import { createLumioSimulator } from '@lumiogames/sdk/simulator';

const lumio = await createLumioSimulator({ gameKey: 'g-abcdefghij', versionId: 'local' });
try {
  const first = await lumio.save.read('progress');
  if (!first.ok) throw new Error(first.failure.code);

  const written = await lumio.save.write(
    'progress',
    { level: 2 },
    { expectedRevision: first.value?.revision ?? null },
  );
  if (!written.ok) throw new Error(written.failure.code);

  // 用过期 revision 写入：ok 仍为 true，但返回 conflict，云端不被覆盖
  const stale = await lumio.save.write('progress', { level: 1 }, { expectedRevision: null });
  if (stale.ok && 'conflict' in stale.value) {
    console.log('conflict', stale.value.conflict.value, 'revision', stale.value.conflict.revision);
  }

  const submitted = await lumio.leaderboard.submit('stats.bestScore', 100);
  const top = await lumio.leaderboard.query('stats.bestScore', { kind: 'top', limit: 10 });
  console.log('submit', submitted, 'top', top);

  // 未对第三方开放的好友接口返回 platform.not_granted
  const friends = await lumio.friends.list();
  console.log('friends', friends.ok ? friends.value : friends.failure.code);
} finally {
  lumio.dispose();
}
```

### 5.2 本地模拟器使用红线

1. **只保存在内存中**：刷新页面或重建实例后数据清空，所有返回对象附带 `simulated: true`。
2. **仅由构建期开关启用**：在 Vite 中用 `import.meta.env.DEV` 动态 `import('@lumiogames/sdk/simulator')`，在 `LGUI` 中用 `LGUI_DEV`，确保正式打包时模拟器代码被完全剔除。**严禁在正式构建连接失败时静默降级回模拟器**。
3. **不要开启 `firstParty: true`**：开发第三方游戏时保持默认配置，以便本地阶段就提前暴露 `platform.not_granted`。
4. **不能替代线上包校验**：模拟器不会完整执行线上 `lumio.json` 声明校验、内容审核与频率配额，发版前务必上传真实 ZIP 到创作中心验证。

---

## 六、引擎轻量适配（`@lumiogames/sdk/adapters`）

针对常见跨平台游戏引擎，SDK 提供零引擎依赖的适配层：

| 适配函数 | 适用引擎 | 说明 |
| :--- | :--- | :--- |
| `connectPhaser(options, lifecycle)` | Phaser | 绑定引擎 `destroy` 生命周期，自动触发 `lumio.dispose()` |
| `connectCocos(options, lifecycle)` | Cocos Creator | 同上，自动随场景/应用销毁释放桥接 |
| `createGodotAdapter(bridge, callback)` | Godot Web | 通过有界 JSON 消息与 Godot JSBridge 双向通信，不暴露票据或宿主对象 |
| `createUnityAdapter(bridge, unity, objectName, callbackMethod)` | Unity WebGL | 通过 `unity.SendMessage(objectName, callbackMethod, json)` 传递有界 JSON 回调 |

---

## 七、常见错误码与协议上限速查

| 情况 / 常量 | 含义 | 推荐处理 |
| :--- | :--- | :--- |
| `failure.code === 'platform.not_granted'` | 玩家未登录（游客）、玩家拒绝资料授权、未在 `lumio.json` 声明该能力，或能力暂不对第三方开放 | 游客/未授权时引导玩家登录或授权；不调用暂不开放能力 |
| `failure.code === 'platform.not_wired'` | 当前运行环境未接通该桥接能力 | 展示清晰提示，切勿伪造写入成功 |
| `save.write` 返回 `ok: true` 且含 `value.conflict` | 云端存档 `revision` 更新 | 保留本地进度并重新读取云端版本，由玩家选择 |
| `SDK_LIMITS.requestTimeoutMs` (`15000` ms) | 普通桥接请求默认超时 15 秒（`pendingRequests` 上限 32） | 结合 `failure.retryable` 与 `failure.clientAction` 决定是否提示重试 |
| `SDK_LIMITS.playersPerBatch` (`50`) | `players.get()` 单次批量上限 50 个玩家号 | 超出时分批请求 |

---

## 相关文档

- **快速上手**：[快速开始：用 AI 编程从 LumioTemplate 到上线 lumiogames.cn](https://blog.lumiogames.cn/posts/lumio-quickstart.html)
- **打包与发布规范**：[Lumio Games 游戏发布与托管指南](https://blog.lumiogames.cn/posts/lumio-publishing-guide.html)
- **工具生态总览**：[Lumio Games 开发者工具生态总览](https://blog.lumiogames.cn/posts/lumio-toolchain-overview.html)
- **官方常见问题**：[Lumio Games 官方常见问题（FAQ）](https://blog.lumiogames.cn/posts/lumio-faq.html)
- **GitHub 源码与更新记录**：[LumioGames/LumioSDK](https://github.com/LumioGames/LumioSDK) · [npm `@lumiogames/sdk`](https://www.npmjs.com/package/@lumiogames/sdk)
