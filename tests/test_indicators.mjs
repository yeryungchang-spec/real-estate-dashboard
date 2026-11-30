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
  assert.equal(s.regime, '하락장');
  assert.equal(s.forward[3].pct, 1.02);
  assert.equal(s.forward[6].status, 'missing');
  assert.equal(s.forward[12].status, 'no_history');
  const agg = I.aggregateSignals([bt]);
  assert.equal(agg.signalCount, 2);
  assert.equal(agg.byHorizon[3].n, 2);
  assert.equal(agg.byHorizon[3].status, 'insufficient_sample');
  assert.equal(agg.byHorizon[3].hitRatePct, 50); // 2026-06 +1.02%, 2026-07 0%
  assert.equal(agg.regimes['하락장'].count, 2);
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
test('실제 data.json 12개 단지가 모두 계산된다(결측은 상태코드로)', () => {
  const a = I.analyzeAll(DATA, 'smallest');
  assert.equal(a.complexes.length, 12);
  assert.ok(a.market.score > 0 && a.market.score <= 100);
  assert.ok(a.market.coverage.presentFactors >= 4);
  a.complexes.forEach((c) => {
    assert.ok(c.scores.improved.score > 0, `${c.name}: 개선형 점수`);
    assert.ok(c.scores.spec.score > 0, `${c.name}: 원안 점수`);
    assert.equal(c.jeonseActual.status, 'missing', `${c.name}: 전세 실거래 미수집 → 산출 보류`);
    assert.equal(c.jeonseActual.ratioPct, null);
    if (c.view.listings.minJeonseAskMan != null) {
      assert.ok(c.jeonseAsk.ratioPct > 0, `${c.name}: 호가 전세가율`);
      assert.equal(c.jeonseAsk.basis, '호가');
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
  assert.equal(q.fields.find((f) => f.key === 'jeonseTrades').missingCount, 12);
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
