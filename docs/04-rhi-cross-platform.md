# Lumio Cross-Platform RHI SDK

`@lumiogames/rhi@0.1.0` 面向要把同一款游戏发行到多个宿主的团队。游戏使用 Hub 的能力状态和结果码绘制 UI，发行入口负责选择驱动、提供平台 SDK 和填写后台配置。驱动接受通用的 JSON、资源标识和平台回执，游戏进度模型、分数单位、成就触发条件和本地化文案都由游戏定义。[安装和可运行示例](../packages/rhi/README.md)

## 发行入口与平台配置

每个入口写一个字面量子路径导入，构建工具以该文件作为入口。小游戏注入对应命名空间，网页平台在自己的页面模板加载官方 SDK，桌面用 preload 提供窄接口。可在构建配置里用 alias 将同一个游戏入口指向各自的绑定文件。运行时遍历所有平台的配置、使用通配符动态 import 或集中重新导出驱动都会扩大 bundle。

```ts
import { createRhiHub } from '@lumiogames/rhi';
import { createLumioDriver } from '@lumiogames/rhi/drivers/lumio';

export const hub = createRhiHub(createLumioDriver({ nativeAnalytics: true }), {
  ids: {
    slots: { main: 'progress' },
    leaderboards: { best: 'stats.bestScore' },
    achievements: { firstWin: 'first_win' },
  },
  maxSaveBytes: { main: 32768 },
  // 由游戏实现，读取当前账号已持久化的解锁 ID。返回业务使用的逻辑 ID。
  localUnlockedIds: session => loadAchievementIds(session.playerId),
});
```

其他目标可以把 `best` 映射为数字榜单 ID 的字符串。业务模块始终调用 `hub.leaderboard.submit('best', score)`。对于游戏平台保存在本机的数据，需要按游戏和账号划分存储空间。`localUnlockedIds` 在游戏重启后恢复待同步成就，Hub 同时在会话内保留游客期和暂时失败的意图。

## 会话、语言和能力

`await hub.init()` 返回 `Result<void>`。连接失败时显示 `code` 和适合玩家的提示，允许玩家再次初始化。多个并发初始化调用共享同一 Promise。宿主主动断开和游戏调用 `hub.dispose()` 都会清理原生订阅及账号状态。重连可以复用 Hub。游戏自己注册的观察者返回取消函数，可随场景一并释放。

| 状态 | 游戏应对 |
| --- | --- |
| `available` | 可以调用，仍需检查实际结果 |
| `need_consent` | 玩家可点授权，`canRequest('profile')` 为真，`canUse('profile')` 为假 |
| `pending` | 等待连接完成及能力变更通知 |
| `not_wired` | 查看 `describe(feature).reason`，检查宿主、配置和声明 |
| `off` | 发行配置禁用、平台拒绝授予或由壳处理，跳过该入口 |
| `guest_restricted` | 需要登录，保留本地进度，等待会话变化 |

`hub.session` 提供 `connected`、`signedIn`、`playerId` 和已授权的 `profile`。部分宿主可以确认登录但不提供公开玩家号，此时 ID 为 `null`。不要把小游戏的登录换取码当成玩家号。`hub.locale` 优先使用平台游戏语言，再取平台语言、配置的回退语言或浏览器语言。用 `onSessionChange`、`onLocaleChange`、`onDisposed` 和 `onChange` 订阅变化。

Lumio 将已声明且尚未授权的 `identity.profile` 映射为 `need_consent`。查看资料用 `hub.profile.get()`，主动刷新用 `hub.profile.refresh()`，授权必须在玩家操作时调用 `requestProfile()`。只有授权投影才能更新昵称和头像，拒绝和换号会清掉缓存；短期授权只保留在会话中并设过期上限。头像服务不可用但已有昵称授权时可单独使用昵称。RHI 默认沿用底层连接预算。如需缩短启动等待，可传 `connectTimeoutMs` 单独限制握手；迟到的连接会被释放。冻结版 2.11.2 对普通桥接请求有 15 秒上限，资料授权超时返回 `net.timeout`，玩家可以重新发起。

## 存档、成就和排行榜

`cloudSave.read(slot)` 返回 `Result<SaveSlot | null>`。新槽用 `null` 作为预期版本。写入值本身可以是 JSON `null`、空对象或空数组，需通过槽对象的存在判断是否有记录。Lumio 的未写入占位仅在值是空对象、revision 是 0 且更新时间为 0 或缺省时归一为空槽。

```ts
const initial = await hub.cloudSave.read('main');
if (!initial.ok) throw new Error(initial.code);
const queue = hub.cloudSave.coalescer('main', initial.value?.revision ?? null);

async function autosave(snapshot: import('@lumiogames/rhi').Json) {
  const result = await queue.enqueue(snapshot);
  if (!result.ok) return showSyncError(result.code);
  if ('conflict' in result.value) {
    // 保留本机最新进度和完整远端快照，让玩家选。处理后用确定的 revision 重建队列。
    return showSaveChoice(result.value.conflict);
  }
  return result.value.revision;
}
```

- 每个账号、每个槽创建一个 coalescer。运行中的写入继续完成，后续调用合并成最新快照。每个等待者收到覆盖其请求的写入结果。出现内容冲突时队列暂停，直至游戏处理冲突并建立新队列。换号使旧队列失效。
- 同一 Hub 中的存档、成就和提榜写入共用账号串行队列。Lumio 保存每个槽上次读到或写成功的 canonical JSON。只有基线版本匹配、同账号在基线后有成功写入且距今不超过 30 秒、远端 revision 升高而内容相等时才借用冲突版本重试一次。键序不影响对象比较，数组顺序影响比较。真实内容变化或第二次冲突直接返回完整 `conflict`。
- `maxSaveBytes` 按逻辑槽限制 UTF-8 字节，超限返回 `save.too_large`。存档有历史明细时，由游戏按其保留策略裁剪再写。通用 SDK 不推断哪些进度可以删除。
- `achievements.list()` 合并并发读取。`unlock(id)` 对已解锁项返回 `already`，只对 `account.conflict` 最多再试三次，等待 25、50、100 毫秒。启动和登录后自动读取本地 ID 并补发，`whenReconciled()` 可取得此次后台结果；`reconcile(ids)` 可在网络恢复后显式触发。
- `leaderboard.query({board, scope, period, kind, limit, cursor?})` 支持顶部或附近。返回 `entries` 及平台提供的 `nextCursor`。宿主专绘榜单用 `leaderboard.openView(query)`。不支持的查询组合返回 `platform.not_wired`。游客查询保留真实名次、分数和玩家号，缺昵称时由游戏按 `hub.locale` 显示占位名。

## 业务接口

| 域 | 调用与回执 |
| --- | --- |
| 聊天 | `chat.send(channel, text)` 返回服务端序号，可带完整消息。`history(channel,{limit,beforeSeq?})` 和 `onMessage((channel,msg) => …)` 提供真实昵称。`ChatTimeline.upsert(channel,msg)` 按频道和序号更新，包括同序号回显。关闭面板时调用退订函数。 |
| 输入框 | 用 `ChatDraft.text` 保存输入，表单提交和软键盘完成都调用 `draft.submit(text => hub.chat.send('global', text))`。失焦保留文本，发送成功清理同一份草稿。 |
| 分享 | `share.shareLink({title,text,url,inviteCode})`、`share.shareImage({file,path,dataUrl,title})`、`share.readLaunchInviteCode()`。成功值区分面板打开 `opened`、已请求 `requested`、完成系统分享 `shared`、复制 `copied` 和保存 `saved`。Web 使用公开游戏 URL，避免把含启动凭据的 iframe 地址分享给玩家。 |
| 社区 | 在 `communityLinks` 中按发行目标配置命名入口，调用 `community.openLink('group')`。内置动作或注入的 `community` 回调支持 `openUrl`、`copyUrl`、`showQr`、`gameClub`、`serviceChat`、`followAccount`。首选操作失败且有链接及剪贴板能力时尝试复制，返回 `{action:'copyUrl',fallbackFrom:…}`；复制失败保留失败码。 |
| 广告 | `ads.rewarded(placement?)` 只有完成回执才发奖。`interstitial(placement?)` 返回广告流程结束；宿主可跳过展示。`banner(visible, placement?)` 控制横幅。小游戏需配置真实广告位。 |
| 社交和回访 | `friends.list()`、`friends.presence(text)`、`friends.openView()`、`revisit.check()`、`revisit.open()`、`shortcut.add()`。 |
| 录屏与购买 | `recordVideo.start()/stop()/share(clip)`，以及 `purchase.verifyOwnership(productId?)`。所有权验证成功可以返回 `false`。 |
| 合规和壳 | `compliance.privacy()/ageTip()/healthTip()/feedback()`；可用 `HubOptions.compliance` 接入游戏展示函数。首次渲染读取只读 `uiHints` 中的 `shellControlsFullscreen`、`shellShowsHealthSplash`、`shellHandlesPrivacy`、`allowsPopups`、`allowsDownloads`。 |
| 埋点、声音和加载 | `analytics.track(name, props?)` 走 `HubOptions.analytics` 或驱动传输。Lumio 的 `nativeAnalytics: true` 将事件提交给原生 SDK，回执为 `submitted`；`analytics.flush()` 返回底层批次的 `accepted` 与 `dropped`。需要自行上传时，传输完成再返回 `delivered`。用 `loading.ready()` 标记首帧，`gameplay.active(boolean)` 标记实际游玩区间，`muted` 和 `onMuteChange` 同步宿主静音。 |

所有异步操作检查 `result.ok`。失败包含稳定的 `code`，可有原生 `nativeCode`、`retryAt` 和 `clientAction`。例如 `account.rate_limited` 映射为 `rate.limited`，公屏审核、禁言和不可用分别映射为 `chat.content_rejected`、`chat.muted`、`chat.unavailable`。用这些码查游戏翻译表。订阅、状态读取和配置信息是同步接口。

## 各驱动的接入条件

| 子路径尾名 | 工厂及宿主能力 |
| --- | --- |
| `lumio` | `createLumioDriver()` 静态使用可选 peer 的正式入口。资料、云档、成就、全服总榜 top/around、公屏/房间聊天、分享/举报面板、可选原生埋点。手动加载模式在首帧完成后调用 `loading.ready()`。 |
| `web` | `createWebDriver({publicUrl})` 使用 Web Share 和剪贴板，动态读取语言。文件分享按 `canShare` 判定，`saveImage` 可注入具有真实完成回执的保存实现。嵌入页默认关闭弹窗和下载。 |
| `wechat` | `createWechatDriver()` 使用 `wx`，原生资料/反馈按钮、分享、托管榜单数据、开放数据域视图、隐私授权、客服/游戏圈、录屏与广告。 |
| `douyin` | `createDouyinDriver()` 使用 `tt`，原生关系榜面板、上榜分区、资料、图片/视频分享、录屏、侧边栏、快捷方式与广告。 |
| `taptap` | `createTaptapDriver({shareTemplateId})` 使用 `tap`，模板分享、原生资料按钮、LeaderboardManager 顶部及附近查询、广告。 |
| `bilibili-mini` | `createBilibiliMiniDriver()` 使用 `bl`，按回调分享、带排序值的托管榜单、开放数据域、资料、侧边栏及激励视频。 |
| `bilibili-toy` | `createBilibiliToyDriver({sdk})` 或全局 `toy`。探测 `isSupport`，使用云存储、数字榜、用户资料和页面分享；图片通过专用接口或真实相册保存回执处理。 |
| `heybox` | `createHeyboxDriver(hbSDK)` 由发行入口导入官方 SDK。授权资料、邀请分享、当前窗口截图、16 KiB 云键值和可分页排行榜。可配置审核通过的 `analyticsEndpoint`。 |
| `steam` | `createSteamDriver(bridge)` 注入桌面原生桥接，支持成就、Rich Presence、系统浏览器及所有权验证。Steam Auto-Cloud 由发行配置同步指定文件，RHI 槽接口报告原因。 |
| `crazygames` | `createCrazyGamesDriver()` 使用 `CrazyGames.SDK`，支持账号变化、数据、游戏时段、静音、邀请与广告；横幅需提供实际容器 ID。[宿主账号接口](https://docs.crazygames.com/sdk/html5-v2/user/) |
| `poki` | `createPokiDriver()` 使用 `PokiSDK`，上报加载及游玩时段，按 rewarded break 的布尔回执发奖。[宿主事件文档](https://developers.poki.com/guide/sdk-overview) |
| `newgrounds` | `createNewgroundsDriver({appId})` 使用公开应用 ID、启动会话及组件网关。数字 ID 对应 Medal、ScoreBoard 和 CloudSave。 |
| `sim` | `createSimDriver(options)` 用于本地和测试。显式设置测试账号、故障及所有权，调用驱动的 `setSession`、`setLocale` 可驱动测试。 |

小游戏可注入 `namespace`、`resolveLogin`、`adUnits`、原生按钮样式和 `openDataView`。开放数据域由游戏提供子域画布及消息协议，宿主允许时才呈现真实视图。键值型宿主（Toy、Heybox、CrazyGames、Newgrounds）的存档信封会检查已读 revision，损坏的数据返回错误。其读后写受宿主存储 API 的并发语义限制；跨设备原子 CAS 依赖宿主支持。

## Lumio 声明示例

发行包的 `index.html` 和 `lumio.json` 放在 ZIP 根目录。使用分享面板须声明 `overlay`，启用原生埋点须声明 `analytics`。以下逻辑名对应本文第一段发行配置。

```json
{
  "entry": "index.html",
  "engine": false,
  "capabilities": ["identity.basic", "identity.profile", "save", "achievement", "leaderboard", "chat.game", "overlay", "analytics"],
  "network": { "connect": [] },
  "data": {
    "fields": {
      "bestScore": {"type":"int","min":0,"max":999999,"writer":"player","visibility":"public","leaderboard":{"order":"desc","maxSubmitPerMinute":6}}
    },
    "slots": {"progress":{"maxBytes":32768,"maxKeys":128,"maxDepth":6,"writer":"player","visibility":"self"}}
  },
  "achievements": {"first_win":{"writer":"player"}}
}
```

Lumio 第三方驱动使用开放接口，好友、私信、创建房间及广告能力保持关闭。SDK 连接失败会返回错误。启动页默认由底层 SDK 提供，发布包应避开保留文件名 `lumio-bootstrap.js`。作者 API 密钥只用于发布流程。[底层 SDK 参考](03-sdk-reference.md)

## 线上 QA 与验证边界

| 报告项 | RHI 处理或集成位置 |
| --- | --- |
| P0-1、P0-2、P2-3、P2-5 | 槽占位归一、写队列、稳定 JSON、单次重试、冲突停写和 UTF-8 预算；游戏决定保留历史条数和冲突选择界面。 |
| P0-3、P2-4 | 账号级单飞与串行写入，有限退避，启动/登录对账和待补发集合。 |
| P0-4、P1-4、P1-6、UX-1 | 区分授权态和读权限，刷新玩家投影；游客读榜跳过资料调用。聊天序号与显示昵称独立，匿名文案由游戏本地化。 |
| P0-5、P0-6、P1-2、UX-2、UX-3 | 声明 overlay，图片能力和成果回执分开。社区配置指向玩家可用的公开地址，失败后复制真实 URL 并展示对应结果。 |
| P1-1、P1-5、P1-7、P1-8、P2-7 | 平台语言和事件、统一限流与内容错误、壳对全屏/隐私/健康提示的职责声明。 |
| P1-3 | 分目标静态入口和真实浏览器 bundle 的传递依赖断言。官方底层 SDK 自带的平台域名由平台审核规则处理。 |
| P2-1、P2-2、P2-6、P2-8、UX-4 | 首帧手动就绪、断线释放、附近榜、保留草稿和可退订的聊天监听。冻结版平台的底层实时连接由宿主管理。 |
| P1-9、P2-9 | 商店包体积和适龄资料属于发布资料及商店渲染，Lumio 工具栏静音属于宿主桥接。 |

在仓库的 `packages/rhi` 执行 `npm ci && npm test`。测试使用真实发布的 2.11.2 门面及受控的宿主回执，覆盖并发、拒绝、冲突和断线，再通过 esbuild 检查每个子路径实际保留的模块。发行商的真机授权、广告填充、沙盒权限与审核结论需在对应宿主验收。

## 自定义驱动与中间件

实现 `Driver` 的 `id`、`uiHints`、`connect(context)`。连接返回实际支持的 `handlers`；可选的 `describe(feature)` 表达动态授权和登录状态。通过 `context.setSession`、`setLocale` 和 `disconnected` 传递宿主变化，`onCleanup` 释放资源。`HubOptions.middleware` 按数组顺序围绕平台调用执行，可以计时、返回失败或将 `next()` 的真实结果传回上层。

```ts
import type { Middleware } from '@lumiogames/rhi';

const measure: Middleware = async (call, next) => {
  const start = performance.now();
  const result = await next();
  recordDuration(call.feature, performance.now() - start, result.ok);
  return result;
};
```
