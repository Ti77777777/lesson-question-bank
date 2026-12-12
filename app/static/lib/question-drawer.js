import {api, pdfUrl} from './api.js';
import {esc} from './dom.js';
import {openModal} from './ui.js';
import {richToHtml, loadKatex, katexState} from './math.js';
import {readBasket, toggleBasket} from './basket.js';
import {openCorrections} from './corrections.js';
import {QTYPES} from './constants.js';

export function drawerContent(detail) {
  const q = detail.current_version;
  const rich = text => `<div class="drawer-text">${richToHtml(text)}</div>`;
  const subquestions = q.subquestions || [];
  const solutions = q.solutions || [];
  const answer = q.answer || (q.answer_keys || []).join('、');
  const analysis = q.analysis && !solutions.some(s => (s.steps || '').trim() === q.analysis.trim());
  const tags = (q.tags || []).map(t => esc(t.name)).join('、');
  const sources = (detail.occurrences || []).map(o => {
    const page = o.pdf_page ? `，PDF 第 ${Number(o.pdf_page)} 页` : '';
    const link = o.file ? ` <a target="_blank" rel="noopener" href="${esc(pdfUrl(o.file, o.pdf_page))}">查看原卷</a>` : '';
    return `<div>${esc(o.source_name || '待确认')}${o.qno ? `，第${esc(o.qno)}题` : ''}${page}${link}</div>`;
  }).join('');
  const subitem = (s, text) => `<div class="drawer-part"><span>（${esc(s.key)}）</span>${rich(text)}</div>`;
  return `<div class="drawer-meta">
      ${detail.question?.id ? `<span class="mono">${esc(detail.question.id)}</span>` : ''}
      <span>${esc(QTYPES[q.qtype] || q.qtype)}</span>
      <span class="${detail.eligibility?.usable ? 'drawer-pass' : 'drawer-pending'}">${detail.eligibility?.usable ? '审校通过' : '待核对'}</span>
    </div>
    <section class="drawer-problem" aria-label="题面">
      ${rich(q.stem)}
      ${(q.options || []).map(o => `<div class="drawer-part"><b>${esc(o.key)}.</b>${rich(o.text)}</div>`).join('')}
      ${subquestions.map(s => subitem(s, s.text)).join('')}
    </section>
    <details class="drawer-answer">
      <summary>查看答案与解析</summary>
      ${answer ? rich(answer) : ''}
      ${subquestions.filter(s => s.answer).map(s => subitem(s, s.answer)).join('')}
      ${solutions.map(s => `<h3>${esc(s.label || '解析')}</h3>
        ${s.approach ? rich(s.approach) : ''}${rich(s.steps)}
        ${s.conditions ? rich('条件：' + s.conditions) : ''}`).join('')}
      ${analysis ? `<h3>分析</h3>${rich(q.analysis)}` : ''}
      ${!answer && !subquestions.some(s => s.answer) && !solutions.length && !analysis ? '暂无答案与解析' : ''}
    </details>
    ${tags || sources ? `<dl class="drawer-info">
      ${tags ? `<dt>标签</dt><dd>${tags}</dd>` : ''}
      ${sources ? `<dt>来源</dt><dd>${sources}</dd>` : ''}
    </dl>` : ''}`;
}

export function openQuestionDrawer({id, ids, onCorrection, onClosed = () => {}}) {
  let current = id, detail = null, ticket = 0, closed = false, correction = null;
  const modal = openModal({
    title: '题目预览', width: 'modal-question-drawer', body: '正在读取…',
    footer: `<a class="btn" data-full>完整编辑页</a>
      <button class="btn" data-drawer-correct>纠错</button>
      <button class="btn btn-primary" data-drawer-basket>加入选题篮</button>`,
    onClose: () => {
      closed = true;
      ticket++;
      correction?.close();
      document.removeEventListener('basket:change', syncBasket);
      onClosed();
    },
  });
  modal.mask.classList.add('drawer-mask');
  const $ = selector => modal.modal.querySelector(selector);
  const title = $('.modal-head h2');
  title.setAttribute('aria-live', 'polite');
  title.insertAdjacentHTML('afterend', `<div class="drawer-nav">
    <button class="btn" data-prev>上一题</button>
    <span data-position></span>
    <button class="btn" data-next>下一题</button>
  </div>`);
  function syncBasket() {
    if (!closed) $('[data-drawer-basket]').textContent = readBasket().includes(current) ? '移出选题篮' : '加入选题篮';
  }
  function paint(expanded = false) {
    modal.body.innerHTML = drawerContent(detail);
    if (expanded) $('.drawer-answer').open = true;
  }
  async function load(qid) {
    current = qid;
    detail = null;
    const run = ++ticket;
    const index = ids.indexOf(current);
    $('[data-prev]').disabled = index <= 0;
    $('[data-next]').disabled = index < 0 || index >= ids.length - 1;
    $('[data-position]').textContent = `${index + 1} / ${ids.length}`;
    $('[data-full]').removeAttribute('href');
    $('[data-drawer-correct]').disabled = true;
    $('[data-drawer-basket]').disabled = true;
    syncBasket();
    // 翻题期间保留上题的占位，避免短暂收缩到一行再撑开。
    modal.body.setAttribute('aria-busy', 'true');
    modal.body.inert = true;
    if (!$('.drawer-problem')) modal.body.textContent = '正在读取题目…';
    const slow = setTimeout(() => {
      if (closed || ticket !== run) return;
      title.textContent = `正在读取 ${current}…`;
      modal.body.classList.add('drawer-waiting');
    }, 200);
    try {
      const data = await api(`/api/questions/${encodeURIComponent(current)}`);
      if (closed || ticket !== run) return;
      detail = data;
      title.textContent = data.question?.short_name || '题目预览';
      title.title = title.textContent;
      paint();
      modal.body.scrollTop = 0;
      $('[data-drawer-correct]').disabled = false;
      $('[data-drawer-basket]').disabled = false;
      if (!katexState()) loadKatex().then(ok => {
        if (ok && !closed && ticket === run) paint($('.drawer-answer')?.open);
      });
    } catch (e) {
      if (closed || ticket !== run) return;
      title.textContent = title.title = current;
      modal.body.innerHTML = `<p class="modal-error">${esc(e.message)}</p><button class="btn" data-retry>重新读取</button>`;
      $('[data-retry]').onclick = () => load(current);
    } finally {
      clearTimeout(slow);
      if (!closed && ticket === run) {
        modal.body.classList.remove('drawer-waiting');
        $('[data-full]').href = `#/question/${encodeURIComponent(current)}`;
        modal.body.inert = false;
        modal.body.removeAttribute('aria-busy');
      }
    }
  }
  $('[data-prev]').onclick = () => load(ids[ids.indexOf(current) - 1]);
  $('[data-next]').onclick = () => load(ids[ids.indexOf(current) + 1]);
  $('[data-drawer-basket]').onclick = () => toggleBasket(current);
  $('[data-drawer-correct]').onclick = () => {
    if (!detail) return;
    const qid = current;
    correction = openCorrections({questionId: qid, versionId: detail.current_version.id, onChanged: counts => onCorrection?.(qid, counts)});
  };
  document.addEventListener('basket:change', syncBasket);
  load(id);
  return modal;
}
