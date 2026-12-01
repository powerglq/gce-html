/**
 * 图片处理：背景图规范化（缩放压缩，避免把几十 MB 的原图直接塞进 IndexedDB）。
 * 对照 D:\gce extension/src/core/utils/image.ts 的 prepareBackground 还原，
 * 阈值取自 extension/src/core/config.ts 的精确常量：
 * BACKGROUND_KEEP_ORIGINAL_BYTES=1536*1024、BACKGROUND_MAX_EDGE=2560、BACKGROUND_MAX_BYTES=4*1024*1024。
 */
(function () {
  const ICON_KEEP_ORIGINAL_BYTES = 32 * 1024;
  const ICON_TARGET_SIZE = 128;
  const KEEP_ORIGINAL_BYTES = 1536 * 1024;
  const MAX_EDGE = 2560;
  const MAX_BYTES = 4 * 1024 * 1024;

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * 本地上传书签图标：对照 D:\gce extension/src/core/utils/image.ts 的 prepareIcon 还原，
   * 阈值取自该文件的 ICON_KEEP_ORIGINAL_BYTES=32*1024，
   * 与 favicon.js 的 TARGET_SIZE=128、MAX_OUTPUT_BYTES=32*1024 一致。
   * @param {Blob} blob
   * @returns {Promise<string>} dataURL
   * @throws {Error} message 可直接展示给用户
   */
  async function prepareIcon(blob) {
    if (!/^image\//i.test(blob.type)) throw new Error('请选择图片文件');
    if (blob.size <= ICON_KEEP_ORIGINAL_BYTES) return blobToDataURL(blob);
    let bmp;
    try {
      bmp = await createImageBitmap(blob);
    } catch {
      throw new Error('无法解析该图片');
    }
    try {
      const scale = Math.min(1, ICON_TARGET_SIZE / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法处理该图片');
      ctx.drawImage(bmp, 0, 0, w, h);
      const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!out || out.size > ICON_KEEP_ORIGINAL_BYTES) throw new Error('图片过大，请换一张较小的图片');
      return blobToDataURL(out);
    } finally {
      bmp.close();
    }
  }

  /**
   * @param {Blob} blob
   * @returns {Promise<string>} dataURL
   * @throws {Error} message 可直接展示给用户
   */
  async function prepareBackground(blob) {
    if (!/^image\//i.test(blob.type)) throw new Error('请选择图片文件');
    if (blob.size <= KEEP_ORIGINAL_BYTES) return blobToDataURL(blob);

    let bmp;
    try {
      bmp = await createImageBitmap(blob);
    } catch {
      throw new Error('无法解析该图片');
    }
    try {
      const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法处理该图片');
      ctx.drawImage(bmp, 0, 0, w, h);
      for (const quality of [0.86, 0.75, 0.6]) {
        const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
        if (out && out.size <= MAX_BYTES) return blobToDataURL(out);
      }
      throw new Error('图片压缩后仍过大，请换一张图片');
    } finally {
      bmp.close();
    }
  }

  window.GCE = window.GCE || {};
  window.GCE.image = { prepareBackground, prepareIcon, blobToDataURL };
  window.GCE.image = { prepareBackground, prepareIcon };
})();
