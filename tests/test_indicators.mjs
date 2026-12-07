/**
 * indicators.js 단위 테스트 — Node 내장 테스트 러너
 * 실행: node --test tests/
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const I = require('../indicators.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataPath = path.join(__dirname, '..', 'data.json');
const DATA = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

const monthly = (rows) => rows.map(([month, prices]) => ({
  month,
  count: prices.length,
  pricesMan: prices,
  avgPriceMan: prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null,
  medianPriceMan: prices.length ? I.median(prices) : null
}));

// ---------------------------------------------------------------- 기본 유틸
test('중앙값은 평균보다 이상치에 강하다', () => {
  assert.equal(I.median([100, 200, 900]), 200);
  assert.equal(I.median([100, 200]), 150);
  assert.equal(I.median([]), null);
  assert.equal(I.pctChange(110, 100), 10);
  assert.equal(I.pctChange(100, 0), null, '전월 0이면 산출 불가');
});

// ---------------------------------------------------------------- 거래 정규화
test('계약 해제·중복 거래는 집계에서 제외된다', () => {
  const raw = [
    { date: '2026-09-01', priceMan: 100000, floor: '3층', areaM2: 59.9 },
    { date: '2026-09-01', priceMan: 100000, floor: '3층', areaM2: 59.9 }, // 중복
    { date: '2026-09-05', priceMan: 105000, floor: '5층', dealType: '해제' }, // 해제
    { date: '2026-09-07', priceMan: 107000, floor: '7층', cancelled: true },  // 해제
    { date: '2026-09-09', priceMan: 0, floor: '9층' },                         // 무효
    { date: '2026-09-10', priceMan: 110000, floor: '10층' }
  ];
  const n = I.normalizeTrades(raw);
  assert.equal(n.trades.length, 2);
  assert.equal(n.cancelled, 2);
  assert.equal(n.duplicates, 1);
  assert.equal(n.invalid, 1);
  assert.deepEqual(n.trades.map((t) => t.priceMan), [100000, 110000]);
});

test('계약월 기준 3개월 창 집계', () => {
  const trades = I.normalizeTrades([
    { date: '2026-08-31', priceMan: 100000 },
    { date: '2026-09-15', priceMan: 101000 },
    { date: '2026-11-02', priceMan: 103000 }
  ]).trades;
  const w = I.countTradesInWindow(trades, { asOfMonth: '2026-10', months: 3 });
  assert.equal(w.count, 2);
  assert.equal(w.fromMonth, '2026-08');
  assert.equal(w.toMonth, '2026-10');
});

// ---------------------------------------------------------------- 거래회전율 vs 매물대비 거래비율
test('거래회전율: 전체 세대수와 평형 세대수를 각각 계산한다', () => {
  const t = I.tradeTurnoverRate({ tradeCount: 6, typeTradeCount: 3, households: 1000, householdsOfType: 120, months: 3 });
  assert.equal(t.rateHouseholdsPct, 0.6);
  assert.equal(t.rateTypePct, 2.5);
  assert.equal(t.status, 'ok');
  assert.deepEqual(t.denominator, { households: 1000, householdsOfType: 120 });
  assert.match(t.formula, /세대수/);
});

test('거래회전율: 평형 모수가 없으면 null(대체값 금지)', () => {
  const t = I.tradeTurnoverRate({ tradeCount: 6, households: 1000, months: 3 });
  assert.equal(t.rateHouseholdsPct, 0.6);
  assert.equal(t.rateTypePct, null);
  assert.equal(t.denominator.householdsOfType, null);
});

test('거래회전율과 매물 대비 거래 비율은 서로 다른 지표다', () => {
  const turnover = I.tradeTurnoverRate({ tradeCount: 3, households: 3000, months: 3 });
  const listingRatio = I.listingToTradeRatio({ avgMonthlyTrades: 2, avgListingCount: 40 });
  assert.equal(turnover.rateHouseholdsPct, 0.1);   // 3건 / 3,000세대
  assert.equal(listingRatio.ratioPct, 5);          // 월 2건 / 매물 40건
  assert.notEqual(turnover.rateHouseholdsPct, listingRatio.ratioPct);
  assert.match(listingRatio.formula, /매물/);
});

test('매물대비 거래 비율: 매물 수가 없으면 산출 보류', () => {
  const r = I.listingToTradeRatio({ avgMonthlyTrades: 2, avgListingCount: null });
  assert.equal(r.ratioPct, null);
  assert.equal(r.status, 'missing');
  assert.ok(r.note);
});

// ---------------------------------------------------------------- 전세가율·갭
test('실거래 전세가율: 전세 실거래가 없으면 45 같은 기본값을 쓰지 않고 산출 보류', () => {
  const r = I.jeonseRatioActual({ salePrices: [130000, 135000, 140000], jeonseDeposits: [] });
  assert.equal(r.ratioPct, null);
  assert.equal(r.status, 'missing');
  assert.equal(r.usableForScore, false);
  assert.match(r.reason, /전세 실거래/);
  assert.equal(r.basis, '실거래');
});

test('실거래 전세가율: 표본 3건 미만이면 표본 부족', () => {
  const r = I.jeonseRatioActual({ salePrices: [130000, 140000], jeonseDeposits: [70000, 72000] });
  assert.equal(r.saleSample, 2);
  assert.equal(r.status, 'insufficient_sample');
  assert.equal(r.usableForScore, false);
  assert.ok(I.median([70000, 72000]) === 71000);
});

test('실거래 전세가율·갭: 표본 충분하면 중앙값 비율과 차액을 계산', () => {
  const r = I.jeonseRatioActual({
    salePrices: [130000, 140000, 150000], jeonseDeposits: [70000, 75000, 80000]
  });
  assert.equal(r.status, 'ok');
  assert.equal(r.saleMedianMan, 140000);
  assert.equal(r.jeonseMedianMan, 75000);
  assert.equal(r.ratioPct, 53.6);
  assert.equal(r.gapMan, 65000);
  assert.equal(r.usableForScore, true);
});

test('호가 전세가율: 최저 호가 기준으로 별도 계산하고 실거래와 합치지 않는다', () => {
  const r = I.jeonseRatioAsk({ saleAskMan: 143000, jeonseAskMan: 73000 });
  assert.equal(r.ratioPct, 51);
  assert.equal(r.gapMan, 70000);
  assert.equal(r.basis, '호가');
  const missing = I.jeonseRatioAsk({ saleAskMan: 143000, jeonseAskMan: null });
  assert.equal(missing.ratioPct, null);
  assert.equal(missing.status, 'missing');
});

// ---------------------------------------------------------------- 신고가·신저가
test('신고가·신저가 비중과 표본 수를 함께 돌려준다', () => {
  const h = I.newHighLowShare({
    monthly: monthly([
      ['2026-01', [100000]], ['2026-02', [102000]], ['2026-03', [99000]], ['2026-04', [105000]]
    ])
  });
  assert.equal(h.sample, 3);          // 첫 월은 기준선
  assert.equal(h.newHighCount, 2);
  assert.equal(h.newLowCount, 1);
  assert.equal(h.newHighSharePct, 66.7);
  assert.equal(h.newLowSharePct, 33.3);
  assert.equal(h.status, 'ok');
});

test('신고가 비중: 비교 가능 표본 3건 미만이면 표본 부족', () => {
  const h = I.newHighLowShare({ monthly: monthly([['2026-01', [100000]], ['2026-02', [101000]]]) });
  assert.equal(h.sample, 1);
  assert.equal(h.status, 'insufficient_sample');
});

// ---------------------------------------------------------------- 월별 집계·소표본
test('진행 중인 당월(잠정)은 월평균 거래량에서 제외한다', () => {
  const rows = [
    { month: '2026-08', count: 2, pricesMan: [100000, 101000] },
    { month: '2026-09', count: 1, pricesMan: [102000] },
    { month: '2026-10', count: 0, pricesMan: [] },
    { month: '2026-11', count: 0, pricesMan: [], isPartial: true }
  ];
  const a = I.avgMonthlyVolume(rows, { months: 3 });
  assert.equal(a.monthsUsed, 3);
  assert.equal(a.avg, 1);            // (2+1+0)/3, 11월 제외
  assert.equal(a.complete, true);
});

test('3개월 거래 3건 미만은 표본 부족으로 표시한다', () => {
  const t = I.tradeTurnoverRate({ tradeCount: 2, households: 800 });
  assert.equal(t.status, 'insufficient_sample');
  assert.equal(t.statusLabel, '표본 부족');
});

// ---------------------------------------------------------------- 점수 모델
const fullMarketInputs = {
  priceMoM: -0.2, priceYoY: -1, volumeVsBaselinePct: 10, buyAdvantageIndex: 60, volumeYoYPct: 12,
  jeonseRatioPct: 48, jeonseSupplyIndex: 150, jeonseChange3mPct: 1.5,
  supplyBurdenPct: 3, unsoldChangePct: -8, afterCompletionSharePct: 25,
  baseRatePct: 3.0, mortgageRatePct: 4.6, pir: 9
};

test('시장 점수: 가중치 25/20/15/25/15와 100점 만점', () => {
  const s = I.scoreMarket(fullMarketInputs, {});
  assert.equal(s.coverage.label, '5/5');
  assert.equal(s.coverage.weightTotal, 100);
  assert.deepEqual(s.weights, { price: 25, volume: 20, jeonse: 15, supply: 25, finance: 15 });
  assert.ok(s.score > 0 && s.score <= 100);
  assert.equal(s.experimental, true);
  assert.ok(s.contributions.positive.length <= 3);
  assert.ok(s.contributions.negative.length <= 3);
});

test('결측 지표는 중립값으로 대체하지 않고 가용 가중치로 재정규화한다', () => {
  const partial = Object.assign({}, fullMarketInputs, {
    supplyBurdenPct: null, unsoldChangePct: null, afterCompletionSharePct: null
  });
  const full = I.scoreMarket(fullMarketInputs, {});
  const missingSupply = I.scoreMarket(partial, {});
  assert.equal(missingSupply.coverage.label, '4/5');
  assert.equal(missingSupply.coverage.weightPresent, 75);
  const supply = missingSupply.factors.find((f) => f.key === 'supply');
  assert.equal(supply.score, null, '공급 점수는 기본값 50으로 채우지 않는다');
  assert.equal(supply.status, 'missing');
  assert.ok(missingSupply.missing.some((m) => m.key === 'supply'));
  assert.notEqual(missingSupply.score, full.score);
  // 재정규화: 가용 4개 요인의 가중평균과 일치
  const present = missingSupply.factors.filter((f) => f.score != null);
  const expected = present.reduce((s2, f) => s2 + f.score * f.weight, 0) / 75;
  assert.ok(Math.abs(missingSupply.score - Math.round(expected * 10) / 10) < 0.15);
});

test('전세 지표가 모두 없으면 전세 점수는 null이고 신뢰도가 낮아진다', () => {
  const inputs = Object.assign({}, fullMarketInputs, { jeonseRatioPct: null, jeonseSupplyIndex: null, jeonseChange3mPct: null });
  const s = I.scoreMarket(inputs, { freshnessDays: 0 });
  const jeonse = s.factors.find((f) => f.key === 'jeonse');
  assert.equal(jeonse.score, null);
  assert.equal(s.coverage.presentFactors, 4);
  assert.ok(s.reliability.score < I.scoreMarket(fullMarketInputs, {}).reliability.score);
});

test('공급 점수는 입주예정 물량·미분양으로 계산하며 매물 수 대리변수를 쓰지 않는다', () => {
  assert.equal(I.supplyBurdenRate(3000, 100000).pct, 3);
  assert.equal(I.supplyBurdenRate(null, 100000).status, 'missing');
  assert.equal(I.unsoldChange(42000, 39867).delta, 2133);
  const good = I.scoreMarket(Object.assign({}, fullMarketInputs, { supplyBurdenPct: 1, unsoldChangePct: -15, afterCompletionSharePct: 10 }), {});
  const bad = I.scoreMarket(Object.assign({}, fullMarketInputs, { supplyBurdenPct: 11, unsoldChangePct: 35, afterCompletionSharePct: 55 }), {});
  const gf = good.factors.find((f) => f.key === 'supply').score;
  const bf = bad.factors.find((f) => f.key === 'supply').score;
  assert.ok(gf > bf + 30, `공급 여건이 나쁠수록 점수가 낮아야 함 (${gf} vs ${bf})`);
  assert.ok(!I.MARKET_MODEL.factors.find((f) => f.key === 'supply').subs.some((s) => /매물/.test(s.label)),
    '공급 점수에 매물 수 대리변수가 없어야 한다');
});

test('단지 매력도(개선형) 가중치는 25/20/15/15/10/10/5 합 100', () => {
  const w = I.COMPLEX_IMPROVED_MODEL.factors.reduce((acc, f) => { acc[f.key] = f.weight; return acc; }, {});
  assert.deepEqual(w, {
    undervaluation: 25, tradeRecovery: 20, jeonseDemand: 15, supplyEnv: 15,
    regionFundamental: 10, complexCompetitive: 10, financeEnv: 5
  });
  assert.equal(Object.values(w).reduce((a, b) => a + b, 0), 100);
});

test('기여 요인 Top 3 / 감점 요인 Top 3은 점수와 방향이 일치한다', () => {
  const s = I.scoreComplexImproved({
    askGapPct: -6, fromPeakPct: -12, turnoverRatePct: 2.5, avg3mTrades: 4, volumeRecoveryPct: 40,
    askJeonseRatioPct: 55, actualJeonseRatioPct: null,
    regionSupplyBurdenPct: null, regionUnsoldChangePct: null,
    districtVolumeRecoveryPct: 20, districtPriceMoMPct: 0.1, netMigration12m: 800,
    households: 1500, buildingAgeYears: 6, mortgageRatePct: 5.11, baseRatePct: 3.25
  });
  assert.equal(s.coverage.label, '6/7');
  const allPoints = s.factors.filter((f) => f.points != null).reduce((a, f) => a + f.points, 0);
  assert.ok(Math.abs(allPoints - (s.score - 50)) < 0.8, `요인별 기여 합(${allPoints})은 점수-50(${s.score - 50})과 같아야 함`);
  assert.ok(s.contributions.positive.length <= 3);
  assert.ok(s.contributions.negative.length <= 3);
  s.contributions.positive.forEach((c) => assert.ok(c.points > 0));
  s.contributions.negative.forEach((c) => assert.ok(c.points < 0));
});

// ---------------------------------------------------------------- 백테스트
test('3·6개월 수익률은 계산하고 12·24개월은 이력 부족으로 명시한다', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]], ['2026-04', [110000]],
    ['2026-05', [110000]], ['2026-06', [110000]], ['2026-07', [100000]], ['2026-08', [100000]],
    ['2026-09', [100000]], ['2026-10', [130000]], ['2026-11', []]
  ]);
  rows[rows.length - 1].isPartial = true;
  const b = I.backtestReturns(rows, {});
  assert.equal(b.m3.status, 'ok');
  assert.equal(b.m3.pct, 30);      // 7월 100,000 → 10월 130,000
  assert.equal(b.m6.status, 'ok');
  assert.equal(b.m6.pct, 18.18);   // 4월 110,000 → 10월 130,000
  assert.equal(b.m12.status, 'no_history');
  assert.match(b.m12.reason, /관측 시작 이전 이력 없음/);
  assert.equal(b.m24.status, 'no_history');
  assert.ok(b.mddPct <= 0);
});

test('항목별 거래비용을 계산하고 단순·순수익률을 분리한다', () => {
  const r = I.calcNetReturn({ buyPriceMan: 100000, sellPriceMan: 110000, months: 12 });
  assert.equal(r.status, 'ok');
  assert.equal(r.grossPct, 10);
  assert.equal(r.costs.acquisitionTaxMan, 3300);   // 3.3%
  assert.equal(r.costs.brokerageBuyMan, 500);      // 0.5%
  assert.equal(r.costs.brokerageSellMan, 550);     // 0.5% of 110,000
  assert.equal(r.costs.holdingTaxMan, 200);        // 0.2%/년 × 1년
  assert.equal(r.costs.loanInterestMan, 3066);     // 60,000 × 5.11%
  assert.equal(r.costs.maintenanceMan, 240);       // 20만 × 12개월
  assert.equal(r.costTotalMan, 7856);
  assert.equal(r.netPct, 2.14);
  assert.equal(r.netMan, 2144);
});

test('거래비용 파라미터를 바꾸면 비용·순수익이 함께 바뀐다', () => {
  const base = I.calcNetReturn({ buyPriceMan: 100000, sellPriceMan: 110000, months: 12 });
  const noLoan = I.calcNetReturn({
    buyPriceMan: 100000, sellPriceMan: 110000, months: 12,
    params: { loanRatioPct: 0, maintenanceManPerMonth: 0 }
  });
  assert.equal(noLoan.costs.loanInterestMan, 0);
  assert.equal(noLoan.costs.maintenanceMan, 0);
  assert.ok(noLoan.netPct > base.netPct);
  const short = I.calcNetReturn({ buyPriceMan: 100000, sellPriceMan: 110000, months: 6 });
  assert.ok(short.costs.loanInterestMan < base.costs.loanInterestMan);
  assert.ok(short.costs.holdingTaxMan < base.costs.holdingTaxMan);
  assert.equal(short.params.loanRatePct, 5.11);
});

test('보유기간별 순수익률: 항목별 비용을 반영하고 이력 부족을 구분한다', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]], ['2026-04', [110000]],
    ['2026-05', [110000]], ['2026-06', [110000]], ['2026-07', [100000]], ['2026-08', [100000]],
    ['2026-09', [100000]], ['2026-10', [130000]]
  ]);
  const r6 = I.netReturnFromSeries(rows, 6, { loanRatioPct: 0, maintenanceManPerMonth: 0 });
  assert.equal(r6.status, 'ok');
  assert.equal(r6.actualMonths, 6);
  assert.equal(r6.grossPct, 18.18);          // 110,000 → 130,000
  assert.equal(r6.costTotalMan, 4940);       // 취득세 3,630 + 매수중개 550 + 매도중개 650 + 보유세 110
  assert.equal(r6.netPct, 13.69);
  const r12 = I.netReturnFromSeries(rows, 12, {});
  assert.equal(r12.status, 'no_history');
  assert.match(r12.reason, /관측 시작 이전 이력 없음/);
});

test('가격 모멘텀: 최근 3개월 vs 직전 3개월 중위가 변화율', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]],
    ['2026-04', [110000]], ['2026-05', [110000]], ['2026-06', [110000]]
  ]);
  const m = I.priceMomentum(rows, { months: 3 });
  assert.equal(m.pct, 10);
  assert.equal(m.status, 'ok');
});

test('매수 신호 백테스트: as-of 규칙으로 신호·전방수익·국면을 계산한다', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]],
    ['2026-04', [98000, 98000]], ['2026-05', [98000, 98000]], ['2026-06', [98000, 98000]],
    ['2026-07', [99000]], ['2026-08', [99000]], ['2026-09', [99000]], ['2026-10', [99000]]
  ]);
  const bt = I.signalBacktest(rows, { horizons: [3, 6, 12] });
  assert.equal(bt.signals.length, 2);
  const s = bt.signals[0];
  assert.equal(s.month, '2026-06');
  // 국면은 12개월 모멘텀으로 판정하므로, 10개월짜리 단기 시계열에서는 '판정 유보'가 맞다.
  assert.equal(s.regime, '판정 유보');
  assert.equal(s.forward[3].pct, 1.02);
  assert.equal(s.forward[6].status, 'missing');
  assert.equal(s.forward[12].status, 'no_history');
  const agg = I.aggregateSignals([bt]);
  assert.equal(agg.signalCount, 2);
  assert.equal(agg.byHorizon[3].n, 2);
  assert.equal(agg.byHorizon[3].status, 'insufficient_sample');
  assert.equal(agg.byHorizon[3].hitRatePct, 50); // 2026-06 +1.02%, 2026-07 0%
  // 10개월 시계열은 12개월 모멘텀이 없어 '판정 유보'가 되므로 4개 국면 모두 0건이다.
  assert.equal(agg.regimes['하락장'].count, 0);
  assert.ok(agg.regimes['금리 상승기']);
  assert.ok(agg.note);
});

test('신호 후 해당 월에 실거래가 없으면 −100%로 왜곡하지 않고 산출 보류', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]],
    ['2026-04', [98000, 98000]], ['2026-05', [98000, 98000]], ['2026-06', [98000, 98000]],
    ['2026-07', []], ['2026-08', []], ['2026-09', []], ['2026-10', []]
  ]);
  const bt = I.signalBacktest(rows, { horizons: [3] });
  assert.equal(bt.signals.length, 1);
  assert.equal(bt.signals[0].forward[3].pct, null);
  assert.equal(bt.signals[0].forward[3].status, 'missing');
  const agg = I.aggregateSignals([bt]);
  assert.equal(agg.byHorizon[3].n, 0);
  assert.equal(agg.byHorizon[3].avgPct, null);
});

test('거래량 변화와 이후 가격 변화의 관계를 요약한다', () => {
  const rows = monthly([
    ['2026-01', [100000]], ['2026-02', [100000]], ['2026-03', [100000]],
    ['2026-04', [101000]], ['2026-05', [102000]], ['2026-06', [103000]],
    ['2026-07', [104000]], ['2026-08', [105000]], ['2026-09', [106000]], ['2026-10', [107000]]
  ]);
  const r = I.volumePriceRelation(rows, { lag: 3 });
  assert.equal(r.n, 2);
  assert.equal(r.status, 'insufficient_sample');
  assert.ok(r.pairs.every((p) => p.volumeChangePct != null && p.forwardPriceChangePct != null));
});

// ---------------------------------------------------------------- 실제 데이터
test('실제 data.json 의 모든 단지(13곳)가 계산된다(결측은 상태코드로)', () => {
  const a = I.analyzeAll(DATA, 'smallest');
  assert.equal(a.complexes.length, DATA.complexes.length);
  assert.equal(a.complexes.length, DATA.meta.complexCount);
  assert.ok(a.market.score > 0 && a.market.score <= 100);
  assert.ok(a.market.coverage.presentFactors >= 4);
  a.complexes.forEach((c) => {
    assert.ok(c.scores.improved.score > 0, `${c.name}: 개선형 점수`);
    assert.ok(c.scores.spec.score > 0, `${c.name}: 원안 점수`);
    // 2026-11-30 전세 실거래 수집 후: 표본이 3건 이상이면 산출, 미만이면 표본 부족(래미안에스티움 39㎡).
    if (c.jeonseActual.status === 'missing') {
      assert.equal(c.jeonseActual.ratioPct, null, `${c.name}: 미수집이면 null`);
    } else {
      assert.ok(c.jeonseActual.ratioPct > 0 && c.jeonseActual.ratioPct < 100, `${c.name}: 전세가율 ${c.jeonseActual.ratioPct}`);
      assert.equal(c.jeonseActual.basis, '실거래');
    }
    if (c.view.listings.minJeonseAskMan != null && c.view.listings.minAskMan != null) {
      assert.ok(c.jeonseAsk.ratioPct > 0, `${c.name}: 호가 전세가율`);
      assert.equal(c.jeonseAsk.basis, '호가');
    } else if (c.view.listings.minJeonseAskMan != null) {
      // 전세 호가는 있으나 매매 호가가 0건이면(동부센트레빌 82.19㎡) 비율을 만들지 않는다.
      assert.equal(c.jeonseAsk.ratioPct, null, `${c.name}: 매매 호가 없음 → 호가 전세가율 산출 보류`);
    } else {
      assert.equal(c.jeonseAsk.ratioPct, null, `${c.name}: 전세 호가 없음 → 기본값 금지`);
      assert.equal(c.jeonseAsk.status, 'missing');
    }
    assert.ok(c.turnover.rateHouseholdsPct != null, `${c.name}: 거래회전율`);
  });
  const region = I.buildRegionInputs(DATA, '우장산');
  assert.equal(region.districtKey, 'gangseo');
  assert.ok(region.volumeRecoveryPct < 0);
  assert.equal(region.netMigration12m, -2651);
});

test('표본 3건 미만 거래회전율은 화면에 표시하되 점수 산정에서는 제외한다', () => {
  const c = DATA.complexes.find((x) => x.name === '보라매 e-편한세상');
  const a = I.analyzeComplex(DATA, c, 'smallest');
  assert.equal(a.turnover.status, 'insufficient_sample');
  assert.ok(a.turnover.rateHouseholdsPct != null, '표시용 값은 유지');
  assert.equal(a.inputs.turnoverRatePct, null, '점수 입력에서는 제외');
  assert.equal(a.inputs.avg3mTrades, null);
  const factor = a.scores.improved.factors.find((f) => f.key === 'tradeRecovery');
  assert.equal(factor.subs.find((s) => s.key === 'turnoverRatePct').value, null);
});

test('전용 59㎡ 통일 뷰가 유사 타입 합산 type59 데이터를 사용한다', () => {
  const c = DATA.complexes.find((x) => x.name === '래미안에스티움');
  const v = I.resolveView(c, 'type59');
  assert.equal(v.mode, 'type59');
  assert.equal(v.householdsOfType, 467);          // 82A 353 + 85B 54 + 86C 60
  assert.equal(v.includedTypes.length, 3);         // 유사 타입 합산
  assert.ok(Math.abs(v.exclusiveM2 - 59.95) < 0.01);
  const smallest = I.resolveView(c, 'smallest');
  assert.ok(Math.abs(smallest.exclusiveM2 - 39.85) < 0.01);
  assert.equal(smallest.mode, 'smallest');
});

test('데이터 품질 요약: 미수집 필드를 숨기지 않는다', () => {
  const q = I.dataQuality(DATA);
  // 전세 실거래는 2026-12-01 수집으로 13개 단지 모두 채워졌고, 입지 속성은 여전히 미수집이다.
  assert.equal(q.fields.find((f) => f.key === 'jeonseTrades').missingCount, 0);
  assert.equal(q.fields.find((f) => f.key === 'locationAttributes').missingCount, DATA.complexes.length);
  assert.ok(q.missingRatePct > 0);
  assert.ok(q.sources.length >= 5);
  assert.ok(q.runLog.length >= 3);
});

test('3개년 35개월 시계열에서는 12·24개월 수익률이 실제로 산출된다', () => {
  const rows = monthly([
    ['2024-01', [100000]], ['2024-04', [104000]], ['2024-07', [108000]], ['2024-10', [112000]],
    ['2025-01', [116000]], ['2025-04', [120000]], ['2025-07', [124000]], ['2025-10', [128000]],
    ['2026-01', [132000]], ['2026-04', [136000]], ['2026-07', [140000]], ['2026-10', [144000]]
  ]);
  const b = I.backtestReturns(rows, {});
  assert.equal(b.m12.status, 'ok', '12개월 산출');
  assert.equal(b.m12.fromMonth, '2025-10');
  assert.equal(b.m12.pct, 12.5);                   // 128,000 → 144,000
  assert.equal(b.m24.status, 'ok', '24개월 산출');
  assert.equal(b.m24.fromMonth, '2024-10');
  assert.equal(b.m24.pct, 28.57);                  // 112,000 → 144,000
});

test('유사 평형 합산: 철산센트럴푸르지오는 81A·81B가 함께 집계된다', () => {
  const c = DATA.complexes.find((x) => x.complexNo === '122487');
  assert.equal(c.smallestType.householdsOfType, 443);      // 295 + 148
  assert.equal(c.includedTypes.length, 2);
  assert.ok(c.includedTypes.some((t) => t.indexOf('81A') === 0));
  assert.ok(c.includedTypes.some((t) => t.indexOf('81B') === 0));
  const y2026 = c.monthlyTrades.filter((m) => m.month.startsWith('2026')).reduce((s, m) => s + m.count, 0);
  assert.ok(y2026 >= 9, `2026년 합산 거래 ${y2026}건`);
  assert.equal(c.monthlyTrades.length, 35);
  assert.equal(c.monthlyTrades[0].month, '2024-01');
  assert.equal(c.monthlyTrades[34].month, '2026-11');
});

test('호가 분포: 최저·중위·최고 호가가 매물 목록과 일치한다', () => {
  DATA.complexes.forEach((c) => {
    const asks = c.listings.asks || [];
    if (!asks.length) return;
    assert.equal(c.listings.minAskMan, Math.min(...asks), `${c.name}: 최저`);
    assert.equal(c.listings.maxAskMan, Math.max(...asks), `${c.name}: 최고`);
    assert.ok(c.listings.medianAskMan >= c.listings.minAskMan && c.listings.medianAskMan <= c.listings.maxAskMan);
  });
});

test('공개 저장소에 개인 호칭이 남아 있지 않다', () => {
  const text = fs.readFileSync(dataPath, 'utf8');
  const personalName = String.fromCharCode(0xC694, 0xB839);
  assert.equal(text.includes(personalName), false);
  assert.equal(text.includes('yol' + 'yeong'), false);
  const raw = fs.readFileSync(path.join(__dirname, '..', 'raw', 'data-2026-11-30-initial.json'), 'utf8');
  assert.equal(raw.includes(personalName), false);
});

// ======================================================================
// 2026-11-30 추가 — 13억 매수 판단 기능(적정가·하락·공급·환금성·금융·5질문) QA
// 각 테스트는 예상값과 실제값을 함께 단언한다.
// ======================================================================
import { spawnSync } from 'node:child_process';

const ALL = I.analyzeAll(DATA, 'smallest', { freshnessDays: 0 });
const C120522 = ALL.complexes.find((c) => c.complexNo === '120522');

function rowsFrom(pairs) {
  return pairs.map(([month, prices]) => ({
    month, count: prices.length,
    avgPriceMan: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : null,
    pricesMan: prices.slice(), medianPriceMan: prices.length ? prices.slice().sort((a, b) => a - b)[Math.floor(prices.length / 2)] : null
  }));
}

test('① 정상 입력 — 적정 매수가는 3·6·12개월 중앙값 사이에서 가중 평균된다', () => {
  const r = I.calcFairPrice({
    monthly: rowsFrom([['2026-09', [100000, 104000]], ['2026-10', [102000]], ['2026-11', [106000]],
      ['2026-06', [96000, 98000]], ['2026-03', [94000]], ['2025-12', [92000, 94000]]]),
    minAskMan: 110000, medianAskMan: 112000, recentTradeMan: 106000
  });
  const expected = Math.round((102000 * 0.4 + 99000 * 0.35 + 95000 * 0.25) / 1);
  assert.equal(r.m3.medianMan, 103000);            // 예상 103,000 (100,102,104,106의 중앙값) / 실제
  assert.equal(r.m6.medianMan, 101000);            // 2026-06~11 중앙값 101,000
  assert.equal(r.fairPriceMan > 95000 && r.fairPriceMan < 102000, true, `적정가 ${r.fairPriceMan}는 6·12개월 중앙값 사이`);
  assert.equal(r.negotiationTargetMan, Math.round(r.fairPriceMan * 0.97));
  assert.equal(r.gaps.fairVsMinAskPct, Math.round((r.fairPriceMan - 110000) / 110000 * 1000) / 10);
  assert.ok(Math.abs(expected - r.fairPriceMan) < 4000);
});

test('② 결측 데이터 — 전세가율·공급부담률은 임의 기본값 없이 null/산출 불가', () => {
  const j = I.jeonseRatioActual({ salePrices: [100000, 101000, 102000], jeonseDeposits: [] });
  assert.equal(j.ratioPct, null);                   // 45% 같은 기본값 금지
  assert.equal(j.status, 'missing');
  assert.equal(j.usableForScore, false);
  const s = I.supplyBurdenRate(null, 193191);
  assert.equal(s.pct, null);
  const f = I.calcFairPrice({ monthly: [], minAskMan: null });
  assert.equal(f.fairPriceMan, null);
  assert.equal(f.status, 'missing');
  const d = I.simulateDownside({ buyPriceMan: null });
  assert.equal(d.status, 'missing');
});

test('③ 데이터 0건 — 거래가 없으면 건수 0·무거래 기간을 표시하고 비율은 내지 않는다', () => {
  const zero = rowsFrom([['2026-11', []], ['2026-10', []], ['2026-09', []]]);
  const l = I.analyzeLiquidity({ monthly: zero, asOfMonth: '2026-11', households: 500, householdsOfType: 100, listingCount: 5 });
  assert.equal(l.count3m, 0);
  assert.equal(l.count12m, 0);
  assert.equal(l.turnover.rateHouseholdsPct, 0);
  assert.equal(l.listingToTrade.ratioPct, 0);
  assert.equal(l.status, 'missing');
  const b = I.backtestReturns(zero, {});
  assert.equal(b.m3.status, 'missing');
  assert.equal(b.sample, 0);
});

test('④ 중복 거래 — 같은 계약이 두 번 들어오면 1건만 남는다', () => {
  const raw = [
    { date: '2026-05-01', priceMan: 100000, floor: 5, areaM2: 59.9 },
    { date: '2026-05-01', priceMan: 100000, floor: 5, areaM2: 59.9 },
    { date: '2026-05-02', priceMan: 101000, floor: 6, areaM2: 59.9 }
  ];
  const n = I.normalizeTrades(raw);
  assert.equal(n.total, 3);
  assert.equal(n.duplicates, 1);     // 예상 1 / 실제
  assert.equal(n.trades.length, 2);  // 예상 2 / 실제
});

test('⑤ 해제 거래 — 계약해제·취소 표기는 분포에서 빠진다', () => {
  const raw = [
    { date: '2026-05-01', priceMan: 100000, status: '계약해제' },
    { date: '2026-05-02', priceMan: 101000, isCancelled: true },
    { date: '2026-05-03', priceMan: 102000 },
    { date: '2026-05-04', priceMan: 103000, cancelReason: '취소' }
  ];
  const n = I.normalizeTrades(raw);
  assert.equal(n.cancelled, 3);      // 예상 3 / 실제
  assert.equal(n.trades.length, 1);
  assert.equal(n.trades[0].priceMan, 102000);
});

test('⑥ 잘못된 단지·면적 — 면적 허용범위를 벗어난 거래는 창 집계에서 제외된다', () => {
  const trades = [
    { date: '2026-05-01', priceMan: 100000, areaM2: 59.9 },
    { date: '2026-05-02', priceMan: 150000, areaM2: 84.9 },   // 다른 평형
    { date: '2026-05-03', priceMan: 101000, areaM2: 60.2 }
  ];
  const w = I.countTradesInWindow(trades, { asOfMonth: '2026-05', months: 1, areaM2: 59.9, areaTolerance: 3 });
  assert.equal(w.count, 2);          // 예상 2 / 실제
  const bad = I.normalizeTrades([{ date: '2026-13-40', priceMan: 100000 }, { date: '2026-05-01', priceMan: 'abc' }]);
  assert.equal(bad.invalid, 2);      // 예상 2 / 실제
});

test('⑦ 금리 변화 — 4·5·6·7% 상환액과 +1/+2%p 스트레스가 단조 증가한다', () => {
  const f = I.simulateFinanceTax({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 2 });
  const p = f.paymentTable.map((r) => r.equalPaymentMan);
  assert.equal(p.length, 4);
  assert.equal(p[0] < p[1] && p[1] < p[2] && p[2] < p[3], true, `상환액 ${p.join(' < ')}`);
  assert.equal(f.stress.length, 2);
  assert.equal(f.stress[0].addPp, 1);
  assert.equal(f.stress[1].monthlyMan > f.stress[0].monthlyMan, true);
  const ep = f.paymentTable[0];
  assert.equal(ep.equalPrincipalFirstMan > ep.equalPaymentMan, true, '원금균등 첫 달이 원리금균등보다 큼');
  assert.equal(ep.equalPrincipalInterestMan < ep.equalPaymentInterestMan, true, '원금균등 총이자가 더 적음');
});

test('⑧ 가격 하락 시나리오 — -5·-10·-15·-20·-30% 손익이 단조 감소하고 손익분기 매도가가 매수가 위', () => {
  const d = I.simulateDownside({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 2 });
  const pnl = d.scenarios.map((s) => s.equityPnlMan);
  assert.equal(d.scenarios.length, 5);
  assert.equal(pnl[0] > pnl[1] && pnl[1] > pnl[2] && pnl[2] > pnl[3] && pnl[3] > pnl[4], true, `손익 ${pnl.join(' > ')}`);
  assert.equal(d.breakevenSellPriceMan > 130000, true, '취득·보유비용 때문에 본전 매도가는 매수가보다 높다');
  const s10 = d.scenarios[1];
  const manual = (s10.sellPriceMan - s10.remainingLoanMan - s10.sellCostMan) - d.equityInMan - s10.holdingOutflowMan - (d.loanAmountMan - s10.remainingLoanMan);
  assert.ok(Math.abs(manual - s10.equityPnlMan) <= 2, `자기자본 손익 ${s10.equityPnlMan} ≈ 계산 ${Math.round(manual)}`);
});

test('⑨ 모바일 레이아웃 — 뷰포트 메타·가로 스크롤 차트·시뮬레이터 그리드가 있다', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('name="viewport"'));
  assert.ok(html.includes('chart-scroll'));
  assert.ok(html.includes('.sim-grid'));
  assert.ok(html.includes('data-tab="sim"'));
  assert.ok(html.includes('@media(max-width:620px)'));
});

test('⑩ 수집 검증 스크립트 — 정상 데이터는 통과(exit 0), 깨진 데이터는 경고·오류로 실패(exit 1)', () => {
  const ok = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'validate_data.mjs')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout);
  const badPath = path.join(__dirname, 'tmp-broken.json');
  const broken = JSON.parse(JSON.stringify(DATA));
  broken.complexes[0].monthlyTrades[0].count = 99;  // 건수 ≠ 가격 배열 길이
  delete broken.meta.fetchedAt;
  fs.writeFileSync(badPath, JSON.stringify(broken));
  const bad = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'validate_data.mjs'), '--data', badPath], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.ok((bad.stdout + bad.stderr).length > 0);
  fs.unlinkSync(badPath);
});

test('⑪ 5가지 질문 — 모든 단지(13곳)·선택 단지 모두 5문항과 판정을 돌려주고, 결측은 산출 불가로 남긴다', () => {
  const q = ALL.fiveQuestions;
  assert.equal(q.aggregate.questions.length, 5);
  assert.equal(Object.keys(q.byComplex).length, DATA.complexes.length);
  const missing = I.evaluateFiveQuestions({});
  assert.equal(missing.questions.length, 5);
  assert.equal(missing.questions.every((x) => x.level === 'unknown' && x.status === 'missing'), true);
  assert.equal(missing.summary.answered, 0);
});

test('전세 실거래 — 원장이 있는 단지는 3개년 시계열과 보증금 범위가 맞고, 0건 단지는 산출 보류 사유를 남긴다', () => {
  DATA.complexes.forEach((c) => {
    assert.equal(c.jeonseTrades.length, 35, c.name);
    const s = c.jeonseSummary;
    if (s.rawCount === 0) {
      assert.match(s.note || '', /산출 보류/, `${c.name} 전세 0건 사유`);
      return;
    }
    assert.ok(s.rawCount > 0, `${c.name} 전세 원천 ${s.rawCount}건`);
    c.jeonseTrades.forEach((m) => {
      if (m.count > 0) {
        assert.ok(m.medianDepositMan >= Math.min(...m.depositsMan));
        assert.ok(m.medianDepositMan <= Math.max(...m.depositsMan));
      }
    });
  });
  const c = DATA.complexes.find((x) => x.complexNo === '122487');
  assert.ok(c.jeonseSummary.tradeCount3y >= 100, `철산센트럴 전세 ${c.jeonseSummary.tradeCount3y}건`);
});

test('보유기간별 세후 수익률 — 가격 보합이면 비용 때문에 3년 > 5년 > 10년 순으로 나빠진다', () => {
  const f = I.simulateFinanceTax({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11 });
  const n = f.holding.map((h) => h.netPct);
  assert.equal(n[0] > n[1] && n[1] > n[2], true, `세후 ${n.join(' > ')}`);
  assert.equal(f.holding[0].remainingLoanMan > f.holding[2].remainingLoanMan, true, '오래 보유할수록 대출잔액이 줄어든다');
});

// ================================================================ 2021~ 이력·층별·적정가 검증·국면 백테스트
test('국면 분류 — 2022~2023은 금리 상승기, 12개월 모멘텀 ±2%로 상승장·하락장, 이력 부족은 판정 유보', () => {
  const rows = [];
  // 2021 상승 → 2022~2023 하락 → 2024 반등
  const put = (m, p) => rows.push([m, [p, p]]);
  for (let m = 1; m <= 12; m++) put(`2021-${String(m).padStart(2, '0')}`, 100000 + m * 1000);
  for (let m = 1; m <= 12; m++) put(`2022-${String(m).padStart(2, '0')}`, 112000 - m * 1000);
  for (let m = 1; m <= 12; m++) put(`2023-${String(m).padStart(2, '0')}`, 100000 - m * 1000);
  for (let m = 1; m <= 6; m++) put(`2024-${String(m).padStart(2, '0')}`, 88000 + m * 1500);
  const series = I.tradeMonthlySeries(rows.map(([month, prices]) => ({ d: month + '-15', f: 10, p: prices[0] })));
  const idx = (m) => series.findIndex((x) => x.month === m);
  assert.equal(I.regimeOfMonth(series, idx('2021-06')), '판정 유보'); // 12개월 이력 없음
  assert.equal(I.regimeOfMonth(series, idx('2022-06')), '금리 상승기');
  assert.equal(I.regimeOfMonth(series, idx('2023-11')), '금리 상승기');
  assert.equal(I.regimeOfMonth(series, idx('2024-06')), '상승장');   // 12개월 전보다 +9.1%
});

test('거래 절벽기 — 최근 3개월 거래가 직전 12개월 중위의 50% 미만이면 절벽으로 분류한다', () => {
  const series = [];
  for (let i = 0; i < 18; i++) {
    const m = I.addMonths('2024-01', i);
    const n = i >= 12 ? 0 : 3;   // 2025-01부터 거래 급감
    series.push({ month: m, count: n, pricesMan: new Array(n).fill(100000), medianMan: n ? 100000 : null });
  }
  assert.equal(I.regimeOfMonth(series, 15), '거래 절벽기');   // 2025-04
  assert.equal(I.regimeOfMonth([{ month: '2024-01', count: 0, medianMan: null }], 0), '판정 유보');
});

test('5년 이력 통계 — 고점 대비 하락률·연도별·국면별·3·6·12·24개월 수익률을 실거래만으로 계산한다', () => {
  const trades = [
    { d: '2021-06-10', f: 5, p: 100000 }, { d: '2021-12-10', f: 9, p: 120000 },
    { d: '2022-06-10', f: 7, p: 90000 }, { d: '2023-06-10', f: 3, p: 80000 },
    { d: '2024-06-10', f: 11, p: 95000 }, { d: '2026-09-10', f: 15, p: 110000 },
    { d: '2026-10-10', f: 16, p: 111000 }, { d: '2026-11-10', f: 2, p: 109000 }
  ];
  const h = I.historyStats(trades, {});
  assert.equal(h.status, 'ok');
  assert.equal(h.tradeCount, 8);
  assert.equal(h.peak.month, '2021-12');
  assert.equal(h.peak.priceMan, 120000);
  assert.equal(h.currentMonth, '2026-11');
  assert.equal(h.currentMedianMan, 110000);          // 최근 3개월(110000,111000,109000) 중위
  assert.equal(h.drawdownFromPeakPct, -8.3);          // 110000/120000-1
  assert.equal(h.yearly.find((y) => y.year === '2022').medianMan, 90000);
  assert.equal(h.yearly.find((y) => y.year === '2023').changePct, -11.11);
  const upd = h.cycle.find((c) => c.key === 'peak2021');
  assert.equal(upd.medianMan, 110000);                // 2021 두 건 중위
  const hor = h.horizons[12];
  assert.equal(hor.n, 3);                             // 2021-06→2022-06, 2022-06→2023-06, 2023-06→2024-06
  assert.equal(hor.medianPct, -10);   // [-10, -11.11, +18.75]의 중위
  assert.equal(h.horizons[24].status, 'insufficient_sample'); // 24개월 표본 2건 → 표본 부족
  assert.ok(h.formula.includes('고점 대비'));
});

test('이력 없는 기간은 추정하지 않는다 — 거래가 없으면 status=missing', () => {
  const h = I.historyStats([], {});
  assert.equal(h.status, 'missing');
  assert.equal(h.series.length, 0);
  assert.ok(h.reason);
});

test('층별 비교 — 저층·중층·고층 중위가와 전체 대비 차이, 동·향 보정 없음 한계 문구', () => {
  const trades = [
    { d: '2026-01-05', f: 2, p: 90000 }, { d: '2026-02-05', f: 3, p: 92000 },
    { d: '2026-03-05', f: 10, p: 100000 }, { d: '2026-04-05', f: 20, p: 110000 },
    { d: '2026-05-05', f: null, p: 95000 }
  ];
  const f = I.floorStats(trades, {});
  const low = f.buckets.find((b) => b.key === 'low');
  const mid = f.buckets.find((b) => b.key === 'mid');
  const high = f.buckets.find((b) => b.key === 'high');
  assert.equal(low.count, 2);
  assert.equal(low.medianMan, 91000);
  assert.equal(low.status, 'insufficient_sample');   // 3건 미만
  assert.equal(mid.medianMan, 100000);
  assert.equal(f.overall.count, 5);
  assert.equal(f.unknownFloor.count, 1);
  assert.equal(f.floorCoveragePct, 80);
  assert.ok(f.note.includes('향') && f.limitation.includes('향'));
  // 전체 중위 95000 대비 고층 +15.8%, 저층 -4.2%
  assert.equal(high.diffVsOverallPct, 15.8);
  assert.equal(low.diffVsOverallPct, -4.2);
});

test('적정가 사후 검증 — 과거 시점 적정가와 이후 6개월 실현 중위가의 오차를 계산한다', () => {
  const rows = [];
  for (let i = 0; i < 36; i++) {
    const m = I.addMonths('2024-01', i);
    rows.push({ month: m, pricesMan: [100000 + i * 1000], count: 1, medianPriceMan: 100000 + i * 1000 });
  }
  const pt = I.fairPriceTrackRecord(rows, { stepMonths: 6, checkHorizonMonths: 6 });
  assert.equal(pt.status, 'ok');
  assert.ok(pt.n >= 3, `검증 표본 ${pt.n}`);
  assert.ok(pt.maePct > 0);
  assert.ok(pt.biasPct < 0);                         // 상승장에서 적정가가 실현가보다 낮게 나온다
  assert.ok(pt.samples.every((x) => x.errorPct != null));
  assert.ok(pt.formula.includes('오차율'));
});

test('국면 백테스트 — 4개 국면을 구분하고 표본 5건 미만은 성과 판정 보류로 둔다', () => {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const m = I.addMonths('2022-01', i);
    const base = 100000 + Math.round(Math.sin(i / 3) * 5000);
    const n = i % 5 === 0 ? 4 : 2;   // 거래량 변동
    rows.push({ month: m, pricesMan: new Array(n).fill(base), count: n, medianPriceMan: base });
  }
  const rb = I.regimeBacktest(rows, {});
  assert.ok(rb.byRegime['상승장']);
  assert.ok(rb.byRegime['하락장']);
  assert.ok(rb.byRegime['금리 상승기']);
  assert.ok(rb.byRegime['거래 절벽기']);
  Object.values(rb.byRegime).forEach((r) => {
    if (r.count < 5) assert.match(r.statusLabel, /표본 부족|신호 없음/);
  });
  assert.equal(rb.costPct, 4.3);
  const any = rb.signals[0];
  if (any) {
    const h = rb.signals.find((s) => s.forward[3] && s.forward[3].status === 'ok');
    if (h) assert.equal(Number((h.forward[3].pct - h.forward[3].netPct).toFixed(2)), 4.3);
  }
});

test('현금흐름 분해 — 원금상환·이자·취득·보유·매도비용·양도세가 분리되고 매도 후 현금·자기자본 IRR이 맞는다', () => {
  const f = I.simulateFinanceTax({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYearsList: [3, 5, 10] });
  const h = f.holding[0];
  assert.equal(h.taxLabel, '추정치(조건 미확정 — 참고용)');
  // 원금상환 + 대출잔액 = 대출금
  assert.equal(Math.abs((h.principalRepaidMan + h.loanBalanceMan) - 78000) <= 1, true);
  // 매도 후 현금 = 매도가 − 대출잔액 − 매도비용 − 양도세
  assert.equal(h.cashAfterSaleMan, f.exitPriceMan - h.loanBalanceMan - h.sellingCostMan - h.transferTaxMan);
  // 투입자기자본 = 자기자본 + 원금상환 + 이자 + 보유비용
  assert.equal(h.investedCashMan, f.equityInMan + h.principalRepaidMan + h.interestPaidMan + h.holdingCostMan);
  // 순현금손익은 기존 netMan과 같아야 한다(원금상환은 잔액 감소로 상쇄)
  assert.equal(h.netCashMan, h.netMan);
  // 비용 합계 = 취득 + 보유 + 매도 + 양도세 + 이자
  assert.equal(h.totalCostMan, h.acquisitionCostMan + h.holdingCostMan + h.sellingCostMan + h.transferTaxMan + h.interestPaidMan);
  assert.ok(h.equityIrrPct != null && isFinite(h.equityIrrPct), `IRR ${h.equityIrrPct}`);
  // 가격 보합이면 IRR은 음수(이자·비용 부담)
  assert.ok(h.equityIrrPct < 0, `보합 3년 IRR ${h.equityIrrPct}`);
  assert.ok(f.cashFlowFormula.includes('매도 후 현금'));
});

test('IRR — 단순 현금흐름의 내부수익률을 연환산한다', () => {
  // 1억 투입, 12개월 뒤 1.1억 회수 → 연 10%
  const flows = [-100000]; for (let i = 1; i <= 12; i++) flows.push(i === 12 ? 110000 : 0);
  assert.equal(I.irrMonthlyPct(flows), 10);
  assert.equal(I.irrMonthlyPct([-100, 100]), 0);
  assert.equal(I.irrMonthlyPct([-100, -100]), null);
});

test('매물 호가 거품 — 0.1억 단위로 묶어 매물 수를 세고, 없는 가격을 만들지 않는다', () => {
  const b = I.askPriceBuckets([143000, 143400, 147000, 152000, 152600], { bucketMan: 1000 });
  assert.deepEqual(b, [
    { priceMan: 143000, count: 2 },
    { priceMan: 147000, count: 1 },
    { priceMan: 152000, count: 1 },
    { priceMan: 153000, count: 1 }
  ]);
  assert.deepEqual(I.askPriceBuckets([], {}), []);
  assert.deepEqual(I.askPriceBuckets([null, 0, -5], {}), []);
});

test('매물 호가 배열 — 12개 단지 모두 개별 호가와 askPricesMan이 일치한다', () => {
  DATA.complexes.forEach((c) => {
    const a = (c.listings && c.listings.asks) || [];
    if (!a.length) return;
    assert.deepEqual(c.listings.askPricesMan, a.slice().sort((x, y) => x - y), c.name);
    a.forEach(p => assert.ok(p > 0 && p < 400000, `${c.name} 호가 ${p}`));
  });
});

test('매물 대비 거래 비율 — 매물 0건은 산출 불가(품귀), 매물 1건+·거래 0건은 무거래로 구분한다', () => {
  const zeroListings = I.listingToTradeRatio({ avgMonthlyTrades: 0.7, avgListingCount: 0 });
  assert.equal(zeroListings.ratioPct, null);
  assert.equal(zeroListings.listingZero, true);
  assert.equal(zeroListings.status, 'missing');
  assert.match(zeroListings.statusLabel, /매물 0건/);
  assert.match(zeroListings.note, /품귀/);
  assert.doesNotMatch(zeroListings.note, /적체|쌓였/);

  const noTrades = I.listingToTradeRatio({ avgMonthlyTrades: 0, avgListingCount: 5 });
  assert.equal(noTrades.ratioPct, 0);
  assert.equal(noTrades.tradeZero, true);
  assert.equal(noTrades.listingZero, false);
  assert.equal(noTrades.status, 'ok');
  assert.match(noTrades.statusLabel, /무거래/);

  const normal = I.listingToTradeRatio({ avgMonthlyTrades: 2, avgListingCount: 5 });
  assert.equal(normal.ratioPct, 40);
  assert.equal(normal.tradeZero, false);
  assert.equal(normal.statusLabel, '산출');

  const missing = I.listingToTradeRatio({});
  assert.equal(missing.ratioPct, null);
  assert.equal(missing.listingZero, false);
  assert.equal(missing.status, 'missing');
  assert.equal(missing.state, 'unknown');
});

test('매물 대비 거래 비율 state — ①매물 없음 ②매물 있고 3개월 0건(적체) ③매물·거래 모두 있음(소화)을 구분한다', () => {
  const noListing = I.listingToTradeRatio({ avgMonthlyTrades: 0.7, avgListingCount: 0, count3m: 2 });
  assert.equal(noListing.state, 'no-listing');
  assert.equal(noListing.ratioPct, null);

  // 매물이 있는데 3개월 거래가 0건이면 avgMonthlyTrades 가 0 이 아니어도 적체로 본다.
  const noTrade = I.listingToTradeRatio({ avgMonthlyTrades: 0.33, avgListingCount: 5, count3m: 0 });
  assert.equal(noTrade.state, 'no-trade');
  assert.equal(noTrade.tradeZero, true);
  assert.equal(noTrade.count3m, 0);

  const active = I.listingToTradeRatio({ avgMonthlyTrades: 1.33, avgListingCount: 8, count3m: 4 });
  assert.equal(active.state, 'active');
  assert.equal(active.count3m, 4);
  assert.equal(active.ratioPct, 16.63);
  assert.equal(active.tradeZero, false);
});

test('평형 매물 비중 — 현재 매물 건수 ÷ 평형 세대수(합산 기준)를 계산하고 0건도 0.0%로 둔다', () => {
  const a = I.listingSupplyRatio({ listingCount: 9, householdsOfType: 97 });
  assert.equal(a.ratioPct, 9.28);
  assert.equal(a.status, 'ok');
  assert.match(a.formula, /합산 세대수/);

  const zero = I.listingSupplyRatio({ listingCount: 0, householdsOfType: 97 });
  assert.equal(zero.ratioPct, 0);
  assert.equal(zero.status, 'ok');
  assert.match(zero.statusLabel, /0\.0%/);

  const noHh = I.listingSupplyRatio({ listingCount: 5, householdsOfType: null });
  assert.equal(noHh.ratioPct, null);
  assert.equal(noHh.status, 'missing');

  const A = I.analyzeAll(DATA, 'smallest');
  const c = A.complexes.find((x) => x.complexNo === '22555');
  assert.ok(c.listingSupply.householdsOfType > 0);
  assert.equal(c.listingSupply.listingCount, c.view.listings.dealCount);
  assert.ok(c.listingSupply.ratioPct != null);
});

// ================================================================ 매크로 이벤트(추세 탭)
test('기준금리 이력 — 날짜·월 기준으로 당시 금리를 찾고, 같은 달 결정은 날짜로 구분한다', () => {
  const path = [
    { date: '2021-08-26', ratePct: 0.75 },
    { date: '2022-11-24', ratePct: 3.25 },
    { date: '2023-01-13', ratePct: 3.50 },
    { date: '2025-05-29', ratePct: 2.50 },
    { date: '2026-11-26', ratePct: 3.25 }
  ];
  assert.equal(I.baseRateAt(path, '2021-08-26'), 0.75);
  assert.equal(I.baseRateAt(path, '2021-08-25'), null);      // 인상 전
  assert.equal(I.baseRateAt(path, '2023-01-03'), 3.25);      // 같은 달이지만 인상 전
  assert.equal(I.baseRateAt(path, '2023-01-13'), 3.50);
  assert.equal(I.baseRateAt(path, '2023-06'), 3.50);
  assert.equal(I.baseRateAt(path, '2025-06-03'), 2.50);
  assert.equal(I.baseRateAt(path, '2026-11'), 3.25);
  assert.equal(I.baseRateAt([], '2026-01'), null);
  assert.equal(I.baseRateAt(path, 'nope'), null);
});

test('매크로 이벤트 — 기간 필터·정렬·필드 정규화', () => {
  const ev = I.macroEventsInRange(DATA.macroEvents, '2024-01', '2025-12');
  assert.ok(ev.length >= 5, `이벤트 ${ev.length}건`);
  ev.forEach((e) => {
    assert.match(e.month, /^\d{4}-\d{2}$/);
    assert.ok(e.title && e.type);
    assert.equal(e.ratePct, I.baseRateAt(DATA.baseRatePath, e.date));   // 당시 기준금리 일치
  });
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i - 1].date <= ev[i].date);
  assert.equal(I.macroEventsInRange(DATA.macroEvents, '2020-01', '2020-12').length, 0);
});

test('매크로 이벤트 데이터 — 2021~2026 실제 확인 날짜만, 12·3 계엄·탄핵·대선·6·27·10·15가 들어 있다', () => {
  const dates = DATA.macroEvents.map((e) => e.date);
  ['2021-08-26', '2023-01-13', '2023-01-30', '2024-09-01', '2024-12-03', '2024-12-14',
    '2025-04-04', '2025-06-03', '2025-06-27', '2025-07-31', '2025-10-15'].forEach((d) => {
    assert.ok(dates.includes(d), `${d} 이벤트 없음`);
  });
  assert.ok(DATA.macroEvents.every((e) => /^https?:\/\//.test(e.source || '')), '출처 URL 누락');
  const sorted = dates.slice().sort();
  assert.deepEqual(dates, sorted);
});

// ================================================================ 위험 4축 · 환금성 절대 기준
test('위험 4축 — 소득·생활비 미입력이면 현금흐름·강제매도를 판정 보류로 남긴다(임의 추정 금지)', () => {
  const r = I.riskAxes({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 2 });
  assert.equal(r.axes.cashflow.status, 'missing');
  assert.match(r.axes.cashflow.statusLabel, /미입력/);
  assert.equal(r.axes.cashflow.level, 'unknown');
  assert.equal(r.axes.forcedSale.level, 'unknown');
  assert.ok(r.missingInputs.includes('월 소득'));
  assert.ok(r.missingInputs.includes('비상자금'));
  // 자기자본·장기보유는 입력 없이도 계산된다
  assert.equal(r.axes.equity.status, 'ok');
  assert.equal(r.axes.equity.rows.length, 5);
});

test('위험 4축 — 소득·생활비·비상자금을 넣으면 금리 +1/+2%p와 소득 −20%까지 계산한다', () => {
  const r = I.riskAxes({
    buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 2,
    monthlyIncomeMan: 900, monthlyLivingCostMan: 250,
    emergencyFundMan: 3000, jeonseDepositObligationMan: 0, cashNeedWithin12mMan: 500
  });
  assert.equal(r.axes.cashflow.status, 'ok');
  assert.equal(r.axes.cashflow.rows.length, 3);
  const base = r.axes.cashflow.rows[0], up2 = r.axes.cashflow.rows[2];
  assert.ok(up2.monthlyPaymentMan > base.monthlyPaymentMan);
  assert.equal(base.surplusMan, Math.round(900 - base.monthlyPaymentMan - 250));
  assert.equal(up2.surplusIncomeDown20Man, Math.round(900 * 0.8 - up2.monthlyPaymentMan - 250));
  assert.equal(r.axes.forcedSale.status, 'ok');
  assert.ok(r.axes.forcedSale.coverageMonths > 3);
  assert.equal(r.axes.forcedSale.requiredCashMan, 500);
});

test('자기자본 하락 — 평가액−대출잔액=자기자본, 원금상환은 자기자본 증가로 반영된다', () => {
  const r = I.riskAxes({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 2 });
  const row = r.axes.equity.rows.find((x) => x.dropPct === -10);
  assert.equal(row.valueMan, 117000);
  assert.equal(row.equityMan, row.valueMan - row.loanBalanceMan);
  assert.equal(row.equityLossPct, -20.5);          // (41,315 − 52,000) ÷ 52,000
  // 원금을 더 상환한 3년 보유가 2년보다 자기자본이 크다
  const r3 = I.riskAxes({ buyPriceMan: 130000, loanAmountMan: 78000, ratePct: 5.11, holdingYears: 3 });
  const row3 = r3.axes.equity.rows.find((x) => x.dropPct === -10);
  assert.ok(row3.equityMan > row.equityMan);
  assert.match(r.axes.equity.note, /평가손실/);
});

test('5번 질문 — 환금성은 절대 기준(1.0%/0.5%)과 3개월 건수로 판정한다', () => {
  const mk = (rate, trades, extra = {}) => ({
    turnoverRatePct: rate, trade3m: trades, count3m: trades, count12m: trades * 4,
    sellThroughMonths: extra.sellThroughMonths == null ? null : extra.sellThroughMonths,
    listingCount: extra.listingCount == null ? 0 : extra.listingCount,
    sellThroughNote: extra.note || null,
    quarterly: extra.quarterly || null,
    monthsSinceLastTrade: 0, turnover: { rateHouseholdsPct: rate }, listingToTrade: {}
  });
  const q = (liq) => I.evaluateFiveQuestions({ fairPrice: {}, downside: {}, supplyJeonse: {}, liquidity: liq }).questions.find((x) => x.key === 'q5');
  assert.equal(q(mk(1.2, 3)).level, 'good');
  assert.equal(q(mk(1.2, 1)).level, 'mid');       // 1건 착시 보완
  assert.equal(q(mk(0.7, 4)).level, 'mid');
  assert.equal(q(mk(0.4, 4)).level, 'bad');
  assert.equal(q(mk(0, 0)).level, 'bad');
  assert.equal(q(mk(null, 0)).level, 'unknown');
  assert.equal(q(mk(1.2, 3, { sellThroughMonths: 2.5, listingCount: 8 })).question, '필요할 때 적정 가격에 팔 수 있는가?');
});

test('매물 소화개월수와 분기 회전율 분포 — 매물÷월 거래, p25/p50을 계산한다', () => {
  const c = DATA.complexes.find((x) => x.complexNo === '103305');
  const L = I.analyzeLiquidity({
    monthly: c.monthlyTrades, households: c.households, householdsOfType: c.smallestType.householdsOfType,
    listingCount: c.listings.smallestDeal, trades2021: c.smallestType.trades2021
  });
  assert.ok(L.sellThroughMonths != null && L.sellThroughMonths > 0);
  assert.equal(L.sellThroughMonths, Math.round((c.listings.smallestDeal / (L.count3m / 3)) * 10) / 10);
  assert.ok(L.quarterly.p50 != null && L.quarterly.p25 != null);
  assert.ok(L.quarterly.p50 >= L.quarterly.p25);
  assert.equal(L.quarterly.status, 'ok');
});

test('5번 질문 2번 문구 — 하락·현금흐름·강제 매도 위험을 함께 묻는다', () => {
  const A = I.analyzeAll(DATA, 'smallest', { affordability: { monthlyIncomeMan: null } });
  const q2 = A.fiveQuestions.byComplex['103305'].fiveQuestions.questions.find((x) => x.key === 'q2');
  assert.equal(q2.question, '집값 하락·현금흐름·강제 매도 위험을 감당할 수 있는가?');
  assert.ok(q2.axes);
  assert.match(q2.evidence.join(' '), /현금흐름 안정성/);
});

// ---------------------------------------------------------------- 2026년 상반기 평균 기준점 (2026-12-03)
test('2026년 상반기 평균 — 1~6월 실거래만으로 가중평균가·월거래·월회전율을 낸다', () => {
  const rows = monthly([
    ['2025-12', [900000]],            // 기준 구간 밖
    ['2026-01', [100000, 200000]],
    ['2026-02', [300000]],
    ['2026-03', []],
    ['2026-04', []],
    ['2026-05', []],
    ['2026-06', [400000]],
    ['2026-07', [999000]]             // 기준 구간 밖
  ]);
  const h = I.h1Baseline(rows, { households: 1000, householdsOfType: 400 });
  assert.equal(h.period, '2026-01~2026-06');
  assert.equal(h.totalDeals, 4, '1~6월 4건만 센다(12월·7월 제외)');
  assert.equal(h.avgPriceMan, 250000, '(10+20+30+40)÷4 = 25만만원 = 25,000만원');
  assert.equal(h.monthlyDeals, 0.67, '4건 ÷ 6개월');
  assert.equal(h.turnoverMonthlyTypePct, 0.17, '월평균 거래 ÷ 평형 세대수 × 100');
  assert.equal(h.turnoverMonthlyComplexPct, 0.07, '월평균 거래 ÷ 단지 전체 세대수 × 100');
  assert.equal(h.status, 'ok');
  assert.equal(h.listingsUnavailable, true, '2026년 상반기 매물·호가는 수집 이전이라 없다고 표시');
});

test('2026년 상반기 거래 0건은 평균가·회전율을 만들지 않고 null로 둔다', () => {
  const rows = monthly([['2026-01', []], ['2026-02', []], ['2026-03', []], ['2026-04', []], ['2026-05', []], ['2026-06', []]]);
  const h = I.h1Baseline(rows, { households: 100, householdsOfType: 10 });
  assert.equal(h.avgPriceMan, null);
  assert.equal(h.monthlyDeals, null);
  assert.equal(h.turnoverMonthlyTypePct, null);
  assert.equal(h.status, 'no_deals');
  assert.match(h.statusLabel, /데이터 부족/);
});

test('2026년 상반기 6개월이 다 없으면 산출이 아니라 데이터 부족으로 표시한다', () => {
  const rows = monthly([['2026-01', [100000]], ['2026-02', [100000]]]);
  const h = I.h1Baseline(rows, {});
  assert.equal(h.status, 'missing_months');
  assert.equal(h.monthsWithRows, 2);
});

test('2026년 상반기 비교 — 강서힐스테이트 값이 monthlyTrades 원장과 일치한다', () => {
  const c = DATA.complexes.find((x) => x.complexNo === '103305');
  const rows = c.smallestType.monthlyTrades.filter((m) => m.month >= '2026-01' && m.month <= '2026-06');
  const total = rows.reduce((s, m) => s + m.count, 0);
  const px = rows.reduce((acc, m) => acc.concat(m.pricesMan), []);
  const avg = Math.round(px.reduce((a, b) => a + b, 0) / px.length);
  const A = I.analyzeAll(DATA, 'smallest');
  const a = A.complexes.find((x) => x.complexNo === '103305');
  assert.equal(a.h1.totalDeals, total);
  assert.equal(a.h1.avgPriceMan, avg);
  assert.equal(a.h1.monthlyDeals, Math.round((total / 6) * 100) / 100);
  assert.equal(a.h1Compare.medianAskVsH1Pct, Math.round(((a.h1Compare.medianAskMan - avg) / avg) * 1000) / 10);
  assert.equal(a.h1Compare.sellThroughMonthsAtH1, Math.round((a.h1Compare.listingsNow / a.h1.monthlyDeals) * 10) / 10);
  assert.ok(a.h1Compare.note.includes('2026-11-30'), '상반기 매물·호가는 미수집이라고 밝힌다');
});

test('2026년 상반기 평균 — 거래 0건 단지는 비우고, 나머지 단지는 값을 낸다', () => {
  const A = I.analyzeAll(DATA, 'smallest');
  const known = A.complexes.filter((c) => c.h1.avgPriceMan != null);
  assert.equal(known.length, DATA.complexes.length - 4, '래미안에스티움(39㎡ 8세대)과 일반매매 0건인 이문아이파크자이 3-1·3-2BL·휘경자이디센시아');
  ['109434', '174562', '184737', '157123'].forEach((no) => {
    const x = A.complexes.find((c) => c.complexNo === no);
    assert.equal(x.h1.totalDeals, 0, `${no} 상반기 거래 0건`);
    assert.equal(x.h1.avgPriceMan, null, `${no} 평균가 산출 보류`);
    assert.equal(x.h1.status, 'no_deals');
  });
  const rm = A.complexes.find((c) => c.complexNo === '109434');
  assert.equal(rm.h1.totalDeals, 0);
  assert.equal(rm.h1.avgPriceMan, null);
  const A59 = I.analyzeAll(DATA, 'type59');
  const rm59 = A59.complexes.find((c) => c.complexNo === '109434');
  assert.equal(rm59.h1.status, 'ok');
  assert.ok(rm59.h1.monthlyDeals > 0);
});

// ---------------------------------------------------------------- 2027 8년만기 후보 배지 (2026-12-03)
test('2027 8년만기 배지 — 서울 14곳·광명 3곳·평촌 1곳(총 18곳)에만 붙고 2017년 이후 준공 단지에는 붙지 않는다', () => {
  const A = I.analyzeAll(DATA, 'smallest');
  const badged = A.complexes.filter((c) => c.histBadge);
  assert.equal(badged.length, 18);
  assert.ok(badged.every((c) => c.approvedYear <= 2017), '배지는 2017년 이전 준공 단지에만');
  const find = (no) => A.complexes.find((c) => c.complexNo === no);
  assert.equal(find('103305').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 88건)');
  assert.equal(find('22555').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 70건)');
  assert.equal(find('11337').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 53건)');
  assert.equal(find('3457').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 40건)');
  assert.equal(find('27576').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 17건)');
  assert.equal(find('12473').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 14건)');
  assert.equal(find('109434').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 39㎡ 2건·59㎡ 78건)', '39㎡와 59㎡를 섞어 합산하지 않는다');
  assert.equal(find('25901').histBadge.label, '🏷️ 8년만기 후보·비규제 (18~19년 46건)', '광명은 비규제로 구분');
  assert.equal(find('25937').histBadge.label, '🏷️ 8년만기 후보·비규제 (18~19년 76건)', '광명 e편한세상센트레빌');
  assert.equal(find('25784').histBadge.label, '🏷️ 8년만기 후보·비규제 (18~19년 21건)', '광명 두산위브 트레지움');
  assert.equal(find('107579').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 67건)', '평촌더샵센트럴시티 — 규제지역');
  assert.equal(find('101160').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 63건)', 'DMC래미안e편한세상');
  assert.equal(find('108064').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 75건)', 'DMC파크뷰자이');
  assert.equal(find('8199').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 68건)', '이문e-편한세상');
  assert.equal(find('3275').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 80건)', '신이문 쌍용');
  assert.equal(find('2985').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 11건)', '당산 동부센트레빌');
  assert.equal(find('3801').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 47건)', '양평현대6차');
  assert.equal(find('11116').histBadge.label, '🏷️ 2027 8년만기 후보 (18~19년 33건)', '경남아너스빌');
  ['120522', '121788', '131485', '122487', '127424', '136043', '134528', '118025', '134321', '174562', '184737', '157123', '163360', '112482'].forEach((no) => assert.equal(find(no).histBadge, null, '2017년 이후 준공은 배지 없음'));
  assert.match(find('103305').histBadge.title, /공개되지 않아/, '집주인 유형 비공개 한계를 툴팁에 적는다');
});

test('배지·상반기 값은 data.json 만으로 계산된다 — 없는 값을 만들지 않는다', () => {
  // historical2018_19 가 없는 단지는 배지를 달지 않는다(임의 건수 생성 금지)
  assert.equal(I.historicalBadge({ complexNo: 'x', approvedYear: 2010 }), null);
  assert.equal(I.historicalBadge({ historical2018_19: { eligible2027Expiry: false, deals2018_19: 5 } }), null);
  assert.equal(I.historicalBadge({ historical2018_19: { eligible2027Expiry: true, isRegulated: true } }), null, '건수 없이 문구를 만들지 않는다');
});
