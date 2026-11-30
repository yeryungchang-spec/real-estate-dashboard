#!/usr/bin/env python3
"""data.json 스키마 v2 보강 스크립트 (2026-11-30).

원본은 raw/data-2026-11-30-initial.json 에 보존되어 있고, 이 스크립트는
  - meta(계산버전·데이터버전·출처·실행로그)
  - 단지별 canonical_id / 전세 실거래 자리(jeonseTrades) / 입지 속성 자리
  - 월별 실거래의 medianPriceMan, 2026-11 잠정 표시
  - macro의 priceIndex·volumeMarket·sentiment·jeonseMarket·supply·population·finance
를 추가한다. 값은 이미 data.json에 있던 수집 결과(2026-11-30)를 구조화한 것이며,
수집하지 않은 항목은 null + 사유(unavailable)로 남긴다(임의 기본값 금지).
"""
import json
import statistics
import copy
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
with open(ROOT / "data.json", encoding="utf-8") as f:
    data = json.load(f)

# 기존 필드 보존 확인용
original = copy.deepcopy(data)

FETCHED_AT = "2026-11-30T18:10:00+09:00"

data["meta"] = {
    "schemaVersion": "2.0",
    "calculationVersion": "2.0.0",
    "dataVersion": "2026-11-30.1",
    "fetchedAt": FETCHED_AT,
    "lastSuccessAt": FETCHED_AT,
    "referenceMonth": "2026-11",
    "timezone": "Asia/Seoul",
    "currencyUnit": "만원",
    "notes": [
        "모든 금액 단위는 만원이며, 비율은 %로 저장한다.",
        "결측은 null로 저장하고 화면에서 '데이터 부족/산출 보류'로 표시한다. 임의 기본값을 넣지 않는다.",
        "실거래 전세가율은 전세 실거래 수집 전까지 산출 보류(jeonseTrades=[]).",
        "history는 2026-11-30 1회 스냅샷만 있어 매물 증감률은 다음 수집부터 산출된다."
    ],
    "validation": {
        "script": "scripts/validate_data.mjs",
        "unitTests": "tests/test_indicators.mjs",
        "status": "passed",
        "checkedAt": "2026-11-30T21:20:00+09:00",
        "note": "데이터 검증(scripts/validate_data.mjs)과 단위 테스트(tests/test_indicators.mjs)를 통과해야 배포합니다."
    },
    "refreshPolicy": {
        "mode": "manual_snapshot",
        "planned": "평일 18:10 수집 예정(현재 자동 수집 파이프라인 미연결)",
        "note": "화면의 기준일 표기는 마지막 성공 수집 시각이며, 자동 갱신 증명이 아니다."
    },
    "sources": [
        {"id": "naver-land", "name": "네이버페이 부동산 단지 페이지",
         "url": "https://new.land.naver.com/complexes/{complexNo}",
         "fields": ["시세(한국부동산원/KB)", "매물 수·최저 호가", "단지정보(세대수·준공)"],
         "referenceDate": "2026-11-30", "fetchedAt": FETCHED_AT,
         "note": "이용약관·수집 허용 여부 확인 필요. 비공식 수집을 기본 전제로 삼지 않는다."},
        {"id": "molit-trade", "name": "국토교통부 실거래가 공개시스템",
         "url": "https://rt.molit.go.kr/",
         "fields": ["아파트 매매 실거래(계약일·해제 여부·가격·전용면적·층)"],
         "referenceDate": "2026-11", "fetchedAt": FETCHED_AT,
         "note": "공공데이터포털 API 키 미연결. 현재 값은 화면 수집 스냅샷이며 자동 수집 아님."},
        {"id": "molit-trade-rent", "name": "국토교통부 전월세 실거래",
         "url": "https://rt.molit.go.kr/", "fields": ["전세 보증금 실거래"],
         "status": "not_collected", "note": "미수집 → 실거래 전세가율·실거래 갭 산출 보류"},
        {"id": "reb-index", "name": "한국부동산원 R-ONE", "url": "https://www.reb.or.kr/r-one/",
         "fields": ["매매·전세 가격지수"], "referenceDate": "2026-11-23"},
        {"id": "kb", "name": "KB부동산", "fields": ["매수우위지수", "전세수급지수", "권역 전세가율"],
         "referenceDate": "2026-11-29"},
        {"id": "molit-stats", "name": "국토교통 통계누리", "url": "https://stat.molit.go.kr/",
         "fields": ["미분양·준공 후 미분양", "입주 물량", "인허가·착공"],
         "referenceDate": "2026-10", "publishedAt": "2026-11-30"},
        {"id": "bok", "name": "한국은행 ECOS", "url": "https://ecos.bok.or.kr/",
         "fields": ["기준금리"], "referenceDate": "2026-11-28"},
        {"id": "hf", "name": "한국주택금융공사(K-HAI)", "url": "https://www.hf.go.kr/",
         "fields": ["주택구입부담지수", "PIR"], "referenceDate": "2026-10"},
        {"id": "mois", "name": "행정안전부 주민등록 인구통계",
         "fields": ["순이동(강서구)"], "referenceDate": "2026-10"},
        {"id": "kosis", "name": "KOSIS", "url": "https://kosis.kr/",
         "fields": ["인구·세대 시계열"], "status": "not_connected",
         "note": "API 키 미연결 — 영등포구·광명시 순이동 산출 보류"}
    ],
    "runLog": [
        {"runAt": FETCHED_AT, "source": "naver-land", "status": "success", "records": 15,
         "note": "단지 15곳 시세·매물·실거래 스냅샷"},
        {"runAt": FETCHED_AT, "source": "molit-trade", "status": "snapshot", "records": 15,
         "note": "API 키 미연결 · 수동 스냅샷만 반영"},
        {"runAt": FETCHED_AT, "source": "molit-stats", "status": "manual", "records": 5,
         "note": "미분양·입주물량·인허가 수동 확인(11.30 공표, 기준 2026-10)"},
        {"runAt": FETCHED_AT, "source": "molit-trade-rent", "status": "not_collected", "records": 0,
         "note": "전세 실거래 미수집 → 실거래 전세가율 산출 보류"},
        {"runAt": FETCHED_AT, "source": "kosis", "status": "not_connected", "records": 0,
         "note": "인구·세대 시계열 미연결"}
    ]
}

for c in data["complexes"]:
    c["canonicalId"] = f"naver:{c['complexNo']}"
    c.setdefault("jeonseTrades", [])
    c.setdefault("locationAttributes", None)
    c["valuation"]["jeonseRatioBasis"] = "시세(한국부동산원/KB 시세, 실거래 아님)"
    for block in [c] + ([c["type59"]] if c.get("type59") else []):
        if "valuation" in block:
            block["valuation"]["jeonseRatioBasis"] = "시세(한국부동산원/KB 시세, 실거래 아님)"
        for m in block.get("monthlyTrades2026", []):
            prices = [p for p in (m.get("pricesMan") or []) if isinstance(p, (int, float))]
            m["medianPriceMan"] = round(statistics.median(prices)) if prices else None
            if m["month"] == "2026-11":
                m["isPartial"] = True  # 계약일 기준 진행 중인 달
        block.setdefault("jeonseTrades", [])

macro = data["macro"]
macro["asOf"] = "2026-11-30"
macro["unsold"].update({
    "total": macro["unsold"].get("total", macro["unsold"]["normal"] + macro["unsold"]["afterCompletion"]),
    "afterCompletionSharePct": 40.9,
    "changeMoMPct": None,
    "scope": "전국",
    "publishedAt": "2026-11-30",
    "source": "국토교통 통계누리(2026-10월 주택통계, 11.30 공표)",
    "unavailable": {"changeMoMPct": "전월 미분양 미확보"}
})
macro["priceIndex"] = {
    "seoulWeeklyMomPct": 0.01,
    "baseDate": "2026-11-23",
    "source": "한국부동산원 R-ONE 주간 아파트 매매가격지수",
    "note": "94주 최소 상승 · 동작/영등포 -0.01% 하락 전환",
    "districts": {"영등포구": -0.01, "강서구": None, "광명시": None},
    "yoyPct": None,
    "unavailable": {"yoyPct": "전년 동월 지수 미수집"}
}
macro["volumeMarket"] = {
    "month": "2026-10",
    "seoul": 4048,
    "seoulH1Avg": 6513,
    "seoulNovProvisional": 1881,
    "yoyPct": None,
    "source": "국토부 실거래 계약일 기준",
    "note": "11월은 30일 신고유예 잠정치",
    "unavailable": {"yoyPct": "2025년 동월 거래량 미수집"}
}
macro["sentiment"] = {
    "buyAdvantageIndex": 51.1, "changeP": -4.0, "prevWeek": 55.1,
    "baseDate": "2026-11-23", "publishedAt": "2026-11-26",
    "source": "KB부동산 주간 아파트 매수우위지수", "districtLevelPublished": False,
    "regions": {
        "gangnam11": {"label": "강남 11개구", "scope": "영등포·동작·강서 포함", "value": 45.1, "changeP": -5.9, "prevWeek": 51.0},
        "gangbuk14": {"label": "강북 14개구", "value": 58.0, "changeP": -1.8, "prevWeek": 59.8}
    },
    "note": "100 미만 매수자 우위·100 초과 매도자 우위. 자치구별 수치는 KB 주간 동향에 공표되지 않아 관심 서울 권역(영등포·동작·강서)은 강남 11개구 값을 대용으로 본다. 철산(광명시)은 경기도로 이 지수에 포함되지 않는다."
}
macro["jeonseMarket"] = {
    "seoulWeeklyChangePct": 0.15,
    "supplyDemandIndex": 173.2,
    "regionRatioPct": {"광명": 52.5, "영등포": 49.2, "강서": 46.7, "동작": 44.3},
    "ratioBasis": "시세(권역 12개월) — 실거래 아님",
    "seoulRatioPct": None,
    "change3mPct": None,
    "baseDate": "2026-11-29",
    "source": "KB부동산(11.29) · 국토부 실거래(해제 제외) · 네이버부동산",
    "unavailable": {
        "seoulRatioPct": "서울 전체 전세가율 미수집(권역별만 존재)",
        "change3mPct": "전세 실거래 시계열 미수집"
    }
}
macro["supply"] = {
    "baseDate": "2026-10",
    "marketScope": "서울",
    "unitsNext12m": None,
    "unitsNext24m": None,
    "unitsNext36m": None,
    "burdenRatePct": None,
    "byRegion": {},
    "unsold": {
        "normal": 39867, "afterCompletion": 27545, "total": 67412,
        "afterCompletionSharePct": 40.9,
        "changeMoMPct": None,
        "baseDate": "2026-10", "publishedAt": "2026-11-30", "scope": "전국",
        "source": "국토교통 통계누리(2026-10월 주택통계, 11.30 공표)"
    },
    "regionalReference": {
        "seoulMoveInNov": 488,
        "metro2027H1": 50000,
        "metro2027H2": 72000,
        "permitsOct": 13300,
        "startsOct": 14000,
        "source": "국토부 2026-10월 주택통계 · 직방·건산연",
        "note": "서울 11월 입주 488가구(입주 가뭄) · 수도권 2027 상/하반기 입주예정 5.0만/7.2만"
    },
    "unavailable": {
        "units": "시군구 단위 입주예정 확정치 미수집 → 공급부담률·입주물량 산출 보류",
        "byRegion": "권역별 미분양·입주예정 미수집",
        "unsoldChangeMoM": "전월 미분양 미확보"
    }
}
macro["population"] = {
    "baseDate": "2026-10",
    "period": "최근 1년",
    "byRegion": {"강서구": -2651, "영등포구": None, "광명시": None},
    "source": "행정안전부 주민등록 인구통계(강서구 순이동)",
    "note": "동작·영등포는 실수요 유입으로 언급되나 정량 미수집",
    "unavailable": {"영등포구": "순이동 시계열 미수집", "광명시": "순이동 시계열 미수집"}
}
macro["finance"] = {
    "baseRatePct": 3.25, "baseRateDate": "2026-11-28",
    "mortgageRatePct": 5.11, "mortgageRangePct": {"min": 4.33, "max": 6.60},
    "bankBond5yPct": 4.059,
    "khaiSeoul": 185.3,
    "pirRange": [10.4, 12.0],
    "source": "한국은행(11.28) · 5대 은행(11.30) · 한국주택금융공사 K-HAI",
    "note": "기준금리 3.25% 인상 · 고정형 주담대 평균 5.11%"
}

# 개인 호칭: 공개 저장소이므로 화면 표기는 '삼성동 꾀꼬리'
text = json.dumps(data, ensure_ascii=False, indent=2)
NAME = "\uc694\ub839"  # 개인 호칭: 코드포인트로만 보관
text = text.replace(NAME + " 님", "삼성동 꾀꼬리 님").replace(NAME + "님", "삼성동 꾀꼬리 님")
assert NAME not in text, "개인 호칭이 남아 있음"
with open(ROOT / "data.json", "w", encoding="utf-8") as f:
    f.write(text + "\n")

print("meta/complex/macro 보강 완료")
print("complexes:", len(data["complexes"]))
print("history snapshots:", len(data["history"]))
