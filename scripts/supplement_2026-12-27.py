#!/usr/bin/env python3
"""2026-12-27 보완 수집 반영 (dataVersion 2026-12-27.2)

asking-price API가 누락한 평형대를 fin.land.naver.com 실제 매물 페이지(면적 필터)에서
보완 수집한 결과(raw/2026-12-27/supplement-live-pages-2026-12-27.json)를 data.json에 반영한다.

- 127424 59.98B(83B, pyn 2) 매매 6건
- 108064 59㎡대 미수집 4타입 중 83A-2·83A-5 매매 12건·전세 2건 (82A-6·84A-7은 0건)
- 174562 59㎡대 전세 7건·월세 4건 (매매 0건)
- 184737 59㎡대 매매 4건·전세 3건
- 163360 59㎡대 매매 56건·전세 10건·월세 11건
- 2985 82.19㎡ 매매 0건(품귀) 확인 (변경 없음)
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data.json"
SUP_PATH = ROOT / "raw" / "2026-12-27" / "supplement-live-pages-2026-12-27.json"
OUT_PATH = ROOT / "raw" / "2026-12-27" / "supplement-changes.json"
NOW = "2026-12-27T19:35:00+09:00"
TODAY = "2026-12-27"
NEW_VERSION = "2026-12-27.2"


def median(s):
    if not s:
        return None
    n = len(s)
    return s[n // 2] if n % 2 else round((s[n // 2 - 1] + s[n // 2]) / 2)


def parse_price_man(txt):
    m = re.search(r"(\d+)억(?:\s*(\d{1,3}(?:,\d{3})?))?", txt)
    if not m:
        return None
    eok = int(m.group(1))
    man = int(m.group(2).replace(",", "")) if m.group(2) else 0
    return eok * 10000 + man


def trade_of(text):
    if text.startswith("매매"):
        return "A1"
    if text.startswith("전세"):
        return "B1"
    if text.startswith("월세"):
        return "B2"
    return "ETC"


def rows_for(no, c):
    if no == "163360":
        ov = c.get("repPriceOverridesMan") or {}
        out = []
        for line in c["rows"]:
            dong, ptype, typ, fl, dr, rel, art = line.split("|")
            tr = trade_of(ptype)
            pm = ov.get(art)
            if pm is None and tr != "B2":
                pm = parse_price_man(ptype)
            out.append({"articleNo": art, "trade": tr, "type": typ, "dong": dong, "floor": fl, "dir": dr,
                        "realtors": int(rel), "priceMan": pm, "priceText": ptype})
        return out
    return list(c.get("rows") or [])


data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
sup = json.loads(SUP_PATH.read_text(encoding="utf-8"))

changes = []
for no, c in sup["complexes"].items():
    cc = next(x for x in data["complexes"] if str(x["complexNo"]) == no)
    L = cc["listings"]
    rows = rows_for(no, c)
    a1 = sorted(r["priceMan"] for r in rows if r["trade"] == "A1" and r.get("priceMan"))
    b1 = sorted(r["priceMan"] for r in rows if r["trade"] == "B1" and r.get("priceMan"))
    b2 = [r for r in rows if r["trade"] == "B2"]

    before = {
        "smallestDeal": L.get("smallestDeal"), "minAskMan": L.get("minAskMan"), "medianAskMan": L.get("medianAskMan"),
        "maxAskMan": L.get("maxAskMan"), "smallestJeonse": L.get("smallestJeonse"), "minJeonseAskMan": L.get("minJeonseAskMan"),
        "wolseCount": L.get("wolseCount"), "totalDeal": L.get("totalDeal"), "totalJeonse": L.get("totalJeonse"), "totalWolse": L.get("totalWolse"),
    }

    if no != "2985":
        asks = sorted(list(L.get("asks") or []) + a1)
        dep = sorted(list(L.get("jeonseAsks") or []) + b1)
        L["asks"] = asks
        L["askPricesMan"] = list(asks)
        L["smallestDeal"] = len(asks)
        L["minAskMan"] = asks[0] if asks else None
        L["medianAskMan"] = median(asks)
        L["maxAskMan"] = asks[-1] if asks else None
        L["jeonseAsks"] = dep
        L["smallestJeonse"] = len(dep)
        L["minJeonseAskMan"] = dep[0] if dep else None
        L["wolseCount"] = (L.get("wolseCount") or 0) + len(b2)

    tot = c.get("complexTotals") or {}
    if "deal" in tot:
        L["totalDeal"] = tot["deal"]
    if "jeonse" in tot:
        L["totalJeonse"] = tot["jeonse"]
    if "wolse" in tot:
        L["totalWolse"] = tot["wolse"]

    # 보완 수집 이력 (재현 가능하게 원본 article 단위로 남김)
    if rows:
        L["supplement"] = {
            "date": TODAY,
            "dataVersion": NEW_VERSION,
            "source": "fin.land.naver.com 단지 매물 탭(면적 필터) 실제 매물 페이지",
            "unit": "네이버 부동산 UI 중복 묶음의 대표 매물 1건(articleNumber=content_id) — asking-price API와 같은 기사 단위",
            "missingBand": c.get("missingBand"),
            "articleCount": len(rows),
            "articles": [
                {k: r.get(k) for k in ("articleNo", "trade", "type", "exclusiveM2", "dong", "floor", "dir", "realtors", "priceMan", "priceText")}
                for r in rows
            ],
        }
    else:
        L["supplement"] = {
            "date": TODAY,
            "dataVersion": NEW_VERSION,
            "source": "fin.land.naver.com 단지 매물 탭 실제 매물 페이지",
            "missingBand": c.get("missingBand"),
            "articleCount": 0,
            "note": c.get("note"),
        }

    after = {
        "smallestDeal": L.get("smallestDeal"), "minAskMan": L.get("minAskMan"), "medianAskMan": L.get("medianAskMan"),
        "maxAskMan": L.get("maxAskMan"), "smallestJeonse": L.get("smallestJeonse"), "minJeonseAskMan": L.get("minJeonseAskMan"),
        "wolseCount": L.get("wolseCount"), "totalDeal": L.get("totalDeal"), "totalJeonse": L.get("totalJeonse"), "totalWolse": L.get("totalWolse"),
    }
    changes.append({"no": no, "name": cc["name"], "before": before, "after": after, "added": {"A1": len(a1), "B1": len(b1), "B2": len(b2)}})

    # top note
    note_add = {
        "127424": " 2026-12-27 실제 매물 페이지 보완: 59.98B(83B) 매매 6건 복구(최저 110동 16/36층 남서향 13억 2670404319·중개사 23곳 묶음, 109동 20/27층 14억9,000 2670388777 등) → 59.98A+B 합산 매매 28건·최저 13억·중위 14억7,500·최고 15억5,000, 전세 2건(최저 7억), 월세 3건. 단지 전체 매매 43·전세 3·월세 5건.",
        "108064": " 2026-12-27 실제 매물 페이지 보완: 미수집 4타입 중 83A-2 매매 5건·전세 2건, 83A-5 매매 7건 확인(82A-6·84A-7은 0건) → 59㎡ 밴드 합산 매매 25건·최저 14억2,000·중위 15억·최고 16억6,000, 전세 7건(최저 7억), 월세 8건. 단지 전체 매매 154·전세 34·월세 25건.",
        "174562": " 2026-12-27 실제 매물 페이지 보완: 59㎡ 밴드 매매 0건(품귀 유지)·전세 7건(7억3,000~7억8,000)·월세 4건 확인(매매 10건은 모두 84.95~102.93㎡). 단지 전체 매매 10·전세 25·월세 15건.",
        "184737": " 2026-12-27 실제 매물 페이지 보완: 59㎡ 밴드 매매 4건(13억~15억, 최저 301동 1/4층 13억 2669965257)·전세 3건(6억8,000~7억5,000) 확인 → 매매 매물이 생겨 3상태 배지 품귀→적체. 단지 전체 매매 11·전세 8·월세 2건.",
        "163360": " 2026-12-27 실제 매물 페이지 보완: 59㎡ 밴드 매매 56건(최저 128동 8/12층 14억4,500·중위 15억5,000·최고 17억4,000)·전세 10건(6억5,000~7억5,000)·월세 11건 확인 → 매매 매물이 생겨 3상태 배지 품귀→소화(2026-10월 거래 1건이 3개월 창에 잡혀 소화·소화 느림). 단지 전체 매매 149·전세 40·월세 52건(단기 1건 별도).",
        "2985": " 2026-12-27 실제 매물 페이지 확인: 단지 전체 매매 12건·월세 2건 모두 117㎡(전용94.75)·136㎡(전용114.96)로 82.19㎡(105타입) 매물 0건(품귀) 확인, 전세 0건.",
    }[no]
    if "2026-12-27 실제 매물 페이지" not in (cc.get("note") or ""):
        cc["note"] = (cc.get("note") or "").rstrip() + note_add

    # stale wolseNote 정리
    if "wolseNote" in L:
        if no == "2985":
            L["wolseNote"] = "2026-12-27 실제 매물 페이지 확인: 단지 전체 월세 2건 모두 117㎡(전용94.75), 82.19㎡ 월세 0건"
        elif no == "108064":
            L["wolseNote"] = "2026-12-27 실제 매물 페이지 확인: 미수집 4타입 월세 0건(기존 3타입 8건 유지)"
        else:
            L["wolseNote"] = f"2026-12-27 실제 매물 페이지 보완: 59㎡대 월세 {len(b2)}건 확인"

# history 2026-12-27 스냅샷 갱신
snap = next((h for h in data["history"] if h.get("date") == TODAY), None)
for ch in changes:
    no = ch["no"]
    cc = next(x for x in data["complexes"] if str(x["complexNo"]) == no)
    v = cc["type59"] if no == "109434" and cc.get("type59") else cc
    L = v["listings"]
    if snap is not None:
        snap["complexes"][no] = {
            "smallestDeal": L.get("smallestDeal"),
            "totalDeal": L.get("totalDeal"),
            "minAskMan": L.get("minAskMan"),
            "minJeonseAskMan": L.get("minJeonseAskMan"),
        }

# meta
data["updatedAt"] = NOW
meta = data["meta"]
meta["dataVersion"] = NEW_VERSION
meta["updatedAt"] = NOW
meta["supplementedAt"] = NOW
meta.setdefault("validation", {})["checkedAt"] = NOW

meta.setdefault("notes", []).append(
    "2026-12-27 보완 수집(2026-12-27.2): asking-price API가 {} 빈 응답·누락을 낸 평형대를 fin.land.naver.com 실제 매물 페이지(면적 필터)에서 다시 조회해 복구. "
    "127424 59.98B(83B) 매매 6건(최저 110동 16/36층 남서향 13억 2670404319, 그룹 13억~14억5,000·중개사 23곳), "
    "108064 59㎡대 미수집 4타입 중 83A-2(매매 5·전세 2)·83A-5(매매 7) 확인(82A-6·84A-7 0건), "
    "174562 59㎡대 전세 7건·월세 4건(매매 0건), 184737 59㎡대 매매 4건·전세 3건, 163360 59㎡대 매매 56건·전세 10건·월세 11건, "
    "2985 82.19㎡ 매매 0건(품귀)·전세 0건 확인. "
    "집계 단위는 네이버 부동산 UI의 중복 묶음 대표 매물 1건(articleNumber=content_id)으로 기존 asking-price 기사 단위와 같다. "
    "최종 합계: 매매 434건(+78)·전세 109건(+22)·월세 101건(+15). 3상태 배지 품귀 4·적체 8·소화 20(184737 품귀→적체, 163360 품귀→소화)."
)
meta.setdefault("runLog", []).append({
    "runAt": NOW,
    "source": "naver-land-live-page",
    "status": "success",
    "records": 115,
    "note": (
        "실제 매물 페이지 보완 수집(누락 타입 복구, dataVersion 2026-12-27.2). "
        "fin.land.naver.com 단지 매물 탭에서 면적 필터로 누락 평형대만 조회: 127424 59.98B 매매 6건(최저 110동 16/36층 남서향 13억 2670404319), "
        "108064 미수집 4타입 중 2타입 매매 12건·전세 2건, 174562 전세 7건·월세 4건, 184737 매매 4건·전세 3건, 163360 매매 56건·전세 10건·월세 11건, 2985 82.19㎡ 매매 0건(품귀) 확인. "
        "매매 356→434건, 전세 87→109건, 월세 86→101건. 3상태 배지 품귀 6→4·적체 7→8·소화 19→20. "
        "최저 매매 호가 변동: 127424 142,000→130,000, 108064 145,000→142,000(둘 다 누락 평형대 복구), 184737·163360 신규(최저 130,000·144,500). "
        "최저 호가–실거래 괴리 -11.9%~+6.7%, 중위 호가 괴리 -5.5%~+12.0%."
    ),
})

# ---- macro 텍스트: 보완 수집으로 바뀐 수치 갱신 ----
m = data["macro"]


def rep(s, old, new, where):
    if old not in s:
        raise SystemExit(f"macro replace miss [{where}]: {old[:60]!r}")
    return s.replace(old, new, 1)


ov = m["overallVerdict"]
old_tail = ("오늘 관심단지에서는 매매 매물이 356건 그대로, 전세 88→87건(-1, 우장산 아이파크 e-편한세상 12→11)·월세 87→86건(-1, 휘경자이디센시아 3→2)으로 바뀌었고, "
            "최저·중위·최고 매매 호가와 전세 최저 호가는 어제와 같습니다(가격 동일 매물 번호 교체만 있음). 12월 실거래도 매매 9건·전세 92건 그대로입니다.")
new_tail = ("오늘 관심단지에서는 18:05 API 수집 기준 매매 매물 356건 그대로, 전세 88→87건(-1, 우장산 아이파크 e-편한세상 12→11)·월세 87→86건(-1, 휘경자이디센시아 3→2)으로 바뀌었고 호가는 어제와 같이 가격 동일 매물 번호 교체만 있었는데, "
            "이어 19:35 실제 매물 페이지 보완 수집으로 asking-price API가 누락한 평형대를 복구해 최종 기준은 매매 434건·전세 109건·월세 101건입니다"
            "(127424 클래스티지 59.98B 매매 6건 — 최저 110동 16/36층 남서향 13억 2670404319, 108064 DMC파크뷰자이 미수집 4타입 중 2타입 매매 12건·전세 2건, "
            "174562 이문아이파크자이 3-1BL 전세 7건·월세 4건, 184737 3-2BL 매매 4건·전세 3건, 163360 래미안라그란데 매매 56건·전세 10건·월세 11건). "
            "이에 따라 최저 매매 호가가 내려간 단지는 127424(14억2,000→13억)·108064(14억5,000→14억2,000)이고, 184737·163360은 매매·전세 호가가 처음 잡혔습니다. "
            "3상태 배지는 품귀 6→4, 적체 7→8(184737 이문아이파크자이 3-2BL), 소화 19→20(163360 래미안라그란데 — 2026-10월 거래 1건이 3개월 창에 잡혀 소화)으로 바뀌었습니다. 12월 실거래는 매매 9건·전세 92건 그대로입니다.")
ov["summary"] = rep(ov["summary"], old_tail, new_tail, "overallVerdict.summary")

s2 = m["sectors"][2]
s2["badge"] = rep(s2["badge"],
    "오늘 전세 매물 88→87건(-1)·월세 87→86건(-1) · 전세 최저 호가 변동 0곳 · 12월 전세 계약 92건(변동 없음)",
    "오늘 전세 매물 88→87건(-1)·월세 87→86건(-1), 19:35 보완 수집 후 최종 전세 109건·월세 101건 · 전세 최저 호가 변동 0곳(보완 후 163360 6억5,000·184737 6억8,000·174562 7억3,000 신규) · 12월 전세 계약 92건(변동 없음)",
    "s2.badge")
s2["verdict"] = rep(s2["verdict"],
    "관심단지 59㎡ 전세 매물은 88→87건으로 1건 줄었습니다(우장산 아이파크 e-편한세상 12→11, 76,000만 원 매물 2664218667 소진 → 중위 71,000→70,000). 최저·최고 매매 호가와 전세 최저 호가는 오늘 변동된 단지가 없고, 매매 매물 수도 356건 그대로입니다. 12월 새 전세 계약은 92건 그대로(신규 0건), 11월 정정도 없습니다.",
    "관심단지 59㎡ 전세 매물은 18:05 API 기준 88→87건으로 1건 줄었고(우장산 아이파크 e-편한세상 12→11, 76,000만 원 매물 2664218667 소진 → 중위 71,000→70,000), 19:35 실제 매물 페이지 보완 수집으로 호가 API가 비어 있던 174562 이문아이파크자이 3-1BL 7건(7억3,000~7억8,000)·163360 래미안라그란데 10건(6억5,000~7억5,000)·184737 이문아이파크자이 3-2BL 3건(6억8,000~7억5,000)·108064 DMC파크뷰자이 2건(7억·7억3,000)이 더해져 최종 전세 매물은 109건, 최저 전세 호가는 6억5,000만 원(163360 래미안라그란데)입니다. 매매 매물도 356건에서 434건으로 늘었습니다. 12월 새 전세 계약은 92건 그대로(신규 0건), 11월 정정도 없습니다.",
    "s2.verdict")
s2["metrics"][2]["value"] = "0~19건 (합계 109건)"
s2["metrics"][2]["sub"] = rep(s2["metrics"][2]["sub"],
    "12.27 59㎡ 밴드 전세 매물 합계 87건(전일 88 → -1: 22555 우장산 아이파크 e-편한세상 12→11, 76,000 매물 2664218667 소진 → 중위 71,000→70,000) · 최다 우장산숲아이파크 19건 · 최저 3275 쌍용 5.2억·11116 경남아너스빌 5.9억, DMC롯데캐슬더퍼스트 6.0억(2670406377) · 174562·184737·163360 호가 API 빈 응답 유지",
    "12.27 59㎡ 밴드 전세 매물 합계 109건(18:05 API 87건 + 19:35 실제 매물 페이지 보완 22건: 174562 7·163360 10·184737 3·108064 2) · 최다 우장산숲아이파크 19건 · 최저 3275 쌍용 5.2억·11116 경남아너스빌 5.9억, DMC롯데캐슬더퍼스트 6.0억(2670406377) · 최저 전세 호가는 보완 후 163360 래미안라그란데 6억5,000",
    "s2.m2.sub")

s3 = m["sectors"][3]
s3["badge"] = ("최저 호가 -11.9% ~ +6.7% · 중위 -5.5% ~ +12.0% · 18:05 API 최저·중위·최고 호가 변동 0곳 + 19:35 보완 수집으로 127424 최저 13억·108064 최저 14억2,000·184737·163360 호가 신규 · "
               "매매 434건(+78)·전세 109건(+22)·월세 101건(+15) [12.27 일요일, 보완 후]")
s3["verdict"] = rep(s3["verdict"],
    "오늘(12.27) 호가 기준 최저 매매 호가가 최근 실거래(59㎡ 밴드 중위)보다 -11.4% 낮은 강서힐스테이트부터 +6.7% 높은 DMCSK뷰아이파크포레까지 분포해 있고, 중위 호가는 -2.4% ~ +12.0% 구간으로 어제와 같습니다. 최저·중위·최고 매매 호가와 전세 최저 호가 모두 변동된 단지가 없습니다(0곳, 기존 매물 인하 0건). 매매 매물은 356건 그대로이고 전세 매물만 88→87건(-1, 우장산 아이파크 e-편한세상 12→11 — 76,000만 원 매물 2664218667 소진, 중위 71,000→70,000), 월세는 87→86건(-1, 휘경자이디센시아 3→2 — 2666953349 소진)입니다.",
    "오늘(12.27) 호가 기준(19:35 실제 매물 페이지 보완 수집 반영) 최저 매매 호가가 최근 실거래(59㎡ 밴드 중위)보다 -11.9% 낮은 클래스티지·래미안라그란데부터 +6.7% 높은 DMCSK뷰아이파크포레까지 분포해 있고, 중위 호가는 -5.5%(래미안라그란데) ~ +12.0% 구간입니다. 18:05 API 수집만 보면 최저·중위·최고 매매 호가와 전세 최저 호가 변동은 0곳(기존 매물 인하 0건)이었고, 보완 수집으로 127424 클래스티지 59.98B 매매 6건(최저 13억, 110동 16/36층 남서향 2670404319)·108064 DMC파크뷰자이 미수집 4타입 중 2타입 14건(매매 12·전세 2)·174562 이문아이파크자이 3-1BL 11건(전세 7·월세 4)·184737 이문아이파크자이 3-2BL 7건(매매 4·전세 3)·163360 래미안라그란데 77건(매매 56·전세 10·월세 11)이 더해져 매매 매물은 356→434건, 전세 87→109건, 월세 86→101건이 됐습니다. 18:05 기준으로는 매매 356건 그대로, 전세 88→87건(-1, 우장산 아이파크 e-편한세상 12→11 — 76,000만 원 매물 2664218667 소진, 중위 71,000→70,000), 월세 87→86건(-1, 휘경자이디센시아 3→2 — 2666953349 소진)이었습니다.",
    "s3.verdict")
s3["metrics"][1]["value"] = "-11.9% ~ +6.7%"
s3["metrics"][1]["sub"] = ("12.27 호가 기준(보완 수집 반영), 59㎡ 밴드 최저 호가 ÷ 최근 거래월 중위가 - 1 · 최저 클래스티지·래미안라그란데 -11.9% · 그다음 강서힐스테이트 -11.4% · 최고 DMCSK뷰아이파크포레 +6.7% · 18:05 API 기준 최저 호가 변동 0곳")
s3["metrics"][2]["value"] = "-5.5% ~ +12.0%"
s3["metrics"][2]["sub"] = ("12.27 호가 기준(보완 수집 반영), 59㎡ 밴드 중위 호가 ÷ 최근 거래월 중위가 - 1 · 최저 래미안라그란데 -5.5% · 그다음 DMC래미안e편한세상 -2.4% · 최고 DMCSK뷰아이파크포레 +12.0% · 18:05 API 기준 중위 호가 변동 0곳")

s4 = m["sectors"][4]
s4["verdict"] = rep(s4["verdict"],
    "12.27 매매 매물 수는 모든 단지에서 변동이 없고, 3상태 배지(품귀 6·적체 7·소화 19)도 어제와 같습니다.",
    "12.27 18:05 API 수집에서는 매매 매물 수가 모든 단지에서 변동이 없었고, 이어 19:35 실제 매물 페이지 보완 수집으로 184737 이문아이파크자이 3-2BL(매매 4건)가 품귀에서 적체로, 163360 래미안라그란데(매매 56건)가 품귀에서 소화로 바뀌어 3상태 배지는 품귀 4·적체 8·소화 20이 됐습니다(품귀: 109434 래미안에스티움 최소평형·27576 보라매 e-편한세상·174562 이문아이파크자이 3-1BL 매매 0건·2985 동부센트레빌 82.19㎡; 163360은 2026-10월 거래 1건이 3개월 창에 잡혀 소화·소화 느림).",
    "s4.verdict")
s4["metrics"][3]["sub"] = rep(s4["metrics"][3]["sub"],
    "12.27 매매 매물 수 변동 없음(356건 유지)·전세 22555 12→11·월세 157123 3→2, 3상태 배지(품귀 6·적체 7·소화 19) 변동 없음",
    "18:05 API 기준 매매 매물 수 변동 없음(356건)·전세 22555 12→11·월세 157123 3→2 → 19:35 보완 수집 후 매매 434건·전세 109건·월세 101건, 3상태 배지 품귀 4·적체 8·소화 20(184737 품귀→적체, 163360 품귀→소화)",
    "s4.m3.sub")

m["collectionNote"] = m["collectionNote"].rstrip() + (
    " 19:35 보완(2026-12-27.2): 실제 매물 페이지(fin.land 단지 매물 탭, 면적 필터)에서 누락 평형대 복구 — "
    "127424 59.98B(83B) 매매 6건(최저 110동 16/36층 남서향 13억 2670404319, 중개사 23곳 묶음; 109동 20/27층 남서향 14억9,000 2670388777 등), "
    "108064 83A-2·83A-5 매매 12건·전세 2건(82A-6·84A-7은 0건), 174562 59㎡대 전세 7건·월세 4건(매매 0건), 184737 매매 4건·전세 3건, "
    "163360 매매 56건·전세 10건·월세 11건, 2985 82.19㎡ 매매 0건·전세 0건 확인. 최종 합계(매매 434·전세 109·월세 101건)는 109434 type59 기준이며, "
    "smallestType 기준 합계는 414/107/100이다(차이 20/2/1은 109434 차이). 3상태 배지 품귀 4·적체 8·소화 20."
)

DATA_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
OUT_PATH.write_text(json.dumps({"appliedAt": NOW, "dataVersion": NEW_VERSION, "changes": changes}, ensure_ascii=False, indent=1), encoding="utf-8")

for ch in changes:
    b, a = ch["before"], ch["after"]
    print(f"[{ch['no']}] {ch['name']}  +A1 {ch['added']['A1']} +B1 {ch['added']['B1']} +B2 {ch['added']['B2']}")
    print("   매매", b["smallestDeal"], "→", a["smallestDeal"], "| 최저", b["minAskMan"], "→", a["minAskMan"],
          "| 중위", b["medianAskMan"], "→", a["medianAskMan"], "| 최고", b["maxAskMan"], "→", a["maxAskMan"])
    print("   전세", b["smallestJeonse"], "→", a["smallestJeonse"], "| 전세최저", b["minJeonseAskMan"], "→", a["minJeonseAskMan"],
          "| 월세", b["wolseCount"], "→", a["wolseCount"])
    print("   전체", b["totalDeal"], b["totalJeonse"], b["totalWolse"], "→", a["totalDeal"], a["totalJeonse"], a["totalWolse"])
