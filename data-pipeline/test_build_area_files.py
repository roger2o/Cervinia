"""Tests for build_area_files.py. Run: python3 -m unittest discover data-pipeline"""

import unittest

import build_area_files as b

BOX = {"south": 45.0, "west": 7.0, "north": 46.0, "east": 8.0}
S, W, N, E = 45.0, 7.0, 46.0, 8.0


class Touches(unittest.TestCase):
    def test_point_inside(self):
        self.assertTrue(b.touches([[45.5, 7.5], [47.0, 9.0]], S, W, N, E))

    def test_crossing_with_no_point_inside(self):
        # a long lift passing straight through the box, both ends outside
        self.assertTrue(b.touches([[45.5, 6.0], [45.5, 9.0]], S, W, N, E))

    def test_outside(self):
        self.assertFalse(b.touches([[47.0, 7.5], [47.5, 7.6]], S, W, N, E))

    def test_diagonal_missing_the_corner(self):
        self.assertFalse(b.touches([[46.2, 7.9], [45.9, 8.2]], S, W, N, E))

    def test_on_the_edge_counts(self):
        self.assertTrue(b.touches([[46.0, 7.5], [46.5, 7.5]], S, W, N, E))


class AreaIds(unittest.TestCase):
    def test_stable(self):
        a = {"name": "Zermatt - Breuil-Cervinia", "bbox": {"south": 45.8675, "west": 7.603, "north": 46.0541, "east": 7.8449}}
        self.assertEqual(b.area_id(a), "zermatt-breuil-cervinia-ef3d1886")

    def test_same_name_different_place_differs(self):
        a = {"name": "Snow Park", "bbox": BOX}
        c = {"name": "Snow Park", "bbox": {**BOX, "south": 44.0}}
        self.assertNotEqual(b.area_id(a), b.area_id(c))

    def test_non_latin_name_still_gets_an_id(self):
        a = {"name": "Зеленецкие Альпы", "bbox": BOX}
        self.assertRegex(b.area_id(a), r"^[0-9a-f]{8}$")


class LineParts(unittest.TestCase):
    def test_line_is_lat_lon(self):
        self.assertEqual(b.line_parts({"type": "LineString", "coordinates": [[7.1, 45.1, 2000], [7.2, 45.2, 1900]]}),
                         [[[45.1, 7.1], [45.2, 7.2]]])

    def test_polygon_uses_outline(self):
        ring = [[7, 45], [7.1, 45], [7.1, 45.1], [7, 45]]
        self.assertEqual(len(b.line_parts({"type": "Polygon", "coordinates": [ring, ring]})), 1)

    def test_multi_part_keeps_every_part(self):
        parts = b.line_parts({"type": "MultiLineString", "coordinates": [[[7, 45], [7.1, 45.1]], [[7.2, 45.2], [7.3, 45.3]]]})
        self.assertEqual(len(parts), 2)

    def test_single_point_dropped(self):
        self.assertEqual(b.line_parts({"type": "LineString", "coordinates": [[7, 45]]}), [])


class Select(unittest.TestCase):
    def test_only_features_touching_the_box_in_a_fixed_order(self):
        feats = [
            [2, "B", "", "easy", [[45.5, 7.5], [45.6, 7.6]]],
            [9, "Far", "", "easy", [[50.0, 10.0], [50.1, 10.1]]],
            [1, "A", "", "easy", [[45.1, 7.1], [45.2, 7.2]]],
        ]
        grid, boxes = b.build_grid(feats)
        self.assertEqual([f[1] for f in b.select(feats, grid, boxes, BOX)], ["A", "B"])


if __name__ == "__main__":
    unittest.main()
