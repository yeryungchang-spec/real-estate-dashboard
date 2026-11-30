#!/usr/bin/env python3
"""
data.json v3 빌더 — 유사 평형 합산 + 최근 3개년(2024-01~2026-11)

원천
  raw/v3/types.json      : 단지별 평형 목록(pyeongList) → 기준 평형대 밴드/세대수
  raw/v3/realprice.jsonl : 평형(또는 평형군)별 3개년 매매 실거래 월별 가격(만원)
  raw/v3/asks_v2.jsonl   : 기준 평형대 매매/전세/월세 호가(핀.랜드 asking-price)
  data.json(기존)        : 시세(한국부동산원)·준공연도·지역·macro·history 재사용

출력: data.json (schemaVersion 3.0)
"""
import json, os, statistics, datetime

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, 'raw', 'v3')

MONTHS = []
y, m = 2024, 1
while (y, m) <= (2026, 11):
    MONTHS.append(f'{y}-{m:02d}')
    m += 1
    if m == 13:
        y, m = y + 1, 1

EXCLUDED = {'117254', '117792', '119377'}


def load_jsonl(name):
    p = os.path.join(RAW, name)
    if not os.path.exists(p):
        return []
    return [json.loads(l) for l in open(p, encoding='utf-8') if l.strip()]


types = json.load(open(os.path.join(RAW, 'types.json'), encoding='utf-8'))
realprice = load_jsonl('realprice.jsonl')
asks = {r['complexNo']: r for r in load_jsonl('asks_v2.jsonl')}
old = json.load(open(os.path.join(BASE, 'data.json'), encoding='utf-8'))
old_by_no = {str(c['complexNo']): c for c in old['complexes']}


def month_series(complex_no, band_key='smallestBand'):
    """해당 단지·밴드의 월별 실거래 가격(만원) 목록을 합산한다."""
    bucket = {mm: [] for mm in MONTHS}
    for rec in realprice:
        if rec['complexNo'] != complex_no:
            continue
        # 109434는 최소평형(39㎡대)과 59㎡대를 분리 저장
        if complex_no == '109434':
            is59 = '59' in rec['label']
            if band_key == 'smallestBand' and is59:
                continue
            if band_key == 'type59Band' and not is59:
                continue
        for mm, prices in rec['months'].items():
            if mm in bucket:
                bucket[mm].extend(prices)
    return bucket


def monthly_rows(bucket):
    """이상 저가(직전 6개월 중위가의 70% 미만) 거래는 분포 왜곡을 막기 위해 제외하고 따로 기록한다."""
    outliers = []
    for i, mm in enumerate(MONTHS):
        prior = [p for pm in MONTHS[max(0, i - 6):i] for p in bucket.get(pm, [])]
        if len(prior) >= 3 and bucket.get(mm):
            base = statistics.median(prior)
            keep = []
            for price in bucket[mm]:
                if price < base * 0.7:
                    outliers.append({'month': mm, 'priceMan': price, 'reason': '직전 6개월 중위가의 70% 미만(직거래·특수관계 추정)'})
                else:
                    keep.append(price)
            bucket[mm] = keep
    rows = []
    for mm in MONTHS:
        prices = sorted(bucket.get(mm, []))
        rows.append({
            'month': mm,
            'count': len(prices),
            'avgPriceMan': round(sum(prices) / len(prices)) if prices else None,
            'pricesMan': prices,
            'medianPriceMan': round(statistics.median(prices)) if prices else None,
        })
    return rows, outliers


def last_trade(rows):
    for r in reversed(rows):
        if r['count']:
            return {'priceMan': r['avgPriceMan'], 'date': r['month'], 'floor': None,
                    'basis': '최근 거래월 평균가(유사 평형 합산)'}
    return None


def peak_trade(rows):
    best = None
    for r in rows:
        for p in r['pricesMan']:
            if best is None or p > best['priceMan']:
                best = {'priceMan': p, 'date': r['month']}
    return best


def band_ask(complex_no, band_key):
    rec = asks.get(complex_no, {})
    a1 = (rec.get('a1') or {}).get('59' if band_key == 'type59Band' or band_key == 'smallestBand' else '59')
    # 109434 최소평형대(39㎡)는 '39' 버킷
    if complex_no == '109434' and band_key == 'smallestBand':
        a1 = (rec.get('a1') or {}).get('39') or []
        b1 = (rec.get('b1') or {}).get('39') or []
    else:
        b1 = (rec.get('b1') or {}).get('59') or []
    a1 = [p for p in (a1 or []) if isinstance(p, (int, float)) and 50000 <= p <= 400000]
    b1 = [p for p in (b1 or []) if isinstance(p, (int, float)) and 20000 <= p <= 300000]
    if complex_no == '131485':
        a1 = [p for p in a1 if p > 0]
    out = {
        'dealCount': len(a1) if a1 else 0,
        'jeonseCount': len(b1) if b1 else 0,
        'wolseCount': None,
        'minAskMan': min(a1) if a1 else None,
        'medianAskMan': round(statistics.median(a1)) if a1 else None,
        'maxAskMan': max(a1) if a1 else None,
        'minJeonseAskMan': min(b1) if b1 else None,
        'b1': b1,
        'asks': sorted(a1, reverse=True),
    }
    return out


def build_band(complex_no, band_key='smallestBand'):
    info = types[complex_no][band_key]
    hh = sum(t['households'] for t in info)
    included = [f"{t['label']}({t['supplyM2']}/{t['exclusiveM2']}㎡, {t['households']}세대)" for t in info]
    bucket = month_series(complex_no, band_key)
    rows, outliers = monthly_rows(bucket)
    ask = band_ask(complex_no, band_key)
    total = sum(r['count'] for r in rows)
    labels = ' + '.join(t['label'] for t in info)
    band = {
        'label': (f"{info[0]['label']} 외 {len(info)-1}개 타입 (전용 {int(info[0]['exclusiveM2'])}㎡대)" if len(info) > 1
                  else f"{info[0]['label']} (전용 {info[0]['exclusiveM2']}㎡)"),
        'exclusiveM2': round(min(t['exclusiveM2'] for t in info), 2),
        'supplyM2': round(min(t['supplyM2'] for t in info), 2),
        'tab': labels,
        'exact': ' / '.join(sorted({f"{t['supplyM2']}/{t['exclusiveM2']}㎡" for t in info})),
        'householdsOfType': hh,
        'includedTypes': included,
        'aggregationNote': f"{labels} 등 전용 {int(info[0]['exclusiveM2'])}㎡대 유사 타입 {len(info)}개 합산",
        'listings': {
            'totalDeal': None, 'totalJeonse': None, 'totalWolse': None,
            'smallestDeal': ask['dealCount'],
            'smallestJeonse': ask['jeonseCount'],
            'minAskMan': ask['minAskMan'],
            'medianAskMan': ask['medianAskMan'],
            'maxAskMan': ask['maxAskMan'],
            'minJeonseAskMan': ask['minJeonseAskMan'],
            'asks': ask['asks'],
            'basis': '핀.랜드(네이버페이 부동산) Npay 매물 호가, 중개사 중복 묶음',
        },
        'monthlyTrades': rows,
        'tradeCount3y': total,
        'outliers': outliers,
        'recentTrade': last_trade(rows),
        'peakTrade': peak_trade(rows),
        'jeonseTrades': [],
        'note': None,
    }
    return band


def main():
    complexes = []
    for no, meta in types.items():
        if no.startswith('_') or no in EXCLUDED:
            continue
        src = old_by_no.get(no)
        band = build_band(no, 'smallestBand')
        c = {
            'complexNo': no,
            'name': meta['name'],
            'region': meta['region'],
            'households': src['households'] if src else None,
            'approvedYear': src.get('approvedYear') if src else None,
            'approvedDate': src.get('approvedDate') if src else None,
            'smallestType': {k: v for k, v in band.items() if k not in ('listings',)},
            'listings': band['listings'],
            'valuation': (src or {}).get('valuation'),
            'recentTrade': band['recentTrade'],
            'peakTrade': band['peakTrade'],
            'monthlyTrades': band['monthlyTrades'],
            'includedTypes': band['includedTypes'],
            'jeonseTrades': [],
            'locationAttributes': None,
            'canonicalId': f'naver:{no}',
            'note': (src or {}).get('note'),
        }
        if 'type59Band' in meta:
            t59 = build_band(no, 'type59Band')
            c['type59'] = {k: v for k, v in t59.items() if k not in ('listings',)}
            c['type59']['listings'] = t59['listings']
            c['type59']['valuation'] = (src or {}).get('valuation')
            c['type59']['includedTypes'] = t59['includedTypes']
        complexes.append(c)

    order = {'신길·보라매': 0, '우장산': 1, '철산': 2}
    complexes.sort(key=lambda c: (order.get(c['region'], 9), c['name']))

    out = dict(old)
    out['updatedAt'] = '2026-11-30'
    out['complexes'] = complexes
    out['noteAggregation'] = ('기준 평형대(가장 작은 전용면적대)에 속하는 유사 타입을 모두 합산했다. '
                              '예: 철산센트럴푸르지오 81A(59.98㎡)+81B(59.99㎡). '
                              'monthlyTrades는 2024-01~2026-11 35개월 실거래(계약해제 제외) 합산이며, '
                              'householdsOfType·매물 수·호가도 같은 타입 합산 기준이다.')
    out['history'] = [{'date': h['date'], 'complexes': {k: v for k, v in h['complexes'].items() if k not in EXCLUDED}}
                      for h in old.get('history', [])]
    meta = out.setdefault('meta', {})
    meta['schemaVersion'] = '3.0'
    meta['calculationVersion'] = '2.1.0'
    meta['dataVersion'] = '2026-11-30.3'
    meta['referenceMonth'] = '2026-11'
    meta['coverage'] = {'months': '2024-01~2026-11', 'monthCount': len(MONTHS),
                        'complexes': len(complexes), 'excluded': sorted(EXCLUDED)}
    notes = [n for n in meta.get('notes', []) if '2026년 1~11월' not in n]
    notes.append('유사 평형 합산·3개년(35개월) 실거래 반영. 매물 수·호가는 핀.랜드 Npay 매물 기준(중개사 중복 묶음)으로 이전 스냅샷과 기준이 다르다.')
    meta['notes'] = notes

    json.dump(out, open(os.path.join(BASE, 'data.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print('complexes', len(complexes))
    for c in complexes:
        st = c['smallestType']
        print(f"{c['complexNo']:>7} {c['name'][:18]:<20} hh={st['householdsOfType']:>5} types={len(c['includedTypes'])} "
              f"2026={sum(r['count'] for r in c['monthlyTrades'] if r['month'].startswith('2026')):>3} "
              f"3y={sum(r['count'] for r in c['monthlyTrades']):>3} ask={c['listings']['minAskMan']}")


if __name__ == '__main__':
    main()
