#!/usr/bin/env python3
"""
v6 빌더 — 2021-01~2026-11 매매 실거래(층·동 포함)를 data.json의 평형대별 `trades2021`로 적재한다.

원천: raw/v6/trades_<complexNo>_<typeNum>.json (핀.랜드 pyeong/realPrice/list, 2026-11-30 수집)
규칙
  - 해제(isDelete)·입주권(propertyType≠NORMAL) 제외
  - 직전 6개월 중위가의 70% 미만 거래는 제외(직거래·특수관계 추정) — v3 빌더와 동일 기준
  - 단지별 평형 밴드 매핑은 v3와 같다: 109434는 39㎡(t1)=smallest, 59㎡군(t3)=type59, 나머지는 모두 smallest
출력: data.json (기존 필드는 그대로 두고 trades2021만 추가/갱신)
"""
import json, os, glob, statistics

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, 'raw', 'v6')

BAND_MAP = {
    '109434': {'smallestType': [1], 'type59': [3]},
}
DEFAULT_BANDS = {'smallestType': None}  # None = 그 단지의 모든 수집 평형


def load_trades(cno, type_nums):
    rows = []
    files = glob.glob(os.path.join(RAW, 'trades_%s_*.json' % cno))
    for f in files:
        if type_nums is not None:
            tnum = int(os.path.basename(f).split('_')[-1].split('.')[0])
            if tnum not in type_nums:
                continue
        for r in json.load(open(f, encoding='utf-8')):
            rows.append(r)
    return rows


def clean(rows):
    kept, dropped = [], {'cancel': 0, 'occupancy': 0, 'outlier': 0}
    for r in rows:
        if r.get('isDelete'):
            dropped['cancel'] += 1
            continue
        if r.get('ptype') and r['ptype'] != 'NORMAL':
            dropped['occupancy'] += 1
            continue
        kept.append(r)
    # 여러 수집 파일(같은 평형군이 다른 번호로 중복 응답된 경우) 사이의 중복 제거
    seen = {}
    for r in kept:
        key = (r['date'], r.get('floor'), r['priceMan'])
        if key in seen:
            if seen[key].get('dong') is None and r.get('dong') is not None:
                seen[key]['dong'] = r['dong']
            continue
        seen[key] = r
    kept = list(seen.values())
    kept.sort(key=lambda x: x['date'])
    # 직전 6개월 중위가의 70% 미만 제외 (월 단위로 순회)
    months = sorted({r['date'][:7] for r in kept})
    by_month = {}
    for r in kept:
        by_month.setdefault(r['date'][:7], []).append(r)
    out, hist = [], []
    for m in months:
        prior = [x['priceMan'] for pm in hist[-6:] for x in by_month.get(pm, [])]
        if len(prior) >= 3:
            base = statistics.median(prior)
            for r in by_month[m]:
                if r['priceMan'] < base * 0.7:
                    dropped['outlier'] += 1
                    continue
                out.append(r)
        else:
            out.extend(by_month[m])
        hist.append(m)
    return out, dropped


def compact(rows):
    return [{'d': r['date'], 'f': r.get('floor'), 'p': r['priceMan'], 'g': r.get('dong')} for r in rows]


def main():
    path = os.path.join(BASE, 'data.json')
    data = json.load(open(path, encoding='utf-8'))
    report = []
    for c in data['complexes']:
        cno = str(c['complexNo'])
        bands = BAND_MAP.get(cno, DEFAULT_BANDS)
        for band_key, type_nums in bands.items():
            view = c.get(band_key)
            if not view:
                continue
            rows = load_trades(cno, type_nums)
            if not rows:
                report.append((cno, band_key, 0, 'no raw'))
                continue
            kept, dropped = clean(rows)
            view['trades2021'] = compact(kept)
            view['trades2021Meta'] = {
                'from': kept[0]['date'] if kept else None,
                'to': kept[-1]['date'] if kept else None,
                'count': len(kept),
                'excluded': dropped,
                'source': 'fin.land.naver.com pyeong/realPrice/list (2026-11-30 수집)',
                'note': '해제·입주권 제외, 직전 6개월 중위가 70% 미만 거래 제외. 층(floor) 포함, 향·동 단위 보정 없음.',
            }
            report.append((cno, band_key, len(kept), dropped))
    json.dump(data, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    for r in report:
        print(r)


if __name__ == '__main__':
    main()
