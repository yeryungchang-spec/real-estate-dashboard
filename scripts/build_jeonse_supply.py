#!/usr/bin/env python3
"""
data.json 확장 — ① 3개년 전세 실거래(raw/v3/jeonse.jsonl) ② 권역 입주예정물량·주택재고·인구

원천
  raw/v3/jeonse.jsonl : 네이버페이 부동산(핀.랜드) complex/pyeong/realPrice/list (tradeType=B1, 전세)
                        2024-01-01~2026-11-30, 평형(pyeongTypeNumber)별 보증금(만원)
  공개 통계           : 권역 12·24·36개월 입주예정(청약홈 공고·한국부동산원 입주예정물량정보),
                        주민등록 세대수(행정안전부 2026-10), 인구 1년 증감

산식
  전세 월별 중앙값 = 해당 평형군 유사 타입 거래 보증금 중앙값
  이상치 제외      = 직전 6개월 중위가의 70% 미만(매매와 동일 기준)
  공급부담률       = 향후 36개월 입주예정 세대수 / 지역 주민등록 세대수 × 100
"""
import json, os, statistics

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(BASE, 'raw', 'v3', 'jeonse.jsonl')
DATA = os.path.join(BASE, 'data.json')

MONTHS = []
y, m = 2024, 1
while (y, m) <= (2026, 11):
    MONTHS.append(f'{y}-{m:02d}')
    m += 1
    if m == 13:
        y, m = y + 1, 1

# 단지별 평형군 → 전세 수집 레코드(typeNum) 매핑. 같은 전용면적은 API가 한 평형으로 묶어 내려준다.
BANDS = {
    '122487': {'smallest': [1, 2]},
    '127424': {'smallest': [1]},
    '25901': {'smallest': [1, 2]},
    '22555': {'smallest': [1]},
    '103305': {'smallest': [1]},
    '131485': {'smallest': [1, 3]},
    '11337': {'smallest': [1]},
    '27576': {'smallest': [1]},
    '12473': {'smallest': [1]},
    '120522': {'smallest': [1, 3]},
    '109434': {'smallest': [1], 'type59': [3]},
    '121788': {'smallest': [1, 8, 9, 2]},
}

# 권역 입주예정물량 (2026-11 기준 향후 12/24/36개월, 청약홈 공고·한국부동산원 입주예정물량정보)
SUPPLY = {
    '영등포구': {
        'unitsNext12m': 124, 'unitsNext24m': 235, 'unitsNext36m': 1025,
        'stockHouseholds': 193191, 'population': 370516, 'populationChange1yPct': -0.4,
        'source': '청약로그ON(청약홈 입주자모집공고 공급세대, 2026.11 기준) · 행정안전부 주민등록 인구통계 2026.10',
        'note': '2027.06 서울대방 신혼희망타운 124세대, 2029.07 더샵 신길센트럴시티 477세대 등',
    },
    '동작구': {
        'unitsNext12m': 0, 'unitsNext24m': 170, 'unitsNext36m': 1087,
        'stockHouseholds': 186874, 'population': 369344, 'populationChange1yPct': -1.0,
        'source': '청약로그ON(청약홈 입주자모집공고 공급세대, 2026.11 기준) · 행정안전부 주민등록 인구통계 2026.10',
        'note': '12개월 내 입주 0세대, 2028.04 힐스테이트 이수역센트럴 170세대·수방사 공공분양 등 25~36개월 구간에 집중',
    },
    '강서구': {
        'unitsNext12m': 0, 'unitsNext24m': 272, 'unitsNext36m': 272,
        'stockHouseholds': 274996, 'population': 547816, 'populationChange1yPct': -0.4,
        'source': '청약로그ON(청약홈 입주자모집공고 공급세대, 2026.11 기준) · 행정안전부 주민등록 인구통계 2026.10',
        'note': '공고 기준 36개월 내 272세대뿐. 방화5재건축(1,657세대) 등 인허가 추정 물량은 미확정으로 제외',
    },
    '광명시': {
        'unitsNext12m': 4983, 'unitsNext24m': 4983, 'unitsNext36m': 6711,
        'stockHouseholds': 127735, 'population': 303602, 'populationChange1yPct': None,
        'source': '아공맵(한국부동산원 입주예정물량정보·청약홈, 2026-11-29 조사) · Ham 부동산차트 세대수 2026-11-09',
        'note': '2027.07 광명자이힐스테이트SKVIEW 2,878 · 2027.10 광명 롯데캐슬 시그니처 1,509 · 2027.11 유승한내들 라포레 444 등. 2028년 입주 예정 없음, 2029년 1,728',
    },
}


def read_raw():
    recs = []
    if not os.path.exists(RAW):
        return recs
    with open(RAW, encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line:
                recs.append(json.loads(line))
    return recs


def band_series(recs, nos):
    """평형군에 속한 레코드를 월별로 합치고, 매매와 같은 이상치 기준을 적용한다."""
    bucket = {mm: [] for mm in MONTHS}
    for r in recs:
        if r['typeNum'] not in nos:
            continue
        for mm, prices in (r.get('months') or {}).items():
            if mm in bucket:
                bucket[mm].extend(prices)
    outliers = []
    for i, mm in enumerate(MONTHS):
        prior = [p for pm in MONTHS[max(0, i - 6):i] for p in bucket[pm]]
        if len(prior) >= 3 and bucket[mm]:
            base = statistics.median(prior)
            keep = []
            for p in bucket[mm]:
                if p < base * 0.7:
                    outliers.append({'month': mm, 'depositMan': p, 'reason': '직전 6개월 중위가의 70% 미만'})
                else:
                    keep.append(p)
            bucket[mm] = keep
    rows = []
    for mm in MONTHS:
        ps = sorted(bucket[mm])
        rows.append({
            'month': mm,
            'count': len(ps),
            'medianDepositMan': round(statistics.median(ps)) if ps else None,
            'depositsMan': ps,
        })
    return rows, outliers


def main():
    data = json.load(open(DATA, encoding='utf-8'))
    recs = read_raw()
    by_no = {}
    for r in recs:
        by_no.setdefault(r['complexNo'], []).append(r)

    for c in data['complexes']:
        no = str(c['complexNo'])
        bands = BANDS.get(no, {'smallest': []})
        n_all = sum(r['n'] for r in by_no.get(no, []))
        renew_all = sum(r['renew'] for r in by_no.get(no, []))
        del_all = sum(r['del'] for r in by_no.get(no, []))
        dup_all = sum(r['dup'] for r in by_no.get(no, []))

        s_rows, s_out = band_series(by_no.get(no, []), bands.get('smallest', []))
        nonempty = [r for r in s_rows if r['count']]
        recent = nonempty[-1] if nonempty else None
        c['jeonseTrades'] = s_rows
        c['jeonseSummary'] = {
            'monthly': s_rows,
            'recentDepositMan': recent['medianDepositMan'] if recent else None,
            'recentMonth': recent['month'] if recent else None,
            'tradeCount3y': sum(r['count'] for r in s_rows),
            'outliers': s_out,
            'renewCount': renew_all,
            'cancelled': del_all,
            'duplicates': dup_all,
            'rawCount': n_all,
            'basis': '핀.랜드 평형군 전세 실거래(보증금, 계약일 기준) · 갱신계약 포함, 해제·중복 제외',
            'source': '네이버페이 부동산(핀.랜드) front-api complex/pyeong/realPrice/list tradeType=B1, 2026-11-30 수집',
        }
        if 'smallestType' in c:
            c['smallestType']['jeonseTrades'] = s_rows
            c['smallestType']['jeonseRecentDepositMan'] = recent['medianDepositMan'] if recent else None
        if 'type59' in c:
            t_rows, t_out = band_series(by_no.get(no, []), bands.get('type59', []))
            c['type59']['jeonseTrades'] = t_rows
            tn = [r for r in t_rows if r['count']]
            c['type59']['jeonseRecentDepositMan'] = tn[-1]['medianDepositMan'] if tn else None
            c['type59']['jeonseOutliers'] = t_out

    # 권역 공급·인구
    sp = data['macro'].setdefault('supply', {})
    sp['upcomingSupply'] = {
        'baseDate': '2026-11',
        'unit': '세대',
        'source': '청약홈 입주자모집공고(공급세대) · 한국부동산원 입주예정물량정보 · 아공맵·청약로그ON 정리',
        'note': '청약 공고 기준이라 재건축·재개발 조합원 몫은 빠져 실제 입주는 더 많을 수 있다. 광명은 인허가 추정이 아닌 공고·입주예정정보 기준.',
        'byRegion': {k: {kk: v[kk] for kk in ('unitsNext12m', 'unitsNext24m', 'unitsNext36m', 'source', 'note')}
                     for k, v in SUPPLY.items()},
    }
    sp['byRegion'] = sp.get('byRegion') or {}
    for k, v in SUPPLY.items():
        row = sp['byRegion'].setdefault(k, {})
        row['unitsNext12m'] = v['unitsNext12m']
        row['unitsNext24m'] = v['unitsNext24m']
        row['unitsNext36m'] = v['unitsNext36m']
        row['stockHouseholds'] = v['stockHouseholds']
        row['burdenRatePct'] = round(v['unitsNext36m'] / v['stockHouseholds'] * 100, 2)
        row['supplySource'] = v['source']
        if row.get('unsoldChangeMoMPct') is None:
            row['unsoldChangeMoMPct'] = None
    sp['burdenFormula'] = '향후 36개월 입주예정 세대수 / 지역 주민등록 세대수 × 100'
    pop = data['macro'].setdefault('population', {})
    pop['byRegion'] = pop.get('byRegion') or {}
    pop['details'] = {}
    for k, v in SUPPLY.items():
        pop['details'][k] = {
            'population': v['population'],
            'households': v['stockHouseholds'],
            'populationChange1yPct': v['populationChange1yPct'],
            'baseDate': '2026-10',
            'source': '행정안전부 주민등록 인구통계(2026.10말) · 우아인구·쏘세요 정리',
        }

    data['meta']['dataVersion'] = '2026-11-30.6'
    data['meta']['coverage'] = data['meta'].get('coverage', {})
    data['meta']['coverage']['jeonseMonths'] = '2024-01~2026-11'
    src = data['meta'].get('sources') or []
    if src and isinstance(src[0], str):
        src = list(dict.fromkeys(src + [
            '네이버페이 부동산(핀.랜드) 평형별 전세 실거래 API(tradeType=B1)',
            '청약홈 입주자모집공고·한국부동산원 입주예정물량정보',
            '행정안전부 주민등록 인구통계(2026.10)']))
        data['meta']['sources'] = src
    json.dump(data, open(DATA, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    print('complexes', len(data['complexes']))
    for c in data['complexes']:
        s = c.get('jeonseSummary') or {}
        print(f"{c['complexNo']:>7} {c['name'][:16]:<18} 전세3y={s.get('tradeCount3y'):>4} 최근={s.get('recentMonth')} {s.get('recentDepositMan')} "
              f"raw={s.get('rawCount')} renew={s.get('renewCount')} out={len(s.get('outliers') or [])}")
    for k, v in sp['byRegion'].items():
        if v.get('burdenRatePct') is not None:
            print(f"  {k}: 36개월 {v['unitsNext36m']}세대 / 재고 {v['stockHouseholds']} → 부담률 {v['burdenRatePct']}%")


if __name__ == '__main__':
    main()
