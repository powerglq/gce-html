/**
 * 业务层：封装对 SQLite 的读写，维护与原扩展一致的数据不变量：
 *   - 书签的 groupId 必须指向一个存在的分组；分组被删时，书签回落到排序第一的分组。
 *   - Dock（settings.dockIds）只能包含仍存在的书签 id；书签被删时自动从 Dock 移除。
 * 所有写操作都是「读最新数据 → 计算 → 落库 → persist() 存 IndexedDB → 通知监听者重渲染」。
 *
 * 依赖 window.GCE.db / window.GCE.model / window.GCE.uid（普通脚本，无 ES Module）。
 */
(function () {
  const dbApi = window.GCE.db;
  const modelApi = window.GCE.model;
  const uid = window.GCE.uid;

  const { run, query, transaction, persist, initDb, setOnRemoteChange, reloadFromIdb } = dbApi;
  const {
    sanitizeGroups,
    sanitizeBookmarks,
    sanitizeEngines,
    sanitizeSettings,
    applySettingsPatch,
    defaultSettings,
    defaultGroup,
    builtinEngines,
    resolveGroupId,
    nextOrder,
    findByUrl,
    sanitizeSharedItems,
  } = modelApi;

  const listeners = new Set();

  /** 订阅「数据变化，需要重渲染」事件；返回取消订阅函数 */
  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function notify() {
    for (const fn of listeners) fn();
  }

  // ============ 初始化 ============

  async function bootstrap() {
    await initDb((rawDb) => {
      const g = defaultGroup();
      rawDb.run('INSERT INTO groups (id, name, order_num, icon) VALUES (?, ?, ?, NULL)', [
        g.id,
        g.name,
        g.order,
      ]);
      for (const e of builtinEngines()) {
        rawDb.run(
          'INSERT INTO engines (id, name, template, builtin, icon, icon_checked_at) VALUES (?, ?, ?, 1, NULL, NULL)',
          [e.id, e.name, e.template]
        );
      }
      rawDb.run('INSERT INTO kv (key, value) VALUES (?, ?)', [
        'settings',
        JSON.stringify(defaultSettings()),
      ]);
      const nbId = uid('nb-');
      rawDb.run('INSERT INTO notebooks (id, name, content, order_num, updated_at, images) VALUES (?, ?, ?, ?, ?, ?)', [
        nbId,
        '默认笔记',
        '',
        10,
        0,
        '[]',
      ]);
    });
    setOnRemoteChange(async () => {
      await reloadFromIdb();
      notify();
    });
  }

  // ============ 读取 ============

  function getSettings() {
    const rows = query('SELECT value FROM kv WHERE key = ?', ['settings']);
    const raw = rows.length ? JSON.parse(rows[0].value) : {};
    return sanitizeSettings(raw);
  }

  function getGroups() {
    const rows = query('SELECT id, name, order_num AS "order", icon FROM groups ORDER BY order_num');
    return sanitizeGroups(rows);
  }

  function getBookmarks() {
    const rows = query(
      `SELECT id, title, url, group_id AS "groupId", order_num AS "order", icon, color,
              created_at AS "createdAt", updated_at AS "updatedAt"
       FROM bookmarks ORDER BY order_num`
    );
    return sanitizeBookmarks(rows, getGroups());
  }

  function getEngines() {
    const rows = query(
      `SELECT id, name, template, builtin, icon, icon_checked_at AS "iconCheckedAt" FROM engines`
    );
    return sanitizeEngines(rows.map((r) => Object.assign({}, r, { builtin: !!r.builtin })));
  }

  // ============ \u5f15\u64ce\u56fe\u6807\u6293\u53d6 ============
  // \u5bf9\u7167 D:\gce extension/src/core/store/useEngines.ts \u7684 ensureIcons()\uff1a\u8d77\u6b65\u540e\u4e00\u6b21\u6027\u4e3a\u6ca1\u56fe\u6807\u7684
  // \u5f15\u64ce\u8865\u6293\u56fe\u6807\uff0c7 \u5929\u5185\u6293\u5230\u8fc7\uff08\u6210\u529f\u6216\u5931\u8d25\uff09\u7684\u4e0d\u91cd\u8bd5\u3002\u771f\u5b9e\u6269\u5c55\u7528 host_permissions/\n+  // chrome \u7684 _favicon \u7279\u6743\u63a5\u53e3\u8bfb\u53d6\u56fe\u6807\u5b57\u8282\uff0c\u8fd9\u4e24\u8005\u5728\u7eaf\u7f51\u9875\u4e2d\u90fd\u4e0d\u5b58\u5728\uff1b\u8fd9\u91cc\u6539\u7528\u548c\u4e66\u7b7e\u56fe\u6807\u540c\u4e00\u4e2a
  // \u516c\u5f00 favicon \u670d\u52a1\uff08faviconUrl \u7684\u540c\u6837\u903b\u8f91\uff09\u53ea\u505a\u5c55\u793a\uff0c\u4e0d\u8bfb\u53d6\u5b57\u8282\uff0c\u56e0\u6b64\u4e0d\u5b58\u5728\u8de8\u57df\u95ee\u9898\u3002
  const ENGINE_ICON_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
  let engineIconTask = null;

  function faviconUrlForOrigin(origin) {
    try {
      return 'https://www.google.com/s2/favicons?sz=64&domain=' + new URL(origin).hostname;
    } catch {
      return '';
    }
  }

  function ensureEngineIcons() {
    if (engineIconTask) return engineIconTask;
    engineIconTask = (async () => {
      const now = Date.now();
      const todo = getEngines().filter(
        (e) => !e.icon && (!e.iconCheckedAt || now - e.iconCheckedAt > ENGINE_ICON_RETRY_MS)
      );
      if (!todo.length) return;
      for (const e of todo) {
        const icon = faviconUrlForOrigin(e.template.replace('%s', 'q'));
        run('UPDATE engines SET icon = ?, icon_checked_at = ? WHERE id = ?', [icon || null, now, e.id]);
      }
      await persist();
      notify();
    })().finally(() => {
      engineIconTask = null;
    });
    return engineIconTask;
  }

  // ============ 设置 ============

  async function updateSettings(patch) {
    const cur = getSettings();
    const next = applySettingsPatch(cur, patch);
    run('UPDATE kv SET value = ? WHERE key = ?', [JSON.stringify(next), 'settings']);
    await persist();
    notify();
    return next;
  }

  async function setDockIds(dockIds) {
    return updateSettings({ dockIds });
  }

  async function toggleDock(bookmarkId) {
    const cur = getSettings();
    const has = cur.dockIds.includes(bookmarkId);
    const next = has ? cur.dockIds.filter((id) => id !== bookmarkId) : cur.dockIds.concat([bookmarkId]);
    return setDockIds(next);
  }

  // ============ 分组 ============

  async function addGroup(name, icon) {
    const groups = getGroups();
    const maxOrder = groups.reduce((m, x) => Math.max(m, x.order), 0);
    const g = {
      id: uid('grp-'),
      name: (name || '').trim() || '未命名分组',
      order: maxOrder + 10,
    };
    run('INSERT INTO groups (id, name, order_num, icon) VALUES (?, ?, ?, ?)', [
      g.id,
      g.name,
      g.order,
      icon || null,
    ]);
    await persist();
    notify();
    return g;
  }

  async function updateGroup(id, patch) {
    const groups = getGroups();
    const g = groups.find((x) => x.id === id);
    if (!g) throw new window.GCE.model.UserError('分组不存在');
    const name = typeof patch.name === 'string' ? patch.name.trim() || g.name : g.name;
    const icon = patch.icon !== undefined ? patch.icon : g.icon;
    run('UPDATE groups SET name = ?, icon = ? WHERE id = ?', [name, icon || null, id]);
    await persist();
    notify();
  }

/** 删除分组：对照 useBookmarks.ts 的 removeGroup(id, true)——真实项目唯一的调用路径就是连同组内书签一起删除，
   * 之前误做成"书签回落到第一个分组"，与真实行为不符，已修正；真实项目也没有"至少保留一个分组"的限制，一并移除。 */
  async function deleteGroup(id) {
    transaction(() => {
      run('DELETE FROM bookmarks WHERE group_id = ?', [id]);
      run('DELETE FROM groups WHERE id = ?', [id]);
    });
    await persist();
    notify();
  }

  // ============ 书签 ============

  async function addBookmark(data) {
    const groups = getGroups();
    const bookmarks = getBookmarks();
    const exist = findByUrl(bookmarks, data.url);
    if (exist) throw new window.GCE.model.UserError('该链接已存在：' + exist.title);
    const gid = resolveGroupId(groups, data.groupId);
    const now = Date.now();
    const b = {
      id: uid('bm-'),
      title: (data.title || '').trim() || data.url,
      url: data.url,
      groupId: gid,
      order: nextOrder(bookmarks, gid),
      icon: data.icon || null,
      color: data.color || null,
      createdAt: now,
      updatedAt: now,
    };
    run(
      `INSERT INTO bookmarks (id, title, url, group_id, order_num, icon, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.id, b.title, b.url, b.groupId, b.order, b.icon, b.color, b.createdAt, b.updatedAt]
    );
    await persist();
    notify();
    return b;
  }

  async function updateBookmark(id, patch) {
    const bookmarks = getBookmarks();
    const b = bookmarks.find((x) => x.id === id);
    if (!b) throw new window.GCE.model.UserError('书签不存在');
    if (patch.url !== undefined) {
      const dup = findByUrl(bookmarks.filter((x) => x.id !== id), patch.url);
      if (dup) throw new window.GCE.model.UserError('该链接已存在：' + dup.title);
    }
    const groups = getGroups();
    const next = {
      title: patch.title !== undefined ? patch.title.trim() || b.url : b.title,
      url: patch.url !== undefined ? patch.url : b.url,
      groupId: patch.groupId !== undefined ? resolveGroupId(groups, patch.groupId) : b.groupId,
      icon: patch.icon !== undefined ? patch.icon : b.icon || null,
      color: patch.color !== undefined ? patch.color : b.color || null,
    };
    run(
      'UPDATE bookmarks SET title = ?, url = ?, group_id = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?',
      [next.title, next.url, next.groupId, next.icon, next.color, Date.now(), id]
    );
    await persist();
    notify();
  }

  async function moveBookmark(id, groupId, order) {
    const groups = getGroups();
    const gid = resolveGroupId(groups, groupId);
    run('UPDATE bookmarks SET group_id = ?, order_num = ?, updated_at = ? WHERE id = ?', [
      gid,
      order,
      Date.now(),
      id,
    ]);
    await persist();
    notify();
  }

  async function reorderBookmarks(groupId, orderedIds) {
    transaction(() => {
      orderedIds.forEach((id, i) => {
        run('UPDATE bookmarks SET order_num = ?, group_id = ? WHERE id = ?', [(i + 1) * 10, groupId, id]);
      });
    });
    await persist();
    notify();
  }

  /** 删除书签：同时把它从 Dock 里摘除（维护 dockIds 只含存在书签的不变量） */
  async function deleteBookmark(id) {
    const cur = getSettings();
    transaction(() => {
      run('DELETE FROM bookmarks WHERE id = ?', [id]);
      if (cur.dockIds.includes(id)) {
        const nextDock = cur.dockIds.filter((x) => x !== id);
        run('UPDATE kv SET value = ? WHERE key = ?', [
          JSON.stringify(Object.assign({}, cur, { dockIds: nextDock })),
          'settings',
        ]);
      }
    });
    await persist();
    notify();
  }

  // ============ 背景图（kv 表新增一行 'background'，与 settings 同样的读写方式） ============

  function getBackground() {
    const rows = query('SELECT value FROM kv WHERE key = ?', ['background']);
    return rows.length ? JSON.parse(rows[0].value) : '';
  }

  async function setBackground(dataUrl) {
    const rows = query('SELECT key FROM kv WHERE key = ?', ['background']);
    if (rows.length) {
      run('UPDATE kv SET value = ? WHERE key = ?', [JSON.stringify(dataUrl || ''), 'background']);
    } else {
      run('INSERT INTO kv (key, value) VALUES (?, ?)', ['background', JSON.stringify(dataUrl || '')]);
    }
    await persist();
    notify();
  }

  // ============ 备份导入导出 / 清空数据 ============
  // 格式对照 D:\gce extension/src/core/utils/backup.ts 的 local-gce-backup 信封，
  // 覆盖本项目已实现的六类数据：设置/搜索引擎/分组/书签/记事本/收纳箱。

  const BACKUP_TYPE = 'local-gce-backup';
  const BACKUP_VERSION = '1.0.0';

  /** 导出当前数据为备份 JSON 文本 */
  function exportBackup() {
    const payload = {
      settings: getSettings(),
      engines: getEngines(),
      bookmarks: getBookmarks(),
      groups: getGroups(),
      notebooks: getNotebooks(),
      sharedItems: getSharedItems(),
    };
    return JSON.stringify(
      { type: BACKUP_TYPE, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), payload },
      null,
      2
    );
  }

  /** 仅解析备份文件，返回预览信息（不写入） */
  function parseBackupPreview(text) {
    const parsed = JSON.parse(text);
    const raw = parsed && parsed.payload ? parsed.payload : parsed;
    if (!raw || typeof raw !== 'object') throw new window.GCE.model.UserError('备份文件格式无效');
    const arrLen = (v) => (Array.isArray(v) ? v.length : 0);
    return {
      groups: arrLen(raw.groups),
      bookmarks: arrLen(raw.bookmarks),
      notebooks: arrLen(raw.notebooks),
      sharedItems: arrLen(raw.sharedItems),
      hasSettings: !!(raw.settings && Object.keys(raw.settings).length),
      hasEngines: arrLen(raw.engines) > 0,
      raw,
    };
  }

  /** 按 id 合并：重复 id 以导入内容为准，其余保留 */
  function mergeById(cur, inc) {
    const map = new Map(cur.map((x) => [x.id, x]));
    for (const x of inc) map.set(x.id, Object.assign({}, map.get(x.id) || {}, x));
    return Array.from(map.values());
  }

  /** 导入场景下的笔记字段清洗（最小必要校验，不依赖完整 sanitizer） */
  function sanitizeImportedNotebooks(list) {
    return list
      .filter((x) => x && typeof x.id === 'string' && x.id)
      .map((x, i) => ({
        id: x.id,
        name: (typeof x.name === 'string' && x.name.trim()) || '未命名笔记',
        content: typeof x.content === 'string' ? x.content : '',
        order: typeof x.order === 'number' && Number.isFinite(x.order) ? x.order : (i + 1) * 10,
        updatedAt: typeof x.updatedAt === 'number' && Number.isFinite(x.updatedAt) ? x.updatedAt : 0,
        images: Array.isArray(x.images) ? x.images.filter((img) => img && typeof img.id === 'string') : [],
      }));
  }

  /**
   * 导入备份（按勾选的类别合并写入，已存在的 id 会被覆盖）
   * 注意：记事本图片的二进制仍只存在于原浏览器的 IndexedDB 中——如果导入文件来自
   * 另一台设备/浏览器，图片附件的元数据会恢复但缩略图可能显示不出来（二进制缺失）。
   * @param {object} raw parseBackupPreview 返回的 raw
   * @param {{settings?:boolean, engines?:boolean, bookmarks?:boolean, notebooks?:boolean, sharedItems?:boolean}} categories
   */
  async function importBackup(raw, categories) {
    transaction(() => {
      if (categories.settings && raw.settings && typeof raw.settings === 'object') {
        const cur = getSettings();
        const next = applySettingsPatch(cur, raw.settings);
        run('UPDATE kv SET value = ? WHERE key = ?', [JSON.stringify(next), 'settings']);
      }
      if (categories.engines && Array.isArray(raw.engines)) {
        const merged = sanitizeEngines(mergeById(getEngines(), raw.engines), { fallback: false });
        run('DELETE FROM engines');
        for (const e of merged) {
          run('INSERT INTO engines (id, name, template, builtin, icon, icon_checked_at) VALUES (?, ?, ?, ?, ?, ?)', [
            e.id,
            e.name,
            e.template,
            e.builtin ? 1 : 0,
            e.icon || null,
            e.iconCheckedAt || null,
          ]);
        }
      }
      if (categories.bookmarks) {
        const curGroups = getGroups();
        const incGroups = Array.isArray(raw.groups) ? sanitizeGroups(mergeById(curGroups, raw.groups), { fallback: false }) : curGroups;
        run('DELETE FROM groups');
        for (const g of incGroups) {
          run('INSERT INTO groups (id, name, order_num, icon) VALUES (?, ?, ?, ?)', [g.id, g.name, g.order, g.icon || null]);
        }
        if (Array.isArray(raw.bookmarks)) {
          const merged = sanitizeBookmarks(mergeById(getBookmarks(), raw.bookmarks), incGroups);
          run('DELETE FROM bookmarks');
          for (const b of merged) {
            run(
              `INSERT INTO bookmarks (id, title, url, group_id, order_num, icon, color, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [b.id, b.title, b.url, b.groupId, b.order, b.icon || null, b.color || null, b.createdAt, b.updatedAt]
            );
          }
        }
      }
      if (categories.notebooks && Array.isArray(raw.notebooks)) {
        const merged = sanitizeImportedNotebooks(mergeById(getNotebooks(), raw.notebooks));
        if (merged.length) {
          run('DELETE FROM notebooks');
          for (const e of merged) {
            run('INSERT INTO notebooks (id, name, content, order_num, updated_at, images) VALUES (?, ?, ?, ?, ?, ?)', [
              e.id, e.name, e.content, e.order, e.updatedAt, JSON.stringify(e.images),
            ]);
          }
        }
      }
      if (categories.sharedItems && Array.isArray(raw.sharedItems)) {
        const merged = sanitizeSharedItems(mergeById(getSharedItems(), raw.sharedItems));
        run('DELETE FROM shared_items');
        for (const it of merged) {
          run('INSERT INTO shared_items (id, url, title, description, thumbnail, source, content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
            it.id, it.url, it.title, it.description, it.thumbnail, it.source, it.contentType, it.createdAt,
          ]);
        }
      }
    });
    await persist();
    notify();
  }

  /**
   * 清空选中的数据类别
   * @param {{settings?:boolean, background?:boolean, engines?:boolean, bookmarks?:boolean, groups?:boolean}} opts
   */
  async function clearData(opts) {
    transaction(() => {
      if (opts.settings) {
        const cur = getSettings();
        const next = defaultSettings();
        next.dockIds = cur.dockIds; // Dock 属于数据本身，不随设置重置
        run('UPDATE kv SET value = ? WHERE key = ?', [JSON.stringify(next), 'settings']);
      }
      if (opts.background) {
        run('UPDATE kv SET value = ? WHERE key = ?', [JSON.stringify(''), 'background']);
      }
      if (opts.engines) {
        run('DELETE FROM engines');
        for (const e of builtinEngines()) {
          run('INSERT INTO engines (id, name, template, builtin, icon) VALUES (?, ?, ?, 1, NULL)', [e.id, e.name, e.template]);
        }
      }
      if (opts.groups) {
        const g = defaultGroup();
        run('UPDATE bookmarks SET group_id = ?', [g.id]);
        run('DELETE FROM groups');
        run('INSERT INTO groups (id, name, order_num, icon) VALUES (?, ?, ?, NULL)', [g.id, g.name, g.order]);
      }
      if (opts.bookmarks) {
        run('DELETE FROM bookmarks');
      }
      if (opts.notebooks) {
        run('DELETE FROM notebooks');
        const nbId = uid('nb-');
        run('INSERT INTO notebooks (id, name, content, order_num, updated_at, images) VALUES (?, ?, ?, ?, ?, ?)', [
          nbId, '默认笔记', '', 10, 0, '[]',
        ]);
      }
      if (opts.sharedItems) {
        run('DELETE FROM shared_items');
      }
    });
    await persist();
    notify();
  }

  // ============ 记事本（notebooks 表存元数据，图片二进制在 IndexedDB） ============
  // 阈值取自 extension/src/core/config.ts 的精确常量。
  const NOTEBOOK_IMAGE_MAX_COUNT = 12;
  const NOTEBOOK_IMAGE_MAX_BYTES = 1500 * 1024;
  const NOTEBOOK_IMAGE_MAX_TOTAL_BYTES = 3 * 1024 * 1024;

  function getNotebooks() {
    const rows = query(
      `SELECT id, name, content, order_num AS "order", updated_at AS "updatedAt", images, panel_pos AS "panelPos" FROM notebooks ORDER BY order_num`
    );
    return rows.map((r) => Object.assign({}, r, { images: JSON.parse(r.images || '[]'), panelPos: r.panelPos ? JSON.parse(r.panelPos) : null }));
  }

  /** 设置某条笔记面板的位置（拖拽后持久化，位置随笔记保存，与真实项目一致） */
  async function setNotebookPanelPos(id, left, top) {
    run('UPDATE notebooks SET panel_pos = ? WHERE id = ?', [JSON.stringify({ left: Math.round(left), top: Math.round(top) }), id]);
    await persist();
  }

async function setCurrentNotebook(id) {
    await updateSettings({ notebookCurrentId: id });
  }

  async function addNotebookEntry(name) {
    const list = getNotebooks();
    const entry = {
      id: uid('nb-'),
      name: name || '笔记 ' + (list.length + 1),
      content: '',
      order: list.reduce((m, e) => Math.max(m, e.order), 0) + 10,
      updatedAt: 0,
      images: [],
    };
    run('INSERT INTO notebooks (id, name, content, order_num, updated_at, images) VALUES (?, ?, ?, ?, ?, ?)', [
      entry.id,
      entry.name,
      entry.content,
      entry.order,
      entry.updatedAt,
      '[]',
    ]);
    await persist();
    await setCurrentNotebook(entry.id);
    notify();
    return entry;
  }

  /** 删除笔记：至少保留一条；关联的图片二进制由调用方（UI 层）负责删除 */
  async function removeNotebookEntry(id) {
    const list = getNotebooks();
    if (list.length <= 1) throw new window.GCE.model.UserError('至少保留一条笔记');
    const removed = list.find((e) => e.id === id);
    run('DELETE FROM notebooks WHERE id = ?', [id]);
    await persist();
    notify();
    return removed;
  }

  async function renameNotebookEntry(id, name) {
    const n = (name || '').trim();
    if (!n) return;
    run('UPDATE notebooks SET name = ? WHERE id = ?', [n, id]);
    await persist();
    notify();
  }

  /** 设置笔记内容（调用方自行做输入防抖，这里是立即写入的最终落库点） */
  async function setNotebookContent(id, content) {
    run('UPDATE notebooks SET content = ?, updated_at = ? WHERE id = ?', [content, Date.now(), id]);
    await persist();
    notify();
  }

  /** 按给定 id 顺序重排笔记列表 */
  async function reorderNotebooks(orderedIds) {
    transaction(() => {
      orderedIds.forEach((id, i) => {
        run('UPDATE notebooks SET order_num = ? WHERE id = ?', [(i + 1) * 10, id]);
      });
    });
    await persist();
    notify();
  }

  /**
   * 添加图片附件（二进制已由调用方存入 IndexedDB，这里只落元数据）
   * @param {string} entryId
   * @param {Array<{id:string,name?:string,size:number,mime:string,createdAt:number}>} metas
   */
  async function addNotebookImages(entryId, metas) {
    const list = getNotebooks();
    const entry = list.find((e) => e.id === entryId);
    if (!entry) return;
    const images = entry.images.concat(metas);
    run('UPDATE notebooks SET images = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(images),
      Date.now(),
      entryId,
    ]);
    await persist();
    notify();
  }

  /** 移除图片附件的元数据（二进制由调用方从 IndexedDB 删除） */
  async function removeNotebookImage(entryId, imageId) {
    const list = getNotebooks();
    const entry = list.find((e) => e.id === entryId);
    if (!entry) return;
    const images = entry.images.filter((img) => img.id !== imageId);
    run('UPDATE notebooks SET images = ? WHERE id = ?', [JSON.stringify(images), entryId]);
    await persist();
    notify();
  }

  // ============ 收纳箱 ============
  // 面板本身（展示/删除/清空）完整实现；真实数据源是"手机 Nav App 导出 → 浏览器导入"，
  // 这个输入源是另一个独立 App，不在本项目范围内——因此这里没有数据写入入口，
  // 条目只能通过"设置 → 数据 → 导入备份"获得（如果备份文件里恰好含有 sharedItems）。

  function getSharedItems() {
    const rows = query(
      `SELECT id, url, title, description, thumbnail, source, content_type AS "contentType",
              created_at AS "createdAt" FROM shared_items ORDER BY created_at DESC`
    );
    return sanitizeSharedItems(rows);
  }

  async function removeSharedItem(id) {
    run('DELETE FROM shared_items WHERE id = ?', [id]);
    await persist();
    notify();
  }

  async function clearSharedItems() {
    run('DELETE FROM shared_items');
    await persist();
    notify();
  }

  window.GCE.store = {
    subscribe,
    bootstrap,
    getSettings,
    getGroups,
    getBookmarks,
    getEngines,
    ensureEngineIcons,
    updateSettings,
    toggleDock,
    addGroup,
    updateGroup,
    deleteGroup,
    addBookmark,
    updateBookmark,
    moveBookmark,
    reorderBookmarks,
    deleteBookmark,
    getBackground,
    setBackground,
    exportBackup,
    parseBackupPreview,
    importBackup,
    clearData,
    NOTEBOOK_IMAGE_MAX_COUNT,
    NOTEBOOK_IMAGE_MAX_BYTES,
    NOTEBOOK_IMAGE_MAX_TOTAL_BYTES,
    getNotebooks,
    setNotebookPanelPos,
    setCurrentNotebook,
    addNotebookEntry,
    removeNotebookEntry,
    renameNotebookEntry,
    setNotebookContent,
    reorderNotebooks,
    addNotebookImages,
    removeNotebookImage,
    getSharedItems,
    removeSharedItem,
    clearSharedItems,
  };
})();
