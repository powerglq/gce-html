/**
 * 数据模型清洗（移植自 D:\gce extension/shared/model.js 的清洗原则）：
 * - 逐条过滤，不因一条坏数据丢弃整个数组
 * - 只保留已知字段
 * - 返回新对象，不修改入参
 *
 * 挂载到 window.GCE.model（不用 ES Module，避免 file:// 下的 CORS 限制）。
 */
(function () {
  // 对照 D:\gce extension/shared/storage.js 的 UserError：业务校验错误，
  // 与意外的存储故障区分开——UI 直接展示 message，不当作"保存失败"笼统处理。
  class UserError extends Error {
    constructor(message) {
      super(message);
      this.name = 'UserError';
    }
  }
  const DEFAULT_GROUP_ID = 'default';
  const DEFAULT_GROUP_NAME = '未分组';
  const ICON_PX = Object.freeze({ min: 16, max: 60, def: 34 });

  const BUILTIN_ENGINES = Object.freeze([
    { id: 'baidu', name: '百度', template: 'https://www.baidu.com/s?wd=%s', builtin: true },
    { id: 'google', name: 'Google', template: 'https://www.google.com/search?q=%s', builtin: true },
    { id: 'duck', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s', builtin: true },
    { id: 'yandex', name: 'Yandex', template: 'https://yandex.com/search/?text=%s', builtin: true },
  ]);

  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const str = (v, d = '') => (typeof v === 'string' ? v : d);
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);

  function num(v, min, max, d) {
    if (v === null || v === undefined || v === '') return d;
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.min(max, Math.max(min, n));
  }

  /** URL 规范化：只接受 http(s)，返回 WHATWG URL 的 href */
  function normalizeUrl(u) {
    if (typeof u !== 'string') return '';
    const t = u.trim();
    if (!/^https?:\/\//i.test(t)) return '';
    try {
      return new URL(t).href;
    } catch {
      return '';
    }
  }

  const ICON_MAX_LEN = 2 * 1024 * 1024;

  function sanitizeIcon(v) {
    if (typeof v !== 'string' || !v) return undefined;
    if (v.length > ICON_MAX_LEN) return undefined;
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(v)) return v;
    if (normalizeUrl(v)) return v;
    return undefined;
  }

  function sanitizeColor(v) {
    return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim()) ? v.trim() : undefined;
  }

  /** 浮动面板位置清洗（对照 extension/shared/model.js 的 sanitizePos） */
  function sanitizePos(v) {
    if (!isObj(v) || !finite(v.left) || !finite(v.top)) return undefined;
    return { left: Math.round(v.left), top: Math.round(v.top) };
  }

  // ============ 分组 ============

  const defaultGroup = () => ({ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME, order: 10 });

  function sanitizeGroups(raw, opts = {}) {
    const { fallback = true } = opts;
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const out = [];
    list.forEach((g, i) => {
      if (!isObj(g) || typeof g.id !== 'string' || !g.id || seen.has(g.id)) return;
      seen.add(g.id);
      const item = {
        id: g.id,
        name: str(g.name).trim() || '未命名分组',
        order: finite(g.order) ? g.order : (i + 1) * 10,
      };
      if (typeof g.icon === 'string' && g.icon) item.icon = g.icon;
      out.push(item);
    });
    if (!out.length && fallback) out.push(defaultGroup());
    return out;
  }

  function sortGroups(groups) {
    return groups.slice().sort((a, b) => a.order - b.order);
  }

  function firstGroupId(groups) {
    const sorted = sortGroups(groups);
    return (sorted[0] && sorted[0].id) || DEFAULT_GROUP_ID;
  }

  /** 解析目标分组：存在则用之，否则回落到排序第一的分组 */
  function resolveGroupId(groups, groupId) {
    if (typeof groupId === 'string' && groups.some((g) => g.id === groupId)) return groupId;
    return firstGroupId(groups);
  }

  // ============ 书签 ============

  function sanitizeBookmarks(raw, groups) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const out = [];
    list.forEach((b, i) => {
      if (!isObj(b) || typeof b.id !== 'string' || !b.id || seen.has(b.id)) return;
      const url = typeof b.url === 'string' ? b.url.trim() : '';
      if (!normalizeUrl(url)) return;
      seen.add(b.id);
      const item = {
        id: b.id,
        title: str(b.title).trim() || url,
        url,
        groupId: resolveGroupId(groups, b.groupId !== undefined ? b.groupId : DEFAULT_GROUP_ID),
        order: finite(b.order) ? b.order : (i + 1) * 10,
        createdAt: finite(b.createdAt) ? b.createdAt : 0,
        updatedAt: finite(b.updatedAt) ? b.updatedAt : 0,
      };
      const icon = sanitizeIcon(b.icon);
      if (icon) item.icon = icon;
      const color = sanitizeColor(b.color);
      if (color) item.color = color;
      out.push(item);
    });
    return out;
  }

  function nextOrder(list, groupId) {
    const max = list.reduce((m, b) => (b.groupId === groupId ? Math.max(m, b.order) : m), 0);
    return Math.floor(max / 10) * 10 + 10;
  }

  function findByUrl(list, url) {
    const key = normalizeUrl(url);
    if (!key) return undefined;
    return list.find((b) => normalizeUrl(b.url) === key);
  }

  // ============ 搜索引擎 ============

  const builtinEngines = () => BUILTIN_ENGINES.map((e) => Object.assign({}, e));

  function sanitizeEngines(raw, opts = {}) {
    const { fallback = true } = opts;
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const out = [];
    for (const e of list) {
      if (!isObj(e) || typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
      const template = str(e.template).trim();
      if (!template.includes('%s') || !normalizeUrl(template.replace('%s', 'q'))) continue;
      seen.add(e.id);
      const item = { id: e.id, name: str(e.name).trim() || e.id, template };
      if (e.builtin === true) item.builtin = true;
      const icon = sanitizeIcon(e.icon);
      if (icon) item.icon = icon;
      if (finite(e.iconCheckedAt)) item.iconCheckedAt = e.iconCheckedAt;
      out.push(item);
    }
    if (!out.length && fallback) return builtinEngines();
    return out;
  }

  // ============ 设置 ============

  function defaultWidgets() {
    return { clock: true, clock24: true, date: true, lunar: true, weather: false, city: null };
  }

  function defaultSettings() {
    return {
      openMode: 'newtab',
      iconPx: ICON_PX.def,
      showName: true,
      radius: 12,
      cardPadding: 12,
      defaultSearchId: 'baidu',
      dockIds: [],
      notebookFontSize: 14,
      notebookFontFamily: 'system',
      groupNameMode: 'always',
      colorScheme: 'dark',
      widgets: defaultWidgets(),
      checkUpdate: false,
    };
  }

  function sanitizeWidgets(raw) {
    const w = isObj(raw) ? raw : {};
    const d = defaultWidgets();
    const bool = (k) => (typeof w[k] === 'boolean' ? w[k] : d[k]);
    return {
      clock: bool('clock'),
      clock24: bool('clock24'),
      date: bool('date'),
      lunar: bool('lunar'),
      weather: bool('weather'),
      city: isObj(w.city) ? w.city : null,
    };
  }

  function sanitizeSettings(raw) {
    const s = isObj(raw) ? raw : {};
    const d = defaultSettings();
    const out = {
      openMode: s.openMode === 'current' ? 'current' : 'newtab',
      iconPx: Math.round(num(s.iconPx, ICON_PX.min, ICON_PX.max, d.iconPx)),
      showName: typeof s.showName === 'boolean' ? s.showName : d.showName,
      radius: Math.round(num(s.radius, 0, 28, d.radius)),
      cardPadding: Math.round(num(s.cardPadding, 2, 30, d.cardPadding)),
      defaultSearchId: str(s.defaultSearchId, d.defaultSearchId) || d.defaultSearchId,
      dockIds: Array.isArray(s.dockIds)
        ? Array.from(new Set(s.dockIds.filter((x) => typeof x === 'string' && x)))
        : [],
      notebookFontSize: Math.round(num(s.notebookFontSize, 12, 28, d.notebookFontSize)),
      notebookFontFamily: ['system', 'hei', 'song', 'kai', 'mono'].includes(s.notebookFontFamily)
        ? s.notebookFontFamily
        : 'system',
      groupNameMode: s.groupNameMode === 'hover' ? 'hover' : 'always',
      colorScheme: s.colorScheme === 'light' || s.colorScheme === 'system' ? s.colorScheme : 'dark',
      widgets: sanitizeWidgets(s.widgets),
      checkUpdate: s.checkUpdate === true,
    };
    if (typeof s.notebookCurrentId === 'string' && s.notebookCurrentId) out.notebookCurrentId = s.notebookCurrentId;
    const sp = sanitizePos(s.settingsPanelPos);
    if (sp) out.settingsPanelPos = sp;
    const ip = sanitizePos(s.sharedItemsPanelPos);
    if (ip) out.sharedItemsPanelPos = ip;
    // 卡片透明度：可选字段，不写入 defaultSettings，运行时按 ?? 0.5 兜底（与真实项目一致）
    const co = num(s.cardOpacity, 0.2, 1, undefined);
    if (co !== undefined) out.cardOpacity = co;
    const sz = s.notebookPanelSize;
    if (isObj(sz) && finite(sz.w) && finite(sz.h) && sz.w >= 320 && sz.w <= 1600 && sz.h >= 240 && sz.h <= 1200) {
      out.notebookPanelSize = { w: Math.round(sz.w), h: Math.round(sz.h) };
    }
    const bo = num(s.backgroundOverlay, 0, 0.6, undefined);
    if (bo !== undefined) out.backgroundOverlay = bo;
    const bb = num(s.backgroundBlur, 0, 20, undefined);
    if (bb !== undefined) out.backgroundBlur = bb;
    if (['center', 'top', 'bottom', 'left', 'right'].includes(s.backgroundPosition)) out.backgroundPosition = s.backgroundPosition;
    if (['cover', 'contain', 'auto', 'tile'].includes(s.backgroundSize)) out.backgroundSize = s.backgroundSize;
    return out;
  }

  /** 设置补丁：值为 undefined 的键表示"删除该键（恢复默认）" */
  function applySettingsPatch(cur, patch) {
    const next = Object.assign({}, cur);
    for (const [k, v] of Object.entries(patch || {})) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    return sanitizeSettings(next);
  }

  // ============ 收纳箱 ============
  // 完整移植自 D:\gce extension/shared/model.js 的 normalizeSharedItem / nextItemId / categorizeUrl。

  let lastItemId = 0;
  function nextItemId() {
    const now = Date.now();
    lastItemId = now > lastItemId ? now : lastItemId + 1;
    return lastItemId;
  }

  /** 归一化单条收纳条目（兼容手机 Nav 分享数据与备份文件） */
  function normalizeSharedItem(raw) {
    const x = isObj(raw) ? raw : {};
    let url = str(x.url);
    let title = str(x.title);
    // Nav 偶发把 url 与 title 写反：url 不是链接而 title 是，则交换
    if (url && !/^https?:\/\//i.test(url) && /^https?:\/\//i.test(title)) {
      [url, title] = [title, url];
    }
    return {
      id: typeof x.id === 'number' && Number.isFinite(x.id) ? x.id : nextItemId(),
      url,
      title,
      description: str(x.description),
      thumbnail: str(x.thumbnail),
      source: str(x.source),
      contentType: str(x.contentType, 'url') || 'url',
      createdAt: finite(x.createdAt) ? x.createdAt : Date.now(),
    };
  }

  function sanitizeSharedItems(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const it of raw) {
      if (!isObj(it)) continue;
      const item = normalizeSharedItem(it);
      if (seen.has(item.id)) item.id = nextItemId();
      seen.add(item.id);
      out.push(item);
    }
    return out;
  }

  /** 按域名归类（收纳箱分享内容的类型识别） */
  function categorizeUrl(url) {
    const lower = (url || '').toLowerCase();
    if (/bilibili\.com|youtube\.com|youtu\.be|douyin\.com|ixigua\.com/.test(lower)) return '视频';
    if (/github\.com|gitee\.com|stackoverflow\.com|juejin\.cn|csdn\.net/.test(lower)) return '代码';
    if (/taobao\.com|jd\.com|pinduoduo\.com|amazon\./.test(lower)) return '商品';
    if (lower.indexOf('mp.weixin.qq.com') !== -1) return '公众号';
    if (/zhihu\.com|toutiao\.com|medium\.com|substack\.com/.test(lower)) return '文章';
    if (lower.slice(-4) === '.pdf') return '文档';
    return '链接';
  }

  window.GCE = window.GCE || {};
  // \u5bf9\u5916\u5bfc\u51fa\u53ea\u4fdd\u7559\u9879\u76ee\u5176\u5b83\u6587\u4ef6\u5b9e\u9645\u8c03\u7528\u7684\u51fd\u6570\uff1aDEFAULT_GROUP_ID/ICON_PX/isObj/sanitizeIcon/firstGroupId
  // \u4ec5\u5728\u672c\u6587\u4ef6\u5185\u90e8\u88ab\u5f15\u7528\uff08\u540c\u4e00 IIFE \u95ed\u5305\u5df2\u5171\u4eab\uff09\uff0c\u6ca1\u6709\u5916\u90e8\u8c03\u7528\u65b9\uff0c\u6545\u4e0d\u5bfc\u51fa\u3002
  window.GCE.model = {
    UserError,
    normalizeUrl,
    defaultGroup,
    sanitizeGroups,
    sortGroups,
    resolveGroupId,
    sanitizeBookmarks,
    nextOrder,
    findByUrl,
    builtinEngines,
    sanitizeEngines,
    defaultSettings,
    sanitizeSettings,
    applySettingsPatch,
    sanitizeSharedItems,
    categorizeUrl,
  };
})();
