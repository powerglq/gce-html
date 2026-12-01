/**
 * 全局反馈工具：对照 D:\gce extension/src/core/utils/feedback.ts 的 toast()/confirm() 还原。
 * 用法与真实项目一致：
 *  window.GCE.feedback.toast('已保存', { type: 'success' })
 *  await window.GCE.feedback.confirm({ title, message, confirmText, cancelText, variant })
 *  或 await window.GCE.feedback.confirm('一句话消息')，返回 Promise<boolean>）。
 */
(function () {
  let toastCount = 0;

  function toast(message, options) {
    const opts = options || {};
    if (!message || !message.trim()) return;
    const { duration = 3000, type = 'info' } = opts;
    const id = 'gce-toast-' + (++toastCount);
    const el = document.createElement('div');
    el.id = id;
    el.textContent = message;
    Object.assign(el.style, {
      position: 'fixed', top: '16px', left: '50%', transform: 'translateX(-50%)',
      background: type === 'error' ? 'var(--danger)' : type === 'warning' ? 'var(--warn)' : type === 'success' ? 'var(--success)' : 'var(--toast-bg)',
      color: 'var(--on-accent)', padding: '10px 14px', borderRadius: 'var(--r-lg)',
      fontSize: 'var(--fs-base)', boxShadow: 'var(--shadow)', zIndex: 'var(--z-toast)',
      pointerEvents: 'none', maxWidth: '80vw', wordBreak: 'break-word',
    });
    document.body.appendChild(el);
    setTimeout(() => {
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch {}
    }, duration);
  }

  function confirmDialog(options) {
    const opts = typeof options === 'string' ? { message: options } : options || {};
    const {
      title = '确认',
      message,
      confirmText = '确定',
      cancelText = '取消',
      variant = 'default',
    } = opts;

    if (!message || !message.trim()) return Promise.resolve(false);

    return new Promise((resolve) => {
      const mask = document.createElement('div');
      Object.assign(mask.style, {
        position: 'fixed',
        inset: '0',
        background: 'var(--scrim-strong)',
        backdropFilter: 'blur(10px)',
        zIndex: 'var(--z-mask)',
      });

      const modal = document.createElement('div');
      Object.assign(modal.style, {
        position: 'fixed',
        left: '50%',
        top: '50%',
        transform: 'translate(-50%, -50%) scale(.98)',
        minWidth: '320px',
        maxWidth: '80vw',
        background: 'var(--overlay)',
        color: 'var(--text)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--r-xl)',
        padding: '16px',
        boxShadow: 'var(--shadow)',
        zIndex: 'var(--z-dialog)',
        opacity: '0',
        transition: 'transform var(--dur-fast) var(--ease-out), opacity var(--dur-fast) var(--ease-out)',
      });

      const content = document.createElement('div');
      if (title) {
        const titleEl = document.createElement('div');
        titleEl.textContent = title;
        Object.assign(titleEl.style, { fontWeight: '800', marginBottom: '8px', letterSpacing: '.2px' });
        content.appendChild(titleEl);
      }

      const messageEl = document.createElement('div');
      messageEl.textContent = message;
      Object.assign(messageEl.style, { lineHeight: '1.6', marginBottom: '14px', opacity: '0.92' });
      content.appendChild(messageEl);

      const actions = document.createElement('div');
      Object.assign(actions.style, { display: 'flex', justifyContent: 'flex-end', gap: '10px' });

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = cancelText;
      Object.assign(cancelBtn.style, {
        padding: '8px 12px', borderRadius: 'var(--r-lg)', cursor: 'pointer',
        border: '1px solid var(--border)', background: 'var(--overlay-hover)', color: 'var(--text)', outline: 'none',
      });

      const confirmBtn = document.createElement('button');
      confirmBtn.textContent = confirmText;
      const isDanger = variant === 'danger' || /删除|移除|清空|重置/.test(confirmText);
      Object.assign(confirmBtn.style, {
        padding: '8px 12px', borderRadius: '10px', cursor: 'pointer', border: 'none',
        background: isDanger ? 'var(--danger)' : 'var(--primary)', color: 'var(--on-accent)', outline: 'none',
      });

      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);
      content.appendChild(actions);
      modal.appendChild(content);

      const cleanup = () => {
        try {
          document.removeEventListener('keydown', handleKeydown);
          if (mask.parentNode) mask.parentNode.removeChild(mask);
          if (modal.parentNode) modal.parentNode.removeChild(modal);
        } catch {}
      };
      const handleCancel = () => { cleanup(); resolve(false); };
      const handleConfirm = () => { cleanup(); resolve(true); };

      cancelBtn.addEventListener('click', handleCancel);
      confirmBtn.addEventListener('click', handleConfirm);
      mask.addEventListener('click', handleCancel);

      function handleKeydown(e) {
        if (e.key === 'Escape') { handleCancel(); return; }
        if (e.key === 'Enter') handleConfirm();
      }
      document.addEventListener('keydown', handleKeydown);

      document.body.appendChild(mask);
      document.body.appendChild(modal);

      requestAnimationFrame(() => {
        try {
          modal.style.opacity = '1';
          modal.style.transform = 'translate(-50%, -50%) scale(1)';
        } catch {}
      });

      confirmBtn.focus();
    });
  }

  // 对照 useStorage.ts 的 notifyError/confirmSaved：区分业务错误（UserError，直接展示 message）
  // 与意外的存储故障（节流 10 秒只提示一次，避免连续失败刷屏，同时打到控制台方便排查）。
  function isUserError(err) {
    return err instanceof window.GCE.model.UserError;
  }
  function errorMessage(err, fallback) {
    if (isUserError(err)) return err.message;
    const msg = String((err && err.message) || err || '');
    if (/quota|exceed|too large/i.test(msg)) return '⚠️ 本地存储空间不足，请删除部分背景图或收藏后重试';
    return fallback || '⚠️ 本地保存失败，请重试';
  }
  let lastStorageToastAt = 0;
  function notifyError(err, fallback) {
    if (!isUserError(err)) {
      console.error('[GCE]', err);
      const now = Date.now();
      if (now - lastStorageToastAt < 10000) return;
      lastStorageToastAt = now;
    }
    toast(errorMessage(err, fallback), { type: isUserError(err) ? 'warning' : 'error' });
  }
  let lastSavedToastAt = 0;
  function confirmSaved(message, minIntervalMs) {
    const now = Date.now();
    if (now - lastSavedToastAt < (minIntervalMs === undefined ? 1500 : minIntervalMs)) return;
    lastSavedToastAt = now;
    toast(message || '已保存', { type: 'success' });
  }

  window.GCE = window.GCE || {};
  window.GCE.feedback = { toast, confirm: confirmDialog, notifyError, confirmSaved };
})();
