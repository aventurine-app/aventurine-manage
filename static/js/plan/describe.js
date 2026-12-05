'use strict';

// ─── describe.js ────────────────────────────────────────────────────────────
// Plan data into words. Part of the standard: every link can be read as one
// sentence ("Send 20% of income to Savings, every month") and every module as
// a one-line summary, and those words come from here so the canvas, the
// inspector and the warnings all say the same thing the same way.

(function () {
    const C = window.PlanCatalog;
    const P = window.PlanModel;

    const CATEGORY_NAME = Object.fromEntries(C.CATEGORIES.map((c) => [c.id, c.name]));
    const MONTH_NAMES = Array.from({ length: 12 }, (_, i) => I18N.monthLong(i));

    const presetOf = (node) => C.preset(node.type);
    const roleOf = (node) => presetOf(node).role;
    /** The colour a module wears: its role's, or 'group' (catalog.js, swatchOf). */
    const swatchOf = (node) => C.swatchOf(presetOf(node));

    /** What a link's basis is called, from the source's side. */
    function basisNoun(from, basis) {
        const p = presetOf(from);
        if (basis === 'balance') return I18N.t('balance');
        if (basis === 'proceeds') return I18N.t('loan proceeds');
        if (basis === 'charges') return I18N.t('credit limit');
        switch (p.role) {
            case 'source':  return I18N.t('income');
            case 'expense': return I18N.t('spending');
            case 'debt':    return I18N.t('overpayment');
            default:        return I18N.t('output');
        }
    }

    const INFLOW_PORT = { source: I18N.t('Pay'), expense: I18N.t('Spending'), modifier: I18N.t('Passes on'), debt: I18N.t('Overpayment') };
    const BASIS_PORT = { balance: I18N.t('Balance'), proceeds: I18N.t('Loan proceeds'), charges: I18N.t('Purchases') };

    /** What a link carries out of a module, as a label: 'Deposits', 'Purchases'. */
    function portLabel(node, basis) {
        return BASIS_PORT[basis] || INFLOW_PORT[roleOf(node)] || I18N.t('Output');
    }

    /** Short timing word for a canvas label. */
    function timingShort(link) {
        if (link.when === 'yearly') return I18N.t('/yr');
        if (link.when === 'once') return link.date ? ` · ${P.ymLabel(link.date)}` : ` ${I18N.t('once')}`;
        return I18N.t('/mo');
    }

    /** Timing as words for a sentence. */
    function timingWords(link) {
        if (link.when === 'yearly') return I18N.t('every year');
        if (link.when === 'once') return link.date ? I18N.t('once, in {month}', { month: P.ymLabel(link.date) }) : I18N.t('once');
        return I18N.t('every month');
    }

    function compact(v) {
        return Fmt.money(v, { compact: v >= 10000 });
    }

    /** Bases whose money is split the moment it arrives, so their links have
     *  no timing of their own. */
    const ON_ARRIVAL = new Set(['inflow', 'proceeds']);

    /** What an account keeps out of the reach of its shares and its rest
     *  (its Keep at least), or 0. Only a balance link is held back by it. */
    function kept(link, from) {
        return link.basis === 'balance' ? from.params.minBalance || 0 : 0;
    }

    /** The label on a link's pill: '20%', '$1,800/mo', 'Rest', 'Above $20K'. */
    function linkShort(link, from) {
        const onArrival = ON_ARRIVAL.has(link.basis);
        const percent = `${Fmt.number(link.value, 2)}%`;
        const timing = timingShort(link);
        const monthly = link.when !== 'yearly' && link.when !== 'once';
        switch (link.mode) {
            case 'percent': {
                if (onArrival) return percent;
                const share = link.basis === 'charges' ? I18N.t('{percent} of limit', { percent }) : I18N.t('{percent} of balance', { percent });
                return monthly ? share : `${share}${timing}`;
            }
            case 'fixed':
                return `${compact(link.value)}${timing}`;
            case 'cost':
                return I18N.t('Cost');
            default:
                if (link.basis === 'balance') {
                    const floor = kept(link, from);
                    const what = floor ? I18N.t('Above {amount}', { amount: compact(floor) }) : I18N.t('Everything');
                    return monthly ? I18N.t('{what} monthly', { what }) : `${what}${timing}`;
                }
                if (link.basis === 'charges') return I18N.t('Credit left');
                if (link.basis === 'proceeds') return I18N.t('Proceeds');
                return roleOf(from) === 'debt' ? I18N.t('Overpayment') : I18N.t('Rest');
        }
    }

    /** A link's rule in a word or two, shown beside its dollars on the
     *  canvas: '20%', 'Rest', 'Above $20K'. A fixed link's rule is its
     *  amount, so it has none. */
    function linkRule(link, from) {
        switch (link.mode) {
            case 'percent': return `${Fmt.number(link.value, 2)}%`;
            case 'rest': {
                const floor = kept(link, from);
                return floor ? I18N.t('Above {amount}', { amount: compact(floor) }) : I18N.t('Rest');
            }
            case 'cost':    return I18N.t('Cost');
            default:        return null;
        }
    }

    /** What a link's line says on the canvas: the dollars it moves, and the
     *  rule behind them when that is not a fixed amount ('$1,200/mo' and
     *  '20%'). `amount` is one month's flow, or with `perMonth` the plan's
     *  monthly average; over the whole plan a fixed link shows its own amount
     *  and timing instead ('$1,800/mo', '$5K/yr'). With `perYear`, `amount`
     *  is a year's (a link sent yearly, in a month): '$24K/yr'. With
     *  `measured`, a fixed link shows the `amount` it moved, not what it was
     *  set to: a payment to a debt stops when the debt is paid off and never
     *  exceeds what is owed. */
    function linkFigure(link, from, amount, perMonth, perYear = false, measured = false) {
        if (link.mode === 'fixed' && perMonth && !measured) return { amount: linkShort(link, from), rule: null };
        return { amount: `${compact(amount)}${perMonth ? I18N.t('/mo') : perYear ? I18N.t('/yr') : ''}`, rule: linkRule(link, from) };
    }

    // ── Two-way links ──────────────────────────────────────────────────────
    // A two-way link's way back is a rule out of the target's balance into the
    // source, so it is worded as a link of its own (backRule) where it can be.

    /** The way back as a link-shaped rule, for the wording above. */
    function backRule(link) {
        const b = link.back;
        return { mode: b.mode, value: b.value, basis: 'balance', when: b.when,
            date: b.date || null, start: null, end: null, growth: b.mode === 'fixed' ? b.growth : 0 };
    }

    /** The way back's rule in short, for its half of the pill: '$2,000/mo', '4%/yr'. */
    function backShort(link, to) {
        return linkShort(backRule(link), to);
    }

    /** The way back's dollars and rule on the canvas, as linkFigure. */
    function backFigure(link, to, amount, perMonth, perYear = false) {
        return linkFigure(backRule(link), to, amount, perMonth, perYear);
    }

    /** When a side of a link starts, as words, or '' when it starts now:
     *  'starting at age 65 (Nov 2061)', 'starting when Investment reaches
     *  $1M'. Sent once, it is sent then: 'at age 65 (Nov 2061)'. */
    function startWords(cond, once, plan) {
        return condWords(cond, once ? 'at' : 'start', plan);
    }

    /** When a side of a link stops, as words, or '' when it runs on:
     *  'stopping at retirement (age 65, Jan 2056)'. */
    function stopWords(cond, plan) {
        return condWords(cond, 'stop', plan);
    }

    /** A start or stop condition as words. `how` is 'start' ("starting at age
     *  65"), 'stop' ("stopping at age 65") or 'at' (a one-off: "at age 65");
     *  each is its own phrase, because languages put the verb differently. */
    function condWords(cond, how, plan) {
        if (!cond) return '';
        const b = (s) => `<b>${escapeHtml(s)}</b>`;
        const pick = (forms) => forms[how];
        if (cond.kind === 'age') {
            const ym = plan && P.startAgeMonth(plan, cond);
            const age = b(Fmt.number(cond.age, 1));
            const when = ym ? ` (${escapeHtml(P.ymLabel(ym))})` : '';
            return pick({
                start: I18N.t('starting at age {age}', { age }),
                stop: I18N.t('stopping at age {age}', { age }),
                at: I18N.t('at age {age}', { age }),
            }) + when;
        }
        if (cond.kind === 'retire') {
            const age = plan && plan.settings.retireAge;
            const ym = plan && P.startAgeMonth(plan, cond);
            const at = age == null ? ''
                : ` (${ym ? I18N.t('age {age}, {month}', { age: escapeHtml(Fmt.number(age, 1)), month: escapeHtml(P.ymLabel(ym)) })
                    : I18N.t('age {age}', { age: escapeHtml(Fmt.number(age, 1)) })})`;
            return pick({
                start: I18N.t('starting at <b>retirement</b>'),
                stop: I18N.t('stopping at <b>retirement</b>'),
                at: I18N.t('at <b>retirement</b>'),
            }) + at;
        }
        const acct = cond.account && plan && plan.nodes.find((n) => n.id === cond.account);
        const vars = { account: acct ? b(acct.name) : I18N.t('an account'), amount: b(Fmt.money(cond.amount)) };
        return pick({
            start: I18N.t('starting when {account} reaches {amount}', vars),
            stop: I18N.t('stopping when {account} reaches {amount}', vars),
            at: I18N.t('when {account} reaches {amount}', vars),
        });
    }

    /** Why a side of a link never starts (or never stops, `verb` 'stop'), for its warning. */
    function startProblem(cond, why, plan, verb = 'start') {
        const stops = verb === 'stop';
        if (why === 'no-retire-age') {
            return stops ? I18N.t('it stops at retirement, but the plan has no retirement age set (in the plan’s Timeline)')
                : I18N.t('it waits for retirement, but the plan has no retirement age set (in the plan’s Timeline)');
        }
        if (why === 'no-age') {
            const age = Fmt.number(cond.kind === 'retire' ? plan.settings.retireAge : cond.age, 1);
            return stops ? I18N.t('it stops at age {age}, but the plan has no age set (Your age, in the plan’s Timeline)', { age })
                : I18N.t('it waits for age {age}, but the plan has no age set (Your age, in the plan’s Timeline)', { age });
        }
        if (why === 'no-account') return stops ? I18N.t('no account is picked for its Stop') : I18N.t('no account is picked for its Start');
        const acct = plan.nodes.find((n) => n.id === cond.account);
        return I18N.t('{account} never reaches {amount}', { account: acct ? acct.name : I18N.t('its account'), amount: Fmt.money(cond.amount) });
    }

    /** The way back as a sentence, following the link's own: 'And send
     *  $2,000 back to Checking every month, growing 2.5% a year, starting at
     *  age 65 (Nov 2061).' */
    function backSentence(link, from, to, plan) {
        const b = (s) => `<b>${escapeHtml(s)}</b>`;
        const back = link.back;
        const floor = to.params.minBalance || 0;
        const what = back.mode === 'percent'
            ? I18N.t('{percent} of {name}’s balance', { percent: b(`${Fmt.number(back.value, 2)}%`), name: b(to.name) })
            : back.mode === 'rest'
                ? (floor ? I18N.t('everything in {name} above {amount}', { name: b(to.name), amount: b(Fmt.money(floor)) })
                    : I18N.t('everything in {name}', { name: b(to.name) }))
                : b(Fmt.money(back.value, { decimals: back.value % 1 ? 2 : 0 }));
        const parts = [I18N.t('And send {what} back to {name}', { what, name: b(from.name) }), timingWords(backRule(link))];
        if (back.mode === 'fixed' && back.growth) parts.push(I18N.t('growing {percent} a year', { percent: b(`${Fmt.number(back.growth, 2)}%`) }));
        const starts = startWords(back.startWhen, back.when === 'once', plan);
        if (starts) parts.push(starts);
        const stops = back.when === 'once' ? '' : stopWords(back.stopWhen, plan);
        if (stops) parts.push(stops);
        return `${parts.join(', ')}.`;
    }

    /** The full rule as HTML, numbers and names in <b>. Names are escaped. */
    function linkSentence(link, from, to) {
        const one = oneWaySentence(link, from, to);
        return link.back ? `${one} ${backSentence(link, from, to, PlanStore.state.plan)}` : one;
    }

    function oneWaySentence(link, from, to) {
        const b = (s) => `<b>${escapeHtml(s)}</b>`;
        const pretax = PlanStore.state.plan && P.isPretax(PlanStore.state.plan, link);
        const noun = pretax ? I18N.t('pay before tax') : basisNoun(from, link.basis);
        const target = b(to.name);
        const floor = kept(link, from);
        const floorAmount = floor ? b(Fmt.money(floor)) : '';
        let what;
        switch (link.mode) {
            case 'percent': {
                const percent = b(`${Fmt.number(link.value, 2)}%`);
                what = floor ? I18N.t('{percent} of the {noun} over {amount}', { percent, noun, amount: floorAmount })
                    : I18N.t('{percent} of the {noun}', { percent, noun });
                break;
            }
            case 'fixed':
                what = b(Fmt.money(link.value, { decimals: link.value % 1 ? 2 : 0 }));
                break;
            default:
                what = link.basis === 'balance'
                    ? (floor ? I18N.t('everything over {amount}', { amount: floorAmount }) : I18N.t('the whole balance'))
                    : link.basis === 'charges' ? I18N.t('the credit left') : I18N.t('the rest of the {noun}', { noun });
        }
        if (link.mode === 'cost') return costSentence(link, from, to);
        // A card's fixed purchase names what it buys; a share of its limit or
        // the credit left is charged to the card for that spending.
        const parts = [link.basis !== 'charges' ? I18N.t('Send {what} to {target}', { what, target })
            : link.mode === 'fixed' ? I18N.t('Charge {what} of {target} to {card}', { what, target, card: b(from.name) })
                : I18N.t('Charge {what} on {card} for {target}', { what, target, card: b(from.name) })];
        const onArrival = ON_ARRIVAL.has(link.basis) && !(link.basis === 'inflow' && link.mode === 'fixed');
        // A percent or rest already says "of the pay before tax".
        if (pretax && link.mode === 'fixed') parts.push(I18N.t('before tax'));
        // Any other share of a paycheck is withheld on its way out (engine.js).
        else if (!pretax && link.mode === 'percent' && link.basis === 'inflow' && roleOf(from) === 'source'
            && from.params.tax > 0) parts.push(I18N.t('less {percent} withholding', { percent: b(`${Fmt.number(from.params.tax, 2)}%`) }));
        if (!onArrival) parts.push(timingWords(link));
        if (link.mode === 'fixed' && link.growth) parts.push(I18N.t('growing {percent} a year', { percent: b(`${Fmt.number(link.growth, 2)}%`) }));
        parts.push(...spanWords(link));
        const starts = startWords(link.startWhen, link.when === 'once', PlanStore.state.plan);
        if (starts) parts.push(starts);
        const stops = link.when === 'once' ? '' : stopWords(link.stopWhen, PlanStore.state.plan);
        if (stops) parts.push(stops);
        return `${parts.join(', ')}.`;
    }

    /** A link paying an expense's own cost, as a sentence: the cost and its
     *  schedule are the expense's. */
    function costSentence(link, from, to) {
        const b = (s) => `<b>${escapeHtml(s)}</b>`;
        const v = to.params;
        const pay = link.basis === 'charges'
            ? I18N.t('Charge the cost of {name} to {card}', { name: b(to.name), card: b(from.name) }) : I18N.t('Pay the cost of {name}', { name: b(to.name) });
        if (v.cost == null) return `${pay}. ${I18N.t('{name} has no cost set yet.', { name: escapeHtml(to.name) })}`;
        const parts = [`${pay}: ${b(Fmt.money(v.cost, { decimals: v.cost % 1 ? 2 : 0 }))} ${scheduleWords(v)}`];
        if (v.growth && v.per !== 'once') parts.push(I18N.t('rising {percent} a year', { percent: b(`${Fmt.number(v.growth, 2)}%`) }));
        parts.push(...spanWords(link));
        const starts = startWords(link.startWhen, false, PlanStore.state.plan);
        if (starts) parts.push(starts);
        const stops = stopWords(link.stopWhen, PlanStore.state.plan);
        if (stops) parts.push(stops);
        return `${parts.join(', ')}.`;
    }

    /** A link's own months, as words: 'from Jan 2027 to Dec 2030', 'starting
     *  Jan 2027', 'until Dec 2030', or none. */
    function spanWords(link) {
        if (link.start && link.end) return [I18N.t('from {start} to {end}', { start: P.ymLabel(link.start), end: P.ymLabel(link.end) })];
        if (link.start) return [I18N.t('starting {month}', { month: P.ymLabel(link.start) })];
        if (link.end) return [I18N.t('until {month}', { month: P.ymLabel(link.end) })];
        return [];
    }

    /** How often a module's amount falls due, as words: 'a month', 'every March'. */
    function scheduleWords(v) {
        switch (v.per) {
            case 'week':   return I18N.t('a week');
            case 'biweek': return I18N.t('every 2 weeks');
            case 'year':   return v.payMonth ? I18N.t('every {month}', { month: MONTH_NAMES[v.payMonth - 1] }) : I18N.t('a year');
            case 'once':   return v.start ? I18N.t('once, in {month}', { month: P.ymLabel(v.start) }) : I18N.t('once');
            default:       return I18N.t('a month');
        }
    }

    const PER_WORD = { week: I18N.t('/wk'), biweek: ` ${I18N.t('every 2 weeks')}`, month: I18N.t('/mo'), year: I18N.t('/yr') };

    /** A scheduled amount in short: '$65K/yr', '$1,800/mo in March', 'Jun 2028'. */
    function scheduleShort(v, amount) {
        if (v.per === 'once') return `${compact(amount)} · ${v.start ? P.ymLabel(v.start) : I18N.t('once')}`;
        const lump = v.per === 'year' && v.payMonth ? ` ${I18N.t('in {month}', { month: P.MONTHS[v.payMonth - 1] })}` : '';
        return `${compact(amount)}${PER_WORD[v.per]}${lump}`;
    }

    /** A module's defining figure as a badge: '4% APY', '24% APR', '2% back'. */
    function nodeBadge(node) {
        const p = presetOf(node);
        const r = node.params.rate;
        switch (p.role) {
            case 'account': {
                // The rate's field label says which word fits; the catalog's
                // labels are in the app's language, so compare like with like.
                const label = C.fieldLabel(p, 'rate');
                const rate = Fmt.pct(r);
                const growth = !r ? '' : label === I18N.t('APY') ? I18N.t('{rate} APY', { rate })
                    : label === I18N.t('Interest') ? I18N.t('{rate} interest', { rate }) : I18N.t('{rate} return', { rate });
                const match = p.employerMatch && node.params.match ? I18N.t('{rate} match', { rate: Fmt.pct(node.params.match) }) : '';
                const keeps = node.params.minBalance ? I18N.t('keeps {amount}', { amount: compact(node.params.minBalance) }) : '';
                const badge = [growth, match, keeps].filter(Boolean).join(' · ');
                return badge.charAt(0).toUpperCase() + badge.slice(1);
            }
            case 'debt': {
                const apr = r ? I18N.t('{rate} APR', { rate: Fmt.pct(r) }) : '';
                const backTo = p.kind === 'card' && PlanStore.node(node.params.cashBackTo);
                const cash = Fmt.pct(node.params.cashBack);
                const back = !(p.kind === 'card' && node.params.cashBack) ? ''
                    : backTo ? I18N.t('{rate} back to {name}', { rate: cash, name: backTo.name }) : I18N.t('{rate} back', { rate: cash });
                const asset = p.kind !== 'card' && node.params.asset > 0 ? I18N.t('{amount} asset', { amount: compact(node.params.asset) }) : '';
                return [apr, back, asset].filter(Boolean).join(' · ');
            }
            default:
                return '';
        }
    }

    /** One line under a module's name: its key setting. */
    function nodeMeta(node) {
        const p = presetOf(node);
        if (p.role === 'source') {
            const v = node.params;
            if (v.per === 'once') return v.start ? P.ymLabel(v.start) : I18N.t('once');
            const until = v.stopBy === 'date' && v.end ? ` · ${I18N.t('until {month}', { month: P.ymLabel(v.end) })}`
                : v.stopBy === 'age' && v.endAge != null ? ` · ${I18N.t('until age {age}', { age: Fmt.number(v.endAge, 0) })}`
                : v.stopBy === 'retire' ? ` · ${I18N.t('until retirement')}` : '';
            return `${scheduleShort(v, v.amount)}${until}`;
        }
        if (p.role === 'expense') {
            const v = node.params;
            if (v.cost == null) return '';
            const inflation = v.growth && v.per !== 'once' ? ` · ${I18N.t('{rate} inflation', { rate: Fmt.pct(v.growth) })}` : '';
            return `${scheduleShort(v, v.cost)}${inflation}`;
        }
        return nodeBadge(node);
    }

    /** What a loan's asset (the home or car it is secured by) is called in
     *  charts and tables: "Mortgage asset". */
    function assetLabel(node) {
        return I18N.t('{name} asset', { name: node.name });
    }

    function monthLabel(plan, k) {
        return P.ymLabel(P.ymAdd(plan.settings.start, k));
    }

    const nameOf = (plan, id) => {
        const n = plan.nodes.find((x) => x.id === id);
        return n ? n.name : I18N.t('A module');
    };

    // How loud a warning is. A card's high utilization and an expense's cost
    // that its inflow does not cover are notices (not a problem yet) and money parked in
    // Unassigned is information; every other warning is a warning.
    const WARNING_LEVEL = { unassigned: 'info', utilization: 'notice', 'cost-uncovered': 'notice', 'stop-no-age': 'notice', 'stop-no-retire-age': 'notice', 'stopped-before': 'notice', 'no-start': 'notice', 'no-stop': 'notice' };

    /** 'warn', 'notice' or 'info', without writing the warning's sentence. */
    function warningLevel(w) {
        return WARNING_LEVEL[w.code] || 'warn';
    }

    /** A warning as a sentence, plus what to select when it is clicked. */
    function warning(w, plan) {
        return { level: warningLevel(w), ...warningBody(w, plan) };
    }

    function warningBody(w, plan) {
        const m = (k) => monthLabel(plan, k);
        const name = nameOf(plan, w.nodeId);
        const node = { kind: 'node', id: w.nodeId };
        switch (w.code) {
            case 'short': {
                const l = plan.links.find((x) => x.id === w.linkId);
                // The way back of a two-way link runs from its target to its source.
                const to = l ? nameOf(plan, w.back ? l.from : l.to) : I18N.t('its target');
                return {
                    select: { kind: 'link', id: w.linkId },
                    text: I18N.t('{name} to {to} falls {amount} short, starting {month}.', { name, to, amount: Fmt.money(w.amount, { compact: true }), month: m(w.month) }),
                };
            }
            case 'over-100':
                return {
                    select: node,
                    text: I18N.t('{name} sends {percent}% of its {noun}.', { name, percent: Fmt.number(w.amount, 2), noun: basisNoun(plan.nodes.find((n) => n.id === w.nodeId), w.basis) }),
                };
            case 'unassigned':
                return { select: node, text: I18N.t('{amount} from {name} has no link and lands in Unassigned.', { amount: Fmt.money(w.amount, { compact: true }), name }) };
            case 'overdrawn':
                return { select: node, text: I18N.t('{name} goes below zero in {month}.', { name, month: m(w.month) }) };
            case 'cost-uncovered':
                return { select: node, text: I18N.t('Inflow to {name} does not cover the cost.', { name }) };
            case 'below-minimum':
                return { select: node, text: I18N.t('{name} goes below the {amount} it keeps in {month}.', { name, amount: Fmt.money(w.amount, { compact: true }), month: m(w.month) }) };
            case 'cap':
                return { select: node, text: I18N.t('{name} reaches its yearly limit in {month}; {amount} lands in Unassigned.', { name, month: m(w.month), amount: Fmt.money(w.amount, { compact: true }) }) };
            case 'no-limit':
                return { select: node, text: I18N.t('{name} charges a share of its limit or the credit left, but has no credit limit set.', { name }) };
            case 'utilization':
                return { select: node, text: I18N.t('{name} uses up to {percent}% of its limit. Reducing usage below 30% turns this off.', { name, percent: Fmt.number(w.amount, 0) }) };
            case 'debt-growing':
                return { select: node, text: I18N.t('{name} grows by {amount}: interest is more than the payments.', { name, amount: Fmt.money(w.amount, { compact: true }) }) };
            case 'loop':
                return {
                    select: { kind: 'node', id: w.nodeIds[0] },
                    text: I18N.t('Money circles between {names}.', { names: w.nodeIds.map((id) => nameOf(plan, id)).join(', ') }),
                };
            case 'no-start': {
                const l = plan.links.find((x) => x.id === w.linkId);
                const side = l && (w.back ? l.back : l);
                if (!side || !side.startWhen) return { select: null, text: I18N.t('A flow never starts.') };
                const [a, z] = w.back ? [l.to, l.from] : [l.from, l.to];
                return {
                    select: { kind: 'link', id: w.linkId },
                    text: I18N.t('{from} to {to} never starts: {why}.', { from: nameOf(plan, a), to: nameOf(plan, z), why: startProblem(side.startWhen, w.why, plan) }),
                };
            }
            case 'no-stop': {
                const l = plan.links.find((x) => x.id === w.linkId);
                const side = l && (w.back ? l.back : l);
                if (!side || !side.stopWhen) return { select: null, text: I18N.t('A flow never stops.') };
                const [a, z] = w.back ? [l.to, l.from] : [l.from, l.to];
                return {
                    select: { kind: 'link', id: w.linkId },
                    text: I18N.t('{from} to {to} never stops: {why}.', { from: nameOf(plan, a), to: nameOf(plan, z), why: startProblem(side.stopWhen, w.why, plan, 'stop') }),
                };
            }
            case 'stop-no-age':
                return { select: node, text: I18N.t('{name} stops at an age, but the plan has no age set. Set Your age in the plan’s Timeline.', { name }) };
            case 'stop-no-retire-age':
                return { select: node, text: I18N.t('{name} stops at retirement, but the plan has no retirement age set. Set it in the plan’s Timeline.', { name }) };
            case 'stopped-before':
                return { select: node, text: I18N.t('{name} stops before the plan starts, so it pays nothing.', { name }) };
            case 'runaway':
                return { select: null, text: I18N.t('A loop passes all of its money around; some was parked in Unassigned.') };
            default:
                return { select: null, text: w.code };
        }
    }

    /** A debt's payoff as a sentence, plus the debt to select. Paid off
     *  during month m, as the plan's issues are dated. */
    function payoff(ms, plan) {
        return { level: 'done', select: { kind: 'node', id: ms.nodeId }, text: I18N.t('{name} is paid off in {month}.', { name: nameOf(plan, ms.nodeId), month: monthLabel(plan, ms.month) }) };
    }

    /** An income's stop as a sentence, plus the income to select. */
    function incomeStop(ms, plan) {
        return { level: 'info', select: { kind: 'node', id: ms.nodeId }, text: I18N.t('{name} stops after {month}.', { name: nameOf(plan, ms.nodeId), month: monthLabel(plan, ms.month) }) };
    }

    // ── Goals ──────────────────────────────────────────────────────────────
    // A goal reads as one sentence: its measure, its comparison, its target
    // and its deadline ("Net worth is at least 25 × yearly expenses by age
    // 65"). Each part's words are here, so the goal builder and anything that
    // names a goal say it the same way.

    // Each measure: its name at the head of a rule, its name after "of",
    // whether it is plural (so the rule says "are"), and its icon. In the
    // order the builder offers them.
    const GOAL_METRICS = {
        'net-worth': { label: I18N.t('Net worth'), of: I18N.t('net worth'), icon: 'chart-line-up' },
        'savings':   { label: I18N.t('Account balance'), of: I18N.t('account balance'), icon: 'bank' },
        'debt':      { label: I18N.t('Debt'), of: I18N.t('debt'), icon: 'credit-card' },
        'expenses':  { label: I18N.t('Yearly expenses'), of: I18N.t('yearly expenses'), plural: true, icon: 'shopping-cart' },
        'income':    { label: I18N.t('Yearly income'), of: I18N.t('yearly income'), icon: 'briefcase' },
    };
    // `words` is what the builder's picker shows; goalOp says it in a sentence,
    // agreeing with the measure.
    const GOAL_OPS = {
        gte: { words: I18N.t('at least'), icon: 'greater-than-or-equal' },
        lte: { words: I18N.t('at most'), icon: 'less-than-or-equal' },
    };
    // The names of the colours a goal's card can be (plan.js, GOAL_COLORS).
    const GOAL_COLORS = {
        lapis: I18N.t('Lapis'), tourmaline: I18N.t('Tourmaline'), 'tigers-eye': I18N.t('Tiger’s eye'), garnet: I18N.t('Garnet'),
        tanzanite: I18N.t('Tanzanite'), amber: I18N.t('Amber'), rhodolite: I18N.t('Rhodolite'), emerald: I18N.t('Emerald'),
    };

    /** '7 months', '2 years', '1 year 3 months'. */
    function duration(months) {
        const y = Math.floor(months / 12);
        const m = months % 12;
        return [
            y ? I18N.tn(y, '{n} year', '{n} years', { n: y }) : '',
            m || !y ? I18N.tn(m, '{n} month', '{n} months', { n: m }) : '',
        ].filter(Boolean).join(' ');
    }

    /** A goal's comparison in words, agreeing with its measure: 'is at least', 'are at most'. */
    function goalOp(goal) {
        const plural = GOAL_METRICS[goal.metric].plural;
        if (goal.op === 'lte') return plural ? I18N.t('are at most') : I18N.t('is at most');
        return plural ? I18N.t('are at least') : I18N.t('is at least');
    }

    /** A goal's target in words: '$20,000', '25 × yearly expenses', '40% of yearly income'. */
    function goalTarget(goal) {
        if (goal.unit === 'amount') return Fmt.money(goal.value);
        const of = GOAL_METRICS[goal.of].of;
        return goal.unit === 'percent' ? I18N.t('{percent}% of {measure}', { percent: Fmt.number(goal.value, 2), measure: of })
            : I18N.t('{times} × {measure}', { times: Fmt.number(goal.value, 2), measure: of });
    }

    /** A goal's deadline in words: 'by Mar 2040', 'by age 65'. */
    function goalDue(goal) {
        if (goal.due === 'age') return I18N.t('by age {age}', { age: Fmt.number(goal.age, 1) });
        return I18N.t('by {month}', { month: P.ymLabel(goal.by) });
    }

    /** A goal's rule as a sentence: 'Net worth is at least 25 × yearly expenses by age 65.' */
    function goalSentence(goal) {
        return I18N.t('{measure} {comparison} {target} {due}.', { measure: GOAL_METRICS[goal.metric].label, comparison: goalOp(goal), target: goalTarget(goal), due: goalDue(goal) });
    }

    // Why a goal cannot be measured in a plan, as what to do about it.
    const BLOCKED = {
        'no-age': I18N.t('Set your age in the plan details to date it'),
        'no-income': I18N.t('Add income to measure'),
        'no-expenses': I18N.t('Add spending to measure'),
    };

    /** A goal's status: `text` in a few words, an optional `detail` beside its
     *  date, and its tone: 'positive' (met on time or early), 'warning' (met
     *  late), 'negative' (never met) or 'muted' (the plan cannot measure it).
     *  `ev` is one of PlanGoals.evaluate's results, from a run over the
     *  goal horizon. */
    function goalStatus(ev, plan) {
        if (ev.status === 'blocked') return { tone: 'muted', text: BLOCKED[ev.blocked] || I18N.t('Cannot be measured'), detail: null };
        if (ev.status === 'met') {
            if (ev.month === 0) return { tone: 'positive', text: I18N.t('Met already'), detail: null };
            const ahead = ev.byIdx != null && ev.byIdx >= 0 ? ev.byIdx - ev.month : null;
            return {
                tone: 'positive',
                text: I18N.t('Met {month}', { month: monthLabel(plan, ev.month) }),
                detail: ahead == null ? null : ahead === 0 ? I18N.t('Right on time') : I18N.t('{duration} early', { duration: duration(ahead) }),
            };
        }
        if (ev.status === 'late') {
            return { tone: 'warning', text: I18N.t('Met {month}', { month: monthLabel(plan, ev.month) }), detail: I18N.t('{duration} late', { duration: duration(ev.month - ev.byIdx) }) };
        }
        return { tone: 'negative', text: I18N.t('Never met'), detail: I18N.t('not within {duration}', { duration: duration(ev.months) }) };
    }

    window.Describe = {
        CATEGORY_NAME, roleOf, swatchOf, portLabel, linkShort, linkFigure, linkSentence, nodeMeta, monthLabel, assetLabel, backShort, backFigure, startWords, warning, warningLevel, payoff, incomeStop,
        GOAL_METRICS, GOAL_OPS, GOAL_COLORS, duration, goalOp, goalTarget, goalDue, goalSentence, goalStatus,
    };
}());
