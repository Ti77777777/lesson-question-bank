"""Preview/export agreement and draft isolation; no external compiler in unit tests."""
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
(ROOT/'build').mkdir(exist_ok=True)
os.environ['QBANK_DB'] = str(ROOT/'build/_test_layout.db')
os.environ['QBANK_AI_WORKER'] = '0'
for suffix in ('', '-wal', '-shm'): Path(os.environ['QBANK_DB']+suffix).unlink(missing_ok=True)
from app import db, layout
from app.server import create_app, Request, ApiError
from app.api import teaching, content
from app.api import layout as api_layout
from app.latex import build, exbook


def req(params=None, body=None):
    r = Request('POST', '/', {}, json.dumps(body or {}).encode(), {})
    r.params = params or {}
    return r


class LayoutTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        create_app()
        cls.build_root=patch.object(build,'BUILD_ROOT',ROOT/'build/_layout_test_output');cls.build_root.start()
    @classmethod
    def tearDownClass(cls):
        cls.build_root.stop();db.close()

    def setUp(self):
        result = teaching.collection_create(req(body={'title': '排版测试讲义'}))
        self.cid = result['collection']['id']
        with db.transaction() as conn:
            self.qid = content._create_question({'qtype': 'blank', 'stem': r'计算 $1+1$。', 'answer': 'PRIVATE_ANSWER', 'analysis': 'PRIVATE_ANALYSIS'}, conn)
        item = teaching.item_create(req({'cid': self.cid}, {'question_id': self.qid, 'space_mm': 15}))
        self.iid = item['item']['id']

    def test_inline_asset_rewrites_to_packaged_name_and_keeps_optional_prefix(self):
        snap = build.make_snapshot(self.cid)
        entry = next(iter(snap['question_versions'].values()))
        path = 'assets/ai/example/question/figure.png'
        entry['assets'] = [{'id': 'AST000001', 'rel_path': path}]
        entry['version'].update(stem=r'[0,1) 如图 \qbankimage[scale=.5]{'+path+'}',
                                teaching={'asset_placement':'inline'})
        out = exbook.render_body(snap, snap['options'], 'student', {'AST000001'})
        self.assertIn(r'\qitem\relax [0,1)', out)
        self.assertIn(r'\qbankimage[scale=.5]{assets/AST000001.png}', out)
        self.assertNotIn(path, out)
        self.assertIn('题图缺失', exbook.render_body(snap,snap['options'],'student',set()))
        self.assertEqual(build._leak_check(snap, '\n'.join((
            out, 'PRIVATE_' + '{ANALYSIS}')))[0], 'leaked')

    def test_section_intro_can_use_its_own_registered_figure(self):
        from tempfile import TemporaryDirectory
        with TemporaryDirectory(dir=ROOT/'build') as directory:
            with patch.object(db, 'ROOT', Path(directory)):
                image = Path(directory)/'assets'/'本地.测试'/'示意图.png'
                image.parent.mkdir(parents=True)
                image.write_bytes(b'figure fixture')
                with db.transaction() as conn:
                    aid = db.next_id(conn, 'AST')
                    rel = db.rel_to_root(image)
                    conn.execute("INSERT INTO asset(id,kind,filename,rel_path,created_at) VALUES(?,'screenshot',?,?,?)",
                                 (aid, image.name, rel, db.now()))
                teaching.section_create(req({'cid': self.cid}, {'title': '导语', 'kind': 'note',
                                        'intro': r'如图 \qbankimage {%s}' % rel}))
                snap = build.make_snapshot(self.cid)
                build._validate_fragments(snap)
                available, warnings = build._copy_assets(snap, Path(directory)/'output')
                body = exbook.render_body(snap, snap['options'], 'student', available)
                self.assertEqual(warnings, [])
                self.assertIn(r'\qbankimage{assets/%s.png}' % aid, body)
                self.assertEqual((Path(directory)/'output'/'assets'/f'{aid}.png').read_bytes(), b'figure fixture')

    def test_tex_hint_does_not_split_an_optional_command_argument(self):
        hint = r'按图 \qbankimage[scale=.5]{assets/示意图.png} 找零点。'
        self.assertEqual(exbook._cut_safely(hint, 24), '按图')
        self.assertIn(r'\qbankimage[scale=.5]{assets/示意图.png}', exbook._cut_safely(hint, 60))
        self.assertEqual(exbook._cut_safely(r'先求 \textbf{导数的两个零点} 再讨论。', 14), '先求')
        self.assertEqual(exbook._num(float('inf')), '0')
        self.assertEqual(exbook._num(float('nan')), '0')

    def test_page_count_uses_final_compiler_summary(self):
        self.assertEqual(build._parse_pages("Output written on student.xdv (4 pages, 99 bytes).\nstudent.pdf: 5 pages\n"),5)
        self.assertEqual(build._parse_pages("Output written on student.xdv\n(3 pages, 99 bytes).\n"), 3)
        self.assertIsNone(build._parse_pages("Missing reference [41]"))

    def test_asset_destination_accepts_only_supported_ids_and_extensions(self):
        self.assertEqual(exbook.asset_dest({'id': 'AST_1-a', 'rel_path': 'assets/图像.JPG'}), 'assets/AST_1-a.JPG')
        for invalid in ({'rel_path': 'assets/a.png'}, {'id': [], 'rel_path': 'assets/a.png'},
                        {'id': 'AST 1', 'rel_path': 'assets/a.png'},
                        {'id': 'AST1', 'rel_path': 'assets/a.txt'}, {'id': 'AST1', 'rel_path': 'assets/no-extension'}):
            with self.subTest(asset=invalid):
                self.assertIsNone(exbook.asset_dest(invalid))
        self.assertEqual(exbook.asset_targets({'section_assets': [{'id': [], 'rel_path': 'assets/a.png'}]}), [])

    def test_short_hints_keep_commands_at_end_or_before_formula(self):
        for hint in (r'\noindent $x+1$', r'角度为30\textdegree',
                     r'先填\blankline', r'先求导\par $f(x)>0$',
                     r'\noindent [0,1) 单调', r'先看图\linebreak[2]'):
            with self.subTest(hint=hint):
                self.assertEqual(exbook._cut_safely(hint, 24), hint)

    def test_requested_student_hints_are_distinct_from_copied_teacher_notes(self):
        snap = build.make_snapshot(self.cid)
        version = next(iter(snap['question_versions'].values()))['version']
        version['teaching'] = {
            'key_step': r'先求函数 $f′(x)$ 的零点然后按区间讨论符号',
            'probe': '请观察分段函数零点分布再论证单调性①',
            'pitfalls': '解析专用文字用于检验学生版没有显示教师讲评'}
        for level in ('keyword', 'method', 'full'):
            with self.subTest(level=level):
                snap['items'][0]['hint_level'] = level
                body = exbook.render_body(snap, snap['options'], 'student')
                self.assertIn(r'\hinttext{', body)
                self.assertEqual(build._leak_check(snap, body)[0], 'clean')
                self.assertEqual(build._leak_check(
                    snap, body + version['teaching']['pitfalls'])[0], 'leaked')
                teaching_key = 'probe' if level == 'full' else 'key_step'
                self.assertEqual(build._leak_check(
                    snap, body + version['teaching'][teaching_key])[0], 'leaked')

    def test_writing_space_follows_question_by_default_with_explicit_opt_out(self):
        snap = build.make_snapshot(self.cid)
        item = snap['items'][0]
        item['space_mm'] = 40
        student = exbook.render_body(snap, None, 'student')
        self.assertLess(student.index(r'\begin{samepage}'), student.index(r'\qitem'))
        self.assertLess(student.index(r'\answerspace{40}'), student.index(r'\end{samepage}'))
        for edition in ('answer', 'teacher'):
            text = exbook.render_body(snap, None, edition)
            self.assertNotIn('samepage', text)
            self.assertNotIn('answerspace', text)
        item['keep_together'] = False
        self.assertNotIn('samepage', exbook.render_body(snap, None, 'student'))
        del item['keep_together']
        item['space_mm'] = 0
        self.assertNotIn('samepage', exbook.render_body(snap, None, 'student'))

    def test_browser_fields_share_print_answer_blank_hint_and_selected_parts(self):
        view = api_layout.view(req({'cid': self.cid}))
        preview = view['preview'][self.iid]
        self.assertTrue(preview['stem'].endswith(r'\blankline'))
        self.assertIsNone(preview['hint'])
        snap = view['snapshot']
        item = snap['items'][0]
        item.update(hint_level='keyword', subq_keys=['2'], solution_id='s2')
        entry = snap['question_versions'][item['question_version_id']]
        entry['version'].update(qtype='single', answer='$1$', answer_keys=['C'],
                                teaching={'key_step': '求导。后文不显示。'},
                                subquestions=[{'key': '1'}, {'key': '2'}])
        entry['solutions'] = [{'id': 's1'}, {'id': 's2'}]
        fields = exbook.preview_fields(item, entry)
        self.assertEqual(fields['answer'], '$1$（选 C）')
        self.assertEqual(fields['hint'], '求导。')
        self.assertEqual(fields['subkeys'], ['2'])
        self.assertEqual(fields['solutions'], ['s2'])
        self.assertIn(fields['answer'], exbook.render_body(snap, None, 'answer'))
        self.assertIn(r'\hinttext{求导。}', exbook.render_body(snap, None, 'student'))

    def test_saved_layout_drives_snapshot_and_student_export(self):
        cfg = {'options': {'cover': False, 'title': '新标题', 'options_layout': 'vertical'}, 'items': {self.iid: {'space_mm': 45, 'page_break_before': True, 'keep_together': True}}}
        api_layout.save(req({'cid': self.cid}, cfg))
        snap = build.make_snapshot(self.cid)
        self.assertEqual(snap['options']['title'], '新标题')
        self.assertEqual(snap['items'][0]['space_mm'], 45)
        self.assertEqual(db.scalar('SELECT space_mm FROM collection_item WHERE id=?',(self.iid,)),15)
        body = exbook.render_body(snap, snap['options'], 'student')
        self.assertIn(r'\answerspace{45}', body)
        self.assertIn(r'\begin{samepage}', body)
        self.assertNotIn('PRIVATE_ANSWER', body); self.assertNotIn('PRIVATE_ANALYSIS', body)
        self.assertNotIn(r'\maketitle', exbook.render_document(snap, snap['options'], 'student'))
        teacher = exbook.render_body(snap, snap['options'], 'teacher')
        self.assertIn('PRIVATE_ANSWER', teacher)
        self.assertIn('PRIVATE_ANALYSIS', teacher)

    def test_unified_export_keeps_legacy_fields_versions_and_effective_overrides(self):
        options = {'title': '统一导出', 'subtitle': '副标题', 'pretitle': '前置语',
                   'creator': '演示署名', 'motto': '先看定义', 'theme': 'green',
                   'format': 'loose', 'cover': True, 'toc': True,
                   'show_sources': True, 'teacher_notes': False,
                   'options_layout': 'horizontal', 'versions': ['teacher', 'student']}
        config = {'options': options, 'items': {self.iid: {'space_mm': 75, 'page_break_before': True}}}
        # Before removing the duplicate UI, take the effective documents as the baseline.
        preview, _ = api_layout.snapshot(self.cid, config)
        expected = {v: exbook.render_document(preview, preview['options'], v)
                    for v in ('student', 'answer', 'teacher')}
        api_layout.save(req({'cid': self.cid}, config))
        # Editing teaching settings must not reset values owned by the layout editor.
        teaching.item_update(req({'cid': self.cid, 'iid': self.iid}, {'role': 'practice'}))
        formal = build.make_snapshot(self.cid)
        self.assertEqual(formal['options']['versions'], ['student', 'teacher'])
        self.assertEqual(formal['options']['motto'], '先看定义')
        self.assertTrue(formal['options']['toc'])
        self.assertEqual(formal['items'][0]['space_mm'], 75)
        self.assertTrue(formal['items'][0]['page_break_before'])
        view = api_layout.view(req({'cid': self.cid}))
        self.assertEqual(view['base_items'][0]['space_mm'], 15)
        self.assertEqual(view['snapshot']['items'][0]['space_mm'], 75)
        # Restore the teaching role for an exact render comparison.
        teaching.item_update(req({'cid': self.cid, 'iid': self.iid}, {'role': 'example'}))
        formal = build.make_snapshot(self.cid)
        for version, document in expected.items():
            self.assertEqual(exbook.render_document(formal, formal['options'], version), document)
        for bad in [[], ['unknown'], ['student', 'student'], 'student', [True]]:
            with self.assertRaises(ApiError):
                api_layout.save(req({'cid': self.cid}, {'options': {'versions': bad}}))

    def test_autosave_conflict_keeps_newer_layout_and_detects_item_edit(self):
        first = api_layout.view(req({'cid': self.cid}))['revision']
        saved = api_layout.save(req({'cid': self.cid}, {'base_revision': first, 'options': {'title': '较新修改'}}))
        with self.assertRaises(ApiError) as conflict:
            api_layout.save(req({'cid': self.cid}, {'base_revision': first, 'options': {'title': '旧标签页'}}))
        self.assertEqual(conflict.exception.status, 409)
        self.assertEqual(build.make_snapshot(self.cid)['options']['title'], '较新修改')
        with db.transaction() as conn:
            conn.execute('UPDATE collection_item SET space_mm=75 WHERE id=?', (self.iid,))
        with self.assertRaises(ApiError):
            api_layout.save(req({'cid': self.cid}, {'base_revision': saved['revision'], 'items': {self.iid: {'space_mm': 15}}}))

    def test_reusable_styles_validate_and_do_not_capture_question_content(self):
        result = api_layout.save_template(req(body={'name':'课堂样式', 'options':{'theme':'green','creator':'演示署名'}, 'space_mm':35}))['template']
        self.assertIn(result, api_layout.templates(req())['items'])
        self.assertNotIn('items', result)
        for bad in [{'name':'课堂样式'}, {'name':'坏样式','options':{'title':'不应复制标题'}}, {'name':'坏留白','space_mm':201}]:
            with self.assertRaises(ApiError): api_layout.save_template(req(body=bad))
        api_layout.delete_template(req({'tid':result['id']}))
        self.assertNotIn(result, api_layout.templates(req())['items'])

    def test_direct_preview_order_is_saved_atomically_with_spacing(self):
        with db.transaction() as conn:
            second_qid=content._create_question({'qtype':'blank','stem':'SECOND_STEM','answer':'2'},conn)
        second=teaching.item_create(req({'cid':self.cid},{'question_id':second_qid}))['item']['id']
        sid=teaching.section_create(req({'cid':self.cid},{'title':'练习'}))['section']['id']
        order=[{'id':second,'section_id':sid},{'id':self.iid,'section_id':sid}]
        cfg={'options':{'cover':False},'items':{second:{'space_mm':60}},'order':order}
        draft,_=api_layout.snapshot(self.cid,cfg)
        self.assertEqual([i['id'] for i in draft['items']],[second,self.iid])
        self.assertEqual(db.scalar('SELECT section_id FROM collection_item WHERE id=?',(second,)),None)
        self.assertEqual(draft['items'][0]['space_mm'],60)
        cfg['base_revision']=api_layout.view(req({'cid':self.cid}))['revision']
        api_layout.save(req({'cid':self.cid},cfg))
        formal=build.make_snapshot(self.cid)
        self.assertEqual([i['id'] for i in formal['items']],[second,self.iid])
        self.assertEqual(formal['items'][0]['section_id'],sid)
        self.assertEqual(formal['items'][0]['space_mm'],60)
        self.assertEqual(exbook.render_body(draft,draft['options'],'student'),exbook.render_body(formal,formal['options'],'student'))
        self.assertNotIn('order',formal['collection']['layout_options'])

    def test_bad_or_stale_order_cannot_partially_change_layout(self):
        before=api_layout.view(req({'cid':self.cid}))
        for order in [[],[{'id':'foreign','section_id':None}],[{'id':self.iid,'section_id':'foreign'}],
                      [{'id':self.iid,'section_id':None},{'id':self.iid,'section_id':None}]]:
            with self.subTest(order=order),self.assertRaises(ApiError):
                api_layout.save(req({'cid':self.cid},{'options':{'title':'BAD_TITLE'},'order':order}))
            self.assertEqual(api_layout.view(req({'cid':self.cid}))['revision'],before['revision'])
        teaching.section_create(req({'cid':self.cid},{'title':'新分节'}))
        with self.assertRaises(ApiError):
            api_layout.save(req({'cid':self.cid},{'base_revision':before['revision'],'order':[{'id':self.iid,'section_id':None}]}))

    def test_draft_reset_reverts_saved_overrides_without_saving(self):
        api_layout.save(req({'cid': self.cid}, {'items': {self.iid: {'space_mm': 85}}}))
        draft,_ = api_layout.snapshot(self.cid, {'options': {'cover': True}, 'items': {}})
        self.assertEqual(draft['items'][0]['space_mm'], 15)
        self.assertEqual(build.make_snapshot(self.cid)['items'][0]['space_mm'],85)

    def test_invalid_foreign_items_and_unbounded_dimensions_rejected(self):
        cases = [({'items': {'ITM_FOREIGN': {'space_mm': 10}}},409), ({'items':{self.iid:{'space_mm':201}}},400),
                 ({'items':{self.iid:{'space_mm':float('nan')}}},400), ({'items':{self.iid:{'page_break_before':'true'}}},400),
                 ({'options':{'cover':'false'}},400), ({'options':{'format':'untrusted'}},400), ({'options':{'unknown':True}},400)]
        for value,status in cases:
            with self.subTest(value=value),self.assertRaises(ApiError) as exc: layout.validate(value,{self.iid})
            self.assertEqual(exc.exception.status,status)

    def test_clone_remaps_layout_item_ids(self):
        api_layout.save(req({'cid':self.cid},{'options':{'cover':False},'items':{self.iid:{'space_mm':70}}}))
        clone=teaching.collection_clone(req({'cid':self.cid}))
        new_cid=clone['collection']['id']; snap=build.make_snapshot(new_cid)
        self.assertNotEqual(snap['items'][0]['id'],self.iid)
        self.assertEqual(snap['items'][0]['space_mm'],70)
        self.assertFalse(snap['options']['cover'])

    def test_pdf_preview_does_not_register_release(self):
        original=db.scalar('SELECT count(*) FROM release')
        def compile(work,env,tools,version):
            self.assertEqual(Path(env['TEMP']),work/'tmp'); self.assertEqual(env['TEMP'],env['TMP'])
            (work/(version+'.pdf')).write_bytes(b'%PDF-test')
            return {'ok':True,'pages':2,'stage':'done','output':''}
        with patch.object(build,'_tools',return_value={'xelatex':'x','xdvipdfmx':'y'}), patch.object(build,'_compile_version',side_effect=compile):
            result=api_layout.pdf(req({'cid':self.cid},{'version':'student','layout':{'options':{'cover':False}}}))
        self.assertFalse(result['release_created']); self.assertEqual(result['pages'],2)
        self.assertEqual(db.scalar('SELECT count(*) FROM release'),original)
        parts=result['url'].split('/')
        status,ctype,data=api_layout.file(req({'token':parts[-2],'version':parts[-1]}))
        self.assertEqual((status,ctype,data),(200,'application/pdf',b'%PDF-test'))

    def test_preview_file_route_is_scoped(self):
        for token,version in [('..','student'),('a'*32,'../../data/qbank.db'),('b'*32,'student')]:
            with self.assertRaises(ApiError):api_layout.file(req({'token':token,'version':version}))

    def test_original_item_editor_wins_over_saved_layout_for_shared_fields(self):
        api_layout.save(req({'cid':self.cid},{'items':{self.iid:{'space_mm':80,'keep_together':True}}}))
        teaching.item_update(req({'iid':self.iid},{'space_mm':25}))
        item=build.make_snapshot(self.cid)['items'][0]
        self.assertEqual(item['space_mm'],25);self.assertTrue(item['keep_together'])

    def test_deleted_items_do_not_leave_unusable_layout_settings(self):
        api_layout.save(req({'cid':self.cid},{'items':{self.iid:{'space_mm':80}}}))
        teaching.item_delete(req({'iid':self.iid}))
        value=api_layout.view(req({'cid':self.cid}))
        self.assertEqual(value['layout']['items'],{})
        api_layout.save(req({'cid':self.cid},value['layout']))

    def test_vertical_choices_do_not_use_horizontal_macro(self):
        options=[{'text':str(i)} for i in range(4)]
        self.assertNotIn('qbankfourchoices',exbook._options_latex(options,'vertical'))
        self.assertIn('qbankfourchoices',exbook._options_latex(options,'auto'))

    def test_explicit_choice_layout_preserves_labels_and_skips_empty_rows(self):
        options = [{'key': 'A', 'text': '甲'}, {'key': 'B', 'text': ''}, {'key': 'C', 'text': '丙'}]
        horizontal = exbook._options_latex(options, 'horizontal')
        self.assertIn(r'\begin{tabularx}', horizontal)
        self.assertIn('A.~甲 & C.~丙', horizontal)
        self.assertIn(r'\par A.~甲\par C.~丙', exbook._options_latex(options, 'vertical'))
        self.assertIsNone(exbook._options_latex([{'key': 'A', 'text': ' '}], 'vertical'))

    def test_section_page_break_keeps_heading_with_question(self):
        snap=build.make_snapshot(self.cid)
        first=snap['items'][0];first['section_id']='A'
        snap['sections']=[{'id':'A','title':'第一节'},{'id':'B','title':'第二节'}]
        snap['items'].append(dict(first,id='another-item',section_id='B',order_no=2,page_break_before=True))
        body=exbook.render_body(snap,snap['options'],'student')
        self.assertLess(body.index(r'\clearpage'),body.index(r'\section{第二节}'))
        self.assertEqual(body.count(r'\clearpage'),1)


if __name__=='__main__':unittest.main()
