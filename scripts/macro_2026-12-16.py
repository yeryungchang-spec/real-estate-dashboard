#!/usr/bin/env python3
"""2026-12-16 매크로·선행지표 갱신 (수요일: 11월 코픽스 3.74% 반영 은행권 주담대 변동금리 +0.12%p 인상 개시, 코스피 5,039.69(+0.59%) 반등 마감, 관심단지 호가-실거래 괴리 재계산)"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data.json"
NOW = "2026-12-16T18:06:00+09:00"

data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
m = data["macro"]
s = m["sectors"]

def met(i, label):
    return next((x for x in s[i]["metrics"] if x.get("label") == label), None)

# ---- ① 시장의 방향 ----
s[0]["status"] = "buyer"
s[0]["badge"] = "부동산원 -0.05% ↔ KB +0.04% · 매수우위 44.4 · KB 서울 전망 97.0(100 하회)"
s[0]["verdict"] = (
    "주간지표는 12월 1주(12.07 기준, 다음 부동산원·KB 발표 12.17 내일)가 최신입니다. "
    "어제(12.15) 공시된 11월 신규취급액 코픽스(3.74%, +0.12%p)가 오늘(12.16)부터 은행권 변동형 주담대 금리에 반영돼 "
    "KB국민(4.97~6.37%)·우리(5.25~6.45%) 등 변동금리가 일제히 +0.12%p 올랐습니다. "
    "코스피는 장 초반 외국인 매도세로 4,872선(-2.74%)까지 밀렸으나 기관(+2,156억)·기타법인(+9,242억) 유입으로 5,039.69(+0.59%)로 반등 마감했습니다. "
    "서울 아파트 매물 적체(8.4만~8.5만 건)와 대출금리 부담이 겹쳐 관망세와 선별 급매 흐름이 이어지고 있습니다."
)
s[0]["sourceTag"] = (
    "한국부동산원 12월 1주 주간(12.10 발표, 다음 12.17) · KB부동산 주간(12.07) · KB주택시장리뷰(12.14) · "
    "은행연합회 11월 코픽스 반영 주담대 금리(12.16) · KRX 코스피 마감(12.16)"
)

# ---- ③ 전세와 매매 ----
j_vals = []
j_zero = 0
for c in data["complexes"]:
    v = c["type59"] if str(c["complexNo"]) == "109434" and c.get("type59") else c
    j = (v.get("listings") or {}).get("smallestJeonse")
    if j is None:
        continue
    j_vals.append(j)
    if j == 0:
        j_zero += 1

j_min = min(j_vals) if j_vals else 0
j_max = max(j_vals) if j_vals else 0
j_sum = sum(j_vals)

s[2]["badge"] = f"전세 강세 지속 · 오늘 전세 매물 {j_sum}건 · 12월 전세 계약 28건"
m2_cnt = met(2, "관심단지 전세 매물(59㎡)")
if m2_cnt:
    m2_cnt["value"] = f"{j_min}~{j_max}건"
    m2_cnt["sub"] = (
        f"오늘 59㎡ 밴드 전세 매물 합계 {j_sum}건 · 0건 {j_zero}곳 · 전일(85건) 대비 +5건"
        "(래미안에스티움 0→1·강서힐스테이트 6→7·DMC파크뷰자이 1→2·휘경SK뷰 3→4·쌍용 0→1)"
    )

m2_dec = met(2, "12월 갱신 계약(59㎡)")
if m2_dec:
    m2_dec["value"] = "28건"
    m2_dec["sub"] = "12.01~12.14 관심단지 59㎡ 밴드 전세 실거래 28건(신규 반영: 우장산힐스테이트 12.12 9층 6억8,000·DMC파크뷰자이 12.14 8층 7억·쌍용 12.12 11층 5억 등)"

# ---- ④ 매수 적정 가격 ----
gaps_min = []
gaps_med = []
for c in data["complexes"]:
    v = c["type59"] if str(c["complexNo"]) == "109434" and c.get("type59") else c
    l = v.get("listings") or {}
    rt = (v.get("recentTrade") or {}).get("priceMan")
    if not rt:
        continue
    if l.get("minAskMan"):
        gaps_min.append(((l["minAskMan"] - rt) / rt) * 100)
    if l.get("medianAskMan"):
        gaps_med.append(((l["medianAskMan"] - rt) / rt) * 100)

rng = lambda a: f"{min(a):.1f}% ~ +{max(a):.1f}%"
m3_min = met(3, "최저 호가-실거래 괴리")
if m3_min and gaps_min:
    m3_min["value"] = rng(gaps_min)
m3_med = met(3, "중위 호가 괴리")
if m3_med and gaps_med:
    m3_med["value"] = rng(gaps_med)

if gaps_min and gaps_med:
    s[3]["badge"] = f"최저 호가 {rng(gaps_min)} · 중위 {rng(gaps_med)} · 급매 소진·보합"
    s[3]["verdict"] = (
        f"오늘 호가 기준 최저 호가가 최근 실거래(59㎡ 밴드 중위)보다 {min(gaps_min):.1f}% 낮은 단지부터 +{max(gaps_min):.1f}% 높은 단지까지 분포해 있고, "
        f"중위 호가는 {min(gaps_med):.1f}% ~ +{max(gaps_med):.1f}% 구간입니다. "
        "오늘은 최저 매매 호가가 내려간 단지가 없었고, 철산센트럴푸르지오는 전일 13억7,000만 원 매물이 빠지며 13억8,000만 원(+1,000)으로 돌아왔습니다. "
        "매물 수는 e편한세상센트레빌(10→11)·쌍용(11→12)이 1건씩 늘었고, 우장산 아이파크 e-편한세상(13→12)·DMC래미안e편한세상(12→11)이 1건씩 줄었습니다. "
        "12월 매매 실거래는 철산푸르지오하늘채(12.03 24층 12억3,000)·양평현대6차(12.02 10층 14억2,000) 2건이 잡혀 있습니다. 급매만 선별해 5~8% 협상하는 접근을 유지합니다."
    )

# ---- ⑥ 금융 및 거시경제 ----
s[5]["status"] = "caution"
s[5]["badge"] = "기준 3.25% · 11월 코픽스 3.74% 반영 주담대 +0.12%p · 코스피 5,039.69(+0.59%)"
s[5]["verdict"] = (
    "오늘(12.16)부터 11월 신규취급액 코픽스(3.74%, +0.12%p)가 은행권 변동형 주담대 금리에 반영돼 KB국민(4.97~6.37%)·우리(5.25~6.45%) 등이 일제히 0.12%p 올랐습니다. "
    "5대 은행 주담대 금리는 고정형 4.27~6.24%, 변동형 4.47~6.63%로 변동형 역전이 더 벌어졌습니다. "
    "코스피는 장 초반 외국인 매도로 4,872선까지 밀렸다가 기관(+2,156억)·기타법인(+9,242억) 유입으로 5,039.69(+0.59%) 반등 마감했습니다."
)

m["finance"]["mortgageVariablePct"] = 4.47
m["finance"]["mortgageFixedPct"] = 4.27
m["finance"]["mortgageRangePct"] = {"min": 4.27, "max": 6.63}
m["finance"]["source"] = (
    "은행연합회 11월 코픽스(3.74%) 반영 5대 은행 주담대 고시(12.16) · 금융투자협회 금융채(12.11) · 한국은행 기준금리(3.25%) · KRX 마감(12.16)"
)
m["finance"]["note"] = (
    "기준금리 3.25% · 미 연준 12.09 FOMC 0.25%p 인상(4.00~4.25%) · 11월 신규취급액 코픽스 3.74%(+0.12%p) 오늘(12.16) 주담대 반영 · "
    "12.16 KB국민 변동 4.97~6.37% / 우리 변동 5.25~6.45%(내일 12.17부터 주기형 우대 확대 최저 4.84%) · 코스피 5,039.69(+0.59%)"
)

# ---- overall ----
m["overallVerdict"]["signal"] = "관망 · 선별 급매 협상"
m["overallVerdict"]["tone"] = "neutral"
m["overallVerdict"]["summary"] = (
    "오늘(12.16)부터 11월 코픽스(3.74%, +0.12%p) 상승분이 시중은행 변동형 주담대 금리에 반영되며 대출 부담이 한 단계 더 올라갔습니다(KB국민 4.97~6.37%·우리 5.25~6.45%). "
    "코스피는 장중 4,872선 급락 뒤 기관·기타법인 매수세로 5,039.69(+0.59%) 반등 마감했습니다. "
    "관심단지에서는 철산센트럴푸르지오 최저 호가가 13억7,000→13억8,000만 원으로 복귀했고 그 외 최저 호가 변동은 없었습니다. "
    f"전세는 59㎡ 밴드 매물이 {j_sum}건(+5건)으로 소폭 늘었지만 12월 계약이 28건까지 쌓이며 강세가 이어집니다. 급매만 선별해 5~8% 협상하는 판단을 유지합니다."
)
m["overallVerdict"]["asOf"] = "2026-12-16"
m["updatedAt"] = NOW
m["asOf"] = "2026-12-16"

m["collectionNote"] = (
    "2026-12-16 18:06 수집: 32개 단지번호 매매·전세·월세 매물·호가(핀.랜드 Npay)와 59㎡ 밴드 51개 평형 타입의 실거래(2026-11-01~12-16, 매매·전세)를 web_fetch로 재조회. "
    "12월 매매 철산푸르지오하늘채(12-03 123,000) 신규 확인, 12월 전세 우장산힐스테이트·DMC파크뷰자이·쌍용 등 추가 반영. "
    "163360·174562·184737은 8일 연속 호가 API 빈 응답으로 12-09 값 유지. 12.16 주담대 변동금리 +0.12%p 인상·코스피 5,039.69 반영."
)

data["meta"].setdefault("notes", []).append(
    "2026-12-16 수집: 32개 단지번호 전 타입 조회 및 59㎡ 밴드 51개 평형 타입 × 매매·전세 실거래(2026-11-01~12-16) 재조회. "
    "최저 매매 호가 변동: 122487 철산센트럴푸르지오 137,000→138,000(+1,000). 전세 매물 85→90건. "
    "12월 매매 철산푸르지오하늘채(12-03 24층 123,000) 및 12월 전세 3건 추가 반영."
)

DATA_PATH.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print("macro updated", data["meta"]["dataVersion"], "| 전세매물", j_sum, "건", j_min, "~", j_max, "| 0건", j_zero, "곳")
