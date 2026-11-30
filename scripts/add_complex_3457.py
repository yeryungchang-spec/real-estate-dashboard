#!/usr/bin/env python3
"""
13번째 단지 '영등포푸르지오'(네이버 complexNumber 3457) 추가 빌더.

원천
  raw/v6/trades_3457_1.json  : 핀.랜드 pyeong/realPrice/list tradeType=A1(매매) 2021-01-01~2026-11-30, 평형 1(85.25/59.91㎡)
  raw/v6/jeonse_3457_1.json  : 같은 API tradeType=B1(전세) 2021-01-01~2026-11-30, 보증금·층·갱신 여부
  네이버페이 부동산 단지 화면(2026-12-01 조회): 매매 57·전세 12·월세 7건, 59.91㎡ 매매 호가 8건·전세 1건,
                                 한국부동산원 시세 최저 13억7,000·최고 15억4,000·일반평균 14억5,500·전세가율 40~42%

규칙(기존 12개 단지와 동일)
  - 해제(isDelete)·입주권(propertyType≠NORMAL) 제외
  - 직전 6개월 중위가의 70% 미만 거래는 이상치로 제외하고 건수만 남긴다
  - 월별 집계 35개월(2024-01~2026-11), 원장 71개월(2021-01~2026-11)에 층·동을 남긴다
"""
import json, os, statistics

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, 'raw', 'v6')
DATA = os.path.join(BASE, 'data.json')

COMPLEX_NO = '3457'
NAME = '영등포푸르지오'
REGION = '신길·보라매'
HOUSEHOLDS = 2462
APPROVED_YEAR = 2002
APPROVED_DATE = '2002.05.31'


def months(start_year, start_month, end_year, end_month):
    out, y, m = [], start_year, start_month
    while (y, m) <= (end_year, end_month):
        out.append('%04d-%02d' % (y, m))
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


M35 = months(2024, 1, 2026, 11)
M71 = months(2021, 1, 2026, 11)


def load(name):
    return json.load(open(os.path.join(RAW, name), encoding='utf-8'))


def clean(rows, price_key):
    kept, dropped = [], {'cancel': 0, 'occupancy': 0, 'outlier': 0, 'duplicate': 0}
    for r in rows:
        if r.get('isDelete'):
            dropped['cancel'] += 1
            continue
        if r.get('ptype') and r['ptype'] != 'NORMAL':
            dropped['occupancy'] += 1
            continue
        kept.append(r)
    seen = {}
    for r in kept:
        key = (r['date'], r.get('floor'), r[price_key])
        if key in seen:
            dropped['duplicate'] += 1
            continue
        seen[key] = r
    kept = sorted(seen.values(), key=lambda x: x['date'])
    # 직전 6개월 중위가의 70% 미만 제외
    by_month = {}
    for r in kept:
        by_month.setdefault(r['date'][:7], []).append(r)
    out, hist = [], []
    for m in sorted(by_month):
        prior = [x[price_key] for pm in hist[-6:] for x in by_month.get(pm, [])]
        if len(prior) >= 3:
            base = statistics.median(prior)
            for r in by_month[m]:
                if r[price_key] < base * 0.7:
                    dropped['outlier'] += 1
                    continue
                out.append(r)
        else:
            out.extend(by_month[m])
        hist.append(m)
    out.sort(key=lambda x: x['date'])
    return out, dropped


def monthly(rows, price_key, month_list):
    by = {m: [] for m in month_list}
    for r in rows:
        m = r['date'][:7]
        if m in by:
            by[m].append(r[price_key])
    out = []
    for m in month_list:
        ps = sorted(by[m])
        out.append({
            'month': m,
            'count': len(ps),
            'avgPriceMan': round(sum(ps) / len(ps)) if ps else None,
            'pricesMan': ps,
            'medianPriceMan': round(statistics.median(ps)) if ps else None,
        })
    return out


def main():
    trades, tdrop = clean(load('trades_3457_1.json'), 'priceMan')
    m35 = monthly(trades, 'priceMan', M35)
    ledger = [{'d': r['date'], 'f': r.get('floor'), 'p': r['priceMan'], 'g': r.get('dong')} for r in trades]
    nonempty = [m for m in m35 if m['count']]
    recent = nonempty[-1] if nonempty else None
    peak_row = max(trades, key=lambda r: r['priceMan']) if trades else None

    jeonse_raw = load('jeonse_3457_1.json')
    jeonse_rows = [r for r in jeonse_raw if not r.get('monthlyMan')]
    j_clean, jdrop = clean(jeonse_rows, 'depositMan')
    j35 = monthly(j_clean, 'depositMan', M35)
    j_m35 = [{'month': m['month'], 'count': m['count'],
              'medianDepositMan': m['medianPriceMan'], 'depositsMan': m['pricesMan']} for m in j35]
    j_recent = [m for m in j_m35 if m['count']]
    j_ledger = [{'d': r['date'], 'f': r.get('floor'), 'p': r['depositMan'],
                 'r': bool(r.get('isRenew')), 'g': r.get('dong')} for r in j_clean]

    asks = sorted([152000, 155000, 155000, 157000, 157000, 158000, 159000, 160000])

    view59 = {
        'label': '85 (전용 59.91㎡)',
        'exclusiveM2': 59.91,
        'supplyM2': 85.25,
        'tab': '85',
        'exact': '85.25/59.91㎡',
        'householdsOfType': 370,
        'includedTypes': ['85(85.25/59.91㎡, 370세대)'],
        'aggregationNote': '전용 59㎡대 타입이 85 하나뿐이라 합산 없이 그대로 집계',
        'monthlyTrades': m35,
        'tradeCount3y': sum(m['count'] for m in m35),
        'outliers': [],
        'recentTrade': {
            'priceMan': recent['avgPriceMan'] if recent else None,
            'date': recent['month'] if recent else None,
            'floor': None,
            'basis': '최근 거래월 평균가(전용 59.91㎡ 단일 타입)',
        },
        'peakTrade': {
            'priceMan': peak_row['priceMan'] if peak_row else None,
            'date': peak_row['date'][:7] if peak_row else None,
        },
        'jeonseTrades': j_m35,
        'jeonseRecentDepositMan': j_recent[-1]['medianDepositMan'] if j_recent else None,
        'trades2021': ledger,
        'trades2021Meta': {
            'from': ledger[0]['d'] if ledger else None,
            'to': ledger[-1]['d'] if ledger else None,
            'count': len(ledger),
            'excluded': {k: tdrop[k] for k in ('cancel', 'occupancy', 'outlier')},
            'source': 'fin.land.naver.com pyeong/realPrice/list complexNumber=3457 pyeongTypeNumber=1 tradeType=A1 (2026-12-01 수집)',
            'note': '해제·입주권 제외, 직전 6개월 중위가 70% 미만 거래 제외. 층(floor) 포함, 향·동 단위 보정 없음.',
        },
    }

    entry = {
        'complexNo': COMPLEX_NO,
        'name': NAME,
        'region': REGION,
        'households': HOUSEHOLDS,
        'approvedYear': APPROVED_YEAR,
        'approvedDate': APPROVED_DATE,
        'smallestType': view59,
        'listings': {
            'totalDeal': 57,
            'totalJeonse': 12,
            'totalWolse': 7,
            'smallestDeal': len(asks),
            'smallestJeonse': 1,
            'minAskMan': asks[0],
            'medianAskMan': round(statistics.median(asks)),
            'maxAskMan': asks[-1],
            'minJeonseAskMan': 65000,
            'asks': asks,
            'askPricesMan': asks,
            'basis': '핀.랜드(네이버페이 부동산) Npay 매물 호가, 중개사 중복 묶음',
        },
        'valuation': {
            'rebLowMan': 137000,
            'rebHighMan': 154000,
            'jeonseRatioText': '40~42%',
            'jeonseRatioPct': 41,
            'jeonseRatioBasis': '시세(한국부동산원 시세 2026.11.23 기준, 실거래 아님)',
        },
        'recentTrade': view59['recentTrade'],
        'peakTrade': view59['peakTrade'],
        'monthlyTrades': m35,
        'includedTypes': view59['includedTypes'],
        'jeonseTrades': j_m35,
        'locationAttributes': None,
        'canonicalId': 'naver:' + COMPLEX_NO,
        'note': ('영등포역 5분·2,462세대 2002년 준공. 전용 59.91㎡(85타입) 370세대 단일 타입. '
                 'Npay 매물 매매 8건(15억2,000~16억)·전세 1건(6억5,000), 단지 전체 매매 57·전세 12·월세 7건. '
                 '한국부동산원 시세 13억7,000~15억4,000(일반평균 14억5,500), 전세가율 40~42%. '
                 '2026-03·04에 8.5억·9.2억 직거래로 보이는 거래가 있어 이상치로 제외.'),
        'jeonseSummary': {
            'monthly': j_m35,
            'recentDepositMan': j_recent[-1]['medianDepositMan'] if j_recent else None,
            'recentMonth': j_recent[-1]['month'] if j_recent else None,
            'tradeCount3y': sum(m['count'] for m in j_m35),
            'outliers': [],
            'renewCount': sum(1 for r in jeonse_raw if r.get('isRenew')),
            'cancelled': jdrop['cancel'],
            'duplicates': jdrop['duplicate'],
            'rawCount': len(jeonse_raw),
            'basis': '핀.랜드 평형 전세 실거래(보증금, 계약일 기준) · 갱신계약 포함, 해제·중복 제외',
            'source': '네이버페이 부동산(핀.랜드) front-api complex/pyeong/realPrice/list tradeType=B1, 2026-12-01 수집',
        },
        'jeonse2021': j_ledger,
        'jeonse2021Meta': {
            'from': j_ledger[0]['d'] if j_ledger else None,
            'to': j_ledger[-1]['d'] if j_ledger else None,
            'count': len(j_ledger),
            'basis': '보증금(만원)·층 포함, 갱신계약(r=true) 구분',
            'source': 'fin.land.naver.com pyeong/realPrice/list complexNumber=3457 pyeongTypeNumber=1 tradeType=B1 (2026-12-01 수집)',
        },
    }

    data = json.load(open(DATA, encoding='utf-8'))
    data['complexes'] = [c for c in data['complexes'] if str(c['complexNo']) != COMPLEX_NO]
    data['complexes'].append(entry)
    data['meta']['complexCount'] = len(data['complexes'])
    data['meta']['dataVersion'] = '2026-12-01.1'
    data['meta']['fetchedAt'] = '2026-12-01T08:30:00+09:00'
    data['meta']['lastSuccessAt'] = '2026-12-01T08:30:00+09:00'
    note = ('13번째 단지 영등포푸르지오(complexNumber 3457, 영등포구 영등포동) 추가. '
            '전용 59.91㎡ 370세대, 매매 2021-01~2026-11 84건 수집(해제 0·이상치 2 제외 후 %d건), '
            '전세 2021-01~2026-11 %d건(중복 제외).' % (len(ledger), len(j_ledger)))
    if note not in data['meta'].setdefault('notes', []):
        data['meta']['notes'].append(note)
    data['meta'].setdefault('runLog', []).append({
        'runAt': '2026-12-01T08:30:00+09:00',
        'status': 'ok',
        'source': '삼성동 꾀꼬리 수동 갱신 (영등포푸르지오 59㎡ 추가)',
    })
    json.dump(data, open(DATA, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    print('매매', len(trades), '건', tdrop)
    print('35개월 매매', sum(m['count'] for m in m35), '건 · 최근', recent)
    print('최고가', peak_row['priceMan'] if peak_row else None, peak_row['date'] if peak_row else None)
    print('전세', len(j_clean), '건', jdrop, '· 최근', j_recent[-1] if j_recent else None)
    print('단지 수', len(data['complexes']))


if __name__ == '__main__':
    main()
