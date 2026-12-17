"""Tests for scan.py, the document-expiry reader.

Run from the repository root:
    python -I -B -m unittest discover -s scripts/document-expiry -p "test_scan.py"

Everything except the last class runs without tesseract: OCR is patched out
(scan.recognize), or the page never reaches it. Every picture is drawn here with
Pillow; every number is made up.
"""
import io
import json
import os
import shutil
import subprocess
import sys
import unittest
from datetime import date
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont

import scan
from scan import BLANK, classify, expiry, getcr, inspect, page_result, picture

HERE = os.path.dirname(os.path.abspath(__file__))
SCAN_PY = os.path.join(HERE, 'scan.py')
KEYS = {'dates', 'wrong', 'mismatch', 'blank', 'recognised', 'number'}
# An absolute path where no tesseract is.
NO_TESSERACT = os.path.join(HERE, 'no-such-dir', 'tesseract')


def png(image):
    out = io.BytesIO()
    image.save(out, 'PNG')
    return out.getvalue()


def white(size=(400, 400)):
    return Image.new('L', size, 255)


def marked(size=(400, 560)):
    """A white page with dark marks on it: not blank, so it goes to OCR."""
    image = Image.new('L', size, 255)
    draw = ImageDraw.Draw(image)
    for y in range(40, size[1] - 40, 30):
        draw.rectangle((40, y, size[0] - 40, y + 8), fill=0)
    return image


def no_ocr(*args, **kwargs):
    raise AssertionError('tesseract must not be called')


class Ocr:
    """A stand-in for scan.recognize: answers by page-segmentation mode, records each call."""

    def __init__(self, by_mode, step=0.0, clock=None):
        self.by_mode = {k: list(v) for k, v in by_mode.items()}
        self.calls = []
        self.step = step
        self.clock = clock

    def __call__(self, im, mode='6', correct=True, timeout=scan.PASS_SECONDS):
        self.calls.append((mode, timeout))
        if self.clock:
            self.clock.now += self.step
        answers = self.by_mode.get(mode) or ['']
        return answers.pop(0) if len(answers) > 1 else answers[0]


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Reading(unittest.TestCase):
    """The delivered reading rules, unchanged."""

    def test_vat(self):
        text = 'issue date 12/01/2022 effective date 13/01/2022 valid until 05/04/2027.'
        self.assertEqual(expiry(text, 'VAT'), {date(2027, 4, 5)})

    def test_invalid(self):
        for text in ('expiry date 29/02/2025', 'expiry date 02/41/2027', 'issue date 01/01/2027'):
            self.assertFalse(expiry(text, 'ID'))

    def test_conflict(self):
        dates = expiry('date of expiry 01/12/2026 date of expiry 02/01/2027', 'MEMBERSHIP')
        self.assertEqual(len(dates), 2)

    def test_unknown_page(self):
        self.assertIsNone(classify('license expiration date 03/02/2027'))


class CrNumber(unittest.TestCase):
    def test_qualified_forms_count_on_every_kind(self):
        for kind in ('CR', 'VAT', 'TAX', 'MEMBERSHIP'):
            self.assertEqual(getcr('cr. no. / license no. : 0048213', kind), '0048213')
            self.assertEqual(getcr('cr number: 5520917', kind), '5520917')

    def test_bare_registration_number_only_on_a_cr(self):
        self.assertEqual(getcr('registration number: 5520917', 'CR'), '5520917')
        for kind in ('VAT', 'TAX', 'MEMBERSHIP'):
            self.assertEqual(getcr('tax registration number: 8830416', kind), '')
            self.assertEqual(getcr('vat registration number 8830416', kind), '')

    def test_vat_page_registration_number_is_no_cr_mismatch(self):
        text = 'vat registration certificate vat registration number 8830416 valid until 05/04/2031'
        with patch('scan.recognize', Ocr({'6': [text]})):
            result = inspect(png(marked()), 'VAT_CERT', '5520917')
        self.assertFalse(result['mismatch'])
        self.assertEqual(result['dates'], ['2031-04-05'])


class Flags(unittest.TestCase):
    def check(self, value, slot='TAX_CARD', expected=None):
        with patch('scan.page_result', return_value=value):
            result = inspect(png(white()), slot, expected)
        self.assertEqual(set(result), KEYS)
        return result

    def test_blank(self):
        self.assertEqual(
            self.check(BLANK),
            dict(dates=[], wrong=False, mismatch=False, blank=True, recognised=False, number=False),
        )

    def test_not_recognised(self):
        self.assertEqual(
            self.check(None),
            dict(dates=[], wrong=False, mismatch=False, blank=False, recognised=False, number=False),
        )

    def test_recognised_with_number(self):
        result = self.check(('TAX', {date(2031, 1, 31)}, '', '3317702'))
        self.assertEqual(
            result,
            dict(
                dates=['2031-01-31'],
                wrong=False,
                mismatch=False,
                blank=False,
                recognised=True,
                number=True,
            ),
        )

    def test_recognised_without_number(self):
        result = self.check(('TAX', {date(2031, 1, 31)}, '', ''))
        self.assertTrue(result['recognised'])
        self.assertFalse(result['number'])
        self.assertEqual(result['dates'], ['2031-01-31'])

    def test_wrong_kind_drops_dates_and_comparison(self):
        result = self.check(('VAT', {date(2031, 1, 31)}, '4407713', 'om00000000'), 'TAX_CARD', '5520917')
        self.assertEqual(result['dates'], [])
        self.assertTrue(result['wrong'])
        self.assertTrue(result['recognised'])
        self.assertFalse(result['mismatch'])

    def test_mismatch_and_privacy(self):
        result = self.check(('TAX', {date(2031, 1, 1)}, '0048213', '3317702'), 'TAX_CARD', '5520917')
        self.assertTrue(result['mismatch'])
        for number in ('0048213', '3317702', '5520917'):
            self.assertNotIn(number, json.dumps(result))
        # Leading zeros are significant, as delivered.
        self.assertTrue(self.check(('TAX', set(), '0048213', 'x'), 'TAX_CARD', '48213')['mismatch'])
        self.assertFalse(self.check(('TAX', set(), '0048213', 'x'), 'TAX_CARD', '0048213')['mismatch'])
        self.assertFalse(self.check(('TAX', set(), '0048213', 'x'), 'TAX_CARD', None)['mismatch'])

    def test_blank_page_needs_no_tesseract(self):
        with patch('scan.recognize', no_ocr):
            self.assertEqual(page_result(white((120, 120))), BLANK)
            self.assertTrue(inspect(png(white((120, 120))), 'VAT_CERT', None)['blank'])

    def test_unrecognised_page_through_real_page_result(self):
        with patch('scan.recognize', Ocr({'6': ['x' * 1300]})):
            result = inspect(png(marked()), 'VAT_CERT', None)
        self.assertFalse(result['blank'])
        self.assertFalse(result['recognised'])
        self.assertFalse(result['number'])


class SecondPass(unittest.TestCase):
    """The extra ID-card pass fills an empty date set and never adds to one."""

    def test_does_not_add_a_second_date(self):
        ocr = Ocr({'6': ['resident card expiry date 01/01/2030', 'more text'], '11': ['expiry date\n01/01/2020']})
        with patch('scan.recognize', ocr):
            result = inspect(png(marked()), 'ID_CARD', None)
        self.assertEqual(result['dates'], ['2030-01-01'])
        self.assertNotIn('11', [mode for mode, _ in ocr.calls])
        # The text pass for the number still runs.
        self.assertEqual([mode for mode, _ in ocr.calls], ['6', '6'])

    def test_fills_an_empty_set(self):
        ocr = Ocr({'6': ['resident card', 'more text'], '11': ['expiry date 05/06/2031']})
        with patch('scan.recognize', ocr):
            result = inspect(png(marked()), 'ID_CARD', None)
        self.assertEqual(result['dates'], ['2031-06-05'])
        self.assertTrue(result['recognised'])


class TimeBudget(unittest.TestCase):
    def test_no_pass_starts_after_the_budget(self):
        clock = Clock()
        # A membership page with no date asks for six passes; at 30 s each the
        # budget of 100 s is spent after the fourth.
        ocr = Ocr({'6': ['membership certificate'], '11': ['nothing']}, step=30, clock=clock)
        with patch('scan.clock', clock), patch('scan.recognize', ocr):
            with self.assertRaises(scan.OutOfTime):
                inspect(png(marked()), 'MEMBERSHIP_CERT', None)
        self.assertEqual(len(ocr.calls), 4)
        # Each pass is cut off where the budget ends.
        self.assertEqual([t for _, t in ocr.calls], [60, 60, 40, 10])

    def test_a_spent_budget_starts_no_pass(self):
        ocr = Ocr({'6': ['membership certificate']})
        with patch('scan.recognize', ocr):
            with self.assertRaises(scan.OutOfTime):
                inspect(png(marked()), 'MEMBERSHIP_CERT', None, budget=0)
        self.assertEqual(ocr.calls, [])

    def test_out_of_time_is_exit_4(self):
        stdin = io.BytesIO(json.dumps({'slot': 'TAX_CARD', 'expected': None}).encode() + b'\n' + png(marked()))
        stdout = io.StringIO()
        with patch('scan.BUDGET_SECONDS', 0):
            self.assertEqual(scan.main(stdin, stdout), 4)
        self.assertEqual(stdout.getvalue(), '')


class Pictures(unittest.TestCase):
    def test_transparent_picture_is_on_white(self):
        clear = Image.new('RGBA', (400, 400), (0, 0, 0, 0))
        self.assertEqual(picture(png(clear)).getextrema(), (255, 255))
        with patch('scan.recognize', no_ocr):
            self.assertTrue(inspect(png(clear), 'CR', None)['blank'])
        # Dark marks on a transparent background stay dark.
        ImageDraw.Draw(clear).rectangle((50, 50, 150, 150), fill=(0, 0, 0, 255))
        self.assertEqual(picture(png(clear)).getextrema(), (0, 255))
        # A palette picture with a transparent colour.
        pal = Image.new('P', (200, 200), 0)
        pal.putpalette([0, 0, 0] * 256)
        pal.info['transparency'] = 0
        self.assertEqual(picture(png(pal)).getextrema(), (255, 255))
        # An opaque picture is unchanged.
        self.assertEqual(picture(png(marked())).tobytes(), marked().tobytes())

    def refused(self, data):
        with self.assertRaises(scan.Refused):
            inspect(data, 'ID_CARD', None)

    def test_refusals(self):
        self.refused(b'not a picture')
        self.refused(b'')
        gif = io.BytesIO()
        white().save(gif, 'GIF')
        self.refused(gif.getvalue())
        self.refused(png(white((79, 400))))
        self.refused(png(white((5000, 4801))))
        frames = io.BytesIO()
        white().save(frames, 'PNG', save_all=True, append_images=[marked((400, 400))])
        self.refused(frames.getvalue())
        jpeg = io.BytesIO()
        marked().convert('RGB').save(jpeg, 'JPEG')
        self.refused(jpeg.getvalue()[: len(jpeg.getvalue()) // 2])
        with patch('scan.MAX_BYTES', 100):
            self.refused(png(white()))

    def test_accepted_formats(self):
        for fmt, mode in (('JPEG', 'RGB'), ('PNG', 'L'), ('WEBP', 'RGB')):
            out = io.BytesIO()
            white().convert(mode).save(out, fmt)
            with patch('scan.recognize', no_ocr):
                self.assertTrue(inspect(out.getvalue(), 'CR', None)['blank'], fmt)


class Tesseract(unittest.TestCase):
    def test_binary(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('EXPIRY_TESSERACT', None)
            self.assertEqual(scan.tesseract(), 'tesseract')
            os.environ['EXPIRY_TESSERACT'] = NO_TESSERACT
            self.assertEqual(scan.tesseract(), NO_TESSERACT)
            os.environ['EXPIRY_TESSERACT'] = 'tesseract'
            with self.assertRaises(ValueError):
                scan.tesseract()


def run_main(header, body, tesseract=NO_TESSERACT):
    env = dict(os.environ)
    env['EXPIRY_TESSERACT'] = tesseract
    stdin = (header if isinstance(header, bytes) else json.dumps(header).encode()) + b'\n' + body
    return subprocess.run(
        [sys.executable, '-I', '-B', SCAN_PY], input=stdin, capture_output=True, env=env, timeout=120
    )


class ExitCodes(unittest.TestCase):
    """The real __main__ in a child process, as adapter.ts starts it."""

    def test_0_result(self):
        done = run_main({'slot': 'VAT_CERT', 'expected': None}, png(white((120, 120))))
        self.assertEqual(done.returncode, 0)
        self.assertEqual(
            json.loads(done.stdout),
            dict(dates=[], wrong=False, mismatch=False, blank=True, recognised=False, number=False),
        )

    def test_3_picture_refused(self):
        for body in (b'junk bytes', png(white((60, 60))), b'\0' * (scan.MAX_BYTES + 1)):
            done = run_main({'slot': 'ID_CARD', 'expected': None}, body)
            self.assertEqual(done.returncode, 3)
            self.assertEqual(done.stdout, b'')

    def test_4_reader_failed(self):
        page = png(marked())
        cases = [
            ({'slot': 'TAX_CARD', 'expected': '5520917'}, page, NO_TESSERACT),
            ({'slot': 'TAX_CARD', 'expected': None}, page, 'tesseract'),
            ({'slot': 'PASSPORT', 'expected': None}, page, NO_TESSERACT),
            ({'slot': 'TAX_CARD', 'expected': 5520917}, page, NO_TESSERACT),
            (b'not json', page, NO_TESSERACT),
            (b'x' * 5000, page, NO_TESSERACT),
        ]
        for header, body, tess in cases:
            done = run_main(header, body, tess)
            self.assertEqual(done.returncode, 4, header)
            self.assertEqual(done.stdout, b'')


class Header(unittest.TestCase):
    """main() in this process, with the page reading patched to succeed: only the header can fail."""

    OK = dict(dates=[], wrong=False, mismatch=False, blank=True, recognised=False, number=False)

    def call(self, header):
        stdin = io.BytesIO(json.dumps(header).encode() + b'\n' + png(white((120, 120))))
        stdout = io.StringIO()
        with patch.object(scan, 'inspect', return_value=self.OK):
            code = scan.main(stdin, stdout)
        return code, stdout.getvalue()

    def test_good_header(self):
        self.assertEqual(self.call({'slot': 'VAT_CERT', 'expected': '5520917'})[0], 0)

    def test_unknown_slot_is_exit_4(self):
        self.assertEqual(self.call({'slot': 'PASSPORT', 'expected': None}), (4, ''))

    def test_expected_that_is_not_a_string_is_exit_4(self):
        self.assertEqual(self.call({'slot': 'VAT_CERT', 'expected': 5520917}), (4, ''))


class OutOfMemory(unittest.TestCase):
    def test_memory_error_is_not_a_refusal(self):
        # Running out of memory describes the host, not the picture: temporary (4), never 3.
        with patch.object(scan.Image, 'open', side_effect=MemoryError):
            with self.assertRaises(MemoryError):
                picture(png(white((120, 120))))
            stdin = io.BytesIO(b'{"slot": "VAT_CERT", "expected": null}\n' + png(white((120, 120))))
            self.assertEqual(scan.main(stdin, io.StringIO()), 4)


def find_tesseract():
    path = os.environ.get('EXPIRY_TESSERACT') or shutil.which('tesseract')
    return os.path.abspath(path) if path and os.path.exists(path) else None


@unittest.skipUnless(find_tesseract(), 'no tesseract binary on this machine')
class WithTesseract(unittest.TestCase):
    """Real OCR of pages drawn here (no real document). Skipped without tesseract."""

    def page(self, lines):
        image = Image.new('L', (1400, 1000), 255)
        draw = ImageDraw.Draw(image)
        font = ImageFont.load_default(size=44)
        for i, line in enumerate(lines):
            draw.text((80, 80 + i * 90), line, fill=0, font=font)
        return png(image)

    def test_drawn_vat_certificate(self):
        body = self.page(
            ['VAT REGISTRATION CERTIFICATE', 'VATIN OM1100000000', 'VALID UNTIL 05/04/2031']
        )
        done = run_main({'slot': 'VAT_CERT', 'expected': None}, body, find_tesseract())
        self.assertEqual(done.returncode, 0)
        result = json.loads(done.stdout)
        self.assertTrue(result['recognised'])
        self.assertFalse(result['wrong'])
        self.assertEqual(result['dates'], ['2031-04-05'])

    def test_drawn_unknown_page(self):
        body = self.page(['SHOPPING LIST', 'BREAD', 'MILK'])
        done = run_main({'slot': 'TAX_CARD', 'expected': None}, body, find_tesseract())
        self.assertEqual(done.returncode, 0)
        result = json.loads(done.stdout)
        self.assertFalse(result['recognised'])
        self.assertFalse(result['blank'])


if __name__ == '__main__':
    unittest.main()
