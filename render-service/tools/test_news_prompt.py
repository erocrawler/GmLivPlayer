import json, os, re, subprocess, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(__file__))
import news_prompt as npr
import news_voice as nv

TEMPLATE = os.path.join(os.path.dirname(__file__), '..', 'docs', 'hydrogen-news-prompt.md')
LIVE2D_DOC = os.path.join(os.path.dirname(__file__), '..', 'docs', 'NEWS-DUO-LIVE2D.md')

def write_json(path, obj):
    with open(path, 'w', encoding='utf-8') as f:
        if isinstance(obj, str): f.write(obj)
        else: json.dump(obj, f, ensure_ascii=False)

def tpl():
    with open(TEMPLATE, encoding='utf-8') as f:
        return f.read()

def info():
    mot = [{'alias': a} for a in ('hand_wave', 'hand_wave_left', 'idle', 'look_left', 'look_right', 'nod', 'pointing', 'pointing_left', 'look_front')]
    base = ['angry', 'blush', 'gloom', 'happy', 'smile', 'smileEyes', 'surprised']
    lv = {'smileEyes': [0, 1], 'surprised': [0, 1]}
    return {'scenes': {'maxFrames': 1800},
            'live2dModels': {
                'Arona': {'motions': mot, 'expressions': base, 'expressionLevels': lv, 'outfits': []},
                'Plana': {'motions': mot, 'expressions': base + ['coatDraped'], 'expressionLevels': dict(lv, coatDraped=[0, 1]), 'outfits': ['coatDraped']}}}

def vars_():
    return {'date': '2026-12-14', 'edition': '早间', 'canvas': 'portrait', 'language': '中文', 'target_seconds': 55, 'lines_hint': 13,
            'material': '1. 测试新闻。来源: https://example.invalid/a'}

class PromptTests(unittest.TestCase):
    def test_render(self):
        system, user, lists = npr.render(tpl(), info(), vars_())
        self.assertNotIn('{{', system + user)
        self.assertIn('hand_wave、hand_wave_left、nod、pointing、pointing_left', system)   # 真实动作清单，去掉 idle/look_*
        self.assertNotIn('look_left', system)
        self.assertNotIn('coatDraped', system)                                              # outfits 不进表情清单
        self.assertIn('gloom', system); self.assertIn('smileEyes（只能 0/1）', system)
        self.assertIn('"filter": null', system)
        self.assertIn('：无。只写名字', system)                                               # VIEWS 填无
        self.assertNotIn('.vrm"', system.split('### 固定设定')[1].split('### 你可以用')[0])   # 固定设定里不再有 .vrm
        self.assertNotIn('没有脸红', system)
        self.assertTrue(system.rstrip().splitlines()[-2].startswith('- scene.actors'))
        self.assertIn(npr.LIVE2D_APPENDIX, system)
        self.assertIn('时长硬上限', system)
        self.assertIn('2026-12-14', user); self.assertIn('测试新闻', user)

    def test_appendix_matches_doc(self):
        with open(LIVE2D_DOC, encoding='utf-8') as f:
            doc = f.read()
        self.assertIn(npr.LIVE2D_APPENDIX, doc)       # §3 整段仍是文档里的原文

    def test_missing_model_or_variable(self):
        bad = info(); del bad['live2dModels']['Plana']
        with self.assertRaises(npr.PromptError): npr.render(tpl(), bad, vars_())
        with self.assertRaises(npr.PromptError): npr.render(tpl().replace('{{DATE}}', '{{NEW_VAR}}'), info(), vars_())   # 模板多出没人填的变量 => 不发

    def test_cli_writes_and_fails_clean(self):
        td = tempfile.TemporaryDirectory(); self.addCleanup(td.cleanup); d = td.name
        j = os.path.join(d, 'info.json'); write_json(j, info())
        m = os.path.join(d, 'm.txt'); write_json(m, '素材')
        s, u = os.path.join(d, 's.txt'), os.path.join(d, 'u.txt')
        rc = subprocess.call([sys.executable, npr.__file__, '--info', j, '--date', '2026-12-14', '--material-file', m, '--out-system', s, '--out-user', u], stdout=subprocess.DEVNULL)
        self.assertEqual(rc, 0); self.assertTrue(os.path.getsize(s) > 1000)
        os.unlink(s)
        rc = subprocess.call([sys.executable, npr.__file__, '--info', j, '--date', '2026/12/14', '--material-file', m, '--out-system', s, '--out-user', u], stderr=subprocess.DEVNULL)
        self.assertEqual(rc, 2); self.assertFalse(os.path.exists(s))

def sp_ok():
    return {'meta': {'date': '2026-12-14'}, 'scene': {'canvas': 'portrait', 'filter': None,
            'actors': [{'id': 'arona', 'name': 'アロナ'}, {'id': 'plana', 'name': 'プラナ'}]},
            'lines': [
                {'id': 'l1', 'speaker': 'arona', 'tone': 'lively', 'text': '[excited]大家早上好！', 'expr': {'happy': 1, 'smileEyes': 1}, 'action': 'hand_wave'},
                {'id': 'l2', 'speaker': 'plana', 'tone': 'calm', 'text': '早上好，今天的新闻开始了。', 'expr': {'blush': 0.5, 'gloom': 0.5}, 'action': 'nod'},
                {'id': 'l3', 'speaker': 'arona', 'tone': 'lively', 'text': '先看第一条。'}]}

class Live2DVoiceTests(unittest.TestCase):
    def test_valid(self):
        errs, warns = nv.check_live2d(sp_ok(), info())
        self.assertEqual((errs, warns), ([], []))
    def test_unknown_action_and_expr_per_speaker(self):
        sp = sp_ok(); sp['lines'][0]['action'] = 'shake'; sp['lines'][1]['expr'] = {'cry': 1}
        errs, _ = nv.check_live2d(sp, info())
        self.assertTrue(any('第 1 句' in e and "'shake'" in e and 'Arona' in e for e in errs), errs)
        self.assertTrue(any('第 2 句' in e and "'cry'" in e and 'Plana' in e for e in errs), errs)
    def test_outfit_expression_rejected(self):
        sp = sp_ok(); sp['lines'][1]['expr'] = {'coatDraped': 1}
        errs, _ = nv.check_live2d(sp, info()); self.assertTrue(any('coatDraped' in e for e in errs))
    def test_vrm_in_actors_rejected(self):
        sp = sp_ok(); sp['scene']['actors'][0] = {'id': 'arona', 'vrm': 'arona_toon3c.vrm', 'name': 'x', 'scale': 0.83}
        errs, _ = nv.check_live2d(sp, info()); self.assertTrue(any('.vrm' in e and 'actors[0]' in e for e in errs))
    def test_vrm_fields_only_warn(self):
        sp = sp_ok(); sp['lines'][0]['anim'] = {'file': 'greeting.vrma'}; sp['lines'][1]['shot'] = {'view': 'half', 'focus': 'plana'}
        sp['lines'][0]['expr'] = {'smileEyes': 0.5}
        errs, warns = nv.check_live2d(sp, info())
        self.assertEqual(errs, [])
        self.assertEqual(len(warns), 3, warns)
    def test_too_long(self):
        sp = sp_ok()
        for i in range(4, 19): sp['lines'].append({'id': 'l%d' % i, 'speaker': 'arona' if i % 2 else 'plana', 'text': '这是一句比较长的台词用来凑够字数哈哈哈。'})
        errs, _ = nv.check_live2d(sp, info()); self.assertTrue(any('念不进' in e for e in errs), errs)   # 18 句 ≈ 340 字 > 单片可念约 220 字
        self.assertEqual([e for e in nv.check_live2d(sp_ok(), info())[0] if '念不进' in e], [])
    def test_cli_exit_codes(self):
        td = tempfile.TemporaryDirectory(); self.addCleanup(td.cleanup); d = td.name; j = os.path.join(d, 'info.json'); write_json(j, info())
        spp = os.path.join(d, 'sp.json'); out = os.path.join(d, 'plan.json')
        write_json(spp, sp_ok())
        self.assertEqual(subprocess.call([sys.executable, nv.__file__, spp, '--info', j, '--out', out]), 0)
        self.assertTrue(os.path.exists(out)); os.unlink(out)
        bad = sp_ok(); bad['lines'][1]['action'] = 'hop'; write_json(spp, bad)
        p = subprocess.run([sys.executable, nv.__file__, spp, '--info', j, '--out', out], capture_output=True, text=True)
        self.assertEqual(p.returncode, 2); self.assertIn("'hop'", p.stderr); self.assertIn('第 2 句', p.stderr)
        self.assertFalse(os.path.exists(out))
        # 不带 --info 时照旧（不做 Live2D 校验）
        self.assertEqual(subprocess.call([sys.executable, nv.__file__, spp, '--out', out]), 0)

if __name__ == '__main__':
    unittest.main()
