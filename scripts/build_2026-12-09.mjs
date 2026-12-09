#!/usr/bin/env node
/**
 * 2026-12-09 관심 32개 단지번호 매물·호가 집계 + 실거래 점검 반영.
 * 원천: raw/2026-12-09/prices-b*.json (fin.land.naver.com front-api asking-price, A01, 전 타입 조회 → web_fetch로 직접 읽고
 *   평형키·articleNumber 중복 제거 후 59㎡ 밴드만 집계한 값), raw/2026-12-09/trades.json (realPrice/list 2026-11-01~12-09).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const dataPath = path.join(root, 'data.json');
const rawDir = path.join(root, 'raw', '2026-12-09');
const NOW = '2026-12-09T18:10:00+09:00';

const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

const prices = {};
for (const f of fs.readdirSync(rawDir).filter((f) => /^prices-b\d+\.json$/.test(f))) {
  Object.assign(prices, JSON.parse(fs.readFileSync(path.join(rawDir, f), 'utf8')));
}
const trades = JSON.parse(fs.readFileSync(path.join(rawDir, 'trades.json'), 'utf8'));

const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const changes = [];

function viewsOf(c) {
  const out = [];
  if (c.type59) out.push({ tag: 'type59', target: c.type59, st: c.type59.smallestType || c.type59 });
  out.push({ tag: 'small', target: c, st: c.smallestType });
  return out;
}

for (const c of data.complexes) {
  const no = String(c.complexNo);
  const p = prices[no];
  if (!p) continue;
  for (const v of viewsOf(c)) {
    const src = p.A1 && p.A1[v.tag];
    if (!src) continue;
    const l = v.target.listings;
    const before = { deal: l.smallestDeal, jeonse: l.smallestJeonse, min: l.minAskMan, med: l.medianAskMan, max: l.maxAskMan, jmin: l.minJeonseAskMan, wolse: l.wolseCount };
    const asks = src.slice().sort((x, y) => x - y);
    l.asks = asks;
    l.askPricesMan = asks.slice();
    l.smallestDeal = asks.length;
    l.minAskMan = asks.length ? asks[0] : null;
    l.medianAskMan = median(asks);
    l.maxAskMan = asks.length ? asks[asks.length - 1] : null;
    l.basis = '핀.랜드(네이버페이 부동산) Npay 매물 호가, 매물(기사) 단위';
    if (p.tot && p.tot.deal != null) l.totalDeal = p.tot.deal;
    if (p.B1 && p.B1[v.tag] && p.B1[v.tag].length) {
      const dep = p.B1[v.tag].slice().sort((x, y) => x - y);
      l.jeonseAsks = dep;
      l.smallestJeonse = dep.length;
      l.minJeonseAskMan = dep[0];
    } else if (p.B1 && p.B1[v.tag]) {
      l.jeonseAsks = [];
      l.smallestJeonse = 0;
      l.minJeonseAskMan = null;
    }
    if (p.B2 && p.B2[v.tag]) {
      l.wolseCount = p.B2[v.tag].length;
    }
    if (p.tot && p.tot.jeonse != null) l.totalJeonse = p.tot.jeonse;
    if (p.tot && p.tot.wolse != null) l.totalWolse = p.tot.wolse;
    changes.push({ no, name: c.name, tag: v.tag, before, after: { deal: l.smallestDeal, jeonse: l.smallestJeonse, min: l.minAskMan, med: l.medianAskMan, max: l.maxAskMan, jmin: l.minJeonseAskMan, wolse: l.wolseCount } });
  }
}

// 실거래: 2026-11 집계 갱신 + 2026-12 계약분 보고용 수집
const DUP = new Set();
const decTrades = [];
function applyTrades(c, view, st) {
  const t = trades[String(c.complexNo)];
  if (!t) return;
  const agg = { deals: [], jeonse: [], decDeal: [], decJeonse: [], decWolse: [] };
  for (const [type, rows] of Object.entries(t.A1 || {})) for (const r of rows) {
    const [d, f, pr] = r.split('|');
    (d.startsWith('2026-12') ? agg.decDeal : agg.deals).push({ d, f: Number(f), p: Number(pr) });
  }
  for (const [type, rows] of Object.entries(t.B1 || {})) for (const r of rows) {
    const [d, f, pr] = r.split('|');
    (d.startsWith('2026-12') ? agg.decJeonse : agg.jeonse).push({ d, f: Number(f), p: Number(pr) });
  }
  // 11월 집계가 저장값과 다를 때만 갱신
  const m11 = (st.monthlyTrades || []).find((x) => x.month === '2026-11');
  if (m11) {
    const ps = agg.deals.map((x) => x.p).sort((a, b) => a - b);
    if (ps.length !== m11.count) {
      m11.count = ps.length;
      m11.pricesMan = ps;
      m11.avgPriceMan = ps.length ? Math.round(ps.reduce((s, x) => s + x, 0) / ps.length) : null;
      m11.medianPriceMan = median(ps);
      for (const x of agg.deals) if (!(st.trades2021 || []).some((y) => y.d === x.d && y.p === x.p)) (st.trades2021 = st.trades2021 || []).push({ d: x.d, f: x.f, p: x.p, g: null });
    }
  }
  const j11 = (st.jeonseTrades || []).find((x) => x.month === '2026-11');
  if (j11) {
    const ps = agg.jeonse.map((x) => x.p).sort((a, b) => a - b);
    if (ps.length !== j11.count) {
      j11.count = ps.length;
      j11.depositsMan = ps;
      j11.medianDepositMan = median(ps);
    }
  }
  for (const x of agg.decDeal) decTrades.push(`${c.name} 매매 ${x.d} ${x.f}층 ${x.p}`);
  for (const x of agg.decJeonse) decTrades.push(`${c.name} 전세 ${x.d} ${x.f}층 ${x.p}`);
  // 최근 거래 재계산 (매매)
  const last = (st.monthlyTrades || []).filter((x) => x.count > 0).pop();
  if (last) st.recentTrade = { priceMan: last.medianPriceMan, date: last.month, floor: st.recentTrade?.floor ?? null, basis: '59㎡ 밴드 월별 중위가(최근 거래월)' };
}

for (const c of data.complexes) {
  for (const v of viewsOf(c)) applyTrades(c, v.tag, v.st);
}

// history 스냅샷
const snap = { date: '2026-12-09', complexes: {} };
for (const c of data.complexes) {
  const v = String(c.complexNo) === '109434' && c.type59 ? c.type59 : c;
  const l = v.listings;
  snap.complexes[String(c.complexNo)] = { smallestDeal: l.smallestDeal, totalDeal: l.totalDeal ?? null, minAskMan: l.minAskMan, minJeonseAskMan: l.minJeonseAskMan };
}
data.history = data.history.filter((h) => h.date !== '2026-12-09');
data.history.push(snap);

data.meta.dataVersion = '2026-12-09.1';
data.meta.fetchedAt = NOW;
data.meta.lastSuccessAt = NOW;
data.meta.validation = { ...data.meta.validation, status: 'pending', checkedAt: NOW };
data.meta.runLog.push({
  runAt: NOW,
  source: 'naver-land',
  status: 'success',
  records: 96,
  note: '32개 단지번호 매매/전세/월세 매물·호가 재집계(A01, 전 타입 조회 후 articleNumber 중복 제거, 59㎡ 밴드). 실거래는 밴드 50개 평형 타입 × 매매·전세, 2026-11-01~12-09 창 재조회.',
});
data.meta.notes.push(
  '2026-12-09 수집: 32개 단지번호 전 타입 조회로 59㎡ 밴드 매물·호가(A1/B1/B2)를 재집계. 이 환경에서 curl은 차단(프록시 403)이라 web_fetch로 fin.land.naver.com 공개 API JSON을 직접 읽고, 평형키·articleNumber 중복을 제거해 집계했다. 응답이 12,000자를 넘는 단지(22555·3457·108064)는 전체 매물 수(totalDeal)를 확정하지 못해 전일 값 또는 null로 두었다.',
  '실거래 점검(2026-11-01~12-09, 59㎡ 밴드 50개 평형 타입): 2026-12 매매 신규 1건(양평현대6차 12-02 10층 142,000, 기존 확인분). 2026-12 전세 계약 11건 확인 — 12-01 신길파크자이 68,200·우장산아이파크 73,000·우장산숲 64,500, 12-03 DMC파크뷰자이 68,000, 12-04 강서힐스 68,000·DMC파인시티자이 66,000, 12-05 DMCSK뷰 64,000·DMC롯데캐슬더퍼스트 62,000, 12-06 휘경자이디센시아 67,000(신규), 12-07 클래스티지 60,900(신규)·평촌더샵센트럴시티 56,000(신규). 모두 35개월 스키마(2024-01~2026-11) 밖이라 원장에 넣지 않고 보고서에만 적는다.',
  '11월 집계 불일치 정리: 영등포푸르지오 매매 2→0(해제·정정 추정), DMC파인시티자이 전세 1→2, DMC센트럴자이 전세 1→2, DMC파크뷰자이 전세 6→7, 휘경SK뷰 전세 2→4, 신길파크자이 전세 5→3(갱신·중복 정리). 나머지 단지는 저장값과 일치.',
);

fs.writeFileSync(path.join(rawDir, 'changes-asks.json'), JSON.stringify({ collectedAt: NOW, changes }, null, 1));
fs.writeFileSync(dataPath, JSON.stringify(data));

let n = 0;
for (const ch of changes) {
  const parts = [];
  const b = ch.before, a = ch.after;
  if (b.deal !== a.deal) parts.push(`매매 ${b.deal}→${a.deal}`);
  if (b.jeonse !== a.jeonse) parts.push(`전세 ${b.jeonse}→${a.jeonse}`);
  if (b.wolse !== a.wolse) parts.push(`월세 ${b.wolse}→${a.wolse}`);
  if (b.min !== a.min) parts.push(`최저 ${b.min}→${a.min}`);
  if (b.med !== a.med) parts.push(`중위 ${b.med}→${a.med}`);
  if (b.max !== a.max) parts.push(`최고 ${b.max}→${a.max}`);
  if (b.jmin !== a.jmin) parts.push(`전세최저 ${b.jmin}→${a.jmin}`);
  if (parts.length) { n++; console.log(`[${ch.no}] ${ch.name} ${ch.tag}: ${parts.join(', ')}`); }
}
console.log('changed views', n, '/', changes.length);
console.log('2026-12 실거래:', decTrades.join(' / ') || 'none');
