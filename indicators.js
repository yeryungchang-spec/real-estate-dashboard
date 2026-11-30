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
      if (price == null || price <= 0 || !/^\d{4}-\d{2}(-\d{2})?$/.test(date)) { invalid++; return; }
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
    var norm = Array.isArray(trades) && trades.length && trades[0].priceMan != null ? trades : normalizeTrades(trades).trades;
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
  function listingToTradeRatio(opts) {
    var o = opts || {};
    var avgTrades = toNum(o.avgMonthlyTrades);
    var listings = toNum(o.avgListingCount);
    var has = avgTrades != null && listings != null && listings > 0;
    return {
      ratioPct: has ? round((avgTrades / listings) * 100, 2) : null,
      avgMonthlyTrades: avgTrades,
      avgListingCount: listings,
      status: has ? STATUS.OK : STATUS.MISSING,
      statusLabel: has ? STATUS_LABEL.ok : STATUS_LABEL.missing,
      note: has ? null : '매물 수 또는 월평균 거래량 미확보',
      formula: '최근 월평균 거래량 / 매물 수 × 100'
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
  function signalBacktest(monthly, opts) {
    var o = opts || {};
    var horizons = o.horizons || [3, 6, 12];
    var series = monthlySeries(monthly).filter(function (m) { return !m.isPartial; });
    var signals = [];
    for (var i = 5; i < series.length; i++) {
      var cur = series[i], prev3 = series.slice(i - 5, i - 2), last3 = series.slice(i - 2, i + 1);
      if (prev3.length < 3 || last3.length < 3) continue;
      var volNow = sum(last3.map(function (m) { return m.count; }));
      var volPrev = sum(prev3.map(function (m) { return m.count; }));
      if (!(volNow > volPrev)) continue;
      var prevMedians = prev3.map(function (m) { return m.medianMan; }).filter(function (v) { return v != null; });
      var pm = mean(prevMedians);
      if (cur.medianMan == null || pm == null || cur.medianMan > pm) continue;
      var regimePrice = changeFromPeak(cur.medianMan, pm);
      signals.push({
        month: cur.month,
        priceMan: cur.medianMan,
        volumeNow: volNow, volumePrev: volPrev,
        regime: (regimePrice != null && regimePrice > 0) ? '상승장' : '하락장',
        forward: horizons.reduce(function (acc, h) {
          var target = addMonths(cur.month, h);
          var end = null;
          for (var k = 0; k < series.length; k++) {
            if (series[k].month === target) { end = series[k]; break; }
          }
          if (!end || end.medianMan == null) {
            acc[h] = {
              pct: null,
              status: h >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING,
              reason: '전방 ' + h + '개월(' + target + ') 실거래 없음'
            };
          } else {
            acc[h] = { pct: round(((end.medianMan - cur.medianMan) / cur.medianMan) * 100, 2), status: STATUS.OK, toMonth: end.month };
          }
          return acc;
        }, {})
      });
    }
    return { signals: signals, rule: '3개월 거래량 > 직전 3개월 AND 당월 중위가 ≤ 직전 3개월 평균', horizons: horizons };
  }

  function summarizeHorizon(signals, h) {
    var vals = signals.map(function (s) { return s.forward && s.forward[h] ? s.forward[h].pct : null; })
      .filter(function (v) { return v != null; });
    var n = vals.length;
    var status = n === 0 ? (h >= 12 ? STATUS.NO_HISTORY : STATUS.MISSING) : (n < MIN_SAMPLE_DEFAULT ? STATUS.INSUFFICIENT : STATUS.OK);
    return {
      horizon: h, n: n,
      avgPct: n ? round(mean(vals), 2) : null,
      medianPct: n ? round(median(vals), 2) : null,
      hitRatePct: n ? round((vals.filter(function (v) { return v > 0; }).length / n) * 100, 1) : null,
      status: status, statusLabel: STATUS_LABEL[status]
    };
  }

  function aggregateSignals(results) {
    var signals = [];
    (results || []).forEach(function (r) {
      (r.signals || []).forEach(function (s) { signals.push(s); });
    });
    var horizons = [3, 6, 12];
    var byHorizon = {};
    horizons.forEach(function (h) { byHorizon[h] = summarizeHorizon(signals, h); });
    var regimes = {};
    ['상승장', '하락장'].forEach(function (rg) {
      var sub = signals.filter(function (s) { return s.regime === rg; });
      var r = { count: sub.length };
      horizons.forEach(function (h) { r[h] = summarizeHorizon(sub, h); });
      regimes[rg] = r;
    });
    return {
      signalCount: signals.length,
      byHorizon: byHorizon,
      regimes: regimes,
      note: signals.length < MIN_SAMPLE_DEFAULT ? '표본 부족 — 신호 표본이 ' + signals.length + '건으로 적중률 해석은 산출 보류' : null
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
    if (/신길|보라매/.test(r)) return 'yeongdeungpo';
    if (/우장산|강서/.test(r)) return 'gangseo';
    if (/철산|광명/.test(r)) return 'gwangmyeong';
    return null;
  }
  function districtLabelOfRegion(region) {
    var k = districtKeyOfRegion(region);
    return k === 'yeongdeungpo' ? '영등포구' : k === 'gangseo' ? '강서구' : k === 'gwangmyeong' ? '광명시' : null;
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
    var listingToTrade = listingToTradeRatio({ avgMonthlyTrades: avg3.avg, avgListingCount: v.listings.dealCount });
    var jeonseAsk = jeonseRatioAsk({ saleAskMan: v.listings.minAskMan, jeonseAskMan: v.listings.minJeonseAskMan });
    var jeonseActual = jeonseRatioActual({
      salePrices: series.map(function (m) { return m.medianMan; }).filter(function (x) { return x != null; }),
      jeonseDeposits: (v.jeonseTrades || []).map(function (t) { return t.depositMan != null ? t.depositMan : t.priceMan; }),
      period: avg3.window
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
      jeonseAsk: jeonseAsk, jeonseActual: jeonseActual, highLow: highLow,
      volumeRecovery: recovery, volumeYoY: volumeYoY(null, null),
      listingChange: listingChangeRate(v.listings.dealCount, null),
      backtest: bt, signals: sig, volumePriceRelation: rel, price3mPct: momentum.pct, priceMomentum: momentum,
      scores: {
        improved: scoreComplexImproved(inputs, { freshnessDays: o.freshnessDays || 0 }),
        spec: scoreComplexSpec(inputs, { freshnessDays: o.freshnessDays || 0 })
      },
      inputs: inputs, marketInputs: marketInputs, regionInputs: regionInputs,
      dataNotes: v.note, series: series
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
    return {
      meta: { calculationVersion: CALCULATION_VERSION, freshnessDays: days },
      viewMode: viewMode === 'type59' ? 'type59' : 'smallest',
      market: market, marketInputs: marketInputs,
      complexes: complexes,
      averageComplexScore: avgImproved,
      averageComplexReliability: complexes.length ? complexes[0].scores.improved.reliability : null
    };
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
    isCancelledTrade: isCancelledTrade, normalizeTrades: normalizeTrades, countTradesInWindow: countTradesInWindow,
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
    // 매핑
    districtKeyOfRegion: districtKeyOfRegion, districtLabelOfRegion: districtLabelOfRegion,
    resolveView: resolveView, buildMarketInputs: buildMarketInputs, buildRegionInputs: buildRegionInputs,
    analyzeComplex: analyzeComplex, analyzeAll: analyzeAll, dataQuality: dataQuality, freshnessDays: freshnessDays
  };
});
