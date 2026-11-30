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
      statusLabel: holdRows.length ? '산출' : '데이터 부족',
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

