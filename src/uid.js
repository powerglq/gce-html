/** 生成一个带前缀的唯一 ID（时间戳 + 随机数，够用且无需外部依赖） */
(function () {
  function uid(prefix) {
    prefix = prefix || '';
    const t = Date.now().toString(36);
    const r = Math.random().toString(36).slice(2, 10);
    return prefix + t + r;
  }
  window.GCE = window.GCE || {};
  window.GCE.uid = uid;
})();
