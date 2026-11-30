#!/usr/bin/env node
/**
 * FINAL_VERIFICATION.md 에 넣을 실제 계산값을 뽑는다(문서에 손으로 적지 않기 위한 스크립트).
 * 사용: node scripts/report_verification.mjs > raw/v6/verification-numbers.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const I = require('../indicators.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data.json'), 'utf8'));

const eok = (man) => (man == null ? '–' : (man / 10000).toFixed(2) + '억');
const pct = (v) => (v == null ? '–' : (v > 0 ? '+' : '') + v.toFixed(2) + '%');
const num = (v) => (v == null ? '–' : Number(v).toLocaleString('ko-KR'));

const out = [];
const w = (s = '') => out.push(s);

w('# 검증 계산값 (자동 생성: scripts/report_verification.mjs)');
w();
w('기준일: data.json updatedAt = ' + DATA.updatedAt + ' / 수집: 2026-11-30');
w();

// ---------------------------------------------------------------- 1) 2021~ 이력
w('## 1) 단지별 2021~2026 이력');
w();
w('| 단지 | 전용 | 거래 | 기간 | 2021 중위 | 현재 중위 | 5년 최고(월) | 고점 대비 | 2022~23 중위 | 2024~25 중위 | 2026 중위 |');
w('|---|---|---|---|---|---|---|---|---|---|---|');
const histByNo = {};
for (const c of DATA.complexes) {
  const v = c.smallestType;
  const h = I.historyStats(v.trades2021 || [], {});
  histByNo[c.complexNo] = h;
  const cyc = (k) => { const x = (h.cycle || []).find((q) => q.key === k); return x ? x.medianMan : null; };
  w(`| ${c.name} | ${v.exclusiveM2}㎡ | ${num(h.tradeCount)} | ${h.fromMonth || '–'}~${h.toMonth || '–'} | ${eok((h.yearly.find((y) => y.year === '2021') || {}).medianMan)} | ${eok(h.currentMedianMan)} | ${eok(h.peak && h.peak.priceMan)} (${(h.peak && h.peak.month) || '–'}) | ${pct(h.drawdownFromPeakPct)} | ${eok(cyc('decline2022'))} | ${eok(cyc('recover2024'))} | ${eok(cyc('now2026'))} |`);
}
w();

// 109434 type59
const c109 = DATA.complexes.find((c) => c.complexNo === '109434');
if (c109 && c109.type59) {
  const h = I.historyStats(c109.type59.trades2021 || [], {});
  w(`- 참고: 래미안에스티움 전용 59.95㎡(type59) ${num(h.tradeCount)}건, ${h.fromMonth}~${h.toMonth}, 고점 ${eok(h.peak && h.peak.priceMan)}(${(h.peak || {}).month}), 고점 대비 ${pct(h.drawdownFromPeakPct)}`);
  w();
}

// 보유기간 수익률 집계(단지별 → 권역 중위)
w('### 단지별 3·6·12·24개월 중위 수익률(롤링, 거래비용 미반영)');
w();
w('| 단지 | 3개월 | 6개월 | 12개월 | 24개월 |');
w('|---|---|---|---|---|');
for (const c of DATA.complexes) {
  const h = histByNo[c.complexNo];
  const g = (k) => { const x = (h.horizons || {})[k] || {}; return x.medianPct == null ? '산출 보류' : `${pct(x.medianPct)} (n=${x.n})`; };
  w(`| ${c.name} | ${g(3)} | ${g(6)} | ${g(12)} | ${g(24)} |`);
}
w();

// ---------------------------------------------------------------- 2) 층별
w('## 2) 층별 거래 비교(같은 단지·같은 평형)');
w();
w('| 단지 | 전체 중위 | 저층 1~4 | 중층 5~15 | 고층 16+ | 층 정보 | 동 정보 |');
w('|---|---|---|---|---|---|---|');
for (const c of DATA.complexes) {
  const v = c.smallestType;
  const f = I.floorStats(v.trades2021 || [], {});
  const b = (k) => { const x = f.buckets.find((q) => q.key === k); return x.count ? `${eok(x.medianMan)} (${x.count}건, ${pct(x.diffVsOverallPct)})` : '거래 없음'; };
  w(`| ${c.name} | ${eok(f.overall.medianMan)} | ${b('low')} | ${b('mid')} | ${b('high')} | ${f.floorCoveragePct}% | ${f.dongCoveragePct}% |`);
}
w();

// 최근 24개월만
w('### 최근 24개월(2024-12~) 층별');
w();
w('| 단지 | 전체 중위 | 저층 | 중층 | 고층 |');
w('|---|---|---|---|---|');
for (const c of DATA.complexes) {
  const v = c.smallestType;
  const f = I.floorStats(v.trades2021 || [], { fromMonth: '2024-12' });
  const b = (k) => { const x = f.buckets.find((q) => q.key === k); return x.count ? `${eok(x.medianMan)} (${x.count})` : '–'; };
  w(`| ${c.name} | ${eok(f.overall.medianMan)} (${f.overall.count}) | ${b('low')} | ${b('mid')} | ${b('high')} |`);
}
w();

// ---------------------------------------------------------------- 3) 적정가 검증
w('## 3) 적정 매수가 사후 검증(과거 시점 적정가 vs 이후 6개월 실현 중위가)');
w();
w('| 단지 | 호가 최저 | 호가 중위 | 적정가 | 적정가 vs 최저호가 | 적정가 vs 중위호가 | 최근거래 | 적정가 vs 최근거래 | 검증 n | 평균절대오차 | 편향 | ±5% 이내 |');
w('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const c of DATA.complexes) {
  const v = c.smallestType;
  const h = histByNo[c.complexNo];
  const series = h.series && h.series.length ? h.series : v.monthlyTrades;
  const fair = I.calcFairPrice({
    monthly: series, minAskMan: c.listings.minAskMan, medianAskMan: c.listings.medianAskMan,
    recentTradeMan: c.recentTrade ? c.recentTrade.priceMan : null, ownPyeongMan: null, competitors: [],
    rebLowMan: (c.valuation || {}).rebLowMan, rebHighMan: (c.valuation || {}).rebHighMan
  });
  const pt = I.fairPriceTrackRecord(series, {});
  const vsRecent = (fair.fairPriceMan != null && c.recentTrade && c.recentTrade.priceMan) ? ((fair.fairPriceMan / c.recentTrade.priceMan - 1) * 100) : null;
  w(`| ${c.name} | ${eok(c.listings.minAskMan)} | ${eok(c.listings.medianAskMan)} | ${eok(fair.fairPriceMan)} | ${pct(fair.gaps.fairVsMinAskPct)} | ${pct(fair.gaps.fairVsMedianAskPct)} | ${eok(c.recentTrade && c.recentTrade.priceMan)} | ${pct(vsRecent)} | ${pt.n} | ${pct(pt.maePct)} | ${pct(pt.biasPct)} | ${pt.within5Pct == null ? '–' : pt.within5Pct + '%'} |`);
}
w();

// ---------------------------------------------------------------- 4) 현금흐름
w('## 4) 현금흐름·세금 분리(예시: 13억, 대출 7.8억, 금리 5.11%, 원리금균등 30년, 매도가=매수가)');
w();
const fin = I.simulateFinanceTax({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYearsList: [2, 5, 10], taxOption: 'oneHome' });
w('| 보유 | 원금상환 | 이자 | 취득비용 | 보유비용 | 매도비용 | 양도세 | 합계 | 대출잔액 | 매도후현금 | 투입자기자본 | 순현금손익 | IRR |');
w('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const h of fin.holding) {
  w(`| ${h.years}년 | ${eok(h.principalRepaidMan)} | ${eok(h.interestPaidMan)} | ${eok(h.acquisitionCostMan)} | ${eok(h.holdingCostMan)} | ${eok(h.sellingCostMan)} | ${eok(h.transferTaxMan)} | ${eok(h.totalCostMan)} | ${eok(h.loanBalanceMan)} | ${eok(h.cashAfterSaleMan)} | ${eok(h.investedCashMan)} | ${eok(h.netCashMan)} | ${pct(h.equityIrrPct)} |`);
}
w();
w(`- 투입 자기자본(취득비용 포함): ${eok(fin.equityInMan)} / 세금 라벨: ${fin.taxLabel}`);
w();

// ---------------------------------------------------------------- 5) 국면 백테스트
w('## 5) 국면별 신호 백테스트(12개 단지 합산)');
w();
const signals = [];
const perComplex = [];
for (const c of DATA.complexes) {
  const h = histByNo[c.complexNo];
  const rb = I.regimeBacktest(h.series, {});
  signals.push(...rb.signals);
  perComplex.push({ name: c.name, count: rb.signalCount, types: rb.byType });
}
const agg = I.aggregateSignals([{ signals }]);
w('| 국면 | 신호 | 3개월 n | 3개월 중위 | 6개월 n | 6개월 중위 | 12개월 n | 12개월 중위 | 24개월 n | 24개월 중위 | 판정 |');
w('|---|---|---|---|---|---|---|---|---|---|---|');
for (const rg of I.REGIME_ORDER) {
  const r = agg.regimes[rg];
  const f = (h) => { const x = r[h] || {}; return `${num(x.n)}|${x.medianNetPct == null ? '–' : pct(x.medianNetPct)}`; };
  w(`| ${rg} | ${r.count} | ${f(3)} | ${f(6)} | ${f(12)} | ${f(24)} | ${r.statusLabel} |`);
}
w();
w('### 단지별 신호 수');
w();
w('| 단지 | 신호 | 거래회복 신호 | 저평가 신호 |');
w('|---|---|---|---|');
for (const p of perComplex) w(`| ${p.name} | ${p.count} | ${(p.types.volume_price || {}).count || 0} | ${(p.types.undervalued || {}).count || 0} |`);
w();
w('### 전체 기간 신호 성과(국면 무관)');
w();
for (const h of [3, 6, 12, 24]) {
  const x = agg.byHorizon[h];
  w(`- ${h}개월: n=${x.n}, 중위 ${pct(x.medianNetPct)}(비용 차감), 적중률 ${x.hitRatePct == null ? '–' : x.hitRatePct + '%'}, ${x.statusLabel}`);
}
w();
w(`- 신호 정의: ${aggSignalRule()}`);
function aggSignalRule() {
  return '3개월 거래량 > 직전 3개월 & 당월 중위가 ≤ 직전 3개월 평균(거래회복) 또는 당월 중위가 ≤ 직전 12개월 중위가×0.97(저평가). 전방 수익률은 거래비용 4.3% 차감.';
}
w();

// ---------------------------------------------------------------- 6) 하락률 순위
w('## 6) 5년 고점 대비 하락률 순위');
w();
const ranked = DATA.complexes.map((c) => ({ name: c.name, dd: histByNo[c.complexNo].drawdownFromPeakPct, peak: histByNo[c.complexNo].peak }))
  .sort((a, b) => a.dd - b.dd);
for (const r of ranked) w(`- ${r.name}: ${pct(r.dd)} (고점 ${eok(r.peak && r.peak.priceMan)}, ${(r.peak && r.peak.month) || '–'})`);
w();

console.log(out.join('\n'));
