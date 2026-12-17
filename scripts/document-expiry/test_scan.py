"""Run from this directory with python -B -m unittest test_scan."""
import io
import unittest
from datetime import date
from unittest.mock import patch
from PIL import Image
from scan import expiry, inspect, getcr, classify


class Tests(unittest.TestCase):
    def test_vat(self):
        text='issue date 12/01/2022 effective date 13/01/2022 valid until 05/04/2027.'
        self.assertEqual(expiry(text,'VAT'),{date(2027,4,5)})

    def test_invalid(self):
        for text in ('expiry date 29/02/2025','expiry date 02/41/2027','issue date 01/01/2027'):
            self.assertFalse(expiry(text,'ID'))

    def test_conflict(self):
        self.assertEqual(len(expiry('date of expiry 01/12/2026 date of expiry 02/01/2027','MEMBERSHIP')),2)

    def test_cr(self):
        self.assertEqual(getcr('cr. no. / license no. : 0048213'),'0048213')
        self.assertIsNone(classify('license expiration date 03/02/2027'))

    def test_privacy(self):
        out=io.BytesIO()
        Image.new('L',(100,100)).save(out,'PNG')
        with patch('scan.page_result',return_value=('TAX',{date(2027,1,1)},'0048213','7654321')):
            result=inspect(out.getvalue(),'TAX_CARD','48213')
            self.assertTrue(result['mismatch'])
            self.assertNotIn('48213',str(result))
            self.assertNotIn('7654321',str(result))
            self.assertEqual(inspect(out.getvalue(),'ID_CARD',None)['dates'],[])

    def test_bad_image(self):
        with self.assertRaises(OSError):
            inspect(b'bad','ID_CARD',None)
