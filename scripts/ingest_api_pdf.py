#!/usr/bin/env python3
"""
핀.랜드 실거래 API(browser PDF 캡처) → raw/v6/trades_<complexNo>_<typeNum>.json

사용:  python3 scripts/ingest_api_pdf.py <pdf경로> <complexNo> <typeNum>
- PDF 텍스트에서 JSON 본문만 추출(페이지마다 반복되는 'pretty print 적용' 제거, 공백 제거)
- result[] 원본 필드를 유지하되 파일 크기를 줄이기 위해 필요한 필드만 남긴다.
- 같은 단지·평형 파일이 있으면 거래일·층·가격·동 기준으로 중복을 제거하고 합친다.
"""
import sys, os, json, re
import pymupdf

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, 'raw', 'v6')


def parse_pdf(path):
    doc = pymupdf.open(path)
    txt = ''.join(p.get_text() for p in doc)
    txt = txt.replace('pretty print 적용', '')
    s = re.sub(r'\s+', '', txt)
    a, b = s.find('{'), s.rfind('}')
    if a < 0 or b < 0:
        raise SystemExit('JSON 본문을 찾지 못했습니다: ' + path)
    return json.loads(s[a:b + 1])


def main():
    pdf, cno, tno = sys.argv[1], sys.argv[2], str(sys.argv[3])
    data = parse_pdf(pdf)
    rows = data.get('result') or []
    out = os.path.join(OUT, 'trades_%s_%s.json' % (cno, tno))
    prev = []
    if os.path.exists(out):
        prev = json.load(open(out, encoding='utf-8'))
    seen = {(r['date'], r['floor'], r['priceMan'], r.get('dong')) for r in prev}
    added = 0
    for r in rows:
        rec = {
            'date': r['tradeDate'],
            'floor': r.get('floor'),
            'priceMan': round(r['dealPrice'] / 10000),
            'cat': r.get('tradeCategory'),
            'ptype': r.get('propertyType'),
            'isDelete': bool(r.get('isDelete')),
            'isRenew': bool(r.get('isRenew')),
            'dong': r.get('dongName'),
        }
        key = (rec['date'], rec['floor'], rec['priceMan'], rec['dong'])
        if key in seen:
            continue
        seen.add(key)
        prev.append(rec)
        added += 1
    prev.sort(key=lambda x: x['date'])
    os.makedirs(OUT, exist_ok=True)
    json.dump(prev, open(out, 'w', encoding='utf-8'), ensure_ascii=False)
    years = {}
    for r in prev:
        years[r['date'][:4]] = years.get(r['date'][:4], 0) + 1
    print('OK %s t%s: api=%d, added=%d, total=%d, byyear=%s' % (cno, tno, len(rows), added, len(prev), dict(sorted(years.items()))))


if __name__ == '__main__':
    main()
