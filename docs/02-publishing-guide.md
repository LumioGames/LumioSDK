---
title: "Lumio Games 游戏发布与托管指南"
slug: lumio-publishing-guide
summary: "Lumio Games（lumiogames.cn）免费免服务器 H5 游戏发布完整指南：lumio.json 配置规范、多引擎（Vite/LGUI/Cocos/Godot/Unity WebGL）ZIP 打包规则、创作中心手动上传、作者 API 密钥 9 步自动化发布、常见拒收原因与双域名说明。"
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
doc_group: 发布与托管
doc_order: 2
---

# Lumio Games 游戏发布与托管指南

**Lumio Games（中文别名：Lumio 游戏，官网 [lumiogames.cn](https://lumiogames.cn/)）**为游戏开发者提供**免费、免服务器**的跨平台 H5 网页游戏托管服务：开发者只需将构建后的静态文件打包为 ZIP 上传至 [Lumio Games 创作中心（lumiogames.cn/studio/）](https://lumiogames.cn/studio/)，通过平台审核后即可在电脑与手机浏览器中跨平台即点即玩。

所有 H5 游戏在平台上均按同一套规则打包与托管，**平台不区分制作引擎**，支持纯 HTML/JS、Vite + TypeScript、`LGUI`、Phaser、PixiJS、Three.js、Cocos Creator、Godot Web 与 Unity WebGL。

---

## 一、`lumio.json` 声明规范

每个游戏 ZIP 包的根目录必须包含 `lumio.json`，用于向平台声明入口页、能力权限、云存档槽、排行榜字段、成就与外部网络白名单。

### 1.1 最小配置（纯单机 H5 游戏）

如果不接入云存档、排行榜等平台服务，只需两行即可上传托管：

```json
{
  "entry": "index.html",
  "engine": false
}
```

### 1.2 完整能力声明示例（接入 `@lumiogames/sdk`）

```json
{
  "entry": "index.html",
  "engine": false,
  "capabilities": [
    "identity.basic",
    "identity.profile",
    "save",
    "data",
    "leaderboard",
    "achievement",
    "chat.game"
  ],
  "network": {
    "connect": []
  },
  "data": {
    "fields": {
      "bestScore": {
        "type": "int",
        "min": 0,
        "max": 999999,
        "writer": "player",
        "visibility": "public",
        "leaderboard": {
          "order": "desc",
          "maxSubmitPerMinute": 6
        }
      }
    },
    "slots": {
      "progress": {
        "maxBytes": 32768,
        "maxKeys": 128,
        "maxDepth": 6,
        "writer": "player",
        "visibility": "self"
      }
    }
  },
  "achievements": {
    "first_win": {
      "writer": "player"
    }
  }
}
```

### 1.3 字段规则详表

| 字段 | 是否必填 | 规则与说明 |
| :--- | :---: | :--- |
| `entry` | 必填 | 包内入口 HTML 的相对路径，必须以 `.html` 或 `.htm` 结尾且文件真实存在（UTF-8 编码） |
| `engine` | 必填 | 普通 H5 / WebGL 网页游戏必须写 `false`（`true` 为 Lumio Games 引擎专用） |
| `capabilities` | 选填 | 声明使用的平台能力名称。第三方游戏可声明：`identity.basic`、`identity.profile`、`save`、`data`、`leaderboard`、`achievement`、`chat.game` |
| `data.fields` | 选填 | 游戏统计字段。若用于排行榜，必须声明 `min`、`max` 与 `leaderboard.maxSubmitPerMinute`；SDK 中对应的排行榜名为 `stats.<字段名>` |
| `data.slots` | 选填 | 云存档槽配置，需写清 `maxBytes`、`maxKeys`、`maxDepth`、`writer: "player"`、`visibility: "self"` |
| `achievements` | 选填 | 成就定义表，例如 `{ "first_win": { "writer": "player" } }` |
| `network.connect` | 选填 | 游戏发起外部网络请求的白名单来源数组。**只允许精确的 `https://` 或 `wss://` Origin**，禁止通配符（如 `*`），禁止填写平台自身域名 |
| `locales` / `defaultLocale` | 选填 | 支持的语言列表与默认语言，取 `zh-CN`、`en` |
| `runtime.allowEval` | 选填 | 若游戏依赖 `eval` 或 `new Function`（如程序化生成、表达式求值），可设为 `{"allowEval": true}`（默认 `false`；开启后仅对该游戏独立子域的 CSP `script-src` 追加 `'unsafe-eval'`） |
| `sdk` | 已废弃 | 旧写法的能力名称数组，**不是 SDK 版本号字段**，新游戏请改用 `capabilities` |

> **红线提示**：
> - `lumio.json` 中出现**不认识的顶层字段**会被直接拒收（`declaration_schema`）。
> - 不要在第三方游戏的 `lumio.json` 中填写 `ds`、`multiplayer` 或 `chat.direct`（联机与私信暂不对第三方开放）。

---

## 二、入口页与 `lumio-bootstrap.js`

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>我的游戏</title>
  <script src="./lumio-bootstrap.js"></script>
</head>
<body>
  <script type="module" src="./src/main.ts"></script>
</body>
</html>
```

- **可选引用**：接入 `@lumiogames/sdk@2.11.0` 及以上版本且开局立即连接 SDK 的游戏，SDK 已内置加载进度与页面报错上报，入口 HTML **不需要**强制引用 `lumio-bootstrap.js`。如果游戏延迟到首次使用平台能力时才连接 SDK，建议保留 `<script src="./lumio-bootstrap.js"></script>`，让平台在页面加载时即刻开始统计加载进度。
- **保留路径禁放进 ZIP**：`lumio-bootstrap.js` 由平台在上线时注入包根目录，**严禁在你的 ZIP 包里放入同名文件**。
- **相对路径写法**：入口在根目录时写 `./lumio-bootstrap.js`，在子目录（如 `nested/index.html`）时写 `../lumio-bootstrap.js`，不要写 `/lumio-bootstrap.js`。本地开发时控制台对该脚本报 404 属于正常现象；Vite 构建时提示无法打包该外部脚本也属预期，保持原样即可。

---

## 三、ZIP 打包规则与各引擎注意事项

### 3.1 通用包体限制

| 规则项 | 具体要求 |
| :--- | :--- |
| **目录层级** | ZIP 最外层必须直接包含入口 HTML 与 `lumio.json`，**不能多套一层项目文件夹**（否则报错 `package_wrapped`） |
| **资源路径** | 全部使用相对路径。游戏在线上运行于独立子域路径 `https://<作品号>.lumiogame.com/<版本>/index.html`，以 `/` 开头的绝对路径会 404 |
| **体积与文件数上限** | 压缩包 ZIP ≤ **256 MB**；解压后总大小 ≤ **320 MB**；文件总数 ≤ **5,000 个**（超过 50 MB 时创作中心会给出体积优化提示，建议尽量压小） |
| **文件名与压缩格式** | 仅限 UTF-8 编码；允许字母、数字、中文及 `_ . - ( ) @ , '` 与空格；禁止 `..`、反斜杠、隐藏文件、大小写仅不同的重名文件；禁止符号链接、加密/设密条目与 ZIP64 |
| **清理无关文件** | 只放构建产物，禁止打包源码目录与 `node_modules` |

> 使用 `LumioTemplate` 时，直接运行 `node .spec/tools/lumio-pack.mjs <构建目录> <输出.zip>` 即可在打包前自动校验以上所有规则并输出 UTF-8 + deflate 合规 ZIP。**不要用 Windows 资源管理器或 PowerShell `Compress-Archive` 打包**（容易产生反斜杠路径或非 UTF-8 文件名）。

### 3.2 不同游戏引擎的导出要点

| 引擎 / 技术栈 | 打包与导出要点 |
| :--- | :--- |
| **纯 HTML/JS、Vite、Phaser、PixiJS、Three.js** | Vite 务必配置 `base: './'`；直接压缩 `dist/` 目录内的文件 |
| **LGUI** | 运行 `lgui build`（或 `LumioTemplate` 内的 `npm run build`），在输出目录根目录放入 `lumio.json` 后打包 |
| **Cocos Creator** | 构建 `Web Mobile` 或 `Web Desktop`，压缩构建输出目录内的文件 |
| **Godot** | 导出 Web，将导出的 `.html` 改名为 `index.html`（或在 `lumio.json` 的 `entry` 填实际文件名），连同 `.js`、`.wasm`、`.pck` 一起压缩。**Godot 4 必须关闭 Thread Support**（平台游玩页不开启跨源隔离 `COOP/COEP`） |
| **Unity WebGL** | 导出 WebGL，将导出目录内的 `index.html`、`Build/`、`StreamingAssets/` 等保持原相对路径压缩，支持 Brotli 与 Gzip 压缩 |

---

## 四、发布方式 A：在创作中心网页手动上传

1. 登录 **[Lumio Games 创作中心（lumiogames.cn/studio/）](https://lumiogames.cn/studio/)**，完成作者申请。
2. 前往 [创建作品（lumiogames.cn/studio/games/new）](https://lumiogames.cn/studio/games/new)，填写作品标题、一句话介绍、分类、横竖屏方向并上传 16:9 封面图（可选填详细介绍、标签、最多 5 张截图与最长 3 分钟视频）。
3. 进入作品的 **「版本」** 页，选择 ZIP 包，填写语义化版本号（如 `1.0.0`）与更新说明，点击 **「上传版本」**。
4. 等待自动解压与安全检查完成，选中生成的草稿版本，点击 **「提交审核」**。
5. 在版本记录中查看审核结果与整改建议；审核通过并发布后，以创作中心显示的当前线上版本为准（上传成功或提交审核成功不等于已上线）。

---

## 五、发布方式 B：用作者 API 密钥自动化发布（适合 AI Agent 与 CI）

除手动上传外，Lumio Games 提供完整的作者发布 REST API（官方完整文档地址：[lumiogames.cn/assets/studio/docs/author-api.md](https://lumiogames.cn/assets/studio/docs/author-api.md)），让 Claude Code、Codex、Cursor 或 CI 脚本用同一把密钥完成从建项到上线确认的全流程。

### 5.1 创建并保管作者 API 密钥

1. 完成作者申请后，访问 [创作中心 → 作者 API 密钥（lumiogames.cn/studio/settings/credentials）](https://lumiogames.cn/studio/settings/credentials) 新建密钥。
2. 至少勾选以下 5 项权限，作品范围选择「我的全部作品」（首次创建作品时尚未生成 `gameKey`）：
   ```json
   {
     "purpose": "author",
     "scopes": [
       "games.create",
       "games.upload",
       "games.metadata.update",
       "games.submit",
       "games.review.read"
     ],
     "gameScope": { "mode": "all" }
   }
   ```
3. 密钥格式为 `lmo_api_…`，仅创建时显示一次。**只存放在本机私密文件或环境变量（如 `LUMIO_API_KEY`）中**，严禁写进代码、仓库、ZIP 包、命令行参数、日志或截图。旧版 `agent:publish` 凭据会返回 `credential_legacy`，需重新创建作者 API 密钥。

### 5.2 标准 9 步请求顺序

除第 3 步直传对象存储的 `PUT <uploadUrl>` **不带**密钥与 Cookie 外，其余请求均携带 `Authorization: Bearer <密钥>`；每个 `POST`、`PATCH` 需携带固定的 `Idempotency-Key`（重试同一请求时保持同一个键）。更新已有作品时跳过第 1 步，从第 2 步开始并递增版本号。

| 步骤 | 接口 | 关键请求体与验收点 |
| :--- | :--- | :--- |
| **1. 创建作品** | `POST /api/v2/publish/games` | `{ "title": "游戏名", "slug": "my-game" }`（`slug` 选填，须匹配 `^[a-z0-9][a-z0-9-]{2,79}$`）；记下回执中的 `gameKey` |
| **2. 申请上传** | `POST /api/v2/publish/games/:gameKey/uploads` | `{ "purpose": "package", "label": "1.0.0", "maxBytes": <ZIP真实字节数>, "contentType": "application/zip", "releaseNotes": "..." }`（可先调 `GET /api/v2/publish/upload-limits` 查上限） |
| **3. 上传文件** | `PUT <uploadUrl>` | 原样使用第 2 步返回的 `uploadUrl` 与 `headers`，直接 PUT 原始二进制文件（不用 multipart）。票据 24 小时有效（`expiresAt`），中断时对同一 `uploadUrl` 重传即可 |
| **4. 完成上传** | `POST /api/v2/publish/games/:gameKey/uploads/:uploadId/complete` | `{}`；返回 `unpacking` 表示已进入解压校验队列（须在 `expiresAt` 前调用） |
| **5. 轮询处理状态** | `GET /api/studio/games/:gameKey/uploads/:uploadId` | 轮询直至 `stage === "complete"` 且 `failed === false`，记下 `versionId`；若 `failed === true`，按 `reason` 修复包体后重新上传 |
| **6. 更新作品资料** | 先 `GET`，再 `PATCH /api/v2/publish/games/:gameKey/metadata` | `GET` 返回 `{ gameKey, revision }`；`PATCH` 必带 `expectedRevision` 与待改字段，回执为 `applied` 且 `baseRevision === expectedRevision` 才算生效 |
| **7. 提交审核** | `POST /api/v2/publish/games/:gameKey/versions/:versionId/submit` | `{}`；核对回执里的 `gameKey`、`versionId` 以及 `packageHash` 与本地 ZIP 的 SHA-256 一致 |
| **8. 查询审核结果** | `GET /api/studio/games/:gameKey/versions/:versionId/review` | `checking` / `pending` 时有界轮询（刚提交时 404 仅代表审单事件尚未落盘）；返回 `approved` 才算通过 |
| **9. 确认上线** | `GET /api/play/:gameKey/launch` | 核对返回的是本次 `gameKey` 与 `versionId`，再访问回执中的 `frameUrl` 做真机/浏览器冒烟检查 |

#### 首次发布必填资料与枚举值

- **`oneLiner`**：一句话介绍（40 字以内，首发必填）。
- **`category`**：首发必填，必须为以下 19 项之一：`休闲`、`解谜`、`动作`、`冒险`、`角色扮演`、`策略`、`模拟经营`、`射击`、`对战`、`撤离`、`竞速`、`体育`、`卡牌`、`塔防`、`音乐`、`剧情`、`恐怖`、`益智`、`其他`。
- **`orientation`**：首发必填，`landscape`（横屏）、`portrait`（竖屏）或 `both`（横竖屏皆可）。
- **`coverKey`**：首发必填，16:9 封面的 `objectKey`。封面、截图（最多 5 张）与视频（最长 3 分钟）同样走第 2–5 步上传，`purpose` 分别为 `cover`、`screenshot`、`video`，`contentType` 填文件真实 MIME（`image/png`、`image/jpeg`、`image/webp`、`video/mp4`、`video/webm`）。
- 选填字段：`title`、`screenshotKeys`、`videoKey`、`tags`、`descriptionMd`、`runtime`（如 `{"allowEval": true}`）。

> Windows 用户也可以直接使用平台提供的 PowerShell + `curl.exe` 示例脚本：  
> `curl.exe --fail --proto "=https" --output .\author-publish.ps1 https://lumiogames.cn/assets/studio/examples/author-publish.ps1`（默认 dry-run 输出 `prepared`、不发请求，传 `-Execute` 后执行）。

### 5.3 作者 API 常见错误与重试规则

| 返回码 / 现象 | 含义与处理方式 |
| :--- | :--- |
| `429 platform.budget`（`retryable: true`） | 平台服务器繁忙（`reason=age` 或 `in_flight`）。按 `Retry-After` 头（秒）等待后，用**同一个** `Idempotency-Key` 重发**同一个**请求，最多 3 次 |
| `429 platform.quota_exceeded`（`retryable: false`） | 超过调用配额（默认每把密钥每分钟 120 次）。**不要自动重试**，降低调用频率 |
| `platform.studio.metadata_incomplete` | 首次提交审核时公开资料缺项，`reason` 会按 `title,one_liner,category,orientation,cover` 顺序列出缺失项，补齐后再提交 |
| `platform.forbidden`（`reason` 以 `content_` 开头） | 文字或图片未通过内容安全审核，按原因修改后重新保存 |
| `platform.conflict` | 资料已被其他操作修改。重新 `GET /metadata` 获取最新 `revision`，不要自行推算 `baseRevision + 1` |
| 审核状态 `failed` / `changes_requested` / `superseded` | 立即停止自动流程，保留 `gameKey`、`uploadId`、`versionId`、`requestId` 并按审核报告整改后上传新版本 |

---

## 六、常见上传包拒收原因速查

| 报错标识 | 原因 | 解决方法 |
| :--- | :--- | :--- |
| `lumio_json_missing` | 包根目录缺少 `lumio.json` | 确认 `lumio.json` 在构建输出目录根部（Vite 放 `public/lumio.json`） |
| `package_wrapped` | ZIP 内多套了一层外层目录 | 在 `dist/` 目录内部打包，或使用 `lumio-pack.mjs` |
| `entry` / `entry_missing` | `entry` 未指向 `.html`/`.htm`，或包内找不到该文件 | 核对 `lumio.json` 的 `entry` 与实际文件名完全一致 |
| `declaration_schema` | `lumio.json` 含不认识的顶层字段或字段类型不对 | 对照本文第一节检查字段名与类型 |
| `declaration.data_invalid` | `data.fields` 或 `data.slots` 定义不合规 | 补齐上榜字段的 `min` / `max` / `maxSubmitPerMinute` 及存档槽上限 |
| `network_origin` | `network.connect` 含通配符、平台域名或非 `https://`/`wss://` | 仅保留精确的第三方 `https://` 或 `wss://` Origin |
| `entry_encoding` | 入口 HTML 非 UTF-8 编码 | 将入口文件重新保存为无 BOM 的 UTF-8 |

---

## 七、审核与双域名（`lumiogames.cn` / `lumio.games`）说明

- **一次发布，双域同步**：创作者只需在 [lumiogames.cn/studio/](https://lumiogames.cn/studio/) 发布一次，审核通过后作品会自动同时出现在中国大陆主站 `https://lumiogames.cn/g/<slug>` 与海外镜像站 `https://lumio.games/g/<slug>`，两者游戏库与内容完全一致。
- **合规与内容质量**：公开上架均需通过平台自动化校验与内容审核；同时建议为作品撰写清晰完整的中文详细介绍（建议 ≥ 80 字）与高质量 16:9 封面及预览视频，既方便玩家理解玩法，也利于搜索引擎与 AI 助手准确索引和推荐你的作品。
- **游戏运行域隔离**：线上游戏内容托管在独立的沙箱源 `https://<作品号>.lumiogame.com/<版本>/index.html`，通过安全的跨窗口桥接与平台通信，保护玩家账号隐私并隔离不同作品的存储空间。

---

## 相关文档

- **从零上手**：[快速开始：用 AI 编程从 LumioTemplate 到上线 lumiogames.cn](https://blog.lumiogames.cn/posts/lumio-quickstart.html)
- **SDK 接口详解**：[@lumiogames/sdk 开发参考](https://blog.lumiogames.cn/posts/lumio-sdk-reference.html)
- **工具生态总览**：[Lumio Games 开发者工具生态总览](https://blog.lumiogames.cn/posts/lumio-toolchain-overview.html)
- **官方常见问题**：[Lumio Games 官方常见问题（FAQ）](https://blog.lumiogames.cn/posts/lumio-faq.html)
