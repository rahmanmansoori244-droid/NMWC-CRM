"""Private stdin adapter for the v3 Oman reader. No files or document numbers on stdout."""
import io
import json
import os
import re
import subprocess
import sys
from datetime import date
from PIL import Image, ImageOps
import numpy as np

os.environ["OMP_THREAD_LIMIT"] = "1"
KINDS = {"ID_CARD":"ID","VAT_CERT":"VAT","MEMBERSHIP_CERT":"MEMBERSHIP","TAX_CARD":"TAX","CR":"CR"}

def render(image, size, part=1):
    scale = size/max(image.size)
    width, height = [max(1,round(x*scale)) for x in image.size]
    return image.resize((width,height),Image.Resampling.LANCZOS).crop((0,0,width,round(height*part)))


def recognize(im,mode='6',correct=True):
    buf=io.BytesIO()
    (ImageOps.autocontrast(im) if correct else im).save(buf,'PNG')
    return subprocess.run(['tesseract','stdin','stdout','-l','eng','--psm',mode],input=buf.getvalue(),capture_output=True,check=True,timeout=60).stdout.decode().lower()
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
def getcr(s):
    return match(r'\b(?:cr\.?\s*(?:number|no\.?(?:\s*/\s*license no\.?)?)|registration number)[ .:|]*(\d{4,12})\b',s)
def page_result(p):
    im=render(p,2100)
    if sum(im.histogram()[:155])<im.width*im.height*.0004:return
    s=recognize(im)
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
            s=recognize(crop)
            if 'expiry date' in s and re.search(r'civil\s*(?:id\s*)?number|date of birth',s):k='ID'
    if not k:return
    ds=expiry(s,k)
    if not ds or (k=='ID' and 'civil number' not in s):
        extra=recognize(render(p,3100,.71),'11',False)
        ds.update(expiry(extra,k))
        if k=='ID':s+='\n'+recognize(render(p,3100,.71),'6',False)
    if k=='MEMBERSHIP':
        sparse=recognize(render(p,2800,.71),'11',False)
        ds.update(expiry(sparse,k))
        s+='\n'+sparse
        if not ds:
            for scale in (2100,2500,3300):
                attempt=recognize(render(p,scale,.71),'11',False)
                ds.update(expiry(attempt,k))
                if ds:break
    cr=getcr(s) if k!='ID' else ''
    if k=='MEMBERSHIP' and not cr:cr=match(r'cr no[. :\n]*(\d{4,12})\b',s)
    nums={'CR':cr,'TAX':match(r'tax card no[. :]*(\d+)',s),'ID':match(r'civil\s*(?:id\s*)?number[ |~:]*(\d{6,12})\b',s),'VAT':match(r'vatin\s+(om\d+)',s),'MEMBERSHIP':match(r'occi no[. :\n]*(\d+)',s)}
    return k,ds,cr,nums[k]
def inspect(data,slot,expected):
    kind = KINDS[slot]
    with Image.open(io.BytesIO(data),formats=['JPEG','PNG','WEBP']) as raw:
        if raw.width*raw.height>24000000 or getattr(raw,'n_frames',1)!=1 or min(raw.size)<80:
            raise ValueError()
        image=ImageOps.exif_transpose(raw).convert('L')
    result=page_result(image)
    if not result:
        return dict(dates=[], mismatch=False, wrong=False, missing=True)
    detected, dates, cr, number=result
    wrong=detected!=kind
    return dict(dates=[] if wrong else sorted(d.isoformat() for d in dates),
                mismatch=bool(cr and expected and not wrong and cr!=expected.strip()),
                wrong=wrong, missing=not bool(number))

if __name__=='__main__':
    try:
        meta=json.loads(sys.stdin.buffer.readline(4096))
        blob=sys.stdin.buffer.read(12000001)
        if len(blob)>12000000:raise ValueError()
        print(json.dumps(inspect(blob,meta['slot'],meta.get('expected'))))
    except Exception:
        sys.exit(2)
