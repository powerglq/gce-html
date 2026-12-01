/**
 * 数据库层：sql.js（SQLite WASM）+ IndexedDB 持久化。
 *
 * 设计：
 * - 浏览器里跑一份真实的 SQLite 数据库（内存），所有读写走 SQL。
 * - 每次成功的写操作后，把整个数据库导出为二进制（Uint8Array），
 *   存进 IndexedDB 的单一记录里；下次打开页面时从 IndexedDB 还原。
 * - 跨标签页同步：用 BroadcastChannel 通知其它标签页「数据变了，重新加载」，
 *   对应原扩展里 chrome.storage.onChanged 的跨页同步机制。
 *
 * 重要：本项目要求双击 index.html 即可用（file:// 协议），而 Chrome 在
 * file:// 下会拦截 fetch()（sql.js 默认用 fetch 加载 .wasm）。因此这里不
 * 依赖网络/fetch 加载 wasm，而是把 wasm 二进制预先转成 base64 内嵌进
 * vendor/sql-wasm-data.js（window.__SQL_WASM_BASE64__），用 initSqlJs 的
 * wasmBinary 选项直接传入二进制数组，彻底绕开 fetch。
 */
(function () {
  const IDB_NAME = 'gce_web_db';
  const IDB_STORE = 'sqlite';
  const IDB_KEY = 'main';
  const CHANNEL_NAME = 'gce-web-sync';

  let SQL = null;
  let db = null;
  let channel = null;
  let onRemoteChange = null;

  function base64ToUint8Array(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function openIdb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const conn = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, value) {
    const conn = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  order_num REAL NOT NULL,
  icon TEXT
);
CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  group_id TEXT NOT NULL,
  order_num REAL NOT NULL,
  icon TEXT,
  color TEXT,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS engines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template TEXT NOT NULL,
  builtin INTEGER NOT NULL DEFAULT 0,
  icon TEXT,
  icon_checked_at INTEGER
);
CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  order_num REAL NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  images TEXT NOT NULL DEFAULT '[]',
  panel_pos TEXT
);
CREATE TABLE IF NOT EXISTS shared_items (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  thumbnail TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'url',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bookmarks_group ON bookmarks(group_id);
`;

  /**
   * 初始化数据库：优先从 IndexedDB 恢复，否则新建并写入初始数据。
   * @param {(rawDb: any) => void} seedIfEmpty 数据库为空（首次使用）时的回调
   */
  async function initDb(seedIfEmpty) {
    if (!SQL) {
      if (!window.__SQL_WASM_BASE64__) {
        throw new Error('未找到内嵌的 sql-wasm 二进制（vendor/sql-wasm-data.js 未加载）');
      }
      const wasmBinary = base64ToUint8Array(window.__SQL_WASM_BASE64__);
      SQL = await window.initSqlJs({ wasmBinary });
    }
    const saved = await idbGet(IDB_KEY);
    if (saved) {
      db = new SQL.Database(new Uint8Array(saved));
    } else {
      db = new SQL.Database();
      db.run(SCHEMA);
      if (typeof seedIfEmpty === 'function') seedIfEmpty(db);
      await persist();
    }
    db.run(SCHEMA); // 幂等：旧库缺表时补齐

    // 幂等补列：CREATE TABLE IF NOT EXISTS 只对全新库生效，已存在的旧库需要单独补列
    try {
      const cols = query('PRAGMA table_info(notebooks)').map((r) => r.name);
      if (!cols.includes('panel_pos')) db.run('ALTER TABLE notebooks ADD COLUMN panel_pos TEXT');
    } catch (e) {
      console.warn('[GCE-Web] 补列失败（notebooks.panel_pos）', e);
    }

    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (ev) => {
      if (ev && ev.data === 'changed' && typeof onRemoteChange === 'function') onRemoteChange();
    };

    return db;
  }

  function setOnRemoteChange(fn) {
    onRemoteChange = fn;
  }

  async function persist() {
    const bytes = db.export();
    await idbSet(IDB_KEY, bytes);
    if (channel) channel.postMessage('changed');
  }

  async function reloadFromIdb() {
    const saved = await idbGet(IDB_KEY);
    if (!saved) return;
    if (db) db.close();
    db = new SQL.Database(new Uint8Array(saved));
  }

  function query(sql, params) {
    const stmt = db.prepare(sql);
    stmt.bind(params || []);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  function run(sql, params) {
    db.run(sql, params || []);
  }

  /**
   * 在一个事务里执行一组写操作；全部成功才提交，任何异常回滚并向上抛出。
   */
  function transaction(fn) {
    db.run('BEGIN');
    try {
      fn();
      db.run('COMMIT');
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    }
  }

  window.GCE = window.GCE || {};
  window.GCE.db = {
    initDb,
    setOnRemoteChange,
    persist,
    reloadFromIdb,
    query,
    run,
    transaction,
  };
})();
