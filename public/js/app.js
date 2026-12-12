// VINC Sales Partner Portal: small progressive enhancements. Every page works without this file.
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

  /* Theme toggle (same storage key as vinc-global.com) */
  $$('[data-theme-toggle]').forEach((b) => b.addEventListener('click', () => {
    const root = document.documentElement;
    const cur = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('vg:theme', next); } catch (e) { /* ignore */ }
  }));

  /* Public header menu */
  const menuBtn = $('[data-menu-toggle]');
  if (menuBtn) menuBtn.addEventListener('click', () => {
    const nav = $('#nav');
    const open = nav.classList.toggle('open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  const header = $('.site-header');
  if (header) addEventListener('scroll', () => header.classList.toggle('scrolled', scrollY > 8), { passive: true });

  /* App sidebar on small screens */
  const app = $('#app');
  $$('[data-nav-toggle]').forEach((b) => b.addEventListener('click', () => {
    const open = app.classList.toggle('nav-open');
    b.setAttribute('aria-expanded', String(open));
  }));
  $$('[data-nav-close]').forEach((s) => s.addEventListener('click', () => app.classList.remove('nav-open')));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && app) app.classList.remove('nav-open'); });

  /* Toasts */
  $$('[data-dismiss]').forEach((b) => b.addEventListener('click', () => b.closest('.toast').remove()));
  $$('[data-autohide]').forEach((t, i) => setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 7000 + i * 600));

  /* Confirm before dangerous actions */
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-confirm]');
    if (el && !confirm(el.getAttribute('data-confirm'))) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  /* Misc */
  $$('[data-back]').forEach((a) => a.addEventListener('click', (e) => { if (history.length > 1) { e.preventDefault(); history.back(); } }));
  $$('[data-print]').forEach((b) => b.addEventListener('click', () => print()));
  $$('[data-autosubmit]').forEach((s) => s.addEventListener('change', () => s.form.submit()));
  $$('[data-pwd-toggle]').forEach((b) => b.addEventListener('click', () => {
    const i = b.parentElement.querySelector('input');
    i.type = i.type === 'password' ? 'text' : 'password';
    b.setAttribute('aria-label', i.type === 'password' ? 'Show password' : 'Hide password');
  }));
  $$('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const src = $('[data-copy-src]');
    try { await navigator.clipboard.writeText(src.value); } catch (e) { src.select(); document.execCommand('copy'); }
    b.textContent = 'Copied!';
    setTimeout(() => { b.textContent = 'Copy'; }, 1800);
  }));

  /* Reveal on scroll (landing) */
  const reveals = $$('.reveal');
  if (reveals.length) {
    if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) reveals.forEach((r) => r.classList.add('in'));
    else {
      const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { rootMargin: '0px 0px -8% 0px' });
      reveals.forEach((r) => io.observe(r));
    }
  }

  /* Section illustrations: SVG motion starts when the art scrolls in and stops while it is off
     screen. With reduced motion each one holds a single, mostly-complete frame. */
  const arts = $$('.sec-art');
  if (arts.length) {
    const svgsOf = (el) => $$('svg.art', el).filter((s) => typeof s.pauseAnimations === 'function');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window);
    arts.forEach((a) => svgsOf(a).forEach((s) => { s.pauseAnimations(); if (still) s.setCurrentTime(5.6); }));
    if (!still) {
      const started = new WeakSet();
      const io2 = new IntersectionObserver((es) => es.forEach((en) => {
        const a = en.target;
        a.classList.toggle('off', !en.isIntersecting);
        svgsOf(a).forEach((s) => {
          if (!en.isIntersecting) { s.pauseAnimations(); return; }
          if (!started.has(s)) { started.add(s); s.setCurrentTime(0); }
          s.unpauseAnimations();
        });
      }), { rootMargin: '60px 0px' });
      arts.forEach((a) => io2.observe(a));
    }
  }

  /* 3D tilt: cards lean toward the pointer; the hero card follows the pointer across the hero */
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (finePointer) {
    const reset = (el, props) => props.forEach((p) => el.style.setProperty(p, ''));
    $$('[data-tilt]').forEach((el) => {
      el.addEventListener('pointermove', (e) => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height;
        el.classList.add('tilting');
        el.style.setProperty('--ty', `${(x - 0.5) * 10}deg`);
        el.style.setProperty('--tx', `${(0.5 - y) * 8}deg`);
        el.style.setProperty('--tz', '-4px');
        el.style.setProperty('--mx', `${x * 100}%`);
        el.style.setProperty('--my', `${y * 100}%`);
      });
      el.addEventListener('pointerleave', () => { el.classList.toggle('tilting', false); reset(el, ['--tx', '--ty', '--tz']); });
    });
    const tiltCard = $('[data-tilt-card]'); const heroEl = $('.hero');
    if (tiltCard && heroEl) {
      heroEl.addEventListener('pointermove', (e) => {
        const r = heroEl.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5; const y = (e.clientY - r.top) / r.height - 0.5;
        tiltCard.style.setProperty('--ry', `${-13 + x * 14}deg`);
        tiltCard.style.setProperty('--rx', `${5 - y * 10}deg`);
      });
      heroEl.addEventListener('pointerleave', () => reset(tiltCard, ['--ry', '--rx']));
    }
  }

  /* Earnings calculator (landing) */
  const calc = $('[data-calc]');
  if (calc) {
    const c = JSON.parse(calc.getAttribute('data-calc'));
    const val = (k) => { const i = $(`[data-in="${k}"]`, calc); return i ? Number(i.value) : 0; };
    const out = (k, v) => { const o = $(`[data-out="${k}"]`, calc); if (o) o.textContent = v; };
    const run = () => {
      const perWeek = val('visits'); const demos = val('demos'); const enrols = val('enrols'); const contract = val('contract');
      const monthVisits = Math.round(perWeek * 4.3);
      // A typical mix: a third of visits are first visits, the rest follow-ups, plus a few principal meetings.
      const first = Math.round(monthVisits / 3); const follow = monthVisits - first;
      const principal = Math.min(monthVisits, Math.round(monthVisits / 6));
      let pts = first * c.first + follow * c.follow + principal * (c.principal - c.follow) + demos * c.demo;
      const activeDays = Math.min(6, Math.ceil(perWeek / 2));
      if (activeDays >= c.weekDays) pts += 4 * c.week;
      if (monthVisits + demos >= c.tv) pts += c.tvb;
      pts += enrols * c.enrol + (contract * c.pct / 100) / (c.rate || 1);
      out('visits', perWeek); out('demos', demos); out('enrols', enrols); out('contract', inr(contract));
      out('points', Math.round(pts).toLocaleString('en-IN') + ' points');
      out('total', inr(pts * c.rate));
    };
    $$('input', calc).forEach((i) => i.addEventListener('input', run));
    run();
  }

  /* Find your city (landing): filter every territory by name, district or state */
  const finder = $('[data-city-finder]');
  if (finder) {
    const input = $('[data-city-search]', finder);
    const result = $('[data-city-result]', finder);
    const tiers = $$('[data-cf-tier]', finder);
    const items = $$('li[data-k]', finder);
    const key = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    items.forEach((li) => { li._k = ` ${key(li.getAttribute('data-k'))}`; });
    let t;
    const run = () => {
      const q = key(input.value);
      let n = 0;
      items.forEach((li) => {
        const on = !q || li._k.includes(` ${q}`) || (q.length > 3 && li._k.includes(q));
        li.toggleAttribute('data-cf-hide', !on);
        li.classList.toggle('hit', !!q && on);
        if (on) n++;
      });
      $$('[data-cf-state]', finder).forEach((s) => s.toggleAttribute('data-cf-hide', !!q && !$('li:not([data-cf-hide])', s)));
      tiers.forEach((d) => {
        const any = !!$('li:not([data-cf-hide])', d);
        d.toggleAttribute('data-cf-hide', !!q && !any);
        if (q) d.open = any; else if (d._auto) d.open = false;
        d._auto = !!q;
      });
      result.hidden = !q;
      result.textContent = !q ? '' : n ? `${n} match${n === 1 ? '' : 'es'}` : 'No match. You can still apply: pick "My district isn\'t listed" on the form.';
    };
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 120); });
  }

  /* Document vault search (partner) */
  const docSearch = $('[data-doc-search]');
  if (docSearch) {
    const cards = $$('[data-doc]');
    const groups = $$('[data-doc-group]');
    const empty = $('[data-doc-empty]');
    docSearch.addEventListener('input', () => {
      const q = docSearch.value.trim().toLowerCase();
      cards.forEach((c) => c.toggleAttribute('data-doc-hide', !!q && !c.getAttribute('data-doc').includes(q)));
      groups.forEach((g) => g.toggleAttribute('data-doc-hide', !$('[data-doc]:not([data-doc-hide])', g)));
      if (empty) empty.hidden = !q || cards.some((c) => !c.hasAttribute('data-doc-hide'));
    });
  }

  /* Chart tooltips: hover or keyboard focus on a bar shows its label and value */
  const tip = $('#tip');
  if (tip) {
    const show = (el, x, y) => {
      tip.querySelector('b').textContent = el.getAttribute('data-tip-v');
      tip.querySelector('span').textContent = el.getAttribute('data-tip-k');
      tip.hidden = false;
      const r = tip.getBoundingClientRect();
      tip.style.left = Math.min(innerWidth - r.width - 8, Math.max(8, x - r.width / 2)) + 'px';
      tip.style.top = Math.max(8, y - r.height - 12) + 'px';
    };
    $$('[data-tip-k]').forEach((el) => {
      el.addEventListener('pointermove', (e) => show(el, e.clientX, e.clientY));
      el.addEventListener('pointerleave', () => { tip.hidden = true; });
      el.addEventListener('focus', () => { const r = el.getBoundingClientRect(); show(el, r.left + r.width / 2, r.top); });
      el.addEventListener('blur', () => { tip.hidden = true; });
    });
  }

  /* Apply: the district list follows the chosen state */
  const stateSel = $('[data-state-select]');
  const statesData = $('#apply-states');
  if (stateSel && statesData) {
    const states = JSON.parse(statesData.textContent);
    const distSel = $('[data-district-select]');
    const other = $('[data-district-other]');
    const opt = (value, text, disabled) => { const o = new Option(text, value); o.disabled = !!disabled; return o; };
    const group = (label, opts) => { const g = document.createElement('optgroup'); g.label = label; g.append(...opts); return g; };
    const syncOther = () => {
      other.hidden = distSel.value !== 'other';
      if (!other.hidden && document.activeElement === distSel) other.querySelector('input').focus();
    };
    const fill = () => {
      const st = states.find((x) => x.name === stateSel.value);
      const keep = distSel.value;
      distSel.replaceChildren(opt('', st ? 'Choose your district' : 'Choose your state first'));
      if (st) {
        if (st.territories.length) distSel.append(group('VINC territories', st.territories.map((t) => opt(`t:${t.id}`, `${t.name} · ${t.taken ? 'all seats taken' : `${t.open} of ${t.seats} seat${t.seats === 1 ? '' : 's'} open`}`, t.taken))));
        if (st.others.length) distSel.append(group(st.territories.length ? 'Other districts' : 'Districts', st.others.map((n) => opt(`n:${n}`, n))));
      }
      distSel.append(opt('other', "My district isn't listed"));
      distSel.disabled = !st;
      const again = Array.from(distSel.options).find((o) => o.value === keep && !o.disabled);
      distSel.value = again ? keep : '';
      syncOther();
    };
    stateSel.addEventListener('change', fill);
    distSel.addEventListener('change', syncOther);
    fill();
  }

  /* Visit form: show new-school fields */
  const schoolSel = $('[data-school-select]');
  if (schoolSel) {
    const box = $('[data-new-school]');
    const sync = () => { box.hidden = schoolSel.value !== 'new'; };
    schoolSel.addEventListener('change', sync);
    sync();
  }

  /* Deal form: live points estimate */
  const dealForm = $('[data-deal-form]');
  if (dealForm) {
    const prod = $('[data-product]', dealForm); const amt = $('[data-amount]', dealForm); const qty = $('[data-qty]', dealForm); const est = $('[data-est]', dealForm);
    const mult = Number(est.dataset.mult) || 1; const rate = Number(est.dataset.rate) || 1;
    const run = () => {
      const o = prod.selectedOptions[0];
      const mode = o.dataset.mode; const v = Number(o.dataset.value);
      const amount = Number(String(amt.value).replace(/[^\d]/g, '')) || 0;
      const base = mode === 'percent' ? Math.round(amount * v / 100 / rate) : Math.round(v * (Number(qty.value) || 1));
      const pts = Math.round(base * mult);
      amt.closest('.field').style.opacity = mode === 'percent' ? 1 : 0.6;
      est.textContent = pts ? `About ${pts.toLocaleString('en-IN')} points once confirmed${mult > 1 ? ` (includes your ×${mult} level bonus)` : ''}.` : '';
    };
    [prod, amt, qty].forEach((el) => el.addEventListener('input', run));
    run();
  }

  /* Encash: show net after TDS */
  const enc = $('[data-encash]');
  if (enc) {
    const rate = Number(enc.dataset.rate); const tds = Number(enc.dataset.tds); const pts = $('[data-pts]', enc); const out = $('[data-encash-out]', enc);
    const run = () => { const g = (Number(pts.value) || 0) * rate; out.textContent = `Gross ${inr(g)} − TDS ${inr(g * tds / 100)} = ${inr(g - g * tds / 100)} to your bank`; };
    pts.addEventListener('input', run);
    run();
  }

  /* Module editor: show the fields that match the chosen type */
  const kind = $('[data-kind]');
  if (kind) {
    const sync = () => {
      const k = ($('input:checked', kind) || {}).value;
      $$('[data-kind-show]').forEach((el) => { el.hidden = !el.dataset.kindShow.split(' ').includes(k); });
    };
    kind.addEventListener('change', sync);
    sync();
  }

  /* Signature pad */
  const canvas = $('[data-sigpad]');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    const out = $('[data-sig-out]'); const hint = $('[data-sig-hint]');
    let drawing = false; let last = null; let inked = 0;
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; };
    canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); hint.hidden = true; });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      ctx.strokeStyle = '#1b130d'; ctx.lineWidth = 3.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      inked += Math.hypot(p.x - last.x, p.y - last.y); last = p;
    });
    const end = () => { if (drawing) { drawing = false; out.value = inked > 40 ? canvas.toDataURL('image/png') : ''; } };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    $('[data-sig-clear]').addEventListener('click', () => { ctx.clearRect(0, 0, canvas.width, canvas.height); out.value = ''; inked = 0; hint.hidden = false; });
    $('[data-sign-form]').addEventListener('submit', (e) => {
      if (!out.value) { e.preventDefault(); hint.hidden = false; hint.textContent = 'Please draw your signature here'; canvas.focus(); }
    });
  }
})();
