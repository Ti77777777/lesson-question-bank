/* KaTeX 可选增强：CDN 可用时把 [data-rich] 里的 $...$ 渲染成公式，
   不可用时保持原始 LaTeX 源码，不阻塞页面、不报错。 */

import { esc } from './dom.js';
import {normaliseMathBody} from './math-notation.js';

const KATEX_VERSION = '0.19.1';
// 同一份文件在多个 CDN 上逐字节一致，加载失败时按顺序回退。
// 2026-10-30 实测：cdn.jsdelivr.net 在本机被连接重置（ECONNRESET），
// 只写这一个源会让公式全部退回 LaTeX 源码。
const KATEX_SOURCES = [
  `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/`,
  `https://fastly.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/`,
  `https://registry.npmmirror.com/katex/${KATEX_VERSION}/files/dist/`,
  `https://unpkg.com/katex@${KATEX_VERSION}/dist/`,
];
// SHA-384 of the official release; all mirrors above serve identical bytes.
const KATEX_INTEGRITY = {
  js: 'sha384-a1WQdjRj162i159OYq041X6I4K8NenkrI09LlPmiHg0YOb7CR+wJOraXwK9abpnE',
  css: 'sha384-WwGtaC6ywCHxA5cstpj/3+xIZvTez8dq2IcBQaXRkenHZ7FVVq1ZROtURwfbtTlG',
};

const SOURCE_TIMEOUT = 5000;
let loader = null;
let renderingFailed = false;

function loadResource(base, tag) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const node = document.createElement(tag);
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      node.onload = node.onerror = null;
      if (!ok) node.remove?.();
      resolve(Boolean(ok));
    };
    node.integrity = KATEX_INTEGRITY[tag === 'script' ? 'js' : 'css'];
    node.crossOrigin = 'anonymous';
    if (tag === 'script') {
      node.src = `${base}katex.min.js`;
      node.async = true;
    } else {
      node.rel = 'stylesheet';
      node.href = `${base}katex.min.css`;
    }
    node.onload = () => finish(tag !== 'script' || Boolean(window.katex));
    node.onerror = () => finish(false);
    timer = setTimeout(() => finish(false), SOURCE_TIMEOUT);
    document.head.appendChild(node);
  });
}

async function loadFromSources(tag) {
  for (const base of KATEX_SOURCES) {
    if (await loadResource(base, tag)) return true;
  }
  return false;
}

async function boot() {
  // Layout callers must wait for both resources, not just the rendering script.
  const [scriptReady, styleReady] = await Promise.all([
    loadFromSources('script'), loadFromSources('link'),
  ]);
  const ok = scriptReady && styleReady;
  renderingFailed = !ok;
  if (!ok) console.warn('[题库] 公式脚本或样式加载失败，暂时显示 LaTeX 源码；恢复网络后重新打开页面可重试。');
  return ok;
}

export function loadKatex() {
  if (!loader) loader = boot().then(ok => {
    // A later page visit can recover after a temporary outage.
    if (!ok) loader = null;
    return ok;
  });
  return loader;
}

function renderTex(tex, display) {
  const source = String(tex ?? '');
  if (!source.trim()) return '';
  try {
    if (renderingFailed) throw new Error('Math resources unavailable');
    return window.katex.renderToString(normaliseMathBody(source.trim()), {
      displayMode: display,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      maxExpand: 1000,
      maxSize: 50,
    });
  } catch {
    const wrapped = display ? `$$${source}$$` : `$${source}$`;
    return `<code class="tex-src">${esc(wrapped)}</code>`;
  }
}

// Consume escaped characters before looking for another opening delimiter.
const MATH_RE = /\\\[((?:\\(?!\])[\s\S]|[^\\])*?)\\\]|\\\(((?:\\(?!\))[\s\S]|[^\\])*?)\\\)|\$\$((?:\\[\s\S]|(?!\$\$)[^\\])*?)\$\$|\$(?!\$)((?:\\[^\n]|[^$\\\n])+?)\$|\\[\s\S]/g;

function segmentToHtml(raw) {
  raw = raw.replace(/\\begin\{center\}\s*/g, '').replace(/\s*\\end\{center\}/g, '')
    .replace(/^[ \t]+/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .replace(/\\blankbox\b/g, '（　）')
    .replace(/\\blankline\b(?:\[[^\]]*\])?(?:\{\})?/g, '________');
  let out = '';
  let last = 0;
  let match;
  MATH_RE.lastIndex = 0;
  while ((match = MATH_RE.exec(raw)) !== null) {
    if (match[1] === undefined && match[2] === undefined &&
        match[3] === undefined && match[4] === undefined) continue;
    out += esc(raw.slice(last, match.index)).replace(/\n/g, '<br>');
    const display = match[1] !== undefined || match[3] !== undefined;
    const tex = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
    out += renderTex(tex, display);
    last = MATH_RE.lastIndex;
  }
  out += esc(raw.slice(last)).replace(/\n/g, '<br>');
  return out;
}

export function figureUrl(path) {
  if (typeof path !== 'string' ||
      !/^assets\/(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+\.(?:png|jpe?g|webp)$/iu.test(path) ||
      path.split('/').some(part => part === '.' || part === '..')) return '';
  return '/files/' + path.split('/').map(encodeURIComponent).join('/');
}

// 导入图片保持在原题干/选项/解析的位置，不把解析图额外塞进学生题面。
export function richToHtml(raw) {
  const source = String(raw ?? '');
  const blockRe = /\\begin\{tabular\}\{([|lcr\s]+)\}([\s\S]*?)\\end\{tabular\}|\\qbankimage\s*(?:\[[^\]]*\]\s*)?\{(assets\/[\p{L}\p{N}_./-]+)\}/gu;
  let result = '';
  let last = 0;
  let match;
  while ((match = blockRe.exec(source)) !== null) {
    result += segmentToHtml(source.slice(last, match.index));
    if (match[1] !== undefined) {
      result += simpleTableToHtml(match[1], match[2]) ?? segmentToHtml(match[0]);
    } else {
      const url = figureUrl(match[3]);
      result += url
        ? `<img src="${url}" alt="题目配图" loading="lazy" style="display:block;max-width:100%;max-height:460px;object-fit:contain;margin:10px auto;">`
        : esc(match[0]);
    }
    last = blockRe.lastIndex;
  }
  return result + segmentToHtml(source.slice(last));
}

// 仅转换普通网格表；跨行、跨列或嵌套表继续展示原文，避免猜错题面。
function simpleTableToHtml(spec, body) {
  if (/\\(?:multi(?:row|column)|begin|end)\b/.test(body)) return null;
  const columns = [...spec].filter(c => /[lcr]/.test(c));
  const rows = [];
  let cells = [], value = '', depth = 0;
  body = body.replace(/\\hline\b/g, '').trim();
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && body[i + 1] !== '\\') {
      value += c;
      if (i + 1 < body.length) value += body[++i];
    } else if (c === '\\' && body[i + 1] === '\\' && depth === 0) {
      cells.push(value.trim()); rows.push(cells); cells = []; value = ''; i++;
    } else if (c === '&' && depth === 0) {
      cells.push(value.trim()); value = '';
    } else {
      if (c === '{') depth++;
      if (c === '}') depth--;
      if (depth < 0) return null;
      value += c;
    }
  }
  if (value.trim() || cells.length) { cells.push(value.trim()); rows.push(cells); }
  if (depth !== 0 || !rows.length || rows.some(row => row.length !== columns.length)) return null;
  const align = { l: 'left', c: 'center', r: 'right' };
  return '<div class="tex-table-wrap"><table class="tex-table"><tbody>' + rows.map(row =>
    '<tr>' + row.map((cell, i) => `<td style="text-align:${align[columns[i]]}">${richToHtml(cell)}</td>`).join('') + '</tr>'
  ).join('') + '</tbody></table></div>';
}

/** 渲染 root 内所有尚未处理的 [data-rich]。可对局部容器重复调用。 */
export function upgradeMath(root = document) {
  if (!root || !root.querySelectorAll) return;
  const nodes = Array.from(root.querySelectorAll('[data-rich]'));
  if (!nodes.length) return;

  loadKatex().then((ok) => {
    nodes.forEach((node) => {
      if (node.dataset.mathReady === '1' && (node.dataset.katexReady === '1' || !ok)) return;
      const raw = node.dataset.mathRaw ?? node.textContent ?? '';
      node.dataset.mathRaw = raw;
      node.dataset.mathReady = '1';
      node.dataset.katexReady = ok ? '1' : '0';
      try {
        node.innerHTML = richToHtml(raw);
      } catch {
        node.textContent = raw;
      }
    });
  });
}

export function katexState() {
  return !renderingFailed && Boolean(window.katex);
}
