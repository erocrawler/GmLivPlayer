import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from face_perspective import enabled, face_shift, hair_shift


class PerspectiveTest(unittest.TestCase):
    def test_opt_in(self):
        self.assertFalse(enabled({}))
        self.assertFalse(enabled({"face_perspective": False}))
        self.assertTrue(enabled({"face_perspective": True}))
        with self.assertRaises(ValueError):
            enabled({"face_perspective": "false"})

    def test_grid(self):
        for j in range(7):
            t = j / 6
            for i in range(7):
                s = i / 6
                self.assertEqual(face_shift(s, t, 0), (0, 0))
                dx, dy = face_shift(s, t, 1)
                mx, my = face_shift(1 - s, t, -1)
                self.assertAlmostEqual(mx, -dx)
                self.assertAlmostEqual(my, dy)
        for yaw in (-1, -0.5, 0.5, 1):
            def point(i, j):
                x, y = i / 6, j / 6
                dx, dy = face_shift(x, y, yaw)
                return x + dx, y + dy

            for i in range(6):
                for j in range(6):
                    quad = [point(i, j), point(i+1, j), point(i+1, j+1), point(i, j+1)]
                    for k, (x, y) in enumerate(quad):
                        a, b = quad[(k+1) % 4], quad[k-1]
                        self.assertGreater((a[0]-x)*(b[1]-y)-(a[1]-y)*(b[0]-x), 0)

    def test_depth(self):
        row = [i/6 + face_shift(i/6, 0.5, 1)[0] for i in range(7)]
        self.assertLess(row[5]-row[4], row[2]-row[1])
        chin, lift = face_shift(0.5, 1/6, 1)
        self.assertGreater(lift, 0)
        self.assertLess(chin, face_shift(0.5, 1/3, 1)[0])
        self.assertLess(face_shift(0.5, 0.25, 1)[0], face_shift(0.5, 0.40, 1)[0])
        self.assertLess(hair_shift(1, -0.35, 1), 0)
        self.assertGreater(hair_shift(1, 0.35, 1), 0)
        self.assertEqual(hair_shift(1, 0.35, 0), 0)
