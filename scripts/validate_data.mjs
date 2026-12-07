#!/usr/bin/env node
/**
 * data.json 스키마·결측 규칙 검증기
 * 사용: node scripts/validate_data.mjs [--data data.json]
 * 실패(오류 1건 이상) 시 exit 1.
 *
 * 검증 축
 *  1) meta(계산버전·데이터버전·수집시각·출처·실행로그)
 *  2) 단지 필수 필드·타입, canonical_id, 월별 실거래 정합(건수=가격배열 길이)
 *  3) macro 필수 블록과 '출처 또는 산출보류 사유' 존재
 *  4) 결측 규칙: null 허용, 그러나 사유 없는 null·금지된 기본값 키는 오류/경고
 *  5) 개인정보(공개 저장소) 잔존 문자열
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dataArgIdx = args.indexOf('--data');
const dataPath = dataArgIdx >= 0 ? path.resolve(args[dataArgIdx + 1]) : path.join(__dirname, '..', 'data.json');

const errors = [];
const warnings = [];
const err = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isMonth = (v) => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isIso = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

let raw;
try {
  raw = fs.readFileSync(dataPath, 'utf8');
} catch (e) {
  console.error(`data.json 읽기 실패: ${e.message}`);
  process.exit(1);
}

let data;
try {
  data = JSON.parse(raw);
} catch (e) {
  console.error(`data.json JSON 파싱 실패: ${e.message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- 0) 개인정보
[String.fromCharCode(0xC694, 0xB839), 'yol' + 'yeong', '6449' + '-7454', '010-' + '6449'].forEach((token) => {
  if (raw.includes(token)) err(`공개 저장소 금지 문자열 발견: "${token}"`);
});

// ---------------------------------------------------------------- 1) meta
const meta = data.meta;
if (!meta || typeof meta !== 'object') {
  err('meta 블록이 없습니다.');
} else {
  if (!isStr(meta.calculationVersion)) err('meta.calculationVersion 누락');
  if (!isStr(meta.dataVersion)) err('meta.dataVersion 누락');
  if (!isIso(meta.fetchedAt)) err('meta.fetchedAt 이 ISO 시각이 아님');
  if (!isIso(meta.lastSuccessAt)) err('meta.lastSuccessAt 이 ISO 시각이 아님');
  if (!Array.isArray(meta.sources) || meta.sources.length === 0) err('meta.sources 배열이 비어 있음');
  else {
    meta.sources.forEach((s, i) => {
      if (!isStr(s.id)) err(`meta.sources[${i}].id 누락`);
      if (!isStr(s.name)) err(`meta.sources[${i}].name 누락`);
      if (s.status !== 'not_collected' && s.status !== 'not_connected' && !s.referenceDate && !s.fetchedAt) {
        warn(`meta.sources[${i}](${s.id}) 기준일(referenceDate/fetchedAt) 없음`);
      }
    });
  }
  if (!Array.isArray(meta.runLog) || meta.runLog.length === 0) err('meta.runLog 배열이 비어 있음');
  else meta.runLog.forEach((r, i) => {
    if (!isIso(r.runAt)) err(`meta.runLog[${i}].runAt 누락`);
    if (!isStr(r.status)) err(`meta.runLog[${i}].status 누락`);
    if (!isStr(r.source)) err(`meta.runLog[${i}].source 누락`);
  });
}

// ---------------------------------------------------------------- 2) 단지
const complexes = data.complexes;
if (!Array.isArray(complexes) || complexes.length === 0) {
  err('complexes 배열이 없거나 비어 있습니다.');
} else {
  // 단지 수 검증: meta.complexCount 와 실제 배열 길이가 같아야 한다(화면·일일 시황 문구와 어긋나지 않도록).
  const expectedCount = meta && meta.complexCount;
  if (isNum(expectedCount) && complexes.length !== expectedCount) {
    err(`단지 수 불일치: complexes ${complexes.length}곳 ≠ meta.complexCount ${expectedCount}`);
  }
  if (!isNum(expectedCount)) warn('meta.complexCount 없음 — 단지 수 검증을 건너뜀');
  const seenNo = new Set();
  complexes.forEach((c) => {
    const no = String((c && c.complexNo) || '');
    if (!no) return;
    if (seenNo.has(no)) err(`complexNo 중복: ${no}(${c.name})`);
    seenNo.add(no);
  });
}

const checkMonthly = (label, monthly) => {
  if (!Array.isArray(monthly) || monthly.length === 0) {
    err(`${label}.monthlyTrades 누락`);
    return;
  }
  const seen = new Set();
  monthly.forEach((m, i) => {
    if (!isMonth(m.month)) err(`${label}.monthlyTrades[${i}].month 형식 오류(${m.month})`);
    if (seen.has(m.month)) err(`${label}.monthlyTrades 월 중복(${m.month})`);
    seen.add(m.month);
    if (!isNum(m.count) || m.count < 0 || !Number.isInteger(m.count)) err(`${label}.monthlyTrades[${i}].count 부적절(${m.count})`);
    if (!Array.isArray(m.pricesMan)) err(`${label}.monthlyTrades[${i}].pricesMan 배열 아님`);
    else {
      if (m.count !== m.pricesMan.length) err(`${label} ${m.month}: count(${m.count}) ≠ pricesMan 길이(${m.pricesMan.length})`);
      if (m.pricesMan.some((p) => !isNum(p) || p <= 0)) err(`${label} ${m.month}: 가격 배열에 0 이하/비숫자`);
      const med = m.pricesMan.length ? median(m.pricesMan) : null;
      if (med !== null && isNum(m.medianPriceMan) && Math.abs(m.medianPriceMan - med) > 0.51) {
        err(`${label} ${m.month}: medianPriceMan(${m.medianPriceMan}) ≠ 계산 중앙값(${med})`);
      }
      if (med !== null && m.medianPriceMan == null) warn(`${label} ${m.month}: medianPriceMan 미기록`);
    }
    if (m.count === 0 && m.avgPriceMan != null) err(`${label} ${m.month}: 거래 0건인데 avgPriceMan 존재`);
    if (m.count > 0 && !isNum(m.avgPriceMan)) warn(`${label} ${m.month}: 거래 ${m.count}건인데 avgPriceMan 없음`);
  });
  const last = monthly[monthly.length - 1];
  if (last && last.month > '2026-11') {
    warn(`${label}: 참고월(2026-11) 이후 데이터 포함`);
  }
};

const checkValuation = (label, v) => {
  if (!v || typeof v !== 'object') { err(`${label}.valuation 누락`); return; }
  if (v.jeonseRatioPct != null && (!isNum(v.jeonseRatioPct) || v.jeonseRatioPct < 0 || v.jeonseRatioPct > 100)) {
    err(`${label}.valuation.jeonseRatioPct 범위 오류(${v.jeonseRatioPct})`);
  }
  if (!isStr(v.jeonseRatioBasis)) {
    err(`${label}.valuation.jeonseRatioBasis 누락 — 시세/실거래 기준을 구분할 수 없음`);
  }
  if (v.rebLowMan != null && (!isNum(v.rebLowMan) || v.rebLowMan <= 0)) err(`${label}.valuation.rebLowMan 오류`);
  if (v.rebHighMan != null && (!isNum(v.rebHighMan) || v.rebHighMan <= 0)) err(`${label}.valuation.rebHighMan 오류`);
  if (isNum(v.rebLowMan) && isNum(v.rebHighMan) && v.rebLowMan > v.rebHighMan) err(`${label}: 시세 하한 > 상한`);
};

// 2021~2026 실거래 원장(층 포함) 검증 — 거래일·가격·층·중복·월별집계 정합
const checkLedger = (label, view) => {
  const rows = view.trades2021;
  if (!Array.isArray(rows)) { warn(`${label}.trades2021 없음(2021~ 이력 미적재)`); return; }
  const meta = view.trades2021Meta || {};
  if (!rows.length) { warn(`${label}.trades2021 빈 배열`); return; }
  if (isNum(meta.count) && meta.count !== rows.length) err(`${label}.trades2021Meta.count(${meta.count}) ≠ 실제 ${rows.length}건`);
  const seen = new Set();
  let prev = '';
  rows.forEach((t) => {
    if (!t || typeof t !== 'object') { err(`${label}.trades2021 항목 형식 오류`); return; }
    if (!isDate(t.d)) err(`${label}.trades2021 날짜 오류(${t.d})`);
    else if (t.d < '2021-01-01' || t.d > '2026-11-30') err(`${label}.trades2021 범위 밖 날짜(${t.d})`);
    if (!isNum(t.p) || t.p <= 0) err(`${label}.trades2021 가격 오류(${t.p})`);
    if (t.f != null && (!isNum(t.f) || t.f < -5 || t.f > 80)) err(`${label}.trades2021 층 오류(${t.f})`);
    const key = `${t.d}|${t.f}|${t.p}`;
    if (seen.has(key)) err(`${label}.trades2021 중복 거래(${key})`);
    seen.add(key);
    if (prev && t.d < prev) err(`${label}.trades2021 날짜 정렬 안 됨(${t.d} < ${prev})`);
    prev = t.d;
  });
  // 2024~2026 구간은 기존 3년 월별집계와 중위가가 맞아야 한다(2% 초과 차이는 경고).
  const byMonth = new Map();
  rows.forEach((t) => {
    if (!t || !isDate(t.d) || !isNum(t.p)) return;
    const m = t.d.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(t.p);
  });
  (view.monthlyTrades || []).forEach((mm) => {
    if (mm.month < '2024-01' || !byMonth.has(mm.month) || mm.medianPriceMan == null) return;
    const med = median(byMonth.get(mm.month));
    if (med && Math.abs(med - mm.medianPriceMan) / mm.medianPriceMan > 0.02) {
      warn(`${label}.trades2021 ${mm.month} 중위 ${Math.round(med)} vs 월별집계 ${mm.medianPriceMan} (2% 초과 차이)`);
    }
  });
};

const checkTradeBlock = (label, block) => {
  ['recentTrade', 'peakTrade'].forEach((k) => {
    const t = block[k];
    if (!t) { err(`${label}.${k} 누락`); return; }
    // 거래 원장이 0건이면 값을 만들지 않고 null + 사유(reason)로 둔다(대시보드 '산출 보류' 규칙).
    if (t.priceMan == null || t.date == null) {
      if (!isStr(t.reason)) err(`${label}.${k} 결측 사유(reason) 누락 — null이면 사유 필수`);
      else warn(`${label}.${k} 산출 보류: ${t.reason}`);
      return;
    }
    if (!isNum(t.priceMan) || t.priceMan <= 0) err(`${label}.${k}.priceMan 오류(${t.priceMan})`);
    if (!isDate(String(t.date || '').slice(0, 10)) && !isMonth(String(t.date || ''))) err(`${label}.${k}.date 오류(${t.date})`);
  });
};

(complexes || []).forEach((c, i) => {
  const label = `complexes[${i}](${c && c.name ? c.name : '?'})`;
  if (!isStr(String(c.complexNo || ''))) err(`${label}.complexNo 누락`);
  if (!isStr(c.canonicalId)) err(`${label}.canonicalId 누락`);
  else if (String(c.canonicalId) !== `naver:${c.complexNo}`) err(`${label}.canonicalId(${c.canonicalId}) ≠ naver:${c.complexNo}`);
  if (!isStr(c.name)) err(`${label}.name 누락`);
  if (!isStr(c.region)) err(`${label}.region 누락`);
  if (!isNum(c.households) || c.households <= 0) err(`${label}.households 오류`);
  if (!isNum(c.approvedYear) || c.approvedYear < 1900 || c.approvedYear > 2035) err(`${label}.approvedYear 오류`);
  if (!c.smallestType || !isNum(c.smallestType.exclusiveM2) || c.smallestType.exclusiveM2 <= 0) err(`${label}.smallestType.exclusiveM2 오류`);
  if (!c.listings || typeof c.listings !== 'object') err(`${label}.listings 누락`);
  else {
    if (c.listings.minAskMan != null && (!isNum(c.listings.minAskMan) || c.listings.minAskMan <= 0)) err(`${label}.listings.minAskMan 오류`);
    if (c.listings.minJeonseAskMan != null && (!isNum(c.listings.minJeonseAskMan) || c.listings.minJeonseAskMan <= 0)) err(`${label}.listings.minJeonseAskMan 오류`);
    if (c.listings.smallestDeal != null && (!isNum(c.listings.smallestDeal) || c.listings.smallestDeal < 0)) err(`${label}.listings.smallestDeal 오류`);
    if (isNum(c.listings.totalDeal) && isNum(c.listings.smallestDeal) && c.listings.totalDeal < c.listings.smallestDeal) {
      warn(`${label}: 전체 매물(${c.listings.totalDeal}) < 기준평형 매물(${c.listings.smallestDeal})`);
    }
    if (c.listings.minAskMan == null) warn(`${label}: 최저 매매 호가 없음 → 호가 지표 산출 보류`);
  }
  checkValuation(label, c.valuation);
  checkTradeBlock(label, c);
  checkMonthly(label, c.monthlyTrades || c.monthlyTrades2026);
  checkLedger(label, c.smallestType);
  if (!Array.isArray(c.includedTypes) || c.includedTypes.length === 0) err(`${label}.includedTypes 누락(합산 타입 목록 필요)`);
  if (!isNum(c.smallestType.householdsOfType) || c.smallestType.householdsOfType <= 0) err(`${label}.smallestType.householdsOfType 오류`);
  const monthly35 = c.monthlyTrades || c.monthlyTrades2026 || [];
  if (monthly35.length < 35) warn(`${label}: 월별 실거래 ${monthly35.length}개월(3개년 35개월 미만)`);
  if (c.listings && Array.isArray(c.listings.asks)) {
    const a = c.listings.asks;
    if (a.some((p) => !isNum(p) || p <= 0)) err(`${label}.listings.asks 값 오류`);
    if (a.length && (c.listings.minAskMan !== Math.min(...a))) err(`${label}.listings.minAskMan ≠ asks 최소값`);
    if (a.length && isNum(c.listings.maxAskMan) && c.listings.maxAskMan !== Math.max(...a)) err(`${label}.listings.maxAskMan ≠ asks 최대값`);
    if (isNum(c.listings.medianAskMan) && a.length && Math.abs(c.listings.medianAskMan - median(a)) > 0.51) err(`${label}.listings.medianAskMan ≠ 중앙값`);
    if (a.length) {
      if (!Array.isArray(c.listings.askPricesMan)) err(`${label}.listings.askPricesMan 없음(개별 호가 배열 필요)`);
      else if (c.listings.askPricesMan.length !== a.length) err(`${label}.listings.askPricesMan 길이(${c.listings.askPricesMan.length}) ≠ asks(${a.length})`);
      else if (a.slice().sort((x, y) => x - y).some((v, k) => v !== c.listings.askPricesMan[k])) err(`${label}.listings.askPricesMan ≠ asks 정렬값`);
    }
  }
  if (!Array.isArray(c.jeonseTrades)) err(`${label}.jeonseTrades 배열 아님(전세 실거래 미수집이면 [])`);
  if (!('locationAttributes' in c)) warn(`${label}.locationAttributes 필드 없음`);
  if (c.type59) {
    checkValuation(`${label}.type59`, c.type59.valuation);
    checkTradeBlock(`${label}.type59`, c.type59);
    checkMonthly(`${label}.type59`, c.type59.monthlyTrades || c.type59.monthlyTrades2026);
    checkLedger(`${label}.type59`, c.type59);
  }
});

// ---------------------------------------------------------------- 2-1) 매크로 이벤트·기준금리 이력
const ratePath = data.baseRatePath;
if (!Array.isArray(ratePath) || !ratePath.length) err('baseRatePath 누락(기준금리 이력 필요)');
else {
  let prev = '';
  ratePath.forEach((r, i) => {
    if (!isDate(r.date)) err(`baseRatePath[${i}].date 오류(${r.date})`);
    if (prev && r.date < prev) err(`baseRatePath[${i}] 날짜 정렬 안 됨`);
    prev = r.date;
    if (!isNum(r.ratePct) || r.ratePct < 0 || r.ratePct > 12) err(`baseRatePath[${i}].ratePct 오류(${r.ratePct})`);
  });
}
const events = data.macroEvents;
if (!Array.isArray(events)) err('macroEvents 누락(매크로 이벤트 배열 필요)');
else {
  let prev = '';
  events.forEach((e, i) => {
    if (!isDate(e.date)) err(`macroEvents[${i}].date 오류(${e.date})`);
    else if (e.date < '2021-01-01' || e.date > '2026-11-30') err(`macroEvents[${i}] 범위 밖 날짜(${e.date})`);
    if (prev && e.date < prev) err(`macroEvents[${i}] 날짜 정렬 안 됨(${e.date} < ${prev})`);
    prev = e.date;
    if (!isStr(e.title)) err(`macroEvents[${i}].title 누락`);
    if (!isStr(e.type)) err(`macroEvents[${i}].type 누락`);
    if (!isStr(e.summary)) err(`macroEvents[${i}].summary 누락`);
    if (e.ratePct != null) {
      if (!isNum(e.ratePct)) err(`macroEvents[${i}].ratePct 오류`);
      else {
        let found = null;
        (ratePath || []).forEach((r) => { if (r.date <= e.date) found = r; });
        if (found && Math.abs(found.ratePct - e.ratePct) > 0.001) {
          err(`macroEvents[${i}](${e.title}) 기준금리 ${e.ratePct} ≠ 이력 ${found.ratePct}(${found.date})`);
        }
      }
    }
    if (!isStr(e.source)) warn(`macroEvents[${i}](${e.title}) 출처 URL 없음`);
  });
}

// ---------------------------------------------------------------- 3) macro
const macro = data.macro;
if (!macro || typeof macro !== 'object') {
  err('macro 블록이 없습니다.');
} else {
  if (!macro.overallVerdict || !isStr(macro.overallVerdict.signal)) err('macro.overallVerdict.signal 누락');
  if (!Array.isArray(macro.sectors) || macro.sectors.length !== 7) err('macro.sectors 는 7개여야 합니다.');
  else macro.sectors.forEach((s, i) => {
    if (!isStr(s.title)) err(`macro.sectors[${i}].title 누락`);
    if (!Array.isArray(s.metrics) || s.metrics.length === 0) err(`macro.sectors[${i}].metrics 비어 있음`);
    if (!isStr(s.sourceTag)) err(`macro.sectors[${i}].sourceTag 누락(출처·시차 표기 필요)`);
  });
  if (!Array.isArray(macro.comboSignals) || macro.comboSignals.length !== 4) err('macro.comboSignals 는 4개여야 합니다.');

  const dv = macro.districtVolumes;
  if (!dv || !Array.isArray(dv.months)) err('macro.districtVolumes.months 누락');
  else {
    ['seoul', 'yeongdeungpo', 'gangseo', 'gwangmyeong'].forEach((k) => {
      if (!Array.isArray(dv[k]) || dv[k].length !== dv.months.length) err(`macro.districtVolumes.${k} 길이 불일치`);
      if (Array.isArray(dv[k]) && dv[k].some((v) => !isNum(v) || v < 0)) err(`macro.districtVolumes.${k} 값 오류`);
    });
    if (!dv.h1Avg || !isNum(dv.h1Avg.seoul)) err('macro.districtVolumes.h1Avg.seoul 누락');
  }

  const u = macro.unsold;
  if (!u || !isNum(u.normal) || !isNum(u.afterCompletion)) err('macro.unsold 수치 누락');
  else {
    if (!isStr(u.baseDate)) err('macro.unsold.baseDate 누락');
    if (!isStr(u.publishedAt)) err('macro.unsold.publishedAt 누락');
    if (isNum(u.total) && u.total !== u.normal + u.afterCompletion) err('macro.unsold.total ≠ normal + afterCompletion');
  }

  const pi = macro.priceIndex;
  if (!pi || !isNum(pi.seoulWeeklyMomPct)) err('macro.priceIndex.seoulWeeklyMomPct 누락');
  else {
    if (!isStr(pi.baseDate)) err('macro.priceIndex.baseDate 누락');
    if (!isStr(pi.source)) err('macro.priceIndex.source 누락');
    if (pi.yoyPct == null && !(pi.unavailable && pi.unavailable.yoyPct)) err('macro.priceIndex.yoyPct 결측 사유 누락');
  }

  const vm = macro.volumeMarket;
  if (!vm || !isNum(vm.seoul) || !isNum(vm.seoulH1Avg)) err('macro.volumeMarket 수치 누락');
  else if (vm.yoyPct == null && !(vm.unavailable && vm.unavailable.yoyPct)) err('macro.volumeMarket.yoyPct 결측 사유 누락');

  const sent = macro.sentiment;
  if (!sent || !isNum(sent.buyAdvantageIndex)) err('macro.sentiment.buyAdvantageIndex 누락');
  else {
    if (sent.changeP != null && !isNum(sent.changeP)) err('macro.sentiment.changeP 숫자 아님');
    Object.entries(sent.regions || {}).forEach(([k, v]) => {
      const val = typeof v === 'number' ? v : (v && v.value);
      if (!isNum(val) || val <= 0 || val > 200) err(`macro.sentiment.regions.${k} 값 오류(${JSON.stringify(v)})`);
      if (typeof v === 'object' && v && v.changeP != null && !isNum(v.changeP)) err(`macro.sentiment.regions.${k}.changeP 숫자 아님`);
    });
  }

  const jm = macro.jeonseMarket;
  if (!jm || !isNum(jm.supplyDemandIndex)) err('macro.jeonseMarket.supplyDemandIndex 누락');
  else {
    if (!isStr(jm.ratioBasis)) err('macro.jeonseMarket.ratioBasis 누락(시세/실거래 구분)');
    Object.entries(jm.regionRatioPct || {}).forEach(([k, v]) => {
      if (!isNum(v) || v <= 0 || v > 100) err(`macro.jeonseMarket.regionRatioPct.${k} 범위 오류`);
    });
    if (jm.seoulRatioPct == null && !(jm.unavailable && jm.unavailable.seoulRatioPct)) err('macro.jeonseMarket.seoulRatioPct 결측 사유 누락');
  }

  const sp = macro.supply;
  if (!sp || typeof sp !== 'object') err('macro.supply 누락');
  else {
    if (!sp.unsold || !isNum(sp.unsold.normal)) err('macro.supply.unsold 누락');
    ['unitsNext12m', 'unitsNext24m', 'unitsNext36m', 'burdenRatePct'].forEach((k) => {
      if (sp[k] == null && !(sp.unavailable && (sp.unavailable.units || sp.unavailable.burden))) {
        err(`macro.supply.${k} 결측 사유 누락 — 임의 기본값 금지`);
      }
    });
    if (sp.unsold && sp.unsold.changeMoMPct == null && !(sp.unavailable && sp.unavailable.unsoldChangeMoM)) {
      err('macro.supply.unsold.changeMoMPct 결측 사유 누락');
    }
    if (sp.unsold && sp.unsold.scope && sp.unsold.scope !== '전국') warn('macro.supply.unsold.scope 가 전국이 아님 — 지역 점수에 쓰지 말 것');
  }

  const pop = macro.population;
  if (!pop || typeof pop.byRegion !== 'object') err('macro.population.byRegion 누락');
  else Object.entries(pop.byRegion).forEach(([k, v]) => {
    if (v != null && !isNum(v)) err(`macro.population.byRegion.${k} 값 오류`);
    if (v == null && !(pop.unavailable && pop.unavailable[k])) err(`macro.population.byRegion.${k} 결측 사유 누락`);
  });

  const fin = macro.finance;
  if (!fin || !isNum(fin.baseRatePct) || !isNum(fin.mortgageRatePct)) err('macro.finance 기준금리·주담대 금리 누락');
  if (fin && fin.pirRange && (!Array.isArray(fin.pirRange) || fin.pirRange.length !== 2)) err('macro.finance.pirRange 형식 오류');
}

// ---------------------------------------------------------------- 4) history
if (!Array.isArray(data.history)) err('history 배열 누락');
else {
  if (data.history.length < 2) warn('history 스냅샷 1회 — 매물 증감률·일별 추이는 다음 수집부터 산출');
  data.history.forEach((h, i) => {
    if (!isDate(h.date)) err(`history[${i}].date 오류`);
    if (!h.complexes || typeof h.complexes !== 'object') err(`history[${i}].complexes 누락`);
    else Object.keys(h.complexes).forEach((k) => {
      if (!(complexes || []).some((c) => String(c.complexNo) === String(k))) err(`history[${i}]에 없는 단지 키(${k})`);
    });
  });
}

// ---------------------------------------------------------------- 5) 기본값 누수 점검
const walk = (node, pathStr) => {
  if (node == null) return;
  if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${pathStr}[${i}]`)); return; }
  if (typeof node === 'object') {
    Object.entries(node).forEach(([k, v]) => {
      if (/^(default|fallback)/i.test(k) && isNum(v)) err(`기본값 의심 키: ${pathStr}.${k}=${v} (임의 기본값 금지)`);
      walk(v, `${pathStr}.${k}`);
    });
  }
};
walk(data, 'data');


// ---------------------------------------------------------------- 6) 전세·공급 블록 검증(2026-11-30 추가)
(function validateJeonseAndSupply() {
  (complexes || []).forEach((c) => {
    const j = c.jeonseTrades;
    if (!Array.isArray(j)) { err(`complexes[${c.complexNo}].jeonseTrades 누락`); return; }
    if (j.length && j.length !== 35) warn(`complexes[${c.complexNo}].jeonseTrades ${j.length}개월(35개월 기대)`);
    j.forEach((m) => {
      if (!isMonth(m.month)) err(`전세 month 형식 오류 ${c.complexNo}:${m.month}`);
      if (isNum(m.count) && isNum(m.medianDepositMan)) {
        if (m.count === 0 && m.medianDepositMan != null) err(`전세 0건인데 중앙값 존재 ${c.complexNo}:${m.month}`);
        if (m.count > 0 && (!m.depositsMan || m.depositsMan.length !== m.count)) err(`전세 건수·보증금 배열 불일치 ${c.complexNo}:${m.month}`);
        if (m.medianDepositMan != null && m.count > 0 && (m.medianDepositMan < 1000 || m.medianDepositMan > 500000)) err(`전세 보증금 범위 이상 ${c.complexNo}:${m.month}=${m.medianDepositMan}`);
      }
    });
    if (c.jeonseTrades.length && !(c.jeonseSummary && c.jeonseSummary.source)) err(`complexes[${c.complexNo}].jeonseSummary.source 누락(출처 표시 의무)`);
  });
  const sp = (macro && macro.supply) || {};
  const up = sp.upcomingSupply;
  if (!up) warn('macro.supply.upcomingSupply 미수집');
  else {
    Object.entries(up.byRegion || {}).forEach(([k, v]) => {
      ['unitsNext12m', 'unitsNext24m', 'unitsNext36m'].forEach((f) => {
        if (v[f] != null && !isNum(v[f])) err(`upcomingSupply.${k}.${f} 숫자 아님`);
      });
      if (v.unitsNext12m != null && v.unitsNext36m != null && v.unitsNext12m > v.unitsNext36m) err(`upcomingSupply.${k} 12개월 물량이 36개월보다 많음`);
      if (!v.source) warn(`upcomingSupply.${k}.source 누락`);
    });
  }
  Object.entries(sp.byRegion || {}).forEach(([k, v]) => {
    if (v.burdenRatePct != null && v.stockHouseholds) {
      const calc = Math.round((v.unitsNext36m / v.stockHouseholds) * 10000) / 100;
      if (Math.abs(calc - v.burdenRatePct) > 0.02) err(`공급부담률 산식 불일치 ${k}: 저장 ${v.burdenRatePct} vs 계산 ${calc}`);
    }
  });
  if (!(macro && macro.population && macro.population.details)) warn('macro.population.details 미수집(세대수·인구)');
})();

// ---------------------------------------------------------------- 7) 2018~2019년 실거래·2027 8년만기 배지 (2026-12-03)
(function validateHistorical2018_19() {
  const badged = new Set();
  const both = (label, a, b, sum) => {
    if (isNum(a) && isNum(b) && isNum(sum) && a + b !== sum) err(`${label}: ${a} + ${b} ≠ ${sum}`);
  };
  (complexes || []).forEach((c) => {
    const h = c.historical2018_19;
    const label = `complexes[${c.complexNo}](${c.name}).historical2018_19`;
    if (!h || typeof h !== 'object') { warn(`${label} 없음 — 2027 8년만기 배지를 표시할 수 없음`); return; }
    ['deals2012', 'deals2018', 'deals2019', 'deals2018_19', 'jeonse2018', 'jeonse2019', 'jeonse2018_19'].forEach((k) => {
      if (h[k] === undefined) { err(`${label}.${k} 누락`); return; }
      if (h[k] != null && (!isNum(h[k]) || h[k] < 0 || !Number.isInteger(h[k]))) err(`${label}.${k} 오류(${h[k]})`);
    });
    both(`${label} 매매 2018+2019`, h.deals2018, h.deals2019, h.deals2018_19);
    both(`${label} 전세 2018+2019`, h.jeonse2018, h.jeonse2019, h.jeonse2018_19);
    if (typeof h.isRegulated !== 'boolean') err(`${label}.isRegulated 불리언 아님`);
    if (typeof h.eligible2027Expiry !== 'boolean') err(`${label}.eligible2027Expiry 불리언 아님`);
    if (h.approvedYear !== c.approvedYear) err(`${label}.approvedYear(${h.approvedYear}) ≠ 단지 준공연도(${c.approvedYear})`);
    if (h.isRegulated !== (c.region !== '철산')) err(`${label}: isRegulated(${h.isRegulated}) ≠ 권역 규제 여부(${c.region})`);
    if (!isStr(h.source)) err(`${label}.source 누락(출처 표시 의무)`);
    // 배지 규칙: 2017년 이전 준공 + 2018~2019년 매매가 있었던 단지만 배지 대상, 2020년 이후 준공은 제외
    if (h.eligible2027Expiry) {
      badged.add(String(c.complexNo));
      if (!(c.approvedYear <= 2017)) err(`${label}: ${c.approvedYear}년 준공인데 배지 대상`);
      if (!(h.deals2018_19 > 0)) err(`${label}: 배지 대상인데 2018~2019년 매매 건수가 없음`);
    } else if (c.approvedYear <= 2017 && isNum(h.deals2018_19) && h.deals2018_19 > 0) {
      err(`${label}: 2017년 이전 준공·매매 ${h.deals2018_19}건인데 배지 대상이 아님`);
    }
    (Array.isArray(h.extraViews) ? h.extraViews : []).forEach((x, i) => {
      if (!isStr(x && x.label)) err(`${label}.extraViews[${i}].label 누락`);
      both(`${label}.extraViews[${i}] 매매 2018+2019`, x && x.deals2018, x && x.deals2019, x && x.deals2018_19);
    });
  });
  const expected = meta && meta.historical2018_19 && meta.historical2018_19.badgeComplexCount;
  if (!isNum(expected)) warn('meta.historical2018_19.badgeComplexCount 없음 — 배지 대상 수 검증 생략');
  else if (expected !== badged.size) err(`배지 대상 수 불일치: 실제 ${badged.size}곳 ≠ meta ${expected}곳`);

  // 2026년 상반기(1~6월) 평균 기준점이 나오려면 그 6개월 월별 실거래가 있어야 한다.
  const h1Months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
  ['smallestType', 'type59'].forEach((key) => {
    (complexes || []).forEach((c) => {
      const v = c[key];
      if (!v) return;
      const have = new Set((v.monthlyTrades || []).map((m) => m.month));
      const missing = h1Months.filter((m) => !have.has(m));
      if (missing.length) warn(`complexes[${c.complexNo}].${key}: 2026년 상반기 ${missing.length}개월 실거래 없음(${missing.join(',')}) — 상반기 평균 산출 불가`);
    });
  });
})();

// ---------------------------------------------------------------- 결과
const cCount = (complexes || []).length;
const monthCount = (complexes || []).reduce((s, c) => s + ((c.monthlyTrades || c.monthlyTrades2026 || []).length), 0);
console.log(`검증 대상: ${path.relative(process.cwd(), dataPath)}`);
console.log(`단지 ${cCount}곳 · 월별 실거래 레코드 ${monthCount}개 · 출처 ${(meta && meta.sources ? meta.sources.length : 0)}건`);
if (warnings.length) {
  console.log(`\n경고 ${warnings.length}건:`);
  warnings.forEach((w) => console.log(`  - ${w}`));
}
if (errors.length) {
  console.error(`\n오류 ${errors.length}건:`);
  errors.forEach((e) => console.error(`  ✗ ${e}`));
  process.exit(1);
}
console.log('\n✅ 데이터 검증 통과 (오류 0건)');
