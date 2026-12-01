/**
 * 站点信息缓存：对照 D:\gce extension/src/core/utils/siteCache.ts 还原。
 *
 * 真实扩展用 chrome.storage.local 存缓存；网页没有这个 API，这里用 localStorage
 * 做等价替代（同样是纯本地存储，不联网、不上传）。
 *
 * 真实扩展的图标/标题抓取（favicon.js）靠 chrome 扩展的 host_permissions 或
 * _favicon 特权接口绕开跨域限制，这两者在普通网页里都不存在：
 *   - 网页 fetch() 读取任意网站的 HTML/图标字节会被目标网站的 CORS 策略拒绝
 *     （大多数网站不会给图标/首页开放跨域响应头）。
 *   - 引入第三方 CORS 代理可以绕开，但那样会把用户要收藏的网址发给代理服务器，
 *     与本项目"数据仅保存在本机浏览器中，不上传、不追踪"的说明相悖。
 * 因此这里仅通过 <img src> 展示 Google 的公开 favicon 服务（跟本项目早已采用的
 * faviconUrl() 一致），不读取、不缓存图标的二进制内容；也不抓取网页标题——
 * 名称留空时与原逻辑一致地从域名推导（见 app.js 的 nameFromHost）。
 */
(function () {
  const CACHE_KEY = 'gce_web_site_cache_v1';
  const TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_ENTRIES = 300;

  function readAll() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      const map = raw ? JSON.parse(raw) : {};
      return map && typeof map === 'object' ? map : {};
    } catch {
      return {};
    }
  }

  function writeAll(map) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(map));
    } catch {
      /* 写入失败（例如隐私模式禁用 localStorage）不影响主流程 */
    }
  }

  /** 读取某个页面地址的有效缓存（过期返回 undefined） */
  function getSiteCache(url) {
    const hit = readAll()[url];
    if (!hit || Date.now() - hit.ts > TTL_MS) return undefined;
    return hit;
  }

  /** 写入缓存：只缓存成功结果，并按最近使用淘汰超过数量上限的旧条目 */
  function setSiteCache(url, info) {
    if (!info || !info.icon) return;
    const now = Date.now();
    const map = readAll();
    map[url] = { icon: info.icon, ts: now };
    const kept = Object.entries(map)
      .filter(([, v]) => v && now - v.ts < TTL_MS)
      .sort((a, b) => b[1].ts - a[1].ts)
      .slice(0, MAX_ENTRIES);
    writeAll(Object.fromEntries(kept));
  }

  function hasSiteCache() {
    return Object.keys(readAll()).length > 0;
  }

  function clearSiteCache() {
    try {
      localStorage.removeItem(CACHE_KEY);
    } catch {
      /* 忽略 */
    }
  }

  /**
   * 获取站点图标（见文件头说明：只做图标展示，不抓标题，不读取字节）。
   * @param {string} url
   * @returns {{ icon: string }}
   */
  function fetchSiteInfo(url) {
    try {
      const host = new URL(url).hostname;
      return { icon: 'https://www.google.com/s2/favicons?sz=64&domain=' + host };
    } catch {
      return { icon: '' };
    }
  }

  window.GCE = window.GCE || {};
  window.GCE.siteCache = { getSiteCache, setSiteCache, hasSiteCache, clearSiteCache, fetchSiteInfo };
})();
