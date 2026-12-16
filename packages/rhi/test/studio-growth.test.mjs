import test from 'node:test';
import assert from 'node:assert/strict';
import { createRhiHub, ok } from '../dist/index.js';
import { browser, frame, start } from './runtime-fixture.mjs';
import { createBilibiliToyDriver } from '../dist/drivers/bilibili-toy.js';
import { createWechatDriver } from '../dist/drivers/wechat.js';
import { createDouyinDriver } from '../dist/drivers/douyin.js';
import { createHeyboxDriver } from '../dist/drivers/heybox.js';
import { createWebDriver } from '../dist/drivers/web.js';
import { createCapacitorMobileDriver } from '../dist/drivers/capacitor-mobile.js';
import { createSteamDriver } from '../dist/drivers/steam.js';
import { createCrazyGamesDriver } from '../dist/drivers/crazygames.js';
import { createSimDriver } from '../dist/drivers/sim.js';

const sampleCatalog = {
  version: 1,
  studio: { name: 'LumioGames', accountId: '354315184' },
  games: [
    {
      id: 'laoba-jianbing',
      title: { 'zh-CN': '老八煎饼摊', en: 'Laoba Jianbing' },
      tagline: { 'zh-CN': '倍儿哏儿天津摊煎饼', en: 'Tianjin crepe sim' },
      category: 'casual',
      targets: {
        'bili-toy': { toyId: '63807997089792', slug: 'laoba-jianbing', live: true },
        wechat: { appId: 'wx_laoba', live: true },
        douyin: { appId: 'tt_laoba', live: true },
        heybox: { postId: 1001, live: true },
        web: { url: 'https://lumiogames.cn/g/laoba-jianbing', live: true },
        ios: { appId: '6700000001', live: true },
        android: { packageName: 'cn.lumiogames.laoba', live: true },
        steam: { appId: '3000001', live: true },
      },
    },
    {
      id: 'hat-king-brawl',
      title: { 'zh-CN': '帽王大乱斗', en: 'Hat King Brawl' },
      tagline: { 'zh-CN': '魔性抢帽大乱斗', en: 'Chaotic hat arena' },
      category: 'action',
      targets: {
        'bili-toy': { toyId: '99887766', slug: 'hat-king-brawl', live: true },
        wechat: { appId: 'wx_hatking', path: 'pages/index', live: true },
        douyin: { appId: 'tt_hatking', live: true },
        heybox: { appId: 'hb_hatking', live: true },
        web: { url: 'https://lumiogames.cn/g/hat-king-brawl', live: true },
        ios: { appId: '6700000002', live: true },
        android: { packageName: 'cn.lumiogames.hatking', live: true },
        steam: { appId: '3000002', live: true },
      },
    },
    {
      id: 'unreleased-draft',
      title: { 'zh-CN': '开发中新作' },
      targets: {
        'bili-toy': { toyId: '111', live: false },
        wechat: { appId: 'wx_draft', live: false },
      },
    },
  ],
};

test('Bilibili Toy supports toy cross-promo navigation, shared flags, distinct 4-way growth checks and challenge params', async () => {
  const navCalls = [];
  const shareCalls = [];
  const sharedStore = new Map();
  const events = [];
  const sdk = {
    async isSupport() {
      return true;
    },
    async navigate(opts) {
      navCalls.push(opts);
    },
    async share(opts) {
      shareCalls.push(opts);
    },
    async getAuthorProfile() {
      return { name: 'LumioGames', fans: 512, face: 'https://i0.hdslb.com/a.jpg' };
    },
    async getAuthorRelation() {
      return { isFollowing: true };
    },
    async getAuthorVideoRange() {
      return { items: [{ bvid: 'BV1LAOBA8888', title: '老八煎饼摊实机试玩' }] };
    },
    async getVideoUserActions() {
      return { items: [{ bvid: 'BV1LAOBA8888', liked: true, favorited: false, coined: true }] };
    },
    async getSharedStorage(id, keys) {
      const out = {};
      for (const k of keys) if (sharedStore.has(id + ':' + k)) out[k] = sharedStore.get(id + ':' + k);
      return out;
    },
    async setSharedStorage(id, items) {
      for (const [k, v] of Object.entries(items)) sharedStore.set(id + ':' + k, v);
    },
  };
  const win = {
    top: null,
    location: { search: '?inv=ABC123&seed=2026-12-14&chal=685&from=OldWang' },
    navigator: {},
    document: {},
  };
  win.top = win;
  const hub = createRhiHub(
    createBilibiliToyDriver({
      sdk,
      window: win,
      authorId: '354315184',
      videoMatchPattern: /煎饼|老八/i,
    }),
    {
      region: 'cn',
      analytics: (e) => {
        events.push(e);
        return { ok: true, value: 'delivered' };
      },
      studio: {
        currentGameId: 'laoba-jianbing',
        catalog: sampleCatalog,
      },
    },
  );
  assert.equal((await hub.init()).ok, true);

  // Studio catalog strictly hides live:false draft and marks current vs sibling
  const games = hub.studio.listGames();
  assert.deepEqual(
    games.map((g) => ({ id: g.id, current: g.current, canOpen: g.canOpen })),
    [
      { id: 'laoba-jianbing', current: true, canOpen: false },
      { id: 'hat-king-brawl', current: false, canOpen: true },
    ],
  );
  assert.deepEqual(hub.studio.describe(), { state: 'available', mode: 'hub', siblingCount: 1 });

  // Jump to sibling Toy
  const jump = await hub.studio.openGame('hat-king-brawl', { campaign: 'studio_wall' });
  assert.deepEqual(jump, { ok: true, value: { gameId: 'hat-king-brawl', method: 'toyNavigate' } });
  assert.deepEqual(navCalls[0], { type: 'toy', id: '99887766' });
  assert.ok(events.some((e) => e.name === 'studio_cross_jump' && e.props?.to === 'hat-king-brawl'));

  // Shared cross-game visited flag
  assert.deepEqual(await hub.studio.hasPlayed('hat-king-brawl'), { ok: true, value: false });
  assert.equal((await hub.studio.markPlayed('hat-king-brawl')).ok, true);
  assert.deepEqual(await hub.studio.hasPlayed('hat-king-brawl'), { ok: true, value: true });

  // Distinct 4-way growth snapshot (follow + like + fav + coin)
  const snap = await hub.growth.snapshot();
  assert.equal(snap.ok, true);
  assert.equal(snap.value.author?.fans, 512);
  const byKind = Object.fromEntries(snap.value.tasks.map((t) => [t.kind, t]));
  assert.equal(byKind.follow_author.completed, true);
  assert.equal(byKind.video_like.completed, true);
  assert.equal(byKind.video_favorite.completed, false);
  assert.equal(byKind.video_coin.completed, true);
  assert.equal(byKind.video_like.meta?.bvid, 'BV1LAOBA8888');

  // Triggering video_favorite navigates to the featured video
  const trig = await hub.growth.triggerTask('video_favorite');
  assert.equal(trig.ok, true);
  assert.deepEqual(navCalls[1], { type: 'video', id: 'BV1LAOBA8888' });

  // Launch params and challenge shareLink forwarding
  const launch = await hub.share.readLaunchParams();
  assert.deepEqual(launch, {
    ok: true,
    value: { inv: 'ABC123', seed: '2026-12-14', chal: '685', from: 'OldWang' },
  });
  await hub.share.shareLink({ inviteCode: 'ME88', params: { seed: '2026-12-15', chal: '720' } });
  assert.match(shareCalls[0].path, /^index\.html\?/);
  assert.match(shareCalls[0].path, /inv=ME88/);
  assert.match(shareCalls[0].path, /seed=2026-12-15/);
  assert.match(shareCalls[0].path, /chal=720/);

  hub.dispose();
});

test('WeChat and Douyin drivers jump via navigateToMiniProgram / showMoreGamesModal and forward challenge query params', async () => {
  const wxCalls = [];
  const wxNs = {
    getLaunchOptionsSync: () => ({ scene: 1001, query: { inv: 'WX1', seed: 'day9', chal: '550' } }),
    onShow: () => {},
    onHide: () => {},
    shareAppMessage: (args) => wxCalls.push(['share', args]),
    navigateToMiniProgram: (args) => {
      wxCalls.push(['nav', args]);
      args.success?.({});
    },
    getStorageSync: () => '',
    setStorageSync: () => {},
  };
  const wxHub = createRhiHub(createWechatDriver({ namespace: wxNs }), {
    region: 'cn',
    studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog },
  });
  await wxHub.init();
  assert.deepEqual(await wxHub.share.readLaunchParams(), {
    ok: true,
    value: { inv: 'WX1', seed: 'day9', chal: '550' },
  });
  await wxHub.share.shareLink({ title: '比比', inviteCode: 'W2', params: { seed: 's1', chal: '999' } });
  assert.match(wxCalls[0][1].query, /seed=s1/);
  assert.match(wxCalls[0][1].query, /inv=W2/);
  const wxJump = await wxHub.studio.openGame('hat-king-brawl', { campaign: 'hub' });
  assert.deepEqual(wxJump, { ok: true, value: { gameId: 'hat-king-brawl', method: 'nativeMiniProgram' } });
  assert.equal(wxCalls[1][1].appId, 'wx_hatking');
  assert.equal(wxCalls[1][1].extraData.fromGame, 'laoba-jianbing');
  assert.equal(wxHub.growth.defaultTasks().includes('share_challenge'), false, 'WeChat must never incentivize sharing');
  assert.equal(wxHub.growth.defaultTasks().includes('support_author'), false, 'WeChat gates support_author on rewarded ad unit');
  wxHub.dispose();

  const wxAdHub = createRhiHub(
    createWechatDriver({
      namespace: { ...wxNs, createGameClubButton: () => ({}), showModal: () => {}, createRewardedVideoAd: () => ({}) },
      adUnits: { rewarded: 'adunit-test-1' },
    }),
    { region: 'cn', studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await wxAdHub.init();
  assert.deepEqual(wxAdHub.growth.defaultTasks(), ['community_post', 'revisit', 'support_author']);
  wxAdHub.dispose();

  const ttCalls = [];
  const ttNs = {
    getLaunchOptionsSync: () => ({ query: {} }),
    onShow: () => {},
    onHide: () => {},
    navigateToMiniProgram: (args) => {
      ttCalls.push(['nav', args]);
      args.success?.({});
    },
    showMoreGamesModal: (args) => {
      ttCalls.push(['more', args]);
      args.success?.({});
    },
    getStorageSync: () => '',
    setStorageSync: () => {},
  };
  const ttHub = createRhiHub(createDouyinDriver({ namespace: ttNs }), {
    region: 'cn',
    studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog },
  });
  await ttHub.init();
  const more = await ttHub.studio.openMoreGames('title_wall');
  assert.deepEqual(more, { ok: true, value: { gameId: 'hat-king-brawl', method: 'moreGamesModal' } });
  assert.equal(ttCalls[0][1].appLaunchOptions[0].appId, 'tt_hatking');
  ttHub.dispose();
});

test('Store isolation holds on iOS, Android, Steam, Heybox, Web (remote catalog) and CrazyGames', async () => {
  const opened = [];
  const iosHub = createRhiHub(
    createCapacitorMobileDriver({
      platform: 'ios',
      plugins: {
        Browser: {
          async open({ url }) {
            opened.push(['ios', url]);
          },
        },
      },
    }),
    { studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await iosHub.init();
  const iosJump = await iosHub.studio.openGame('hat-king-brawl');
  assert.deepEqual(iosJump, { ok: true, value: { gameId: 'hat-king-brawl', method: 'storeUrl' } });
  assert.equal(opened[0][1], 'https://apps.apple.com/app/id6700000002');
  iosHub.dispose();

  const androidHub = createRhiHub(
    createCapacitorMobileDriver({
      platform: 'android',
      plugins: {
        Browser: {
          async open({ url }) {
            opened.push(['android', url]);
          },
        },
      },
    }),
    { studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await androidHub.init();
  await androidHub.studio.openGame('hat-king-brawl');
  assert.equal(opened[1][1], 'https://play.google.com/store/apps/details?id=cn.lumiogames.hatking');
  androidHub.dispose();

  const steamHub = createRhiHub(
    createSteamDriver({
      async status() {
        return { ok: true, language: 'schinese' };
      },
      async openUrl(url) {
        opened.push(['steam', url]);
        return { ok: true, value: undefined };
      },
    }),
    { studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await steamHub.init();
  await steamHub.studio.openGame('hat-king-brawl');
  assert.equal(opened[2][1], 'https://store.steampowered.com/app/3000002');
  steamHub.dispose();

  // Heybox local uses navigation.openAppPage and never fetches remote catalog
  const hbNav = [];
  let remoteFetched = false;
  const hbHub = createRhiHub(
    createHeyboxDriver({
      user: {
        async getInfo() {
          return { isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'u1' } };
        },
      },
      navigation: {
        async openAppPage(opts) {
          hbNav.push(opts);
        },
      },
      share: {
        getExtra: () => ({ seed: 'hb1', chal: '420' }),
      },
    }),
    {
      studio: {
        currentGameId: 'laoba-jianbing',
        catalog: sampleCatalog,
        catalogMode: 'remote-with-fallback',
        catalogUrl: 'https://hotfix.lumiogames.cn/studio/catalog.json',
        fetch: async () => {
          remoteFetched = true;
          return { ok: true, async json() { return sampleCatalog; } };
        },
      },
    },
  );
  await hbHub.init();
  await hbHub.studio.refreshCatalog();
  assert.equal(remoteFetched, false);
  assert.deepEqual(await hbHub.share.readLaunchParams(), { ok: true, value: { seed: 'hb1', chal: '420' } });
  const hbJump = await hbHub.studio.openGame('hat-king-brawl');
  assert.deepEqual(hbJump, { ok: true, value: { gameId: 'hat-king-brawl', method: 'appPage' } });
  assert.equal(hbNav[0].target, 'mini_program');
  assert.equal(hbNav[0].miniProgramId, 'hb_hatking');
  assert.equal(hbNav[0].extra?.from, 'laoba-jianbing');
  hbHub.dispose();

  // CrazyGames strictly blocks cross-promo game cards
  const cgHub = createRhiHub(
    createCrazyGamesDriver({
      sdk: {
        environment: 'local',
        async init() {},
      },
    }),
    { studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await cgHub.init();
  assert.equal(cgHub.studio.listGames().length, 0);
  cgHub.dispose();

  // Web supports remote catalog refresh with fallback
  const win = {
    top: null,
    location: { search: '' },
    navigator: {},
    document: {},
    open: () => ({ opener: null, location: { replace: (u) => opened.push(['web', u]) } }),
  };
  win.top = win;
  const webHub = createRhiHub(createWebDriver({ window: win, publicUrl: 'https://lumiogames.cn/g/laoba-jianbing' }), {
    region: 'cn',
    studio: {
      currentGameId: 'laoba-jianbing',
      catalog: { studio: { name: 'LumioGames' }, games: [sampleCatalog.games[0]] },
      catalogMode: 'remote-with-fallback',
      catalogUrl: { cn: 'https://hotfix.lumiogames.cn/studio/catalog.json' },
      fetch: async () => ({ ok: true, async json() { return sampleCatalog; } }),
    },
  });
  await webHub.init();
  assert.equal(webHub.studio.describe().mode, 'gifts-only');
  const refreshed = await webHub.studio.refreshCatalog();
  assert.equal(refreshed.ok, true);
  assert.equal(webHub.studio.describe().mode, 'hub');
  assert.equal(webHub.studio.listGames().length, 2);
  await webHub.studio.openGame('hat-king-brawl');
  assert.equal(opened.at(-1)[1], 'https://lumiogames.cn/g/hat-king-brawl');
  webHub.dispose();

  // Sim driver exercises full studio + growth lifecycle
  const simHub = createRhiHub(createSimDriver({ launchParams: { seed: 'sim1', chal: '300' } }), {
    studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog },
  });
  await simHub.init();
  assert.deepEqual(await simHub.share.readLaunchParams(), { ok: true, value: { seed: 'sim1', chal: '300' } });
  const simTrig = await simHub.growth.triggerTask('follow_author');
  assert.deepEqual(simTrig, { ok: true, value: { triggered: true, completed: true } });
  const simChk = await simHub.growth.checkTask('follow_author');
  assert.equal(simChk.ok && simChk.value.completed, true);
  simHub.dispose();
});

test('Heybox growth tasks verify follow, in-game post like/favorite, share topics, and login switch', async () => {
  let followStatus = 'not_following';
  let liked = false;
  let favorited = false;
  let userId = 'u1';
  const events = new Map();
  const shareCalls = [];
  const screenshotCalls = [];
  const navCalls = [];
  let editorOpened = 0;
  const postObj = {
    _tag: 'heybox-post-module',
    async get() {
      return { id: 'p9001', title: '老八煎饼摊官帖', viewer: { liked, favorited } };
    },
    async setLiked(v) {
      assert.equal(this._tag, 'heybox-post-module', 'setLiked must keep sdk.post receiver');
      liked = v;
    },
    async setFavorited(v) {
      assert.equal(this._tag, 'heybox-post-module', 'setFavorited must keep sdk.post receiver');
      favorited = v;
    },
    comments: {
      async openEditor() {
        editorOpened++;
      },
    },
  };
  const hbHub = createRhiHub(
    createHeyboxDriver(
      {
        user: {
          async getInfo() {
            return {
              isHeyboxAppLoggedIn: true,
              authorization: { profile: 'granted' },
              userInfo: { app_user_id: userId, profile: { nickname: `user-${userId}` } },
            };
          },
          async getFollowStatus() {
            return followStatus;
          },
          async requestFollowAuthor() {
            followStatus = 'following';
            return followStatus;
          },
        },
        post: postObj,
        navigation: {
          async openAppPage(o) {
            navCalls.push(o);
          },
        },
        share: {
          async showShareMenu(o) {
            shareCalls.push(o);
          },
          async screenshot(o) {
            screenshotCalls.push(o);
          },
          getExtra: () => ({}),
        },
        on(ev, cb) {
          events.set(ev, cb);
          return () => events.delete(ev);
        },
      },
      { shareTopics: ['老八煎饼摊'], watermarkTheme: 'dark' },
    ),
    { studio: { currentGameId: 'laoba-jianbing', catalog: sampleCatalog } },
  );
  await hbHub.init();
  assert.deepEqual(hbHub.growth.defaultTasks(), ['follow_author', 'post_like', 'post_favorite', 'share_challenge']);

  const snap0 = await hbHub.growth.snapshot(undefined, { force: true });
  assert.equal(snap0.ok, true);
  assert.equal(snap0.value.tasks.find((t) => t.kind === 'follow_author').completed, false);
  assert.equal(snap0.value.tasks.find((t) => t.kind === 'post_like').completed, false);
  assert.equal(snap0.value.tasks.find((t) => t.kind === 'post_favorite').completed, false);

  const followRes = await hbHub.growth.triggerTask('follow_author');
  assert.deepEqual(followRes, { ok: true, value: { triggered: true, completed: true, meta: { followStatus: 'following' } } });

  const openPostRes = await hbHub.growth.triggerTask('community_post');
  assert.deepEqual(openPostRes, { ok: true, value: { triggered: true, completed: true, meta: { postId: 'p9001' } } });
  assert.deepEqual(navCalls[0], { target: 'post_detail', linkId: 'p9001' });
  assert.equal(editorOpened, 0, '看官文应优先跳 post_detail，不误弹评论编辑器');

  const likeRes = await hbHub.growth.triggerTask('post_like');
  assert.deepEqual(likeRes, { ok: true, value: { triggered: true, completed: true, meta: { postId: 'p9001' } } });
  assert.equal(liked, true);

  const favRes = await hbHub.growth.triggerTask('post_favorite');
  assert.deepEqual(favRes, { ok: true, value: { triggered: true, completed: true, meta: { postId: 'p9001' } } });
  assert.equal(favorited, true);

  const snap1 = await hbHub.growth.snapshot(undefined, { force: true });
  assert.equal(snap1.value.tasks.find((t) => t.kind === 'follow_author').completed, true);
  assert.equal(snap1.value.tasks.find((t) => t.kind === 'post_like').completed, true);
  assert.equal(snap1.value.tasks.find((t) => t.kind === 'post_favorite').completed, true);

  await hbHub.share.shareLink({ title: '老八煎饼摊', text: '来比比', inviteCode: 'ABC123' });
  assert.deepEqual(shareCalls[0].post, { topics: ['老八煎饼摊'] });
  await hbHub.share.shareImage({});
  assert.equal(screenshotCalls[0].watermarkTheme, 'dark');
  assert.equal(screenshotCalls[0].saveToAlbum, true);
  assert.deepEqual(screenshotCalls[0].post, { topics: ['老八煎饼摊'] });

  userId = 'u2';
  events.get('heybox_app_login_change')?.();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(hbHub.session.playerId, 'u2');
  hbHub.dispose();
  assert.equal(events.size, 0);
});

const studio = { currentGameId: 'laoba-jianbing' };

test('growth claims are explicit, idempotent and scoped to game, player and sign-in state', async (t) => {
  const driver = createSimDriver({ playerId: 'one', completedTasks: ['follow_author'] });
  const hub = await start(t, driver, { studio });
  const check = await hub.growth.checkTask('follow_author');
  assert.equal(check.value.completed, true);
  assert.equal(check.value.claimed, false);
  assert.deepEqual(await hub.growth.claimedTasks(), ok([]));
  const tasks = ['follow_author', 'video_coin', 'share_challenge'];
  const results = await Promise.all([...tasks, ...tasks].map((kind) => hub.growth.markClaimed(kind)));
  assert(results.every((r) => r.ok));
  assert.deepEqual(await hub.growth.claimedTasks(), ok(tasks));
  const snap = await hub.growth.snapshot(['follow_author', 'share_challenge', 'video_like']);
  assert.deepEqual(snap.value.tasks.map((s) => [s.completed, s.claimed]), [
    [true, true], [false, true], [false, false],
  ]);
  assert.equal((await hub.growth.checkTask('share_challenge')).value.claimed, true);
  driver.setSession({ signedIn: false, playerId: null });
  assert.deepEqual(await hub.growth.isClaimed('video_coin'), ok(false));
  driver.setSession({ signedIn: true, playerId: 'two' });
  assert.deepEqual(await hub.growth.claimedTasks(), ok([]));
  driver.setSession({ signedIn: true, playerId: 'one' });
  const other = await start(t, driver, { studio: { currentGameId: 'other' } });
  assert.deepEqual(await other.growth.claimedTasks(), ok([]));
  hub.dispose();
  assert.equal((await hub.growth.markClaimed('video_like')).code, 'session.disposed');
  await hub.init();
  assert.deepEqual(await hub.growth.claimedTasks(), ok(tasks));
});

test('growth claims use Toy shared flags across launches, with one read per snapshot and no duplicate writes', async (t) => {
  const shared = {};
  let reads = 0, writes = 0;
  const open = () => start(t, createBilibiliToyDriver({
    sharedStorageId: 'gifts',
    sdk: {
      isSupport: async () => true,
      getMyRank: async () => ({ ranked: false }),
      getSharedStorage: async (id) => {
        assert.equal(id, 'gifts');
        reads++;
        return shared;
      },
      setSharedStorage: async (id, items) => {
        assert.equal(id, 'gifts');
        writes++;
        Object.assign(shared, items);
      },
    },
  }), { studio });
  const hub = await open();
  assert.equal(hub.session.playerId, null);
  const marks = await Promise.all(hub.growth.defaultTasks().map((task) => hub.growth.markClaimed(task)));
  assert(marks.every((r) => r.ok));
  assert.equal(reads, 1);
  assert((await hub.growth.markClaimed('video_favorite')).ok);
  assert.equal(writes, 1);
  hub.dispose();
  const next = await open();
  reads = 0;
  const snapshot = await next.growth.snapshot();
  assert.equal(reads, 1);
  assert.equal(snapshot.value.tasks.find((s) => s.kind === 'video_favorite').claimed, true);
  assert.equal(snapshot.value.tasks.find((s) => s.kind === 'video_favorite').completed, false);
});

test('unreadable claims never get overwritten or turn an unverified task into a reward', async (t) => {
  const b = browser();
  let raw = '[false]', writes = 0;
  b.window.localStorage = { getItem: () => raw, setItem: () => { writes++; } };
  const hub = await start(t, createWebDriver({ window: b.window }), { studio });
  assert.equal((await hub.growth.markClaimed('video_coin')).code, 'input.invalid');
  assert.equal((await hub.growth.checkTask('video_coin')).value.claimed, undefined);
  raw = null;
  assert.equal((await hub.growth.markClaimed('not a task')).code, 'input.invalid');
  assert.equal((await hub.growth.markClaimed('not_a_task')).code, 'input.invalid');
  assert.equal(writes, 0);
});

test('growth claims survive local fallback and report failure if neither store works', async (t) => {
  let localOnly = true, offline = false;
  const driver = createSimDriver({
    fault: (op) => {
      if (localOnly && op.startsWith('studio.')) return 'platform.not_granted';
      if (offline && op.startsWith('storage.')) return 'net.offline';
    },
  });
  const hub = await start(t, driver, { studio });
  assert((await hub.growth.markClaimed('post_like')).ok);
  localOnly = false;
  assert.deepEqual(await hub.growth.isClaimed('post_like'), ok(true));
  assert((await hub.growth.markClaimed('post_like')).ok);
  offline = true;
  assert.deepEqual(await hub.growth.isClaimed('post_like'), ok(true), 'a repeated acknowledgement repairs a missing copy');
  offline = false;
  assert((await hub.growth.markClaimed('video_like')).ok);
  offline = true;
  assert.deepEqual(await hub.growth.claimedTasks(), ok(['post_like', 'video_like']));
  localOnly = true;
  assert.equal((await hub.growth.markClaimed('video_coin')).ok, false);
  assert.equal((await hub.growth.isClaimed('video_coin')).ok, false);
  assert.equal((await hub.growth.checkTask('video_like')).ok, true, 'claim errors must not break verification');
  const noGame = await start(t, driver);
  assert.equal((await noGame.growth.markClaimed('video_like')).code, 'input.invalid');
});

test('switching accounts invalidates pending claim writes, snapshots and their local fallback', async (t) => {
  const driver = createSimDriver();
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  let writes = 0;
  const hub = await start(t, driver, {
    studio,
    middleware: [async ({ feature }, next) => {
      if (feature === 'studio.getSharedFlag') {
        entered.resolve();
        await gate.promise;
      }
      if (feature === 'studio.setSharedFlag' || feature === 'storage.set') writes++;
      return next();
    }],
  });
  const mark = hub.growth.markClaimed('video_like');
  const snapshot = hub.growth.snapshot();
  const played = hub.studio.hasPlayed('sibling');
  await entered.promise;
  driver.setSession({ signedIn: true, playerId: 'new' });
  gate.resolve();
  assert.equal((await mark).code, 'session.changed');
  assert.equal((await snapshot).code, 'session.changed');
  assert.equal((await played).code, 'session.changed');
  assert.equal(writes, 0);
  assert.deepEqual(await hub.growth.claimedTasks(), ok([]));
});

test('Heybox native storage keeps scoped claims without a browser or cloud save', async (t) => {
  const saved = new Map();
  let user = 'guest';
  const sdk = {
    user: { getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: user } }) },
    storage: {
      getStorage: async ({ key }) => ({ data: saved.get(key) }),
      setStorage: async ({ key, data }) => {
        assert.match(key, /^[a-zA-Z0-9_-]{1,128}$/);
        saved.set(key, data);
      },
    },
  };
  const open = (opts) => start(t, createHeyboxDriver(sdk, opts), { studio });
  const b = browser();
  b.window.localStorage = { getItem: () => null, setItem: () => {} };
  const first = await open({ window: b.window, preferNativeStorage: true });
  assert.equal(first.storage.kind, 'local');
  assert((await first.growth.markClaimed('share_challenge')).ok);
  first.dispose();
  const hub = await open();
  assert.deepEqual(await hub.growth.isClaimed('share_challenge'), ok(true));
  user = 'other:玩家';
  await hub.profile.requestProfile();
  assert.deepEqual(await hub.growth.isClaimed('share_challenge'), ok(false));
  assert((await hub.growth.markClaimed('post_like')).ok);
  assert.equal(saved.size, 2);
});

test('Toy without an account probe keeps the host player’s shared flags separate from device storage', async (t) => {
  const b = browser(), local = new Map();
  b.window.localStorage = { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, v) };
  let flags = {}, liked = true;
  const hub = await start(t, createBilibiliToyDriver({
    window: b.window,
    promoBvid: 'BV1test',
    sdk: {
      isSupport: async () => true,
      getVideoUserActions: async () => ({ liked }),
      getSharedStorage: async () => flags,
      setSharedStorage: async (_, values) => { Object.assign(flags, values); },
    },
  }), { studio });
  assert((await hub.growth.markClaimed('video_coin')).ok);
  assert.equal(Object.keys(flags).length, 1);
  assert.equal((await hub.growth.checkTask('video_like')).value.completed, true);
  flags = {};
  liked = false;
  b.emit('pageshow');
  assert.equal((await hub.growth.checkTask('video_like')).value.completed, false);
  assert.deepEqual(await hub.growth.isClaimed('video_coin'), ok(false));
  assert.equal(local.size, 0);
});

test('Heybox returning from a profile prompt keeps the pending result for the same account', async (t) => {
  const events = new Map(), profile = Promise.withResolvers();
  let reads = 0;
  const hub = await start(t, createHeyboxDriver({
    user: { getInfo: async () => ++reads === 1
      ? { isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'u' } }
      : profile.promise },
    auth: { getAccountState: async () => ({ isHeyboxAppLoggedIn: true, accountKey: 'a' }) },
    on: (name, fn) => { events.set(name, fn); return () => events.delete(name); },
  }));
  await frame();
  const request = hub.profile.requestProfile();
  events.get('show')();
  await frame();
  profile.resolve({
    isHeyboxAppLoggedIn: true,
    authorization: { profile: 'granted' },
    userInfo: { app_user_id: 'u', profile: { nickname: 'player' } },
  });
  assert.deepEqual(await request, ok({ nickname: 'player', avatarUrl: null }));
  assert.equal(reads, 2);
});

test('Heybox honors a confirmed logout even if getInfo is still returning the old user', async (t) => {
  const events = new Map();
  let loggedIn = true;
  const hub = await start(t, createHeyboxDriver({
    user: { getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'old' } }) },
    auth: { getAccountState: async () => ({ isHeyboxAppLoggedIn: loggedIn, accountKey: loggedIn ? 'a' : null }) },
    on: (name, fn) => { events.set(name, fn); return () => events.delete(name); },
  }));
  await frame();
  events.get('heybox_app_login_change')({ isHeyboxAppLoggedIn: false });
  await frame();
  assert.equal(hub.session.signedIn, false);
  events.get('show')();
  await frame();
  assert.equal(hub.session.playerId, 'old');
  loggedIn = false;
  events.get('show')();
  await frame();
  assert.equal(hub.session.signedIn, false);
});

test('Heybox failed forced post refresh cannot resurrect a previously liked post', async (t) => {
  let reads = 0;
  const hub = await start(t, createHeyboxDriver({
    user: { getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: 'u' } }) },
    post: { get: async () => {
      if (++reads === 2) throw { code: 'RATE_LIMITED' };
      return { viewer: { liked: reads === 1 } };
    } },
  }));
  assert.equal((await hub.growth.checkTask('post_like')).value.completed, true);
  assert.equal((await hub.growth.checkTask('post_like', { force: true })).value.completed, false);
  assert.equal((await hub.growth.checkTask('post_like')).value.completed, false);
});

test('Heybox invalidates in-flight viewer reads on profile switch and never writes for a stale trigger', async (t) => {
  const old = Promise.withResolvers();
  let id = 'one', likes = 0, reads = 0;
  const hub = await start(t, createHeyboxDriver({
    user: { getInfo: async () => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: id } }) },
    post: {
      get: async () => ++reads === 1 ? old.promise : { id: 'new', viewer: { liked: false } },
      setLiked: async () => { likes++; },
    },
  }), { studio });
  const oldTrigger = hub.growth.triggerTask('post_like');
  id = 'two';
  await hub.profile.requestProfile();
  const fresh = hub.growth.checkTask('post_like');
  old.resolve({ id: 'old', viewer: { liked: false } });
  assert.equal((await oldTrigger).code, 'session.changed');
  assert.equal(likes, 0);
  assert.equal((await fresh).value.meta.postId, 'new');
  assert.equal((await hub.growth.checkTask('post_like')).value.meta.postId, 'new');
  assert.equal(reads, 2);
});

test('Heybox login events supersede slow identity reads, pending shares and cloud writes immediately', async (t) => {
  const stale = Promise.withResolvers(), read = Promise.withResolvers(), events = new Map();
  const share = Promise.withResolvers();
  const info = (id) => ({ isHeyboxAppLoggedIn: true, userInfo: { app_user_id: id } });
  let calls = 0, writes = 0;
  const hub = await start(t, createHeyboxDriver({
    user: { getInfo: async () => ++calls === 2 ? stale.promise : info(String(calls)) },
    share: { showShareMenu: () => share.promise },
    cloud: { storage: { getStorage: () => read.promise, setStorage: async () => { writes++; } } },
    on: (name, fn) => { events.set(name, fn); return () => events.delete(name); },
  }));
  const save = hub.cloudSave.write('p', 1, null);
  const shared = hub.share.shareLink();
  await frame();
  events.get('heybox_app_login_change')();
  read.resolve();
  share.resolve();
  await frame();
  assert.equal(writes, 0);
  assert.equal((await save).code, 'session.changed');
  assert.equal((await shared).code, 'session.changed');
  events.get('heybox_app_login_change')();
  await frame();
  stale.resolve(info('stale'));
  await frame();
  assert.equal(hub.session.playerId, '3');
  hub.dispose();
  assert.equal(events.size, 0);
});

test('Toy batches concurrent video checks, matches the requested BV and refreshes after navigation', async (t) => {
  let videos = 0, actions = 0, liked = false;
  const hub = await start(t, createBilibiliToyDriver({
    sdk: {
      isSupport: async () => true,
      navigate: async () => { liked = true; },
      getAuthorVideoRange: async () => {
        videos++;
        return [{ bvid: 'BV1test' }];
      },
      getVideoUserActions: async () => {
        actions++;
        return { items: [{ bvid: 'BVother', liked: true }, { bvid: 'BV1test', liked, coined: true }] };
      },
    },
  }), { studio });
  const snapshot = await hub.growth.snapshot(undefined, { force: true });
  assert.deepEqual([videos, actions], [1, 1]);
  assert.deepEqual(snapshot.value.tasks.slice(1).map((task) => task.completed), [false, false, true]);
  await hub.growth.triggerTask('video_like');
  assert.equal((await hub.growth.checkTask('video_like')).value.completed, true);
  assert.equal(actions, 2);
});

test('Toy account changes invalidate cached ranks, videos, actions and outstanding calls', async (t) => {
  const old = Promise.withResolvers();
  let change, video = 'BVfirst', scores = 0;
  const hub = await start(t, createBilibiliToyDriver({
    identity: { signedIn: true, playerId: 'one' },
    onIdentityChange: (fn) => { change = fn; return () => { change = undefined; }; },
    sdk: {
      isSupport: async () => true,
      navigate: async () => {},
      getAuthorVideoRange: async () => [{ bvid: video }],
      getVideoUserActions: async () => video === 'BVfirst' ? old.promise : { liked: false },
      submitScore: async ({ score }) => { scores++; return { score }; },
    },
  }), { studio });
  await hub.leaderboard.submit('1', 100);
  const first = hub.growth.checkTask('video_like');
  await frame();
  video = 'BVsecond';
  change({ signedIn: true, playerId: 'two' });
  const next = await hub.growth.checkTask('video_like');
  assert.equal(next.value.meta.bvid, 'BVsecond');
  old.resolve({ liked: true });
  assert.equal((await first).code, 'session.changed');
  assert.equal((await hub.growth.checkTask('video_like')).value.completed, false);
  await hub.leaderboard.submit('1', 10);
  assert.equal(scores, 2);
  hub.dispose();
  assert.equal(change, undefined);
});

test('Toy re-probes anonymous login on return and does not share device claims between unidentified players', async (t) => {
  const b = browser();
  const local = new Map();
  b.window.localStorage = { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, v) };
  let signedIn = false;
  const hub = await start(t, createBilibiliToyDriver({
    window: b.window,
    sdk: {
      isSupport: async () => true,
      getMyRank: async () => {
        if (!signedIn) throw { code: '-101' };
        return { ranked: false };
      },
      getCloudStorage: async () => ({}),
    },
  }), { studio });
  assert.equal(hub.availability('cloudSave.read'), 'guest_restricted');
  signedIn = true;
  b.emit('visibilitychange', b.document);
  await frame();
  assert.equal(hub.availability('cloudSave.read'), 'available');
  assert.equal((await hub.growth.markClaimed('video_coin')).ok, false);
  assert.equal(local.size, 0);
  signedIn = false;
  b.emit('pageshow');
  await frame();
  assert.equal(hub.availability('cloudSave.read'), 'guest_restricted');
});
