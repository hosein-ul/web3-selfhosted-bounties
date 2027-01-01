/* open/doors — self-hosted Web3 bounty index */
(function () {
  'use strict';

  var D = window.__SITE_DATA__;
  if (!D) return;

  function $(sel, root) {
    return (root || document).querySelector(sel);
  }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (ch) {
      return ESC[ch];
    });
  }
  var nf = new Intl.NumberFormat('en-US');
  function fmtInt(n) {
    return nf.format(Number(n) || 0);
  }
  function trimZeros(s) {
    return s.replace(/\.0+$/, '');
  }
  function fmtUsd(n) {
    if (n == null || !isFinite(n) || n <= 0) return '—';
    if (n >= 1e9) return '$' + trimZeros((n / 1e9).toFixed(2)) + 'B';
    if (n >= 1e6) return '$' + trimZeros((n / 1e6).toFixed(1)) + 'M';
    if (n >= 1e3) return '$' + trimZeros((n / 1e3).toFixed(1)) + 'K';
    return '$' + Math.round(n);
  }
  function cleanText(s) {
    return String(s == null ? '' : s)
      .replace(/&#x27;|&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function safeUrl(u) {
    var s = String(u || '').trim();
    return /^(https?:\/\/|mailto:)/i.test(s) ? s : '';
  }
  function shortUrl(u) {
    try {
      var url = new URL(u);
      var s = url.hostname.replace(/^www\./, '') + url.pathname + url.search;
      if (s.length > 60) s = s.slice(0, 28) + '…' + s.slice(-26);
      return s;
    } catch (e) {
      return String(u).slice(0, 60);
    }
  }
  function setText(sel, text) {
    var el = $(sel);
    if (el) el.textContent = text;
  }

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var PAY_LABEL = {
    amounts: 'amounts',
    'bounty-page': 'bounty page',
    'security-txt': 'security.txt',
    'disclosure-page': 'disclosure',
    none: '—',
  };
  var METHOD_LABEL = { email: 'email', form: 'form', see_policy: 'policy page', url: 'web form' };

  /* ---------------- header stats ---------------- */

  function initChrome() {
    var s = D.stats || {};
    setText('#scanDate', String(D.generatedAt || '').slice(0, 10));
    setText('#statSecTxt', fmtInt(s.secTxt));
    setText('#statCandidates', fmtInt(s.candidates));
    setText('#statFresh', fmtInt(s.fresh120));
    var statEl = $('#statCandidates');
    if (statEl && statEl.nextElementSibling) {
      var small = statEl.nextElementSibling.querySelector('small');
      if (small) small.textContent = fmtInt(s.self) + ' self · ' + fmtInt(s.hybrid) + ' hybrid';
    }
    setText('#cntAll', fmtInt(s.candidates));
    setText('#cntSelf', fmtInt(s.self));
    setText('#cntHybrid', fmtInt(s.hybrid));
    setText('#cntAmounts', fmtInt(s.withAmounts));
    setText('#cntFresh', fmtInt(s.fresh120));
  }

  /* ---------------- specimen card ---------------- */

  function initSpecimen() {
    var el = $('#specimen');
    if (!el || !D.candidates || !D.candidates.length) return;
    var pick =
      D.candidates.find(function (c) {
        return c.d === 'kraken.com';
      }) ||
      D.candidates.find(function (c) {
        return c.sec && c.am && c.am.length && c.em && c.em.length && c.fr;
      }) ||
      D.candidates[0];

    var urlEl = $('#specimenUrl');
    var srcEl = $('#specimenSource');
    if (urlEl) {
      var secPath = pick.secUrl ? String(pick.secUrl).replace(/^https?:\/\//i, '').replace(/\/$/, '') : pick.d + '/.well-known/security.txt';
      urlEl.textContent = secPath;
    }
    if (srcEl) srcEl.textContent = pick.d;

    var contact = String((pick.secContacts && pick.secContacts[0]) || (pick.em && pick.em[0]) || '').replace(/^mailto:/i, '');
    var policy = String((pick.ev && pick.ev[0]) || pick.secUrl || pick.fu || '')
      .replace(/^https?:\/\//i, '')
      .replace(/\/$/, '');
    if (policy.length > 34) policy = policy.slice(0, 16) + '…' + policy.slice(-17);
    var reward = pick.fr ? 'up to ' + fmtUsd(pick.fr) : pick.am && pick.am.length ? 'amounts printed on page' : 'not published';
    var channel = pick.c === 'self' ? 'self-hosted, no platform' : 'direct + ' + ((pick.pl && pick.pl[0]) || 'platform');

    function line(k, v, cls) {
      var key = (k + ':').padEnd(10, ' ');
      return '<span class="k">' + esc(key) + '</span><span class="' + (cls || 'v') + '">' + esc(v) + '</span>';
    }
    el.innerHTML = [
      '<span class="c"># parsed from the live scan</span>',
      line('Contact', contact || '—'),
      line('Policy', policy || '—'),
      line('Reward', reward, 'reward'),
      line('Channel', channel),
    ].join('\n');
  }

  /* ---------------- domain field canvas ---------------- */

  function initField() {
    var cv = $('#field');
    if (!cv || !cv.getContext) return;
    var field = D.field || '';
    var N = field.length;
    if (!N) return;
    var ctx = cv.getContext('2d');
    var COLORS = { '0': 'rgba(14,23,18,0.12)', '1': '#1c5c45', '2': '#b7da2c' };
    var cols = 1;
    var rows = 1;
    var cell = 5;
    var gap = 2;
    var dpr = 1;
    var t0 = 0;

    function layout() {
      var w = cv.clientWidth || (cv.parentElement && cv.parentElement.clientWidth) || 900;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cell = w < 560 ? 3 : 5;
      gap = w < 560 ? 1.6 : 2;
      cols = Math.max(12, Math.floor((w + gap) / (cell + gap)));
      rows = Math.ceil(N / cols);
      var h = rows * (cell + gap) - gap;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function paint(progress) {
      var w = cv.width / dpr;
      var h = cv.height / dpr;
      ctx.clearRect(0, 0, w, h);
      var upto = progress >= 1 ? N : Math.floor(N * progress);
      for (var i = 0; i < N; i++) {
        var x = (i % cols) * (cell + gap);
        var y = Math.floor(i / cols) * (cell + gap);
        var ch = field.charAt(i);
        if (i <= upto) {
          ctx.fillStyle = COLORS[ch] || COLORS['0'];
        } else {
          ctx.fillStyle = COLORS['0'];
          ctx.globalAlpha = 0.3;
        }
        ctx.fillRect(x, y, cell, cell);
        ctx.globalAlpha = 1;
      }
    }

    function animate(now) {
      if (!t0) t0 = now;
      var p = Math.min(1, (now - t0) / 950);
      paint(1 - Math.pow(1 - p, 3));
      if (p < 1) requestAnimationFrame(animate);
    }

    layout();
    if (reduceMotion) paint(1);
    else requestAnimationFrame(animate);

    var timer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        layout();
        paint(1);
      }, 150);
    });
  }

  /* ---------------- clipboard ---------------- */

  function copyText(text, btn) {
    function done() {
      var old = btn.getAttribute('data-label') || btn.textContent;
      btn.setAttribute('data-label', old);
      btn.textContent = 'copied';
      setTimeout(function () {
        btn.textContent = btn.getAttribute('data-label') || old;
      }, 1300);
    }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-1000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (e) {
        /* ignore */
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  function linkRow(href, label, kind) {
    var s = safeUrl(href);
    if (!s) return '';
    return (
      '<li><a href="' +
      esc(s) +
      '" target="_blank" rel="noopener">' +
      (kind ? '<span class="kind">' + esc(kind) + '</span>' : '') +
      esc(label) +
      '</a></li>'
    );
  }

  /* ---------------- candidates ---------------- */

  var candState = { q: '', type: 'all', amounts: false, fresh: false, sort: 'score', shown: 40, open: {} };

  function candFiltered() {
    var arr = D.candidates.filter(function (c) {
      if (candState.type !== 'all' && c.c !== candState.type) return false;
      if (candState.amounts && c.p !== 'amounts') return false;
      if (candState.fresh && !(c.f != null && c.f <= 120)) return false;
      if (candState.q) {
        var hay = (c.n + ' ' + c.d + ' ' + (c.em || []).join(' ') + ' ' + (c.cat || '') + ' ' + (c.pl || []).join(' ')).toLowerCase();
        if (hay.indexOf(candState.q) === -1) return false;
      }
      return true;
    });
    var sorters = {
      score: function (a, b) {
        return b.s - a.s || a.r - b.r;
      },
      tvl: function (a, b) {
        return (b.t || 0) - (a.t || 0);
      },
      newest: function (a, b) {
        return String(b.l || '').localeCompare(String(a.l || ''));
      },
      name: function (a, b) {
        return a.n.localeCompare(b.n);
      },
    };
    return arr.sort(sorters[candState.sort] || sorters.score);
  }

  function candDetailHtml(c) {
    var emails = (c.em || []).filter(Boolean);
    var reach = '<h4 class="d-label">Reach them</h4>';
    if (emails.length) {
      reach += emails
        .map(function (e) {
          return (
            '<div class="mail"><a href="mailto:' +
            esc(e) +
            '">' +
            esc(e) +
            '</a><button class="copy" type="button" data-copy="' +
            esc(e) +
            '">copy</button></div>'
          );
        })
        .join('');
    } else {
      reach += '<p class="d-note">No email published — use the links beside it.</p>';
    }
    var chats = (c.links || []).filter(function (u) {
      return safeUrl(u);
    });
    if (chats.length) {
      reach +=
        '<ul class="evlist">' +
        chats
          .map(function (u) {
            return linkRow(u, shortUrl(u), 'chat');
          })
          .join('') +
        '</ul>';
    }
    var primary = safeUrl((c.ev && c.ev[0]) || c.secUrl || c.fu);
    if (primary || emails[0]) {
      reach += '<div class="d-actions">';
      if (primary) {
        reach +=
          '<a class="btn btn-primary btn-sm" href="' +
          esc(primary) +
          '" target="_blank" rel="noopener">Open policy <span aria-hidden="true">↗</span></a>';
      }
      if (emails[0]) {
        reach += '<button class="btn btn-ghost btn-sm copy-btn" type="button" data-copy="' + esc(emails[0]) + '">Copy email</button>';
      }
      reach += '</div>';
    }

    var ev = '<h4 class="d-label">Evidence</h4>';
    var snips = (c.am || [])
      .map(cleanText)
      .filter(Boolean)
      .slice(0, 4);
    if (snips.length) {
      ev += snips
        .map(function (s) {
          return '<blockquote class="receipt">' + esc(s.length > 240 ? s.slice(0, 239) + '…' : s) + '</blockquote>';
        })
        .join('');
    }
    var seen = {};
    var items = '';
    function add(u, kind) {
      var s = safeUrl(u);
      if (!s || seen[s]) return;
      seen[s] = 1;
      items += linkRow(s, shortUrl(s), kind);
    }
    (c.ev || []).forEach(function (u) {
      add(u, 'page');
    });
    add(c.secUrl, 'security.txt');
    (c.secContacts || []).forEach(function (v) {
      if (/^https?:/i.test(String(v))) add(v, 'contact');
    });
    (c.plUrls || []).forEach(function (u) {
      add(u, 'platform');
    });
    add(c.fu, 'directory');
    ev += items ? '<ul class="evlist">' + items + '</ul>' : '<p class="d-note">No links captured.</p>';

    var tags = (c.why || [])
      .map(function (t) {
        var lime = /amount|bounty|self-hosted channel/.test(t) ? ' tag-lime' : '';
        return '<span class="tag' + lime + '">' + esc(t) + '</span>';
      })
      .join('');
    var meta = [];
    if (c.fr) meta.push(['Directory max', fmtUsd(c.fr)]);
    meta.push(['TVL', c.t ? fmtUsd(c.t) : '—']);
    meta.push(['Category', c.cat || '—']);
    meta.push(['Listed', c.l || '—']);
    meta.push(['Freshness', c.f != null ? c.f + ' days' : '—']);
    meta.push(['Audits', String(c.a != null ? c.a : 0)]);
    meta.push(['security.txt', c.sec ? 'yes' : 'no']);
    meta.push(['Platform', c.pl && c.pl.length ? c.pl.join(', ') : '—']);
    meta.push(['Score', String(c.s)]);
    var signals =
      '<h4 class="d-label">Signals</h4><div class="tags">' +
      tags +
      '</div><dl class="meta">' +
      meta
        .map(function (kv) {
          return '<dt>' + esc(kv[0]) + '</dt><dd>' + esc(kv[1]) + '</dd>';
        })
        .join('') +
      '</dl>';

    return (
      '<div class="d-col">' + reach + '</div>' +
      '<div class="d-col">' + ev + '</div>' +
      '<div class="d-col">' + signals + '</div>'
    );
  }

  function candRowHtml(c) {
    var open = !!candState.open[c.r];
    var chan =
      c.c === 'self' ? '<span class="chip chip-self">self</span>' : '<span class="chip chip-hybrid">hybrid</span>';
    var payCls = /^[a-z-]+$/.test(c.p) ? c.p : 'none';
    var pay = '<span class="chip pay-' + payCls + '">' + esc(PAY_LABEL[c.p] || c.p) + '</span>';
    var contact =
      c.em && c.em[0]
        ? c.em[0]
        : c.links && c.links[0]
          ? shortUrl(c.links[0])
          : c.sec && c.secContacts && c.secContacts[0]
            ? String(c.secContacts[0]).replace(/^mailto:/i, '')
            : '—';
    return (
      '<article class="row' + (open ? ' open' : '') + '" data-rank="' + c.r + '">' +
      '<button class="row-head" type="button" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="cd-' + c.r + '">' +
      '<span class="rank">' + String(c.r).padStart(2, '0') + '</span>' +
      '<span class="ident"><span class="name">' + esc(c.n) + '</span><span class="domain">' + esc(c.d) + '</span></span>' +
      chan + pay +
      '<span class="num tvl">' + esc(c.t ? fmtUsd(c.t) : '—') + '</span>' +
      '<span class="num listed">' + esc(c.l || '—') + '</span>' +
      '<span class="contact">' + esc(contact) + '</span>' +
      '<span class="chev" aria-hidden="true"></span>' +
      '</button>' +
      '<div class="row-body" id="cd-' + c.r + '"><div class="row-body-inner"><div class="detail">' + candDetailHtml(c) + '</div></div></div>' +
      '</article>'
    );
  }

  function renderCandidates(resetShown) {
    var list = $('#candList');
    if (!list) return;
    var arr = candFiltered();
    if (resetShown) candState.shown = 40;
    var slice = arr.slice(0, candState.shown);
    list.innerHTML = slice.map(candRowHtml).join('');
    var count = $('#candCount');
    if (count) {
      count.textContent =
        arr.length === D.candidates.length
          ? fmtInt(arr.length) + ' programmes'
          : fmtInt(arr.length) + ' of ' + fmtInt(D.candidates.length) + ' programmes';
    }
    var more = $('#candMore');
    if (more) {
      if (arr.length > candState.shown) {
        more.hidden = false;
        more.textContent = 'Show ' + Math.min(40, arr.length - candState.shown) + ' more · ' + fmtInt(arr.length - candState.shown) + ' left';
      } else {
        more.hidden = true;
      }
    }
    var empty = $('#candEmpty');
    if (empty) empty.hidden = arr.length !== 0;
    list.hidden = arr.length === 0;
  }

  function syncCandControls() {
    $$('.chip-btn[data-type]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-type') === candState.type ? 'true' : 'false');
    });
    var ta = $('#togAmounts');
    if (ta) ta.setAttribute('aria-pressed', candState.amounts ? 'true' : 'false');
    var tf = $('#togFresh');
    if (tf) tf.setAttribute('aria-pressed', candState.fresh ? 'true' : 'false');
    var q = $('#candSearch');
    if (q) q.value = candState.q;
    var s = $('#candSort');
    if (s) s.value = candState.sort;
  }

  function resetCandidates() {
    candState.q = '';
    candState.type = 'all';
    candState.amounts = false;
    candState.fresh = false;
    candState.sort = 'score';
    syncCandControls();
    renderCandidates(true);
  }

  function initCandidates() {
    var list = $('#candList');
    if (!list) return;

    list.addEventListener('click', function (e) {
      var copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        e.stopPropagation();
        copyText(copyBtn.getAttribute('data-copy'), copyBtn);
        return;
      }
      var head = e.target.closest('.row-head');
      if (!head) return;
      var row = head.closest('.row');
      var rank = Number(row.getAttribute('data-rank'));
      var open = row.classList.toggle('open');
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) candState.open[rank] = 1;
      else delete candState.open[rank];
    });

    var search = $('#candSearch');
    if (search) {
      var timer = 0;
      search.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          candState.q = search.value.trim().toLowerCase();
          renderCandidates(true);
        }, 70);
      });
    }

    $$('.chip-btn[data-type]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        candState.type = btn.getAttribute('data-type');
        syncCandControls();
        renderCandidates(true);
      });
    });

    var togA = $('#togAmounts');
    if (togA) {
      togA.addEventListener('click', function () {
        candState.amounts = !candState.amounts;
        syncCandControls();
        renderCandidates(true);
      });
    }
    var togF = $('#togFresh');
    if (togF) {
      togF.addEventListener('click', function () {
        candState.fresh = !candState.fresh;
        syncCandControls();
        renderCandidates(true);
      });
    }
    var sortSel = $('#candSort');
    if (sortSel) {
      sortSel.addEventListener('change', function () {
        candState.sort = sortSel.value;
        renderCandidates(true);
      });
    }
    var more = $('#candMore');
    if (more) {
      more.addEventListener('click', function () {
        candState.shown += 40;
        renderCandidates(false);
      });
    }
    var reset = $('#candReset');
    if (reset) reset.addEventListener('click', resetCandidates);

    renderCandidates(true);
  }

  /* ---------------- directory ---------------- */

  var dirState = { q: '', min: 0, sort: 'reward', shown: 40, open: {} };

  function dirKey(d) {
    return d.fp || d.n + '|' + d.d;
  }

  function dirFiltered() {
    var arr = D.directory.filter(function (d) {
      if ((d.rmax || 0) < dirState.min) return false;
      if (dirState.q) {
        var hay = (d.n + ' ' + (d.d || '')).toLowerCase();
        if (hay.indexOf(dirState.q) === -1) return false;
      }
      return true;
    });
    var sorters = {
      reward: function (a, b) {
        return (b.rmax || 0) - (a.rmax || 0);
      },
      tracked: function (a, b) {
        return String(b.ts || '').localeCompare(String(a.ts || ''));
      },
      name: function (a, b) {
        return a.n.localeCompare(b.n);
      },
    };
    return arr.sort(sorters[dirState.sort] || sorters.reward);
  }

  function viaText(d) {
    var m = METHOD_LABEL[d.rm] || d.rm || 'policy page';
    if (!d.ra) return m;
    var addr = d.ra;
    if (addr.length > 42) addr = addr.slice(0, 40) + '…';
    return m + ': ' + addr;
  }

  function dirDetailHtml(d) {
    var reach = '<h4 class="d-label">Reach them</h4>';
    if (d.ra) {
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.ra)) {
        reach +=
          '<div class="mail"><a href="mailto:' +
          esc(d.ra) +
          '">' +
          esc(d.ra) +
          '</a><button class="copy" type="button" data-copy="' +
          esc(d.ra) +
          '">copy</button></div>';
      } else if (safeUrl(d.ra)) {
        reach += '<ul class="evlist">' + linkRow(d.ra, shortUrl(d.ra), METHOD_LABEL[d.rm] || d.rm || 'form') + '</ul>';
      } else {
        reach += '<div class="mail"><span>' + esc(d.ra) + '</span></div>';
      }
    } else {
      reach += '<p class="d-note">No direct address published — follow the policy page.</p>';
    }
    if (d.ri) reach += '<p class="d-note">' + esc(d.ri) + '</p>';
    var primary = safeUrl(d.ou) || safeUrl(d.fp);
    if (primary) {
      reach +=
        '<div class="d-actions"><a class="btn btn-primary btn-sm" href="' +
        esc(primary) +
        '" target="_blank" rel="noopener">Open policy <span aria-hidden="true">↗</span></a></div>';
    }

    var ev = '<h4 class="d-label">Scope notes</h4>';
    if (d.sm) ev += '<p class="summary">' + esc(d.sm) + '</p>';
    if (d.tt && d.tt.length) {
      ev +=
        '<div class="tags">' +
        d.tt
          .map(function (t) {
            return '<span class="tag">' + esc(t) + '</span>';
          })
          .join('') +
        '</div>';
    }
    var links = '';
    links += linkRow(d.ou, shortUrl(d.ou), 'policy');
    links += linkRow(d.st, shortUrl(d.st), 'security.txt');
    links += linkRow(d.fp, shortUrl(d.fp), 'directory');
    if (d.q && d.q.length) {
      links += '<li><span class="kind">queries</span>' + esc(d.q.join(', ')) + '</li>';
    }
    ev += links ? '<ul class="evlist">' + links + '</ul>' : '';

    var meta = [];
    meta.push(['Max reward', d.rmax != null ? fmtUsd(d.rmax) : '—']);
    meta.push(['Min reward', d.rmin != null ? fmtUsd(d.rmin) : '—']);
    meta.push(['Safe harbour', d.sh ? String(d.sh).replace(/_/g, ' ') : '—']);
    meta.push(['Public disclosure', d.pd ? String(d.pd).replace(/_/g, ' ') : '—']);
    meta.push(['Targets in scope', d.tgt != null ? String(d.tgt) : '—']);
    meta.push(['Launched', d.ln || '—']);
    meta.push(['Tracked since', d.ts || '—']);
    meta.push(['On DefiLlama', d.dl ? 'yes' : 'no']);
    var signals =
      '<h4 class="d-label">Signals</h4><dl class="meta">' +
      meta
        .map(function (kv) {
          return '<dt>' + esc(kv[0]) + '</dt><dd>' + esc(kv[1]) + '</dd>';
        })
        .join('') +
      '</dl>';

    return (
      '<div class="d-col">' + reach + '</div>' +
      '<div class="d-col">' + ev + '</div>' +
      '<div class="d-col">' + signals + '</div>'
    );
  }

  function dirRowHtml(d, i) {
    var key = dirKey(d);
    var open = !!dirState.open[key];
    var rw = d.rmax != null ? fmtUsd(d.rmax) : '—';
    var hi = d.rmax != null && d.rmax >= 1e6 ? ' hi' : '';
    return (
      '<article class="row' + (open ? ' open' : '') + '" data-key="' + esc(key) + '">' +
      '<button class="row-head" type="button" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="dd-' + i + '">' +
      '<span class="rank">' + String(i + 1).padStart(2, '0') + '</span>' +
      '<span class="ident"><span class="name">' + esc(d.n) + '</span><span class="domain">' + esc(d.d || '—') + '</span></span>' +
      '<span class="reward' + hi + '">' + esc(rw) + '</span>' +
      '<span class="via">' + esc(viaText(d)) + '</span>' +
      '<span class="num tracked">' + esc(d.ts || '—') + '</span>' +
      '<span class="chev" aria-hidden="true"></span>' +
      '</button>' +
      '<div class="row-body" id="dd-' + i + '"><div class="row-body-inner"><div class="detail">' + dirDetailHtml(d) + '</div></div></div>' +
      '</article>'
    );
  }

  function renderDirectory(resetShown) {
    var list = $('#dirList');
    if (!list) return;
    var arr = dirFiltered();
    if (resetShown) dirState.shown = 40;
    var slice = arr.slice(0, dirState.shown);
    list.innerHTML = slice
      .map(function (d, i) {
        return dirRowHtml(d, i);
      })
      .join('');
    var count = $('#dirCount');
    if (count) {
      count.textContent =
        arr.length === D.directory.length
          ? fmtInt(arr.length) + ' programmes'
          : fmtInt(arr.length) + ' of ' + fmtInt(D.directory.length) + ' programmes';
    }
    var more = $('#dirMore');
    if (more) {
      if (arr.length > dirState.shown) {
        more.hidden = false;
        more.textContent = 'Show ' + Math.min(40, arr.length - dirState.shown) + ' more · ' + fmtInt(arr.length - dirState.shown) + ' left';
      } else {
        more.hidden = true;
      }
    }
    var empty = $('#dirEmpty');
    if (empty) empty.hidden = arr.length !== 0;
    list.hidden = arr.length === 0;
  }

  function initDirectory() {
    var list = $('#dirList');
    if (!list) return;

    list.addEventListener('click', function (e) {
      var copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        e.stopPropagation();
        copyText(copyBtn.getAttribute('data-copy'), copyBtn);
        return;
      }
      var head = e.target.closest('.row-head');
      if (!head) return;
      var row = head.closest('.row');
      var key = row.getAttribute('data-key');
      var open = row.classList.toggle('open');
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) dirState.open[key] = 1;
      else delete dirState.open[key];
    });

    var search = $('#dirSearch');
    if (search) {
      var timer = 0;
      search.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          dirState.q = search.value.trim().toLowerCase();
          renderDirectory(true);
        }, 70);
      });
    }
    var minSel = $('#dirMin');
    if (minSel) {
      minSel.addEventListener('change', function () {
        dirState.min = Number(minSel.value) || 0;
        renderDirectory(true);
      });
    }
    var sortSel = $('#dirSort');
    if (sortSel) {
      sortSel.addEventListener('change', function () {
        dirState.sort = sortSel.value;
        renderDirectory(true);
      });
    }
    var more = $('#dirMore');
    if (more) {
      more.addEventListener('click', function () {
        dirState.shown += 40;
        renderDirectory(false);
      });
    }
    var reset = $('#dirReset');
    if (reset) {
      reset.addEventListener('click', function () {
        dirState.q = '';
        dirState.min = 0;
        dirState.sort = 'reward';
        if (search) search.value = '';
        if (minSel) minSel.value = '0';
        if (sortSel) sortSel.value = 'reward';
        renderDirectory(true);
      });
    }

    renderDirectory(true);
  }

  /* ---------------- boot ---------------- */

  initChrome();
  initSpecimen();
  initField();
  initCandidates();
  initDirectory();
})();
