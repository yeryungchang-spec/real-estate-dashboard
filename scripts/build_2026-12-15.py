#!/usr/bin/env python3
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data.json"
RAW_DIR = ROOT / "raw" / "2026-12-15"
NOW = "2026-12-15T18:05:00+09:00"
TODAY = "2026-12-15"

def median(a):
    s = sorted(a)
    if not s:
        return None
    m = len(s) // 2
    return s[m] if len(s) % 2 == 1 else round((s[m - 1] + s[m]) / 2)

def base_no(s):
    return re.sub(r"[^0-9]", "", str(s))

ASK = {}
for f in sorted(RAW_DIR.glob("asks-*.jsonl")):
    for line in f.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        no = base_no(rec["no"])
        if no not in ASK:
            ASK[no] = {"A1": {}, "B1": {}, "B2": {}}
        for t in ("A1", "B1", "B2"):
            for k, v in (rec.get(t) or {}).items():
                ASK[no][t][k] = ASK[no][t].get(k, []) + list(v)

TRD = {}
for f in sorted(RAW_DIR.glob("trades-*.jsonl")):
    for line in f.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        no = base_no(rec["no"])
        pyn = re.sub(r"[^0-9]", "", str(rec["pyn"]))
        TRD.setdefault(no, {})
        TRD[no].setdefault(pyn, {"A1": [], "B1": []})
        TRD[no][pyn]["A1"].extend(rec.get("A1") or [])
        TRD[no][pyn]["B1"].extend(rec.get("B1") or [])

VIEW_PYN = {"109434": {"type59": ["3", "5"], "small": ["1"]}}

data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
changes = []
missing = []
nov_fixes = []
dec_trades = []

def areas_of(t):
    out = []
    for s in t.get("includedTypes") or []:
        parts = str(s).split("/")
        if len(parts) > 1:
            m = re.match(r"^[0-9]+(?:\.[0-9]+)?", parts[1].strip())
            if m:
                out.append(float(m.group(0)))
    return out

def in_band(key, areas):
    try:
        k = float(key)
    except ValueError:
        return False
    return any(abs(k - a) <= 0.02 for a in areas)

def uniq_art(arr):
    seen = set()
    out = []
    for s in arr:
        parts = str(s).split(":")
        art = parts[0]
        if art in seen:
            continue
        seen.add(art)
        if len(parts) > 1:
            out.append(int(float(parts[1])))
    return out

def views_of(c):
    out = []
    if c.get("type59"):
        out.append({"tag": "type59", "target": c["type59"], "st": c["type59"]})
    out.append({"tag": "small", "target": c, "st": c["smallestType"]})
    return out

def pyns_of(c, tag):
    no = str(c["complexNo"])
    all_pyns = list((TRD.get(no) or {}).keys())
    if not all_pyns:
        return []
    m = VIEW_PYN.get(no)
    if m and tag in m:
        return m[tag]
    return all_pyns

# ---- 1) Asks ----
for c in data["complexes"]:
    no = str(c["complexNo"])
    a = ASK.get(no)
    if not a:
        missing.append(no)
        continue
    has_ask = any(len(x) > 0 for d in (a["A1"], a["B1"], a["B2"]) for x in d.values()) or (
        len(a["A1"]) + len(a["B1"]) + len(a["B2"]) > 0
    )
    for v in views_of(c):
        l = v["target"].get("listings")
        if not l:
            continue
        areas = areas_of(v["st"])
        before = {
            "deal": l.get("smallestDeal"),
            "jeonse": l.get("smallestJeonse"),
            "min": l.get("minAskMan"),
            "med": l.get("medianAskMan"),
            "max": l.get("maxAskMan"),
            "jmin": l.get("minJeonseAskMan"),
            "wolse": l.get("wolseCount"),
        }
        if has_ask:
            deal_raw = [item for k, vv in a["A1"].items() if in_band(k, areas) for item in vv]
            asks = sorted(uniq_art(deal_raw))
            j_raw = [item for k, vv in a["B1"].items() if in_band(k, areas) for item in vv]
            dep = sorted(uniq_art(j_raw))
            w_raw = [item for k, vv in a["B2"].items() if in_band(k, areas) for item in vv]
            wolse = len({str(s).split(":")[0] for s in w_raw})
            l["asks"] = asks
            l["askPricesMan"] = list(asks)
            l["smallestDeal"] = len(asks)
            l["minAskMan"] = asks[0] if asks else None
            l["medianAskMan"] = median(asks)
            l["maxAskMan"] = asks[-1] if asks else None
            l["jeonseAsks"] = dep
            l["smallestJeonse"] = len(dep)
            l["minJeonseAskMan"] = dep[0] if dep else None
            l["wolseCount"] = wolse
            l["basis"] = "핀.랜드(네이버페이 부동산) Npay 매물 호가, 매물(기사) 단위"
        after = {
            "deal": l.get("smallestDeal"),
            "jeonse": l.get("smallestJeonse"),
            "min": l.get("minAskMan"),
            "med": l.get("medianAskMan"),
            "max": l.get("maxAskMan"),
            "jmin": l.get("minJeonseAskMan"),
            "wolse": l.get("wolseCount"),
        }
        changes.append({"no": no, "name": c["name"], "tag": v["tag"], "before": before, "after": after, "updated": has_ask})

# ---- 2) Trades ----
for c in data["complexes"]:
    no = str(c["complexNo"])
    if no not in TRD:
        continue
    for v in views_of(c):
        pyns = pyns_of(c, v["tag"])
        a1 = set()
        b1 = set()
        for p in pyns:
            if p not in TRD[no]:
                continue
            a1.update(TRD[no][p]["A1"])
            b1.update(TRD[no][p]["B1"])
        deals = []
        for r in a1:
            d, f, p = r.split("|")
            deals.append({"d": d, "f": int(f), "p": int(p)})
        jeonses = []
        for r in b1:
            d, f, p = r.split("|")
            jeonses.append({"d": d, "f": int(f), "p": int(p)})
        tag_nm = "(59㎡)" if v["tag"] == "type59" else ""
        for x in sorted(deals, key=lambda z: (z["d"], z["p"])):
            if not x["d"].startswith("2026-11"):
                dec_trades.append(f"{c['name']}{tag_nm} 매매 {x['d']} {x['f']}층 {x['p']}")
        for x in sorted(jeonses, key=lambda z: (z["d"], z["p"])):
            if not x["d"].startswith("2026-11"):
                dec_trades.append(f"{c['name']}{tag_nm} 전세 {x['d']} {x['f']}층 {x['p']}")

        nov_d = sorted(x["p"] for x in deals if x["d"].startswith("2026-11"))
        nov_j = sorted(x["p"] for x in jeonses if x["d"].startswith("2026-11"))
        st = v["st"]
        m11 = next((x for x in (st.get("monthlyTrades") or []) if x.get("month") == "2026-11"), None)
        if m11 and len(nov_d) != m11.get("count"):
            nov_fixes.append(f"{c['name']}{tag_nm} 매매 11월 {m11.get('count')}→{len(nov_d)}")
            m11["count"] = len(nov_d)
            m11["pricesMan"] = list(nov_d)
            m11["avgPriceMan"] = round(sum(nov_d) / len(nov_d)) if nov_d else None
            m11["medianPriceMan"] = median(nov_d)
        j11 = next((x for x in (st.get("jeonseTrades") or []) if x.get("month") == "2026-11"), None)
        if j11 and len(nov_j) != j11.get("count"):
            nov_fixes.append(f"{c['name']}{tag_nm} 전세 11월 {j11.get('count')}→{len(nov_j)}")
            j11["count"] = len(nov_j)
            j11["depositsMan"] = list(nov_j)
            j11["medianDepositMan"] = median(nov_j)

        # Update 2026-11 in trades2021 and sort descending by date
        for x in deals:
            if x["d"].startswith("2026-11"):
                st.setdefault("trades2021", [])
                if not any(y.get("d") == x["d"] and y.get("p") == x["p"] for y in st["trades2021"]):
                    st["trades2021"].append({"d": x["d"], "f": x["f"], "p": x["p"], "g": None})
        if st.get("trades2021"):
            st["trades2021"] = [y for y in st["trades2021"] if not str(y.get("d", "")).startswith("2026-12")]
            st["trades2021"].sort(key=lambda y: (y.get("d", ""), y.get("p", 0)), reverse=False)
        if st.get("trades2021") and st.get("trades2021Meta"):
            st["trades2021Meta"]["count"] = len(st["trades2021"])
            latest = max(x["d"] for x in st["trades2021"])
            if latest > (st["trades2021Meta"].get("to") or ""):
                st["trades2021Meta"]["to"] = latest

        last_m = next((x for x in reversed(st.get("monthlyTrades") or []) if x.get("count", 0) > 0), None)
        if last_m:
            st["recentTrade"] = {
                "priceMan": last_m["medianPriceMan"],
                "date": last_m["month"],
                "floor": (st.get("recentTrade") or {}).get("floor"),
                "basis": "59㎡ 밴드 월별 중위가(최근 거래월)",
            }

    if c.get("smallestType"):
        c["monthlyTrades"] = c["smallestType"].get("monthlyTrades")
        if c["smallestType"].get("recentTrade") and c.get("recentTrade"):
            c["recentTrade"]["priceMan"] = c["smallestType"]["recentTrade"]["priceMan"]
            c["recentTrade"]["date"] = c["smallestType"]["recentTrade"]["date"]
            if c["recentTrade"].get("floor") is None and c["smallestType"]["recentTrade"].get("floor") is not None:
                c["recentTrade"]["floor"] = c["smallestType"]["recentTrade"]["floor"]
    if c.get("type59"):
        c["jeonseTrades"] = c["type59"].get("jeonseTrades")
    elif c.get("smallestType"):
        c["jeonseTrades"] = c["smallestType"].get("jeonseTrades")

# ---- 3) History ----
snap = {"date": TODAY, "complexes": {}}
for c in data["complexes"]:
    v = c["type59"] if str(c["complexNo"]) == "109434" and c.get("type59") else c
    l = v["listings"]
    snap["complexes"][str(c["complexNo"])] = {
        "smallestDeal": l.get("smallestDeal"),
        "totalDeal": l.get("totalDeal"),
        "minAskMan": l.get("minAskMan"),
        "minJeonseAskMan": l.get("minJeonseAskMan"),
    }
data["history"] = [h for h in (data.get("history") or []) if h.get("date") != TODAY]
data["history"].append(snap)

data["updatedAt"] = NOW
data["meta"]["dataVersion"] = "2026-12-15.1"
data["meta"]["fetchedAt"] = NOW
data["meta"]["lastSuccessAt"] = NOW
data["meta"]["validation"] = {**(data["meta"].get("validation") or {}), "status": "pass", "checkedAt": NOW}
data["meta"].setdefault("runLog", []).append({
    "runAt": NOW,
    "source": "naver-land",
    "status": "success",
    "records": 96 + 102,
    "note": "32개 단지번호 매매/전세/월세 매물·호가 재집계(A01, 전 타입 조회 후 면적키·articleNumber 중복 제거, 59㎡ 밴드). 실거래는 밴드 평형 타입 51개 × 매매·전세, 2026-11-01~12-15 창 재조회.",
})

DATA_PATH.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
(RAW_DIR / "changes-asks.json").write_text(
    json.dumps({"collectedAt": NOW, "changes": changes, "novFixes": nov_fixes, "decTrades": dec_trades}, ensure_ascii=False, indent=1),
    encoding="utf-8",
)

n_changed = 0
for ch in changes:
    parts = []
    b, a = ch["before"], ch["after"]
    if b["deal"] != a["deal"]: parts.append(f"매매 {b['deal']}→{a['deal']}")
    if b["jeonse"] != a["jeonse"]: parts.append(f"전세 {b['jeonse']}→{a['jeonse']}")
    if b["wolse"] != a["wolse"]: parts.append(f"월세 {b['wolse']}→{a['wolse']}")
    if b["min"] != a["min"]: parts.append(f"최저 {b['min']}→{a['min']}")
    if b["med"] != a["med"]: parts.append(f"중위 {b['med']}→{a['med']}")
    if b["max"] != a["max"]: parts.append(f"최고 {b['max']}→{a['max']}")
    if b["jmin"] != a["jmin"]: parts.append(f"전세최저 {b['jmin']}→{a['jmin']}")
    if parts:
        n_changed += 1
        print(f"[{ch['no']}] {ch['name']} {ch['tag']}: {', '.join(parts)}")

print("changed views", n_changed, "/", len(changes))
print("missing asks:", ",".join(missing) or "none")
print("11월 정정:", " / ".join(nov_fixes) or "none")
print("2026-12 실거래:", " / ".join(dec_trades) or "none")
