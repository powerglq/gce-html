/**
 * 记事本图片附件的二进制存储：IndexedDB，与 SQLite 的元数据表分离。
 * 完整对照 D:\gce extension/src/core/utils/imageAttachmentRepo.ts 还原，
 * 数据库名 gce_db、对象仓库名 notebook_images 与原扩展一致（仅是命名上的呼应，
 * 两者物理上是完全独立的两个项目，不共享数据）。
 */
(function () {
  const DB_NAME = 'gce_db';
  const DB_VERSION = 1;
  const STORE = 'notebook_images';

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) {
            db.createObjectStore(STORE, { keyPath: 'id' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('indexeddb_open_failed'));
      } catch (e) {
        reject(e);
      }
    });
    return dbPromise;
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('indexeddb_request_failed'));
    });
  }

  async function withStore(mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction([STORE], mode);
        const store = tx.objectStore(STORE);
        let result;
        let settled = false;
        const fail = (e) => {
          if (settled) return;
          settled = true;
          try {
            tx.abort();
          } catch {}
          reject(e);
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        tx.onabort = () => fail(tx.error || new Error('indexeddb_tx_aborted'));
        tx.onerror = () => fail(tx.error || new Error('indexeddb_tx_failed'));
        run(store)
          .then((res) => {
            result = res;
          })
          .catch((e) => fail(e));
      } catch (e) {
        reject(e);
      }
    });
  }

  async function putNotebookImage(record) {
    await withStore('readwrite', async (store) => {
      await reqToPromise(store.put(record));
    });
  }

  async function getNotebookImageBlob(id) {
    if (!id) return null;
    return withStore('readonly', async (store) => {
      const rec = await reqToPromise(store.get(id));
      return rec && rec.blob instanceof Blob ? rec.blob : null;
    });
  }

  async function deleteNotebookImage(id) {
    if (!id) return;
    await withStore('readwrite', async (store) => {
      await reqToPromise(store.delete(id));
    });
  }

  window.GCE = window.GCE || {};
  window.GCE.imageAttachmentRepo = { putNotebookImage, getNotebookImageBlob, deleteNotebookImage };
})();
