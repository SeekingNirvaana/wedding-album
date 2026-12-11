"""Face service. Reachable only through the Worker's container binding (internet access disabled).

POST /process   raw JPEG body            -> re-encoded renditions + faces (int8 embeddings, crops)
POST /lqip      raw JPEG body            -> tiny blurred preview (data URI) of an existing rendition
POST /liveness  {sequence, frames[b64]}  -> pass/fail + face template
GET  /          health check
"""
import base64
import io
import os
import time

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from PIL import Image, ImageOps

from engine import Engine, quantize, yaw_ratio, blur_score

MAX_INPUT = 15 * 1024 * 1024
STRICT_DIRECTION = os.environ.get('STRICT_DIRECTION', '0') == '1'
Image.MAX_IMAGE_PIXELS = 60_000_000  # guard against decompression bombs

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
engine = Engine()


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode('ascii')


def _jpeg(img: Image.Image, max_edge: int, quality: int) -> tuple[bytes, int, int]:
    im = img.copy()
    im.thumbnail((max_edge, max_edge), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=quality, optimize=True, progressive=True)  # no EXIF written
    return buf.getvalue(), im.width, im.height


def _lqip(img: Image.Image, max_edge: int = 24) -> str:
    """A ~24px preview, a few hundred bytes, shown blurred while the real photo loads."""
    im = img.copy()
    im.draft('RGB', (max_edge * 4, max_edge * 4))  # cheap JPEG downscale on decode when possible
    im = im.convert('RGB')
    im.thumbnail((max_edge, max_edge), Image.LANCZOS)
    buf = io.BytesIO()
    try:
        im.save(buf, 'WEBP', quality=45, method=6)
        mime = 'image/webp'
    except Exception:
        buf = io.BytesIO()
        im.save(buf, 'JPEG', quality=50, optimize=True)
        mime = 'image/jpeg'
    return f'data:{mime};base64,' + _b64(buf.getvalue())


def _emb_out(e):
    q, scale = quantize(e)
    return {'q': _b64(q.tobytes()), 's': round(scale, 6)}


@app.get('/')
def health():
    return {'ok': True}


@app.post('/process')
async def process(request: Request):
    raw = await request.body()
    if not raw or len(raw) > MAX_INPUT:
        raise HTTPException(413, 'bad size')
    t0 = time.time()
    try:
        img = Image.open(io.BytesIO(raw))
        img = ImageOps.exif_transpose(img).convert('RGB')
    except Exception:
        raise HTTPException(415, 'not an image')
    full, fw, fh = _jpeg(img, 2560, 86)
    view, _, _ = _jpeg(img, 1280, 80)
    thumb, _, _ = _jpeg(img, 480, 72)

    work = img.copy()
    work.thumbnail((2560, 2560), Image.LANCZOS)
    bgr = cv2.cvtColor(np.asarray(work), cv2.COLOR_RGB2BGR)
    H, W = bgr.shape[:2]
    faces = []
    for f in engine.faces(bgr):
        x1, y1, x2, y2 = f['box']
        cx, cy, side = (x1 + x2) / 2, (y1 + y2) / 2, max(x2 - x1, y2 - y1) * 1.6
        l, t = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
        r, b = int(min(W, cx + side / 2)), int(min(H, cy + side / 2))
        crop = cv2.resize(bgr[t:b, l:r], (160, 160), interpolation=cv2.INTER_AREA)
        ok, enc = cv2.imencode('.jpg', crop, [cv2.IMWRITE_JPEG_QUALITY, 80])
        faces.append({
            'box': [round(x1 / W, 4), round(y1 / H, 4), round((x2 - x1) / W, 4), round((y2 - y1) / H, 4)],
            'score': round(f['score'], 3),
            'quality': f['quality'],
            'yaw': round(f['yaw'], 3),
            'emb': _emb_out(f['emb']),
            'crop': _b64(enc.tobytes()) if ok else None,
        })
    return JSONResponse({
        'w': fw, 'h': fh,
        'full': _b64(full), 'view': _b64(view), 'thumb': _b64(thumb), 'lqip': _lqip(img),
        'faces': faces,
        'scene': scene_quality(bgr),
        'hash': fingerprint(view),
        'ms': int((time.time() - t0) * 1000),
    })


def fingerprint(jpeg_bytes):
    """Difference hashes of the 1280px rendition: 64-bit (fast lookup) and 256-bit (confirmation).
    They survive resizing and recompression (WhatsApp, other phones) but differ for burst shots."""
    arr = cv2.imdecode(np.frombuffer(jpeg_bytes, np.uint8), cv2.IMREAD_GRAYSCALE)
    def dhash(w, h):
        small = cv2.resize(arr, (w + 1, h), interpolation=cv2.INTER_AREA).astype(np.int16)
        bits = (small[:, 1:] > small[:, :-1]).flatten()
        return ''.join('%x' % int(''.join('1' if b else '0' for b in bits[i:i + 4]), 2) for i in range(0, len(bits), 4))
    return {'d64': dhash(8, 8), 'd256': dhash(16, 16), 'ar': round(arr.shape[1] / arr.shape[0], 4)}


@app.post('/hash')
async def hash_only(request: Request):
    """Fingerprint of an existing 1280px rendition (for photos uploaded before duplicate checks existed)."""
    raw = await request.body()
    if not raw or len(raw) > MAX_INPUT:
        raise HTTPException(413, 'bad size')
    try:
        return JSONResponse(fingerprint(raw))
    except Exception:
        raise HTTPException(415, 'not an image')


@app.post('/lqip')
async def lqip_only(request: Request):
    """Tiny preview from an existing thumbnail (for photos processed before previews existed)."""
    raw = await request.body()
    if not raw or len(raw) > MAX_INPUT:
        raise HTTPException(413, 'bad size')
    try:
        return JSONResponse({'lqip': _lqip(Image.open(io.BytesIO(raw)))})
    except Exception:
        raise HTTPException(415, 'not an image')


def scene_quality(bgr):
    """Photo-level sharpness and exposure, 0..1 each, for Highlights suggestions.
    Sharpness uses the sharpest tiles so a blurred background (bokeh) is not penalised."""
    h, w = bgr.shape[:2]
    k = 1024 / max(h, w)
    gray = cv2.cvtColor(cv2.resize(bgr, (max(1, int(w * k)), max(1, int(h * k))), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    gh, gw = gray.shape
    tiles = []
    for ty in range(4):
        for tx in range(4):
            t = gray[ty * gh // 4:(ty + 1) * gh // 4, tx * gw // 4:(tx + 1) * gw // 4]
            if t.size:
                tiles.append(cv2.Laplacian(t, cv2.CV_64F).var())
    v = float(np.percentile(tiles, 85)) if tiles else 0.0
    sharp = float(np.clip((np.log10(v + 1) - 1.3) / 1.4, 0, 1))
    mean = float(gray.mean()) / 255
    clipped = float(((gray < 8) | (gray > 247)).mean())
    exposure = float(np.clip(1 - abs(mean - 0.48) * 1.8 - clipped * 2.5, 0, 1))
    return {'sharp': round(sharp, 3), 'exposure': round(exposure, 3)}


@app.post('/liveness')
async def liveness(request: Request):
    body = await request.json()
    seq = body.get('sequence') or []
    frames_b64 = body.get('frames') or []
    if not (3 <= len(seq) <= 6) or len(seq) != len(frames_b64):
        raise HTTPException(400, 'bad sequence')

    frames = []
    for s in frames_b64:
        try:
            raw = base64.b64decode(s, validate=True)
        except Exception:
            raise HTTPException(400, 'bad frame')
        if len(raw) > 400_000:
            raise HTTPException(413, 'frame too large')
        arr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if arr is None:
            raise HTTPException(400, 'bad frame')
        frames.append(arr)

    per = []
    for kind, img in zip(seq, frames):
        dets, kpss = engine.det.detect(img, input_size=640, thresh=0.5)
        if len(dets) == 0:
            return {'pass': False, 'reason': 'no_face', 'frame': kind}
        areas = (dets[:, 2] - dets[:, 0]) * (dets[:, 3] - dets[:, 1])
        i = int(np.argmax(areas))
        box, kps = dets[i][:4], kpss[i]
        if min(box[2] - box[0], box[3] - box[1]) < 64:
            return {'pass': False, 'reason': 'too_far', 'frame': kind}
        aligned = engine.rec.align(img, kps)
        emb = engine.rec.embed([aligned])[0]
        per.append({
            'kind': kind, 'emb': emb, 'yaw': yaw_ratio(kps),
            'real': engine.spoof.real_prob(img, box) if kind == 'center' else None,
            'blur': blur_score(aligned), 'gray': cv2.cvtColor(cv2.resize(img, (64, 64)), cv2.COLOR_BGR2GRAY).astype(np.float32),
        })

    centers = [p for p in per if p['kind'] == 'center']
    turns = {p['kind']: p for p in per if p['kind'] in ('left', 'right')}
    if not centers or set(turns) != {'left', 'right'}:
        raise HTTPException(400, 'sequence must include center, left and right')

    ref = np.mean([p['emb'] for p in centers], axis=0)
    ref /= np.linalg.norm(ref)
    sims = {p['kind'] + str(i): float(p['emb'] @ ref) for i, p in enumerate(per)}
    yaws = {p['kind'] + str(i): round(p['yaw'], 3) for i, p in enumerate(per)}
    real = [p['real'] for p in centers]
    result = {'yaws': yaws, 'sims': {k: round(v, 3) for k, v in sims.items()}, 'real': [round(r, 3) for r in real]}

    # 1. same person throughout
    for p in per:
        need = 0.40 if p['kind'] == 'center' else 0.28
        if float(p['emb'] @ ref) < need:
            return {**result, 'pass': False, 'reason': 'identity_changed'}
    # 2. real head turns in both directions
    yl, yr = turns['left']['yaw'], turns['right']['yaw']
    yc = float(np.mean([p['yaw'] for p in centers]))
    if abs(yc) > 0.30 or abs(yl - yc) < 0.15 or abs(yr - yc) < 0.15 or np.sign(yl - yc) == np.sign(yr - yc):
        return {**result, 'pass': False, 'reason': 'turn_not_detected'}
    # Turning to your own left moves the nose toward image-right in an unmirrored front-camera frame
    if STRICT_DIRECTION and not (yl - yc > 0 and yr - yc < 0):
        return {**result, 'pass': False, 'reason': 'wrong_direction'}
    # 3. not a print or a screen
    if np.mean(real) < 0.6 or min(real) < 0.35:
        return {**result, 'pass': False, 'reason': 'spoof_suspected'}
    # 4. frames are not one frozen image
    diffs = [float(np.mean(np.abs(per[i]['gray'] - per[i + 1]['gray']))) for i in range(len(per) - 1)]
    if max(diffs) < 1.5:
        return {**result, 'pass': False, 'reason': 'static_frames'}

    template = [_emb_out(ref), _emb_out(turns['left']['emb']), _emb_out(turns['right']['emb'])]
    quality = float(np.clip(np.mean([min(1.0, p['blur'] / 120.0) for p in centers]), 0, 1))
    return {**result, 'pass': True, 'template': template, 'quality': round(quality, 3)}
