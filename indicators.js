/*!
 * indicators.js — 아파트 매수 의사결정 대시보드 지표·점수·백테스트 공용 모듈
 * calculation_version: 2.0.0
 *
 * 브라우저(index.html, window.Indicators)와 Node(node --test, require)에서 함께 쓴다.
 * 원칙
 *  - 결측값을 임의 기본값(예: 전세가율 45)으로 대체하지 않는다. 계산 불가면 null + 상태 코드를 돌려준다.
 *  - 실거래 기준과 호가 기준을 섞지 않는다.
 *  - 표본 3건 미만은 '표본 부족'으로 표시하고 점수 산정에서 제외한다(MIN_SAMPLE_DEFAULT, 설정값).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Indicators = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CALCULATION_VERSION = '2.0.0';
  var MIN_SAMPLE_DEFAULT = 3;

  var STATUS = Object.freeze({
    OK: 'ok',
    INSUFFICIENT: 'insufficient_sample', // 표본 부족
    MISSING: 'missing',                  // 데이터 부족/산출 보류
    PENDING: 'pending',                  // 미집계(수집 예정)
    NO_HISTORY: 'no_history'             // 2025년 이전 이력 미수집
  });

  var STATUS_LABEL = Object.freeze({
    ok: '산출',
    insufficient_sample: '표본 부족',
    missing: '데이터 부족/산출 보류',
    pending: '미집계',
    no_history: '데이터 부족(관측 시작 이전 이력 없음)'
  });

  // ---------------------------------------------------------------- 숫자 유틸
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
  function toNum(v) {
    if (isNum(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      var n = Number(v.replace(/,/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
  function sum(arr) { return (arr || []).reduce(function (s, v) { var n = toNum(v); return s + (n == null ? 0 : n); }, 0); }
  function mean(arr) {
    var a = (arr || []).map(toNum).filter(function (v) { return v != null; });
    return a.length ? sum(a) / a.length : null;
  }
  function median(arr) {
    var a = (arr || []).map(toNum).filter(function (v) { return v != null; }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function round(v, d) {
    var n = toNum(v);
    if (n == null) return null;
    var p = Math.pow(10, d == null ? 1 : d);
    return Math.round(n * p) / p;
  }
  function pctChange(cur, prev) {
    var c = toNum(cur), p = toNum(prev);
    if (c == null || p == null || p === 0) return null;
    return ((c - p) / Math.abs(p)) * 100;
  }
  function pearson(xs, ys) {
    var pairs = [];
    for (var i = 0; i < Math.min(xs.length, ys.length); i++) {
      var x = toNum(xs[i]), y = toNum(ys[i]);
      if (x != null && y != null) pairs.push([x, y]);
    }
    if (pairs.length < 3) return null;
    var mx = mean(pairs.map(function (p) { return p[0]; }));
    var my = mean(pairs.map(function (p) { return p[1]; }));
    var num = 0, dx = 0, dy = 0;
    pairs.forEach(function (p) {
      num += (p[0] - mx) * (p[1] - my);
      dx += Math.pow(p[0] - mx, 2);
      dy += Math.pow(p[1] - my, 2);
    });
    if (dx === 0 || dy === 0) return null;
    return num / Math.sqrt(dx * dy);
  }

  // ---------------------------------------------------------------- 날짜·월 유틸
  function monthOf(dateStr) {
    var m = String(dateStr || '').match(/^(\d{4})-(\d{2})/);
    return m ? m[1] + '-' + m[2] : null;
  }
  function isMonthStr(s) { return /^\d{4}-\d{2}$/.test(String(s || '')); }
  /** 계약일 검증: 월 01~12, 일 01~31만 허용(2026-13-40 같은 오류 차단). */
  function isValidDealDate(s) {
    var m = String(s || '').match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
    if (!m) return false;
    var mm = parseInt(m[2], 10), dd = m[3] ? parseInt(m[3], 10) : 1;
    return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
  }
  function monthIndex(month) {
    var m = String(month || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return null;
    return parseInt(m[1], 10) * 12 + (parseInt(m[2], 10) - 1);
  }
  function monthFromIndex(idx) {
    var y = Math.floor(idx / 12), mo = (idx % 12) + 1;
    return y + '-' + (mo < 10 ? '0' + mo : String(mo));
  }
  function addMonths(month, k) {
    var i = monthIndex(month);
    return i == null ? null : monthFromIndex(i + (k || 0));
  }
  function monthDiff(from, to) {
    var a = monthIndex(from), b = monthIndex(to);
    return (a == null || b == null) ? null : b - a;
  }
  /** 대시보드 표기('26.01', '26.11(잠정)') → 'YYYY-MM' + partial 여부 */
  function parseShortMonth(label) {
    var s = String(label || '');
    var partial = /잠정/.test(s);
    var m = s.match(/(\d{2,4})\.(\d{1,2})/);
    if (!m) return { month: null, partial: partial, label: s };
    var y = m[1].length === 2 ? '20' + m[1] : m[1];
    var mo = m[2].length === 1 ? '0' + m[2] : m[2];
    return { month: y + '-' + mo, partial: partial, label: s };
  }

  // ---------------------------------------------------------------- 거래 정규화
  var CANCEL_WORDS = ['해제', '취소', 'cancel', 'cancelled', 'canceled'];
  function isCancelledTrade(t) {
    if (!t) return false;
    if (t.cancelled === true || t.isCancelled === true || t.isCanceled === true) return true;
    var fields = [t.status, t.dealType, t.cancelType, t.cancelReason, t.state];
    for (var i = 0; i < fields.length; i++) {
      var v = String(fields[i] == null ? '' : fields[i]).toLowerCase();
      if (!v) continue;
      for (var j = 0; j < CANCEL_WORDS.length; j++) {
        if (v.indexOf(CANCEL_WORDS[j]) !== -1) return true;
      }
    }
    return false;
  }

  /**
   * 원천 거래 배열을 정규화한다: 계약해제 제외, 중복 제거, 가격·계약월 정리.
   * 반환: { trades, cancelled, duplicates, invalid, total }
   */
  function normalizeTrades(rawTrades) {
    var out = [], cancelled = 0, duplicates = 0, invalid = 0, seen = {};
    (rawTrades || []).forEach(function (t) {
      if (!t) { invalid++; return; }
      if (isCancelledTrade(t)) { cancelled++; return; }
      var price = toNum(t.priceMan != null ? t.priceMan : (t.price != null ? t.price : t.dealAmountMan));
      var date = String(t.date || t.contractDate || t.dealDate || '');
      if (price == null || price <= 0 || !isValidDealDate(date)) { invalid++; return; }
      var key = [t.complexId || t.complexNo || '', date, price, t.floor || '', t.areaM2 || t.exclusiveM2 || ''].join('|');
      if (seen[key]) { duplicates++; return; }
      seen[key] = true;
      out.push({
        complexNo: t.complexNo || t.complexId || null,
        date: date,
        month: monthOf(date),
        priceMan: price,
        floor: t.floor || null,
        areaM2: toNum(t.areaM2 != null ? t.areaM2 : t.exclusiveM2),
        dealType: t.dealType || null,
        source: t.source || null
      });
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return { trades: out, cancelled: cancelled, duplicates: duplicates, invalid: invalid, total: (rawTrades || []).length };
  }

  function countTradesInWindow(trades, opts) {
    var o = opts || {};
    var norm = Array.isArray(trades) && trades.length && trades[0].priceMan != null && trades[0].month ? trades : normalizeTrades(trades).trades;
    var asOf = o.asOfMonth;
    var months = o.months == null ? 3 : o.months;
    if (!asOf) {
      norm.forEach(function (t) { if (!asOf || t.month > asOf) asOf = t.month; });
    }
    var from = addMonths(asOf, -(months - 1));
    var areaTol = o.areaTolerance == null ? 3 : o.areaTolerance;
    var list = norm.filter(function (t) {
      if (!t.month || !from) return false;
      if (t.month < from || t.month > asOf) return false;
      if (o.areaM2 != null && t.areaM2 != null && Math.abs(t.areaM2 - o.areaM2) > areaTol) return false;
      return true;
    });
    return { count: list.length, fromMonth: from, toMonth: asOf, trades: list };
  }

  // ---------------------------------------------------------------- 3.1 가격·거래 지표
  /** 월별 집계(monthlyTrades2026)를 표준 시계열로 바꾼다. 중앙값 우선. */
  function monthlySeries(monthly) {
    return (monthly || []).map(function (m) {
      var prices = (m.pricesMan || []).map(toNum).filter(function (v) { return v != null && v > 0; });
      return {
        month: m.month,
        count: toNum(m.count) == null ? prices.length : toNum(m.count),
        medianMan: prices.length ? round(median(prices), 0) : (toNum(m.medianPriceMan) != null ? toNum(m.medianPriceMan) : null),
        avgPriceMan: toNum(m.avgPriceMan),
        pricesMan: prices,
        isPartial: m.isPartial === true
      };
    }).sort(function (a, b) { return a.month < b.month ? -1 : a.month > b.month ? 1 : 0; });
  }

  function latestCompleteMonth(monthly, fallbackMonth) {
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    if (series.length) return series[series.length - 1].month;
    var any = monthlySeries(monthly);
    return any.length ? any[any.length - 1].month : (fallbackMonth || null);
  }

  /**
   * 3개월 평균 거래량. 진행 중인 당월(partial)은 제외한다.
   * availableMonths가 3보다 적으면 실제 확보 월수로 나누고 complete=false로 알린다.
   */
  function avgMonthlyVolume(monthly, opts) {
    var o = opts || {};
    var months = o.months == null ? 3 : o.months;
    var series = monthlySeries(monthly).filter(function (m) {
      if (o.excludePartial !== false && m.isPartial) return false;
      if (o.asOfMonth && m.month > o.asOfMonth) return false;
      return true;
    });
    var last = series.slice(-months);
    if (!last.length) return { avg: null, monthsUsed: 0, complete: false, window: null };
    return {
      avg: sum(last.map(function (m) { return m.count; })) / last.length,
      monthsUsed: last.length,
      complete: last.length === months,
      window: { fromMonth: last[0].month, toMonth: last[last.length - 1].month }
    };
  }

  /** 직전 동일 기간 대비 거래량 변화율(%) — '거래 회복력' 입력값 */
  function volumeRecovery(monthly, opts) {
    var o = opts || {};
    var months = o.months == null ? 3 : o.months;
    var series = monthlySeries(monthly).filter(function (m) { return !(o.excludePartial !== false && m.isPartial); });
    var last = series.slice(-months);
    var prev = series.slice(-months * 2, -months);
    if (last.length < months || prev.length < months) return { pct: null, status: STATUS.MISSING };
    var a = sum(last.map(function (m) { return m.count; })), b = sum(prev.map(function (m) { return m.count; }));
    return { pct: pctChange(a, b), status: b === 0 ? STATUS.MISSING : STATUS.OK, current: a, previous: b,
      window: { current: [last[0].month, last[last.length - 1].month], previous: [prev[0].month, prev[prev.length - 1].month] } };
  }

  /**
   * 거래회전율(세대수 기준): 최근 N개월 유효 거래 건수 / 비교 가능한 세대수 × 100.
   * 전체 세대수와 해당 평형 세대수를 각각 표기하고, 평형 모수가 없으면 null로 둔다.
   */
  function tradeTurnoverRate(opts) {
    var o = opts || {};
    var months = o.months == null ? 3 : o.months;
    var count = toNum(o.tradeCount);
    var typeCount = toNum(o.typeTradeCount);
    var hh = toNum(o.households);
    var hhType = toNum(o.householdsOfType);
    var minSample = o.minSample == null ? MIN_SAMPLE_DEFAULT : o.minSample;
    var status = count == null ? STATUS.MISSING : (count < minSample ? STATUS.INSUFFICIENT : STATUS.OK);
    return {
      months: months,
      window: o.window || null,
      tradeCount: count,
      typeTradeCount: typeCount,
      rateHouseholdsPct: (count != null && hh > 0) ? round((count / hh) * 100, 2) : null,
      rateTypePct: (typeCount != null && hhType > 0) ? round((typeCount / hhType) * 100, 2) : null,
      denominator: { households: hh, householdsOfType: hhType },
      minSample: minSample,
      status: status,
      statusLabel: STATUS_LABEL[status],
      formula: '최근 ' + months + '개월 유효 거래 건수 / 세대수 × 100'
    };
  }

  /** 매물 대비 거래 비율: 최근 월평균 거래량 / 매물 수 × 100 (거래회전율과 별개 지표) */
  /**
   * 평형 매물 비중 = 현재 매물 건수 ÷ 해당 평형(합산 시 합산) 전체 세대수 × 100.
   * 매물 0건이면 0%로 계산하되 '산출 불가'가 아니라 '매물 없음(0.0%)'으로 둔다.
   */
  function listingSupplyRatio(opts) {
    var o = opts || {};
    var listings = toNum(o.listingCount);
    var hh = toNum(o.householdsOfType);
    var ok = listings != null && listings >= 0 && hh != null && hh > 0;
    return {
      listingCount: listings,
      householdsOfType: hh,
      ratioPct: ok ? round((listings / hh) * 100, 2) : null,
      status: ok ? STATUS.OK : STATUS.MISSING,
      statusLabel: ok ? (listings === 0 ? '매물 없음(0.0%)' : '산출') : '세대수 미확보',
      note: ok ? null : '평형 세대수(householdsOfType)를 확인할 수 없어 매물 비중을 내지 않는다.',
      formula: '현재 매물 건수 ÷ 평형 전체 세대수 × 100 (유사 평형 합산 시 합산 세대수 기준)'
    };
  }

  /**
   * 매물 대비 거래 비율 = 최근 월평균 거래량 ÷ 현재 매물 수 × 100.
   *  - 매물 0건: 비율을 내지 않는다(품귀 상태 — '적체'로 표현하지 않는다).
   *  - 매물 1건 이상·거래 0건: 비율은 0%지만 라벨을 '최근 3개월 무거래'로 따로 둔다.
   *  - state 로 세 경우를 기계적으로 구분한다:
   *      'no-listing' 매물 0건(품귀) · 'no-trade' 매물은 있는데 3개월 거래 0건(적체) · 'active' 매물·거래 모두 있음
   *    화면 배지는 이 state 를 그대로 쓴다(매물 없음 / 적체 / 소화).
   */
  function listingToTradeRatio(opts) {
    var o = opts || {};
    var avgTrades = toNum(o.avgMonthlyTrades);
    var listings = toNum(o.avgListingCount);
    var count3m = toNum(o.count3m);
    var listingZero = listings != null && listings === 0;
    var tradeZero = count3m != null ? count3m === 0 : (avgTrades != null && avgTrades === 0);
    var has = avgTrades != null && listings != null && listings > 0;
    var state = listingZero ? 'no-listing' : (has ? (tradeZero ? 'no-trade' : 'active') : 'unknown');
    var statusLabel = has
      ? (tradeZero ? '최근 3개월 무거래' : STATUS_LABEL.ok)
      : (listingZero ? '매물 0건 — 산출 불가' : STATUS_LABEL.missing);
    return {
      ratioPct: has ? round((avgTrades / listings) * 100, 2) : null,
      avgMonthlyTrades: avgTrades,
      avgListingCount: listings,
      count3m: count3m,
      listingZero: listingZero,
      tradeZero: tradeZero,
      state: state,
      status: has ? STATUS.OK : STATUS.MISSING,
      statusLabel: statusLabel,
      note: has
        ? (tradeZero ? '매물은 있으나 최근 3개월 거래 0건 — 비율 0%는 수요 부재가 아니라 표본 부족일 수 있다' : null)
        : (listingZero ? '현재 매물 0건(품귀) — 비율을 내지 않는다. 매물이 없는 상태로 소화 속도를 논할 수 없다.' : '매물 수 또는 월평균 거래량 미확보'),
      formula: '최근 월평균 거래량 / 매물 수 × 100 · state = 매물 0건(no-listing) / 매물 있음·3개월 0건(no-trade) / 소화(active)'
    };
  }

  /** 신고가·신저가 비중: 관측기간 내 직전 최고/최저가 경신 거래 비중. 월 내부 순서는 알 수 없어 월 단위로 비교한다. */
  function newHighLowShare(opts) {
    var o = opts || {};
    var series = monthlySeries(o.monthly).filter(function (m) { return m.count > 0; });
    var minSample = o.minSample == null ? MIN_SAMPLE_DEFAULT : o.minSample;
    var max = toNum(o.baselineHighMan), min = toNum(o.baselineLowMan);
    var high = 0, low = 0, sample = 0, monthsUsed = 0;
    series.forEach(function (m, idx) {
      var prices = m.pricesMan || [];
      if (!prices.length) return;
      if (max != null || min != null) {
        prices.forEach(function (p) {
          sample++;
          if (max != null && p > max) high++;
          if (min != null && p < min) low++;
        });
        monthsUsed++;
      }
      if (max == null || Math.max.apply(null, prices) > max) max = Math.max.apply(null, prices);
      if (min == null || Math.min.apply(null, prices) < min) min = Math.min.apply(null, prices);
    });
    var status = sample === 0 ? STATUS.MISSING : (sample < minSample ? STATUS.INSUFFICIENT : STATUS.OK);
    return {
      sample: sample, monthsUsed: monthsUsed,
      newHighCount: high, newLowCount: low,
      newHighSharePct: sample ? round((high / sample) * 100, 1) : null,
      newLowSharePct: sample ? round((low / sample) * 100, 1) : null,
      status: status, statusLabel: STATUS_LABEL[status], minSample: minSample,
      window: series.length ? { fromMonth: series[0].month, toMonth: series[series.length - 1].month } : null,
      definition: '관측기간 내 월별 실거래가가 직전 관측 최고가/최저가를 경신한 건수 ÷ 비교 가능 거래 건수 × 100 (첫 월은 기준선으로 제외)'
    };
  }

  function changeFromPeak(currentMan, peakMan) {
    var c = toNum(currentMan), p = toNum(peakMan);
    if (c == null || p == null || p === 0) return null;
    return round(((c - p) / p) * 100, 1);
  }

  function volumeYoY(cur, prevYear) {
    var c = toNum(cur), p = toNum(prevYear);
    if (c == null || p == null) return { pct: null, status: STATUS.MISSING };
    if (p === 0) return { pct: null, status: STATUS.MISSING, note: '전년 동월 0건 → 산출 불가' };
    return { pct: round(((c - p) / p) * 100, 1), status: STATUS.OK, current: c, previousYear: p };
  }

  function listingChangeRate(cur, prev) {
    var c = toNum(cur), p = toNum(prev);
    if (c == null || p == null || p === 0) return { pct: null, status: STATUS.MISSING, note: '이전 기준일 매물 수 미확보' };
    return { pct: round(((c - p) / p) * 100, 1), status: STATUS.OK, current: c, previous: p };
  }

  // ---------------------------------------------------------------- 3.2 전세·임대 지표
  /**
   * 실거래 전세가율: 최근 N개월 전세 실거래 보증금 중앙값 / 매매 실거래가 중앙값 × 100.
   * 표본 3건 미만이면 '표본 부족', 전세 실거래가 없으면 '데이터 부족/산출 보류'(임의 기본값 금지).
   */
  function jeonseRatioActual(opts) {
    var o = opts || {};
    var minSample = o.minSample == null ? MIN_SAMPLE_DEFAULT : o.minSample;
    var salePrices = (o.salePrices || []).map(toNum).filter(function (v) { return v != null && v > 0; });
    var jeonsePrices = (o.jeonseDeposits || []).map(toNum).filter(function (v) { return v != null && v > 0; });
    var saleMedian = median(salePrices), jeonseMedian = median(jeonsePrices);
    var status, reason = null;
    if (!jeonsePrices.length) { status = STATUS.MISSING; reason = '전세 실거래 표본 없음(미집계)'; }
    else if (!salePrices.length) { status = STATUS.MISSING; reason = '매매 실거래 표본 없음'; }
    else if (salePrices.length < minSample || jeonsePrices.length < minSample) {
      status = STATUS.INSUFFICIENT;
      reason = '표본 부족(매매 ' + salePrices.length + '건 / 전세 ' + jeonsePrices.length + '건, 기준 ' + minSample + '건)';
    } else status = STATUS.OK;
    var ratio = (saleMedian && jeonseMedian) ? round((jeonseMedian / saleMedian) * 100, 1) : null;
    return {
      basis: '실거래',
      ratioPct: ratio,
      gapMan: (saleMedian != null && jeonseMedian != null) ? Math.round(saleMedian - jeonseMedian) : null,
      saleMedianMan: saleMedian, jeonseMedianMan: jeonseMedian,
      saleSample: salePrices.length, jeonseSample: jeonsePrices.length,
      period: o.period || null, minSample: minSample,
      status: status, statusLabel: STATUS_LABEL[status], reason: reason,
      usableForScore: status === STATUS.OK,
      formula: '전세 실거래 보증금 중앙값 / 매매 실거래가 중앙값 × 100'
    };
  }

  /** 호가 전세가율: 매매 최저 호가 vs 전세 최저 호가 (실거래와 합산 금지) */
  function jeonseRatioAsk(opts) {
    var o = opts || {};
    var saleAsk = toNum(o.saleAskMan), jeonseAsk = toNum(o.jeonseAskMan);
    var ok = saleAsk != null && jeonseAsk != null && saleAsk > 0;
    return {
      basis: '호가',
      ratioPct: ok ? round((jeonseAsk / saleAsk) * 100, 1) : null,
      gapMan: ok ? Math.round(saleAsk - jeonseAsk) : null,
      saleAskMan: saleAsk, jeonseAskMan: jeonseAsk,
      status: ok ? STATUS.OK : STATUS.MISSING,
      statusLabel: ok ? STATUS_LABEL.ok : STATUS_LABEL.missing,
      reason: ok ? null : '최저 매매/전세 호가 미확보',
      formula: '전세 최저 호가 / 매매 최저 호가 × 100',
      note: '세금·수리비 제외 단순 차액'
    };
  }

  // ---------------------------------------------------------------- 3.3 공급·지역·금융
  function supplyBurdenRate(units36m, stockHouseholds) {
    var u = toNum(units36m), s = toNum(stockHouseholds);
    if (u == null || s == null || s <= 0) return { pct: null, status: STATUS.MISSING, reason: '입주예정 물량 또는 지역 주택 재고 미확보' };
    return { pct: round((u / s) * 100, 2), status: STATUS.OK, units: u, stock: s,
      formula: '향후 36개월 입주예정 세대수 / 지역 주택 재고 세대수 × 100' };
  }

  function unsoldChange(cur, prev) {
    var c = toNum(cur), p = toNum(prev);
    if (c == null || p == null) return { delta: null, pct: null, status: STATUS.MISSING, reason: '전월 미분양 미확보' };
    return { delta: c - p, pct: p === 0 ? null : round(((c - p) / p) * 100, 1), status: STATUS.OK, current: c, previous: p };
  }

  function netMigration(inflow, outflow) {
    var i = toNum(inflow), o = toNum(outflow);
    if (i == null && o == null) return { net: null, status: STATUS.MISSING };
    if (i != null && o == null) return { net: null, status: STATUS.MISSING, note: '전출 미확보' };
    if (i == null && o != null) return { net: null, status: STATUS.MISSING, note: '전입 미확보' };
    return { net: i - o, status: STATUS.OK, inflow: i, outflow: o };
  }

  // ---------------------------------------------------------------- 백테스트
  function maxDrawdown(prices) {
    var a = (prices || []).map(toNum).filter(function (v) { return v != null && v > 0; });
    if (a.length < 2) return null;
    var peak = a[0], mdd = 0;
    a.forEach(function (p) {
      if (p > peak) peak = p;
      var dd = ((p - peak) / peak) * 100;
      if (dd < mdd) mdd = dd;
    });
    return round(mdd, 2);
  }

  /** horizon 개월 전 관측값 대비 수익률. 이력이 없으면(12M·24M) 명시적 사유를 돌려준다. */
  function returnOverMonths(series, horizon) {
    var valid = (series || []).filter(function (m) { return m.medianMan != null && !m.isPartial; });
    if (valid.length < 2) return { pct: null, status: STATUS.MISSING, reason: '월별 실거래 2개월 미만' };
    var last = valid[valid.length - 1];
    var target = addMonths(last.month, -horizon);
    var prior = null;
    for (var i = valid.length - 1; i >= 0; i--) {
      if (valid[i].month <= target) { prior = valid[i]; break; }
    }
    if (!prior) {
      var status = horizon >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING;
      return {
        pct: null, status: status, horizonMonths: horizon,
        reason: horizon >= 12 ? '데이터 부족(관측 시작 이전 이력 없음)'
          : ('관측 시작 ' + valid[0].month + ' 이후 ' + horizon + '개월 미확보')
      };
    }
    var actual = monthDiff(prior.month, last.month);
    return {
      pct: round(((last.medianMan - prior.medianMan) / prior.medianMan) * 100, 2),
      status: actual === horizon ? STATUS.OK : STATUS.PARTIAL || 'approx',
      horizonMonths: horizon, actualMonths: actual,
      fromMonth: prior.month, toMonth: last.month,
      fromMan: prior.medianMan, toMan: last.medianMan
    };
  }

  /** 최근 N개월 중위가 vs 직전 N개월 중위가 변화율(가격 모멘텀) */
  function priceMomentum(monthly, opts) {
    var o = opts || {};
    var months = o.months == null ? 3 : o.months;
    var series = monthlySeries(monthly).filter(function (m) { return m.medianMan != null && !m.isPartial; });
    var last = series.slice(-months), prev = series.slice(-months * 2, -months);
    if (last.length < months || prev.length < months) return { pct: null, status: STATUS.MISSING };
    var cur = median(last.map(function (m) { return m.medianMan; }));
    var before = median(prev.map(function (m) { return m.medianMan; }));
    return {
      pct: round(pctChange(cur, before), 2),
      status: STATUS.OK, current: cur, previous: before,
      window: { current: [last[0].month, last[last.length - 1].month], previous: [prev[0].month, prev[prev.length - 1].month] }
    };
  }

  /** 월별 시계열에서 보유기간별 순수익률(항목별 비용 반영)을 계산한다. */
  function netReturnFromSeries(series, months, params) {
    var valid = monthlySeries(series).filter(function (m) { return m.medianMan != null && !m.isPartial; });
    var m = toNum(months);
    if (valid.length < 2 || m == null || m <= 0) return { status: STATUS.MISSING, reason: '월별 실거래 2개월 미만' };
    var last = valid[valid.length - 1];
    var target = addMonths(last.month, -m);
    var prior = null;
    for (var i = valid.length - 1; i >= 0; i--) { if (valid[i].month <= target) { prior = valid[i]; break; } }
    if (!prior) {
      return {
        status: m >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING,
        reason: m >= 12 ? '데이터 부족(관측 시작 이전 이력 없음)' : ('관측 시작 ' + valid[0].month + ' 이후 ' + m + '개월 미확보')
      };
    }
    var actual = monthDiff(prior.month, last.month);
    var r = calcNetReturn({ buyPriceMan: prior.medianMan, sellPriceMan: last.medianMan, months: actual, params: params });
    r.actualMonths = actual;
    r.fromMonth = prior.month;
    r.toMonth = last.month;
    r.buyPriceMan = prior.medianMan;
    r.sellPriceMan = last.medianMan;
    return r;
  }

  function backtestReturns(monthly, opts) {
    var o = opts || {};
    var series = monthlySeries(monthly);
    var valid = series.filter(function (m) { return m.medianMan != null && !m.isPartial; });
    var out = {
      series: series,
      m3: returnOverMonths(series, 3),
      m6: returnOverMonths(series, 6),
      m12: returnOverMonths(series, 12),
      m24: returnOverMonths(series, 24),
      mddPct: maxDrawdown(valid.map(function (m) { return m.medianMan; })),
      sample: valid.length,
      observedWindow: valid.length ? { fromMonth: valid[0].month, toMonth: valid[valid.length - 1].month } : null
    };
    out.grossReturnPct = out.m6.pct;
    // 거래비용 차감 후 수익률(매입·매도 중개보수, 취득세, 보유세, 이자 가정)
    var cost = {};
    [3, 6, 12].forEach(function (h) {
      var r = netReturnFromSeries(monthly, h, o.costParams || {});
      cost['m' + h] = r.status === STATUS.OK ? {
        grossPct: round(((r.sellPriceMan - r.buyPriceMan) / r.buyPriceMan) * 100, 2),
        netPct: r.netPct, netAnnualizedPct: r.netAnnualizedPct, costTotalMan: r.costTotalMan,
        fromMonth: r.fromMonth, toMonth: r.toMonth, actualMonths: r.actualMonths, status: STATUS.OK
      } : { status: r.status, reason: r.reason };
    });
    out.costAdjusted = cost;
    out.lookAhead = { rule: '각 신호·수익률은 해당 월까지 공개된 거래만 사용(전방 데이터 미사용) · 표본 수와 검증 기간을 함께 표시', sample: valid.length, window: out.observedWindow };
    return out;
  }

  var DEFAULT_COST_PARAMS = Object.freeze({
    acquisitionTaxPct: 3.3,
    brokerageBuyPct: 0.5,
    brokerageSellPct: 0.5,
    holdingTaxPctPerYear: 0.2,
    loanRatioPct: 60,
    loanRatePct: 5.11,
    maintenanceManPerMonth: 20,
    otherSellingCostPct: 0
  });

  /**
   * 항목별 거래비용을 반영한 순수익률. 일괄 -4.2% 하드코딩을 대체한다.
   * params로 취득세율·중개보수·보유세율·대출비중·금리·관리비·보유기간을 조절한다.
   */
  function calcNetReturn(opts) {
    var o = opts || {};
    var p = {};
    Object.keys(DEFAULT_COST_PARAMS).forEach(function (k) { p[k] = DEFAULT_COST_PARAMS[k]; });
    Object.keys(o.params || {}).forEach(function (k) { if (o.params[k] != null) p[k] = toNum(o.params[k]); });
    var buy = toNum(o.buyPriceMan), sell = toNum(o.sellPriceMan), months = toNum(o.months);
    if (buy == null || buy <= 0 || sell == null || months == null || months <= 0) {
      return { status: STATUS.MISSING, reason: '매입가·매도가·보유기간 필요' };
    }
    var acquisitionTaxMan = buy * p.acquisitionTaxPct / 100;
    var brokerageBuyMan = buy * p.brokerageBuyPct / 100;
    var brokerageSellMan = sell * p.brokerageSellPct / 100;
    var holdingTaxMan = buy * p.holdingTaxPctPerYear / 100 * (months / 12);
    var loanMan = o.loanAmountMan != null ? toNum(o.loanAmountMan) : buy * p.loanRatioPct / 100;
    var loanInterestMan = loanMan * p.loanRatePct / 100 * (months / 12);
    var maintenanceMan = p.maintenanceManPerMonth * months;
    var otherSellingMan = sell * p.otherSellingCostPct / 100;
    var costTotalMan = acquisitionTaxMan + brokerageBuyMan + brokerageSellMan + holdingTaxMan + loanInterestMan + maintenanceMan + otherSellingMan;
    var grossMan = sell - buy;
    var netMan = grossMan - costTotalMan;
    return {
      status: STATUS.OK,
      buyPriceMan: buy, sellPriceMan: sell, months: months,
      grossPct: round(grossMan / buy * 100, 2),
      costTotalMan: Math.round(costTotalMan),
      costTotalPct: round(costTotalMan / buy * 100, 2),
      netMan: Math.round(netMan),
      netPct: round(netMan / buy * 100, 2),
      netAnnualizedPct: round((Math.pow(1 + netMan / buy, 12 / months) - 1) * 100, 2),
      costs: {
        acquisitionTaxMan: Math.round(acquisitionTaxMan),
        brokerageBuyMan: Math.round(brokerageBuyMan),
        brokerageSellMan: Math.round(brokerageSellMan),
        holdingTaxMan: Math.round(holdingTaxMan),
        loanInterestMan: Math.round(loanInterestMan),
        maintenanceMan: Math.round(maintenanceMan),
        otherSellingMan: Math.round(otherSellingMan)
      },
      loanAmountMan: Math.round(loanMan),
      params: p,
      note: '대출은 이자만 계산(원금상환 제외). 취득세는 9억 초과 1주택 3.0%+지방교육세 0.3% 가정, 생애최초 감면·주택수에 따라 달라짐.'
    };
  }

  /**
   * 매수 신호 백테스트: as-of 원칙(신호 시점까지의 정보만 사용).
   * 신호 규칙: 해당 월까지 3개월 거래량 합계가 직전 3개월보다 많고(거래 회복),
   *            당월 중위가가 직전 3개월 중위가 평균 이하(가격 조정).
   */
  /**
   * 매수 신호 백테스트: as-of 원칙(신호 시점까지의 정보만 사용).
   * 신호 두 가지 — ① volume_price: 3개월 거래량이 직전 3개월보다 많고 당월 중위가가 직전 3개월 평균 이하
   *                 ② undervalued : 당월 중위가가 직전 12개월 중위가의 97% 이하
   * 전방 수익률은 3·6·12·24개월이며, 거래비용(기본 4.3%)을 뺀 netPct도 함께 계산한다.
   */
  function signalBacktest(monthly, opts) {
    var o = opts || {};
    var horizons = o.horizons || [3, 6, 12, 24];
    var costPct = o.costPct == null ? 4.3 : toNum(o.costPct);
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    var signals = [];
    for (var i = 5; i < series.length; i++) {
      var cur = series[i], prev3 = series.slice(i - 5, i - 2), last3 = series.slice(i - 2, i + 1);
      if (prev3.length < 3 || last3.length < 3) continue;
      var volNow = sum(last3.map(function (m) { return m.count; }));
      var volPrev = sum(prev3.map(function (m) { return m.count; }));
      var recovery = volNow > volPrev;
      var prevMedians = prev3.map(function (m) { return m.medianMan; }).filter(function (v) { return v != null; });
      var pm = mean(prevMedians);
      var priceDown = cur.medianMan != null && pm != null && cur.medianMan <= pm;
      var trail = series.slice(Math.max(0, i - 11), i + 1).map(function (m) { return m.medianMan; })
        .filter(function (v) { return v != null; });
      var m12 = trail.length >= 6 ? median(trail) : null;
      var undervalued = m12 != null && cur.medianMan != null && cur.medianMan <= m12 * 0.97;
      var types = [];
      if (recovery && priceDown) types.push('volume_price');
      if (undervalued) types.push('undervalued');
      if (!types.length) continue;
      signals.push({
        month: cur.month,
        priceMan: cur.medianMan,
        volumeNow: volNow, volumePrev: volPrev,
        types: types,
        trail12MedianMan: m12 == null ? null : round(m12, 0),
        regime: regimeOfMonth(series, i),
        forward: horizons.reduce(function (acc, h) {
          var target = addMonths(cur.month, h);
          var end = null;
          for (var k = 0; k < series.length; k++) {
            if (series[k].month === target) { end = series[k]; break; }
          }
          if (!end || end.medianMan == null) {
            acc[h] = {
              pct: null, netPct: null,
              status: h >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING,
              reason: '전방 ' + h + '개월(' + target + ') 실거래 없음'
            };
          } else {
            var gross = ((end.medianMan - cur.medianMan) / cur.medianMan) * 100;
            acc[h] = { pct: round(gross, 2), netPct: round(gross - costPct, 2), status: STATUS.OK, toMonth: end.month };
          }
          return acc;
        }, {})
      });
    }
    return {
      signals: signals,
      rule: '신호 = (3개월 거래량 > 직전 3개월 AND 당월 중위가 ≤ 직전 3개월 평균) 또는 (당월 중위가 ≤ 직전 12개월 중위가 × 0.97)',
      horizons: horizons, costPct: costPct
    };
  }

  function summarizeHorizon(signals, h, opts) {
    var o = opts || {};
    var minN = o.minSample == null ? MIN_SAMPLE_DEFAULT : o.minSample;
    var vals = signals.map(function (s) { return s.forward && s.forward[h] ? s.forward[h].pct : null; })
      .filter(function (v) { return v != null; });
    var netVals = signals.map(function (s) { return s.forward && s.forward[h] ? s.forward[h].netPct : null; })
      .filter(function (v) { return v != null; });
    var n = vals.length;
    var status = n === 0 ? (h >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING) : (n < minN ? STATUS.INSUFFICIENT : STATUS.OK);
    return {
      horizon: h, n: n,
      avgPct: n ? round(mean(vals), 2) : null,
      medianPct: n ? round(median(vals), 2) : null,
      medianNetPct: netVals.length ? round(median(netVals), 2) : null,
      hitRatePct: n ? round((vals.filter(function (v) { return v > 0; }).length / n) * 100, 1) : null,
      status: status,
      statusLabel: n === 0 ? '데이터 부재 — 성과 판정 보류' : (n < minN ? '표본 부족(' + n + '건) — 성과 판정 보류' : STATUS_LABEL[status])
    };
  }

  function aggregateSignals(results) {
    var signals = [];
    (results || []).forEach(function (r) {
      (r.signals || []).forEach(function (s) { signals.push(s); });
    });
    var horizons = [3, 6, 12, 24];
    var byHorizon = {};
    horizons.forEach(function (h) { byHorizon[h] = summarizeHorizon(signals, h, { minSample: MIN_SAMPLE_REGIME }); });
    var regimes = {};
    [REGIME.UP, REGIME.DOWN, REGIME.HIKE, REGIME.CLIFF].forEach(function (rg) {
      var sub = signals.filter(function (s) { return s.regime === rg; });
      var r = { count: sub.length };
      horizons.forEach(function (h) { r[h] = summarizeHorizon(sub, h, { minSample: MIN_SAMPLE_REGIME }); });
      r.statusLabel = sub.length === 0 ? '신호 없음 — 성과 판정 보류'
        : (sub.length < MIN_SAMPLE_REGIME ? '표본 부족(' + sub.length + '건) — 성과 판정 보류' : '산출');
      regimes[rg] = r;
    });
    return {
      signalCount: signals.length,
      byHorizon: byHorizon,
      regimes: regimes,
      note: signals.length < MIN_SAMPLE_REGIME ? '표본 부족 — 신호 표본이 ' + signals.length + '건으로 적격 판정은 산출 보류(국면별 5건 이상 필요)' : null
    };
  }

  /** 거래량 변화와 이후 가격 변화의 관계(3개월 후 수익률 기준) */
  function volumePriceRelation(monthly, opts) {
    var o = opts || {};
    var lag = o.lag == null ? 3 : o.lag;
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    var pairs = [];
    for (var i = 3; i < series.length; i++) {
      var last3 = series.slice(i - 2, i + 1), prev3 = series.slice(i - 5, i - 2);
      if (prev3.length < 3) continue;
      var vChange = pctChange(sum(last3.map(function (m) { return m.count; })), sum(prev3.map(function (m) { return m.count; })));
      var targetMonth = addMonths(series[i].month, lag);
      var later = series.filter(function (m) { return m.month === targetMonth; })[0];
      var pChange = (later && later.medianMan != null && series[i].medianMan != null)
        ? pctChange(later.medianMan, series[i].medianMan) : null;
      if (vChange == null || pChange == null) continue;
      pairs.push({ month: series[i].month, volumeChangePct: round(vChange, 1), forwardPriceChangePct: round(pChange, 2) });
    }
    return {
      pairs: pairs,
      n: pairs.length,
      correlation: pairs.length >= 4 ? round(pearson(pairs.map(function (p) { return p.volumeChangePct; }), pairs.map(function (p) { return p.forwardPriceChangePct; })), 2) : null,
      status: pairs.length === 0 ? STATUS.MISSING : (pairs.length < 4 ? STATUS.INSUFFICIENT : STATUS.OK),
      note: '동월 거래량 변화율 대비 ' + lag + '개월 후 중위가 변화율'
    };
  }

  // ---------------------------------------------------------------- 2순위 적정 매수가
  /** 값 배열에서 x의 백분위(0~100). 표본 3건 미만이면 null. */
  function percentileRank(values, x) {
    var a = (values || []).map(toNum).filter(function (v) { return v != null; });
    var v = toNum(x);
    if (a.length < MIN_SAMPLE_DEFAULT || v == null) return null;
    var below = a.filter(function (p) { return p < v; }).length;
    var equal = a.filter(function (p) { return p === v; }).length;
    return round(((below + equal / 2) / a.length) * 100, 1);
  }

  /** 최근 N개월 실거래 중앙값(진행 중 당월 제외). */
  function windowMedian(monthly, months, asOfMonth) {
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    var asOf = asOfMonth || (series.length ? series[series.length - 1].month : null);
    if (!asOf) return { medianMan: null, count: 0, status: STATUS.MISSING, months: months };
    var from = addMonths(asOf, -(months - 1));
    var window = series.filter(function (m) { return m.month >= from && m.month <= asOf; });
    var prices = [];
    window.forEach(function (m) { (m.pricesMan || []).forEach(function (p) { prices.push(p); }); });
    if (!prices.length) window.forEach(function (m) { if (m.medianMan != null) prices.push(m.medianMan); });
    var n = prices.length;
    var status = n === 0 ? STATUS.MISSING : (n < MIN_SAMPLE_DEFAULT ? STATUS.INSUFFICIENT : STATUS.OK);
    return {
      months: months, fromMonth: from, toMonth: asOf,
      monthsWithTrade: window.filter(function (m) { return m.count > 0; }).length,
      count: n, medianMan: n ? round(median(prices), 0) : null,
      status: status, statusLabel: STATUS_LABEL[status]
    };
  }

  /**
   * 적정 매수가·협상 목표가.
   *  - 3·6·12개월 실거래 중앙값을 표본 수 기준으로 가중(3M 0.4 / 6M 0.35 / 12M 0.25)해 적정가를 낸다.
   *  - 경쟁 단지 평당가·KB 시세와의 괴리는 조정 없이 비교 정보로만 보여 준다(임의 보정 금지).
   *  - 층·향·동·거래 특성 보정은 데이터가 없어 '미수집'으로 남긴다.
   */
  function calcFairPrice(opts) {
    var o = opts || {};
    var asOf = o.asOfMonth || latestCompleteMonth(o.monthly);
    var m3 = windowMedian(o.monthly, 3, asOf);
    var m6 = windowMedian(o.monthly, 6, asOf);
    var m12 = windowMedian(o.monthly, 12, asOf);
    var allPrices = monthlySeries(o.monthly).filter(function (m) { return !m.isPartial; })
      .reduce(function (acc, m) { return acc.concat(m.pricesMan || []); }, []);
    var recent = toNum(o.recentTradeMan);
    var percentile = percentileRank(allPrices, recent);
    var parts = [[m3, 0.4], [m6, 0.35], [m12, 0.25]].filter(function (p) { return p[0].medianMan != null; });
    var wsum = sum(parts.map(function (p) { return p[1]; }));
    var fair = parts.length ? Math.round(sum(parts.map(function (p) { return p[0].medianMan * p[1]; })) / wsum) : null;
    var minAsk = toNum(o.minAskMan), medAsk = toNum(o.medianAskMan);
    var competitors = (o.competitors || []).filter(function (c) { return toNum(c.pyeongPriceMan) != null && c.pyeongPriceMan > 0; });
    var compMedian = competitors.length >= 2 ? Math.round(median(competitors.map(function (c) { return toNum(c.pyeongPriceMan); }))) : null;
    var ownPyeong = toNum(o.ownPyeongMan);
    var negotiation = fair != null ? Math.round(fair * 0.97) : null;
    var status = fair == null ? STATUS.MISSING : (m12.count < MIN_SAMPLE_DEFAULT ? STATUS.INSUFFICIENT : STATUS.OK);
    var gaps = {
      fairVsMinAskPct: (fair != null && minAsk != null && minAsk > 0) ? round(((fair - minAsk) / minAsk) * 100, 1) : null,
      fairVsMedianAskPct: (fair != null && medAsk != null && medAsk > 0) ? round(((fair - medAsk) / medAsk) * 100, 1) : null,
      targetVsMinAskPct: (negotiation != null && minAsk != null && minAsk > 0) ? round(((minAsk - negotiation) / negotiation) * 100, 0) * -1 : null
    };
    return {
      asOfMonth: asOf, m3: m3, m6: m6, m12: m12,
      recentTradeMan: recent, pricePercentilePct: percentile,
      competitor: {
        count: competitors.length,
        medianPyeongMan: compMedian,
        ownPyeongMan: ownPyeong,
        diffPct: (compMedian != null && ownPyeong != null && compMedian > 0) ? round(((ownPyeong - compMedian) / compMedian) * 100, 1) : null,
        list: competitors.slice(0, 6).map(function (c) { return { name: c.name, pyeongPriceMan: toNum(c.pyeongPriceMan) }; })
      },
      kbValuation: { lowMan: toNum(o.rebLowMan), highMan: toNum(o.rebHighMan), note: 'KB 시세(단지 시세)는 실거래와 기준이 달라 조정에 쓰지 않고 참고로만 표시' },
      fairPriceMan: fair,
      negotiationTargetMan: negotiation,
      gaps: gaps,
      conditionAdjustment: {
        floor: '미수집', direction: '미수집', building: '미수집', transactionType: '미수집',
        note: '층·향·동·거래 특성별 가격 차이는 매물 단위 데이터가 없어 보정하지 않았다.'
      },
      status: status, statusLabel: STATUS_LABEL[status],
      formula: '적정가 = Σ(3·6·12개월 중앙값 × 가중 0.4/0.35/0.25) ÷ Σ가중 · 협상 목표 = 적정가 × 0.97 · 백분위 = 최근 실거래가의 2021~2026 실거래 분포 내 위치'
    };
  }

  // ---------------------------------------------------------------- 3순위 하락 위험 시뮬레이터
  /** 원리금균등/원금균등 상환 스케줄. balance(n), interestPaid(n)을 돌려준다. */
  function loanSchedule(loanMan, ratePct, months, type) {
    var L = toNum(loanMan), r = toNum(ratePct), n = toNum(months);
    if (L == null || r == null || n == null || L <= 0 || n <= 0) return null;
    var mr = r / 100 / 12;
    var rows = [];
    var bal = L, totalInt = 0;
    var equalPayment = mr === 0 ? L / n : (L * mr) / (1 - Math.pow(1 + mr, -n));
    for (var i = 1; i <= n; i++) {
      var interest = bal * mr;
      var principal = type === 'equalPrincipal' ? L / n : (equalPayment - interest);
      if (principal > bal) principal = bal;
      bal = bal - principal;
      totalInt += interest;
      rows.push({ month: i, payment: principal + interest, principal: principal, interest: interest, balance: bal });
    }
    return {
      loanMan: L, ratePct: r, months: n, type: type || 'equalPayment',
      monthlyFirst: rows.length ? rows[0].payment : null,
      monthlyLast: rows.length ? rows[rows.length - 1].payment : null,
      totalInterestMan: totalInt,
      rows: rows,
      balanceAt: function (k) { return k >= n ? 0 : rows[Math.max(0, Math.round(k) - 1)].balance; },
      interestAt: function (k) { return rows.slice(0, Math.max(0, Math.round(k))).reduce(function (s, x) { return s + x.interest; }, 0); }
    };
  }

  /**
   * 가격 하락 시나리오별 실제 자기자본 손익.
   * 자기자본 = 매수가 - 대출금 + 취득세·매입 중개보수. 보유 중 이자·보유세·관리비는 별도 현금 유출로 차감하고,
   * 매도 시 잔액 상환·매도 중개보수를 반영한다. 손익분기 매도가는 순손익 0이 되는 매도가다.
   */
  function simulateDownside(opts) {
    var o = opts || {};
    var buy = toNum(o.buyPriceMan);
    if (buy == null || buy <= 0) return { status: STATUS.MISSING, reason: '매수가 필요', scenarios: [] };
    var p = {
      acquisitionTaxPct: o.acquisitionTaxPct != null ? toNum(o.acquisitionTaxPct) : 3.3,
      brokerageBuyPct: o.brokerageBuyPct != null ? toNum(o.brokerageBuyPct) : 0.5,
      brokerageSellPct: o.brokerageSellPct != null ? toNum(o.brokerageSellPct) : 0.5,
      holdingTaxPctPerYear: o.holdingTaxPctPerYear != null ? toNum(o.holdingTaxPctPerYear) : 0.2,
      maintenanceManPerMonth: o.maintenanceManPerMonth != null ? toNum(o.maintenanceManPerMonth) : 20
    };
    var loan = o.loanAmountMan != null ? toNum(o.loanAmountMan) : buy * (toNum(o.loanRatioPct) != null ? toNum(o.loanRatioPct) : 60) / 100;
    var rate = o.ratePct != null ? toNum(o.ratePct) : 5.11;
    var years = o.holdingYears != null ? toNum(o.holdingYears) : 2;
    var months = Math.round(years * 12);
    var termYears = o.loanTermYears != null ? toNum(o.loanTermYears) : 30;
    var termMonths = Math.round(termYears * 12);
    var repayment = o.repayment || 'equalPayment';
    var sch = loanSchedule(loan, rate, termMonths, repayment);
    if (!sch) return { status: STATUS.MISSING, reason: '대출금·금리·보유기간 확인', scenarios: [] };
    var acquisition = buy * p.acquisitionTaxPct / 100;
    var brokerageBuy = buy * p.brokerageBuyPct / 100;
    var upfront = acquisition + brokerageBuy;
    var equityIn = buy - loan + upfront;
    var holdingTax = buy * p.holdingTaxPctPerYear / 100 * years;
    var maintenance = p.maintenanceManPerMonth * months;
    var interest = sch.interestAt(months);
    var holdingOutflow = interest + holdingTax + maintenance;
    var remaining = sch.balanceAt(months);
    var scenarios = (o.scenarios || [-5, -10, -15, -20, -30]).map(function (d) {
      var sell = buy * (1 + d / 100);
      var sellCost = sell * p.brokerageSellPct / 100;
      var proceeds = sell - remaining - sellCost;
      // 원금 상환분(loan − remaining)은 현금 유출이지만 그만큼 대출잔액이 줄어 매도대금에서 빠지므로, 자기자본 손익에서는 제외한다.
      var pnl = proceeds - equityIn - holdingOutflow - (loan - remaining);
      return {
        dropPct: d, sellPriceMan: Math.round(sell), sellCostMan: Math.round(sellCost),
        remainingLoanMan: Math.round(remaining), holdingOutflowMan: Math.round(holdingOutflow),
        proceedsMan: Math.round(proceeds),
        equityPnlMan: Math.round(pnl), equityPnlPct: round(pnl / equityIn * 100, 1),
        totalCostMan: Math.round(upfront + holdingOutflow + sellCost)
      };
    });
    var breakeven = (buy + upfront + holdingOutflow) / (1 - p.brokerageSellPct / 100);
    return {
      status: STATUS.OK,
      buyPriceMan: buy, loanAmountMan: Math.round(loan), ratePct: rate, holdingYears: years, loanTermYears: termYears, repayment: repayment,
      equityInMan: Math.round(equityIn), remainingLoanMan: Math.round(remaining),
      costs: { acquisitionTaxMan: Math.round(acquisition), brokerageBuyMan: Math.round(brokerageBuy), holdingTaxMan: Math.round(holdingTax), maintenanceMan: Math.round(maintenance), interestMan: Math.round(interest) },
      monthlyPaymentMan: Math.round(sch.monthlyFirst),
      scenarios: scenarios,
      breakevenSellPriceMan: Math.round(breakeven),
      breakevenDropPct: round((breakeven / buy - 1) * 100, 1),
      formula: '자기자본손익 = 매도가 − 매수가 − 취득·매입·매도비용 − 대출이자 − 보유세 − 관리비 (대출 원금은 잔액 상환과 상쇄) · 손익분기 매도가 = (매수가 + 취득·매입비용 + 보유비용) ÷ (1 − 매도보수율)',
      assumptions: '취득세 ' + p.acquisitionTaxPct + '%(9억 초과 1주택) · 매입/매도 중개보수 각 ' + p.brokerageBuyPct + '/' + p.brokerageSellPct + '% · 보유세 ' + p.holdingTaxPctPerYear + '%/년 · 관리비 월 ' + p.maintenanceManPerMonth + '만원 가정(실제 고지서 아님)'
    };
  }

  // ---------------------------------------------------------------- 4순위 공급·전세 위험
  function analyzeSupplyAndJeonseRisk(opts) {
    var o = opts || {};
    var supply = o.supply || {};
    var unsold = o.unsold || {};
    var pop = o.population || {};
    var jeonse = o.jeonseMonthly || [];
    var sale = o.saleMonthly || [];
    var asOf = o.asOfMonth || latestCompleteMonth(sale);
    var j3 = windowMedian(jeonse.length ? jeonse : [], 3, asOf);
    var j6 = windowMedian(jeonse.length ? jeonse : [], 6, asOf);
    var j12 = windowMedian(jeonse.length ? jeonse : [], 12, asOf);
    var jPrev12 = (function () {
      var series = monthlySeries(jeonse).filter(function (m) { return !m.isPartial; });
      if (!asOf) return { medianMan: null, count: 0 };
      var to = addMonths(asOf, -12), from = addMonths(asOf, -23);
      var prices = [];
      series.forEach(function (m) { if (m.month >= from && m.month <= to) (m.pricesMan || []).forEach(function (p) { prices.push(p); }); });
      return { medianMan: prices.length ? round(median(prices)) : null, count: prices.length };
    })();
    var s12 = windowMedian(sale, 12, asOf);
    var sPrev12 = (function () {
      var series = monthlySeries(sale).filter(function (m) { return !m.isPartial; });
      if (!asOf) return { medianMan: null, count: 0 };
      var to = addMonths(asOf, -12), from = addMonths(asOf, -23);
      var prices = [];
      series.forEach(function (m) { if (m.month >= from && m.month <= to) (m.pricesMan || []).forEach(function (p) { prices.push(p); }); });
      return { medianMan: prices.length ? round(median(prices)) : null, count: prices.length };
    })();
    var jeonseChange12m = pctChange(j12.medianMan, jPrev12.medianMan);
    var saleChange12m = pctChange(s12.medianMan, sPrev12.medianMan);
    var sameDirection = (jeonseChange12m != null && saleChange12m != null)
      ? (jeonseChange12m * saleChange12m > 0 ? '동반 ' + (saleChange12m > 0 ? '상승' : '하락') : '엇갈림') : null;
    var burden = toNum(supply.burdenRatePct);
    var supplyLevel = burden == null ? 'unknown' : burden >= 3 ? 'high' : burden >= 1 ? 'mid' : 'low';
    var jeonseLevel = jeonseChange12m == null ? 'unknown' : jeonseChange12m <= -5 ? 'high' : jeonseChange12m <= -1 ? 'mid' : 'low';
    var risks = [];
    if (jeonseChange12m != null && jeonseChange12m < 0) {
      risks.push({ key: 'jeonseDown', level: jeonseChange12m <= -5 ? 'high' : 'mid', label: '역전세 위험', detail: '전세 중앙값이 1년 전보다 ' + jeonseChange12m + '% 낮습니다. 기존 보증금을 돌려주기 어려운 세입자·집주인이 생길 수 있습니다.' });
    }
    if (burden != null && burden >= 3) {
      risks.push({ key: 'supply', level: 'high', label: '입주장 위험', detail: '향후 36개월 입주예정이 지역 주택 재고의 ' + burden + '%로 3%를 넘습니다.' });
    }
    if (toNum(unsold.afterCompletion) != null && toNum(unsold.total) > 0 && unsold.afterCompletion / unsold.total >= 0.5) {
      risks.push({ key: 'unsold', level: 'mid', label: '준공 후 미분양', detail: '미분양 ' + unsold.total + '호 중 준공 후 ' + unsold.afterCompletion + '호(' + round(unsold.afterCompletion / unsold.total * 100, 1) + '%)가 주인을 못 찾고 있습니다.' });
    }
    return {
      supply: {
        unitsNext12m: toNum(supply.unitsNext12m), unitsNext24m: toNum(supply.unitsNext24m), unitsNext36m: toNum(supply.unitsNext36m),
        stockHouseholds: toNum(supply.stockHouseholds), burdenRatePct: burden, level: supplyLevel,
        source: supply.source || supply.supplySource || null, baseDate: supply.baseDate || null, note: supply.note || null
      },
      unsold: {
        total: toNum(unsold.total), prev: toNum(unsold.prev), change: toNum(unsold.change),
        afterCompletion: toNum(unsold.afterCompletion), baseDate: unsold.baseDate || null, status: unsold.total == null ? STATUS.MISSING : STATUS.OK
      },
      population: {
        netMigration: toNum(pop.netMigration), populationChange1yPct: toNum(pop.populationChange1yPct),
        households: toNum(pop.households), status: (pop.netMigration == null && pop.populationChange1yPct == null) ? STATUS.MISSING : STATUS.OK
      },
      jeonse: {
        m3: j3, m6: j6, m12: j12, prev12: jPrev12,
        change12mPct: jeonseChange12m, saleChange12mPct: saleChange12m, direction: sameDirection, level: jeonseLevel,
        count3y: sum(monthlySeries(jeonse).map(function (m) { return m.count; })),
        listingsTrend: null, listingsTrendNote: '전세 매물 수 시계열 미수집(단일 시점 매물 수만 확인)'
      },
      risks: risks,
      status: (j12.medianMan == null && burden == null) ? STATUS.MISSING : STATUS.OK,
      formula: '전세 중앙값 12개월 vs 직전 12개월 · 공급부담률 = 36개월 입주예정 ÷ 지역 세대수 × 100 · 역전세 = 전세가 하락 시 기존 보증금 반환 부담'
    };
  }

  // ---------------------------------------------------------------- 5순위 환금성
  function analyzeLiquidity(opts) {
    var o = opts || {};
    var asOf = o.asOfMonth || latestCompleteMonth(o.monthly);
    var c3 = windowMedian(o.monthly, 3, asOf);
    var c6 = windowMedian(o.monthly, 6, asOf);
    var c12 = windowMedian(o.monthly, 12, asOf);
    var series = monthlySeries(o.monthly).filter(function (m) { return !m.isPartial; });
    var lastTrade = null;
    for (var i = series.length - 1; i >= 0; i--) { if (series[i].count > 0) { lastTrade = series[i].month; break; } }
    var gap = (lastTrade && asOf) ? monthDiff(lastTrade, asOf) : null;
    var turnover = tradeTurnoverRate({
      months: 3, tradeCount: c3.count, typeTradeCount: c3.count,
      households: o.households, householdsOfType: o.householdsOfType, window: { fromMonth: c3.fromMonth, toMonth: c3.toMonth }
    });
    var avg3 = c3.count / 3;
    var ltr = listingToTradeRatio({ avgMonthlyTrades: avg3, avgListingCount: o.listingCount, count3m: c3.count });
    // 환금성은 절대 기준: 3개월 회전율 + 최근 3개월 거래 건수.
    // 평형 세대수 기준 회전율을 우선 사용(내가 가진 그 평형이 얼마나 자주 거래되는지). 없으면 단지 전체 기준.
    var rate3 = turnover.rateTypePct != null ? turnover.rateTypePct
      : (turnover.rateHouseholdsPct != null ? turnover.rateHouseholdsPct : null);
    var t3 = c3.count;
    var level, levelLabel, reason;
    if (rate3 == null || (o.householdsOfType == null && o.households == null)) {
      level = 'unknown'; levelLabel = '데이터 부족'; reason = '세대수 미확보로 회전율을 낼 수 없다.';
    } else if (t3 === 0) {
      level = 'low'; levelLabel = '위험'; reason = '최근 3개월 거래 0건.';
    } else if (rate3 >= 1 && t3 >= 2) {
      level = 'high'; levelLabel = '양호'; reason = '3개월 회전율 ' + rate3 + '%(연 환산 약 ' + round(rate3 * 4, 1) + '%) · 3개월 ' + t3 + '건.';
    } else if (rate3 >= 0.5) {
      level = 'mid'; levelLabel = '주의'; reason = (rate3 >= 1 ? '회전율은 1% 이상이지만 3개월 거래가 ' + t3 + '건뿐(1건 착시 보완).' : '3개월 회전율 ' + rate3 + '%(연 환산 약 ' + round(rate3 * 4, 1) + '%).');
    } else {
      level = 'low'; levelLabel = '위험'; reason = '3개월 회전율 ' + rate3 + '%(연 환산 약 ' + round(rate3 * 4, 1) + '%).';
    }
    // 보조 절대 지표: 매물 소화개월수 = 현재 매물 수 ÷ 최근 3개월 월평균 거래량
    var listingCount = toNum(o.listingCount);
    var sellThroughMonths = (listingCount != null && listingCount > 0 && avg3 > 0) ? round(listingCount / avg3, 1) : null;
    var quarterly = quarterlyTurnoverStats(o.trades2021 || [], { householdsOfType: o.householdsOfType });
    return {
      count3m: c3.count, count6m: c6.count, count12m: c12.count,
      lastTradeMonth: lastTrade, monthsSinceLastTrade: gap,
      turnover: turnover, listingToTrade: ltr,
      listingCount: listingCount, listingPerMonthTrade: (o.listingCount != null && avg3 > 0) ? round(toNum(o.listingCount) / avg3, 1) : null,
      sellThroughMonths: sellThroughMonths,
      sellThroughNote: sellThroughMonths == null
        ? (listingCount === 0 ? '매물 0건 — 소화개월수 산출 불가(품귀)' : (avg3 > 0 ? null : '최근 3개월 거래 0건 — 소화개월수 산출 불가'))
        : null,
      quarterly: quarterly,
      turnoverRatePct: rate3, trade3m: t3,
      level: level, levelLabel: levelLabel, reason: reason,
      thresholds: { goodRatePct: 1.0, warnRatePct: 0.5, goodMinTrades: 2 },
      competitor: o.competitor || null,
      status: c3.count === 0 && c12.count === 0 ? STATUS.MISSING : STATUS.OK,
      formula: '3개월 회전율 = 최근 3개월 거래 ÷ (세대수 또는 평형 세대수) × 100 · 양호 ≥1.0%(연 4%대) & 3개월 2건 이상 · 주의 0.5~1.0% · 위험 <0.5% 또는 0건 · 소화개월수 = 현재 매물 ÷ 최근 3개월 월평균 거래',
      basis: '절대 기준(연 환산 4%·2%). 2021~2026 분기 회전율 분포는 참고용으로만 함께 표시한다.'
    };
  }

  /** 월 단위 현금흐름 배열(0번 = 최초 투입, 음수 지출)의 연환산 IRR(%). 해가 없으면 null. */
  function irrMonthlyPct(flows) {
    var f = (flows || []).map(function (v) { var n = toNum(v); return n == null ? 0 : n; });
    if (f.length < 2) return null;
    var hasPos = f.some(function (v) { return v > 0; }), hasNeg = f.some(function (v) { return v < 0; });
    if (!hasPos || !hasNeg) return null;
    function npv(r) { var t = 0; for (var k = 0; k < f.length; k++) t += f[k] / Math.pow(1 + r, k); return t; }
    var lo = -0.9, hi = 1.0, nlo = npv(lo), nhi = npv(hi);
    if (!isFinite(nlo) || !isFinite(nhi) || nlo * nhi > 0) return null;
    for (var i = 0; i < 200; i++) {
      var mid = (lo + hi) / 2, v = npv(mid);
      if (Math.abs(v) < 1e-7) return normalizeZero(round((Math.pow(1 + mid, 12) - 1) * 100, 2));
      if (v * nlo > 0) { lo = mid; nlo = v; } else { hi = mid; }
    }
    return normalizeZero(round((Math.pow(1 + (lo + hi) / 2, 12) - 1) * 100, 2));
  }
  function normalizeZero(v) { return v === 0 ? 0 : v; }

  // ---------------------------------------------------------------- 6순위 금융·세금 시뮬레이터
  var CAPITAL_GAINS_BRACKETS = [[14000, 6], [50000, 15], [88000, 24], [150000, 35], [300000, 38], [500000, 40], [1000000, 42], [Infinity, 45]];
  function progressiveGainTaxMan(gainMan) {
    var g = toNum(gainMan);
    if (g == null || g <= 0) return 0;
    var brackets = CAPITAL_GAINS_BRACKETS, prev = 0, tax = 0;
    for (var i = 0; i < brackets.length; i++) {
      var cap = brackets[i][0], rate = brackets[i][1];
      var slice = Math.min(g, cap) - prev;
      if (slice > 0) tax += slice * rate / 100;
      prev = cap;
      if (g <= cap) break;
    }
    return Math.round(tax * 1.1); // 지방소득세 10%
  }

  /**
   * 금리 4·5·6·7% 월 상환액, +1/+2%p 스트레스, 원리금균등 vs 원금균등,
   * 3·5·10년 보유 총비용과 매도비용·양도세를 반영한 세후 수익률.
   */
  function simulateFinanceTax(opts) {
    var o = opts || {};
    var buy = toNum(o.buyPriceMan);
    if (buy == null || buy <= 0) return { status: STATUS.MISSING, reason: '매수가 필요' };
    var loan = o.loanAmountMan != null ? toNum(o.loanAmountMan) : buy * 0.6;
    var years = o.holdingYears != null ? toNum(o.holdingYears) : 10;
    var termYears = o.loanTermYears != null ? toNum(o.loanTermYears) : 30;
    var termMonths = Math.round(termYears * 12);
    var months = termMonths;
    var baseRate = o.ratePct != null ? toNum(o.ratePct) : 5.11;
    var rates = o.rates || [4, 5, 6, 7];
    var acquisitionTax = buy * 3.3 / 100;
    var brokerageBuy = buy * 0.5 / 100;
    var equityIn = buy - loan + acquisitionTax + brokerageBuy;
    var paymentTable = rates.map(function (r) {
      var ep = loanSchedule(loan, r, months, 'equalPayment');
      var pp = loanSchedule(loan, r, months, 'equalPrincipal');
      return {
        ratePct: r,
        equalPaymentMan: ep ? Math.round(ep.monthlyFirst) : null,
        equalPaymentInterestMan: ep ? Math.round(ep.totalInterestMan) : null,
        equalPrincipalFirstMan: pp ? Math.round(pp.monthlyFirst) : null,
        equalPrincipalLastMan: pp ? Math.round(pp.monthlyLast) : null,
        equalPrincipalInterestMan: pp ? Math.round(pp.totalInterestMan) : null
      };
    });
    var current = loanSchedule(loan, baseRate, months, o.repayment || 'equalPayment');
    var stress = (o.stressPp || [1, 2]).map(function (pp) {
      var s = loanSchedule(loan, baseRate + pp, months, o.repayment || 'equalPayment');
      return {
        addPp: pp, ratePct: round(baseRate + pp, 2),
        monthlyMan: s ? Math.round(s.monthlyFirst) : null,
        increaseMan: (s && current) ? Math.round(s.monthlyFirst - current.monthlyFirst) : null,
        increasePct: (s && current && current.monthlyFirst) ? round((s.monthlyFirst - current.monthlyFirst) / current.monthlyFirst * 100, 1) : null
      };
    });
    var holding = (o.holdingYearsList || [3, 5, 10]).map(function (h) {
      var n = Math.round(h * 12);
      var s = loanSchedule(loan, baseRate, termMonths, o.repayment || 'equalPayment');
      var interest = s ? s.interestAt(n) : null;
      var holdingTax = buy * 0.2 / 100 * h;
      var maintenance = 20 * n;
      var exitPrice = o.exitPriceMan != null ? toNum(o.exitPriceMan) : buy;
      var sellCost = exitPrice * 0.5 / 100;
      var gain = exitPrice - buy;
      var oneHome = gain > 0 ? Math.round(Math.max(0, gain * Math.max(0, (exitPrice - 1200000)) / exitPrice) * 0.6 * 0.22) : 0;
      var general = progressiveGainTaxMan(gain);
      var taxChoice = o.taxOption || 'oneHome';
      var tax = taxChoice === 'general' ? general : oneHome;
      var totalCost = acquisitionTax + brokerageBuy + (interest || 0) + holdingTax + maintenance + sellCost + tax;
      var remainingAtExit = s ? Math.round(s.balanceAt(n)) : null;
      var net = exitPrice - buy - totalCost;
      // 현금흐름 분해 — 원금상환·이자·취득비용·보유비용·매도비용·양도세를 각각 따로 낸다.
      var principalRepaid = remainingAtExit == null ? null : Math.max(0, Math.round(loan - remainingAtExit));
      var acquisitionCost = Math.round(acquisitionTax + brokerageBuy);
      var holdingCost = Math.round(holdingTax + maintenance);
      var sellingCost = Math.round(sellCost);
      var transferTax = tax;
      var cashAfterSale = remainingAtExit == null ? null : Math.round(exitPrice - remainingAtExit - sellingCost - transferTax);
      var investedCash = remainingAtExit == null ? null
        : Math.round(equityIn + principalRepaid + (interest || 0) + holdingTax + maintenance);
      var flows = null;
      if (s && cashAfterSale != null) {
        flows = [-equityIn];
        for (var mi = 0; mi < n; mi++) {
          var row = s.rows[mi];
          var out = row.principal + row.interest + holdingTax / n + maintenance / n;
          flows.push(mi === n - 1 ? (-out + cashAfterSale) : -out);
        }
      }
      return {
        years: h, interestMan: interest == null ? null : Math.round(interest), remainingLoanMan: remainingAtExit,
        holdingTaxMan: Math.round(holdingTax), maintenanceMan: Math.round(maintenance), sellCostMan: Math.round(sellCost),
        capitalGainsTaxMan: tax, capitalGainsTaxOneHomeMan: oneHome, capitalGainsTaxGeneralMan: general,
        totalCostMan: Math.round(totalCost), netMan: Math.round(net),
        netPct: round(net / equityIn * 100, 2),
        netAnnualizedPct: round((Math.pow(1 + net / equityIn, 1 / h) - 1) * 100, 2),
        // 분리 표시용
        principalRepaidMan: principalRepaid,          // 원금 상환액
        interestPaidMan: interest == null ? null : Math.round(interest),
        acquisitionCostMan: acquisitionCost,           // 취득비용(취득세 + 매입 중개보수)
        holdingCostMan: holdingCost,                   // 보유비용(보유세 + 관리비)
        sellingCostMan: sellingCost,                   // 매도비용(중개보수)
        transferTaxMan: transferTax,                   // 양도세(추정)
        loanBalanceMan: remainingAtExit,               // 보유기간 말 대출잔액
        cashAfterSaleMan: cashAfterSale,               // 매도대금 − 대출잔액 − 매도비용 − 양도세
        investedCashMan: investedCash,                 // 투입+보유 중 지출한 자기자본(원금상환 포함)
        netCashMan: cashAfterSale == null ? null : Math.round(cashAfterSale - investedCash),
        equityIrrPct: flows ? irrMonthlyPct(flows) : null,
        taxLabel: '추정치(조건 미확정 — 참고용)'
      };
    });
    return {
      status: STATUS.OK,
      buyPriceMan: buy, loanAmountMan: Math.round(loan), ratePct: baseRate, holdingYears: years, loanTermYears: termYears,
      equityInMan: Math.round(equityIn), exitPriceMan: o.exitPriceMan != null ? toNum(o.exitPriceMan) : buy,
      paymentTable: paymentTable, stress: stress, holding: holding,
      taxLabel: '추정치(조건 미확정 — 참고용)',
      cashFlowFormula: '매도 후 현금 = 매도가 − 대출잔액 − 매도비용 − 양도세 · 투입자기자본 = 매수가 − 대출 + 취득비용 · 자기자본 IRR = 월별 현금흐름(원금+이자+보유비용, 매도 후 현금)의 내부수익률 연환산',
      formula: '원리금균등 월상환 = P·r/(1−(1+r)^−n) · 원금균등 = P/n + 잔액·r · 양도세(1주택) = 양도차익 × (양도가−12억)/양도가 × (1−장특공제 40%) × 22% · 일반 = 누진세율(6~45%)+지방소득세 10%',
      assumptions: '취득세 3.3% · 매입/매도 중개보수 0.5% · 보유세 0.2%/년 · 관리비 월 20만원 · 매도가 미입력 시 매수가(보합) 가정 · 장특공제는 보유만 40% 적용(거주 요건 미충족 가정)'
    };
  }

  // ---------------------------------------------------------------- 5가지 핵심 질문
  function levelOf(v, good, mid) {
    if (v == null) return 'unknown';
    return v >= good ? 'good' : v >= mid ? 'mid' : 'low';
  }

  function evaluateFiveQuestions(ctx) {
    var c = ctx || {};
    var fair = c.fairPrice || {}, down = c.downside || {}, sup = c.supplyJeonse || {}, liq = c.liquidity || {};
    var qs = [];
    // 1) 지금 13억에 사는 게 싼가?
    var fairGap = null;
    if (fair.fairPriceMan != null && c.askPriceMan != null) fairGap = round((c.askPriceMan / fair.fairPriceMan - 1) * 100, 1);
    else if (fair.gaps && fair.gaps.fairVsMinAskPct != null) fairGap = round(-fair.gaps.fairVsMinAskPct, 1);
    var q1Level = fairGap == null ? 'unknown' : fairGap <= -2 ? 'good' : fairGap <= 2 ? 'mid' : 'bad';
    qs.push({
      key: 'q1', question: '지금 이 아파트를 사는 것이 싼가?', level: q1Level,
      verdict: fairGap == null ? '산출 불가' : fairGap <= -2 ? '적정가보다 싸다' : fairGap <= 2 ? '적정가 수준' : '적정가보다 비싸다',
      headline: fairGap == null ? '적정가 산출 불가' : (fairGap > 0 ? '호가가 적정가보다 ' + fairGap + '% 높음' : '호가가 적정가보다 ' + Math.abs(fairGap) + '% 낮음'),
      evidence: [
        '적정가 ' + (fair.fairPriceMan == null ? '–' : Math.round(fair.fairPriceMan / 10000 * 100) / 100 + '억') + ' (3·6·12개월 중앙값 가중)',
        '협상 목표 ' + (fair.negotiationTargetMan == null ? '–' : Math.round(fair.negotiationTargetMan / 10000 * 100) / 100 + '억'),
        fair.pricePercentilePct == null ? '가격 백분위 –' : '최근 실거래가 3년 분포 ' + fair.pricePercentilePct + '백분위'
      ],
      status: fair.fairPriceMan == null ? STATUS.MISSING : STATUS.OK
    });
    // 2) 집값 하락·현금흐름·강제 매도 위험을 감당할 수 있는가? (4축 분리)
    var rk = c.risk || null;
    var axesObj = rk ? rk.axes : null;
    var q2Level = rk ? rk.level : 'unknown';
    var axisTxt = function (a) {
      if (!a) return '–';
      return a.label + ': ' + a.statusLabel + (a.level === 'good' ? ' (양호)' : a.level === 'mid' ? ' (주의)' : a.level === 'bad' ? ' (위험)' : '');
    };
    var eq15 = axesObj && axesObj.equity ? (axesObj.equity.rows || []).filter(function (r) { return r.dropPct === -15; })[0] : null;
    qs.push({
      key: 'q2', question: '집값 하락·현금흐름·강제 매도 위험을 감당할 수 있는가?', level: q2Level,
      verdict: rk ? rk.summary : '산출 불가',
      headline: rk
        ? (axesObj && axesObj.cashflow.status !== STATUS.OK
          ? '현금흐름 ' + axesObj.cashflow.statusLabel + ' · 자기자본 -15% 시 ' + (eq15 && eq15.equityLossPct != null ? eq15.equityLossPct + '%' : '–')
          : '4축 판정: ' + rk.flags.join(' · '))
        : '시뮬레이터 입력 필요',
      evidence: rk ? [
        axisTxt(axesObj.cashflow),
        axisTxt(axesObj.forcedSale),
        axisTxt(axesObj.equity) + (eq15 && eq15.equityLossPct != null ? ' (자가 -15% 시 자기자본 ' + eq15.equityLossPct + '%)' : ''),
        axisTxt(axesObj.longHold),
        rk.missingInputs && rk.missingInputs.length ? '미입력: ' + rk.missingInputs.join('·') + ' — 추정하지 않음' : null
      ].filter(function (x) { return x != null; }) : ['시뮬레이터에서 매수가·대출·금리·소득·생활비를 입력하세요.'],
      status: rk ? STATUS.OK : STATUS.MISSING,
      axes: axesObj
    });
    // 3) 전세·매수 수요 유지?
    var jc = sup.jeonse || {};
    var jChg = jc.change12mPct;
    var vol12 = liq.count12m;
    var q3Level = (jChg == null) ? 'unknown' : (jChg >= 0 && vol12 >= 3) ? 'good' : jChg >= -3 ? 'mid' : 'bad';
    qs.push({
      key: 'q3', question: '전세 수요와 실제 매수 수요가 유지되는가?', level: q3Level,
      verdict: jChg == null ? '산출 불가' : jChg >= 0 ? '수요 유지' : jChg >= -3 ? '약화 조짐' : '수요 위축',
      headline: jChg == null ? '전세 실거래 부족' : '전세 중앙값 1년 ' + (jChg > 0 ? '+' : '') + round(jChg, 1) + '% · 매매 12개월 ' + (vol12 == null ? '–' : vol12 + '건'),
      evidence: [
        jc.m12 && jc.m12.medianMan != null ? '전세 12개월 중앙값 ' + Math.round(jc.m12.medianMan / 10000 * 100) / 100 + '억' : '전세 12개월 중앙값 –',
        '매매 12개월 ' + (vol12 == null ? '–' : vol12 + '건') + ' · 3개월 ' + (liq.count3m == null ? '–' : liq.count3m + '건'),
        jc.direction ? '매매·전세 ' + jc.direction : '매매·전세 방향 비교 불가'
      ],
      status: jChg == null ? STATUS.MISSING : STATUS.OK
    });
    // 4) 주변 공급 압력
    var burden = sup.supply ? sup.supply.burdenRatePct : null;
    var q4Level = burden == null ? 'unknown' : burden >= 3 ? 'bad' : burden >= 1 ? 'mid' : 'good';
    qs.push({
      key: 'q4', question: '주변 공급 때문에 가격이 눌릴 가능성이 있는가?', level: q4Level,
      verdict: burden == null ? '산출 불가' : burden >= 3 ? '공급 압력 큼' : burden >= 1 ? '일부 부담' : '공급 부담 낮음',
      headline: burden == null ? '입주예정 물량 미확보' : '향후 36개월 입주 ' + (sup.supply.unitsNext36m == null ? '–' : sup.supply.unitsNext36m.toLocaleString('ko-KR')) + '세대 · 재고의 ' + burden + '%',
      evidence: [
        (sup.supply && sup.supply.unitsNext12m != null) ? '12개월 ' + sup.supply.unitsNext12m.toLocaleString('ko-KR') + '세대' : '12개월 입주 –',
        sup.unsold && sup.unsold.total != null ? '미분양 ' + sup.unsold.total + '호' + (sup.unsold.change == null ? '' : ' (전월 ' + (sup.unsold.change > 0 ? '+' : '') + sup.unsold.change + ')') : '미분양 –',
        sup.population && sup.population.populationChange1yPct != null ? '인구 1년 ' + sup.population.populationChange1yPct + '%' : '인구 순이동 –',
        sup.supply && sup.supply.note ? sup.supply.note : null
      ].filter(function (x) { return x != null; }),
      status: burden == null ? STATUS.MISSING : STATUS.OK
    });
    // 5) 필요할 때 팔 수 있는가?
    var turn = liq.turnoverRatePct != null ? liq.turnoverRatePct : (liq.turnover ? liq.turnover.rateHouseholdsPct : null);
    var t3n = liq.trade3m != null ? liq.trade3m : liq.count3m;
    var gapM = liq.monthsSinceLastTrade;
    var q5Level = turn == null ? 'unknown'
      : (t3n === 0 ? 'bad'
        : (turn >= 1 && t3n >= 2 ? 'good' : (turn >= 0.5 ? 'mid' : 'bad')));
    qs.push({
      key: 'q5', question: '필요할 때 적정 가격에 팔 수 있는가?', level: q5Level,
      verdict: turn == null ? '산출 불가' : t3n === 0 ? '최근 3개월 거래 없음' : turn >= 1 && t3n >= 2 ? '환금성 양호' : turn >= 0.5 ? '보통' : '환금성 낮음',
      headline: turn == null ? '세대수·거래 표본 부족' : '3개월 회전율 ' + turn + '%(연 ' + round(turn * 4, 1) + '%) · 3개월 ' + t3n + '건'
        + (liq.sellThroughMonths != null ? ' · 소화 ' + liq.sellThroughMonths + '개월' : ''),
      evidence: [
        '양호 기준 3개월 ≥1.0%(연 4%대) · 3개월 2건 이상, 위험 <0.5% 또는 0건',
        liq.sellThroughMonths != null ? '현재 매물 소화 ' + liq.sellThroughMonths + '개월(매물 ' + liq.listingCount + '건 ÷ 월 ' + round(liq.count3m / 3, 1) + '건)'
          : (liq.sellThroughNote || '소화개월수 산출 불가'),
        liq.quarterly && liq.quarterly.p50 != null ? '참고: 2021~26 분기 회전율 중위 ' + liq.quarterly.p50 + '%(p25 ' + liq.quarterly.p25 + '%)' : '과거 분포 데이터 부족',
        '12개월 거래 ' + (liq.count12m == null ? '–' : liq.count12m + '건') + ' · 최근 거래 ' + (gapM == null ? '–' : (gapM === 0 ? '이번 달' : gapM + '개월 전'))
      ],
      status: turn == null ? STATUS.MISSING : STATUS.OK
    });
    var known = qs.filter(function (q) { return q.level !== 'unknown'; });
    var good = known.filter(function (q) { return q.level === 'good'; }).length;
    var bad = known.filter(function (q) { return q.level === 'bad'; }).length;
    return {
      questions: qs,
      summary: {
        answered: known.length, total: qs.length,
        good: good, mid: known.filter(function (q) { return q.level === 'mid'; }).length, bad: bad,
        verdict: bad >= 2 ? '신중' : bad === 1 ? '조건부 검토' : good >= 3 ? '매수 우위' : '중립'
      },
      note: '답하지 못한 질문(' + (qs.length - known.length) + '개)은 데이터 미확보로 판정하지 않았다.'
    };
  }

  // ---------------------------------------------------------------- 점수 모델
  function piecewise(value, points) {
    var v = toNum(value);
    if (v == null || !points || !points.length) return null;
    var pts = points.slice().sort(function (a, b) { return a[0] - b[0]; });
    if (v <= pts[0][0]) return clamp(pts[0][1], 0, 100);
    if (v >= pts[pts.length - 1][0]) return clamp(pts[pts.length - 1][1], 0, 100);
    for (var i = 1; i < pts.length; i++) {
      if (v <= pts[i][0]) {
        var x0 = pts[i - 1][0], y0 = pts[i - 1][1], x1 = pts[i][0], y1 = pts[i][1];
        var t = (v - x0) / ((x1 - x0) || 1);
        return clamp(y0 + (y1 - y0) * t, 0, 100);
      }
    }
    return null;
  }

  function evaluateFactor(factor, inputs) {
    var subs = (factor.subs || []).map(function (s) {
      var v = toNum(inputs[s.key]);
      var score = v == null ? null : round(piecewise(v, s.points), 1);
      return {
        key: s.key, label: s.label, unit: s.unit || '',
        value: v, score: score,
        status: v == null ? STATUS.MISSING : STATUS.OK,
        proxy: !!s.proxy,
        source: s.source || null,
        direction: s.direction || null
      };
    });
    var ok = subs.filter(function (s) { return s.score != null; });
    return {
      key: factor.key, label: factor.label, weight: factor.weight,
      score: ok.length ? round(mean(ok.map(function (s) { return s.score; })), 1) : null,
      status: ok.length ? STATUS.OK : STATUS.MISSING,
      subCoverage: ok.length + '/' + subs.length,
      subs: subs,
      proxy: subs.some(function (s) { return s.proxy; }),
      unavailableReason: ok.length ? null : (factor.reason || '입력 지표 없음')
    };
  }

  function reliabilityOf(opts) {
    var o = opts || {};
    var coverage = o.coverageRatio == null ? 0 : o.coverageRatio;
    var sample = o.sampleAdequacy == null ? 0.5 : o.sampleAdequacy;
    var days = o.freshnessDays == null ? 0 : o.freshnessDays;
    var proxy = o.proxyShare == null ? 0 : o.proxyShare;
    var fresh = days <= 3 ? 1 : days >= 30 ? 0 : 1 - (days - 3) / 27;
    var raw = 55 * coverage + 25 * sample + 20 * fresh - 10 * proxy;
    var score = round(clamp(raw, 0, 100), 0);
    var notes = [];
    if (coverage < 1) notes.push('지표 커버리지 ' + Math.round(coverage * 100) + '%');
    if (sample < 0.75) notes.push('표본 부족 지표 포함');
    if (days > 7) notes.push('데이터 ' + days + '일 경과');
    if (proxy > 0) notes.push('대리지표 포함');
    return { score: score, label: score >= 75 ? '높음' : score >= 50 ? '보통' : '낮음', notes: notes };
  }

  function scoreModel(model, inputs, opts) {
    var o = opts || {};
    var factors = model.factors.map(function (f) { return evaluateFactor(f, inputs); });
    var present = factors.filter(function (f) { return f.score != null; });
    var presentWeight = sum(present.map(function (f) { return f.weight; }));
    var totalWeight = sum(model.factors.map(function (f) { return f.weight; }));
    var score = presentWeight > 0 ? round(sum(present.map(function (f) { return f.score * f.weight; })) / presentWeight, 1) : null;

    present.forEach(function (f) {
      f.sharePct = round((f.weight / presentWeight) * 100, 1);
      f.points = round(f.sharePct * ((f.score - 50) / 100), 1);
    });
    function pick(list) {
      return list.sort(function (a, b) { return Math.abs(b.points) - Math.abs(a.points); }).slice(0, 3).map(function (f) {
        return { key: f.key, label: f.label, points: f.points, score: f.score, weight: f.weight };
      });
    }
    var proxyWeight = sum(present.filter(function (f) { return f.proxy; }).map(function (f) { return f.weight; }));
    var sampleKnown = present.filter(function (f) { return f.subCoverage.split('/')[0] === f.subCoverage.split('/')[1]; }).length;
    var reliability = reliabilityOf({
      coverageRatio: totalWeight ? presentWeight / totalWeight : 0,
      sampleAdequacy: o.sampleAdequacy != null ? o.sampleAdequacy : (present.length ? sampleKnown / present.length : 0),
      freshnessDays: o.freshnessDays || 0,
      proxyShare: presentWeight ? proxyWeight / presentWeight : 0
    });
    return {
      key: model.key, label: model.label, experimental: true,
      score: score, maxScore: 100,
      coverage: {
        presentFactors: present.length, totalFactors: factors.length,
        label: present.length + '/' + factors.length,
        weightPresent: presentWeight, weightTotal: totalWeight,
        ratio: totalWeight ? round(presentWeight / totalWeight, 3) : 0
      },
      factors: factors,
      contributions: {
        positive: pick(present.filter(function (f) { return f.points > 0; })),
        negative: pick(present.filter(function (f) { return f.points < 0; }).map(function (f) { return { key: f.key, label: f.label, points: f.points, score: f.score, weight: f.weight }; }))
      },
      reliability: reliability,
      missing: factors.filter(function (f) { return f.score == null; }).map(function (f) {
        return { key: f.key, label: f.label, weight: f.weight, reason: f.unavailableReason || '데이터 부족' };
      }),
      weights: model.factors.reduce(function (acc, f) { acc[f.key] = f.weight; return acc; }, {}),
      formula: 'Σ(가중치 × 지표점수) / Σ(가용 가중치) — 결측 지표는 기본값 대신 제외하고 가용 비중으로 재정규화',
      calculationVersion: CALCULATION_VERSION
    };
  }

  // 시장 매수 환경 점수(실험): 가격 25 / 거래 20 / 전세 15 / 공급 25 / 금융 15
  var MARKET_MODEL = {
    key: 'market', label: '시장 매수 환경 점수 (실험)',
    factors: [
      { key: 'price', label: '가격', weight: 25, subs: [
        { key: 'priceMoM', label: '서울 매매가격지수 MoM', unit: '%', direction: 'down=유리',
          points: [[-1, 85], [-0.5, 70], [-0.2, 58], [0, 50], [0.2, 42], [0.5, 32], [1, 18]] },
        { key: 'priceYoY', label: '매매가격지수 YoY', unit: '%', direction: 'down=유리',
          points: [[-10, 90], [-5, 75], [-2, 60], [0, 50], [2, 40], [5, 25], [10, 10]] }
      ] },
      { key: 'volume', label: '거래', weight: 20, subs: [
        { key: 'volumeVsBaselinePct', label: '최근월 거래량 vs 상반기 평균', unit: '%', direction: 'up=유리',
          points: [[-50, 10], [-40, 20], [-30, 30], [-20, 40], [-10, 50], [0, 60], [10, 70], [30, 85]] },
        { key: 'buyAdvantageIndex', label: '매수우위지수(KB)', unit: '', direction: '낮을수록 매수자 우위',
          points: [[0, 90], [30, 80], [50, 65], [70, 50], [85, 35], [100, 25], [150, 10], [200, 0]] },
        { key: 'volumeYoYPct', label: '거래량 YoY', unit: '%', direction: 'up=유리',
          points: [[-50, 10], [-30, 30], [-10, 45], [0, 50], [10, 60], [30, 75], [50, 85]] }
      ] },
      { key: 'jeonse', label: '전세', weight: 15, subs: [
        { key: 'jeonseRatioPct', label: '전세가율', unit: '%', direction: '45~55% 완만한 지지',
          points: [[30, 25], [35, 35], [40, 45], [45, 52], [50, 60], [55, 62], [60, 50], [70, 25]] },
        { key: 'jeonseSupplyIndex', label: '전세수급지수', unit: '', direction: '100 초과=공급부족',
          points: [[80, 30], [100, 50], [130, 60], [170, 70], [200, 65]] },
        { key: 'jeonseChange3mPct', label: '전세가격 3개월 변화', unit: '%', direction: '완만한 상승=지지',
          points: [[-5, 30], [-2, 40], [0, 50], [2, 60], [5, 70], [10, 60]] }
      ] },
      { key: 'supply', label: '공급', weight: 25, reason: '지역 입주예정 물량·미분양 미수집(매물 수 대리변수 사용 금지)',
        subs: [
          { key: 'supplyBurdenPct', label: '공급부담률(36개월/재고)', unit: '%', direction: 'up=불리',
            points: [[0, 90], [2, 80], [4, 65], [6, 50], [8, 35], [12, 20]] },
          { key: 'unsoldChangePct', label: '미분양 MoM 변화', unit: '%', direction: 'up=불리',
            points: [[-20, 80], [-10, 65], [0, 50], [10, 40], [20, 30], [40, 15]] },
          { key: 'afterCompletionSharePct', label: '준공 후 미분양 비중', unit: '%', direction: 'up=불리',
            points: [[10, 80], [20, 65], [30, 55], [40, 45], [50, 30], [60, 20]] }
        ] },
      { key: 'finance', label: '금융', weight: 15, subs: [
        { key: 'baseRatePct', label: '기준금리', unit: '%', direction: 'down=유리',
          points: [[1.5, 80], [2.5, 65], [3.0, 55], [3.5, 45], [4.0, 30], [5.0, 15]] },
        { key: 'mortgageRatePct', label: '주담대 금리', unit: '%', direction: 'down=유리',
          points: [[3, 85], [4, 65], [5, 50], [6, 35], [7, 20]] },
        { key: 'pir', label: 'PIR(소득 대비 주택가격)', unit: '배', direction: 'down=유리',
          points: [[5, 85], [8, 65], [10, 50], [12, 35], [15, 20]] }
      ] }
    ]
  };

  // 개선형 개별 단지 매수 매력도(실험): 가격 저평가 25 / 거래 회복력 20 / 전세 수요 15 / 공급 환경 15 / 지역 펀더멘털 10 / 단지 경쟁력 10 / 금융 환경 5
  var COMPLEX_IMPROVED_MODEL = {
    key: 'complexImproved', label: '단지 매수 매력도 점수 (개선형·실험)',
    factors: [
      { key: 'undervaluation', label: '가격 저평가', weight: 25, subs: [
        { key: 'askGapPct', label: '호가-직전 실거래 괴리', unit: '%', direction: 'down=저평가',
          points: [[-8, 92], [-5, 85], [-2, 72], [0, 62], [2, 50], [5, 34], [10, 18]] },
        { key: 'fromPeakPct', label: '3년 최고가 대비', unit: '%', direction: 'down=저평가',
          points: [[-20, 90], [-10, 75], [-5, 60], [0, 48], [3, 38]] }
      ] },
      { key: 'tradeRecovery', label: '거래 회복력', weight: 20, subs: [
        { key: 'turnoverRatePct', label: '거래회전율(3개월·세대수)', unit: '%',
          points: [[0, 10], [0.3, 30], [0.6, 45], [1, 55], [2, 70], [3, 80], [5, 90]] },
        { key: 'avg3mTrades', label: '월평균 거래 건수', unit: '건',
          points: [[0, 10], [0.3, 30], [1, 50], [2, 65], [5, 80], [10, 90]] },
        { key: 'volumeRecoveryPct', label: '최근3개월 vs 직전3개월 거래량', unit: '%',
          points: [[-50, 15], [-20, 35], [0, 50], [20, 65], [50, 80], [100, 90]] }
      ] },
      { key: 'jeonseDemand', label: '전세 수요', weight: 15, subs: [
        { key: 'askJeonseRatioPct', label: '호가 전세가율', unit: '%',
          points: [[30, 25], [35, 35], [40, 45], [45, 52], [50, 60], [55, 62], [60, 50], [70, 25]] },
        { key: 'actualJeonseRatioPct', label: '실거래 전세가율', unit: '%',
          points: [[30, 70], [40, 80], [45, 85], [50, 80], [55, 70], [60, 55]] }
      ] },
      { key: 'supplyEnv', label: '공급 환경', weight: 15, reason: '지역 입주예정·미분양 미수집',
        subs: [
          { key: 'regionSupplyBurdenPct', label: '권역 공급부담률', unit: '%', direction: 'up=불리',
            points: [[0, 90], [2, 80], [4, 65], [6, 50], [8, 35], [12, 20]] },
          { key: 'regionUnsoldChangePct', label: '권역 미분양 MoM', unit: '%', direction: 'up=불리',
            points: [[-20, 80], [-10, 65], [0, 50], [10, 40], [20, 30], [40, 15]] }
        ] },
      { key: 'regionFundamental', label: '지역 펀더멘털', weight: 10, subs: [
        { key: 'districtVolumeRecoveryPct', label: '권역 거래량 vs 상반기 평균', unit: '%',
          points: [[-50, 10], [-40, 20], [-30, 30], [-20, 40], [-10, 50], [0, 60], [10, 70], [30, 85]] },
        { key: 'districtPriceMoMPct', label: '권역 매매가격 MoM', unit: '%',
          points: [[-1, 85], [-0.5, 70], [-0.2, 58], [0, 50], [0.2, 42], [0.5, 32], [1, 18]] },
        { key: 'netMigration12m', label: '순이동 인구(12개월)', unit: '명',
          points: [[-5000, 20], [-2000, 35], [-500, 45], [0, 50], [500, 60], [2000, 75], [5000, 85]] }
      ] },
      { key: 'complexCompetitive', label: '단지 경쟁력', weight: 10, subs: [
        { key: 'households', label: '세대수 규모(대리지표)', unit: '세대',
          points: [[100, 20], [300, 40], [700, 55], [1500, 75], [3000, 90]], proxy: true },
        { key: 'buildingAgeYears', label: '준공 연식(대리지표)', unit: '년',
          points: [[1, 90], [5, 80], [10, 70], [15, 55], [20, 45], [25, 35]], proxy: true }
      ] },
      { key: 'financeEnv', label: '금융 환경', weight: 5, subs: [
        { key: 'mortgageRatePct', label: '주담대 금리', unit: '%', direction: 'down=유리',
          points: [[3, 85], [4, 65], [5, 50], [6, 35], [7, 20]] },
        { key: 'baseRatePct', label: '기준금리', unit: '%', direction: 'down=유리',
          points: [[1.5, 80], [2.5, 65], [3.0, 55], [3.5, 45], [4.0, 30], [5.0, 15]] }
      ] }
    ]
  };

  // 명세서 원안 단지 모델: 가격 30 / 전세 15 / 유동성 15 / 입지 20 / 단지 상품성 20 (비교 참고용)
  var COMPLEX_SPEC_MODEL = {
    key: 'complexSpec', label: '단지 매력도 (명세서 원안·참고)',
    factors: [
      { key: 'price', label: '가격', weight: 30, subs: [
        { key: 'askGapPct', label: '호가-실거래 괴리', unit: '%', points: COMPLEX_IMPROVED_MODEL.factors[0].subs[0].points },
        { key: 'fromPeakPct', label: '5고점 대비', unit: '%', points: COMPLEX_IMPROVED_MODEL.factors[0].subs[1].points }
      ] },
      { key: 'jeonse', label: '전세', weight: 15, subs: [
        { key: 'askJeonseRatioPct', label: '호가 전세가율', unit: '%', points: COMPLEX_IMPROVED_MODEL.factors[2].subs[0].points }
      ] },
      { key: 'liquidity', label: '유동성', weight: 15, subs: [
        { key: 'turnoverRatePct', label: '거래회전율(세대수)', unit: '%', points: COMPLEX_IMPROVED_MODEL.factors[1].subs[0].points },
        { key: 'avg3mTrades', label: '월평균 거래 건수', unit: '건', points: COMPLEX_IMPROVED_MODEL.factors[1].subs[1].points }
      ] },
      { key: 'location', label: '입지', weight: 20, reason: '역거리·학군 등 입지 속성 미수집',
        subs: [
          { key: 'transitMinutes', label: '역까지 도보(분)', unit: '분', direction: 'down=유리',
            points: [[3, 95], [5, 85], [8, 70], [12, 55], [20, 35]] },
          { key: 'schoolIndex', label: '학군 지수(0~100)', unit: '', points: [[0, 20], [30, 40], [50, 60], [70, 75], [90, 90]] }
        ] },
      { key: 'product', label: '단지 상품성', weight: 20, subs: [
        { key: 'households', label: '세대수 규모', unit: '세대', points: COMPLEX_IMPROVED_MODEL.factors[5].subs[0].points },
        { key: 'buildingAgeYears', label: '준공 연식', unit: '년', points: COMPLEX_IMPROVED_MODEL.factors[5].subs[1].points }
      ] }
    ]
  };

  function scoreMarket(inputs, opts) { return scoreModel(MARKET_MODEL, inputs, opts); }
  function scoreComplexImproved(inputs, opts) { return scoreModel(COMPLEX_IMPROVED_MODEL, inputs, opts); }
  function scoreComplexSpec(inputs, opts) { return scoreModel(COMPLEX_SPEC_MODEL, inputs, opts); }

  // ---------------------------------------------------------------- 데이터 매핑
  function districtKeyOfRegion(region) {
    var r = String(region || '');
    if (/신길|보라매|당산|영등포/.test(r)) return 'yeongdeungpo';
    if (/우장산|강서/.test(r)) return 'gangseo';
    if (/철산|광명/.test(r)) return 'gwangmyeong';
    if (/평촌|안양/.test(r)) return 'anyang';
    if (/이문|회기|동대문/.test(r)) return 'dongdaemun';
    return null;
  }
  function districtLabelOfRegion(region) {
    var k = districtKeyOfRegion(region);
    return k === 'yeongdeungpo' ? '영등포구' : k === 'gangseo' ? '강서구' : k === 'gwangmyeong' ? '광명시' : k === 'anyang' ? '안양시 동안구' : k === 'dongdaemun' ? '동대문구' : null;
  }

  function parseExactArea(text) {
    var m = String(text || '').match(/([\d.]+)\s*\/\s*([\d.]+)/);
    return m ? { supplyM2: parseFloat(m[1]), exclusiveM2: parseFloat(m[2]) } : { supplyM2: null, exclusiveM2: null };
  }

  /** 단지·평형뷰(가장 작은 평형 / 전용 59㎡ 통일)를 하나의 형태로 정리 */
  function resolveView(complex, viewMode) {
    var useType59 = viewMode === 'type59' && complex && complex.type59;
    var t = useType59 ? complex.type59 : null;
    var st = complex.smallestType || {};
    var area = useType59 ? parseExactArea(t.exactSupplyExclusive || t.exact) : { supplyM2: st.supplyM2, exclusiveM2: st.exclusiveM2 };
    var listings = (t ? t.listings : complex.listings) || {};
    return {
      mode: useType59 ? 'type59' : 'smallest',
      typeLabel: useType59
        ? ((area.exclusiveM2 || '59') + '㎡ (공급 ' + (area.supplyM2 || '-') + '㎡)')
        : (st.label || (st.exclusiveM2 ? st.exclusiveM2 + '㎡' : '-')),
      exclusiveM2: useType59 ? (t.exclusiveM2 || area.exclusiveM2 || null) : (st.exclusiveM2 || null),
      supplyM2: useType59 ? (t.supplyM2 || area.supplyM2 || null) : (st.supplyM2 || null),
      householdsOfType: (t ? t.householdsOfType : st.householdsOfType) != null ? (t ? t.householdsOfType : st.householdsOfType) : null,
      listings: {
        totalDeal: toNum(listings.totalDeal != null ? listings.totalDeal : (useType59 ? null : listings.totalDeal)),
        totalJeonse: toNum(listings.totalJeonse),
        dealCount: toNum(listings.smallestDeal),
        jeonseCount: toNum(listings.smallestJeonse),
        minAskMan: toNum(listings.minAskMan),
        medianAskMan: toNum(listings.medianAskMan),
        maxAskMan: toNum(listings.maxAskMan),
        asks: Array.isArray(listings.asks) ? listings.asks.slice() : [],
        minJeonseAskMan: toNum(listings.minJeonseAskMan),
        askJeonseRateText: listings.askJeonseRate || null,
        basis: listings.basis || null
      },
      valuation: (t ? t.valuation : complex.valuation) || {},
      recentTrade: (t ? t.recentTrade : complex.recentTrade) || null,
      peakTrade: (t ? t.peakTrade : complex.peakTrade) || null,
      monthlyTrades: (t ? t.monthlyTrades : complex.monthlyTrades) || complex.monthlyTrades2026 || [],
      trades2021: (t ? t.trades2021 : (complex.smallestType && complex.smallestType.trades2021)) || [],
      trades2021Meta: (t ? t.trades2021Meta : (complex.smallestType && complex.smallestType.trades2021Meta)) || null,
      tradeCount3y: (t ? t.tradeCount3y : complex.smallestType && complex.smallestType.tradeCount3y) == null
        ? null : (t ? t.tradeCount3y : complex.smallestType.tradeCount3y),
      includedTypes: (t ? t.includedTypes : complex.includedTypes) || [],
      aggregationNote: (t ? t.aggregationNote : (complex.smallestType && complex.smallestType.aggregationNote)) || null,
      outliers: (t ? t.outliers : (complex.smallestType && complex.smallestType.outliers)) || [],
      jeonseTrades: (t ? t.jeonseTrades : complex.jeonseTrades) || [],
      locationAttributes: complex.locationAttributes || null,
      note: (t && t.note) || complex.note || null
    };
  }

  /** macro에서 시장 점수 입력값을 만든다. 없는 값은 null로 두어 재정규화에 맡긴다. */
  function buildMarketInputs(data) {
    var macro = (data && data.macro) || {};
    var pi = macro.priceIndex || {}, vm = macro.volumeMarket || {}, jm = macro.jeonseMarket || {};
    var sp = macro.supply || {}, fin = macro.finance || {}, sent = macro.sentiment || {};
    var dv = macro.districtVolumes || {};
    var months = (dv.months || []).map(parseShortMonth);
    var complete = months.map(function (m, i) { return { month: m.month, partial: m.partial, index: i }; }).filter(function (m) { return !m.partial; });
    var last = complete.length ? complete[complete.length - 1] : null;
    var lastVol = last ? (dv.seoul || [])[last.index] : null;
    var baseVol = (dv.h1Avg || {}).seoul;
    var pirRange = fin.pirRange || [];
    // 지역 범위 일치 규칙: 전국 미분양은 서울 시장 점수에 넣지 않는다(공급 분석 섹션에서 별도 표시).
    var unsoldScopeMatches = !!(sp.unsold && sp.unsold.scope && sp.marketScope && sp.unsold.scope === sp.marketScope);
    return {
      priceMoM: pi.seoulWeeklyMomPct,
      priceYoY: pi.yoyPct,
      volumeVsBaselinePct: pctChange(lastVol, baseVol),
      buyAdvantageIndex: toNum(sent.buyAdvantageIndex),
      volumeYoYPct: vm.yoyPct,
      jeonseRatioPct: jm.seoulRatioPct,
      jeonseSupplyIndex: jm.supplyDemandIndex,
      jeonseChange3mPct: jm.change3mPct,
      supplyBurdenPct: sp.burdenRatePct,
      unsoldChangePct: sp.unsold ? sp.unsold.changeMoMPct : null,
      afterCompletionSharePct: unsoldScopeMatches ? sp.unsold.afterCompletionSharePct : null,
      baseRatePct: fin.baseRatePct,
      mortgageRatePct: fin.mortgageRatePct,
      pir: pirRange.length ? mean(pirRange) : null
    };
  }

  /** 권역(철산/우장산/신길·보라매) 입력값 */
  function buildRegionInputs(data, region) {
    var macro = (data && data.macro) || {};
    var dv = macro.districtVolumes || {};
    var key = districtKeyOfRegion(region);
    var months = (dv.months || []).map(parseShortMonth);
    var series = key ? (dv[key] || []) : [];
    var lastIdx = -1, last3 = [];
    months.forEach(function (m, i) { if (!m.partial && series[i] != null) { lastIdx = i; last3.push(series[i]); } });
    var h1 = (dv.h1Avg || {})[key];
    var lastVol = lastIdx >= 0 ? series[lastIdx] : null;
    var recent3 = last3.slice(-3);
    var pi = (macro.priceIndex && macro.priceIndex.districts) || {};
    var pop = (macro.population && macro.population.byRegion) || {};
    var label = districtLabelOfRegion(region);
    var sup = (macro.supply && macro.supply.byRegion) || {};
    var s = sup[label] || {};
    return {
      region: region, districtKey: key, districtLabel: label,
      volumeLastMonth: lastVol,
      volumeBaselineH1: h1,
      volumeRecoveryPct: pctChange(lastVol, h1),
      volume3mAvg: recent3.length ? round(mean(recent3), 0) : null,
      volumeYoYPct: null,
      priceMoMPct: label ? pi[label] : null,
      netMigration12m: label ? pop[label] : null,
      supplyBurdenPct: s.burdenRatePct != null ? s.burdenRatePct : null,
      unsoldChangePct: s.unsoldChangeMoMPct != null ? s.unsoldChangeMoMPct : null,
      months: months.map(function (m) { return { month: m.month, label: m.label, partial: m.partial }; }),
      series: series
    };
  }

  // ---------------------------------------------------------------- 2026년 상반기(1~6월) 평균 기준점
  /**
   * 2026-01~06 완결 6개월 실거래만으로 비교 기준값을 만든다.
   *  - h1AvgPriceMan      : 그 6개월 개별 거래가의 가중평균(건수 기준). 거래 0건이면 null.
   *  - h1MonthlyDeals     : 6개월 총 거래건수 ÷ 6. 거래 0건이면 null(0으로 만들지 않는다).
   *  - h1MonthlyTurnover* : 월평균 거래건수 ÷ 세대수 × 100 (평형 세대수·단지 전체 세대수 두 기준)
   * 2026년 상반기 당시의 매물 수·호가 시계열은 2026-11-30부터 수집을 시작해 존재하지 않는다
   * (listingsUnavailable=true 로 남기고, 그 시점의 매물량·호가를 만들어 내지 않는다).
   */
  function h1Baseline(monthly, opts) {
    var o = opts || {};
    var from = o.fromMonth || '2026-01';
    var to = o.toMonth || '2026-06';
    var months = toNum(o.months) || 6;
    var rows = (monthly || []).filter(function (m) { return m && m.month >= from && m.month <= to; });
    var totalDeals = 0, prices = [], monthsWithDeals = 0;
    rows.forEach(function (m) {
      var c = toNum(m.count) || 0;
      totalDeals += c;
      if (c > 0) monthsWithDeals++;
      if (Array.isArray(m.pricesMan) && m.pricesMan.length) {
        m.pricesMan.forEach(function (p) { var x = toNum(p); if (x != null && x > 0) prices.push(x); });
      } else if (c > 0 && toNum(m.medianPriceMan) != null) {
        // 개별 가격 배열이 없는 달은 중위가만 있으므로 건수 가중에 쓴다(가격 배열이 있으면 쓰지 않는다).
        for (var k = 0; k < c; k++) prices.push(toNum(m.medianPriceMan));
      }
    });
    var avgPriceMan = prices.length ? Math.round(sum(prices) / prices.length) : null;
    var monthlyDeals = totalDeals > 0 ? round(totalDeals / months, 2) : null;
    var hh = toNum(o.households), hhType = toNum(o.householdsOfType);
    var status = rows.length < months ? 'missing_months' : (totalDeals > 0 ? 'ok' : 'no_deals');
    var statusLabel = status === 'ok' ? '산출'
      : status === 'no_deals' ? '데이터 부족(2026 상반기 거래 0건)'
        : '데이터 부족(2026 상반기 ' + rows.length + '/' + months + '개월만 있음)';
    return {
      period: from + '~' + to, fromMonth: from, toMonth: to, months: months,
      monthsWithRows: rows.length, monthsWithDeals: monthsWithDeals,
      totalDeals: totalDeals, avgPriceMan: avgPriceMan,
      avgPriceBasis: '가중평균(개별 거래가 단순평균, 건수 기준)',
      monthlyDeals: monthlyDeals,
      turnoverMonthlyTypePct: (monthlyDeals != null && hhType > 0) ? round((monthlyDeals / hhType) * 100, 2) : null,
      turnoverMonthlyComplexPct: (monthlyDeals != null && hh > 0) ? round((monthlyDeals / hh) * 100, 2) : null,
      households: hh, householdsOfType: hhType,
      listingsUnavailable: true,
      status: status, statusLabel: statusLabel,
      formula: '평균가 = 2026.01~06 실거래가 합 ÷ 거래건수 · 월평균 거래 = 6개월 거래건수 ÷ 6 · 월 회전율 = 월평균 거래 ÷ 세대수 × 100',
      limitations: '2026년 상반기 매물 수·호가는 시계열이 없어(2026-11-30 수집 시작) 그때 매물량·호가와는 비교하지 않는다.'
    };
  }

  /**
   * 2027년 8년 만기 임대사업자·비거주 급매 후보 배지.
   * data.json 의 complex.historical2018_19(2018~2019년 실거래 건수, 2012년 건수)만 읽어 문구를 만든다.
   * eligible2027Expiry 가 true 가 아니면 배지를 달지 않는다(2020년 이후 준공 5곳).
   */
  function historicalBadge(complex) {
    var h = complex && complex.historical2018_19;
    if (!h || h.eligible2027Expiry !== true) return null;
    var n = toNum(h.deals2018_19);
    if (n == null) return null;
    var parts = [];
    parts.push(h.viewLabel ? (h.viewLabel + ' ' + n + '건') : (n + '건'));
    (Array.isArray(h.extraViews) ? h.extraViews : []).forEach(function (x) {
      var e = toNum(x && x.deals2018_19);
      if (e != null) parts.push((x.label ? x.label + ' ' : '') + e + '건');
    });
    var label = h.isRegulated === true
      ? '🏷️ 2027 8년만기 후보 (18~19년 ' + parts.join('·') + ')'
      : '🏷️ 8년만기 후보·비규제 (18~19년 ' + parts.join('·') + ')';
    var regionName = String((complex && complex.region) || '');
    var place = h.isRegulated === true
      ? (/평촌|안양/.test(regionName) ? '경기 안양시 동안구(투기과열·조정대상지역)'
        : (/DMC|이문|회기/.test(regionName) ? '서울 은평·서대문·동대문(투기과열·조정대상·토지거래허가구역)' : '서울(조정대상지역)'))
      : '비규제지역(광명) · 다주택 중과·임대 매물 압박이 서울보다 약함';
    var d2012 = toNum(h.deals2012);
    var j1819 = toNum(h.jeonse2018_19);
    var title = '2027년에 8년 의무임대가 끝나는 등록임대사업자·장기 비거주 매물이 섞여 있을 후보입니다. '
      + place + ' + ' + (toNum(h.approvedYear) != null ? toNum(h.approvedYear) + '년 준공. ' : '')
      + '2018~2019년 매매 ' + n + '건' + (d2012 != null ? ' · 2012년 ' + d2012 + '건' : '')
      + (j1819 != null ? ' · 2018~2019년 전세 ' + j1819 + '건(대표 평형 1밴드)' : '') + '. '
      + '집주인 유형(임대사업자·다주택·비거주)은 실거래에 공개되지 않아 실제 매물 여부는 알 수 없습니다.';
    return {
      label: label, title: title,
      regulated: h.isRegulated === true,
      deals2018_19: n, deals2012: d2012, jeonse2018_19: j1819,
      extraViews: Array.isArray(h.extraViews) ? h.extraViews : [],
      note: h.note || null, limitation: h.limitation || null, source: h.source || null
    };
  }

  /** 한 단지의 모든 지표를 계산한다. UI와 테스트가 같은 함수를 쓴다. */
  function analyzeComplex(data, complex, viewMode, options) {
    var o = options || {};
    var v = resolveView(complex, viewMode);
    var market = data.macro || {};
    var meta = data.meta || {};
    var asOfMonth = o.asOfMonth || latestCompleteMonth(v.monthlyTrades);
    var series = monthlySeries(v.monthlyTrades);
    var avg3 = avgMonthlyVolume(v.monthlyTrades, { months: 3, asOfMonth: asOfMonth });
    var last3Count = Math.round((avg3.avg || 0) * avg3.monthsUsed);
    var recovery = volumeRecovery(v.monthlyTrades, { months: 3 });
    var turnover = tradeTurnoverRate({
      months: 3, tradeCount: last3Count, typeTradeCount: last3Count,
      households: complex.households, householdsOfType: v.householdsOfType, window: avg3.window
    });
    var listingToTrade = listingToTradeRatio({ avgMonthlyTrades: avg3.avg, avgListingCount: v.listings.dealCount, count3m: last3Count });
    var jeonseAsk = jeonseRatioAsk({ saleAskMan: v.listings.minAskMan, jeonseAskMan: v.listings.minJeonseAskMan });
    // 전세가율은 같은 기간(최근 12개월)의 매매·전세 실거래로만 계산한다(3년 혼합은 추세 왜곡).
    var ratioFrom = addMonths(asOfMonth, -11);
    var sale12 = series.filter(function (m) { return !m.isPartial && m.month >= ratioFrom && m.month <= asOfMonth; })
      .map(function (m) { return m.medianMan; }).filter(function (x) { return x != null; });
    var jeonse12 = (v.jeonseTrades || []).filter(function (m) { return m.month >= ratioFrom && m.month <= asOfMonth; })
      .reduce(function (acc, m) {
        if (Array.isArray(m.depositsMan)) (m.depositsMan || []).forEach(function (d) { acc.push(d); });
        else if (m.medianDepositMan != null) acc.push(m.medianDepositMan);
        return acc;
      }, []);
    var jeonseActual = jeonseRatioActual({
      salePrices: sale12,
      jeonseDeposits: jeonse12,
      period: { fromMonth: ratioFrom, toMonth: asOfMonth }
    });
    var highLow = newHighLowShare({ monthly: v.monthlyTrades, minSample: 3 });
    var recentMan = v.recentTrade ? toNum(v.recentTrade.priceMan) : null;
    var peakMan = v.peakTrade ? toNum(v.peakTrade.priceMan) : null;
    var askMan = v.listings.minAskMan;
    var askGapPct = (askMan != null && recentMan != null && recentMan > 0) ? round(((askMan - recentMan) / recentMan) * 100, 1) : null;
    var fromPeakPct = changeFromPeak(recentMan, peakMan);
    var regionInputs = buildRegionInputs(data, complex.region);
    var marketInputs = buildMarketInputs(data);
    var age = (o.asOfYear || 2026) - (toNum(complex.approvedYear) || o.asOfYear || 2026);
    // 표본 3건 미만(표본 부족)인 실거래 기반 비율은 화면에 표시하되 점수 산정에서는 제외한다.
    var turnoverUsable = turnover.status === STATUS.OK;
    var inputs = {
      askGapPct: askGapPct,
      fromPeakPct: fromPeakPct,
      turnoverRatePct: turnoverUsable ? turnover.rateHouseholdsPct : null,
      avg3mTrades: turnoverUsable ? turn3(avg3.avg) : null,
      volumeRecoveryPct: recovery.pct,
      askJeonseRatioPct: jeonseAsk.ratioPct,
      actualJeonseRatioPct: jeonseActual.usableForScore ? jeonseActual.ratioPct : null,
      regionSupplyBurdenPct: regionInputs.supplyBurdenPct,
      regionUnsoldChangePct: regionInputs.unsoldChangePct,
      districtVolumeRecoveryPct: regionInputs.volumeRecoveryPct,
      districtPriceMoMPct: regionInputs.priceMoMPct,
      netMigration12m: regionInputs.netMigration12m,
      households: complex.households,
      buildingAgeYears: age >= 0 ? age : null,
      transitMinutes: v.locationAttributes ? toNum(v.locationAttributes.transitMinutes) : null,
      schoolIndex: v.locationAttributes ? toNum(v.locationAttributes.schoolIndex) : null,
      mortgageRatePct: marketInputs.mortgageRatePct,
      baseRatePct: marketInputs.baseRatePct,
      pir: marketInputs.pir
    };
    var bt = backtestReturns(v.monthlyTrades, {});
    var momentum = priceMomentum(v.monthlyTrades, { months: 3 });
    var sig = signalBacktest(v.monthlyTrades, {});
    var rel = volumePriceRelation(v.monthlyTrades, { lag: 3 });
    var pricing = pyeongPrice(askMan != null ? askMan : recentMan, v.exclusiveM2);
    var listingSharePct = (v.householdsOfType && v.listings.dealCount != null)
      ? round((v.listings.dealCount / v.householdsOfType) * 100, 1) : null;

    // 2026년 상반기(1~6월) 평균 기준 비교 — 체크박스로 켜고 끄는 값. 모두 위에서 계산한 값끼리만 비교한다.
    var h1 = h1Baseline(v.monthlyTrades, { households: complex.households, householdsOfType: v.householdsOfType });
    var turn3mType = (avg3.avg != null && v.householdsOfType > 0) ? round((avg3.avg / v.householdsOfType) * 100, 2) : null;
    var turn3mComplex = (avg3.avg != null && complex.households > 0) ? round((avg3.avg / complex.households) * 100, 2) : null;
    var gapVsH1 = function (ask) {
      return (ask != null && ask > 0 && h1.avgPriceMan != null) ? round(((ask - h1.avgPriceMan) / h1.avgPriceMan) * 100, 1) : null;
    };
    var h1Compare = {
      avgPriceMan: h1.avgPriceMan,
      medianAskMan: v.listings.medianAskMan != null ? v.listings.medianAskMan : null,
      minAskMan: v.listings.minAskMan != null ? v.listings.minAskMan : null,
      medianAskVsH1Pct: gapVsH1(v.listings.medianAskMan),
      minAskVsH1Pct: gapVsH1(v.listings.minAskMan),
      deals3mMonthly: avg3.avg == null ? null : round(avg3.avg, 2),
      dealsDeltaMan: (avg3.avg != null && h1.monthlyDeals != null) ? round(avg3.avg - h1.monthlyDeals, 2) : null,
      dealsDeltaPct: (avg3.avg != null && h1.monthlyDeals != null && h1.monthlyDeals > 0)
        ? round(((avg3.avg - h1.monthlyDeals) / h1.monthlyDeals) * 100, 1) : null,
      turnover3mTypePct: turn3mType,
      turnover3mComplexPct: turn3mComplex,
      turnoverDeltaTypeP: (turn3mType != null && h1.turnoverMonthlyTypePct != null)
        ? round(turn3mType - h1.turnoverMonthlyTypePct, 2) : null,
      turnoverDeltaComplexP: (turn3mComplex != null && h1.turnoverMonthlyComplexPct != null)
        ? round(turn3mComplex - h1.turnoverMonthlyComplexPct, 2) : null,
      listingsNow: v.listings.dealCount != null ? v.listings.dealCount : null,
      sellThroughMonthsAtH1: (h1.monthlyDeals != null && h1.monthlyDeals > 0 && v.listings.dealCount != null)
        ? round(v.listings.dealCount / h1.monthlyDeals, 1) : null,
      sellThroughMonthsNow: (avg3.avg != null && avg3.avg > 0 && v.listings.dealCount != null)
        ? round(v.listings.dealCount / avg3.avg, 1) : null,
      note: '2026년 상반기 매물 수·호가는 시계열이 없어(2026-11-30 수집 시작) 비교하지 않는다. 호가 비교는 현재 호가와 26년 상반기 평균 실거래가 사이에서만 한다.'
    };

    // 경쟁 단지(같은 권역 우선, 전용면적 ±3㎡) 평당가·매물 수
    var competitorList = (data.complexes || []).filter(function (c2) { return String(c2.complexNo) !== String(complex.complexNo); })
      .map(function (c2) {
        var v2 = resolveView(c2, viewMode);
        var p2 = pyeongPrice(v2.listings.minAskMan != null ? v2.listings.minAskMan : (v2.recentTrade && v2.recentTrade.priceMan), v2.exclusiveM2);
        return { name: c2.name, region: c2.region, pyeongPriceMan: p2, listingCount: v2.listings.dealCount, exclusiveM2: v2.exclusiveM2 };
      })
      .filter(function (x) { return x.pyeongPriceMan != null && (v.exclusiveM2 == null || x.exclusiveM2 == null || Math.abs(x.exclusiveM2 - v.exclusiveM2) <= 3); });
    var sameRegion = competitorList.filter(function (x) { return x.region === complex.region; });
    var peerGroup = sameRegion.length >= 2 ? sameRegion : competitorList;
    var listingCounts = (data.complexes || []).filter(function (c2) { return String(c2.complexNo) !== String(complex.complexNo); })
      .map(function (c2) { return toNum(resolveView(c2, viewMode).listings.dealCount); }).filter(function (x) { return x != null; });

    // 2021~ 원장이 있으면 적정가 분포(백분위)도 5년 기준으로 계산한다(3·6·12개월 창은 동일).
    var fairMonthly = tradeMonthlySeries(v.trades2021 || []);
    if (!fairMonthly.length) fairMonthly = v.monthlyTrades;
    var fair = calcFairPrice({
      monthly: fairMonthly, asOfMonth: asOfMonth,
      minAskMan: askMan, medianAskMan: v.listings.medianAskMan,
      recentTradeMan: recentMan, ownPyeongMan: pricing,
      competitors: peerGroup,
      rebLowMan: (v.valuation || {}).rebLowMan, rebHighMan: (v.valuation || {}).rebHighMan
    });

    var supply = (market.supply && market.supply.byRegion) ? (market.supply.byRegion[districtLabelOfRegion(complex.region)] || {}) : {};
    var jeonseMonthly = (v.jeonseTrades || []).map(function (m) {
      return { month: m.month, count: m.count || 0, pricesMan: m.depositsMan || (m.medianDepositMan != null ? [m.medianDepositMan] : []), medianPriceMan: m.medianDepositMan };
    });
    var supplyJeonse = analyzeSupplyAndJeonseRisk({
      supply: supply,
      unsold: (market.unsold && market.unsold.districts) ? (market.unsold.districts[districtLabelOfRegion(complex.region)] || {}) : {},
      population: (market.population && market.population.details) ? (market.population.details[districtLabelOfRegion(complex.region)] || {}) : {},
      jeonseMonthly: jeonseMonthly, saleMonthly: v.monthlyTrades, asOfMonth: asOfMonth
    });
    var liquidity = analyzeLiquidity({
      monthly: v.monthlyTrades, asOfMonth: asOfMonth,
      households: complex.households, householdsOfType: v.householdsOfType,
      listingCount: v.listings.dealCount, trades2021: v.trades2021,
      competitor: { medianListingCount: listingCounts.length >= 2 ? Math.round(median(listingCounts)) : null, count: listingCounts.length }
    });

    return {
      complexNo: String(complex.complexNo),
      raw: complex,
      canonicalId: complex.canonicalId || ('naver:' + complex.complexNo),
      name: complex.name, region: complex.region, households: complex.households,
      approvedYear: complex.approvedYear, view: v,
      askMan: askMan, recentMan: recentMan, peakMan: peakMan,
      askGapPct: askGapPct, fromPeakPct: fromPeakPct, pyeongPriceMan: pricing,
      avg3m: avg3.avg, avg3mWindow: avg3.window, trades2026: sum(series.map(function (m) { return m.count; })),
      turnover: turnover, listingToTrade: listingToTrade, listingSharePct: listingSharePct,
      listingSupply: listingSupplyRatio({ listingCount: v.listings.dealCount, householdsOfType: v.householdsOfType }),
      jeonseAsk: jeonseAsk, jeonseActual: jeonseActual, highLow: highLow,
      volumeRecovery: recovery, volumeYoY: volumeYoY(null, null),
      listingChange: listingChangeRate(v.listings.dealCount, null),
      backtest: bt, signals: sig, volumePriceRelation: rel, price3mPct: momentum.pct, priceMomentum: momentum,
      fairPrice: fair, supplyJeonse: supplyJeonse, liquidity: liquidity,
      h1: h1, h1Compare: h1Compare,
      historical2018_19: complex.historical2018_19 || null,
      histBadge: historicalBadge(complex),
      jeonse: {
        monthly: jeonseMonthly,
        summary: complex.jeonseSummary || (v.jeonseTrades ? { monthly: jeonseMonthly } : null),
        ratioActual: jeonseActual, ratioAsk: jeonseAsk
      },
      scores: {
        improved: scoreComplexImproved(inputs, { freshnessDays: o.freshnessDays || 0 }),
        spec: scoreComplexSpec(inputs, { freshnessDays: o.freshnessDays || 0 })
      },
      inputs: inputs, marketInputs: marketInputs, regionInputs: regionInputs,
      dataNotes: v.note, series: series,
      series5: tradeMonthlySeries(v.trades2021 || [])
    };
  }

  function turn3(v) { return v == null ? null : round(v, 2); }
  function pyeongPrice(priceMan, exclusiveM2) {
    var p = toNum(priceMan), a = toNum(exclusiveM2);
    if (p == null || a == null || a <= 0) return null;
    return Math.round((p / a) * 3.3058);
  }

  function freshnessDays(fetchedAt, now) {
    var t = Date.parse(fetchedAt);
    if (!Number.isFinite(t)) return 0;
    var n = now ? new Date(now).getTime() : Date.now();
    return Math.max(0, Math.floor((n - t) / 86400000));
  }

  /** 전체 단지 분석 + 시장 점수. UI 초기 렌더링용. */
  function analyzeAll(data, viewMode, options) {
    var o = options || {};
    var meta = data.meta || {};
    var days = o.freshnessDays != null ? o.freshnessDays : freshnessDays(meta.fetchedAt || data.updatedAt, o.now);
    var complexes = (data.complexes || []).map(function (c) { return analyzeComplex(data, c, viewMode, { freshnessDays: days, asOfMonth: o.asOfMonth }); });
    var marketInputs = buildMarketInputs(data);
    var market = scoreMarket(marketInputs, { freshnessDays: days });
    var improved = complexes.map(function (c) { return c.scores.improved.score; }).filter(function (s) { return s != null; });
    var avgImproved = improved.length ? round(mean(improved), 1) : null;

    // 5가지 질문: 단지별 + 전체 단지 요약
    var buyPriceDefault = o.buyPriceMan != null ? toNum(o.buyPriceMan) : 130000; // 13억 = 130,000만원
    var perComplex = {};
    var agg = { fair: [], turnover: [], jeonse: [], burden: [], gap: [], listing: [] };
    complexes.forEach(function (c) {
      var buy = c.askMan != null ? c.askMan : (c.recentMan != null ? c.recentMan : buyPriceDefault);
      var down = simulateDownside({
        buyPriceMan: buy, loanRatioPct: o.loanRatioPct != null ? o.loanRatioPct : 60,
        ratePct: o.ratePct != null ? o.ratePct : 5.11, holdingYears: o.holdingYears != null ? o.holdingYears : 2,
        repayment: o.repayment || 'equalPayment'
      });
      var aff = o.affordability || {};
      var risk = assessRiskAxes({
        buyPriceMan: buy,
        loanAmountMan: aff.loanAmountMan != null ? toNum(aff.loanAmountMan) : buy * (o.loanRatioPct != null ? o.loanRatioPct : 60) / 100,
        ratePct: aff.ratePct != null ? toNum(aff.ratePct) : (o.ratePct != null ? o.ratePct : 5.11),
        holdingYears: aff.holdingYears != null ? toNum(aff.holdingYears) : (o.holdingYears != null ? o.holdingYears : 2),
        repayment: aff.repayment || o.repayment || 'equalPayment',
        monthlyIncomeMan: aff.monthlyIncomeMan, monthlyLivingCostMan: aff.monthlyLivingCostMan,
        emergencyFundMan: aff.emergencyFundMan, jeonseDepositObligationMan: aff.jeonseDepositObligationMan,
        cashNeedWithin12mMan: aff.cashNeedWithin12mMan, taxOption: aff.taxOption
      });
      var q = evaluateFiveQuestions({ fairPrice: c.fairPrice, downside: down, supplyJeonse: c.supplyJeonse, liquidity: c.liquidity, askPriceMan: c.askMan, risk: risk });
      perComplex[c.complexNo] = { fiveQuestions: q, downside: down, risk: risk, buyPriceMan: buy };
      if (c.fairPrice.fairPriceMan != null) {
        agg.fair.push(c.fairPrice.fairPriceMan);
        if (c.askMan != null) agg.gap.push((c.askMan / c.fairPrice.fairPriceMan - 1) * 100);
      }
      if (c.liquidity.turnover.rateHouseholdsPct != null) agg.turnover.push(c.liquidity.turnover.rateHouseholdsPct);
      if (c.supplyJeonse.jeonse.change12mPct != null) agg.jeonse.push(c.supplyJeonse.jeonse.change12mPct);
      if (c.supplyJeonse.supply.burdenRatePct != null) agg.burden.push(c.supplyJeonse.supply.burdenRatePct);
    });

    var aggregateFairGap = agg.gap.length ? round(median(agg.gap), 1) : null;
    var medianFair = agg.fair.length ? Math.round(median(agg.fair)) : null;
    var aggregateAsk = (medianFair != null && aggregateFairGap != null) ? Math.round(medianFair * (1 + aggregateFairGap / 100)) : null;
    var aggregateDown = simulateDownside({
      buyPriceMan: buyPriceDefault, loanRatioPct: o.loanRatioPct != null ? o.loanRatioPct : 60,
      ratePct: o.ratePct != null ? o.ratePct : 5.11, holdingYears: o.holdingYears != null ? o.holdingYears : 2,
      repayment: o.repayment || 'equalPayment'
    });
    var affAgg = o.affordability || {};
    var aggregateRisk = assessRiskAxes({
      buyPriceMan: buyPriceDefault,
      loanAmountMan: affAgg.loanAmountMan != null ? toNum(affAgg.loanAmountMan) : buyPriceDefault * (o.loanRatioPct != null ? o.loanRatioPct : 60) / 100,
      ratePct: affAgg.ratePct != null ? toNum(affAgg.ratePct) : (o.ratePct != null ? o.ratePct : 5.11),
      holdingYears: affAgg.holdingYears != null ? toNum(affAgg.holdingYears) : (o.holdingYears != null ? o.holdingYears : 2),
      repayment: affAgg.repayment || o.repayment || 'equalPayment',
      monthlyIncomeMan: affAgg.monthlyIncomeMan, monthlyLivingCostMan: affAgg.monthlyLivingCostMan,
      emergencyFundMan: affAgg.emergencyFundMan, jeonseDepositObligationMan: affAgg.jeonseDepositObligationMan,
      cashNeedWithin12mMan: affAgg.cashNeedWithin12mMan, taxOption: affAgg.taxOption
    });
    var aggregateCtx = {
      risk: aggregateRisk,
      fairPrice: { fairPriceMan: medianFair, negotiationTargetMan: medianFair != null ? Math.round(medianFair * 0.97) : null, pricePercentilePct: null, gaps: { fairVsMinAskPct: aggregateFairGap } },
      askPriceMan: aggregateAsk,
      downside: aggregateDown,
      supplyJeonse: {
        supply: (function () {
          var list = complexes.map(function (c) { return c.supplyJeonse.supply; }).filter(function (s) { return s.burdenRatePct != null; });
          if (!list.length) return {};
          return {
            burdenRatePct: round(median(list.map(function (s) { return s.burdenRatePct; })), 2),
            unitsNext36m: Math.round(median(list.map(function (s) { return s.unitsNext36m || 0; }))),
            unitsNext12m: Math.round(median(list.map(function (s) { return s.unitsNext12m || 0; }))),
            note: (function () {
              var worst = complexes.map(function (c) { return { name: c.region, b: c.supplyJeonse.supply.burdenRatePct, u: c.supplyJeonse.supply.unitsNext36m }; })
                .filter(function (x) { return x.b != null; }).sort(function (a, b) { return b.b - a.b; })[0];
              return worst ? complexes.length + '개 단지 권역 중위 ' + round(median(list.map(function (s) { return s.burdenRatePct; })), 2) + '%, 최고 ' + worst.b + '%(' + worst.name + ' ' + (worst.u == null ? '' : worst.u.toLocaleString('ko-KR') + '세대') + ')' : null;
            })()
          };
        })(),
        unsold: DATA_UNSOLD(data),
        population: {},
        jeonse: {
          change12mPct: agg.jeonse.length ? round(median(agg.jeonse), 1) : null,
          m12: { medianMan: (function () {
            var v = complexes.map(function (c) { return c.supplyJeonse.jeonse.m12.medianMan; }).filter(function (x) { return x != null; });
            return v.length ? Math.round(median(v)) : null;
          })() },
          direction: complexes.length + '개 단지 중위 기준'
        }
      },
      liquidity: {
        count12m: complexes.length ? complexes.reduce(function (a, c) { return a + (c.liquidity.count12m || 0); }, 0) : null,
        count3m: complexes.length ? complexes.reduce(function (a, c) { return a + (c.liquidity.count3m || 0); }, 0) : null,
        monthsSinceLastTrade: (function () {
          var gaps = complexes.map(function (c) { return c.liquidity.monthsSinceLastTrade; }).filter(function (v) { return v != null; });
          return gaps.length ? Math.min.apply(null, gaps) : null;
        })(),
        turnover: { rateHouseholdsPct: (function () {
          var t = 0, h = 0;
          complexes.forEach(function (c) {
            t += (c.liquidity.count3m || 0);
            var d = c.turnover && c.turnover.denominator ? c.turnover.denominator.householdsOfType : null;
            if (d) h += d;
          });
          return h > 0 ? round((t / h) * 100, 2) : null;
        })() },
        turnoverRatePct: (function () {
          var t = 0, h = 0;
          complexes.forEach(function (c) {
            t += (c.liquidity.count3m || 0);
            var d = c.turnover && c.turnover.denominator ? c.turnover.denominator.householdsOfType : null;
            if (d) h += d;
          });
          return h > 0 ? round((t / h) * 100, 2) : null;
        })(),
        trade3m: complexes.reduce(function (a, c) { return a + (c.liquidity.count3m || 0); }, 0)
      }
    };
    var aggregateQuestions = evaluateFiveQuestions(aggregateCtx);

    return {
      meta: { calculationVersion: CALCULATION_VERSION, freshnessDays: days },
      viewMode: viewMode === 'type59' ? 'type59' : 'smallest',
      market: market, marketInputs: marketInputs,
      complexes: complexes,
      averageComplexScore: avgImproved,
      averageComplexReliability: complexes.length ? complexes[0].scores.improved.reliability : null,
      fiveQuestions: { aggregate: aggregateQuestions, byComplex: perComplex, buyPriceDefault: buyPriceDefault }
    };
  }

  function DATA_UNSOLD(data) {
    var u = (data.macro && data.macro.unsold) || {};
    var seoul = u.seoul || {};
    return { total: seoul.total, prev: seoul.prevTotal, change: seoul.changeMoM, afterCompletion: seoul.afterCompletion };
  }

  // ---------------------------------------------------------------- 데이터 상태
  function dataQuality(data) {
    var meta = (data && data.meta) || {};
    var complexes = (data && data.complexes) || [];
    var missingJeonse = complexes.filter(function (c) { return !(c.jeonseTrades && c.jeonseTrades.length); }).length;
    var missingLocation = complexes.filter(function (c) { return !c.locationAttributes; }).length;
    var monthlyOk = complexes.filter(function (c) {
      return (c.monthlyTrades || []).every(function (m) { return (m.count || 0) === (m.pricesMan || []).length; });
    }).length;
    var fields = [
      { key: 'jeonseTrades', label: '전세 실거래', missingCount: missingJeonse, total: complexes.length },
      { key: 'locationAttributes', label: '입지 속성', missingCount: missingLocation, total: complexes.length },
      { key: 'monthlyTrades', label: '월별 실거래 정합', missingCount: complexes.length - monthlyOk, total: complexes.length }
    ];
    var totalChecks = 0, missingTotal = 0;
    fields.forEach(function (f) { totalChecks += f.total; missingTotal += f.missingCount; });
    return {
      meta: meta,
      fields: fields,
      missingRatePct: totalChecks ? round((missingTotal / totalChecks) * 100, 1) : null,
      sources: meta.sources || [],
      runLog: meta.runLog || [],
      lastSuccessAt: meta.lastSuccessAt || meta.fetchedAt || null,
      calculationVersion: meta.calculationVersion || CALCULATION_VERSION,
      dataVersion: meta.dataVersion || null
    };
  }

  // ================================================================ 7. 5년 이력·층별·적정가 검증·국면 백테스트 (2021~2026)
  var REGIME = Object.freeze({
    UP: '상승장',
    DOWN: '하락장',
    HIKE: '금리 상승기',
    CLIFF: '거래 절벽기',
    MIXED: '혼조',
    NA: '판정 유보'
  });
  var REGIME_ORDER = [REGIME.UP, REGIME.DOWN, REGIME.HIKE, REGIME.CLIFF];
  var MIN_SAMPLE_REGIME = 5;   // 국면별 성과 판정 최소 표본
  var MIN_SAMPLE_STAT = 3;

  /** 거래 원장([{d,f,p}] 또는 [{date,floor,priceMan}]) → 월별 시계열(빈 달은 count 0으로 채움). */
  function tradeMonthlySeries(trades, opts) {
    var o = opts || {};
    var rows = (trades || []).map(function (t) {
      var date = String(t.d || t.date || '');
      var p = toNum(t.p != null ? t.p : t.priceMan);
      return { month: monthOf(date), priceMan: p, floor: t.f != null ? toNum(t.f) : toNum(t.floor), dong: t.g || t.dong || null };
    }).filter(function (t) { return t.month && t.priceMan != null && t.priceMan > 0; });
    if (!rows.length) return [];
    rows.sort(function (a, b) { return a.month < b.month ? -1 : a.month > b.month ? 1 : 0; });
    var bucket = {};
    rows.forEach(function (r) { (bucket[r.month] = bucket[r.month] || []).push(r.priceMan); });
    var months = Object.keys(bucket).sort();
    var from = o.fromMonth || months[0];
    var to = o.toMonth || months[months.length - 1];
    var out = [];
    var idx = monthIndex(from), endIdx = monthIndex(to);
    if (idx == null || endIdx == null) return [];
    for (; idx <= endIdx; idx++) {
      var m = monthFromIndex(idx);
      var prices = (bucket[m] || []).slice().sort(function (a, b) { return a - b; });
      out.push({
        month: m,
        count: prices.length,
        pricesMan: prices,
        medianMan: prices.length ? round(median(prices), 0) : null
      });
    }
    return out;
  }

  /**
   * 매물 호가를 가격대(기본 0.1억 = 1,000만원)로 묶어 개수를 센다. 거품 크기 = 매물 수.
   * 없는 매물을 만들지 않도록 입력 배열에 있는 값만 사용한다.
   */
  function askPriceBuckets(asks, opts) {
    var o = opts || {};
    var bucket = toNum(o.bucketMan) && toNum(o.bucketMan) > 0 ? toNum(o.bucketMan) : 1000;
    var list = (asks || []).map(toNum).filter(function (v) { return v != null && v > 0; });
    var map = {};
    list.forEach(function (p) {
      var k = Math.round(p / bucket) * bucket;
      map[k] = (map[k] || 0) + 1;
    });
    return Object.keys(map).map(Number).sort(function (a, b) { return a - b; })
      .map(function (price) { return { priceMan: price, count: map[price] }; });
  }

  /**
   * 특정 날짜('YYYY-MM-DD') 또는 월('YYYY-MM')의 기준금리(%) — 변경 이력에서 그 시점까지의 마지막 결정.
   * 같은 달에 결정이 있으면 날짜로 비교한다(예: 2023-01-03은 3.25%, 2023-01-30은 3.50%).
   */
  function baseRateAt(path, asOf) {
    var rows = (path || []).filter(function (r) { return r && isValidDealDate(String(r.date || '')); })
      .slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    var s = String(asOf || '');
    var isDay = /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (!isDay && !isMonthStr(s)) return null;
    var found = null;
    rows.forEach(function (r) {
      var d = String(r.date);
      if (isDay ? d <= s : d.slice(0, 7) <= s) found = r;
    });
    return found ? toNum(found.ratePct) : null;
  }

  /** 기간 안에 들어오는 매크로 이벤트만 고른다(월 단위 비교). */
  function macroEventsInRange(events, fromMonth, toMonth) {
    return (events || []).filter(function (e) {
      var m = e && isMonthStr(String(e.date || '').slice(0, 7)) ? String(e.date).slice(0, 7) : null;
      if (!m) return false;
      if (fromMonth && m < fromMonth) return false;
      if (toMonth && m > toMonth) return false;
      return true;
    }).map(function (e) {
      return {
        date: e.date, month: String(e.date).slice(0, 7), type: e.type || '기타',
        title: e.title || '', ratePct: toNum(e.ratePct), summary: e.summary || '',
        market: e.market || '', source: e.source || null
      };
    }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  /** 국면별 구간 정의(사이클 검증용). */
  var CYCLE_PHASES = [
    { key: 'peak2021', label: '2021 고점 형성기', from: '2021-01', to: '2021-12' },
    { key: 'decline2022', label: '2022~2023 하락기(금리 인상)', from: '2022-01', to: '2023-12' },
    { key: 'recover2024', label: '2024~2025 회복·혼조', from: '2024-01', to: '2025-12' },
    { key: 'now2026', label: '2026 현재', from: '2026-01', to: '2026-12' }
  ];

  /**
   * 5년 이력 통계: 고점 대비 하락률, 연도별, 사이클 국면, 3·6·12·24개월 수익률.
   * 확보된 실거래만 사용하며, 거래가 없는 구간은 null로 남긴다(추정 금지).
   */
  function historyStats(trades, opts) {
    var o = opts || {};
    var series = tradeMonthlySeries(trades, o);
    var withTrade = series.filter(function (m) { return m.count > 0; });
    if (!withTrade.length) {
      return { status: STATUS.MISSING, reason: '2021년 이후 실거래 없음', series: [], yearly: [], cycle: [], horizons: {} };
    }
    var last = withTrade[withTrade.length - 1];
    var first = withTrade[0];

    // 월 중위가 기준 고점(단일 거래 스파이크를 피하려고 월 중위가 사용) + 원장 최고가
    var peak = null, peakTrade = null;
    withTrade.forEach(function (m) {
      if (m.medianMan != null && (peak == null || m.medianMan > peak.priceMan)) peak = { priceMan: m.medianMan, month: m.month };
      m.pricesMan.forEach(function (p) { if (peakTrade == null || p > peakTrade.priceMan) peakTrade = { priceMan: p, month: m.month }; });
    });
    var last3 = []; for (var i = Math.max(0, withTrade.length - 3); i < withTrade.length; i++) last3.push(withTrade[i].medianMan);
    var currentMan = median(last3);
    var currentMonth = last.month;
    var drawdownFromPeakPct = pctChange(currentMan, peak ? peak.priceMan : null);
    var rebased = null;
    if (peak && peak.priceMan) rebased = round(((currentMan / peak.priceMan) - 1) * 100, 1);

    // 연도별
    var byYear = {};
    withTrade.forEach(function (m) {
      var y = m.month.slice(0, 4);
      byYear[y] = byYear[y] || { year: y, count: 0, prices: [], months: 0 };
      byYear[y].count += m.count;
      byYear[y].months += 1;
      m.pricesMan.forEach(function (p) { byYear[y].prices.push(p); });
    });
    var years = Object.keys(byYear).sort();
    var yearly = years.map(function (y, k) {
      var b = byYear[y];
      var med = b.prices.length ? round(median(b.prices), 0) : null;
      var prev = k > 0 ? (byYear[years[k - 1]].prices.length ? round(median(byYear[years[k - 1]].prices), 0) : null) : null;
      return { year: y, count: b.count, monthsWithTrade: b.months, medianMan: med, changePct: round(pctChange(med, prev), 2) };
    });

    // 사이클 국면
    var cycle = CYCLE_PHASES.map(function (ph, k) {
      var prices = [], months = 0;
      withTrade.forEach(function (m) {
        if (m.month >= ph.from && m.month <= ph.to) { months += 1; m.pricesMan.forEach(function (p) { prices.push(p); }); }
      });
      var med = prices.length ? round(median(prices), 0) : null;
      var prevPhase = k > 0 ? cyclePrevMedian(k) : null;
      function cyclePrevMedian(kk) {
        var prevPh = CYCLE_PHASES[kk - 1], pp = [];
        withTrade.forEach(function (m) {
          if (m.month >= prevPh.from && m.month <= prevPh.to) m.pricesMan.forEach(function (p) { pp.push(p); });
        });
        return pp.length ? round(median(pp), 0) : null;
      }
      return {
        key: ph.key, label: ph.label, from: ph.from, to: ph.to,
        count: prices.length, monthsWithTrade: months, medianMan: med,
        changeFromPrevPhasePct: round(pctChange(med, prevPhase), 2),
        changeFromPeakPct: round(pctChange(med, peak ? peak.priceMan : null), 2),
        status: prices.length === 0 ? STATUS.MISSING : (prices.length < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK)
      };
    });

    // 3·6·12·24개월 수익률(롤링) — 시작월 중위가 → N개월 뒤 중위가
    var horizons = {};
    [3, 6, 12, 24].forEach(function (h) {
      var vals = [], pairs = [];
      withTrade.forEach(function (m) {
        var target = addMonths(m.month, h);
        var end = withTrade.filter(function (x) { return x.month === target; })[0];
        if (!end || m.medianMan == null || end.medianMan == null) return;
        var p = pctChange(end.medianMan, m.medianMan);
        if (p == null) return;
        vals.push(p);
        pairs.push({ from: m.month, to: end.month, pct: round(p, 2) });
      });
      var n = vals.length;
      horizons[h] = {
        horizon: h, n: n,
        medianPct: n ? round(median(vals), 2) : null,
        meanPct: n ? round(mean(vals), 2) : null,
        hitRatePct: n ? round((vals.filter(function (v) { return v > 0; }).length / n) * 100, 1) : null,
        bestPct: n ? round(Math.max.apply(null, vals), 2) : null,
        worstPct: n ? round(Math.min.apply(null, vals), 2) : null,
        status: n === 0 ? STATUS.MISSING : (n < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK),
        statusLabel: n === 0 ? '산출 보류(해당 기간 거래 없음)' : (n < MIN_SAMPLE_STAT ? '표본 부족' : '산출'),
        samples: pairs
      };
    });

    return {
      status: withTrade.length >= MIN_SAMPLE_STAT ? STATUS.OK : STATUS.INSUFFICIENT,
      statusLabel: withTrade.length >= MIN_SAMPLE_STAT ? '산출' : '표본 부족',
      fromMonth: first.month, toMonth: last.month,
      monthsObserved: series.length, monthsWithTrade: withTrade.length,
      tradeCount: withTrade.reduce(function (s, m) { return s + m.count; }, 0),
      currentMedianMan: currentMan, currentMonth: currentMonth,
      peak: peak, peakTrade: peakTrade,
      drawdownFromPeakPct: round(drawdownFromPeakPct, 1),
      yearly: yearly, cycle: cycle, horizons: horizons, series: series,
      formula: '고점 대비 = 최근 3개월 중위가 ÷ 2021~2026 월 중위가 최고점 − 1 · 국면 = 구간 내 실거래 중위가 · N개월 수익률 = 시작월 중위가 → N개월 뒤 중위가(롤링, 거래비용 미반영)',
      note: '거래가 없는 달은 0건으로 두고 중위가를 만들지 않았다. 추정·보간 없음.'
    };
  }

  /**
   * 같은 단지·같은 평형의 층 구간별 거래 비교.
   * 저층 1~4층 / 중층 5~15층 / 고층 16층 이상. 향·동 데이터가 없어 보정하지 않는다.
   */
  function floorStats(trades, opts) {
    var o = opts || {};
    var rows = (trades || []).map(function (t) {
      return {
        date: String(t.d || t.date || ''),
        floor: t.f != null ? toNum(t.f) : toNum(t.floor),
        priceMan: toNum(t.p != null ? t.p : t.priceMan),
        dong: t.g || t.dong || null
      };
    }).filter(function (t) { return t.priceMan != null && t.priceMan > 0; });
    if (o.fromMonth) rows = rows.filter(function (t) { return monthOf(t.date) >= o.fromMonth; });
    var all = rows.map(function (t) { return t.priceMan; });
    var overall = { count: all.length, medianMan: all.length ? round(median(all), 0) : null };
    var defs = [
      { key: 'low', label: '저층(1~4층)', min: 1, max: 4 },
      { key: 'mid', label: '중층(5~15층)', min: 5, max: 15 },
      { key: 'high', label: '고층(16층~)', min: 16, max: Infinity }
    ];
    var buckets = defs.map(function (d) {
      var prices = rows.filter(function (t) { return t.floor != null && t.floor >= d.min && t.floor <= d.max; }).map(function (t) { return t.priceMan; });
      var med = prices.length ? round(median(prices), 0) : null;
      return {
        key: d.key, label: d.label, from: d.min, to: d.max === Infinity ? null : d.max,
        count: prices.length, medianMan: med,
        minMan: prices.length ? Math.min.apply(null, prices) : null,
        maxMan: prices.length ? Math.max.apply(null, prices) : null,
        diffVsOverallPct: round(pctChange(med, overall.medianMan), 1),
        status: prices.length === 0 ? STATUS.MISSING : (prices.length < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK)
      };
    });
    var unknown = rows.filter(function (t) { return t.floor == null; });
    var withFloor = rows.length - unknown.length;
    var dongRows = (trades || []).filter(function (t) { return t && (t.g || t.dong); }).length;
    return {
      overall: overall,
      buckets: buckets,
      unknownFloor: { count: unknown.length, medianMan: unknown.length ? round(median(unknown.map(function (t) { return t.priceMan; })), 0) : null },
      floorCoveragePct: rows.length ? round((withFloor / rows.length) * 100, 1) : null,
      dongCoveragePct: rows.length ? round((dongRows / rows.length) * 100, 1) : null,
      status: rows.length === 0 ? STATUS.MISSING : (rows.length < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK),
      note: '층은 핀.랜드 실거래 응답의 floor 값이다. 향·동 조건이 없어 층 차이만 비교하며, 저층·고층 프리미엄을 임의 보정하지 않는다.',
      limitation: '동(dong) 정보는 응답에 일부만 포함되어 있어(계약일 기준 최근 등기분 중심, 단지별 보유율은 위 통계 참조) 동별 중위가 비교는 하지 않았다. 향(방향)·조망·수리 상태는 수집 대상에 없어 어떤 보정도 적용하지 않았다.'
    };
  }

  /**
   * 적정가 산식 검증: 과거 시점(as-of)에서 3·6·12개월 중앙값만으로 적정가를 만들고,
   * 그 뒤 6개월 실제 중위가와 비교해 오차를 측정한다(사후 검증).
   */
  function fairPriceTrackRecord(monthly, opts) {
    var o = opts || {};
    var horizon = o.checkHorizonMonths == null ? 6 : o.checkHorizonMonths;
    var step = o.stepMonths == null ? 6 : o.stepMonths;
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    if (series.length < 18) return { status: STATUS.MISSING, n: 0, samples: [], note: '검증에 필요한 18개월 이상 이력이 없다.' };
    var lastMonth = series[series.length - 1].month;
    var samples = [];
    // 최소 12개월 이력이 쌓인 시점부터 6개월 간격으로 검증
    for (var i = 12; i + horizon < series.length; i += step) {
      var asOf = series[i].month;
      if (asOf < addMonths(series[0].month, 12)) continue;
      var target = addMonths(asOf, horizon);
      var window = series.filter(function (m) { return m.month > asOf && m.month <= target; });
      var prices = [];
      window.forEach(function (m) { (m.pricesMan || []).forEach(function (p) { prices.push(p); }); });
      if (!prices.length) continue;
      var fair = calcFairPrice({ monthly: monthly, asOfMonth: asOf });
      if (fair.fairPriceMan == null) continue;
      var realized = round(median(prices), 0);
      samples.push({
        asOfMonth: asOf, checkToMonth: target,
        fairPriceMan: fair.fairPriceMan, realizedMedianMan: realized,
        errorPct: round(((fair.fairPriceMan - realized) / realized) * 100, 2),
        tradeCount: prices.length
      });
    }
    var n = samples.length;
    if (!n) return { status: STATUS.MISSING, n: 0, samples: [], note: '검증 표본을 만들지 못했다(전방 6개월 거래 없음).' };
    var errs = samples.map(function (s) { return s.errorPct; });
    var abs = errs.map(Math.abs);
    return {
      status: n >= MIN_SAMPLE_STAT ? STATUS.OK : STATUS.INSUFFICIENT,
      statusLabel: n >= MIN_SAMPLE_STAT ? '산출' : '표본 부족',
      horizonMonths: horizon, n: n,
      maePct: round(mean(abs), 2),
      medianAbsErrorPct: round(median(abs), 2),
      biasPct: round(mean(errs), 2),
      within5Pct: round((abs.filter(function (v) { return v <= 5; }).length / n) * 100, 1),
      samples: samples,
      formula: '적정가(그 시점까지의 3·6·12개월 중위가 가중) vs 그 뒤 ' + horizon + '개월 실거래 중위가 오차율',
      note: '오차율 = (적정가 ÷ 실현 중위가 − 1) × 100. 양수면 적정다가 실제보다 높게(보수적 매수), 음수면 낮게 계산된 것이다.'
    };
  }

  /** 그 달의 국면 분류(as-of 원칙). */
  function regimeOfMonth(series, i, opts) {
    var o = opts || {};
    if (!series || i < 0 || i >= series.length) return REGIME.NA;
    var month = series[i].month;
    // 거래 절벽: 최근 3개월 합 < 직전 12개월(3개월 합 4개) 중위의 50% — 금리 상승기보다 먼저 본다(2022~23에도 나타난다).
    var recent3 = 0;
    for (var k = Math.max(0, i - 2); k <= i; k++) recent3 += series[k].count || 0;
    var base = [];
    for (var j = 3; j <= 12; j += 3) {
      var e = i - j;
      if (e < 2) { base = []; break; }
      var s = 0;
      for (var q = e - 2; q <= e; q++) s += series[q].count || 0;
      base.push(s);
    }
    var baseline = base.length ? median(base) : null;
    if (baseline != null && baseline > 0 && recent3 < baseline * 0.5) return REGIME.CLIFF;
    if (month >= '2022-01' && month <= '2023-12') return REGIME.HIKE;
    // 12개월 모멘텀
    if (i >= 12 && series[i].medianMan != null && series[i - 12].medianMan != null) {
      var mom = pctChange(series[i].medianMan, series[i - 12].medianMan);
      if (mom != null && mom > 2) return REGIME.UP;
      if (mom != null && mom < -2) return REGIME.DOWN;
      return REGIME.MIXED;
    }
    return REGIME.NA;
  }

  /**
   * 국면 분리 백테스트. 신호 두 가지를 따로 집계한다.
   *  - volume_price: 3개월 거래량이 직전 3개월보다 많고, 당월 중위가가 직전 3개월 평균 이하
   *  - undervalued : 당월 중위가가 직전 12개월 중위가의 97% 이하(적정가 대비 저평가)
   * 전방 수익률은 3·6·12·24개월, 거래비용(기본 4.3%: 취득 3.3 + 매입·매도 중개 각 0.5) 차감 순수익률도 함께 낸다.
   */
  function regimeBacktest(monthly, opts) {
    var o = opts || {};
    var costPct = o.costPct == null ? 4.3 : toNum(o.costPct);
    var base = signalBacktest(monthly, { horizons: o.horizons || [3, 6, 12, 24], costPct: costPct });
    var signals = base.signals || [];
    function summarize(sub, h) {
      var vals = sub.map(function (s) { return s.forward && s.forward[h] ? s.forward[h].netPct : null; })
        .filter(function (v) { return v != null; });
      var n = vals.length;
      var st = n === 0 ? STATUS.MISSING : (n < MIN_SAMPLE_REGIME ? STATUS.INSUFFICIENT : STATUS.OK);
      return {
        n: n,
        medianPct: n ? round(median(vals), 2) : null,
        medianNetPct: n ? round(median(vals), 2) : null,
        meanPct: n ? round(mean(vals), 2) : null,
        hitRatePct: n ? round((vals.filter(function (v) { return v > 0; }).length / n) * 100, 1) : null,
        status: st,
        statusLabel: n === 0 ? '데이터 부재 — 성과 판정 보류' : (n < MIN_SAMPLE_REGIME ? '표본 부족(' + n + '건) — 성과 판정 보류' : '산출')
      };
    }
    var byRegime = {};
    REGIME_ORDER.forEach(function (rg) {
      var sub = signals.filter(function (s) { return s.regime === rg; });
      var row = { regime: rg, count: sub.length, horizons: {} };
      [3, 6, 12, 24].forEach(function (h) { row.horizons[h] = summarize(sub, h); });
      row.statusLabel = sub.length === 0 ? '신호 없음 — 성과 판정 보류'
        : (sub.length < MIN_SAMPLE_REGIME ? '표본 부족(' + sub.length + '건) — 성과 판정 보류' : '산출');
      byRegime[rg] = row;
    });
    var byType = {};
    ['volume_price', 'undervalued'].forEach(function (tp) {
      var sub = signals.filter(function (s) { return (s.types || []).indexOf(tp) >= 0; });
      var row = { type: tp, count: sub.length, horizons: {} };
      [3, 6, 12, 24].forEach(function (h) { row.horizons[h] = summarize(sub, h); });
      byType[tp] = row;
    });
    return {
      signals: signals,
      signalCount: signals.length,
      byRegime: byRegime, byType: byType,
      costPct: costPct,
      rule: '국면: 2022-01~2023-12 금리 상승기 → 3개월 거래량이 직전 12개월 중위의 50% 미만이면 거래 절벽기 → 12개월 모멘텀 ±2%로 상승장·하락장, 그 외 혼조',
      note: signals.length < MIN_SAMPLE_REGIME ? '전체 신호 ' + signals.length + '건 — 국면별 적중률은 표본이 5건 이상인 경우만 판정한다.' : null,
      formula: '순수익률 = 전방 N개월 중위가 수익률 − 거래비용 ' + costPct + '%(취득세 3.3 + 매입·매도 중개 각 0.5)'
    };
  }

  // ================================================================ 8. 위험 4축 분리 판정 · 회전율 실측 분포
  /**
   * 분기(3개월) 회전율 실측 분포 — 2021~2026 실거래 원장에서 분기별 거래건수 ÷ 평형 세대수 × 100.
   * 거래가 0건인 분기도 포함한다(거래 절벽을 분포에 반영).
   */
  function quarterlyTurnoverStats(trades, opts) {
    var o = opts || {};
    var hh = toNum(o.householdsOfType);
    var series = tradeMonthlySeries(trades, {});
    if (!series.length) return { status: STATUS.MISSING, n: 0, values: [], note: '실거래 원장 없음' };
    if (hh == null || hh <= 0) return { status: STATUS.MISSING, n: 0, values: [], note: '평형 세대수 미확보' };
    var byQ = {};
    series.forEach(function (m) {
      var y = parseInt(m.month.slice(0, 4), 10), mo = parseInt(m.month.slice(5, 7), 10);
      var q = Math.floor((mo - 1) / 3);
      var key = y + 'Q' + (q + 1);
      byQ[key] = (byQ[key] || 0) + (m.count || 0);
    });
    var keys = Object.keys(byQ).sort();
    var values = keys.map(function (k) { return { quarter: k, count: byQ[k], ratePct: round((byQ[k] / hh) * 100, 3) }; });
    var rates = values.map(function (v) { return v.ratePct; });
    return {
      status: values.length >= 4 ? STATUS.OK : STATUS.INSUFFICIENT,
      statusLabel: values.length >= 4 ? '산출' : '데이터 부족(' + values.length + '분기)',
      n: values.length, values: values,
      p25: rates.length ? round(percentileOf(rates, 25), 3) : null,
      p50: rates.length ? round(percentileOf(rates, 50), 3) : null,
      p75: rates.length ? round(percentileOf(rates, 75), 3) : null,
      meanPct: rates.length ? round(mean(rates), 3) : null,
      householdsOfType: hh,
      note: '2021-01~2026-11 분기(3개월)별 거래건수 ÷ 평형 세대수 × 100의 실측 분포(거래 0건 분기 포함)'
    };
  }

  /** 배열의 백분위(선형 보간). */
  function percentileOf(values, p) {
    var a = (values || []).map(toNum).filter(function (v) { return v != null; }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    if (a.length === 1) return a[0];
    var idx = (a.length - 1) * (clamp(p, 0, 100) / 100);
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    return a[lo] + (a[hi] - a[lo]) * (idx - lo);
  }

  /**
   * 위험을 4개 축으로 분리한다.
   *  1) 현금흐름 안정성: 금리 +1/+2%p, 소득 -20%에서 월 상환액+생활비를 감당하는지 (소득·생활비 미입력이면 판정 보류)
   *  2) 강제 매도 위험: 비상자금·전세보증금 반환 의무·1~2년 내 현금 필요 (미입력 항목은 그대로 표시)
   *  3) 자기자본 하락 위험: -5~-30% 평가 시 평가액·대출잔액·자기자본·자기자본 손실률 (원금상환은 부채 감소로 반영)
   *  4) 장기 보유 가능성: 3·5·10년 누적 원금·이자·보유비용과 매도 후 손익
   * 가격 하락은 평가손실이며 현금 유출이나 강제 매도로 해석하지 않는다.
   */
  function assessRiskAxes(opts) {
    var o = opts || {};
    var buy = toNum(o.buyPriceMan);
    if (buy == null || buy <= 0) return { status: STATUS.MISSING, reason: '매수가 필요' };
    var loan = o.loanAmountMan != null ? toNum(o.loanAmountMan) : buy * 0.6;
    var rate = o.ratePct != null ? toNum(o.ratePct) : 5.11;
    var years = o.holdingYears != null ? toNum(o.holdingYears) : 2;
    var termMonths = Math.round((o.loanTermYears != null ? toNum(o.loanTermYears) : 30) * 12);
    var repayment = o.repayment || 'equalPayment';
    var acqPct = o.acquisitionTaxPct != null ? toNum(o.acquisitionTaxPct) : 3.3;
    var bbPct = o.brokerageBuyPct != null ? toNum(o.brokerageBuyPct) : 0.5;
    var bsPct = o.brokerageSellPct != null ? toNum(o.brokerageSellPct) : 0.5;
    var holdPct = o.holdingTaxPctPerYear != null ? toNum(o.holdingTaxPctPerYear) : 0.2;
    var maint = o.maintenanceManPerMonth != null ? toNum(o.maintenanceManPerMonth) : 20;
    var acquisition = buy * acqPct / 100, brokerageBuy = buy * bbPct / 100;
    var equityIn = buy - loan + acquisition + brokerageBuy;
    var sched = loanSchedule(loan, rate, termMonths, repayment);
    var monthly = sched ? sched.monthlyFirst : null;
    var n = Math.round(years * 12);
    var balanceNow = sched ? sched.balanceAt(n) : null;

    // 1) 현금흐름
    var income = toNum(o.monthlyIncomeMan), living = toNum(o.monthlyLivingCostMan);
    var missingCash = [];
    if (income == null) missingCash.push('월 소득');
    if (living == null) missingCash.push('월 생활비');
    var cfRows = [0, 1, 2].map(function (pp) {
      var s = loanSchedule(loan, rate + pp, termMonths, repayment);
      var pay = s ? s.monthlyFirst : null;
      var surplus = (income != null && living != null && pay != null) ? income - pay - living : null;
      var surplusDown = (income != null && living != null && pay != null) ? income * 0.8 - pay - living : null;
      return {
        addPp: pp, ratePct: round(rate + pp, 2),
        monthlyPaymentMan: pay == null ? null : Math.round(pay),
        surplusMan: surplus == null ? null : Math.round(surplus),
        surplusIncomeDown20Man: surplusDown == null ? null : Math.round(surplusDown)
      };
    });
    var cashflow = {
      key: 'cashflow', label: '현금흐름 안정성',
      status: missingCash.length ? STATUS.MISSING : STATUS.OK,
      statusLabel: missingCash.length ? missingCash.join('·') + ' 미입력 — 판정 보류' : '산출',
      monthlyPaymentMan: monthly == null ? null : Math.round(monthly),
      monthlyIncomeMan: income, monthlyLivingCostMan: living,
      rows: cfRows,
      missing: missingCash,
      level: missingCash.length ? 'unknown'
        : (cfRows.every(function (r) { return r.surplusIncomeDown20Man != null && r.surplusIncomeDown20Man >= 0; }) ? 'good'
          : (cfRows[0].surplusMan != null && cfRows[0].surplusMan >= 0 ? 'mid' : 'bad')),
      note: missingCash.length ? '소득·생활비를 임의로 추정하지 않는다. 입력하면 즉시 판정한다.' : null
    };

    // 2) 강제 매도 위험
    var emergency = toNum(o.emergencyFundMan);
    var jeonseObligation = toNum(o.jeonseDepositObligationMan);
    var cashNeed = toNum(o.cashNeedWithin12mMan);
    var missingForced = [];
    if (emergency == null) missingForced.push('비상자금');
    if (jeonseObligation == null) missingForced.push('전세보증금 반환 의무');
    if (cashNeed == null) missingForced.push('1~2년 내 현금 필요');
    var monthlyOut = (monthly != null && living != null) ? monthly + living : null;
    var coverageMonths = (emergency != null && monthlyOut && monthlyOut > 0) ? emergency / monthlyOut : null;
    var requiredCash = (jeonseObligation != null || cashNeed != null) ? (jeonseObligation || 0) + (cashNeed || 0) : null;
    var forcedSale = {
      key: 'forcedSale', label: '강제 매도 위험',
      status: missingForced.length ? STATUS.MISSING : STATUS.OK,
      statusLabel: missingForced.length ? missingForced.join('·') + ' 미입력 — 판정 보류' : '산출',
      emergencyFundMan: emergency, jeonseDepositObligationMan: jeonseObligation, cashNeedWithin12mMan: cashNeed,
      monthlyOutflowMan: monthlyOut == null ? null : Math.round(monthlyOut),
      coverageMonths: coverageMonths == null ? null : round(coverageMonths, 1),
      requiredCashMan: requiredCash == null ? null : Math.round(requiredCash),
      missing: missingForced,
      level: missingForced.length ? 'unknown'
        : ((coverageMonths != null && coverageMonths < 3) || (requiredCash != null && emergency != null && emergency < requiredCash) ? 'bad'
          : (coverageMonths != null && coverageMonths < 6 ? 'mid' : 'good')),
      note: missingForced.length ? '미입력 항목은 추정하지 않고 그대로 표시한다.' : null
    };

    // 3) 자기자본 하락 위험
    var equity0 = buy - loan;
    var equitySched = [3, 5, 10].map(function () { return null; });
    var eqRows = [-5, -10, -15, -20, -30].map(function (d) {
      var value = buy * (1 + d / 100);
      var bal = balanceNow == null ? null : balanceNow;
      var equity = bal == null ? null : value - bal;
      return {
        dropPct: d,
        valueMan: Math.round(value),
        loanBalanceMan: bal == null ? null : Math.round(bal),
        equityMan: equity == null ? null : Math.round(equity),
        equityLossPct: (equity == null || equity0 <= 0) ? null : round(((equity - equity0) / equity0) * 100, 1),
        principalRepaidMan: sched ? Math.round(loan - bal) : null
      };
    });
    var eq15 = eqRows.filter(function (r) { return r.dropPct === -15; })[0];
    var equityAxis = {
      key: 'equity', label: '자기자본 하락 위험',
      status: 'ok', statusLabel: '산출',
      equityBaseMan: Math.round(equity0), equityInclCostsMan: Math.round(equityIn),
      rows: eqRows,
      level: eq15 == null || eq15.equityLossPct == null ? 'unknown'
        : (eq15.equityLossPct >= -20 ? 'good' : eq15.equityLossPct >= -40 ? 'mid' : 'bad'),
      note: '가격 하락은 평가손실이다. 실제 현금이 나가거나 강제 매도되는 것이 아니며, 원금 상환액만큼 대출잔액이 줄어 자기자본이 늘어난다.'
    };

    // 4) 장기 보유 가능성
    var fin = simulateFinanceTax({
      buyPriceMan: buy, loanAmountMan: loan, ratePct: rate, holdingYearsList: [3, 5, 10],
      repayment: repayment, loanTermYears: termMonths / 12, exitPriceMan: buy,
      taxOption: o.taxOption || 'oneHome'
    });
    var holdRows = (fin.holding || []).map(function (h) {
      return {
        years: h.years, principalRepaidMan: h.principalRepaidMan, interestMan: h.interestPaidMan,
        holdingCostMan: h.holdingCostMan, sellingCostMan: h.sellingCostMan, transferTaxMan: h.transferTaxMan,
        loanBalanceMan: h.loanBalanceMan, cashAfterSaleMan: h.cashAfterSaleMan,
        netCashMan: h.netCashMan, equityIrrPct: h.equityIrrPct
      };
    });
    var annualOut = holdRows.length ? (holdRows[0].interestMan + holdRows[0].holdingCostMan) / holdRows[0].years : null;
    var burdenPct = (annualOut != null && income != null && income > 0) ? round((annualOut / (income * 12)) * 100, 1) : null;
    var longHold = {
      key: 'longHold', label: '장기 보유 가능성',
      status: holdRows.length ? STATUS.OK : STATUS.MISSING,
      statusLabel: !holdRows.length ? '데이터 부족' : (toNum(o.monthlyIncomeMan) == null ? '소득 미입력 — 매도 후 현금만 산출' : '산출'),
      rows: holdRows,
      annualOutflowMan: annualOut == null ? null : Math.round(annualOut),
      outflowToIncomePct: burdenPct,
      incomeMissing: income == null,
      level: !holdRows.length ? 'unknown'
        : (holdRows.every(function (r) { return r.cashAfterSaleMan != null && r.cashAfterSaleMan > 0; })
          ? (burdenPct == null ? 'unknown' : (burdenPct <= 25 ? 'good' : burdenPct <= 40 ? 'mid' : 'bad'))
          : 'bad'),
      note: income == null ? '소득 미입력 — 부담률은 판정하지 않는다(현금흐름·매도 후 손익만 표시).' : null
    };

    var axes = [cashflow, forcedSale, equityAxis, longHold];
    var flags = [];
    if (cashflow.level === 'mid' || cashflow.level === 'bad') flags.push('현금흐름 주의');
    if (forcedSale.level === 'bad' || forcedSale.level === 'mid') flags.push('강제 매도 위험');
    if (equityAxis.level === 'bad') flags.push('자기자본 손실 위험');
    if (longHold.level === 'bad') flags.push('장기 보유 부담');
    var known = axes.filter(function (a) { return a.level !== 'unknown'; });
    var allGood = known.length === 4 && known.every(function (a) { return a.level === 'good'; });
    if (!flags.length && allGood) flags.push('매수 가능');
    if (!flags.length) flags.push('입력 대기(일부 축 판정 보류)');
    var worst = axes.some(function (a) { return a.level === 'bad'; }) ? 'bad'
      : (axes.some(function (a) { return a.level === 'mid'; }) ? 'mid' : (known.length ? 'good' : 'unknown'));
    return {
      status: STATUS.OK,
      buyPriceMan: buy, loanAmountMan: Math.round(loan), ratePct: rate, holdingYears: years,
      axes: { cashflow: cashflow, forcedSale: forcedSale, equity: equityAxis, longHold: longHold },
      flags: flags, level: worst,
      missingInputs: cashflow.missing.concat(forcedSale.missing),
      summary: flags.join(' · '),
      formula: '현금흐름 = 소득 − (월 상환액 + 생활비), 금리 +1/+2%p·소득 −20% 동시 적용 · 강제매도 = 비상자금 ÷ 월 유출(개월) 및 반환·현금필요 충당 여부 · 자기자본 = 평가액 − 대출잔액, 손실률 = (자기자본 − 최초 자기자본) ÷ 최초 자기자본 · 장기보유 = 3·5·10년 누적 원금·이자·보유비용과 매도 후 현금',
      note: '입력하지 않은 소득·생활비·비상자금·전세보증금·현금필요는 추정하지 않고 판정 보류로 남긴다.'
    };
  }

  return {
    CALCULATION_VERSION: CALCULATION_VERSION,
    MIN_SAMPLE_DEFAULT: MIN_SAMPLE_DEFAULT,
    STATUS: STATUS,
    STATUS_LABEL: STATUS_LABEL,
    DEFAULT_COST_PARAMS: DEFAULT_COST_PARAMS,
    MARKET_MODEL: MARKET_MODEL,
    COMPLEX_IMPROVED_MODEL: COMPLEX_IMPROVED_MODEL,
    COMPLEX_SPEC_MODEL: COMPLEX_SPEC_MODEL,
    // 숫자
    toNum: toNum, sum: sum, mean: mean, median: median, clamp: clamp, round: round,
    pctChange: pctChange, pearson: pearson, piecewise: piecewise,
    // 월
    monthOf: monthOf, addMonths: addMonths, monthDiff: monthDiff, parseShortMonth: parseShortMonth, isMonthStr: isMonthStr,
    // 거래
    isCancelledTrade: isCancelledTrade, isValidDealDate: isValidDealDate, normalizeTrades: normalizeTrades, countTradesInWindow: countTradesInWindow,
    monthlySeries: monthlySeries, avgMonthlyVolume: avgMonthlyVolume, latestCompleteMonth: latestCompleteMonth,
    volumeRecovery: volumeRecovery,
    // 지표
    tradeTurnoverRate: tradeTurnoverRate, listingToTradeRatio: listingToTradeRatio,
    jeonseRatioActual: jeonseRatioActual, jeonseRatioAsk: jeonseRatioAsk,
    newHighLowShare: newHighLowShare, changeFromPeak: changeFromPeak,
    volumeYoY: volumeYoY, listingChangeRate: listingChangeRate,
    supplyBurdenRate: supplyBurdenRate, unsoldChange: unsoldChange, netMigration: netMigration,
    // 백테스트
    maxDrawdown: maxDrawdown, returnOverMonths: returnOverMonths, backtestReturns: backtestReturns,
    calcNetReturn: calcNetReturn, netReturnFromSeries: netReturnFromSeries, priceMomentum: priceMomentum,
    signalBacktest: signalBacktest, summarizeHorizon: summarizeHorizon,
    aggregateSignals: aggregateSignals, volumePriceRelation: volumePriceRelation,
    // 점수
    scoreModel: scoreModel, scoreMarket: scoreMarket, scoreComplexImproved: scoreComplexImproved,
    scoreComplexSpec: scoreComplexSpec, reliabilityOf: reliabilityOf,
    // 적정가·시뮬레이터·위험·환금성·5질문
    percentileRank: percentileRank, windowMedian: windowMedian, calcFairPrice: calcFairPrice,
    loanSchedule: loanSchedule, simulateDownside: simulateDownside,
    analyzeSupplyAndJeonseRisk: analyzeSupplyAndJeonseRisk, analyzeLiquidity: analyzeLiquidity,
    simulateFinanceTax: simulateFinanceTax, progressiveGainTaxMan: progressiveGainTaxMan,
    evaluateFiveQuestions: evaluateFiveQuestions,
    // 매핑
    districtKeyOfRegion: districtKeyOfRegion, districtLabelOfRegion: districtLabelOfRegion,
    resolveView: resolveView, buildMarketInputs: buildMarketInputs, buildRegionInputs: buildRegionInputs,
    analyzeComplex: analyzeComplex, analyzeAll: analyzeAll, dataQuality: dataQuality, freshnessDays: freshnessDays,
    // 5년 이력·층별·적정가 검증·국면 백테스트 (2021~)
    REGIME: REGIME, REGIME_ORDER: REGIME_ORDER, CYCLE_PHASES: CYCLE_PHASES,
    tradeMonthlySeries: tradeMonthlySeries, historyStats: historyStats, floorStats: floorStats,
    fairPriceTrackRecord: fairPriceTrackRecord, regimeOfMonth: regimeOfMonth, regimeBacktest: regimeBacktest,
    irrMonthlyPct: irrMonthlyPct, askPriceBuckets: askPriceBuckets, listingSupplyRatio: listingSupplyRatio,
    baseRateAt: baseRateAt, macroEventsInRange: macroEventsInRange,
    riskAxes: assessRiskAxes, quarterlyTurnoverStats: quarterlyTurnoverStats, percentileOf: percentileOf,
    // 2026년 상반기 평균 기준점 · 2027 8년만기 배지 (2026-12-03)
    h1Baseline: h1Baseline, historicalBadge: historicalBadge
  };
});
