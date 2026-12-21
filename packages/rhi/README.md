# @lumiogames/rhi

Lumio Cross-Platform RHI SDK 把平台会话、存档、成就、排行榜、聊天、分享等服务封装成同一套 TypeScript 接口。每个发行目标的入口静态导入一个驱动，业务模块接收同一个 Hub。包版本为 `0.2.0`，使用 ESM，随包提供类型声明。

## 本地接入

在采用 Node 24.18+ 或 26 的游戏项目中运行以下命令，把路径替换为本地检出的目录。

```sh
npm install --save-exact file:/path/to/LumioSDK/packages/rhi
```

Lumio 发行目标另行安装 `npm install --save-exact @lumiogames/sdk@2.11.2`。其余驱动可以独立安装和运行。包内的 `dist/` 可直接用于 `file:` 依赖。

```js
import { createRhiHub } from '@lumiogames/rhi';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';

const hub = createRhiHub(createLumioDriver(), {
  ids: { leaderboards: { score: 'stats.bestScore' } },
  maxSaveBytes: { progress: 32768 },
});
const connected = await hub.init();
if (!connected.ok) throw new Error(connected.detail ?? connected.code);
const page = await hub.leaderboard.query({ board: 'score', scope: 'global', period: 'all', kind: 'top', limit: 10 });
if (page.ok) console.table(page.value.entries);
else console.warn(page.code);
```

Lumio 默认使用手动加载模式。游戏完成首帧后调用 `hub.loading.ready()`，卸载时调用 `hub.dispose()`。授权按钮由 `hub.canRequest('profile')` 决定，玩家点击后调用 `hub.profile.requestProfile()`。使用 `hub.describe(feature)` 获取不可用原因。

## 独立入口

| 入口 | 用途 |
| --- | --- |
| `@lumiogames/rhi` | `createRhiHub`、`privacyScopeOfFeature`、`composeDrivers`、`createRegionalAnalytics`、`RhiRuntime`、`Driver`、`Result<T>`、中间件、`SerialQueue`、`SaveCoalescer`、`ChatDraft`、`ChatTimeline` |
| `@lumiogames/rhi/drivers/<id>` | 生产驱动 `lumio`、`web`、`wechat`、`douyin`、`taptap`、`bilibili-mini`、`bilibili-toy`、`heybox`、`steam`、`crazygames`、`poki`、`newgrounds`、`xiaohongshu`、`reddit-devvit`、`capacitor-mobile` |
| `@lumiogames/rhi/drivers/sim` | 显式选择的本地内存驱动，支持账号切换和故障注入 |
| `@lumiogames/rhi/minigame` | wx-like 命名空间、原生回调、生命周期、广告、录屏和开放数据域适配 |

## 0.2 运行时与迁移

- 用 `hub.locale`、`onLocaleChange` 和 `viewport.metrics` 初始化语言与布局。订阅 `onViewportChange` 处理旋转、安全区变化。`orientation.request` 与 `fullscreen.toggle` 返回宿主结果。
- `hub.preferences.get/set/remove` 异步读写 JSON，`hub.storage` 读写原始字符串，`storage.kind` 指明使用本机、账号、内存或不可用后端。小红书使用异步 miniTool；YouTube 入口传 `createWebDriver({host:'youtube-playables'})`。
- 用 `hub.lifecycle` 订阅暂停、恢复、可见性、失焦及音频中断，用 `onMuteChange` 控制游戏混音。广告结束时，后台状态仍会保持静音。
- 保存按钮改调 `media.saveImage`，区分 `saved/requested/cancelled`。分享按钮继续调 `share.shareImage`。门户配置 `publicUrl` 和 `inviteParam`，小游戏可配置 `passiveShare`。
- `leaderboard.submit(board,score,extra?)` 支持附加数据，`describe('leaderboard.query',q)` 可探测查询组合。`openView` 返回原生或共享画布句柄。录屏可设置时长、调用 `mark(kind)` 并带邀请码分享。
- 历史 KV 云档保留 revision，自定义格式可用 `decodeLegacyEnvelope` 转换。`composeDrivers` 为允许的主驱动补充能力。`createRegionalAnalytics` 按地区分流并维护每个 endpoint 的 Umami 缓存。
- 小红书按版本和白名单开放能力。Reddit 服务端将同源 POST 接至 `handleDevvitRequest`。移动端注入 `MobilePlugins`，桌面注入 `SteamBridge`。接口映射、接线示例及隐私配置见[跨平台接入指南](https://github.com/LumioGames/LumioSDK/blob/main/docs/04-rhi-cross-platform.md)。

## 按能力域处理隐私

驱动声明隐私范围，创建 Hub 后即可读取冻结的 `hub.privacy.policy`。游戏按能力决定入口，避免用启动方式、平台名或全局同意态拦截所有功能。微信和抖音的原生广告、匿名统计可在首次进入时使用。移动端接入 AdMob 后，首次展示广告时由驱动处理授权。

- 用 `hub.privacy.scopeOf(feature)` 查看所属域，`isScopeGated(scope)` 查询策略，`isScopeAllowed(scope)` 和 `isFeatureAllowed(feature)` 查询当前同意态是否放行。平台接线、登录和原生权限仍看 `hub.describe(feature)`。
- 游戏可通过 `hub.privacy.restore('granted' | 'denied' | 'unknown')` 同步当前玩家已存储的决定。玩家点击授权时调用 `await hub.privacy.request()`，检查返回的 `Result`。旧接口 `hub.compliance.privacy()` 使用相同状态。用 `hub.onChange` 刷新界面。
- 静默读档先检查 `hub.privacy.consented || hub.privacy.policy.allowAccountProbeBeforeConsent`。资料按钮使用 `hub.canRequest('profile')`，广告入口使用 `hub.canUse('ads.rewarded')`，保留可按需授权的入口。

各驱动的默认范围、授权流程和迁移示例见[隐私策略与同意态](https://github.com/LumioGames/LumioSDK/blob/main/docs/04-rhi-cross-platform.md#隐私策略与同意态)。

## 小游戏隐私指引与原生按钮

微信和抖音提供 `openPrivacyContract` 时，直接在玩家点击时调用 `hub.community.openEntry('privacy')`。原生页面打开失败时，驱动尝试在应用内展示摘要。玩家取消时保留 `user.cancel`，弹窗也失败时保留原始错误。查看指引不会授予隐私权限。可在驱动选项中通过 `privacyContract` 传入 `{ title, content, confirmText }` 或返回该对象的函数，按游戏实际使用的数据和语言定制文案。

微信支持在画布按钮上覆盖透明原生按钮。用 `hub.nativeHotspots.supported()` 查询可用的 `gameClub`、`feedback`、`profile`。将绘制时使用的布局和 DPR 传给 `fromDesignRect`，结果已包含安全区偏移，单位为逻辑像素。

```js
import { fromDesignRect } from '@lumiogames/rhi';

function syncMenu(hub, layout, visibleButtons) {
  const { dpr } = hub.viewport.metrics;
  hub.nativeHotspots.sync(visibleButtons
    .filter(({ kind }) => hub.nativeHotspots.has(kind))
    .map(({ kind, rect, onTrigger }) => ({
      kind,
      rect: fromDesignRect(rect, layout, dpr), // rect 为画布设计坐标 { x, y, w, h }
      onTrigger,
    })));
}
```

每次同步传入所有可点击的按钮，每种最多一个。弹窗遮挡或离开菜单时移除对应项，全部隐藏时调用 `hub.nativeHotspots.clear()`，返回前台或布局改变后重新同步。同一位置可每帧同步。原生按钮接管点击后，在 `onTrigger` 中检查 `result.ok`，避免再从画布点击事件调用同一功能。资料授权成功后可读取 `hub.session.profile`。不支持热点时可继续使用原有的 `community.openEntry` 和 `profile.requestProfile`。

## 工作室任务领取记录

创建 Hub 时传入稳定的 `studio.currentGameId`。`hub.growth.checkTask(kind)` 和 `snapshot()` 中，`completed` 表示平台当前核验结果，`claimed` 表示游戏已确认发奖。读取记录失败时会省略 `claimed`。游戏应先恢复存档，静默恢复已领取的奖励，只在新发奖成功后调用 `await hub.growth.markClaimed(kind)`。重复确认不会重复发奖。用 `isClaimed(kind)` 或 `claimedTasks()` 单独查询。三个方法均返回 `Result`，应检查 `ok` 并保留游戏自己的存档和冲突处理。

记录按驱动、游戏、登录状态和玩家 ID 隔离，合并平台共享标记与可安全使用的 `hub.storage` 记录。内存存储仅在当前实例内有效。B 站 Toy 缺少稳定玩家 ID 时依赖宿主按账号隔离的共享存储，可通过 `identity` 和 `onIdentityChange` 提供身份与切号通知。小黑盒在浏览器存储不可用时可使用宿主本机存储，需声明 `storage` 权限。若 WebView 缓存不持久，可显式设置 `preferNativeStorage: true`。

## 运行内存示例

在本包目录运行，可以看到一次成功写入和一次完整的冲突返回。

```sh
node --input-type=module <<'JS'
import { createRhiHub } from '@lumiogames/rhi';
import { createSimDriver } from '@lumiogames/rhi/drivers/sim';
const hub = createRhiHub(createSimDriver());
try {
  const connected = await hub.init();
  if (!connected.ok) throw new Error(connected.code);
  console.log(await hub.cloudSave.write('progress', {level: 1}, null));
  console.log(await hub.cloudSave.write('progress', {level: 2}, null));
} finally {
  hub.dispose();
}
JS
```

## 构建和验证

```sh
npm ci
npm run build
npm test
npm pack --dry-run
```

构建清理并重新生成 ESM 和 `.d.ts`。测试运行产物，包含冻结版 SDK 门面、平台契约、独立消费者安装、类型检查和浏览器 bundle 隔离。完整能力矩阵、声明示例与 QA 对照见[跨平台接入指南](https://github.com/LumioGames/LumioSDK/blob/main/docs/04-rhi-cross-platform.md)。使用条款见[包内许可](LICENSE)。
