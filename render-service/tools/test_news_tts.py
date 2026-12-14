import math, os, struct, sys, tempfile, unittest, wave
sys.path.insert(0, os.path.dirname(__file__))
import news_tts as nt
import news_compile as nc

def pcm(sec, amp=8000, rate=24000):
    return b''.join(struct.pack('<h', int(amp * math.sin(i / 10.0))) for i in range(int(sec * rate)))

def streaming_header(data):   # 占位长度（0xFFFFFFFF）的流式头，和 DashScope 返回的一样
    return b'RIFF\xff\xff\xff\xffWAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\xc0\x5d\x00\x00\x80\xbb\x00\x00\x02\x00\x10\x00data\xff\xff\xff\xff' + data

class TtsTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory(); self.addCleanup(self.td.cleanup); self.d = self.td.name
    def test_fix_and_check_ok(self):
        p = os.path.join(self.d, 'a.wav'); dur = nt.fix_wav(streaming_header(pcm(2.0)), p)
        self.assertAlmostEqual(dur, 2.0, places=2)
        d, errs = nt.check_wav(p, 0.8, 12); self.assertEqual(errs, []); self.assertAlmostEqual(d, 2.0, places=2)
    def test_silent_short_long_and_badformat(self):
        p = os.path.join(self.d, 'a.wav')
        nt.fix_wav(streaming_header(pcm(2.0, amp=0)), p); self.assertTrue(any('静音' in e for e in nt.check_wav(p, 0.8, 12)[1]))
        nt.fix_wav(streaming_header(pcm(0.3)), p); self.assertTrue(any('时长' in e for e in nt.check_wav(p, 0.8, 12)[1]))
        nt.fix_wav(streaming_header(pcm(13)), p); self.assertTrue(any('时长' in e for e in nt.check_wav(p, 0.8, 12)[1]))
        with wave.open(p, 'wb') as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(16000); w.writeframes(pcm(1.0, rate=16000) * 2)
        self.assertTrue(any('格式' in e for e in nt.check_wav(p, 0.8, 12)[1]))
        with open(p, 'wb') as f: f.write(b'not a wav at all')
        self.assertTrue(nt.check_wav(p, 0.8, 12)[1])
    def test_fingerprint_and_total(self):
        plan = {'model': 'm'}; row = {'voice': 'v', 'text': 't', 'instruction': 'i'}
        a = nt.line_fingerprint(plan, row)
        self.assertEqual(a, nt.line_fingerprint(plan, dict(row)))
        self.assertNotEqual(a, nt.line_fingerprint(plan, dict(row, instruction='j')))   # 任何一项不一致就不复用
        self.assertNotEqual(a, nt.line_fingerprint(plan, dict(row, text='u')))
        self.assertAlmostEqual(nt.total_seconds([5.0, 5.0, 5.0]), 15 + 0.7 + 1.8)

class CompileLive2dTests(unittest.TestCase):
    def test_build_live2d(self):
        sp = {'scene': {'canvas': 'portrait', 'nameplate': True, 'actors': [{'id': 'arona', 'vrm': 'x.vrm'}]},
              'lines': [{'id': 'l1', 'speaker': 'arona', 'audio': 'a.wav', 'text': '[excited]你好', 'expr': {'gloom': 0.5}, 'action': 'hand_wave', 'shot': {'view': 'half'}, 'anim': {'file': 'g.vrma'}},
                        {'id': 'l2', 'speaker': 'plana', 'audio': 'b.wav', 'text': '早', 'gap': 0.5}]}
        d = nc.build_live2d(sp)
        self.assertEqual([a['live2d'] for a in d['actors']], ['Arona', 'Plana'])
        self.assertNotIn('vrm', str(d)); self.assertNotIn('camera', d); self.assertNotIn('bg3d', str(d))   # 无 VRM 字段/房间/镜头
        self.assertEqual(d['timeline'][0]['action'], 'hand_wave'); self.assertEqual(d['timeline'][0]['expr'], {'gloom': 0.5})
        self.assertEqual(d['timeline'][0]['text'], '你好'); self.assertNotIn('anim', d['timeline'][0]); self.assertEqual(d['timeline'][1]['gap'], 0.5)

if __name__ == '__main__':
    unittest.main()
