import json, os, subprocess, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(__file__))
import news_voice as nv

def good():
    return {'meta': {'date': '2026-12-13'}, 'scene': {}, 'lines': [
        {'id': 'l1', 'speaker': 'arona', 'tone': 'lively', 'text': '[excited]こんばんは、先生！[laughing]アロナです！'},
        {'id': 'l2', 'speaker': 'plana', 'tone': 'calm', 'text': '今夜のニュースです。[giggles]', 'instruction': '少し間を置いて'},
        {'id': 'l3', 'speaker': 'plana', 'tone': 'serious', 'text': '[serious]被害が出ています。'},
    ]}

class T(unittest.TestCase):
    def test_good_plan(self):
        sp = good(); self.assertEqual(nv.check_script(sp), [])
        p = nv.build_plan(sp)
        self.assertEqual(len(p['lines']), 3)
        self.assertEqual(p['lines'][0]['text'], sp['lines'][0]['text'])       # text 原样
        self.assertEqual(p['lines'][0]['display_text'], 'こんばんは、先生！アロナです！')
        self.assertEqual(p['lines'][1]['voice'], nv.VOICES['plana'])
        self.assertTrue(p['lines'][0]['wav_name'].startswith('news20261213_01_l1'))
        self.assertIn('少し間を置いて', p['lines'][1]['instruction'])
    def test_unknown_tag(self):
        sp = good(); sp['lines'][0]['text'] = '[shout]あ'
        self.assertTrue(any('未知表演标签' in e for e in nv.check_script(sp)))
        with self.assertRaises(ValueError): nv.display_text(sp['lines'][0])
    def test_counts_and_serious_and_plana_laugh(self):
        sp = good(); sp['lines'][0]['text'] = '[sad][angry][excited]あ'
        self.assertTrue(any('控制标签 3' in e for e in nv.check_script(sp)))
        sp = good(); sp['lines'][2]['text'] = '[excited]あ[giggles]'
        errs = nv.check_script(sp); self.assertTrue(any('严肃句' in e for e in errs))
        sp = good(); sp['lines'][1]['text'] = 'ふふ[laughing]'
        self.assertTrue(any('普拉娜不用' in e for e in nv.check_script(sp)))
    def test_tag_without_text(self):
        sp = good(); sp['lines'][0]['text'] = 'あ[sad]'
        self.assertTrue(any('后没有台词' in e for e in nv.check_script(sp)))
    def test_shape_rules(self):
        sp = good(); sp['lines'][0]['speaker'] = 'x'
        self.assertTrue(nv.check_script(sp))
        sp = good(); sp['lines'] = [dict(sp['lines'][0], id='a%d' % i) for i in range(3)]
        errs = nv.check_script(sp); self.assertTrue(any('连续超过 2 句' in e for e in errs))
    def test_cli_atomic(self):
        d = tempfile.mkdtemp(); sp = os.path.join(d, 'sp.json'); out = os.path.join(d, 'plan.json')
        json.dump(good(), open(sp, 'w'))
        self.assertEqual(subprocess.call([sys.executable, nv.__file__, sp, '--out', out]), 0)
        self.assertEqual(len(json.load(open(out))['lines']), 3)
        bad = good(); bad['lines'][0]['text'] = '[nope]あ'; json.dump(bad, open(sp, 'w'))
        os.unlink(out)
        self.assertEqual(subprocess.call([sys.executable, nv.__file__, sp, '--out', out], stderr=subprocess.DEVNULL), 2)
        self.assertFalse(os.path.exists(out))                                  # 失败不留空文件

if __name__ == '__main__':
    unittest.main()
