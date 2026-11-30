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
      return { month: monthOf(date), priceMan: p, floor: t.f != null ? toNum(t.f) : toNum(t.floor) };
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
      return { year: y, count: b.count, monthsWithTrade: b.months, medianMan: med, changePct: pctChange(med, prev) };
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
        changeFromPrevPhasePct: pctChange(med, prevPhase),
        changeFromPeakPct: pctChange(med, peak ? peak.priceMan : null),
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
      drawdownFromPeakPct: drawdownFromPeakPct,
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
        priceMan: toNum(t.p != null ? t.p : t.priceMan)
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
        diffVsOverallPct: pctChange(med, overall.medianMan),
        status: prices.length === 0 ? STATUS.MISSING : (prices.length < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK)
      };
    });
    var unknown = rows.filter(function (t) { return t.floor == null; });
    var withFloor = rows.length - unknown.length;
    var dongRows = (trades || []).filter(function (t) { return t && t.dong; }).length;
    return {
      overall: overall,
      buckets: buckets,
      unknownFloor: { count: unknown.length, medianMan: unknown.length ? round(median(unknown.map(function (t) { return t.priceMan; })), 0) : null },
      floorCoveragePct: rows.length ? round((withFloor / rows.length) * 100, 1) : null,
      dongCoveragePct: rows.length ? round((dongRows / rows.length) * 100, 1) : null,
      status: rows.length === 0 ? STATUS.MISSING : (rows.length < MIN_SAMPLE_STAT ? STATUS.INSUFFICIENT : STATUS.OK),
      note: '층은 핀.랜드 실거래 응답의 floor 값이다. 향·동 조건이 없어 층 차이만 비교하며, 저층·고층 프리미엄을 임의 보정하지 않는다.',
      limitation: '동(dong) 정보는 응답에 일부만 포함되어(계약일 기준 2023년 이후 등기분 중심) 동별 비교는 하지 않았다. 향(방향) 데이터는 수집 대상에 없다.'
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
    if (month >= '2022-01' && month <= '2023-12') return REGIME.HIKE;
    // 거래 절벽: 최근 3개월 합 < 직전 12개월(3개월 합 4개) 중위의 50%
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

