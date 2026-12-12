import { bindMenus, importTabs } from './lib/navigation.js';
/* 应用外壳：hash 路由、题库规模计数、全局提示与选题篮。 */

import { api } from './lib/api.js';
import {
  esc, errorCard, loading, $,
} from './lib/dom.js';
import { flash, clearFlash, consumePendingFlash, flashAfterNavigation, openModal, closeModals, textDialog } from './lib/ui.js';
import {
  readBasket, writeBasket, removeFromBasket, updateBasketBadge,
} from './lib/basket.js';
import { upgradeMath } from './lib/math.js';

import inboxPage from './pages/inbox.js';
import searchPage from './pages/search.js';
import questionPage from './pages/question.js';
import questionNewPage from './pages/question-new.js';
import collectionsPage from './pages/collections.js';
import collectionPage from './pages/collection.js';
import layoutPage from './pages/layout.js';
import releasesPage from './pages/releases.js';
import usagePage from './pages/usage.js';
import aiPage from './pages/ai.js';
import sourcesPage from './pages/sources.js';
import settingsPage from './pages/settings.js';

const ROUTES = [
  { pattern: /^\/sources\/?$/, page: sourcesPage, nav: 'search', title: '试卷信息管理' },
  { pattern: /^\/ai\/?$/, page: aiPage, nav: 'import', title: '试卷导入' },
  { pattern: /^\/inbox\/?$/, page: inboxPage, nav: 'import', title: '收题箱' },
  { pattern: /^\/search\/?$/, page: searchPage, nav: 'search', title: '题库检索' },
  { pattern: /^\/question\/new\/?$/, page: questionNewPage, nav: 'import', title: '新建题目' },
  { pattern: /^\/question\/([^/]+)\/?$/, page: questionPage, nav: 'search', title: '题目详情', keys: ['id'] },
  { pattern: /^\/layout\/([^/]+)\/?$/, page: layoutPage, nav: 'collections', title: '讲义排版预览', keys: ['id'] },
  { pattern: /^\/collections\/?$/, page: collectionsPage, nav: 'collections', title: '题单' },
  { pattern: /^\/collection\/([^/]+)\/?$/, page: collectionPage, nav: 'collections', title: '题单编辑', keys: ['id'] },
  { pattern: /^\/releases\/?$/, page: releasesPage, nav: 'releases', title: '讲义归档' },
  { pattern: /^\/usage\/?$/, page: usagePage, nav: 'usage', title: '教学管理' },
  { pattern: /^\/settings\/?$/, page: settingsPage, nav: 'settings', title: '系统信息' },
];

const view = document.getElementById('view');
let renderToken = 0;
let cleanups = [];

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/search';
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const query = {};
  const params = new URLSearchParams(queryPart);
  params.forEach((value, key) => { query[key] = value; });
  return { path, query };
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function setActiveNav(key) {
  document.querySelector('.nav-more')?.classList.toggle('active', ['releases','usage','settings'].includes(key));
  document.querySelectorAll('#main-nav a').forEach((link) => {
    const active = link.dataset.nav === key;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function runCleanups() {
  [...cleanups].reverse().forEach((fn) => {
    try { fn(); } catch { /* 忽略清理异常 */ }
  });
  cleanups = [];
}

async function route() {
  const { path, query } = parseHash();
  const match = ROUTES.map((entry) => ({ entry, result: path.match(entry.pattern) }))
    .find((row) => row.result);

  runCleanups();
  closeModals();
  clearFlash();
  setActiveNav(match ? match.entry.nav : '');
  document.body.dataset.context = path;
  updateBasketBadge();
  document.querySelectorAll('details.nav-more').forEach(menu => menu.open = false);
  document.title = match ? `习题课题库 - ${match.entry.title}` : '习题课题库';

  const token = ++renderToken;
  const pageRoot = document.createElement('div');
  pageRoot.className = 'page';
  pageRoot.innerHTML = '<div class="loading">正在载入…</div>';
  view.replaceChildren(pageRoot);

  const ctx = {
    query,
    params: {},
    current: () => token === renderToken,
    onCleanup: (fn) => { if (typeof fn === 'function') cleanups.push(fn); },
  };

  if (!match) {
    pageRoot.replaceChildren(errorCard(`没有这个页面：${path}`, () => { location.hash = '#/search'; }));
    return;
  }

  (match.entry.keys || []).forEach((key, index) => {
    ctx.params[key] = decode(match.result[index + 1] || '');
  });

  try {
    await match.entry.page(pageRoot, ctx);
    if (token === renderToken) {
      if (match.entry.nav === 'import') pageRoot.querySelector('.page-head')?.insertAdjacentHTML('afterend', importTabs(path));
      upgradeMath(pageRoot);
      consumePendingFlash();
      window.scrollTo(0, 0);
    }
  } catch (err) {
    if (token !== renderToken) return;
    flash(err.message || '页面渲染失败');
    pageRoot.replaceChildren(errorCard(err.message || '页面渲染失败', () => route()));
  }
}

// ---------------------------------------------------------------- 选题篮

async function openBasketModal() {
  const emptyBasket = '<div class="empty"><strong>暂未选题</strong><a class="btn" data-close href="#/search">去题库选题</a></div>';
  const ids = readBasket();
  const modal = openModal({
    title: `选题篮（${ids.length}）`,
    width: 'modal-wide',
    body: ids.length ? loading('正在读取题目…') : emptyBasket,
    footer: `${ids.length ? '<button type="button" class="btn btn-quiet" data-clear disabled>清空</button>' : ''}
      <button type="button" class="btn" data-close>关闭</button>
      ${ids.length ? '<button type="button" class="btn btn-primary" data-build disabled>新建题单</button>' : ''}`,
  });

  let details = [];

  const render = () => {
    const currentIds = readBasket();
    modal.modal.querySelector('.modal-head h2').textContent = `选题篮（${currentIds.length}）`;
    if (!currentIds.length) {
      modal.body.innerHTML = emptyBasket;
      modal.foot.querySelectorAll('[data-build],[data-clear]').forEach(button => { button.hidden = true; });
      return;
    }
    for (const button of modal.foot.querySelectorAll('[data-clear],[data-build]')) button.disabled = false;
    modal.body.innerHTML = `<div class="basket-list">${currentIds.map((id, index) => {
      const detail = details.find((row) => row && row.id === id);
      const q = detail?.question || {};
      const version = detail?.current_version || {};
      return `<div class="basket-row">
        <span class="idx">${String(index + 1).padStart(2, '0')}</span>
        <div class="main">
          <a class="mono" href="#/question/${esc(id)}" style="font-size:var(--font-14);">${esc(id)}</a>
          <span class="name"> ${esc(q.short_name || '')}</span>
          <div class="stem" data-rich>${esc(version.stem || q.stem_preview || '（题目详情暂不可用）')}</div>
        </div>
        <button type="button" class="rm" data-remove="${esc(id)}">移除</button>
      </div>`;
    }).join('')}</div>`;
    upgradeMath(modal.body);
  };

  if (ids.length) {
    details = await Promise.all(ids.map(async (id) => {
      try {
        const data = await api(`/api/questions/${encodeURIComponent(id)}`);
        return { id, ...data };
      } catch {
        return { id, question: {}, current_version: {} };
      }
    }));
    render();
  }

  modal.body.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove]');
    if (!btn) return;
    removeFromBasket(btn.dataset.remove);
    render();
  });

  const clearBtn = modal.foot.querySelector('[data-clear]');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      writeBasket([]);
      render();
    });
  }

  const buildBtn = modal.foot.querySelector('[data-build]');
  if (buildBtn) {
    buildBtn.addEventListener('click', async () => {
      const currentIds = readBasket();
      if (!currentIds.length) return;
      const title = await textDialog({
        title: '新建题单',
        label: '题单名称',
        value: `选题篮 ${new Date().toLocaleDateString('zh-CN')}`,
        placeholder: '如 单调性练习候选题',
        confirmText: '创建',
        hint: `按当前顺序加入 ${currentIds.length} 道题，默认为例题。`,
      });
      if (title === null) return;

      buildBtn.disabled = true;
      buildBtn.textContent = '创建中…';
      try {
        const created = await api('/api/collections', {
          method: 'POST',
          body: {
            title,
            purpose: 'handout',
            duration_min: 90,
            note: '来自选题篮',
          },
        });
        const collectionId = created?.collection?.id || created?.id;
        if (!collectionId) throw new Error('题单已建立，但后端没有返回题单编号。');

        let failed = 0;
        for (const id of currentIds) {
          try {
            await api(`/api/collections/${encodeURIComponent(collectionId)}/items`, {
              method: 'POST',
              body: { question_id: id, role: 'example', section_id: null },
            });
          } catch {
            failed += 1;
          }
        }
        modal.close();
        writeBasket([]);
        if (failed) {
          flashAfterNavigation(`题单 ${collectionId} 已建立，其中 ${failed} 道题加入失败，请到题单编辑页补齐。`, 'error');
        } else {
          flashAfterNavigation(`已建立题单 ${collectionId}，包含 ${currentIds.length} 道题。`, 'ok');
        }
        document.dispatchEvent(new Event('meta:refresh'));
        location.hash = `#/collection/${encodeURIComponent(collectionId)}`;
      } catch (err) {
        flash(err.message);
        buildBtn.disabled = false;
        buildBtn.textContent = '新建题单';
      }
    });
  }
}

// ---------------------------------------------------------------- 初始化

function init() {
  updateBasketBadge();
  document.addEventListener('basket:change', () => updateBasketBadge());
  bindMenus();
  document.addEventListener('basket:open', openBasketModal);

  const basketBtn = document.getElementById('basket-btn');
  if (basketBtn) basketBtn.addEventListener('click', openBasketModal);

  window.addEventListener('hashchange', route);
  route();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
