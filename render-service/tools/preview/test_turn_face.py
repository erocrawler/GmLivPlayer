import unittest
from turn_face import wider_shift


class TurnTest(unittest.TestCase):
    def test_neutral_and_cheek_width(self):
        for row in range(7):
            for col in range(7):
                self.assertEqual(wider_shift(col / 6, row / 6, 0), (0, 0))
        for yaw in (-1, 1):
            left, right = (wider_shift(s, .5, yaw)[0] for s in (0, 1))
            self.assertAlmostEqual(1 + right - left, .96)
            self.assertGreater(yaw * wider_shift(.5, .4, yaw)[0], .1)
