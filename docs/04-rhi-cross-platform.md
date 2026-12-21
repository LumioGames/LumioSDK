# Lumio Cross-Platform RHI SDK

`@lumiogames/rhi@0.2.0` 面向要把同一款游戏发行到多个宿主的团队。游戏使用 Hub 的能力状态和结果码绘制 UI，发行入口负责选择驱动、提供平台 SDK 和填写后台配置。驱动接受通用的 JSON、资源标识和平台回执，游戏进度模型、分数单位、成就触发条件和本地化文案都由游戏定义。[安装和可运行示例](../packages/rhi/README.md)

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

## 隐私策略与同意态

驱动通过 `Driver.privacyPolicy` 声明隐私范围，Hub 在创建时合并 `HubOptions.privacyPolicy` 的逐项覆盖并冻结结果。旧的 `hub.uiHints.privacy` 始终等于 `hub.privacy.policy.mode`。游戏按能力开放入口，无需为直达游戏、广告或第三方统计维护平台分支。

| 驱动或配置 | `mode` | `gatedScopes` | `autoPromptScopes` | 同意前可静默探测账号或读档 |
| --- | --- | --- | --- | --- |
| 微信、抖音 | `platform` | `personal` | `personal` | 否 |
| TapTap、B 站小游戏、默认 Sim | `required` | `personal` | 无 | 否 |
| Capacitor 配置 AdMob | `required` | `ads` | `ads` | 是 |
| CrazyGames、Newgrounds 配置 `analytics` 或显式设置 `privacy: 'required'` | `required` | `analytics` | 无 | 是 |
| Lumio、Poki、YouTube Playables | `platform` | 无，宿主托管 | 无 | 是 |
| 其他默认配置，含未接入 AdMob 的移动端和未启用外部统计的上述门户 | `none` | 无 | 无 | 是 |

根入口导出 `PrivacyScope`、`PrivacyStatus`、`PrivacyPolicyConfig` 和纯函数 `privacyScopeOfFeature(feature)`。该函数与 `hub.privacy.scopeOf(feature)` 的映射相同。资料请求、云档、榜单、好友、聊天、相册保存和成就属于 `personal`，三种广告属于 `ads`，事件上报和刷新属于 `analytics`。其余能力返回 `null`，包括录屏、分享、本机存储、工作室、成长任务、加载和合规入口。

`isScopeGated(scope)` 查询策略是否要求该域取得同意。`isScopeAllowed(scope)` 和 `isFeatureAllowed(feature)` 查询当前隐私状态是否放行，未接线的能力仍可能返回 `true`。用 `hub.describe(feature)` 判断实际接线、登录和授权入口。个人域保留原有直接调用、原生登录和手势授权契约，游戏在静默读档或主动发起涉及个人信息的业务流程前先检查策略。

```ts
// 在恢复本地偏好后同步当前玩家、当前隐私版本的决定。
const privacy = hub.privacy;
if (savedDecision === 'granted' || savedDecision === 'denied') privacy.restore(savedDecision);

if ((privacy.consented || privacy.policy.allowAccountProbeBeforeConsent) && hub.canUse('cloudSave.read')) {
  const save = await hub.cloudSave.read('main');
  if (save.ok) restoreProgress(save.value);
  else showSyncError(save.code);
}

// 玩家点击需要授权的功能时调用。保留资料按钮和原生广告的按需授权路径。
async function openRanking() {
  if (!hub.canUse('leaderboard.query')) return;
  if (!privacy.isFeatureAllowed('leaderboard.query')) {
    const decision = await privacy.request();
    if (!decision.ok) return showError(decision.code);
  }
  const page = await hub.leaderboard.query({ board: 'best', kind: 'top', limit: 10 });
  if (page.ok) showScores(page.value.entries);
  else showError(page.code);
}
```

没有受控域时 `status` 为 `not_required`，`restore` 不生效。其余情况从 `unknown` 开始。`restore` 接受 `granted`、`denied`、`unknown`，状态变化会触发 `hub.onChange`。`consented` 在 `not_required` 或 `granted` 时为真。Hub 不持久化玩家选择，释放连接后重置状态。切换玩家时由游戏同步对应的决定。

`privacy.request()` 与 `compliance.privacy()` 使用同一个授权流程。原生接口优先，`required` 模式缺少原生接口时由发行入口提供 `HubOptions.compliance.privacy`。成功置为 `granted`，`user.denied_privacy` 或 `user.cancel` 置为 `denied`，网络超时等错误保留原状态。拒绝外部统计不会影响门户的原生云档或广告。

未获同意的受控统计和手动授权广告返回 `need_consent`，调用失败码为 `user.denied_privacy`。用 `hub.canUse('ads.rewarded')` 判断激励入口，允许按需授权的广告可在 `unknown` 时展示入口。AdMob 首次展示走 UMP 和配置的 iOS ATT，并发请求共用原生流程。恢复本地同意态仍须通过原生检查，授权失败后可用 `privacy.request()` 重试。资料入口继续用 `hub.canRequest('profile')`，由玩家点击触发原生交互。

## 通用运行时与新增 API 速查

| 入口 | 返回、订阅或参数 |
| --- | --- |
| `hub.locale`、`onLocaleChange(fn)` | 宿主语言规范成连字符，Web 同步 HTML lang。宿主无语言时使用 Web 语言或回退值；`fallbackLocale` 可覆盖地区默认值，`region:'cn'` 对应 zh-CN，海外对应 en。 |
| `storage.get/set/remove`、`storage.kind` | 异步字符串 KV。不存在返回 `ok(null)`，已保存空串返回 `ok('')`。kind 区分 `local/account/memory/unavailable`。用 `storagePrefix` 划分键空间。 |
| `preferences.get/set/remove` | JSON 偏好复用 KV。读取失败、损坏 JSON 和存储禁用返回失败。写入前快照支持 false、0、空数组、嵌套对象及 null。 |
| `viewport.metrics`、`onViewportChange(fn)` | 逻辑像素宽高、dpr 及四边 insets。游戏按可用矩形布局，画布 backing store 再乘 DPR。 |
| `orientation.current/onChange/request` | 读取 portrait/landscape，可请求 portrait、landscape 或 auto。宿主事件确认实际方向。 |
| `fullscreen.isSupported/isActive/toggle/onChange` | toggle 接受目标布尔值，省略时反转；是否进入全屏以宿主状态为准。 |
| `lifecycle.visible/onVisibilityChange/onPause/onResume/onBlur/onAudioInterruption/onBack` | 音频中断为 begin/end。前五类事件也可直接从 Hub 订阅。Android 有返回监听时交给游戏处理。每个监听返回退订函数。 |
| `muted`、`onMuteChange(fn)` | 宿主静音、前后台、失焦、广告和音频中断分别持有静音；最后一个原因解除时恢复。 |
| `media.saveImage(image)` | `saved` 表示宿主确认保存，`requested` 表示已请求下载，`cancelled` 表示玩家取消。拒权、失败保留失败码。 |
| `share.shareImage/shareLink/copyLink/readLaunchInviteCode/post` | 分享只返回实际的打开、提交、复制或系统分享结果。公开 URL 由发行入口指定。`inviteParam` 可自定义，读取兼容 inv/invite。postNote 用 `share.post({title,text,image})`。 |
| `leaderboard.submit(board,score,extra?)`、`describe('leaderboard.query',q)` | 额外字段随调用传入，`extra.nickname` 只在玩家同意公开时填写。查询前可按榜、范围、周期判断可用性。 |
| `leaderboard.openView(q)`、`friends.openView()` | 返回 `{mode:'native'}` 或 `{mode:'canvas',draw,page,close}`。游戏绘制共享画布、翻页与关闭；Hub 销毁时释放句柄。 |
| `revisit.homeProminent`、`revisit.check/open` | 前者用于抖音首页常客礼入口，后者区分实际侧边栏启动和打开宿主入口。热启动触发 Hub 变更通知。 |
| `recordVideo.start({durationSeconds})/mark(kind)/stop()/share(clip,link?)` | mark 记录本次录制相对毫秒，stop 返回 clip，分享可附 inviteCode。Steam 将 mark 交给原生时间线。 |
| `community.getPost()/qrCode()/openLink(...)`、`haptics.impact(style)` | 帖子、二维码、关注作者、赞赏与原生触感按宿主能力检测。 |
| `composeDrivers(primary,fallback)`、`createRegionalAnalytics(options)` | 组合按操作补缺。统计按地区选择 endpoint，支持 encode、headers 及逐 endpoint 的 Umami cache。 |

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
| 分享 | `share.shareLink({title,text,url,inviteCode})`、`share.shareImage({file,path,dataUrl,title})`、`share.readLaunchInviteCode()`。成功值区分面板打开 `opened`、已请求 `requested`、完成系统分享 `shared`、复制 `copied`。Web 使用公开游戏 URL，避免把含启动凭据的 iframe 地址分享给玩家。 |
| 社区 | 在 `communityLinks` 中按发行目标配置命名入口，调用 `community.openLink('group')`。内置动作或注入的 `community` 回调支持 `openUrl`、`copyUrl`、`showQr`、`gameClub`、`serviceChat`、`followAccount`。首选操作失败且有链接及剪贴板能力时尝试复制，返回 `{action:'copyUrl',fallbackFrom:…}`；复制失败保留失败码。 |
| 广告 | `ads.rewarded(placement?)` 只有完成回执才发奖。`interstitial(placement?)` 返回广告流程结束；宿主可跳过展示。`banner(visible, placement?)` 控制横幅。小游戏需配置真实广告位。 |
| 社交和回访 | `friends.list()`、`friends.presence(text)`、`friends.openView()`、`revisit.check()`、`revisit.open()`、`shortcut.add()`。 |
| 录屏与购买 | `recordVideo.start(options?)/mark(kind)/stop()/share(clip,link?)`，以及 `purchase.verifyOwnership(productId?)`。所有权验证成功可以返回 `false`。 |
| 合规和壳 | `compliance.privacy()/ageTip()/healthTip()/feedback()`；可用 `HubOptions.compliance` 接入游戏展示函数。首次渲染读取只读 `uiHints` 中的 `shellControlsFullscreen`、`shellShowsHealthSplash`、`shellHandlesPrivacy`、`allowsPopups`、`allowsDownloads`。 |
| 埋点、声音和加载 | `analytics.track(name, props?)` 走 `HubOptions.analytics` 或驱动传输。Lumio 的 `nativeAnalytics: true` 将事件提交给原生 SDK，回执为 `submitted`；`analytics.flush()` 返回底层批次的 `accepted` 与 `dropped`。需要自行上传时，传输完成再返回 `delivered`。用 `loading.ready()` 标记首帧，`gameplay.active(boolean)` 标记实际游玩区间，`muted` 和 `onMuteChange` 同步宿主静音。 |

所有异步操作检查 `result.ok`。失败包含稳定的 `code`，可有原生 `nativeCode`、`retryAt` 和 `clientAction`。例如 `account.rate_limited` 映射为 `rate.limited`，公屏审核、禁言和不可用分别映射为 `chat.content_rejected`、`chat.muted`、`chat.unavailable`。用这些码查游戏翻译表。订阅、状态读取和配置信息是同步接口。

## 各驱动的接入条件

| 驱动 | 宿主调用与配置 | 玩家可见的结果 |
| --- | --- | --- |
| `lumio` | 正式 `connectLumioFromLaunch`，可选 peer 固定 2.11.2。使用 session、players、save、leaderboard、achievements、chat、overlay、loading 和可选 analytics。 | 公开总榜 top/around、授权昵称、带 revision 的存档、真实聊天序号。跨域下载可显式传 `allowsDownloads`；壳提供静音事件时接 `onMuteChange`。 |
| `web` | Web Share、Clipboard、`execCommand('copy')`、可注入 `manualCopy`，以及浏览器 fullscreen、orientation、CSS 安全区、localStorage。 | `publicUrl` 优先，文件分享受 `canShare` 和 Permissions Policy 约束。PNG 下载返回 `requested`。YouTube Playables 入口传 `host:'youtube-playables'` 使用内存偏好和壳隐私。 |
| `wechat` | wx 胶囊转发、原生资料/反馈/游戏圈按钮、客服、相册、开放数据域、`getGameRecorder`、CustomAd、插屏与激励。可启用 `weData:true`。 | `requirePrivacyAuthorize` 拒绝返回 `user.denied_privacy`。录屏分享按毫秒高光区间剪至合计 60 秒并附邀请参数，`reportEvent` 返回 `submitted`。 |
| `douyin` | tt 隐私检查与授权后登录、`getUserProfile`、原生榜、`openFeedback`、`openAwemeUserProfile`、侧边栏、快捷方式、相册、广告、`getGameRecorderManager`。 | 仅有 `onNeedPrivacyAuthorization` 的版本由玩家点资料触发原生授权。已绑定官号由宿主打开。首页提示随 `onShow` 刷新。录像短于 3 秒返回 `input.invalid`。原生剪辑缓存实际路径，分享重试复用。[小游戏授权事件](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/open-capacity/authorization/tt-need-privacy-auth) |
| `taptap` | tap 非阻塞登录、模板分享、相册、原生按钮、广告。FileSystemManager 与 CloudSaveManager 处理归档。LeaderboardManager 使用 callback、friends/public、重置榜 ID、可选 `periodToken`。 | 单档上限 10 MiB，限频返回 `rate.limited`。正整数上榜，同次提交总榜与配置的周期榜。顶部查询可翻页，附近榜最多 25 条。[存档](https://developer.taptap.cn/minigameapidoc/dev/tutorial/open-capabilities/cloud-save-tutorial/) · [榜单](https://developer.taptap.cn/minigameapidoc/dev/api/open-api/leaderboard/LeaderboardManager.loadLeaderboardScores/) |
| `bilibili-mini` | bl.login、`getUserInfo({lang:'zh_CN'})`、`createFeedbackButton`、相册、可取消分享、带 order 的托管成绩、开放数据域、复访及激励广告。 | 受保护接口等待登录回执，其余 UI 可先使用。录屏以宿主已接通的能力为准。 |
| `bilibili-toy` | `toy.isSupport` 逐项探测容器、云 KV、数字榜、`getMyRank`、资料、分享、相册、`navigate`、`getQrCode`。 | 容器状态驱动安全区、转屏和沉浸模式。307044 最多退避两次，默认 800/1600 ms。本人排名按榜与周期缓存 30 秒，提交后失效。传 `authorId` 打开 UP 主页，`community.qrCode()` 读取页面二维码。 |
| `heybox` | 默认 local 调用 `user.getInfo`。cloud.storage、cloud.leaderboard、share、user、post 分别承接云档、榜单、分享、关注/赞赏和帖子。 | 底部避让 57 px。调用方可提交已获同意的 `extra.nickname`；不支持 extra 时仅在明确参数错误后降级。PC 原生面板不可用时复制邀请链接。server 模式需显式提供换票函数。[身份流程](https://docs.xiaoheihe.cn/hb_sdk/guide/auth) |
| `crazygames` | `CrazyGames.SDK.user.systemInfo.locale`、账号监听、SDK.data、game settings、邀请、广告及横幅。 | 广告在 `adStarted` 才占用静音。拒绝外部统计仍可使用 SDK.data；空键与损坏数据分别处理。 |
| `poki` | PokiSDK 的加载/游玩事件、`rewardedBreak`、`commercialBreak`、原生邀请 URL 或公开地址、剪贴板。 | 以开始回调和最终布尔值区分 `ad.no_fill`、`ad.closed_early`、`rewarded`。壳处理隐私。 |
| `newgrounds` | 组件网关的 App、Medal、CloudSave、ScoreBoard。兼容单结果和组件结果数组，好友榜传 `social:true`。 | 按实际已有成绩和提交回执返回 `stored/improved`，低分优先榜配置 `scoreOrder:'asc'`。公开读榜可匿名，好友榜需登录。 |
| `steam` | preload 注入 `SteamBridge`。原生桥使用 steamworks-ffi-node 读取玩家、好友、排行、成就、Rich Presence、截图、Game Recording、所有权和云开关。 | 文件偏好与 Auto-Cloud 分开；`hub.autoCloud` 为账号和应用两个开关的交集，未知时为 `undefined`。Steam 初始化失败仍可通过系统桥打开公开链接。 |
| `xiaohongshu` | `window.xhs.miniTool` 的异步缓存、窗口、临时文件、相册、share、postNote、振动和获批的云存储/排行/赞赏。 | 顶部至少 56 px，按真机安全区和胶囊再增加。旧版本/无授权显示实际状态，外部统计关闭，云写须有逐条 SUCCESS 回执。[小工具容器能力](https://miniapp-sandbox.xiaohongshu.com/minitool/doc) |
| `reddit-devvit` | 客户端使用同源 `POST /api/rhi`、站内 `navigateTo`、`showForm`、Devvit Journeys。服务端使用安装实例的 Redis 和经服务端绑定的 Flair。 | 登录身份直接来自请求上下文。登录偏好按账号隔离，游客用内存；Redis WATCH/MULTI/EXEC 对账，榜单提供 UTC 总/月/周/日榜。图片下载和外部统计关闭。[Redis](https://developers.reddit.com/docs/capabilities/server/redis) · [Journeys 回执](https://developers.reddit.com/docs/capabilities/analytics/journeys-receipts) |
| `capacitor-mobile` | 通过 `plugins` 注入 iOS Game Center 或 Android Play Games v2、照片库、Share、Preferences、Browser、Haptics、App、Audio 和 AdMob。iOS 可选 ICloudKV。 | 原生账号、排行、成就及保存冲突保持原样；相册检查插件回执。UMP 允许后初始化并加载广告，独立 ATT 按配置触发；支持 Android 返回键。[Capacitor App](https://capacitorjs.com/docs/apis/app) · [AdMob 授权](https://github.com/capacitor-community/admob/blob/main/docs/consent.md) |
| `sim` | 显式创建的内存驱动，`setSession`、`setLocale`、`fault` 用于本地测试。 | 玩家存档、成就和记录可确定地复现。生产入口单独导入目标驱动。 |

## 从 0.1 迁移

照片按钮改调 `media.saveImage`，社交按钮调用 `share.shareImage`。小游戏从玩家点击直接发起，首次拒绝相册权限后可打开系统设置再次授权。胶囊的 `passiveShare` 回调在转发时读取最新的标题、图片及邀请码。Web 门户填正式发行 `publicUrl`，未提供可用 URL 时复制返回失败。

保留 `uiHints.privacy` 作为界面提示，将按平台或启动方式拦截广告、统计的逻辑迁移到 [`hub.privacy`](#隐私策略与同意态)。本地测试可通过 `createSimDriver({ privacyPolicy: { gatedScopes: ['ads'], allowAccountProbeBeforeConsent: true } })` 模拟手动授权广告。

KV 云档识别 `{revision,updatedAt,value}`、`{rev,updatedAt,data}`、`{rev,at,v}` 和 `{rev,at,data}`。读取保留历史 revision，下次带正确预期版本写入时升级格式。向 Toy、Heybox、CrazyGames、Newgrounds 提供 `decodeLegacyEnvelope(json,nativeSlot)` 可解码游戏自己的格式。损坏的档返回 `input.invalid` 并保留原文。读后写 KV 的跨设备并发取决于宿主，Devvit 使用 Redis 条件事务，Lumio 保留原生冲突快照。

```ts
const saved = await hub.media.saveImage({ path: tempPath });
if (!saved.ok) showError(saved.code);
else if (saved.value === 'saved') showAlbumConfirmation();
else if (saved.value === 'requested') showDownloadRequested();

const view = await hub.leaderboard.openView({
  board: 'best', kind: 'top', scope: 'friends', limit: 8,
});
if (view.ok && view.value.mode === 'canvas') {
  const panel = view.value;
  panel.draw(canvas2d, { x: 0, y: 0, w: 320, h: 440 });
  nextPageButton.onclick = () => panel.page(1);
  closeButton.onclick = () => panel.close();
}
```

小游戏使用 `getOpenDataContext().canvas`。默认子域消息为 `{t:'show',view,kind,labels,w,h,now}`、`{t:'resize',w,h}`、`{t:'page',delta}` 和 `{t:'hide'}`。`openDataLabels` 提供游戏翻译，`openDataScores(board,score,extra)` 可保留已上线的托管 key、周期戳和字符串格式。已有子域也可用 `openDataView(context,view)` 返回自己的画布句柄。旧回调的 `ok(undefined)` 继续表示游戏自行展示。多个激励场景通过 `rewardedPlacements` 映射广告位。实例在连接释放时销毁。

## 受限宿主接线

**小红书**。使用 `createXiaohongshuDriver()`，读取 `miniToolEnv.buildVersion`。9.46 起使用异步 JSON 字符串缓存，9.49 起更新宿主窗口，9.51 起探测内测云存储和榜单。每个槽映射独立 collection，检测重复行和逐条写回执。1005/1006 收起相应入口。9.53 起可分享，9.53.3 起通过 `appreciationEnabled` 声明获批赞赏能力。Data URI 可写成临时文件，再存相册或发笔记。[小工具容器接口](https://miniapp-sandbox.xiaohongshu.com/minitool/doc)

**Reddit**。客户端导入 `createRedditDevvitDriver`，注入站内 navigateTo、已绑定具体表单的 showForm 和 Journeys telemetry。服务端从同一子路径导入 `handleDevvitRequest`，挂载同源 POST 路由。每次请求从 Reddit 读取登录身份。Redis 的 5 GB 为每个已发布安装实例共享容量，未发布实例为 100 MB。服务端管理 Flair 模板与曾解锁的集合，`getUserFlairTemplateId` 可将宿主现有 Flair 映射进列表。[Devvit Redis](https://developers.reddit.com/docs/capabilities/server/redis) · [用户 Flair](https://developers.reddit.com/docs/guides/faq)

```ts
// Devvit 服务端 Hono 路由。客户端只提供操作名和参数。
import { context, reddit, redis } from '@devvit/web/server';
import { handleDevvitRequest } from '@lumiogames/rhi/drivers/reddit-devvit';

app.post('/api/rhi', async c => {
  const user = await reddit.getCurrentUsername();
  const id = context.userId ?? null;
  const result = await handleDevvitRequest(await c.req.json(), {
    redis,
    identity: { signedIn: !!id, playerId: id, profile: user ? { nickname: user, avatarUrl: null } : null },
    flairTemplates: { firstWin: FIRST_WIN_TEMPLATE_ID },
    setUserFlair: user ? flairTemplateId =>
      reddit.setUserFlair({ subredditName: context.subredditName, username: user, flairTemplateId }) : undefined,
  });
  return c.json(result);
});
```

**Capacitor**。使用 `createCapacitorMobileDriver({platform,plugins,adUnits})`。Preferences、Share、Browser、Haptics、App 和 Device 插件提供对应服务。转屏可注入官方 `ScreenOrientation` 插件，沉浸状态可由壳的 `Fullscreen` 插件提供，真实旋转事件更新布局。[原生方向插件](https://capacitorjs.com/docs/v8/apis/screen-orientation)

移动壳按 `MobilePlugins` 与 `MobileGameServices` 接口提供照片库、游戏服务、iCloud 和音频插件。iOS 映射至 PHPhotoLibrary、GameKit、iCloud KV、SFSafariViewController；Android 映射至 MediaStore、Play Games v2、Saved Games、Chrome Custom Tabs。云档桥返回 `{revision}` 或 `{conflict}`，相册插件返回 `{outcome}`。UMP 允许后初始化并加载广告。自行展示 iOS ATT 时传 `requestTracking:true`；由 UMP 展示 IDFA 提示时使用默认配置。发行壳负责广告位、签名和 entitlement。[应用事件](https://capacitorjs.com/docs/apis/app) · [AdMob 授权顺序](https://github.com/capacitor-community/admob/blob/main/docs/consent.md)

**Steam**。主进程或 preload 加载 steamworks-ffi-node，再向渲染进程注入 `SteamBridge`。榜单桥将真实 handle 映射到 global/around/friends 查询，周期由对应榜名或重置策略实现。壳将头像数据转换为可显示的 URL，将保存图片和打点分别映射至 Steam Screenshots 和 Timeline。`readPreference/writePreference/removePreference` 使用游戏专属的文件路径；Auto-Cloud 的同步文件在 Steam 后台配置。[Steamworks 接口](https://partner.steamgames.com/doc/api) · [FFI 绑定](https://github.com/ArtyProf/steamworks-ffi-node)

**组合与地区统计**。允许 Web 扩展的目标可用 `composeDrivers(primary,createWebDriver(options))`。主驱动掌管账号、语言、显式拒绝和宿主 UI 规则，已执行的操作失败后直接返回。主驱动连接失败会向上传递。Lumio、Heybox、小红书、Devvit 和 YouTube Web 配置各自保留宿主边界。

```ts
import { createRegionalAnalytics } from '@lumiogames/rhi';

const analytics = createRegionalAnalytics({
  endpoints: { cn: 'https://data.lumiogames.cn/api/send', global: 'https://data.lumio.games/api/send' },
  headers: { 'Content-Type': 'application/json' },
  encode: buildUmamiPayload,
  async send({ url, headers, data }) {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(data) });
    const body = res.ok ? await res.json() : null;
    return { status: res.status, cache: body?.cache };
  },
});
// createRhiHub(driver, { region: 'cn', analytics, compliance: { privacy: askForConsent } })
```

小游戏也可配置 `analyticsEndpoint`、`analyticsHeaders`、`encodeAnalytics`，使用宿主 request。Heybox 仅在显式 server 模式访问 network。小红书关闭外部传输，Devvit 使用 Journeys 接受回执判断送达。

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

实现 `Driver` 的 `id`、`uiHints`、`connect(context)`。连接返回实际支持的 `handlers`；可选的 `describe(feature,query?)` 表达动态授权和登录状态。通过 `context.setSession`、`setLocale` 和 `disconnected` 传递宿主变化，`onCleanup` 释放资源。`HubOptions.middleware` 按数组顺序围绕平台调用执行，可以计时、返回失败或将 `next()` 的真实结果传回上层。

```ts
import type { Middleware } from '@lumiogames/rhi';

const measure: Middleware = async (call, next) => {
  const start = performance.now();
  const result = await next();
  recordDuration(call.feature, performance.now() - start, result.ok);
  return result;
};
```
