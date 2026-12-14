import os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
import news_hydrogen as nh

class T(unittest.TestCase):
    def test_extract(self):
        self.assertEqual(nh.extract_json('好的：\n```json\n{"a": 1, "lines": []}\n```\n完'), {'a': 1, 'lines': []})
        self.assertEqual(nh.extract_json('{"a": {"b": 2}}'), {'a': {'b': 2}})
        self.assertIsNone(nh.extract_json('没有 json')); self.assertIsNone(nh.extract_json('{坏的'))
        self.assertIsNone(nh.extract_json('[1,2]'))
    def test_scrub(self):
        self.assertEqual(nh.scrub('bad key SECRET123 x', 'SECRET123'), 'bad key *** x')
        self.assertNotIn('AIzaSy', nh.scrub('k=AIzaSyABCDEFGHIJKLMNOPQRSTUVWX', 'zzz'))

if __name__ == '__main__':
    unittest.main()
