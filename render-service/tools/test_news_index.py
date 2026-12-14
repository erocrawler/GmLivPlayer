import json, os, subprocess, sys, tempfile, unittest
IDX = os.path.join(os.path.dirname(__file__), 'news_index.py')

def run(root, *args):
    return subprocess.run([sys.executable, IDX, *args, '--root', root], capture_output=True, text=True)

def w(path, obj):
    with open(path, 'w', encoding='utf-8') as f: json.dump(obj, f, ensure_ascii=False)

class T(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory(); self.addCleanup(self.td.cleanup); self.d = self.td.name
        self.meta = os.path.join(self.d, 'meta.json'); w(self.meta, {'date': '2026-12-11', 'version': 'news_only', 'title': 't', 'summary': 's', 'topics': ['a']})
        self.root = os.path.join(self.d, 'delivered')
    def rec(self, receipt, date='2026-12-11'):
        r = os.path.join(self.d, 'r.json'); w(r, receipt)
        return run(self.root, 'record', '--group', '230937489', '--date', date, '--meta', self.meta, '--receipt', r)
    def test_napcat_receipt_and_read(self):
        p = self.rec({'retcode': 0, 'data': {'file_id': '/x'}}); self.assertEqual(p.returncode, 0, p.stderr)
        out = run(self.root, 'read', '--group', '230937489', '--date', '2026-12-12'); self.assertEqual(json.loads(out.stdout)['上期已播']['title'], 't')
    def test_send_media_receipt(self):
        p = self.rec({'ok': True, 'retcode': 0, 'file_id': '/528ba47d'}); self.assertEqual(p.returncode, 0, p.stderr)
        with open(os.path.join(self.root, '230937489', '2026-12-11.json'), encoding='utf-8') as f: self.assertEqual(json.load(f)['file_id'], '/528ba47d')
    def test_rejects_unconfirmed(self):
        self.assertNotEqual(self.rec({'ok': False, 'retcode': 0, 'file_id': '/x'}).returncode, 0)    # ok:false 不算
        self.assertNotEqual(self.rec({'ok': True, 'retcode': 0}).returncode, 0)                        # 无 file_id 不算
        self.assertNotEqual(self.rec({'retcode': 1, 'data': {'file_id': '/x'}}).returncode, 0)
        self.assertFalse(os.path.exists(os.path.join(self.root, '230937489', '2026-12-11.json')))
    def test_verified_video(self):
        p = self.rec({'kind': 'verified_video', 'group_id': '230937489', 'message_id': '123456'}); self.assertEqual(p.returncode, 0, p.stderr)

if __name__ == '__main__':
    unittest.main()
