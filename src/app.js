/**
 * Vue 应用层：用 Vue 3 全局运行时（<script> 引入，运行时内置模板编译器）定义组件，
 * 结构对照 D:\gce 的 App.vue / SearchBar.vue / GroupSidebar.vue / DockBar.vue /
 * BookmarkCard.vue / AddCard.vue / BookmarkGrid.vue / GroupIcon.vue 的 <template> 还原，
 * 取代上一版用字符串拼接 HTML 手写的渲染逻辑，降低“翻译”带来的偏差。
 *
 * 数据层不变：仍然是 window.GCE.store（SQLite via sql.js + IndexedDB 持久化）。
 * 这里只是把它包成一个 Vue reactive 的全局 store（不引入 Pinia，用 Vue 自带的
 * reactive/computed 做等价替代，减少依赖）。
 *
 * 本批次范围：搜索栏、书签网格、分组侧栏（含滑块指示器与添加/编辑分类弹层）、
 * Dock、书签右键菜单、添加/编辑书签模态框、设置抽屉（当前仍是简化版，
 * 完整的五 Tab 结构留给下一批次，不在这批次挂空壳标签）。
 */
(function () {
  const { createApp, reactive, computed, ref, watch, onMounted, onBeforeUnmount, nextTick, h } = Vue;
  const store = window.GCE.store;
  const normalizeUrl = window.GCE.model.normalizeUrl;
  const groupIconsApi = window.GCE.groupIcons;
  const uid = window.GCE.uid;

  // 对照 DockBar.vue 的 urlFromDataTransfer：从拖拽事件里解析出链接地址，
  // 支持从其它网页/地址栏直接拖一个链接过来（不要求先是本项目里的书签）。
  function urlFromDataTransfer(dt) {
    if (!dt) return '';
    for (const type of ['text/uri-list', 'text/plain']) {
      const line = (dt.getData(type) || '').split(/\r?\n/).find((l) => l && !l.startsWith('#')) || '';
      const url = normalizeUrl(line);
      if (url) return url;
    }
    const html = dt.getData('text/html');
    const m = /<a\s[^>]*href\s*=\s*["']([^"']+)["']/i.exec(html || '');
    return normalizeUrl((m && m[1]) || '');
  }

  function faviconUrl(url) {
    try {
      const u = new URL(url);
      return 'https://www.google.com/s2/favicons?sz=64&domain=' + u.hostname;
    } catch {
      return '';
    }
  }

  // ============ 全局数据 store（包一层 reactive，data 变化时触发 Vue 重渲染） ============

  // 注意：此时 store.bootstrap() 还没有执行（它在 main() 里才 await），
  // 数据库连接尚未建立，不能在这里同步调用 store.getXxx()，否则会抛出异常
  // 并中断整个脚本（表现为页面完全空白）。初始值用安全的空占位，
  // 真正的数据在 main() 里 bootstrap 完成后通过 refresh() 填入。
  const state = reactive({
    settings: { dockIds: [], widgets: {} },
    groups: [],
    bookmarks: [],
    engines: [],
  });

  function refresh() {
    state.settings = store.getSettings();
    state.groups = store.getGroups();
    state.bookmarks = store.getBookmarks();
    state.engines = store.getEngines();
  }

  // ============ 跨组件拖拽状态（对照 dragState.ts，用共享 ref 代替旧版 window 广播） ============
  // 发起方在开始拖拽时写入，放置目标在 drop 时读取；用于「网格 → Dock / 分组侧栏」
  // 「Dock → 分组侧栏 / 拖出移除」这类跨 Sortable 实例的拖拽识别。
  const dragging = ref(null); // { id, source: 'grid' | 'dock' } | null
  function endDrag(delayMs) {
    const cur = dragging.value;
    setTimeout(() => {
      if (dragging.value === cur) dragging.value = null;
    }, delayMs === undefined ? 120 : delayMs);
  }
  /** Sortable 直接移动 DOM 节点，列表由 Vue 的 v-for 渲染；先把节点放回原位，再由数据驱动重新渲染 */
  function revertSortableMove(evt) {
    const { item, from, oldIndex } = evt;
    if (oldIndex === undefined) return;
    from.removeChild(item);
    from.insertBefore(item, from.children[oldIndex] || null);
  }
  function moveId(ids, from, to) {
    const next = ids.slice();
    const moved = next.splice(from, 1)[0];
    next.splice(to, 0, moved);
    return next;
  }

  // ============ 浮动面板拖拽/缩放：对照 useDraggablePanel.ts 原样还原 ============
  // NotebookPanel / SettingsDrawer / SharedItemsPanel 三个面板共用这一套逻辑。
  function useDraggablePanel(opts) {
    const elRef = opts.elRef;
    const resizable = opts.resizable || false;
    const minSize = opts.minSize;
    const fallbackSize = opts.fallbackSize;
    const savePos = opts.savePos;
    const saveSize = opts.saveSize;
    const margin = opts.margin === undefined ? 8 : opts.margin;

    const pos = ref(null);
    const size = ref(null);
    const dragging = ref(false);
    const resizing = ref(false);
    let dragBase = null;
    let resizeBase = null;

    function measure() {
      const el = elRef.value;
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { w: r.width, h: r.height };
      }
      if (size.value) return Object.assign({}, size.value);
      return Object.assign({}, fallbackSize || { w: 780, h: 560 });
    }

    function currentPos() {
      if (pos.value) return Object.assign({}, pos.value);
      const el = elRef.value;
      if (el) {
        const r = el.getBoundingClientRect();
        if (Number.isFinite(r.left) && Number.isFinite(r.top)) {
          return { left: Math.round(r.left), top: Math.round(r.top) };
        }
      }
      const m = measure();
      return {
        left: Math.round(Math.max(margin, (window.innerWidth - m.w) / 2)),
        top: Math.round(Math.max(margin, (window.innerHeight - m.h) / 2)),
      };
    }

    function clamp(left, top, m) {
      const sizeNow = m || measure();
      const vw = window.innerWidth || document.documentElement.clientWidth || 0;
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      return {
        left: Math.max(margin, Math.min(Math.max(margin, vw - sizeNow.w - margin), left)),
        top: Math.max(margin, Math.min(Math.max(margin, vh - sizeNow.h - margin), top)),
      };
    }

    function isInteractiveTarget(target) {
      const el = target;
      if (!el || typeof el.closest !== 'function') return false;
      return !!el.closest('button, a[href], input, select, textarea, [role="button"], [data-no-drag]');
    }

    function onDragStart(e) {
      if (isInteractiveTarget(e.target)) return;
      const start = currentPos();
      pos.value = start;
      dragBase = { x: e.clientX, y: e.clientY, left: start.left, top: start.top };
      dragging.value = true;
      try {
        e.currentTarget && e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}

      const onMove = (ev) => {
        if (!dragBase) return;
        pos.value = clamp(dragBase.left + ev.clientX - dragBase.x, dragBase.top + ev.clientY - dragBase.y);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
        dragging.value = false;
        dragBase = null;
        if (pos.value && savePos) savePos(Object.assign({}, pos.value));
      };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
    }

    function onResizeStart(e) {
      if (!resizable) return;
      e.preventDefault();
      e.stopPropagation();
      const el = elRef.value;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const m = measure();
      if (!pos.value) pos.value = { left: Math.round(rect.left), top: Math.round(rect.top) };
      if (!size.value) size.value = { w: m.w, h: m.h };

      resizeBase = { x: e.clientX, y: e.clientY, w: m.w, h: m.h };
      resizing.value = true;
      try {
        e.currentTarget && e.currentTarget.setPointerCapture && e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}

      const onMove = (ev) => {
        const b = resizeBase;
        if (!b || !pos.value) return;
        const min = minSize || { w: 320, h: 240 };
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        size.value = {
          w: Math.round(Math.max(min.w, Math.min(vw - pos.value.left - margin, b.w + ev.clientX - b.x))),
          h: Math.round(Math.max(min.h, Math.min(vh - pos.value.top - margin, b.h + ev.clientY - b.y))),
        };
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
        resizing.value = false;
        resizeBase = null;
        if (size.value && saveSize) saveSize(Object.assign({}, size.value));
      };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
    }

    const positionStyle = computed(() => {
      const s = {};
      if (pos.value) {
        s.left = pos.value.left + 'px';
        s.top = pos.value.top + 'px';
        s.transform = 'none';
      } else {
        s.left = '50%';
        s.top = '50%';
        s.transform = 'translate(-50%, -50%)';
      }
      if (size.value) {
        s.width = size.value.w + 'px';
        s.height = size.value.h + 'px';
      }
      return s;
    });

    function restoreFromStore(p, s) {
      pos.value = p ? { left: p.left, top: p.top } : null;
      size.value = s ? { w: s.w, h: s.h } : null;
    }

    function ensureVisible() {
      if (!pos.value) return;
      pos.value = clamp(pos.value.left, pos.value.top);
    }

    onMounted(() => window.addEventListener('resize', ensureVisible));
    onBeforeUnmount(() => window.removeEventListener('resize', ensureVisible));

    return {
      pos,
      size,
      dragging,
      resizing,
      measure,
      clamp,
      currentPos,
      onDragStart,
      onResizeStart,
      positionStyle,
      restoreFromStore,
      ensureVisible,
    };
  }

  // ============ GroupIcon 组件：对照 GroupIcon.vue ============

  const GroupIcon = {
    props: { name: { type: String, default: '' } },
    render() {
      const paths = groupIconsApi.GROUP_ICONS[groupIconsApi.resolveGroupIcon(this.name)];
      return h(
        'svg',
        {
          class: 'gi',
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.8',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
        paths.map((d) => h('path', { d }))
      );
    },
  };

  // ============ SearchBar：对照 SearchBar.vue ============

  const SearchBar = {
    components: { GroupIcon },
    setup() {
      const q = ref('');
      const showList = ref(false);
      const focused = ref(false);
      const activeIndex = ref(-1);
      const formEl = ref(null);
      const engineBtn = ref(null);
      const menuPos = ref({ left: 0, top: 0 });
      const suggestPos = ref({ left: 0, top: 0, width: 0 });

      const defaultEngine = computed(
        () => state.engines.find((e) => e.id === state.settings.defaultSearchId) || state.engines[0]
      );

      function matches(kw) {
        const k = kw.trim().toLowerCase();
        if (!k) return [];
        return state.bookmarks
          .filter((b) => b.title.toLowerCase().includes(k) || b.url.toLowerCase().includes(k))
          .slice(0, 8);
      }
      const suggestions = computed(() => matches(q.value));
      const suggestOpen = computed(() => focused.value && !showList.value && suggestions.value.length > 0);

      function placeSuggest() {
        const r = formEl.value && formEl.value.getBoundingClientRect();
        if (r) suggestPos.value = { left: Math.round(r.left), top: Math.round(r.bottom + 8), width: Math.round(r.width) };
      }

      function groupName(id) {
        const g = state.groups.find((x) => x.id === id);
        return g ? g.name : '';
      }

      function openBookmark(b) {
        q.value = '';
        window.open(b.url, state.settings.openMode === 'current' ? '_self' : '_blank');
      }

      function onInputKey(e) {
        if (e.isComposing || !suggestOpen.value) return;
        const n = suggestions.value.length;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          activeIndex.value = (activeIndex.value + 1) % n;
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          activeIndex.value = activeIndex.value <= 0 ? n - 1 : activeIndex.value - 1;
        } else if (e.key === 'Escape') {
          e.preventDefault();
          q.value = '';
        }
      }

      function toggleList() {
        showList.value = !showList.value;
        if (!showList.value) return;
        nextTick(() => {
          const r = engineBtn.value && engineBtn.value.getBoundingClientRect();
          if (!r) return;
          const listW = window.innerWidth < 768 ? 180 : 220;
          menuPos.value = {
            left: Math.max(8, Math.min(Math.round(r.left), window.innerWidth - listW - 8)),
            top: Math.round(r.bottom + 8),
          };
        });
      }

      async function choose(id) {
        showList.value = false;
        await store.updateSettings({ defaultSearchId: id });
        refresh();
      }

      function onSubmit() {
        const picked = suggestOpen.value && activeIndex.value >= 0 ? suggestions.value[activeIndex.value] : undefined;
        if (picked) {
          openBookmark(picked);
          return;
        }
        const query = q.value.trim();
        if (!query) return;
        const url = defaultEngine.value.template.replace('%s', encodeURIComponent(query));
        window.open(url, state.settings.openMode === 'current' ? '_self' : '_blank');
      }

      function onFormClick(e) {
        if (!e.target.closest('.engine-wrap')) {
          const input = formEl.value && formEl.value.querySelector('input');
          if (input) input.focus();
        }
      }

      let offDoc;
      onMounted(() => {
        offDoc = (e) => {
          if (!e.target.closest || !e.target.closest('.engine-wrap, .engine-list')) showList.value = false;
        };
        document.addEventListener('pointerdown', offDoc, { capture: true });
      });
      onBeforeUnmount(() => document.removeEventListener('pointerdown', offDoc, { capture: true }));

      return {
        q,
        showList,
        focused,
        activeIndex,
        formEl,
        engineBtn,
        menuPos,
        suggestPos,
        defaultEngine,
        suggestions,
        suggestOpen,
        placeSuggest,
        groupName,
        openBookmark,
        onInputKey,
        toggleList,
        choose,
        onSubmit,
        onFormClick,
        engines: computed(() => state.engines),
      };
    },
    template: `
      <form ref="formEl" class="search" @submit.prevent="onSubmit" @click="onFormClick">
        <div class="engine-wrap">
          <button ref="engineBtn" class="engine" type="button" :title="defaultEngine.name" @click="toggleList">
            <img v-if="defaultEngine.icon" class="logo" :src="defaultEngine.icon" alt="" />
            <span v-else>{{ defaultEngine.name.slice(0, 1) }}</span>
          </button>
        </div>
        <input
          type="text" v-model="q" placeholder="搜索，或输入书签名称"
          @focus="focused = true; placeSuggest()" @blur="focused = false" @keydown="onInputKey"
        />
        <teleport to="body">
          <div v-if="showList" class="engine-list" :style="{ position: 'fixed', left: menuPos.left + 'px', top: menuPos.top + 'px' }" @click.stop>
            <button v-for="e in engines" :key="e.id" type="button" class="engine-item" @click="choose(e.id)">
              <img v-if="e.icon" class="logo sm" :src="e.icon" alt="" />
              <span v-else class="dot">{{ e.name.slice(0, 1) }}</span>
              <span class="nm">{{ e.name }}</span>
            </button>
          </div>
          <ul v-if="suggestOpen" class="suggest" :style="{ left: suggestPos.left + 'px', top: suggestPos.top + 'px', width: suggestPos.width + 'px' }">
            <li
              v-for="(b, i) in suggestions" :key="b.id" class="suggest-item" :class="{ on: i === activeIndex }"
              @pointerenter="activeIndex = i" @mousedown.prevent="openBookmark(b)"
            >
              <span class="s-ico" :style="{ background: b.icon ? 'transparent' : (b.color || 'var(--tile)') }">
                <img v-if="b.icon" :src="b.icon" alt="" />
                <template v-else>{{ (b.title[0] || '站').toUpperCase() }}</template>
              </span>
              <span class="s-title">{{ b.title }}</span>
              <span class="s-host">{{ (new URL(b.url)).hostname }}</span>
              <span class="s-group">{{ groupName(b.groupId) }}</span>
            </li>
            <li class="suggest-tip">↑↓ 选择 · Enter 打开 · 不选择时 Enter 搜索</li>
          </ul>
        </teleport>
      </form>
    `,
  };

  // ============ BookmarkCard：对照 BookmarkCard.vue ============

  const BookmarkCard = {
    props: { bookmark: Object },
    emits: ['edit'],
    setup(props, { emit }) {
      const imgError = ref(false);
      const showImg = computed(() => !!props.bookmark.icon && !imgError.value);
      const iconLetter = computed(() => (props.bookmark.title[0] || '站').toUpperCase());
      const cardStyle = computed(() => {
        const s = state.settings;
        const alpha = s.cardOpacity ?? 0.5;
        return {
          borderRadius: s.radius + 'px',
          background: 'rgb(var(--paper) / ' + alpha + ')',
          borderColor: 'rgb(var(--line) / ' + Math.max(0.12, alpha) + ')',
          padding: s.cardPadding + 'px',
          width: Math.max(s.iconPx + s.cardPadding * 2, 100) + 'px',
        };
      });

      // 对照 BookmarkCard.vue 的 iconBoxStyle：图标盒子自己的尺寸/圆角跳由 iconPx/radius 派生，
      // 之前此处缺失导致图标实际按原始图片分辨率渲染，设置滑块无法生效。
      const iconBoxStyle = computed(() => {
        const { radius, iconPx } = state.settings;
        const iconRadius = radius === 0 ? 0 : Math.max(4, Math.round(radius * 0.67));
        return {
          width: iconPx + 'px',
          height: iconPx + 'px',
          borderRadius: iconRadius + 'px',
          background: showImg.value ? 'transparent' : (props.bookmark.color || 'var(--tile)'),
        };
      });

      function open() {
        window.open(props.bookmark.url, state.settings.openMode === 'current' ? '_self' : '_blank');
      }

      const menuOpen = ref(false);
      const menuPos = ref({ x: 0, y: 0 });
      function openMenuAt(x, y) {
        menuPos.value = { x, y };
        menuOpen.value = true;
      }
      function closeMenu() {
        menuOpen.value = false;
      }
      function toggleMenu(e) {
        if (menuOpen.value) {
          closeMenu();
          return;
        }
        const r = e.currentTarget.getBoundingClientRect();
        openMenuAt(r.left, r.bottom);
      }
      function edit() {
        closeMenu();
        emit('edit', props.bookmark);
      }
      const fetchingIcon = ref(false);
      async function refreshIcon() {
        if (fetchingIcon.value) return;
        fetchingIcon.value = true;
        try {
          const info = window.GCE.siteCache.fetchSiteInfo(props.bookmark.url);
          if (info.icon) {
            await store.updateBookmark(props.bookmark.id, { icon: info.icon });
            refresh();
          }
          window.GCE.feedback.toast(info.icon ? '已更新图标' : '未获取到图标', { type: info.icon ? 'success' : 'warning' });
        } finally {
          fetchingIcon.value = false;
          closeMenu();
        }
      }
      async function copy() {
        closeMenu();
        try {
          await navigator.clipboard.writeText(props.bookmark.url);
          window.GCE.feedback.toast('已复制链接', { type: 'success' });
        } catch {
          window.GCE.feedback.toast('复制失败', { type: 'error' });
        }
      }
      async function toggleDock() {
        closeMenu();
        await store.toggleDock(props.bookmark.id);
        refresh();
      }
      async function remove() {
        closeMenu();
        const ok = await window.GCE.feedback.confirm({ title: '删除链接', message: '确定删除「' + props.bookmark.title + '」？', confirmText: '删除', variant: 'danger' });
        if (!ok) return;
        await store.deleteBookmark(props.bookmark.id);
        refresh();
      }
      const inDock = computed(() => state.settings.dockIds.includes(props.bookmark.id));

      return { imgError, showImg, iconLetter, cardStyle, iconBoxStyle, open, menuOpen, menuPos, toggleMenu, closeMenu, edit, fetchingIcon, refreshIcon, copy, toggleDock, remove, inDock };
    },
    template: `
      <div
        class="card" :title="bookmark.title" :class="{ menuOpen }" :style="cardStyle"
        role="link" tabindex="0" @click="open" @keydown.enter.prevent="open"
        @contextmenu.prevent="toggleMenu($event)"
      >
        <button class="more" type="button" @click.stop="toggleMenu">⋯</button>
        <div class="icon" :style="iconBoxStyle">
          <img v-if="showImg" :src="bookmark.icon" alt="" @error="imgError = true" />
          <span v-else>{{ iconLetter }}</span>
        </div>
        <div v-if="$root.settings.showName" class="name">{{ bookmark.title }}</div>
      </div>
      <teleport to="body">
        <div v-if="menuOpen" class="card-menu-mask" @click="closeMenu" @contextmenu.prevent="closeMenu"></div>
        <div v-if="menuOpen" class="card-menu" :style="{ left: menuPos.x + 'px', top: menuPos.y + 'px' }" @click.stop>
          <button type="button" @click="edit">编辑</button>
          <button type="button" :disabled="fetchingIcon" @click="refreshIcon">{{ fetchingIcon ? '获取中…' : '获取图标' }}</button>
          <button type="button" @click="toggleDock">{{ inDock ? '从 Dock 移除' : '固定到 Dock' }}</button>
          <button type="button" @click="copy">复制链接</button>
          <button type="button" class="danger" @click="remove">删除</button>
        </div>
      </teleport>
    `,
  };

  // ============ AddCard：对照 AddCard.vue ============

  const AddCard = {
    emits: ['add'],
    setup() {
      const addCardStyle = computed(() => {
        const { iconPx, radius } = state.settings;
        const size = Math.max(iconPx + 24, 64);
        return { width: size + 'px', height: size + 'px', borderRadius: radius + 'px' };
      });
      return { addCardStyle };
    },
    template: `
      <div class="add" title="添加链接" :style="addCardStyle" role="button" tabindex="0" @click="$emit('add')" @keydown.enter.prevent="$emit('add')">
        <span class="plus" aria-hidden="true">+</span>
      </div>
    `,
  };

  // ============ BookmarkGrid：对照 BookmarkGrid.vue（排序用原生 drag，SortableJS 留后续批次） ============

  const BookmarkGrid = {
    components: { BookmarkCard, AddCard },
    props: { bookmarks: Array, groupId: String },
    emits: ['edit', 'add'],
    setup(props, { emit }) {
      const gridRef = ref(null);
      let sortable = null;

      onMounted(() => {
        if (!gridRef.value) return;
        sortable = Sortable.create(gridRef.value, {
          animation: 150,
          ghostClass: 'drag-ghost',
          draggable: '.bm-item',
          filter: '.no-drag',
          onStart(evt) {
            const id = evt.item.dataset.id;
            if (id) dragging.value = { id, source: 'grid' };
          },
          onEnd: () => endDrag(),
          onUpdate(evt) {
            const from = evt.oldDraggableIndex;
            const to = evt.newDraggableIndex;
            revertSortableMove(evt);
            if (from === undefined || to === undefined || from === to) return;
            const ids = moveId(props.bookmarks.map((b) => b.id), from, to);
            store.reorderBookmarks(props.groupId, ids).then(refresh);
          },
        });
      });
      onBeforeUnmount(() => {
        if (sortable) sortable.destroy();
        sortable = null;
      });

      return { gridRef, edit: (b) => emit('edit', b), add: () => emit('add') };
    },
    template: `
      <div ref="gridRef" class="grid">
        <div v-for="(b, i) in bookmarks" :key="b.id" class="bm-item" :data-id="b.id" :style="{ '--i': i }">
          <BookmarkCard :bookmark="b" @edit="edit" />
        </div>
        <div class="no-drag"><AddCard @add="add" /></div>
      </div>
    `,
  };

  // ============ GroupSidebar：对照 GroupSidebar.vue（滑块指示器 + 添加/编辑分类弹层） ============

  const GroupSidebar = {
    components: { GroupIcon },
    props: { modelValue: String },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      const listEl = ref(null);
      const indicator = ref(null);
      const menuFor = ref('');
      const overId = ref('');
      const showAdd = ref(false);
      const editingId = ref('');
      const newName = ref('');
      const selectedIcon = ref(groupIconsApi.DEFAULT_GROUP_ICON);
      const nameInput = ref(null);

      function syncIndicator() {
        nextTick(() => {
          const list = listEl.value;
          const btn = list && list.querySelector('.item.on');
          if (!list || !btn) {
            indicator.value = null;
            return;
          }
          const a = list.getBoundingClientRect();
          const b = btn.getBoundingClientRect();
          indicator.value = { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height };
        });
      }
      onMounted(syncIndicator);
      const indicatorStyle = computed(() => {
        const r = indicator.value;
        return r ? { width: r.w + 'px', height: r.h + 'px', transform: 'translate(' + r.x + 'px,' + r.y + 'px)' } : {};
      });

      function select(id) {
        emit('update:modelValue', id);
        nextTick(syncIndicator);
      }

      function openAdd() {
        editingId.value = '';
        newName.value = '';
        selectedIcon.value = groupIconsApi.DEFAULT_GROUP_ICON;
        showAdd.value = true;
        nextTick(() => nameInput.value && nameInput.value.focus());
      }
      function openEdit(g) {
        menuFor.value = '';
        editingId.value = g.id;
        newName.value = g.name;
        selectedIcon.value = groupIconsApi.resolveGroupIcon(g.icon);
        showAdd.value = true;
        nextTick(() => nameInput.value && nameInput.value.focus());
      }
      function closePopover() {
        showAdd.value = false;
      }
      async function confirmAdd() {
        const name = newName.value.trim();
        if (!name) {
          window.GCE.feedback.toast('请输入分类名称');
          return;
        }
        try {
          if (editingId.value) {
            await store.updateGroup(editingId.value, { name, icon: selectedIcon.value });
          } else {
            const g = await store.addGroup(name, selectedIcon.value);
            emit('update:modelValue', g.id);
          }
          refresh();
          closePopover();
          nextTick(syncIndicator);
        } catch (err) {
          window.GCE.feedback.notifyError(err);
        }
      }
      async function onDrop(targetGroupId) {
        overId.value = '';
        const drag = dragging.value;
        if (!drag) return;
        const bmId = drag.id;
        const b = state.bookmarks.find((x) => x.id === bmId);
        if (!b) return;
        if (b.groupId === targetGroupId) return;
        const order = window.GCE.model.nextOrder(state.bookmarks, targetGroupId);
        await store.moveBookmark(bmId, targetGroupId, order);
        // 从 Dock 拖到分组侧栏：视为"移回分组"，取消固定
        if (drag.source === 'dock' && state.settings.dockIds.includes(bmId)) {
          await store.toggleDock(bmId);
        }
        refresh();
      }
      const updatingGroup = ref('');
      const progressText = ref('');
      async function refreshIcons(g) {
        menuFor.value = '';
        if (updatingGroup.value) return;
        const targets = state.bookmarks.filter((b) => b.groupId === g.id);
        if (!targets.length) {
          window.GCE.feedback.toast('该分类下没有链接');
          return;
        }
        updatingGroup.value = g.id;
        progressText.value = '0/' + targets.length;
        emit('update:modelValue', g.id);
        let updated = 0;
        for (let i = 0; i < targets.length; i++) {
          const info = window.GCE.siteCache.fetchSiteInfo(targets[i].url);
          if (info.icon) {
            await store.updateBookmark(targets[i].id, { icon: info.icon });
            updated++;
          }
          progressText.value = (i + 1) + '/' + targets.length;
        }
        refresh();
        window.GCE.feedback.toast(updated === targets.length ? ('已更新 ' + updated + ' 个图标') : ('已更新 ' + updated + ' / ' + targets.length + ' 个图标，其余未获取到'), { type: updated ? 'success' : 'warning' });
        updatingGroup.value = '';
      }
      async function doRemove(id) {
        menuFor.value = '';
        const count = state.bookmarks.filter((b) => b.groupId === id).length;
        const ok = await window.GCE.feedback.confirm({
          title: '删除分类',
          message: count ? ('该分类下有 ' + count + ' 条链接，确定要删除分类及其中所有链接吗？') : '确定删除该分类？',
          confirmText: count ? '全部删除' : '删除',
          variant: 'danger',
        });
        if (!ok) return;
        try {
          await store.deleteGroup(id);
          if (count) window.GCE.feedback.toast('已删除分类及其中的链接', { type: 'success' });
          refresh();
        } catch (err) {
          window.GCE.feedback.notifyError(err);
        }
      }

      return {
        listEl,
        indicator,
        indicatorStyle,
        menuFor,
        overId,
        showAdd,
        editingId,
        newName,
        selectedIcon,
        nameInput,
        groups: computed(() => state.groups),
        GROUP_ICON_CATEGORIES: groupIconsApi.GROUP_ICON_CATEGORIES,
        select,
        openAdd,
        openEdit,
        closePopover,
        confirmAdd,
        onDrop,
        doRemove,
        refreshIcons,
        updatingGroup,
        progressText,
      };
    },
    template: `
      <aside class="group-sidebar" :class="{ 'names-hover': $root.settings.groupNameMode === 'hover' }">
        <ul ref="listEl" class="groups">
          <li v-show="indicator" class="indicator" :style="indicatorStyle"></li>
          <li v-for="g in groups" :key="g.id" class="group-row">
            <button
              type="button" class="item glass" :class="{ on: g.id === modelValue, over: overId === g.id }"
              :title="g.name" @click="select(g.id)"
              @contextmenu.prevent="menuFor = menuFor === g.id ? '' : g.id"
              @dragenter.prevent="overId = g.id" @dragover.prevent="overId = g.id"
              @dragleave="overId === g.id && (overId = '')" @drop.prevent="onDrop(g.id)"
            >
              <span class="ico"><GroupIcon :name="g.icon" /></span>
              <span v-if="updatingGroup === g.id" class="name left busy" aria-live="polite">{{ g.name }} · 更新图标 {{ progressText }}</span>
              <span v-else class="name left">{{ g.name }}</span>
            </button>
            <div v-if="menuFor === g.id" class="menu" @click.stop>
              <button type="button" @click="openEdit(g)">编辑</button>
              <button type="button" :disabled="!!updatingGroup" @click="refreshIcons(g)">更新图标</button>
              <button type="button" class="danger" @click="doRemove(g.id)">删除</button>
            </div>
          </li>
        </ul>
        <div class="ops">
          <button type="button" class="add glass" title="添加分类" style="font-size:26px" @click="openAdd">+</button>
        </div>
      </aside>
      <teleport to="body">
        <div v-if="showAdd" class="popover-mask" @click="closePopover"></div>
        <div v-if="showAdd" class="popover glass" @click.stop>
          <input ref="nameInput" v-model="newName" class="gname" placeholder="分类名称" maxlength="20" @keydown.enter.prevent="confirmAdd" @keydown.esc="closePopover" />
          <div class="icon-picker">
            <section v-for="cat in GROUP_ICON_CATEGORIES" :key="cat.name" class="icon-cat">
              <div class="icon-cat-name">{{ cat.name }}</div>
              <div class="icon-grid">
                <button
                  v-for="it in cat.icons" :key="it.key" type="button" class="icon-btn" :class="{ on: it.key === selectedIcon }"
                  :title="it.label" @click="selectedIcon = it.key"
                >
                  <GroupIcon :name="it.key" />
                </button>
              </div>
            </section>
          </div>
          <button class="confirm" @click="confirmAdd">{{ editingId ? '保存' : '添加分类' }}</button>
        </div>
      </teleport>
    `,
  };

  // ============ DockBar：对照 DockBar.vue（排序用原生 drag，SortableJS 留后续批次） ============

  const DockBar = {
    setup() {
      const dockEl = ref(null);
      const listEl = ref(null);
      const dragDepth = ref(0);
      const over = computed(() => dragDepth.value > 0);
      const imgError = reactive({});
      const items = computed(() =>
        state.settings.dockIds.map((id) => state.bookmarks.find((b) => b.id === id)).filter(Boolean)
      );
      watch(() => items.value.map((b) => b.icon), () => {
        for (const k of Object.keys(imgError)) delete imgError[k];
      });
      function open(b) {
        window.open(b.url, state.settings.openMode === 'current' ? '_self' : '_blank');
      }
      async function onDrop(e) {
        dragDepth.value = 0;
        const drag = dragging.value;
        if (drag && drag.source === 'dock') return; // Dock 内部排序由 Sortable 处理
        try {
          let id = (drag && drag.id) || '';
          if (!id) {
            const url = urlFromDataTransfer(e.dataTransfer);
            if (!url) {
              window.GCE.feedback.toast('未获取到拖拽的链接');
              return;
            }
            const exist = state.bookmarks.find((b) => window.GCE.model.normalizeUrl(b.url) === window.GCE.model.normalizeUrl(url));
            if (exist) {
              id = exist.id;
            } else {
              const created = await store.addBookmark({ url, title: new URL(url).hostname });
              id = created.id;
            }
          }
          if (!state.settings.dockIds.includes(id)) await store.toggleDock(id);
          refresh();
        } catch (err) {
          window.GCE.feedback.notifyError(err);
        }
      }
      const menu = reactive({ open: false, x: 0, y: 0, id: '' });
      const menuEl = ref(null);
      function openMenu(e, id) {
        Object.assign(menu, { open: true, id, x: Math.max(8, Math.min(window.innerWidth - 160, e.clientX)), y: Math.max(8, Math.min(window.innerHeight - 60, e.clientY)) });
      }
      function closeMenu() {
        menu.open = false;
      }
      function onDocPointerDown(e) {
        if (menu.open && menuEl.value && !menuEl.value.contains(e.target)) closeMenu();
      }
      function onDocKeydown(e) {
        if (e.key === 'Escape') closeMenu();
      }
      onMounted(() => {
        document.addEventListener('pointerdown', onDocPointerDown, true);
        document.addEventListener('keydown', onDocKeydown);
      });
      onBeforeUnmount(() => {
        document.removeEventListener('pointerdown', onDocPointerDown, true);
        document.removeEventListener('keydown', onDocKeydown);
      });
      async function removeFromDock() {
        const id = menu.id;
        closeMenu();
        if (id) {
          await store.toggleDock(id);
          refresh();
        }
      }

      let sortable = null;
      onMounted(() => {
        if (!listEl.value) return;
        sortable = Sortable.create(listEl.value, {
          animation: 150,
          draggable: '.dock-item',
          onStart(evt) {
            const id = evt.item.dataset.id;
            if (id) dragging.value = { id, source: 'dock' };
          },
          onUpdate(evt) {
            const from = evt.oldDraggableIndex;
            const to = evt.newDraggableIndex;
            revertSortableMove(evt);
            if (from === undefined || to === undefined || from === to) return;
            const ids = moveId(items.value.map((b) => b.id), from, to);
            store.updateSettings({ dockIds: ids }).then(refresh);
          },
          onEnd(evt) {
            endDrag();
            // 松手位置在 Dock 之外：移出 Dock（拖到分组侧栏时由侧栏处理，同样取消固定）
            const id = evt.item.dataset.id;
            const r = dockEl.value && dockEl.value.getBoundingClientRect();
            const oe = evt.originalEvent;
            if (!id || !r || !oe || !Number.isFinite(oe.clientX)) return;
            const pad = 6;
            const inside = oe.clientX >= r.left - pad && oe.clientX <= r.right + pad && oe.clientY >= r.top - pad && oe.clientY <= r.bottom + pad;
            if (!inside && (oe.clientX !== 0 || oe.clientY !== 0)) store.toggleDock(id).then(refresh);
          },
        });
      });
      onBeforeUnmount(() => {
        if (sortable) sortable.destroy();
        sortable = null;
      });

      return { dockEl, listEl, over, dragDepth, imgError, items, open, onDrop, menu, menuEl, openMenu, closeMenu, removeFromDock };
    },
    template: `
      <div
        ref="dockEl"
        class="dock" :class="{ over, empty: !items.length }"
        @dragenter.prevent="dragDepth++" @dragleave="dragDepth = Math.max(0, dragDepth - 1)" @dragover.prevent @drop.prevent="onDrop"
      >
        <div ref="listEl" class="dock-inner">
          <div v-for="b in items" :key="b.id" class="dock-item" :data-id="b.id" :title="b.title" @contextmenu.prevent="openMenu($event, b.id)">
            <div class="ico" :style="{ background: b.icon && !imgError[b.id] ? 'transparent' : (b.color || 'var(--tile)') }" @click="open(b)">
              <img v-if="b.icon && !imgError[b.id]" :src="b.icon" alt="" @error="imgError[b.id] = true" />
              <span v-else>{{ (b.title[0] || '站').toUpperCase() }}</span>
            </div>
          </div>
        </div>
        <div v-if="!items.length" class="dock-hint">将链接拖到这里固定到 Dock</div>
      </div>
      <teleport to="body">
        <div v-if="menu.open" ref="menuEl" class="dock-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop>
          <button type="button" class="menu-item danger" @click="removeFromDock">从 Dock 移除</button>
        </div>
      </teleport>
    `,
  };

  // ============ 设置抽屉：对照 SettingsDrawer.vue 的五 Tab 结构还原 ============
  // 范围说明（均有代码依据）：
  // - 悬浮按钮授权（chrome.permissions）依赖浏览器扩展 API，网页没有这个能力，不做该开关；
  // - 检查更新对比的是 Chrome 扩展自身的 manifest 版本号，网页没有"自身版本"的概念，不做该功能；
  // - 数据导入导出覆盖已实现的六类：设置/搜索引擎/分组/书签/记事本/收纳箱。

  const SettingsDrawer = {
    props: { open: Boolean },
    emits: ['close'],
    setup(props, { emit }) {
      const VERSION = '0.1.0';
      const REPO_URL = 'https://github.com/powerglq/gce-html';
      const GITEE_URL = 'https://gitee.com/coolteam/gce-html';
      const SCHEME_LABEL = { dark: '深色', light: '浅色', system: '跟随系统' };
      const tab = ref(localStorage.getItem('gce_settings_tab') || 'general');
      watch(tab, (v) => localStorage.setItem('gce_settings_tab', v));

      const panelEl = ref(null);
      const panel = useDraggablePanel({
        elRef: panelEl,
        fallbackSize: { w: 720, h: 520 },
        savePos: (p) => store.updateSettings({ settingsPanelPos: p }),
      });
      watch(() => props.open, (v) => {
        if (v) panel.restoreFromStore(state.settings.settingsPanelPos, undefined);
      }, { immediate: true });

      const TABS = [
        { key: 'general', label: '常规设置' },
        { key: 'widgets', label: '小组件' },
        { key: 'data', label: '数据' },
        { key: 'background', label: '背景' },
        { key: 'about', label: '关于' },
      ];

      async function set(patch) {
        await store.updateSettings(patch);
        refresh();
      }
      function setWidget(patch) {
        set({ widgets: Object.assign({}, state.settings.widgets, patch) });
      }
      function reset(key) {
        set({ [key]: undefined });
      }

      // ---- 小组件：天气城市搜索 ----
      const cityQuery = ref('');
      const cityResults = ref([]);
      const citySearching = ref(false);
      async function findCity() {
        const q = cityQuery.value.trim();
        if (q.length < 2) {
          window.GCE.feedback.toast('请至少输入 2 个字', { type: 'warning' });
          return;
        }
        citySearching.value = true;
        try {
          cityResults.value = await window.GCE.weather.searchCity(q);
          if (!cityResults.value.length) window.GCE.feedback.toast('没有找到这个城市，换个写法试试', { type: 'warning' });
        } catch {
          window.GCE.feedback.toast('城市搜索失败，请检查网络', { type: 'error' });
        } finally {
          citySearching.value = false;
        }
      }
      function pickCity(c) {
        setWidget({ city: c });
        cityResults.value = [];
        cityQuery.value = '';
      }
      const cityLabel = window.GCE.weather.cityLabel;

      // ---- 背景 ----
      const bgMode = ref('upload');
      const bgUrl = ref('');
      const bgFileName = ref('');
      const busy = ref(false);
      const background = ref(store.getBackground());
      async function applyBackground(dataUrl) {
        await store.setBackground(dataUrl);
        background.value = dataUrl;
        if (!dataUrl) bgFileName.value = '';
      }
      async function withBusy(task) {
        if (busy.value) return;
        busy.value = true;
        try {
          await task();
        } finally {
          busy.value = false;
        }
      }
      function pickBg(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        bgFileName.value = file.name;
        withBusy(async () => {
          if (file.size > 30 * 1024 * 1024) {
            window.GCE.feedback.toast('图片过大，请选择 30MB 以内的图片', { type: 'warning' });
            return;
          }
          try {
            const dataUrl = await window.GCE.image.prepareBackground(file);
            await applyBackground(dataUrl);
          } catch (err) {
            window.GCE.feedback.toast(err.message || '处理图片失败', { type: 'error' });
          }
        });
      }
      function applyBgUrl() {
        const url = bgUrl.value.trim();
        if (!url) return;
        withBusy(async () => {
          try {
            let blob;
            if (/^data:image\//i.test(url)) {
              blob = await (await fetch(url)).blob();
            } else if (/^https?:\/\//i.test(url)) {
              const res = await fetch(url, { credentials: 'omit' });
              if (!res.ok) throw new Error('下载失败（HTTP ' + res.status + '）');
              blob = await res.blob();
            } else {
              window.GCE.feedback.toast('请输入 data:image/... 或 http(s) 图片地址', { type: 'warning' });
              return;
            }
            if (blob.size > 30 * 1024 * 1024) throw new Error('图片过大（>30MB）');
            const dataUrl = await window.GCE.image.prepareBackground(blob);
            await applyBackground(dataUrl);
          } catch (err) {
            window.GCE.feedback.toast(err.message || '下载图片失败', { type: 'error' });
          }
        });
      }

      // ---- 数据：导出/导入/清空 ----
      const importInput = ref(null);
      const importFileName = ref('');
      const importRaw = ref(null);
      const importPreview = ref(null);
      const importChecks = reactive({ settings: true, engines: true, bookmarks: true, notebooks: true, sharedItems: true });
      const IMPORT_ROWS = [
        { key: 'settings', label: '\u8bbe\u7f6e', count: (p) => (p.hasSettings ? '\u542b' : '\u65e0') },
        { key: 'engines', label: '\u641c\u7d22\u5f15\u64ce', count: (p) => (p.hasEngines ? '\u542b' : '\u65e0') },
        { key: 'bookmarks', label: '\u5206\u7ec4+\u4e66\u7b7e', count: (p) => p.groups + ' \u7ec4 / ' + p.bookmarks + ' \u6761' },
        { key: 'notebooks', label: '\u8bb0\u4e8b\u672c', count: (p) => p.notebooks + ' \u6761' },
        { key: 'sharedItems', label: '\u6536\u7eb3\u7bb1', count: (p) => p.sharedItems + ' \u6761' },
      ];
      function allChecked(o) {
        return Object.values(o).every(Boolean);
      }
      function setAll(o, v) {
        for (const k of Object.keys(o)) o[k] = v;
      }
      async function clearCache() {
        try {
          window.GCE.siteCache.clearSiteCache();
          window.GCE.feedback.toast('已清空站点缓存', { type: 'success' });
        } catch (err) {
          window.GCE.feedback.notifyError(err);
        }
      }
      function doExport() {
        withBusy(async () => {
          const text = store.exportBackup();
          const d = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
          a.download = 'local-gce-backup_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.json';
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        });
      }
      async function pickImport(e) {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        importFileName.value = file.name;
        try {
          const text = await file.text();
          const p = store.parseBackupPreview(text);
          importRaw.value = p.raw;
          importPreview.value = p;
          Object.assign(importChecks, {
            settings: p.hasSettings,
            engines: p.hasEngines,
            bookmarks: p.bookmarks > 0 || p.groups > 0,
            notebooks: p.notebooks > 0,
            sharedItems: p.sharedItems > 0,
          });
        } catch (err) {
          window.GCE.feedback.toast(err.message || '导入失败：文件不受支持或格式错误', { type: 'error' });
        }
      }
      function cancelImport() {
        importPreview.value = null;
        importRaw.value = null;
        importFileName.value = '';
      }
      function confirmImport() {
        const cats = Object.keys(importChecks).filter((k) => importChecks[k]);
        if (!cats.length) {
          window.GCE.feedback.toast('请至少选择一项数据');
          return;
        }
        withBusy(async () => {
          try {
            await store.importBackup(importRaw.value, Object.assign({}, importChecks));
            refresh();
            cancelImport();
            window.GCE.feedback.confirmSaved('导入完成', 0);
            emit('close');
          } catch (err) {
            window.GCE.feedback.notifyError(err, '导入失败');
          }
        });
      }
      const showClear = ref(false);
      const clearChecks = reactive({ settings: false, engines: false, bookmarks: false, groups: false, background: false, notebooks: false, sharedItems: false, siteCache: false });
      const siteCacheExists = ref(false);
      const CLEAR_ROWS = [
        { key: 'settings', label: '\u8bbe\u7f6e\uff08\u6062\u590d\u9ed8\u8ba4\uff09', count: () => '' },
        { key: 'engines', label: '\u641c\u7d22\u5f15\u64ce\uff08\u6062\u590d\u5185\u7f6e\uff09', count: () => state.engines.length + ' \u4e2a' },
        { key: 'bookmarks', label: '\u4e66\u7b7e', count: () => state.bookmarks.length + ' \u6761' },
        { key: 'groups', label: '\u5206\u7ec4\uff08\u4e66\u7b7e\u79fb\u5165\u300c\u672a\u5206\u7ec4\u300d\uff09', count: () => state.groups.length + ' \u7ec4' },
        { key: 'notebooks', label: '\u8bb0\u4e8b\u672c', count: () => store.getNotebooks().length + ' \u6761' },
        { key: 'sharedItems', label: '\u6536\u7eb3\u7bb1', count: () => store.getSharedItems().length + ' \u6761' },
        { key: 'background', label: '\u81ea\u5b9a\u4e49\u80cc\u666f', count: () => (store.getBackground() ? '\u5df2\u8bbe\u7f6e' : '\u672a\u8bbe\u7f6e') },
        { key: 'siteCache', label: '\u7ad9\u70b9\u7f13\u5b58', count: () => (siteCacheExists.value ? '\u6709\u7f13\u5b58' : '\u65e0\u7f13\u5b58') },
      ];
      function openClearModal() {
        Object.keys(clearChecks).forEach((k) => (clearChecks[k] = false));
        siteCacheExists.value = window.GCE.siteCache.hasSiteCache();
        showClear.value = true;
      }
      async function confirmClear() {
        const opts = Object.fromEntries(Object.entries(clearChecks).filter(([, v]) => v));
        if (!Object.keys(opts).length) {
          window.GCE.feedback.toast('请至少选择一项数据');
          return;
        }
        const okClear = await window.GCE.feedback.confirm({ title: '清空数据', message: '所选数据将被清除且无法恢复，建议先导出备份。确定继续吗？', confirmText: '清空', variant: 'danger' });
        if (!okClear) return;
        withBusy(async () => {
          try {
            if (opts.siteCache) {
              window.GCE.siteCache.clearSiteCache();
              delete opts.siteCache;
            }
            await store.clearData(opts);
            refresh();
            showClear.value = false;
            background.value = store.getBackground();
            siteCacheExists.value = window.GCE.siteCache.hasSiteCache();
            window.GCE.feedback.confirmSaved('已清空选中的数据', 0);
          } catch (err) {
            window.GCE.feedback.notifyError(err, '清空数据失败');
          }
        });
      }

      return {
        settings: computed(() => state.settings),
        SCHEME_LABEL,
        VERSION,
        REPO_URL,
        GITEE_URL,
        set,
        setWidget,
        reset,
        tab,
        TABS,
        cityQuery,
        cityResults,
        citySearching,
        findCity,
        pickCity,
        cityLabel,
        bgMode,
        bgUrl,
        bgFileName,
        busy,
        background,
        pickBg,
        applyBgUrl,
        applyBackground,
        importFileName,
        importPreview,
        importChecks,
        IMPORT_ROWS,
        allChecked,
        setAll,
        doExport,
        clearCache,
        pickImport,
        cancelImport,
        confirmImport,
        showClear,
        clearChecks,
        CLEAR_ROWS,
        siteCacheExists,
        openClearModal,
        confirmClear,
        panelEl,
        panelStyle: panel.positionStyle,
        onPanelDragStart: panel.onDragStart,
      };
    },
    template: `
      <teleport to="body">
        <div v-if="open" class="gce-panel-mask gce-panel-mask--drawer" @click="$emit('close')"></div>
        <aside v-if="open" ref="panelEl" class="drawer gce-panel gce-panel--drawer" :style="panelStyle" @click.stop>
          <header class="gce-panel-hdr gce-drag-handle" @pointerdown="onPanelDragStart">
            <h3 class="gce-panel-title">设置</h3>
            <button class="gce-panel-close" type="button" @click="$emit('close')">×</button>
          </header>
          <div class="panel">
            <nav class="side">
              <button v-for="t in TABS" :key="t.key" type="button" class="item" :class="{on: tab===t.key}" @click="tab = t.key">{{ t.label }}</button>
            </nav>
            <div class="content">
              <section v-show="tab==='general'" class="sec">
                <h4>常规</h4>
                <div class="row">
                  <label>主题</label>
                  <div class="seg">
                    <button v-for="k in ['dark','light','system']" :key="k" type="button" class="seg-item" :class="{on:settings.colorScheme===k}" @click="set({colorScheme:k})">{{ SCHEME_LABEL[k] }}</button>
                  </div>
                </div>
                <div class="row">
                  <label>打开方式</label>
                  <div class="seg">
                    <button type="button" class="seg-item" :class="{on:settings.openMode==='newtab'}" @click="set({openMode:'newtab'})">新标签页</button>
                    <button type="button" class="seg-item" :class="{on:settings.openMode==='current'}" @click="set({openMode:'current'})">当前页</button>
                  </div>
                </div>
                <div class="row"><label>显示名称</label><input type="checkbox" :checked="settings.showName" @change="set({showName:$event.target.checked})" /></div>
                <div class="row">
                  <label>分类名称</label>
                  <div class="seg">
                    <button type="button" class="seg-item" :class="{on:settings.groupNameMode==='always'}" @click="set({groupNameMode:'always'})">始终显示</button>
                    <button type="button" class="seg-item" :class="{on:settings.groupNameMode==='hover'}" @click="set({groupNameMode:'hover'})">悬停显示</button>
                  </div>
                </div>
                <div class="row"><label>图标大小(px)</label><input type="range" min="16" max="60" :value="settings.iconPx" @input="set({iconPx:Number($event.target.value)})" /><span>{{ settings.iconPx }}</span><button class="gce-btn gce-btn--sm reset" @click="reset('iconPx')">重置</button></div>
                <div class="row"><label>圆角(px)</label><input type="range" min="0" max="28" :value="settings.radius" @input="set({radius:Number($event.target.value)})" /><span>{{ settings.radius }}</span><button class="gce-btn gce-btn--sm reset" @click="reset('radius')">重置</button></div>
                <div class="row"><label>卡片透明度</label><input type="range" min="0.2" max="1" step="0.02" :value="settings.cardOpacity ?? 0.5" @input="set({cardOpacity:Number($event.target.value)})" /><span>{{ (settings.cardOpacity ?? 0.5).toFixed(2) }}</span><button class="gce-btn gce-btn--sm reset" @click="reset('cardOpacity')">重置</button></div>
                <div class="row"><label>卡片内边距</label><input type="range" min="2" max="30" :value="settings.cardPadding" @input="set({cardPadding:Number($event.target.value)})" /><span>{{ settings.cardPadding }}</span><button class="gce-btn gce-btn--sm reset" @click="reset('cardPadding')">重置</button></div>
              </section>

              <section v-show="tab==='widgets'" class="sec">
                <h4>小组件</h4>
                <div class="row"><label>时钟</label><input type="checkbox" :checked="settings.widgets.clock" @change="setWidget({clock:$event.target.checked})" /><span class="tip">搜索框左侧显示当前时间</span></div>
                <div class="row"><label>24 小时制</label><input type="checkbox" :checked="settings.widgets.clock24" @change="setWidget({clock24:$event.target.checked})" /><span class="tip">关闭后显示上午 / 下午</span></div>
                <div class="row"><label>日期与星期</label><input type="checkbox" :checked="settings.widgets.date" @change="setWidget({date:$event.target.checked})" /><span class="tip">如 11月24日星期二</span></div>
                <div class="row"><label>农历</label><input type="checkbox" :checked="settings.widgets.lunar" @change="setWidget({lunar:$event.target.checked})" /><span class="tip">使用浏览器内置的中国历计算，不联网</span></div>
                <div class="row"><label>天气</label><input type="checkbox" :checked="settings.widgets.weather" @change="setWidget({weather:$event.target.checked})" /><span class="tip">需要联网，开启后在下方选择城市</span></div>
                <template v-if="settings.widgets.weather">
                  <div class="row">
                    <label>城市</label>
                    <input v-model="cityQuery" type="text" placeholder="输入城市名，如 北京、杭州" style="flex:1;min-width:100px;height:32px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);padding:0 8px" @keydown.enter="findCity" />
                    <button class="gce-btn gce-btn--sm" :disabled="citySearching" @click="findCity">搜索</button>
                  </div>
                  <div v-if="cityResults.length" class="row">
                    <label></label>
                    <div style="display:flex;flex-direction:column;gap:4px;flex:1">
                      <button v-for="c in cityResults" :key="c.lat+','+c.lon" type="button" class="gce-btn gce-btn--sm" style="justify-content:flex-start" @click="pickCity(c)">{{ cityLabel(c) }}</button>
                    </div>
                  </div>
                  <div class="row"><label></label><span class="tip">{{ settings.widgets.city ? ('当前：' + cityLabel(settings.widgets.city)) : '尚未选择城市' }}</span></div>
                  <small class="tip">天气数据来自 Open-Meteo.com（CC BY 4.0）。搜索时发送输入的城市名，之后只发送所选城市的经纬度，每 30 分钟最多请求一次。</small>
                </template>
              </section>

              <section v-show="tab==='data'" class="sec">
                <h4>数据</h4>
                <div class="row">
                  <div class="actions">
                    <button class="gce-btn gce-btn--primary" :disabled="busy" @click="doExport">导出备份</button>
                    <button class="gce-btn gce-btn--primary" :disabled="busy" @click="$refs.importInput.click()">导入备份</button>
                    <input ref="importInput" type="file" accept="application/json,.json" style="display:none" @change="pickImport" />
                  </div>
                  <span class="filename">{{ importFileName || '未选择任何文件' }}</span>
                </div>
                <div class="row"><label></label><span class="tip">备份覆盖设置、搜索引擎、分组、书签、记事本与收纳箱</span></div>
                <div class="row">
                  <label>站点缓存</label>
                  <button class="gce-btn" @click="clearCache">清空站点缓存</button>
                  <span class="tip">清理书签获取图标时缓存的站点信息（7 天内有效）</span>
                </div>
                <div class="row"><label>清空数据</label><button class="gce-btn" @click="openClearModal">清空数据</button><span class="tip">选择要清除的本地数据</span></div>
              </section>

              <section v-show="tab==='background'" class="sec">
                <h4>背景</h4>
                <div class="row"><label>当前</label><span class="tip">{{ background ? '已设置自定义背景' : '未设置' }}</span></div>
                <div class="row tight">
                  <label>来源</label>
                  <div class="seg">
                    <button type="button" class="seg-item" :class="{on:bgMode==='upload'}" @click="bgMode='upload'">本地图片</button>
                    <button type="button" class="seg-item" :class="{on:bgMode==='url'}" @click="bgMode='url'">远程图片</button>
                  </div>
                </div>
                <div v-if="bgMode==='upload'" class="row tight">
                  <label>上传</label>
                  <button class="gce-btn" :disabled="busy" @click="$refs.bgInput.click()">选择文件</button>
                  <input ref="bgInput" type="file" accept="image/*" style="display:none" @change="pickBg" />
                  <span class="filename">{{ bgFileName || '未选择任何文件' }}</span>
                  <button class="gce-btn" @click="applyBackground('')">清除背景</button>
                </div>
                <div v-else class="row tight col">
                  <label>地址</label>
                  <input v-model="bgUrl" class="url" type="text" placeholder="支持 data:image/... 或 http(s) 图片链接" style="width:100%;height:32px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);padding:0 8px" />
                  <div class="actions">
                    <button class="gce-btn gce-btn--primary" :disabled="busy" @click="applyBgUrl">应用</button>
                    <button class="gce-btn" @click="applyBackground('')">清除背景</button>
                  </div>
                  <small class="tip">http(s) 图片会下载一次并保存为本地数据，之后不再联网。</small>
                </div>
                <div class="row"><label>遮罩强度</label><input type="range" min="0" max="0.6" step="0.02" :value="settings.backgroundOverlay ?? 0" @input="set({backgroundOverlay:Number($event.target.value)})" /><span>{{ (settings.backgroundOverlay ?? 0).toFixed(2) }}</span></div>
                <div class="row"><label>模糊(px)</label><input type="range" min="0" max="20" step="1" :value="settings.backgroundBlur ?? 0" @input="set({backgroundBlur:Number($event.target.value)})" /><span>{{ settings.backgroundBlur ?? 0 }}</span></div>
                <div class="row">
                  <label>位置</label>
                  <div class="seg">
                    <button v-for="p in ['center','top','bottom','left','right']" :key="p" type="button" class="seg-item" :class="{on:(settings.backgroundPosition||'center')===p}" @click="set({backgroundPosition:p})">{{ {center:'居中',top:'顶部',bottom:'底部',left:'左侧',right:'右侧'}[p] }}</button>
                  </div>
                </div>
                <div class="row">
                  <label>填充</label>
                  <div class="seg">
                    <button v-for="sz in ['cover','contain','auto','tile']" :key="sz" type="button" class="seg-item" :class="{on:(settings.backgroundSize||'cover')===sz}" @click="set({backgroundSize:sz})">{{ {cover:'铺满(裁剪)',contain:'适应(留边)',auto:'原尺寸',tile:'平铺'}[sz] }}</button>
                  </div>
                </div>
              </section>

              <section v-show="tab==='about'" class="sec">
                <h4>关于</h4>
                <p>GCE-Html v{{ VERSION }}</p>
                <p>数据仅保存在本机浏览器中，不上传、不追踪。</p>
                <p>开源协议：MIT License（与所仿照的 GCE 项目一致）</p>
                <p>
                  <a :href="REPO_URL" target="_blank" rel="noopener" class="btn gce-btn gce-btn--primary wide">GitHub</a>
                  <a :href="GITEE_URL" target="_blank" rel="noopener" class="btn gce-btn gce-btn--primary wide">Gitee</a>
                </p>
              </section>
            </div>
          </div>
        </aside>
      </teleport>
      <teleport to="body">
        <div v-if="importPreview" class="imp-mask" @click="cancelImport"></div>
        <div v-if="importPreview" class="imp-panel" @click.stop>
          <header class="imp-hdr">
            <div class="imp-ttl">导入预览</div>
            <button class="close" @click="cancelImport">✖</button>
          </header>
          <div class="imp-body">
            <label class="imp-row imp-all">
              <input type="checkbox" :checked="allChecked(importChecks)" @change="setAll(importChecks, $event.target.checked)" />
              <span class="imp-label">全选</span>
            </label>
            <div class="imp-sep"></div>
            <label v-for="c in IMPORT_ROWS" :key="c.key" class="imp-row">
              <input v-model="importChecks[c.key]" type="checkbox" />
              <span class="imp-label">{{ c.label }}</span>
              <span class="imp-count">{{ c.count(importPreview) }}</span>
            </label>
            <div class="imp-sep"></div>
            <div class="imp-file">来源：{{ importFileName }}</div>
            <div class="imp-file">重复的条目（相同 id）以备份为准覆盖；与现有链接网址相同的书签会被跳过。</div>
          </div>
          <footer class="imp-ftr">
            <button class="btn gce-btn" @click="cancelImport">取消</button>
            <button class="btn gce-btn gce-btn--primary" :disabled="busy" @click="confirmImport">导入</button>
          </footer>
        </div>
        <div v-if="showClear" class="imp-mask" @click="showClear = false"></div>
        <div v-if="showClear" class="imp-panel" @click.stop>
          <header class="imp-hdr">
            <div class="imp-ttl">清空数据</div>
            <button class="close" @click="showClear = false">✖</button>
          </header>
          <div class="imp-body">
            <label class="imp-row imp-all">
              <input type="checkbox" :checked="allChecked(clearChecks)" @change="setAll(clearChecks, $event.target.checked)" />
              <span class="imp-label">全选</span>
            </label>
            <div class="imp-sep"></div>
            <label v-for="c in CLEAR_ROWS" :key="c.key" class="imp-row">
              <input v-model="clearChecks[c.key]" type="checkbox" />
              <span class="imp-label">{{ c.label }}</span>
              <span class="imp-count">{{ c.count() }}</span>
            </label>
          </div>
          <footer class="imp-ftr">
            <button class="btn gce-btn" @click="showClear = false">取消</button>
            <button class="btn gce-btn gce-btn--danger" :disabled="busy" @click="confirmClear">确认清空</button>
          </footer>
        </div>
      </teleport>
    `,
  };

  // ============ 添加/编辑书签模态框 ============

  const BookmarkModal = {
    props: { bookmark: Object, groupId: String },
    emits: ['close', 'saved'],
    components: { GroupIcon },
    setup(props, { emit }) {
      const saving = ref(false);
      const fetching = ref(false);
      const tab = ref('online'); // online | solid | local
      const iconSource = ref(''); // online | local | ''
      const titleTouched = ref(false);
      const iconFileName = ref('');
      const urlInput = ref(null);
      const fileInput = ref(null);
      const PRESET_COLORS = [
        '#f97316', '#f43f5e', '#ef4444', '#eab308', '#22c55e', '#10b981', '#06b6d4', '#0ea5e9',
        '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#94a3b8', '#475569', '#0f172a',
      ];
      const form = reactive(
        props.bookmark
          ? { id: props.bookmark.id, url: props.bookmark.url, title: props.bookmark.title, icon: props.bookmark.icon || '', color: props.bookmark.color || '#3b82f6', groupId: props.bookmark.groupId }
          : { id: '', url: 'https://', title: '', icon: '', color: '#3b82f6', groupId: props.groupId }
      );
      if (props.bookmark) {
        tab.value = props.bookmark.color && !props.bookmark.icon ? 'solid' : 'online';
        iconSource.value = props.bookmark.icon ? 'online' : '';
        titleTouched.value = true;
      }
      nextTick(() => urlInput.value && urlInput.value.focus());

      const groupsSorted = computed(() => window.GCE.model.sortGroups(state.groups));
      const selectedGroupId = computed(() =>
        state.groups.some((g) => g.id === form.groupId) ? form.groupId : (groupsSorted.value[0] && groupsSorted.value[0].id) || ''
      );
      const GROUP_KEY_STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      function onGroupKey(e) {
        const step = GROUP_KEY_STEP[e.key];
        const list = groupsSorted.value;
        if (!step || !list.length) return;
        e.preventDefault();
        const root = e.currentTarget;
        const i = Math.max(0, list.findIndex((g) => g.id === selectedGroupId.value));
        const next = list[(i + step + list.length) % list.length];
        form.groupId = next.id;
        nextTick(() => {
          const el = root.querySelector('[data-id="' + next.id + '"]');
          if (el) el.focus();
        });
      }

      const previewLetter = computed(() => {
        const t = form.title.trim();
        if (t) return t[0].toUpperCase();
        const u = normalizeUrl(form.url);
        try {
          return u ? new URL(u).hostname[0].toUpperCase() : '站';
        } catch {
          return '站';
        }
      });

      function nameFromHost(host) {
        const parts = host.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
        return (parts.length > 1 ? parts[parts.length - 2] : parts[0]) || host;
      }

      async function fetchInfo(manual) {
        const u = normalizeUrl(form.url);
        if (!u) {
          if (manual) window.GCE.feedback.toast('请输入有效的 http(s) 链接');
          return;
        }
        if (fetching.value) return;
        fetching.value = true;
        try {
          let info = window.GCE.siteCache.getSiteCache(u);
          if (!info || !info.icon) {
            const r = window.GCE.siteCache.fetchSiteInfo(u);
            window.GCE.siteCache.setSiteCache(u, r);
            info = r;
          }
          if (normalizeUrl(form.url) !== u) return;
          if (info.icon) {
            form.icon = info.icon;
            iconSource.value = 'online';
            if (tab.value !== 'local') tab.value = 'online';
          }
          if (manual) window.GCE.feedback.toast(info.icon ? '已获取站点图标' : '未获取到图标，可改用纯色图标或本地上传', { type: info.icon ? 'success' : 'warning' });
        } finally {
          fetching.value = false;
        }
      }
      function onUrlPaste(e) {
        const t = ((e.clipboardData && e.clipboardData.getData('text')) || '').trim();
        if (!t) return;
        e.preventDefault();
        form.url = /^https?:\/\//i.test(t) ? t : 'https://' + t.replace(/^\/+/, '');
      }
      function onUrlBlur() {
        const u = normalizeUrl(form.url);
        if (!u) return;
        if (!form.title.trim() && !titleTouched.value) {
          try {
            form.title = nameFromHost(new URL(u).hostname);
          } catch {}
        }
        fetchInfo(false);
      }
      async function onPickLocal(e) {
        const f = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!f) return;
        try {
          form.icon = await window.GCE.image.prepareIcon(f);
          iconSource.value = 'local';
          iconFileName.value = f.name;
        } catch (err) {
          window.GCE.feedback.toast((err && err.message) || '读取图片失败', { type: 'error' });
        }
      }

      async function save() {
        const u = normalizeUrl(form.url);
        if (!u) {
          window.GCE.feedback.toast('请输入以 http(s):// 开头的链接');
          return;
        }
        if (saving.value) return;
        saving.value = true;
        const data = {
          url: u,
          title: form.title.trim() || new URL(u).hostname,
          icon: tab.value === 'solid' ? '' : form.icon,
          color: tab.value === 'solid' ? form.color : '',
          groupId: form.groupId,
        };
        try {
          if (form.id) await store.updateBookmark(form.id, data);
          else await store.addBookmark(data);
          refresh();
          emit('saved');
        } catch (err) {
          window.GCE.feedback.notifyError(err);
        } finally {
          saving.value = false;
        }
      }

      return {
        form, tab, iconSource, fetching, saving, iconFileName, urlInput, fileInput,
        PRESET_COLORS, groupsSorted, selectedGroupId, onGroupKey, previewLetter,
        fetchInfo, onUrlPaste, onUrlBlur, onPickLocal, save,
      };
    },
    template: `
      <div class="add-mask" @click="$emit('close')"></div>
      <div class="add-panel" role="dialog" aria-modal="true" @click.stop>
        <header class="add-hdr">
          <button type="button" class="back" @click="$emit('close')">返回</button>
          <strong>{{ form.id ? '编辑链接' : '添加链接' }}</strong>
          <button type="button" class="done" :disabled="saving" @click="save">完成</button>
        </header>
        <div class="form">
          <label class="field">
            <span>链接</span>
            <div class="row">
              <input ref="urlInput" v-model="form.url" placeholder="https://" class="flex1"
                @paste="onUrlPaste" @blur="onUrlBlur" @keydown.enter.prevent="save" />
              <button type="button" class="btn outline" :disabled="fetching" @click="fetchInfo(true)">
                {{ fetching ? '获取中…' : '获取图标' }}
              </button>
            </div>
          </label>
          <label class="field">
            <span>名称</span>
            <input v-model="form.title" placeholder="站点名称" @keydown.enter.prevent="save" />
          </label>
          <div class="field">
            <span>所属分组</span>
            <div class="group-chips" role="radiogroup" @keydown="onGroupKey">
              <button
                v-for="g in groupsSorted" :key="g.id" type="button" class="group-chip"
                :data-id="g.id" :class="{ on: g.id === selectedGroupId }"
                :tabindex="g.id === selectedGroupId ? 0 : -1"
                @click="form.groupId = g.id"
              >
                <GroupIcon :name="g.icon" class="chip-ico" />
                <span class="chip-name">{{ g.name }}</span>
              </button>
            </div>
          </div>
          <div class="tabs">
            <button type="button" :class="{ on: tab === 'online' }" @click="tab = 'online'">在线图标</button>
            <button type="button" :class="{ on: tab === 'solid' }" @click="tab = 'solid'">纯色图标</button>
            <button type="button" :class="{ on: tab === 'local' }" @click="tab = 'local'">本地上传</button>
          </div>
          <div class="icon-area">
            <template v-if="tab === 'online'">
              <div v-if="form.icon && iconSource === 'online'" class="preview img"><img :src="form.icon" alt="预览" /></div>
              <div v-else class="preview" :style="{ background: 'var(--tile)', color: 'var(--on-accent)' }">{{ previewLetter }}</div>
              <p class="tip">输入链接后会自动获取网站图标；获取失败时显示名称首字母。</p>
            </template>
            <template v-else-if="tab === 'solid'">
              <div class="preview" :style="{ background: form.color }">{{ previewLetter }}</div>
              <div class="palette">
                <button v-for="c in PRESET_COLORS" :key="c" type="button" class="dot" :style="{ background: c }" :title="c" @click="form.color = c"></button>
                <label class="dot custom" title="自定义颜色">
                  <input type="color" :value="form.color" @input="form.color = $event.target.value" />
                </label>
              </div>
            </template>
            <template v-else>
              <div class="row tight">
                <button type="button" class="btn outline" @click="fileInput && fileInput.click()">选择文件</button>
                <input ref="fileInput" type="file" accept="image/*" style="display:none" @change="onPickLocal" />
                <span class="filename">{{ iconFileName || '未选择任何文件' }}</span>
              </div>
              <div v-if="form.icon && iconSource === 'local'" class="preview img">
                <img :src="form.icon" alt="预览" />
              </div>
            </template>
          </div>
        </div>
      </div>
    `,
  };

  const WidgetBar = {
    setup() {
      const w = computed(() => state.settings.widgets);
      const now = ref(new Date());
      let tickTimer = 0;
      function tick() {
        window.clearTimeout(tickTimer);
        now.value = new Date();
        tickTimer = window.setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
      }
      const timeText = computed(() =>
        new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: !w.value.clock24 }).format(now.value)
      );
      const dateFmt = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
      const dateText = computed(() => dateFmt.format(now.value));
      const lunarText = computed(() => window.GCE.lunar.formatLunar(now.value));

      const weather = ref(null);
      const weatherError = ref('');
      let weatherTimer = 0;
      async function loadWeather() {
        window.clearTimeout(weatherTimer);
        const city = w.value.city;
        if (!w.value.weather || !city) return;
        try {
          weather.value = await window.GCE.weather.getWeather(city);
          weatherError.value = '';
        } catch (e) {
          weatherError.value = e && e.message ? e.message : String(e);
        }
        weatherTimer = window.setTimeout(loadWeather, window.GCE.weather.WEATHER_TTL_MS);
      }
      const weatherLine = computed(() => {
        const city = w.value.city;
        if (!city) return '天气：请在 设置 → 小组件 中选择城市';
        if (weather.value) return city.name + ' ' + window.GCE.weather.weatherText(weather.value.code) + ' ' + Math.round(weather.value.temp) + '°C';
        return weatherError.value ? city.name + ' 天气获取失败' : city.name + ' 天气加载中…';
      });

      watch(() => [w.value.weather, w.value.city && w.value.city.lat, w.value.city && w.value.city.lon], () => {
        weather.value = null;
        loadWeather();
      });

      onMounted(() => {
        tick();
        loadWeather();
      });
      onBeforeUnmount(() => {
        window.clearTimeout(tickTimer);
        window.clearTimeout(weatherTimer);
      });

      return { w, timeText, dateText, lunarText, weatherLine };
    },
    template: `
      <div class="widgets">
        <div v-if="w.clock" class="clock">{{ timeText }}</div>
        <div v-if="w.date || w.lunar || w.weather" class="info">
          <div v-if="w.date || (w.lunar && lunarText)" class="line">
            <span v-if="w.date">{{ dateText }}</span>
            <span v-if="w.lunar && lunarText">{{ lunarText }}</span>
          </div>
          <div v-if="w.weather" class="line weather">{{ weatherLine }}</div>
        </div>
      </div>
    `,
  };

  // ============ NotebookPanel：对照 NotebookPanel.vue（多笔记 + 图片附件 + 字号字体 + 拖拽排序） ============
  // 本批未做：面板拖拽/缩放（useDraggablePanel 依赖的手势逻辑较重，留给细节收尾批次）、
  // 图片预览的缩放/平移手势（同理）；面板固定居中显示，图片预览点击放大为简单弹层。

  const FONTS = [
    { key: 'system', label: '系统默认', stack: 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif' },
    { key: 'hei', label: '黑体', stack: '"Microsoft YaHei", "PingFang SC", "Heiti SC", "Noto Sans CJK SC", sans-serif' },
    { key: 'song', label: '宋体', stack: '"SimSun", "Songti SC", "Noto Serif CJK SC", serif' },
    { key: 'kai', label: '楷体', stack: '"KaiTi", "STKaiti", "Kaiti SC", serif' },
    { key: 'mono', label: '等宽', stack: 'ui-monospace, "Cascadia Mono", Consolas, "Courier New", monospace' },
  ];
  const NOTE_FONT_SIZE = { min: 12, max: 28 };

  const NotebookPanel = {
    props: { open: Boolean },
    emits: ['close'],
    setup(props, { emit }) {
      const entries = ref(store.getNotebooks());
      const renamingId = ref('');
      const listEl = ref(null);
      const imgUrls = reactive({});
      const previewUrl = ref('');
      const previewName = ref('');

      const panelEl = ref(null);
      const panel = useDraggablePanel({
        elRef: panelEl,
        resizable: true,
        minSize: { w: 320, h: 240 },
        fallbackSize: { w: 780, h: 560 },
        savePos: (p) => {
          const id = currentId.value;
          if (id) store.setNotebookPanelPos(id, p.left, p.top);
        },
        saveSize: (sz) => store.updateSettings({ notebookPanelSize: { w: Math.round(sz.w), h: Math.round(sz.h) } }),
      });

      function refreshLocal() {
        entries.value = store.getNotebooks();
      }
      store.subscribe(refreshLocal);

      // 对照 useNotebook.ts 的 currentId getter：实时从 settings.notebookCurrentId 派生，不用本地 ref 缓存，
      // 避免点击切换时因本地缓存没同步而“点击没反应”。
      const currentId = computed(() => {
        const id = state.settings.notebookCurrentId;
        return entries.value.some((e) => e.id === id) ? id : (entries.value[0] && entries.value[0].id) || '';
      });

      const current = computed(() => entries.value.find((e) => e.id === currentId.value) || null);
      const currentImages = computed(() => (current.value ? current.value.images : []));
      const fontSize = computed(() => state.settings.notebookFontSize);
      const taStyle = computed(() => ({
        fontSize: fontSize.value + 'px',
        fontFamily: (FONTS.find((f) => f.key === state.settings.notebookFontFamily) || FONTS[0]).stack,
      }));

      function changeFontSize(delta) {
        const next = Math.min(NOTE_FONT_SIZE.max, Math.max(NOTE_FONT_SIZE.min, fontSize.value + delta));
        if (next !== fontSize.value) store.updateSettings({ notebookFontSize: next }).then(refresh);
      }
      function setFont(key) {
        store.updateSettings({ notebookFontFamily: key }).then(refresh);
      }

      async function addEntry() {
        await store.addNotebookEntry();
        refreshLocal();
      }
      async function selectEntry(id) {
        await store.setCurrentNotebook(id);
        refreshLocal();
      }
      async function removeEntry(id) {
        const entry = entries.value.find((e) => e.id === id);
        if (!entry) return;
        const ok = await window.GCE.feedback.confirm({ title: '删除笔记', message: '确定要删除「' + entry.name + '」吗？此操作不可撤销。', confirmText: '删除', variant: 'danger' });
        if (!ok) return;
        const removed = await store.removeNotebookEntry(id);
        for (const img of (removed && removed.images) || []) {
          window.GCE.imageAttachmentRepo.deleteNotebookImage(img.id).catch(() => {});
        }
        refreshLocal();
      }
      function startRename(id) {
        renamingId.value = id;
        nextTick(() => {
          const input = document.querySelector('.nb-rename-input');
          if (input) {
            input.focus();
            input.select();
          }
        });
      }
      async function finishRename(id, e) {
        if (renamingId.value !== id) return;
        renamingId.value = '';
        const val = e.target.value.trim();
        const entry = entries.value.find((x) => x.id === id);
        if (val && entry && val !== entry.name) {
          await store.renameNotebookEntry(id, val);
          refreshLocal();
        }
      }
      function cancelRename() {
        renamingId.value = '';
      }

      let contentDebounce = 0;
      function onInput(e) {
        const id = currentId.value;
        const val = e.target.value;
        const idx = entries.value.findIndex((x) => x.id === id);
        if (idx >= 0) entries.value[idx].content = val; // 本地立即可见，不等防抖
        window.clearTimeout(contentDebounce);
        contentDebounce = window.setTimeout(() => {
          store.setNotebookContent(id, val);
        }, 400);
      }

      async function syncImages() {
        const ids = new Set(currentImages.value.map((x) => x.id));
        for (const k of Object.keys(imgUrls)) {
          if (!ids.has(k)) {
            URL.revokeObjectURL(imgUrls[k]);
            delete imgUrls[k];
          }
        }
        for (const id of ids) {
          if (imgUrls[id]) continue;
          try {
            const blob = await window.GCE.imageAttachmentRepo.getNotebookImageBlob(id);
            if (blob && !imgUrls[id]) imgUrls[id] = URL.createObjectURL(blob);
          } catch {}
        }
      }
      watch(() => currentImages.value.map((x) => x.id).join(','), syncImages);

      async function addImagesFromBlobs(blobs) {
        const entry = current.value;
        if (!entry || !blobs.length) return;
        let slots = store.NOTEBOOK_IMAGE_MAX_COUNT - entry.images.length;
        if (slots <= 0) {
          window.GCE.feedback.toast('图片数量已达上限（' + store.NOTEBOOK_IMAGE_MAX_COUNT + '）');
          return;
        }
        let total = entry.images.reduce((sum, it) => sum + (it.size || 0), 0);
        const metas = [];
        for (const { blob, name } of blobs) {
          if (slots <= 0) break;
          if (!(blob instanceof Blob) || !/^image\//i.test(blob.type)) continue;
          if (blob.size > store.NOTEBOOK_IMAGE_MAX_BYTES) {
            window.GCE.feedback.toast('单张图片过大（>' + Math.round(store.NOTEBOOK_IMAGE_MAX_BYTES / 1024) + 'KB）');
            continue;
          }
          if (total + blob.size > store.NOTEBOOK_IMAGE_MAX_TOTAL_BYTES) {
            window.GCE.feedback.toast('图片总大小超限（>' + Math.round(store.NOTEBOOK_IMAGE_MAX_TOTAL_BYTES / 1024 / 1024) + 'MB）');
            break;
          }
          const img = { id: uid('img-'), size: blob.size, mime: blob.type, createdAt: Date.now() };
          if (name) img.name = name;
          try {
            await window.GCE.imageAttachmentRepo.putNotebookImage({ id: img.id, blob, name, size: blob.size, type: blob.type, createdAt: img.createdAt });
          } catch {
            continue;
          }
          metas.push(img);
          total += blob.size;
          slots -= 1;
        }
        if (!metas.length) return;
        await store.addNotebookImages(entry.id, metas);
        refreshLocal();
      }

      async function onPaste(e) {
        const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
        const blobs = items
          .filter((it) => it.type.toLowerCase().indexOf('image/') === 0)
          .map((it) => it.getAsFile())
          .filter(Boolean)
          .map((f) => ({ blob: f, name: f.name }));
        if (!blobs.length) return;
        e.preventDefault();
        await addImagesFromBlobs(blobs);
      }
      async function onDrop(e) {
        const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        const blobs = files.filter((f) => f.type.toLowerCase().indexOf('image/') === 0).map((f) => ({ blob: f, name: f.name }));
        if (blobs.length) await addImagesFromBlobs(blobs);
      }
      async function removeImg(id) {
        const ok = await window.GCE.feedback.confirm({ title: '删除图片', message: '确定要删除这张图片吗？此操作不可撤销。', confirmText: '删除', variant: 'danger' });
        if (!ok) return;
        const entry = current.value;
        if (!entry) return;
        await store.removeNotebookImage(entry.id, id);
        window.GCE.imageAttachmentRepo.deleteNotebookImage(id).catch(() => {});
        refreshLocal();
      }
      function openPreview(id, name) {
        if (imgUrls[id]) {
          previewUrl.value = imgUrls[id];
          previewName.value = name || '';
        }
      }
      function closePreview() {
        previewUrl.value = '';
        previewName.value = '';
      }

      // 列表排序：对照 NotebookPanel.vue 用 SortableJS，手柄为 .nb-item-drag
      let sortable = null;
      function initSortable() {
        if (!listEl.value || sortable) return;
        sortable = Sortable.create(listEl.value, {
          animation: 120,
          ghostClass: 'nb-item-ghost',
          handle: '.nb-item-drag',
          onUpdate(evt) {
            const from = evt.oldIndex;
            const to = evt.newIndex;
            revertSortableMove(evt);
            if (from === undefined || to === undefined) return;
            const ids = entries.value.map((e) => e.id);
            const moved = ids.splice(from, 1)[0];
            ids.splice(to, 0, moved);
            store.reorderNotebooks(ids).then(refreshLocal);
          },
        });
      }
      function destroySortable() {
        if (sortable) sortable.destroy();
        sortable = null;
      }

      watch(
        () => props.open,
        async (v) => {
          if (v) {
            refreshLocal();
            syncImages();
            const cur = entries.value.find((e) => e.id === currentId.value);
            panel.restoreFromStore(cur && cur.panelPos, state.settings.notebookPanelSize);
            await nextTick();
            initSortable();
          } else {
            closePreview();
            destroySortable();
          }
        }
      );
      onBeforeUnmount(destroySortable);

      async function close() {
        emit('close');
      }

      return {
        entries,
        currentId,
        current,
        currentImages,
        renamingId,
        imgUrls,
        previewUrl,
        previewName,
        fontSize,
        taStyle,
        FONTS,
        NOTE_FONT_SIZE,
        changeFontSize,
        setFont,
        addEntry,
        selectEntry,
        removeEntry,
        startRename,
        finishRename,
        cancelRename,
        onInput,
        onPaste,
        onDrop,
        removeImg,
        openPreview,
        closePreview,
        listEl,
        close,
        settingsFontFamily: computed(() => state.settings.notebookFontFamily),
        panelEl,
        panelStyle: computed(() => {
          const s = Object.assign({}, panel.positionStyle.value);
          // 调整过尺寸后保留一道视口上限，避免大屏调好的尺寸在小屏上溢出
          if (panel.size.value) s.maxHeight = 'min(' + panel.size.value.h + 'px, calc(100vh - 32px))';
          return s;
        }),
        onPanelDragStart: panel.onDragStart,
        onPanelResizeStart: panel.onResizeStart,
      };
    },
    template: `
      <teleport to="body">
        <div v-if="open" class="nb-mask gce-panel-mask" @click="close"></div>
        <section v-if="open" ref="panelEl" class="nb-panel gce-panel" :style="panelStyle" @click.stop>
          <header class="nb-hdr gce-panel-hdr gce-drag-handle" @pointerdown="onPanelDragStart">
            <div class="hdr-left">
              <div class="ttl gce-panel-title">记事本</div>
            </div>
            <button class="gce-panel-close" type="button" @click="close">×</button>
          </header>
          <div class="nb-body">
            <aside class="nb-sidebar">
              <button class="nb-add-btn" type="button" @click="addEntry">+ 新建</button>
              <div ref="listEl" class="nb-list">
                <div
                  v-for="entry in entries" :key="entry.id" class="nb-item" :class="{ active: entry.id === currentId }"
                  @click="selectEntry(entry.id)" @dblclick="startRename(entry.id)"
                >
                  <span class="nb-item-drag" title="拖拽排序">⠿</span>
                  <div class="nb-item-body">
                    <input
                      v-if="renamingId === entry.id" class="nb-rename-input" :value="entry.name" maxlength="40"
                      @click.stop @blur="finishRename(entry.id, $event)" @keydown.enter="finishRename(entry.id, $event)" @keydown.escape="cancelRename"
                    />
                    <div v-else class="nb-item-name">{{ entry.name }}</div>
                  </div>
                  <button class="nb-item-del" type="button" title="删除" @click.stop="removeEntry(entry.id)">×</button>
                </div>
              </div>
            </aside>
            <div class="nb-main">
              <div class="nb-toolbar">
                <button type="button" class="tb-btn" :disabled="fontSize <= NOTE_FONT_SIZE.min" @click="changeFontSize(-1)">A-</button>
                <span class="tb-size">{{ fontSize }}px</span>
                <button type="button" class="tb-btn" :disabled="fontSize >= NOTE_FONT_SIZE.max" @click="changeFontSize(1)">A+</button>
                <select class="tb-font" :value="settingsFontFamily" @change="setFont($event.target.value)">
                  <option v-for="f in FONTS" :key="f.key" :value="f.key">{{ f.label }}</option>
                </select>
              </div>
              <textarea
                class="nb-ta" :style="taStyle" :value="current ? current.content : ''"
                :placeholder="current ? '随手记点东西…（自动保存）' : '请先创建一条笔记'" :disabled="!current"
                @input="onInput" @paste="onPaste" @drop.prevent="onDrop" @dragover.prevent
              ></textarea>
              <div v-if="currentImages.length" class="att">
                <div class="att-hdr">
                  <div class="att-ttl">附件</div>
                  <div class="att-tip">支持粘贴/拖拽图片</div>
                </div>
                <div class="att-list">
                  <div v-for="img in currentImages" :key="img.id" class="att-item" @click="openPreview(img.id, img.name)">
                    <img class="att-img" :src="imgUrls[img.id] || ''" :alt="img.name || '图片'" />
                    <button type="button" class="att-del" @click.stop="removeImg(img.id)">×</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <footer class="nb-ftr">
            <div class="hint">自动保存 · 支持粘贴 / 拖入图片</div>
            <button class="btn" type="button" @click="close">完成</button>
          </footer>
          <div class="nb-resize" @pointerdown="onPanelResizeStart"></div>
        </section>
        <div v-if="previewUrl" class="pv" @click="closePreview">
          <div class="pv-inner" @click.stop>
            <div class="pv-top">
              <div class="pv-title">{{ previewName || '图片' }}</div>
              <button class="pv-x" type="button" @click="closePreview">×</button>
            </div>
            <div class="pv-body">
              <img class="pv-img" :src="previewUrl" :alt="previewName || '图片'" />
            </div>
          </div>
        </div>
      </teleport>
    `,
  };

  // ============ SharedItemsPanel：对照 SharedItemsPanel.vue ============
  // 面板本身（展示/删除/清空）完整实现；数据来源限制见 store.js 的收纳箱注释。

  const SharedItemsPanel = {
    props: { open: Boolean },
    emits: ['close'],
    setup(props, { emit }) {
      const items = ref(store.getSharedItems());
      function refreshLocal() {
        items.value = store.getSharedItems();
      }

      const panelEl = ref(null);
      const panel = useDraggablePanel({
        elRef: panelEl,
        fallbackSize: { w: 780, h: 560 },
        savePos: (p) => store.updateSettings({ sharedItemsPanelPos: p }),
      });
      watch(() => props.open, (v) => {
        if (v) panel.restoreFromStore(state.settings.sharedItemsPanelPos, undefined);
      }, { immediate: true });

      store.subscribe(refreshLocal);
      watch(() => props.open, (v) => {
        if (v) refreshLocal();
      });

      function getTypeLabel(contentType, url) {
        if (contentType === 'text') return '文字';
        if (contentType === 'wechat') return '公众号';
        return window.GCE.model.categorizeUrl(url);
      }
      function formatTime(ts) {
        const d = new Date(ts);
        const pad = (n) => String(n).padStart(2, '0');
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      }
      function openItem(item) {
        if (item.contentType === 'text' || !/^https?:\/\//i.test(item.url)) return;
        window.open(item.url, '_blank', 'noopener');
      }
      async function removeItem(id) {
        await store.removeSharedItem(id);
        refreshLocal();
      }
      async function clearAll() {
        const ok = await window.GCE.feedback.confirm({ title: '清空收纳箱', message: '确定要清空全部 ' + items.value.length + ' 条记录吗？此操作不可撤销。', confirmText: '清空', variant: 'danger' });
        if (!ok) return;
        await store.clearSharedItems();
        refreshLocal();
      }
      function onThumbError(e) {
        e.target.style.display = 'none';
      }

      return { items, getTypeLabel, formatTime, openItem, removeItem, clearAll, onThumbError, close: () => emit('close'), panelEl, panelStyle: panel.positionStyle, onPanelDragStart: panel.onDragStart };
    },
    template: `
      <teleport to="body">
        <div v-if="open" class="si-mask gce-panel-mask" @click="close"></div>
        <section v-if="open" ref="panelEl" class="si-panel gce-panel" :style="panelStyle" @click.stop>
          <header class="si-hdr gce-panel-hdr gce-drag-handle" @pointerdown="onPanelDragStart">
            <div class="hdr-left">
              <div class="ttl gce-panel-title">收纳箱</div>
              <span class="count gce-panel-sub">{{ items.length }} 条</span>
            </div>
            <div class="hdr-right gce-panel-actions">
              <button v-if="items.length > 0" class="clear-btn gce-btn gce-btn--sm gce-btn--ghost" type="button" @click="clearAll">清空</button>
              <button class="gce-panel-close" type="button" @click="close">×</button>
            </div>
          </header>
          <div class="si-body">
            <div v-if="items.length === 0" class="empty">
              <div class="empty-icon">
                <svg viewBox="0 0 24 24" width="64" height="64" aria-hidden="true">
                  <path fill="currentColor" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 16H5V5h14v14Z" opacity="0.3"/>
                  <path fill="currentColor" d="M9 7h6v2H9V7Zm0 4h6v2H9v-2Zm0 4h4v2H9v-2Z" opacity="0.3"/>
                </svg>
              </div>
              <div class="empty-text">还没有收纳内容</div>
              <div class="empty-tip">可以通过"设置 → 数据 → 导入备份"导入带收纳箱数据的备份文件</div>
            </div>
            <div v-else class="si-grid">
              <div v-for="item in items" :key="item.id" class="si-card" @click="openItem(item)">
                <img v-if="item.thumbnail" :src="item.thumbnail" class="si-thumb" alt="" @error="onThumbError" />
                <div class="si-content">
                  <div class="si-top">
                    <span class="si-type" :class="item.contentType">{{ getTypeLabel(item.contentType, item.url) }}</span>
                    <span class="si-time">{{ formatTime(item.createdAt) }}</span>
                  </div>
                  <div v-if="item.title" class="si-title">{{ item.title }}</div>
                  <div class="si-url">{{ item.url }}</div>
                </div>
                <button class="si-del" type="button" @click.stop="removeItem(item.id)">×</button>
              </div>
            </div>
          </div>
        </section>
      </teleport>
    `,
  };

  // ============ 根组件：对照 App.vue 的整体骨架 ============

  const Root = {
    components: { SearchBar, BookmarkGrid, GroupSidebar, DockBar, SettingsDrawer, BookmarkModal, WidgetBar, NotebookPanel, SharedItemsPanel },
    setup() {
      // ============ 主题切换悬浮按钮：对照 App.vue 的 cycleTheme 还原 ============
      const SCHEME_ORDER = ['dark', 'light', 'system'];
      const SCHEME_LABEL = { dark: '深色', light: '浅色', system: '跟随系统' };
      const scheme = computed(() => state.settings.colorScheme);
      const nextScheme = computed(() => SCHEME_ORDER[(SCHEME_ORDER.indexOf(scheme.value) + 1) % SCHEME_ORDER.length]);
      const themeTitle = computed(() => '主题：' + SCHEME_LABEL[scheme.value] + '（点击切换为' + SCHEME_LABEL[nextScheme.value] + '）');
      function cycleTheme() {
        const next = nextScheme.value;
        store.updateSettings({ colorScheme: next });
        window.GCE.feedback.toast('主题：' + SCHEME_LABEL[next]);
      }

      const activeGroupId = ref('');
      function syncActiveGroup() {
        if (!state.groups.some((g) => g.id === activeGroupId.value)) {
          activeGroupId.value = (state.groups[0] && state.groups[0].id) || '';
        }
      }
      syncActiveGroup();
      watch(() => state.groups.map((g) => g.id).join(','), syncActiveGroup);

      const currentBookmarks = computed(() => state.bookmarks.filter((b) => b.groupId === activeGroupId.value));
      const mobileGroupOpen = ref(false);

      // ============ 鼠标滚轮 / 触控板切换分组：完整对照 App.vue 的 onWheelSwitch 还原 ============
      const activeGroupName = computed(() => {
        const g = state.groups.find((x) => x.id === activeGroupId.value);
        return g ? g.name : '分组';
      });
      const switchDir = ref('next');
      const hintText = ref('');
      const hintVisible = ref(false);
      let hintTimer = 0;

      watch(activeGroupId, (to, from) => {
        const list = window.GCE.model.sortGroups(state.groups);
        const a = list.findIndex((g) => g.id === from);
        const b = list.findIndex((g) => g.id === to);
        switchDir.value = a >= 0 && b < a ? 'prev' : 'next';
        if (!from) return; // 启动时选中第一个分组，不提示
        hintText.value = activeGroupName.value;
        hintVisible.value = true;
        window.clearTimeout(hintTimer);
        hintTimer = window.setTimeout(() => (hintVisible.value = false), 900);
      });

      function switchGroupBy(dir) {
        const list = window.GCE.model.sortGroups(state.groups);
        const next = list[list.findIndex((g) => g.id === activeGroupId.value) + dir];
        if (!next) return;
        activeGroupId.value = next.id;
        document.documentElement.scrollTop = 0;
      }

      const WHEEL_IDLE_MS = 140;
      const NOTCH_GAP_MS = 260;
      const TRACKPAD_THRESHOLD = 60;
      const wheel = { kind: '', acc: 0, locked: false, scrolled: false, idle: 0, lastSwitchAt: 0 };

      function onWheelSwitch(e) {
        if (Math.abs(e.deltaY) < Math.abs(e.deltaX) || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
        const el = document.documentElement;
        const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
        if (!dy) return;

        window.clearTimeout(wheel.idle);
        wheel.idle = window.setTimeout(() => Object.assign(wheel, { kind: '', acc: 0, locked: false, scrolled: false }), WHEEL_IDLE_MS);
        if (!wheel.kind) {
          wheel.kind = e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY)) ? 'notch' : 'trackpad';
        }

        const scrollable = el.scrollHeight > el.clientHeight + 2;
        const atEdge = !scrollable || (dy > 0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 1 : el.scrollTop <= 1);
        if (!atEdge) {
          wheel.scrolled = true;
          return;
        }
        if (wheel.scrolled || wheel.locked) return;

        if (wheel.kind === 'notch') {
          const now = performance.now();
          if (now - wheel.lastSwitchAt < NOTCH_GAP_MS) return;
          wheel.lastSwitchAt = now;
          switchGroupBy(Math.sign(dy));
          return;
        }
        wheel.acc += dy;
        if (Math.abs(wheel.acc) < TRACKPAD_THRESHOLD) return;
        wheel.locked = true;
        switchGroupBy(Math.sign(wheel.acc));
      }

      const settingsOpen = ref(false);
      const modal = ref(null); // { bookmark } | null

      function openAdd() {
        modal.value = { bookmark: null };
      }
      function openEdit(b) {
        modal.value = { bookmark: b };
      }
      function closeModal() {
        modal.value = null;
      }

      // 跨组件拖拽状态已改用共享的 dragging ref（见文件顶部），不再需要在根组件挂监听

      const background = ref(store.getBackground());
      store.subscribe(() => {
        background.value = store.getBackground();
      });
      const bgStyle = computed(() => {
        const s = state.settings;
        if (!background.value) return { display: 'none' };
        const ov = s.backgroundOverlay || 0;
        const size = s.backgroundSize || 'cover';
        return {
          backgroundImage: 'linear-gradient(rgba(0,0,0,' + ov + '),rgba(0,0,0,' + ov + ')), url("' + background.value + '")',
          backgroundPosition: s.backgroundPosition || 'center',
          backgroundSize: size === 'tile' ? 'auto' : size,
          backgroundRepeat: size === 'tile' ? 'repeat' : 'no-repeat',
          filter: 'blur(' + (s.backgroundBlur || 0) + 'px)',
        };
      });

      return {
        activeGroupId,
        currentBookmarks,
        mobileGroupOpen,
        activeGroupName,
        scheme,
        themeTitle,
        cycleTheme,
        groupsSorted: computed(() => window.GCE.model.sortGroups(state.groups)),
        settingsOpen,
        notebookOpen: ref(false),
        sharedItemsOpen: ref(false),
        modal,
        openAdd,
        openEdit,
        closeModal,
        settings: computed(() => state.settings),
        bgStyle,
        widgetsOn: computed(() => {
          const w = state.settings.widgets;
          return w.clock || w.date || w.lunar || w.weather;
        }),
        switchDir,
        hintText,
        hintVisible,
        onWheelSwitch,
      };
    },
    template: `
      <div class="bg" :style="bgStyle"></div>
      <div class="wrap" @wheel.passive="onWheelSwitch">
        <div class="search-row" :class="{ 'with-widgets': widgetsOn }">
          <WidgetBar v-if="widgetsOn" />
          <SearchBar />
          <button type="button" class="mobile-group-btn" @click="mobileGroupOpen = !mobileGroupOpen">
            <span class="mg-label">{{ activeGroupName }}</span>
            <svg class="mg-arrow" :class="{ flip: mobileGroupOpen }" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" />
            </svg>
          </button>
          <div v-if="mobileGroupOpen" class="mobile-group-mask" @click="mobileGroupOpen = false"></div>
          <div v-if="mobileGroupOpen" class="mobile-group-list" @click.stop>
            <button
              v-for="g in groupsSorted" :key="g.id" type="button" class="mg-item"
              :class="{ on: g.id === activeGroupId }"
              @click="activeGroupId = g.id; mobileGroupOpen = false"
            >{{ g.name }}</button>
          </div>
        </div>
        <div class="grid-stage">
          <transition :name="'group-' + switchDir" :duration="{ enter: 620, leave: 220 }">
            <div :key="activeGroupId" class="grid-wrap">
              <BookmarkGrid :bookmarks="currentBookmarks" :group-id="activeGroupId" @edit="openEdit" @add="openAdd" />
            </div>
          </transition>
        </div>
        <div class="group-hint" :class="{ show: hintVisible }">{{ hintText }}</div>
        <div class="btns-fixed">
          <button type="button" class="avatar" :title="themeTitle" :aria-label="themeTitle" @click="cycleTheme">
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="scheme === 'dark'" fill="currentColor" d="M20 15.3A8.5 8.5 0 0 1 8.7 4a8.5 8.5 0 1 0 11.3 11.3Z" />
              <g v-else-if="scheme === 'light'" fill="currentColor">
                <circle cx="12" cy="12" r="4.2" />
                <path d="M11 2h2v3h-2zM11 19h2v3h-2zM2 11h3v2H2zM19 11h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zM16.3 17.7l1.4-1.4 2.1 2.1-1.4 1.4zM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1z" />
              </g>
              <path v-else fill="currentColor" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 2v14a7 7 0 0 1 0-14Z" />
            </svg>
          </button>
          <button type="button" class="avatar note" title="记事本" @click="notebookOpen = true">
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v12h10V5H7Z" /><path fill="currentColor" d="M9 8.2h6a.8.8 0 0 1 0 1.6H9a.8.8 0 1 1 0-1.6Zm0 3.3h6a.8.8 0 0 1 0 1.6H9a.8.8 0 0 1 0-1.6Zm0 3.3h3.6a.8.8 0 1 1 0 1.6H9a.8.8 0 0 1 0-1.6Z" /><path fill="currentColor" d="M4.6 7h1.2v2H4.6V7Zm0 4h1.2v2H4.6v-2Zm0 4h1.2v2H4.6v-2Z" /></svg>
          </button>
          <button type="button" class="avatar inbox" title="收纳箱" @click="sharedItemsOpen = true">
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 21h14a1 1 0 0 0 1-1v-9l-5-5H5a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1Zm6-14h3l3 3v8h-6V7Z" /><path fill="currentColor" d="M9 13h6v2H9v-2Z" opacity=".5" /></svg>
          </button>
          <button type="button" class="avatar" title="设置" @click="settingsOpen = true">
            <svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58ZM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2Z" /></svg>
          </button>
        </div>
      </div>
      <GroupSidebar v-model="activeGroupId" />
      <DockBar />
      <SettingsDrawer :open="settingsOpen" @close="settingsOpen = false" />
      <NotebookPanel :open="notebookOpen" @close="notebookOpen = false" />
      <SharedItemsPanel :open="sharedItemsOpen" @close="sharedItemsOpen = false" />
      <BookmarkModal v-if="modal" :bookmark="modal.bookmark" :group-id="activeGroupId" @close="closeModal" @saved="closeModal" />
    `,
  };

  async function main() {
    await store.bootstrap();
    refresh();
    const app = createApp(Root);
    app.mount('#app');
    const scheme = state.settings.colorScheme;
    const resolved = scheme === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : scheme;
    document.documentElement.setAttribute('data-theme', resolved);

    store.subscribe(() => {
      refresh();
      const s = state.settings.colorScheme;
      const r = s === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : s;
      document.documentElement.setAttribute('data-theme', r);
      document.documentElement.style.setProperty('--radius', state.settings.radius + 'px');
    });

    setTimeout(() => {
      void store.ensureEngineIcons();
    }, 1500);
  }

  main().catch((err) => {
    console.error(err);
    document.getElementById('app').innerHTML =
      '<div style="padding:40px;color:#e55;font-family:sans-serif">初始化失败：' + err.message + '</div>';
  });
})();
