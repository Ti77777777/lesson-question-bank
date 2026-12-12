import test from 'node:test';
import mountImport from '../app/static/pages/ai.js';
import {questionPreview, renderTimeSummary} from '../app/static/pages/collection.js';
import assert from 'node:assert/strict';
import {bindPanels, bindMenus, importTabs} from '../app/static/lib/navigation.js';
import {revealField} from '../app/static/lib/field-folds.js';

test('secondary panels retain the same form nodes and values across switches', () => {
  const fields = {name:'同名教师 T02',note:'未提交备注'};
  const panels = ['records','roster','plans','recent'].map(id=>({dataset:{panel:id},hidden:false,fields}));
  const buttons = panels.map(p=>({dataset:{panelLink:p.dataset.panel},classList:{toggle(){}},setAttribute(){},addEventListener(k,f){this.click=f;}}));
  const root={querySelectorAll:s=>s==='[data-panel-link]'?buttons:panels};
  const select=bindPanels(root,{initial:'roster'});
  buttons[0].click();buttons[1].click();
  assert.equal(panels.filter(p=>!p.hidden)[0].dataset.panel,'roster');
  assert.equal(panels[1].fields,fields);assert.equal(fields.note,'未提交备注');
  select('unknown');assert.equal(panels[0].hidden,false);
});

test('Escape closes the active menu, restores trigger focus and removes handlers on disposal',()=>{
  let focused=false,prevented=false;
  const menu={open:true,querySelector:()=>({focus(){focused=true;}})};
  const handlers=new Map();
  const root={querySelectorAll:()=>[menu],addEventListener:(k,f)=>handlers.set(k,f),removeEventListener:k=>handlers.delete(k)};
  const dispose=bindMenus(root);
  handlers.get('keydown')({key:'Escape',target:{closest:()=>menu},preventDefault(){prevented=true;},stopPropagation(){}});
  assert.equal(menu.open,false);assert.equal(focused,true);assert.equal(prevented,true);
  dispose();assert.equal(handlers.size,0);
});

test('invalid nested optional field opens every ancestor before receiving focus',()=>{
  const outer={tagName:'DETAILS',open:false,parentElement:null};
  const inner={tagName:'DETAILS',open:false,parentElement:outer};
  const field={parentElement:inner,value:'old draft',focus(){assert.equal(outer.open,true);assert.equal(inner.open,true);},scrollIntoView(){}};
  revealField(field);assert.equal(field.value,'old draft');
});

test('import navigation retains original routes and selects the explicit destination',()=>{
  const html=importTabs('/question/new');
  for(const route of ['/ai','/question/new','/inbox'])assert.ok(html.includes(`href="#${route}"`));
  assert.equal((html.match(/aria-current="page"/g)||[]).length,1);
});

test('empty time estimates do not show a zero budget or progress bar', () => {
  const html = renderTimeSummary({count: 2, timed_solve: 0, timed_explain: 0});
  assert.match(html, /暂无数据/);
  assert.match(html, /设置课时/);
  assert.doesNotMatch(html, /time-bar|0 分钟|0<small>/);
});

test('partial time estimates preserve explicit zero and show the number of timed items', () => {
  const check = {count: 2, timed_solve: 1, timed_explain: 2, time_solve: 0, time_explain: 9, budget: 10};
  const html = renderTimeSummary(check);
  assert.match(html, /0<small>分/);
  assert.match(html, /已填作答 1\/2 题/);
  assert.doesNotMatch(html, /超过课时|设置课时/);
  const full = renderTimeSummary({...check, timed_solve: 2, time_solve: 1});
  assert.match(full, /超过课时/);
  assert.doesNotMatch(full, /已填用时/);
});

test('file selection works immediately while the import page is still loading', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  t.mock.method(globalThis, 'fetch', () => pending);
  const input = { files: [{name: '试题.pdf', size: 1025}, {name: '图.png', size: 700}] };
  const names = { textContent: '' };
  const fields = { '#ai-upload': input, '#ai-files': names };
  const root = {classList: {add() {}, remove() {}}, querySelector: key => fields[key]};
  let dispose;
  const mounting = mountImport(root, {query: {}, current: () => true, onCleanup: fn => { dispose = fn; }});
  try {
    input.onchange();
    assert.equal(names.textContent, '试题.pdf（2 KB）；图.png（1 KB）');
    input.files = [];
    input.onchange();
    assert.equal(names.textContent, '');
  } finally {
    dispose();
    finish({ ok: true, text: async () => '{}' });
    await mounting;
  }
});

test('collection dialogs keep the complete math token returned by the preview API', () => {
  const fraction = String.raw`$\frac{${'x+'.repeat(45)}1}{\sqrt{x^2+1}}$`;
  const row = {id:'Q000001', stem_preview:`计算 ${fraction} 的值…`};
  assert.equal(questionPreview(row), row.stem_preview);
  assert.equal(questionPreview({...row, short_name:'函数求值'}), '函数求值');
  assert.equal(questionPreview({id:row.id}), row.id);
});
