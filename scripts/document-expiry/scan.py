"""The document-expiry reader: one page in on stdin, one small result out on stdout.

Contract with adapter.ts (docs/DOCUMENT-EXPIRY-WORKER.md):
  stdin   one JSON line {"slot": <CR|ID_CARD|MEMBERSHIP_CERT|VAT_CERT|TAX_CARD>,
          "expected": <the customer's CR number as ASCII digits, or null>}, then the
          picture's bytes until end of file (at most 12,000,000).
  stdout  exit 0 only: one JSON object with exactly the keys dates, wrong, mismatch,
          blank, recognised, number. No document number and no text is ever printed.
  exit 3  the picture itself is refused (not JPEG/PNG/WebP, cannot be decoded, more
          than 24 MP, more than one frame, a side under 80 px, too many bytes):
          permanent for this picture.
  exit 4  the reader failed (tesseract missing or failing, the time budget spent, a
          bad header, any other error): temporary.
The tesseract binary is EXPIRY_TESSERACT (an absolute path) when set, else
`tesseract` on the PATH. The reading heuristics below (date pattern, document
keywords, ID-card crop, year window) are as delivered and were tuned on sample
pages that are not in this repository.
"""
import io
import json
import os
import re
import subprocess
import sys
import time
from datetime import date
from PIL import Image, ImageOps
import numpy as np

os.environ["OMP_THREAD_LIMIT"] = "1"
KINDS = {"ID_CARD":"ID","VAT_CERT":"VAT","MEMBERSHIP_CERT":"MEMBERSHIP","TAX_CARD":"TAX","CR":"CR"}

# The whole reading of one page must end within this many seconds: below the
# adapter's 120 s kill, so the reader stops itself (and its tesseract) first.
BUDGET_SECONDS = 100
# One tesseract pass never runs longer than this (as delivered).
PASS_SECONDS = 60
MAX_BYTES = 12000000
# page_result()'s answer for a page with nothing to read (no OCR pass was made).
BLANK = 'blank'
clock = time.monotonic


class Refused(Exception):
    """The picture itself cannot be read: exit 3."""


class OutOfTime(Exception):
    """The time budget is spent: exit 4."""


def tesseract():
    path = os.environ.get('EXPIRY_TESSERACT')
    if not path:
        return 'tesseract'
    if not os.path.isabs(path):
        raise ValueError('EXPIRY_TESSERACT is not an absolute path')
    return path


def render(image, size, part=1):
    scale = size/max(image.size)
    width, height = [max(1,round(x*scale)) for x in image.size]
    return image.resize((width,height),Image.Resampling.LANCZOS).crop((0,0,width,round(height*part)))


def recognize(im,mode='6',correct=True,timeout=PASS_SECONDS):
    buf=io.BytesIO()
    (ImageOps.autocontrast(im) if correct else im).save(buf,'PNG')
    return subprocess.run([tesseract(),'stdin','stdout','-l','eng','--psm',mode],input=buf.getvalue(),capture_output=True,check=True,timeout=timeout).stdout.decode().lower()
def ocr(deadline,im,mode='6',correct=True):
    """One OCR pass, started only while the time budget lasts, and cut off where it ends."""
    left=PASS_SECONDS if deadline is None else deadline-clock()
    if left<=0:raise OutOfTime()
    return recognize(im,mode,correct,timeout=min(PASS_SECONDS,left))
def match(pattern,s):
    m=re.search(pattern,s)
    return m[1] if m else ''
def expiry(text,kind):
    label={'VAT':'valid until','MEMBERSHIP':'date of expiry'}.get(kind,'expiry date')
    dates=set()
    for m in re.finditer(label+r'[ :|.*\-\n]{1,12}(\d{2}/\d{2}/\d{4})(?!\d)',text):
        try:
            d,b,y=map(int,m[1].split('/'))
            if 1900<=y<=2100: dates.add(date(y,b,d))
        except ValueError: pass
    return dates
def classify(s):
    if 'vat registration certificate' in s:return 'VAT'
    if 'tax card no' in s:return 'TAX'
    if 'membership certificate' in s:return 'MEMBERSHIP'
    if 'commercial registration' in s and 'establishment date' in s and 'expiry date' in s:return 'CR'
    if re.search(r'civil\s*(?:id\s*)?number|idomn\d|resident card',s):return 'ID'
def getcr(s,kind):
    # The bare "registration number" counts only on a CR itself: on a VAT, tax or
    # membership page it is that document's own registration number, not the CR.
    head=r'cr\.?\s*(?:number|no\.?(?:\s*/\s*license no\.?)?)'+('|registration number' if kind=='CR' else '')
    return match(r'\b(?:'+head+r')[ .:|]*(\d{4,12})\b',s)
def page_result(p,deadline=None):
    im=render(p,2100)
    if sum(im.histogram()[:155])<im.width*im.height*.0004:return BLANK
    s=ocr(deadline,im)
    k=classify(s)
    if not k and len(s)<1200:
        a=np.asarray(render(p,3200))
        y,x=np.where(a<135)
        if not len(x):return
        l,r=np.percentile(x,[.6,99.4]).astype(int)
        t,b=np.percentile(y,[.6,99.4]).astype(int)
        w,h=r-l,b-t
        if h and .32<w/h<.95 and h<.72*len(a):
            crop=Image.fromarray(a[t+int(.15*h):t+int(.39*h),l+int(.24*w):l+int(.82*w)])
            s=ocr(deadline,crop)
            if 'expiry date' in s and re.search(r'civil\s*(?:id\s*)?number|date of birth',s):k='ID'
    if not k:return
    ds=expiry(s,k)
    if not ds or (k=='ID' and 'civil number' not in s):
        wide=render(p,3100,.71)
        # The extra pass only fills an empty date set: it never adds a second date
        # to one already read (that would turn a good reading into a conflict).
        if not ds:ds.update(expiry(ocr(deadline,wide,'11',False),k))
        if k=='ID':s+='\n'+ocr(deadline,wide,'6',False)
    if k=='MEMBERSHIP':
        sparse=ocr(deadline,render(p,2800,.71),'11',False)
        ds.update(expiry(sparse,k))
        s+='\n'+sparse
        if not ds:
            for scale in (2100,2500,3300):
                attempt=ocr(deadline,render(p,scale,.71),'11',False)
                ds.update(expiry(attempt,k))
                if ds:break
    cr=getcr(s,k) if k!='ID' else ''
    if k=='MEMBERSHIP' and not cr:cr=match(r'cr no[. :\n]*(\d{4,12})\b',s)
    nums={'CR':cr,'TAX':match(r'tax card no[. :]*(\d+)',s),'ID':match(r'civil\s*(?:id\s*)?number[ |~:]*(\d{6,12})\b',s),'VAT':match(r'vatin\s+(om\d+)',s),'MEMBERSHIP':match(r'occi no[. :\n]*(\d+)',s)}
    return k,ds,cr,nums[k]
def picture(data):
    """The page as an 8-bit grey image, upright, transparency on white; Refused if it cannot be."""
    try:
        with Image.open(io.BytesIO(data),formats=['JPEG','PNG','WEBP']) as raw:
            if raw.width*raw.height>24000000 or getattr(raw,'n_frames',1)!=1 or min(raw.size)<80:
                raise ValueError()
            image=ImageOps.exif_transpose(raw)
            if image.has_transparency_data:
                image=Image.alpha_composite(Image.new('RGBA',image.size,(255,255,255,255)),image.convert('RGBA'))
            return image.convert('L')
    except MemoryError:
        raise
    except Exception as e:
        raise Refused() from e
def inspect(data,slot,expected,budget=None):
    kind = KINDS[slot]
    deadline=clock()+(BUDGET_SECONDS if budget is None else budget)
    if len(data)>MAX_BYTES:raise Refused()
    image=picture(data)
    result=page_result(image,deadline)
    if result==BLANK:
        return dict(dates=[], wrong=False, mismatch=False, blank=True, recognised=False, number=False)
    if not result:
        return dict(dates=[], wrong=False, mismatch=False, blank=False, recognised=False, number=False)
    detected, dates, cr, number=result
    wrong=detected!=kind
    return dict(dates=[] if wrong else sorted(d.isoformat() for d in dates),
                wrong=wrong,
                mismatch=bool(cr and expected and not wrong and cr!=expected.strip()),
                blank=False, recognised=True, number=bool(number))


def main(stdin, stdout):
    """Read one page from stdin, write its result to stdout; return the exit code."""
    try:
        meta=json.loads(stdin.readline(4096))
        if not isinstance(meta,dict) or meta.get('slot') not in KINDS:raise ValueError('bad header')
        expected=meta.get('expected')
        if expected is not None and not isinstance(expected,str):raise ValueError('bad header')
        blob=stdin.read(MAX_BYTES+1)
        result=json.dumps(inspect(blob,meta['slot'],expected))
    except Refused:
        return 3
    except Exception:
        return 4
    stdout.write(result+'\n')
    stdout.flush()
    return 0


if __name__=='__main__':
    sys.exit(main(sys.stdin.buffer, sys.stdout))
