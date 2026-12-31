/* search.js: the search field (results laid out as variation C, the concordance, with the site map's two modes,
   10 December 2026). The search field of Artificial Minds (December 2026; rules and drawing rewritten 10 December 2026).

   A page shows the field with one empty box and one script tag, right after it, with no defer:

     <div class="am-search" id="am-search" data-index="/search-index.json" hidden></div>
     <script src="/site-map/search.js"></script>

   The script draws the field at once, while the browser is still reading the page, so nothing below it moves
   when it appears. It needs no style block on the page: it puts its own styles in the head (STYLE below) and
   takes away any older copy of the block a page still carries (between "search begin" and "search end").
   With scripts off the box stays hidden and the page is as it was. The older markup (a data-wait line and a
   deferred script) still works.

   Options on the box:
     data-index    the address of search-index.json (required). Result links are read from the folder that
                   holds it, which is the site root.
     data-results  a selector: results go at the top of that element. Without it they go under the field.
     data-hide     selectors of elements that give way while results show (the site map hides its map).
     data-modes    the page has two modes (the site map): the map, with a Search item at the end of the element this
                   selector names, and search, with the field, its focus and a Close-search X. #search or #q= in
                   the address opens search mode. Without it the field always shows (the wrong-address page).
   A page may set --ams-hover (the colour of a result on hover) on .am-search and .ams-results.

   The index (about 670 KB, 220 KB as sent compressed) loads when the reader comes to the field: a click, a tap
   or a key in it, an address that carries #q=, or the page's first idle moment after it has loaded.

   The rules for matching and ranking are written out in notes/f-search/NOTES.md, "How matching and ranking
   work", exactly enough for the app to follow them. The comments here name each rule by its number there.

   The address carries the query in its fragment, #q=..., never in its query string. A fragment never leaves
   the reader's device: it is not sent in any request, to the visit counter or in a Referer. An old address with
   ?q= is rewritten to #q= before anything else runs. No outside code, and nothing is loaded from another site. */
(function () {
  'use strict';
  var NODE = typeof document === 'undefined';   /* run under Node by the tests, with no page: the rules only */

  /* The words a reader sees. Placeholders until Pundir approves them (the three lines about the results are the
     designer's proposal of 10 December 2026). */
  var WORDS = {
    label: 'Search Artificial Minds',
    placeholder: 'Search Artificial Minds',
    placeholderShort: 'Search',
    clear: 'Clear',
    search: 'Search',
    close: 'Close search',
    results: 'Search results',
    none: 'Nothing on Artificial Minds has this word.',
    noneMany: 'Nothing on Artificial Minds has these words.',
    one: '1 result',
    many: function (n) { return String(n).replace(/\B(?=(\d{3})+$)/g, ',') + ' results'; },
    more: function (n) { return 'Show ' + n + ' more'; },
    showing: function (w) { return 'These results are for \u201c' + w + '\u201d.'; },
    chapters: 'No sentence has all these words. These chapters do.',
    closest: 'Nothing has all these words. These results have the most of them.',
    wait: 'Loading the search.',
    failed: 'The search could not load. Check the connection, then type again.'
  };
  var MIN_CHARS = 2;     /* results start at two characters */
  var SHOWN = 5;         /* lines shown in each page's group before "Show N more"; up to two more show anyway */
  var SNIP = 240;        /* a longer sentence is cut around its first match */
  var PAUSE = 400;       /* ms: a pause in typing ends the word being typed (rule 4) */

  /* ============================================================== the rules (no page needed) */

  /* rule 1: folding. One character in, one character out, so a place in the folded text is the same place in
     the original. */
  var SAME = {
    '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u2032': "'", '\u00b4': "'", '`': "'",
    '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u2033': '"', '\u00ab': '"', '\u00bb': '"',
    '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-', '\u2212': '-',
    '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ', '\u2007': ' '
  };
  var MARKS = /[\u0300-\u036f]/g;
  function fold(s) {
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i), m = SAME[c], code = s.charCodeAt(i);
      if (m) { out += m; continue; }
      if (code < 128) { out += c.toLowerCase(); continue; }
      if (code >= 0xd800 && code <= 0xdfff) { out += c; continue; }
      var d = c.normalize('NFD').replace(MARKS, '').toLowerCase();
      if (d.length === 1) out += d;
      else { var l = c.toLowerCase(); out += l.length === 1 ? l : c; }
    }
    return out;
  }

  /* rule 2: words. A letter is a to z, a digit, or any character past Latin-1 outside the general punctuation
     block. A word is a run of letters, which may hold an apostrophe between letters: "don't" is the word
     "dont", and a final "'s" goes ("Verity's" is "verity"). */
  var WCH = 'a-z0-9\\u00aa-\\u1fff\\u2070-\\uffff';
  var TOKEN = new RegExp("[" + WCH + "]+(?:'[" + WCH + "]+)*", 'g');
  var QTOKEN = new RegExp("[" + WCH + "]+(?:['.\\-][" + WCH + "]+)*", 'g');   /* a query keeps e-mail and 4.8 together */
  function norm(t) { return t.replace(/'s$/, '').replace(/'/g, ''); }
  /* each word of a folded text with where it starts and ends */
  function tokens(f) {
    var out = [], m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(f))) { var w = norm(m[0]); if (w) out.push({ w: w, s: m.index, e: m.index + m[0].length }); }
    return out;
  }
  function isVowel(c) { return c === 'a' || c === 'e' || c === 'i' || c === 'o' || c === 'u' || c === 'y'; }
  var KEYS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'], NEAR_KEY = Object.create(null);
  KEYS.forEach(function (row, r) {
    for (var i = 0; i < row.length; i++) {
      var c = row.charAt(i), n = NEAR_KEY[c] = NEAR_KEY[c] || '';
      n += row.charAt(i - 1) + row.charAt(i + 1);
      if (KEYS[r - 1]) n += KEYS[r - 1].charAt(i) + KEYS[r - 1].charAt(i + 1);
      if (KEYS[r + 1]) n += KEYS[r + 1].charAt(i - 1) + KEYS[r + 1].charAt(i);
      NEAR_KEY[c] = n;
    }
  });

  function Engine(data) {
    if (!data || data.v !== 2 || !Array.isArray(data.pieces) || !data.pieces.length) throw new Error('index');
    var PAGES = [], LINES = [], RECS = [], POST = Object.create(null), AVG = 1;
    var VOCAB = Object.create(null), BYLEN = Object.create(null), SORTED = [];
    var STEM_OF = Object.create(null), GROUP = Object.create(null), NPAGES = 0;

    /* every word of a line: counted, the page it is on, how the site writes it in the middle of a sentence,
       and the line added to the word's list (POST); returns the number of words */
    function learn(orig, f, li, page, sentence) {
      var t = tokens(f), n = 0;
      for (var i = 0; i < t.length; i++) {
        var w = t[i].w, v = VOCAB[w];
        if (!v) v = VOCAB[w] = { n: 0, pg: 0, last: -1, forms: Object.create(null), mid: Object.create(null), nmid: 0 };
        v.n++; n++;
        if (page.prose && v.last !== page.order) { v.last = page.order; v.pg++; }
        var o = orig.substr(t[i].s, t[i].e - t[i].s).replace(/['\u2019]s$/, '').replace(/['\u2019]/g, '');
        v.forms[o] = (v.forms[o] || 0) + 1;
        /* in the middle of a sentence, and not part of an address ("karpathy.ai", "/geoffrey-hinton") */
        if (sentence && i > 0 && !/[.!?:"\u201c\u2018(]\s*$/.test(orig.slice(t[i - 1].e, t[i].s)) &&
            !/[\/.@_\-]/.test(orig.charAt(t[i].s - 1) + orig.charAt(t[i].e))) { v.mid[o] = (v.mid[o] || 0) + 1; v.nmid++; }
        if (li >= 0) (POST[w] || (POST[w] = [])).push(li);
      }
      return n;
    }

    /* ---- reading the index (rule 3: records are chapters) */
    var byId = {};
    data.pieces.forEach(function (p) { byId[p.id] = p; });
    Object.keys(data.stems || {}).forEach(function (s) {
      GROUP[s] = data.stems[s];
      data.stems[s].forEach(function (w) { STEM_OF[w] = s; });
    });
    data.pieces.forEach(function (p, order) {
      var parent = p.of ? byId[p.of] : null, A = p.a || [];
      var heads = p.h.map(function (h, i) {
        var near = h[3] >= 0 ? A[h[3]] : '', words = h[1].indexOf(':~:') === 0;
        /* xh (index of 11 December 2026): the heading's link as the index tool worked it out; older indexes: as before */
        return { t: h[0], a: h[1], ch: h[2] === 1, i: i, link: p.xh ? landing(p.xh[i], h[0]) : words ? near + h[1] : (h[1] || near) };
      });
      var chapterOf = [], cur = null;
      heads.forEach(function (h) { if (h.ch) cur = h; chapterOf.push(cur); });
      var page = {
        id: p.id, title: p.t, tbreak: p.tb || 0, url: p.u, kind: p.k, order: order, num: p.n || (parent && parent.n) || '', prose: p.k !== 'pictures' && p.u !== '404.html',
        context: parent ? (p.l ? p.l + ' \u00b7 ' : '') + parent.t : '',
        ftitle: fold(p.t), lines: [], tset: Object.create(null), oset: Object.create(null)
      };
      if (page.prose) NPAGES++;
      page.fname = fold(page.title + ' \u00b7 ' + page.context);
      page.fown = fold(page.title + (p.l ? ' \u00b7 ' + p.l : ''));
      tokens(page.fname).forEach(function (t) { page.tset[t.w] = 1; });
      tokens(page.fown).forEach(function (t) { page.oset[t.w] = 1; });
      page.otoks = tokens(page.fown).map(function (t) { return t.w; });
      learn(page.title, page.ftitle, -1, page, false);
      if (p.b) page.lines.push({ t: p.b, f: fold(p.b), head: false, card: true, at: -2, ch: null, frag: '' });
      heads.forEach(function (h) {
        page.lines.push({ t: h.t, f: fold(h.t), head: true, at: h.i, ch: h.ch ? null : chapterOf[h.i], frag: h.link });
      });
      p.s.forEach(function (s, i) {
        /* rule 11: where a sentence's link lands */
        var h = s[1] >= 0 ? heads[s[1]] : null, frag = '';
        var headId = h && h.a && h.a.indexOf(':~:') !== 0 ? h.a : '';
        var idAnchor = s[3] >= 0 ? A[s[3]] : headId;
        /* x (index of 11 December 2026): the link as the index tool worked it out, the heading's id and a range text
           link that marks the whole sentence and nothing else, or the id alone; older indexes: as before */
        if (p.x) frag = landing(p.x[i], s[0]);
        else if (page.kind === 'pictures' && h) frag = h.a;
        else if (s[2] !== 0) {
          frag = idAnchor + directive(s[0], s[2], s[4] || '');
          if (!idAnchor && h && h.a.indexOf(':~:text=') === 0) frag += '&' + h.a.slice(3);
        }
        else if (idAnchor) frag = idAnchor;
        else if (h) frag = h.link;
        page.lines.push({ t: s[0], f: fold(s[0]), head: false, sent: true, at: s[1] + 0.5 + i / 1e6,
                          ch: h ? chapterOf[h.i] : null, frag: frag });
      });
      page.lines.sort(function (a, b) { return a.at - b.at; });
      var recOf = Object.create(null);
      page.lines.forEach(function (l, i) {
        l.n = i; l.page = page;
        var part = l.head && !l.ch ? 'h' + l.at : l.ch ? 'h' + l.ch.i : 'top';
        if (!(part in recOf)) { recOf[part] = RECS.length; RECS.push({ i: RECS.length, page: page, len: 0 }); }
        l.rec = recOf[part];
        var li = LINES.length;
        l.idx = li;
        l.key = l.f.trim();
        LINES.push(l);
        RECS[l.rec].len += learn(l.t, l.f, li, page, !!l.sent);
      });
      PAGES.push(page);
    });
    var HITS = [], MARK = new Uint8Array(LINES.length);
    var sum = 0;
    RECS.forEach(function (r) { sum += r.len; });
    AVG = sum / Math.max(1, RECS.length);
    SORTED = Object.keys(VOCAB).sort();
    SORTED.forEach(function (w) {
      if (!/^[a-z]+$/.test(w)) return;
      var b = BYLEN[w.charAt(0)] = BYLEN[w.charAt(0)] || [];
      (b[w.length] = b[w.length] || []).push(w);
    });

    /* rule 5a: a common word is on at least half of the site's pages of prose (the picture collection and the
       wrong-address page are not counted). The list comes from the index itself, so it follows the site's own words. */
    function common(w) { var v = VOCAB[w]; return !!v && v.pg * 2 >= NPAGES && !/^[0-9]+$/.test(w); }   /* a number (a year) always counts */

    /* rule 12: the word as the site writes it, read from the middle of its sentences, where a capital means a
       name (a word inside a web or email address does not count): small letters when the site writes it so there
       at least three times in ten, else its commonest form there */
    function written(w) {
      var v = VOCAB[w], best = w, n = 0;
      if (!v) return w;
      if (!v.nmid) return w;   /* seen only at the start of sentences, in titles and in headings: small letters */
      var forms = v.mid;
      if (forms[w] && forms[w] * 10 >= v.nmid * 3) return w;   /* small letters at least three times in ten */
      for (var k in forms) if (forms[k] > n && fold(k) === w) { best = k; n = forms[k]; }
      return best;
    }
    function lowerBound(p) {
      var lo = 0, hi = SORTED.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (SORTED[mid] < p) lo = mid + 1; else hi = mid; }
      return lo;
    }
    function hasPrefix(p) { var i = lowerBound(p); return i < SORTED.length && SORTED[i].lastIndexOf(p, 0) === 0; }
    /* the site's words that start with p and are not common, the commonest first, at most cap */
    function prefixed(p, cap) {
      var out = [];
      for (var i = lowerBound(p); i < SORTED.length && SORTED[i].lastIndexOf(p, 0) === 0; i++)
        if (SORTED[i] !== p && !common(SORTED[i])) out.push(SORTED[i]);
      if (out.length > cap) out = out.sort(function (a, b) { return VOCAB[b].n - VOCAB[a].n; }).slice(0, cap);
      return out;
    }

    /* rule 5b: British and American spellings: the other spelling of w, when the site uses it */
    var VARIANTS = [
      [/^([a-z]{2,})our(s|ed|ing|ite|ites|able|ably|er|ers|ful|less)?$/, '$1or$2'],
      [/^([a-z]{2,})or(s|ed|ing|ite|ites|able|ably|er|ers|ful|less)?$/, '$1our$2'],
      [/^([a-z]{3,})is(e|es|ed|ing|er|ers|ation|ations)$/, '$1iz$2'],
      [/^([a-z]{3,})iz(e|es|ed|ing|er|ers|ation|ations)$/, '$1is$2'],
      [/^([a-z]{2,})ys(e|es|ed|ing)$/, '$1yz$2'],
      [/^([a-z]{2,})yz(e|es|ed|ing)$/, '$1ys$2'],
      [/^([a-z]{2,})([tb])re(s|d)?$/, '$1$2er$3'],
      [/^([a-z]{2,})([tb])er(s|ed)?$/, '$1$2re$3'],
      [/^([a-z]*[aeiou])ll(ed|ing|er|ers)$/, '$1l$2'],
      [/^([a-z]*[aeiou])l(ed|ing|er|ers)$/, '$1ll$2'],
      [/^([a-z]{3,})ogue(s)?$/, '$1og$2'],
      [/^([a-z]{3,})og(s)?$/, '$1ogue$2'],
      [/^grey(s|er|est|ish)?$/, 'gray$1'],
      [/^gray(s|er|est|ish)?$/, 'grey$1']
    ];
    function variants(w) {
      var out = [];
      if (!/^[a-z]{4,}$/.test(w)) return out;
      VARIANTS.forEach(function (r) {
        if (!r[0].test(w)) return;
        var v = w.replace(r[0], r[1]);
        if (v !== w && out.indexOf(v) < 0 && (VOCAB[v] || (v.length >= 6 && hasPrefix(v)))) out.push(v);
      });
      return out;
    }
    /* rule 5d: a word the site does not use, with its ending taken off: "toddlers" is "toddler"; a verb in -ise or
       -ize whose base the site lacks finds the words that start with the base and end within four letters, so
       "summarise" finds "summary" and "summarize" */
    var ENDINGS = [['ies', 'y'], ['es', ''], ['s', ''], ['ed', ''], ['ed', 'e'], ['d', ''], ['ing', ''], ['ing', 'e'],
                   ['ers', ''], ['er', ''], ['ly', ''], ['ise', ''], ['ize', ''], ['ised', ''], ['ized', '']];
    function bases(w) {
      var out = [];
      ENDINGS.forEach(function (e) {
        if (w.length - e[0].length < 4 || w.slice(-e[0].length) !== e[0]) return;
        if (e[0] === 's' && /ss$/.test(w)) return;
        var b = w.slice(0, -e[0].length) + e[1];
        if (out.indexOf(b) < 0) out.push(b);
      });
      return out;
    }

    /* rule 5: the site's words a query word stands for, each with a weight. alone: the word is the whole query
       (the word being typed starts words from its second letter when it is alone, from its third otherwise) */
    var W = { exact: 1, variant: 0.9, stem: 0.7, prefix: 0.6, fixed: 0.4, fixedStem: 0.3 };
    function expand(w, typing, alone) {
      var words = Object.create(null), add = function (x, wt) { if (VOCAB[x] && !(words[x] >= wt)) words[x] = wt; };
      var stems = function (x, wt) { (GROUP[STEM_OF[x]] || []).forEach(function (y) { add(y, wt); }); };
      add(w, W.exact);
      variants(w).forEach(function (v) {
        add(v, W.variant);
        if (!VOCAB[v]) prefixed(v, 50).forEach(function (x) { if (/^(?:s|es|d|ed|ing|r|rs|er|ers|ation|ations)$/.test(x.slice(v.length))) add(x, W.variant); });
        stems(v, W.stem);
      });
      stems(w, W.stem);
      if (!VOCAB[w] && /^[a-z]+$/.test(w)) {
        var found = false;
        bases(w).forEach(function (b) { if (VOCAB[b]) { found = true; add(b, W.stem); stems(b, W.stem); } });
        if (!found && /(?:is|iz|ys|yz)(?:e|es|ed|ing)$/.test(w)) bases(w).forEach(function (b) {
          if (b.length < 5) return;
          for (var i = lowerBound(b); i < SORTED.length && SORTED[i].lastIndexOf(b, 0) === 0; i++)
            if (SORTED[i].length - b.length <= 4) add(SORTED[i], W.stem);
        });
      }
      var prefix = '', none = !Object.keys(words).length;
      if ((typing && w.length >= (alone ? 2 : 3)) || (none && w.length >= 4)) {
        var list = prefixed(w, w.length === 2 ? 120 : 400);
        /* when the word is itself a word of the site ("art"), the longer words it starts ("article") weigh half */
        list.forEach(function (x) { add(x, VOCAB[w] ? W.prefix / 2 : W.prefix); });
        if (list.length) prefix = w;
      }
      return { w: w, words: words, prefix: prefix, fixed: '', common: common(w) };
    }

    /* rule 6: typos. The cost of turning a into b: adding or dropping a letter costs 1 (2 in a word of five
       letters or fewer, unless the letter is a vowel or doubles its neighbour), changing a letter costs 1 when
       both are vowels or the two keys touch, else 2, and swapping two neighbours costs 1. Returns max + 1 once
       the cost passes max. */
    var R0 = [], R1 = [], R2 = [];
    function cost(a, b, max) {
      var la = a.length, lb = b.length, short = la <= 5 && wordlike(a);
      if (Math.abs(la - lb) > max) return max + 1;
      if (la > 60 || lb > 60) return max + 1;
      var indel = function (s, i) {   /* the letter s[i], added or dropped */
        var c = s.charAt(i);
        if (!short || isVowel(c) || c === s.charAt(i - 1) || c === s.charAt(i + 1)) return 1;
        return 2;
      };
      var prev2 = R0, prev = R1, cur = R2, i, j, t;
      prev[0] = 0;
      for (j = 1; j <= lb; j++) prev[j] = prev[j - 1] + indel(b, j - 1);
      for (i = 1; i <= la; i++) {
        cur[0] = prev[0] + indel(a, i - 1);
        var low = cur[0], ca = a.charAt(i - 1);
        for (j = 1; j <= lb; j++) {
          var cb = b.charAt(j - 1), sub = ca === cb ? 0 : (isVowel(ca) && isVowel(cb)) || (NEAR_KEY[ca] || '').indexOf(cb) >= 0 ? 1 : 2;
          var v = prev[j - 1] + sub;
          var d = prev[j] + indel(a, i - 1); if (d < v) v = d;
          var ins = cur[j - 1] + indel(b, j - 1); if (ins < v) v = ins;
          if (i > 1 && j > 1 && ca === b.charAt(j - 2) && a.charAt(i - 2) === cb && prev2[j - 2] + 1 < v) v = prev2[j - 2] + 1;
          cur[j] = v;
          if (v < low) low = v;
        }
        if (low > max) return max + 1;
        t = prev2; prev2 = prev; prev = cur; cur = t;
      }
      return prev[lb];
    }
    /* does a typed word look like a word? Each pair of neighbouring letters in it (with its first and last letter
       at the word's edges) is found in at least one in a thousand of the site's words, and in three at least.
       "naive" does; "searh" does not ("rh" is in 6 of about 7,300), so a short word that looks like a word is not
       given a consonant it lacks. */
    var PAIRS = null, NWORDS = 0;
    function wordlike(w) {
      if (!PAIRS) {
        PAIRS = Object.create(null);
        for (var k in VOCAB) {
          if (!/^[a-z]+$/.test(k)) continue;
          NWORDS++;
          var x = '^' + k + '$', seen = {};
          for (var j = 0; j + 1 < x.length; j++) { var bg = x.substr(j, 2); if (!seen[bg]) { seen[bg] = 1; PAIRS[bg] = (PAIRS[bg] || 0) + 1; } }
        }
      }
      var y = '^' + w + '$';
      var least = Math.max(3, NWORDS / 1000);
      for (var i = 0; i + 1 < y.length; i++) if (!(PAIRS[y.substr(i, 2)] >= least)) return false;
      return true;
    }
    /* is the edit from a to b one swap of neighbours, one vowel for another, or one vowel or doubled letter added or dropped? */
    function gentle(a, b) {
      if (a.length === b.length) {
        var diff = [];
        for (var i = 0; i < a.length; i++) if (a.charAt(i) !== b.charAt(i)) diff.push(i);
        if (diff.length === 2 && diff[1] === diff[0] + 1 && a.charAt(diff[0]) === b.charAt(diff[1]) && a.charAt(diff[1]) === b.charAt(diff[0])) return true;
        return diff.length === 1 && isVowel(a.charAt(diff[0])) && isVowel(b.charAt(diff[0]));
      }
      var s = a.length > b.length ? a : b, l = a.length > b.length ? b : a;
      if (s.length !== l.length + 1) return false;
      for (var k = 0; k < s.length; k++)
        if (s.slice(0, k) + s.slice(k + 1) === l && (isVowel(s.charAt(k)) || s.charAt(k) === s.charAt(k - 1) || s.charAt(k) === s.charAt(k + 1))) return true;
      return false;
    }
    /* is a candidate's form a name (the site writes it with a capital in the middle of sentences)? */
    function isName(w) { var x = written(w); return x !== w && x !== x.toUpperCase(); }   /* "BKRY", all capitals, is not a name */
    /* is a a subsequence of b (the reader only left letters out)? */
    function within(a, b) { var j = 0; for (var i = 0; i < b.length && j < a.length; i++) if (b.charAt(i) === a.charAt(j)) j++; return j === a.length; }

    var NEAR = Object.create(null);
    /* the steps that look for the nearest site word to w; the answer goes to NEAR[w] (null when none) */
    function nearSteps(w) {
      var steps = [];
      if (w in NEAR) return steps;
      var max = w.length >= 8 ? 2 : 1, st = { best: null };
      /* the word as typed, and with "f" for "ph" or "ph" for "f" at one more edit ("AlfaFold" for AlphaFold) */
      var alts = [[w, 0]];
      for (var k = 0; k < w.length; k++) {
        if (w.substr(k, 2) === 'ph') alts.push([w.slice(0, k) + 'f' + w.slice(k + 2), 1]);
        else if (w.charAt(k) === 'f') alts.push([w.slice(0, k) + 'ph' + w.slice(k + 1), 1]);
      }
      alts.forEach(function (alt) {
        var x = alt[0], extra = alt[1];
        var firsts = x.charAt(1) && x.charAt(1) !== x.charAt(0) ? [x.charAt(0), x.charAt(1)] : [x.charAt(0)];
        firsts.forEach(function (c) {
          var byLen = BYLEN[c];
          if (!byLen) return;
          for (var L = Math.max(2, x.length - max); L <= Math.min(byLen.length - 1, x.length + max); L++) {
            var list = byLen[L];
            if (!list) continue;
            for (var from = 0; from < list.length; from += 150) (function (list, from) {
              steps.push(function () { scan(x, max, c, list, from, Math.min(list.length, from + 150), st, extra, w); });
            })(list, from);
          }
        });
      });
      steps.push(function () { NEAR[w] = finish(w, st.best); });
      return steps;
    }
    function scan(w, max, c, list, from, to, st, extra, typed) {
      for (var i = from; i < to; i++) {
        var v = list[i];
        if (c !== w.charAt(0) && v.charAt(1) !== w.charAt(0)) continue;   /* the second letter's words serve a swap */
        var d = cost(w, v, max - extra) + extra;
        if (d > max) continue;
        /* never a much commoner word than the typo suggests: a common word only by a gentle edit of a long word,
           or by a swap of two letters */
        if (common(v) && !(gentle(w, v) && (w.length >= 6 || w.length === v.length))) continue;
        var cand = { w: v, d: d, sub: within(typed, v), same: v.length === typed.length, pg: VOCAB[v].pg, name: isName(v), n: VOCAB[v].n }, best = st.best;
        if (!best || better(cand, best)) st.best = cand;
      }
    }
    /* fewer edits win; then a word that holds every typed letter in order (the reader left letters out: "bakry" is
       "bakery", not "bkry"); then a name; then the more distinctive word (on fewer pages); then the more frequent */
    function better(a, b) {
      if (a.d !== b.d) return a.d < b.d;
      if (a.sub !== b.sub) return a.sub;
      if (a.same !== b.same) return a.same;   /* then a word as long as the typed one ("tribunel" is "tribunal") */
      if (a.name !== b.name) return a.name;
      if (a.pg !== b.pg) return a.pg < b.pg;
      return a.n > b.n;
    }
    /* two of the site's words run together ("searchme", "rainpoem"): only when no single word is near, only when
       the site has the two words side by side, and when both are common words only in a title or heading */
    function finish(w, best) {
      if ((best && (best.d < 2 || best.name)) || w.length < 6) return best;
      var whole = best, split = null;
      for (var k = 2; k <= w.length - 2; k++) {
        var a = w.slice(0, k), b = w.slice(k);
        if (!VOCAB[a] || !VOCAB[b]) continue;
        var ca = common(a), cb = common(b), sc = Math.min(VOCAB[a].n, VOCAB[b].n);
        if (split && sc <= split.n) continue;
        /* the evidence that the reader meant two words: the site has them side by side (in a title or heading
           when both are common), or, when neither is common, in one line */
        var ok = besides(a, b, ca && cb, false) || (!ca && !cb && besides(a, b, false, true));
        if (ok) split = { w: a + ' ' + b, d: 1, n: sc, split: [a, b] };
      }
      return split || whole;
    }
    function besides(a, b, headsOnly, anyOrder) {
      var pa = POST[a] || [], pb = POST[b] || [], post = pa.length < pb.length ? pa : pb, seen = {};
      for (var i = 0; i < post.length; i++) {
        var l = LINES[post[i]];
        if (seen[post[i]] || (headsOnly && !l.head && !l.card)) continue;
        seen[post[i]] = 1;
        var t = toksOf(l);
        if (anyOrder) { var ha = false, hb = false; t.forEach(function (x) { ha = ha || x.w === a; hb = hb || x.w === b; }); if (ha && hb) return true; continue; }
        for (var j = 0; j + 1 < t.length; j++) if (t[j].w === a && t[j + 1].w === b) return true;
      }
      if (anyOrder) return false;
      for (var p = 0; p < PAGES.length; p++) {
        var o = PAGES[p].otoks;
        for (var q = 0; q + 1 < o.length; q++) if (o[q] === a && o[q + 1] === b) return true;
      }
      return false;
    }
    function toksOf(l) { return l.tk || (l.tk = tokens(l.f)); }

    /* ---- rule 4: the query */
    function clean(q) {
      /* markup is reduced to its words: a tag, an unfinished tag at the end, and an entity become spaces of the
         same length, so places in the query stay where they were */
      return q.replace(/<[^<>]*(>|$)/g, function (m) { return Array(m.length + 1).join(' '); })
              .replace(/&#?[a-z0-9]+;/gi, function (m) { return Array(m.length + 1).join(' '); });
    }
    function parse(q0) {
      var q = clean(q0), f = fold(q), toks = [], seen = {}, phrases = [], seq = [], m;
      var re = /"([^"]*)("|$)/g;
      while ((m = re.exec(f))) {
        var ph = tokens(m[1]).map(function (t) { return t.w; });
        if (ph.length > 1) phrases.push(ph);
      }
      QTOKEN.lastIndex = 0;
      var last = null;
      while ((m = QTOKEN.exec(f))) {
        var raw = m[0], end = m.index + raw.length === f.length;
        var parts = raw.split(/[.\-]/).map(norm).filter(function (x) { return x; });
        var joined = parts.join(''), dot = raw.indexOf('.') >= 0;
        /* "e-mail" is "email" when the site writes it so; "AI-Future" is the two words "ai" and "future" */
        if (parts.length > 1 && !dot && (VOCAB[joined] || (end && hasPrefix(joined)))) parts = [joined];
        var num = parts.length > 1 && parts.some(function (x) { return /^[0-9]+$/.test(x); });
        /* "gpt4" is "gpt" and "4" side by side when the site has no word "gpt4" */
        var lm = parts.length === 1 && !VOCAB[parts[0]] && /^([a-z]+)([0-9]+)$|^([0-9]+)([a-z]+)$/.exec(parts[0]);
        if (lm) { parts = lm[1] ? [lm[1], lm[2]] : [lm[3], lm[4]]; phrases.push(parts.slice()); }
        else if (parts.length > 1 && num) phrases.push(parts);   /* "4.8" and "GPT-4" stay words side by side; "toddler.chatbot" is two words */
        for (var i = 0; i < parts.length; i++) {
          seq.push(parts[i]);
          var tk = { w: parts[i], end: end && i === parts.length - 1, at: m.index, orig: q0.substr(m.index, raw.length) };
          last = tk;
          if (seen[tk.w]) continue;
          seen[tk.w] = 1;
          toks.push(tk);
        }
      }
      var typing = !!last && last.end && !/[\s"]$/.test(q);
      /* a word of one letter goes, unless it is a digit ("Experiment 3") */
      var keep = toks.filter(function (t) { return t.w.length > 1 || /[0-9]/.test(t.w); });
      var only = toks.length > 0 && !keep.length;
      return { toks: keep, phrases: phrases, typing: typing, last: typing ? last.w : '', only1: only, chars: f.replace(/\s+/g, '').length,
               seq: seq, count: seq.length };
    }
    /* the steps that find the nearest site word for each query word that matches nothing; the word being typed
       waits for a pause (final) */
    function needs(q, final, complete) {
      var p = parse(q), steps = [];
      p.toks.forEach(function (t) {
        var typing = p.typing && !complete && t.w === p.last;
        if (typing && !final) return;
        var e = expand(t.w, typing, p.toks.length === 1);
        if (correctable(e)) {
          Array.prototype.push.apply(steps, nearSteps(t.w));
          /* a misspelt word with an ending ("todlers"): its base is tried too ("todler" is "toddler") */
          bases(t.w).forEach(function (b) { if (b.length >= 4) Array.prototype.push.apply(steps, nearSteps(b)); });
        }
      });
      return steps;
    }
    function correctable(e) { return !Object.keys(e.words).length && /^[a-z]+$/.test(e.w) && e.w.length >= 4; }

    /* the terms of a query: final is false while the last word is still being typed, true after a pause or Enter */
    function plan(q, final, complete) {
      var p = parse(q), terms = [], shown = [], fixed = false, dropped = 0, lost = 0, swap = Object.create(null);
      if (complete) p.typing = false;   /* Enter: the last word is finished */
      p.toks.forEach(function (t) {
        var typing = p.typing && t.w === p.last, e = expand(t.w, typing, p.toks.length === 1);
        /* a short common word (3 letters or fewer) still being typed on its own ("to" on the way to "token") counts
           only through the longer words it starts, in both passes, so the pause never changes the list; a space or
           Enter makes it whole */
        if (typing && e.common && e.prefix && p.toks.length === 1 && t.w.length <= 3) { delete e.words[e.w]; e.common = false; }
        if (correctable(e)) {
          var n = (!typing || final) ? NEAR[t.w] : undefined;
          if (!n && (!typing || final)) bases(t.w).forEach(function (b) { if (!n && b.length >= 4 && NEAR[b]) n = NEAR[b]; });
          if (n) {
            fixed = true;
            (n.split || [n.w]).forEach(function (x) {
              var c = { w: x, words: Object.create(null), prefix: '', fixed: x, common: common(x) };
              c.words[x] = W.fixed;
              (GROUP[STEM_OF[x]] || []).forEach(function (y) { if (y !== x) c.words[y] = W.fixedStem; });
              terms.push(c);
            });
            shown.push(n.split ? n.split.map(written).join(' ') : written(n.w));
            swap[t.w] = n.split || [n.w];
            return;
          }
          if (typing && !final) { dropped++; swap[t.w] = []; return; }   /* still being typed, matches nothing yet: no line */
          lost++;   /* not in the correction line: the line under it says that not every word was found */
          swap[t.w] = [];
          return;
        }
        terms.push(e);
        /* in the correction line, a word the site does not write is shown as the site word it found ("kiled" is
           shown as "killed", found as another spelling) */
        var bestW = VOCAB[t.w] ? t.w : '', bw = 0;
        if (!bestW) for (var x in e.words) if (e.words[x] > bw) { bw = e.words[x]; bestW = x; }
        shown.push(bestW && (VOCAB[t.w] || bw >= W.stem) ? written(bestW) : t.orig);
      });
      var seq = [];
      p.seq.forEach(function (w) { (swap[w] || [w]).forEach(function (x) { seq.push(x); }); });
      return { terms: terms, phrases: p.phrases, fixed: fixed, shown: shown.join(' '), lost: lost, dropped: dropped,
               words: p.count, only1: p.only1, chars: p.chars, typing: p.typing, seq: seq.join(' ') };
    }

    /* the places a line's words match, merged, for marking */
    function spans(f, pl) {
      var out = [], t = tokens(f);
      t.forEach(function (k) {
        for (var i = 0; i < pl.terms.length; i++) {
          var tm = pl.terms[i];
          if (tm.words[k.w] || (tm.prefix && k.w.lastIndexOf(tm.prefix, 0) === 0)) { out.push([k.s, k.e]); break; }
        }
      });
      pl.phrases.forEach(function (ph) {
        for (var i = 0; i + ph.length <= t.length; i++) {
          var ok = true;
          for (var j = 0; j < ph.length && ok; j++) ok = t[i + j].w === ph[j];
          if (ok) out.push([t[i].s, t[i + ph.length - 1].e]);
        }
      });
      out.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
      var merged = [];
      out.forEach(function (s) {
        var last = merged[merged.length - 1];
        if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push(s.slice());
      });
      return merged;
    }
    function hasPhrase(l, ph) {
      var t = toksOf(l);
      for (var i = 0; i + ph.length <= t.length; i++) {
        var ok = true;
        for (var j = 0; j < ph.length && ok; j++) ok = t[i + j].w === ph[j];
        if (ok) return true;
      }
      return false;
    }

    /* ---- rules 7 to 9: scoring, what shows, and the order */
    var FIELD = { head: 3, card: 2, line: 1 };
    var TITLE = 1.5, K1 = 1.2, B = 0.75, LINE = 0.5, ADJ = 1.5, QUIET = 0.1, QUIET_LINE = 0.35, PLAIN = 0.75;
    function score(pl) {
      var terms = pl.terms, N = RECS.length, nT = terms.length;
      var commonOnly = terms.every(function (t) { return t.common; });
      var decides = terms.map(function (t) { return commonOnly || !t.common; });
      var imp = terms.map(function (t, i) { return decides[i] ? 1 : QUIET; });
      var impL = terms.map(function (t, i) { return decides[i] ? 1 : QUIET_LINE; });
      var T = decides.filter(Boolean).length;
      /* one reused table of weights per query word, and the list of lines touched, so a word on every page does
         not make thousands of small objects at each key */
      var recTf = [], idf = [], touched = [];
      while (HITS.length < nT) HITS.push(new Float32Array(LINES.length));
      MARK.fill(0);
      terms.forEach(function (t, ti) {
        var tf = Object.create(null), df = 0, H = HITS[ti];
        H.fill(0);
        for (var w in t.words) {
          var wt = t.words[w], post = POST[w] || [];
          for (var i = 0; i < post.length; i++) {
            var li = post[i], l = LINES[li], r = l.rec;
            if (!(r in tf)) { tf[r] = 0; df++; }
            tf[r] += wt * (l.head ? FIELD.head : l.card ? FIELD.card : FIELD.line);
            if (H[li] < wt) H[li] = wt;
            if (!MARK[li]) { MARK[li] = 1; touched.push(li); }
          }
        }
        recTf.push(tf);
        idf.push(Math.log(1 + (N - df + 0.5) / (df + 0.5)));
      });
      var full = 0;
      terms.forEach(function (t, i) { if (decides[i]) full += idf[i]; });
      var titleHas = PAGES.map(function (p) {
        return terms.map(function (t) {
          var best = 0;
          for (var w in t.words) if (p.tset[w] && t.words[w] > best) best = t.words[w];
          if (!best && t.prefix) for (var x in p.tset) if (x.lastIndexOf(t.prefix, 0) === 0) { best = W.prefix; break; }
          return best;
        });
      });
      var recs = Object.create(null);
      for (var tx = 0; tx < touched.length; tx++) {
        var li = touched[tx], l = LINES[li];
        var ok = true;
        for (var pi = 0; pi < pl.phrases.length && ok; pi++) ok = hasPhrase(l, pl.phrases[pi]);
        if (!ok) continue;
        var ls = 0, n = 0, all = 0, field = l.head ? FIELD.head : l.card ? FIELD.card : FIELD.line;
        for (var ti = 0; ti < nT; ti++) { var hv = HITS[ti][li]; if (hv) { ls += hv * field * idf[ti] * impL[ti]; all++; if (decides[ti]) n++; } }
        if (!n) continue;   /* a line with only common words is never a result */
        /* a query of common words alone ("the", "language", "2026"): every line that holds all of them */
        if (commonOnly && n < T) continue;
        if (all >= 2) ls += ADJ * field * pairs(l, terms);
        var r = recs[l.rec] || (recs[l.rec] = { rec: RECS[l.rec], lines: [] });
        r.lines.push({ l: l, s: ls, n: n, all: all });
      }
      var best = 0, list = [];
      for (var k in recs) {
        var R = recs[k], rec = R.rec, cov = 0, sc = 0;
        for (var t2 = 0; t2 < nT; t2++) {
          var tf2 = recTf[t2][rec.i];
          if (tf2) sc += imp[t2] * idf[t2] * tf2 * (K1 + 1) / (tf2 + K1 * (1 - B + B * rec.len / AVG));
          if (decides[t2] && (tf2 || titleHas[rec.page.order][t2])) cov += idf[t2];
        }
        var lineBest = 0, strong = false;
        R.lines.forEach(function (x) {
          if (x.s > lineBest) lineBest = x.s;
          if (nT >= 3 && x.all * 3 >= nT * 2) strong = true;   /* a line that holds two thirds of the query's words */
        });
        R.cov = cov; R.strong = strong; R.score = sc + LINE * lineBest;
        if (cov > best) best = cov;
        list.push(R);
      }
      var named = [];
      PAGES.forEach(function (p) {
        if (pl.phrases.length) return;
        var c = 0;
        titleHas[p.order].forEach(function (h, ti) { if (h && decides[ti]) c += idf[ti]; });
        if (c) { named.push({ p: p, cov: c }); if (c > best) best = c; }
      });
      if (!best) return { groups: [], all: false, T: T };
      var eps = 1e-9, pages = Object.create(null), groups = [];
      var page = function (p) {
        var g = pages[p.id];
        if (!g) {
          var bonus = 0;
          titleHas[p.order].forEach(function (h, ti) { if (h) bonus += TITLE * idf[ti] * imp[ti] * h; });
          g = pages[p.id] = { p: p, hits: [], score: 0, bonus: bonus, named: false, tier: 0 };
          groups.push(g);
        }
        return g;
      };
      list.forEach(function (R) {
        if (R.cov < best - eps && !R.strong) return;
        var g = page(R.rec.page);
        if (R.score > g.score) g.score = R.score;
        R.lines.forEach(function (x) {
          x.rs = R.score; g.hits.push(x);
          /* a heading holds every deciding word, as typed, in another spelling or corrected */
          if ((x.l.head || x.l.card) && x.n === T && strongIn(x.l)) g.tier = 1;
          /* a heading holds the whole query, word for word (a picture's title, a chapter's name) */
          if ((x.l.head || x.l.card) && pl.seq && sameWords(x.l) === pl.seq) g.exact = true;
        });
      });
      named.forEach(function (x) { if (x.cov >= best - eps) page(x.p); });
      groups.forEach(function (g) {
        /* lines that hold every deciding word come first ("December 2026": the lines with the year) */
        g.hits.sort(function (a, b) { return (b.n === T) - (a.n === T) || b.rs - a.rs || b.s - a.s || a.l.n - b.l.n; });
        g.whole = g.hits.length > 0 && g.hits[0].n === T;
        /* the same words twice in one page (a book's title as a heading and as a line) show once */
        var seenT = Object.create(null);
        g.hits = g.hits.filter(function (x) { var k = x.l.key; if (seenT[k]) return false; seenT[k] = 1; return true; });
        if (pl.seq && g.p.otoks.join(' ') === pl.seq) g.exact = true;   /* the page's own title, word for word */
        g.total = (g.score + g.bonus) * (g.p.kind === 'page' ? PLAIN : 1);
        g.named = T > 0 && terms.every(function (t, ti) {
          if (!decides[ti]) return true;
          for (var w in t.words) if (g.p.oset[w] && (t.words[w] >= W.variant || t.words[w] === W.fixed)) return true;
          /* the start of the word being typed names a page only when the word is not itself a site word ("todd"
             names the Toddler page; "art" does not name "Artificial Minds") */
          if (t.prefix && !t.words[t.prefix]) for (var x in g.p.oset) if (x.lastIndexOf(t.prefix, 0) === 0) return true;
          return false;
        });
      });
      groups.sort(function (a, b) { return (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || b.named - a.named || b.tier - a.tier || (b.whole ? 1 : 0) - (a.whole ? 1 : 0) || b.total - a.total || a.p.order - b.p.order; });
      var whole = false;
      groups.forEach(function (g) { g.hits.forEach(function (x) { if (x.n === T) whole = true; }); });
      return { groups: groups, all: best >= full - eps, whole: whole, T: T, common: commonOnly };
      function strongIn(l) {
        for (var ti = 0; ti < nT; ti++) { var hv = HITS[ti][l.idx]; if (decides[ti] && !(hv >= W.variant - 1e-6 || Math.abs(hv - W.fixed) < 1e-6)) return false; }
        return true;
      }
    }
    /* which query term each word of a line stands for */
    function termsAt(l, terms) {
      return toksOf(l).map(function (k) {
        for (var i = 0; i < terms.length; i++) {
          var t = terms[i];
          if (t.words[k.w] || (t.prefix && k.w.lastIndexOf(t.prefix, 0) === 0)) return i;
        }
        return -1;
      });
    }
    /* how many neighbouring pairs of the query's words stand side by side, in order, in the line */
    function pairs(l, terms) {
      var at = termsAt(l, terms), n = 0, seen = {};
      for (var j = 0; j + 1 < at.length; j++)
        if (at[j] >= 0 && at[j + 1] === at[j] + 1 && !seen[at[j]]) { seen[at[j]] = 1; n++; }
      return n;
    }
    /* a line's words, in order, as one string (for "the query is this heading, word for word") */
    function sameWords(l) { return l.sw != null ? l.sw : (l.sw = toksOf(l).map(function (t) { return t.w; }).join(' ')); }

    wordlike('a');   /* the table of letter pairs is built with the index, not on the first typo */
    return { plan: plan, needs: needs, score: score, spans: spans, fold: fold, pages: PAGES, written: written, common: common, vocab: VOCAB };
  }

  /* the result link the index tool worked out (x and xh, 11 December 2026): a string is an id alone (no mark);
     [id, prefix, k, m] is the range text link that marks the whole line: its first k words to its last m words */
  function landing(x, words) {
    if (typeof x === 'string') return x;
    if (!x || !x.length) return '';
    var enc = function (s) { return encodeURIComponent(s).replace(/-/g, '%2D'); }, w = words.split(' ');
    return x[0] + ':~:text=' + (x[1] ? enc(x[1]) + '-,' : '') + enc(w.slice(0, x[2]).join(' ')) +
           (x[3] ? ',' + enc(w.slice(w.length - x[3]).join(' ')) : '');
  }
  /* rule 11: a text link to a sentence: its first k words, with the words before it when it needs them */
  function directive(words, k, pre) {
    var enc = function (s) { return encodeURIComponent(s).replace(/-/g, '%2D'); };
    var w = words.split(' ');
    /* k < 0: the paragraph opens with a drop cap, so the link starts at the second word */
    var part = k < 0 ? w.slice(1, 1 - k) : w.slice(0, k);
    return ':~:text=' + (pre ? enc(pre) + '-,' : '') + enc(part.join(' '));
  }

  if (NODE) {
    if (typeof module === 'object' && module.exports) module.exports = { Engine: Engine, fold: fold, WORDS: WORDS };
    return;
  }

  /* ============================================================== the page */

  /* An old address with ?q= becomes #q= before anything else runs, so the words never reach the visit counter. */
  (function () {
    try {
      var u = new URL(location.href), q = u.searchParams.get('q');
      if (q === null) return;
      u.searchParams.delete('q');
      if (q.trim() && !/^#q=/.test(u.hash)) u.hash = 'q=' + encodeURIComponent(q);
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  })();

  var box = document.querySelector('[data-am-search], #am-search');
  if (!box || !window.fetch || !String.prototype.normalize || !window.URL) {
    if (box) box.removeAttribute('data-wait');
    return;
  }
  var indexUrl = new URL(box.getAttribute('data-index') || '/search-index.json', location.href);
  var siteRoot = new URL('./', indexUrl);
  /* one of Astra's icons (img/icons/<size>/<name>.png at the site root), shown at px CSS pixels, with the sizes a dense screen needs */
  function icon(name, px) {
    var base = new URL('img/icons/', siteRoot).href, W = [24, 32, 48, 64, 128];
    return '<img src="' + base + '24/' + name + '.png" srcset="' + W.map(function (w) { return base + w + '/' + name + '.png ' + w + 'w'; }).join(', ') +
      '" sizes="' + px + 'px" width="' + px + '" height="' + px + '" alt="">';
  }

  /* The one copy of the styles. Colours and type come from the page's own variables: the site map's names first,
     then the names in design/default.css, then plain values. */
  var STYLE = [
    '.am-search{position:relative;margin:0;max-width:none}',
    /* map mode (site map without #search): no field and no room kept for it; a quiet Search item ends the count line */
    '.am-search[data-map]{display:none}',
    '.ams-cl{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;column-gap:1.2rem;row-gap:0}',
    '.ams-cl > .ams-ct{flex:0 0 auto;max-width:100%;white-space:normal}',
    '.ams-open{display:inline-flex;align-items:baseline;gap:.4em;margin:0;padding:0;border:0;border-radius:0;background:none;font:inherit;font-variant-caps:inherit;letter-spacing:inherit;line-height:inherit;color:inherit;cursor:pointer;-webkit-appearance:none;appearance:none}',
    /* the magnifier and the X are Astra's ink icons (11 December 2026), in the boxes the drawn marks had; their grey at rest, and
       the X's ink under the hand, are the old marks' colours, given by the icon's opacity */
    '.ams-open img{flex:none;align-self:center;display:block;width:.9em;height:.9em;max-width:none;margin:0;padding:0;border:0;background:none;opacity:.6}',
    /* the tap area: 44 px tall and 8 px wider each side, drawn by an invisible layer that takes no room; only while the
       item can be used */
    '.ams-open,.ams-x,.ams-clear{-webkit-user-select:none;user-select:none}',      /* a finger that rests on a button does not mark its words (31 December 2026) */
    '.ams-open{position:relative}',
    '.ams-open:enabled::before{content:"";position:absolute;left:-8px;right:-8px;top:calc(50% - 22px);height:44px}',
    '@media (hover:hover){.ams-open:enabled:hover span{color:var(--ink,var(--c-ink,#111111));text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:.2em}}',
    '.ams-open:focus-visible{outline:2px solid var(--ink,var(--c-ink,#111111));outline-offset:2px}',
    '.am-search[data-wait]{display:block;visibility:hidden;min-height:calc(2.75rem + 2px)}',
    '.ams-label{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}',
    '.ams-form{display:flex;align-items:stretch;gap:.25rem;margin:0;max-width:42rem}',
    /* the Close-search X stands outside the field's box, to its right; on a phone the field gives it the room */
    '.ams-form.ams-has-x{max-width:calc(42rem + .25rem + max(2.75rem, 44px))}',
    '.ams-x{flex:0 0 max(2.75rem, 44px);display:flex;align-items:center;justify-content:center;min-height:44px;margin:0;padding:0;border:0;border-radius:0;background:none;color:var(--ink-faint,var(--c-grey,#666666));cursor:pointer;-webkit-appearance:none;appearance:none}',
    '.ams-x img{flex:none;display:block;width:.9rem;height:.9rem;max-width:none;margin:0;padding:0;border:0;background:none;opacity:.6}',
    '.ams-x:hover,.ams-x:focus-visible{color:var(--ink,var(--c-ink,#111111))}',
    '.ams-x:hover img,.ams-x:focus-visible img{opacity:1}',
    '@media (forced-colors:active){.ams-open img,.ams-x img,.ams-lens img{forced-color-adjust:none;background:#fff;opacity:1}}',
    '.ams-x:focus-visible{outline:2px solid var(--ink,var(--c-ink,#111111));outline-offset:-2px}',
    '.ams-row{box-sizing:border-box;flex:1 1 auto;min-width:0;display:flex;align-items:stretch;border:1px solid var(--ink-faint,var(--c-grey,#666666));background:var(--paper,var(--c-paper,#ffffff))}',
    '.ams-row:focus-within{border-color:var(--ink,var(--c-ink,#111111))}',
    'html:not([data-ptr]) .ams-row:focus-within{box-shadow:inset 0 0 0 1px var(--ink,var(--c-ink,#111111))}',
    '.ams-q{box-sizing:border-box;flex:1 1 auto;min-width:0;min-height:2.75rem;margin:0;padding:.45rem .7rem;border:0;border-radius:0;background:transparent;color:var(--ink,var(--c-ink,#111111));font:var(--w-regular,400) var(--t-body,1rem)/1.3 var(--serif);-webkit-appearance:none;appearance:none}',
    '.ams-q:focus,.ams-q:focus-visible{outline:none}',
    /* the glass in the field: its pupil rests unseen in the middle of the glass, 10.4px across and 10.7px down.
       The icon's square is 32px, so the glass itself fills the 26px. A screen too narrow
       for the glass, the words, the count and Clear leaves the glass out */
    '.ams-lens{position:relative;flex:none;align-self:center;width:26px;height:26px;margin:0 0 0 .5rem;cursor:text}',
    '.ams-lens img{display:block;width:32px;height:32px;max-width:none;margin:-3px;padding:0;border:0;background:none;opacity:.6}',
    '.ams-pupil{position:absolute;left:7.9px;top:8.2px;width:5px;height:5px;border-radius:50%;background:#c3261c;opacity:0}',
    '.ams-lens + .ams-q{padding-left:.35rem}',
    '@media (max-width:359px){.ams-lens{display:none}.ams-lens + .ams-q{padding-left:.7rem}}',
    '@media print{.ams-pupil{display:none}}',
    '.ams-q::placeholder{color:var(--ink-faint,var(--c-grey,#666666));opacity:1}',
    /* site map round 10 (Pundir, 22 December 2026): on the site map the help text has the count line's small capitals in a
       much lighter grey, and typed words have the map's small size (body size on a phone, where a smaller field zooms) */
    '.ams-map .ams-q::placeholder{color:var(--ink-ghost,var(--c-ink-ghost,#a8a8a8));font-variant-caps:small-caps;letter-spacing:var(--track-sc,.06em)}',
    '@media (min-width:641px) and (pointer:fine){.ams-map .ams-q{font-size:var(--t-small,.82rem)}}',
    '.ams-q::-webkit-search-cancel-button,.ams-q::-webkit-search-decoration{-webkit-appearance:none;appearance:none}',
    /* the count sits in the field, between the words and Clear: one short line that never pushes anything */
    '.ams-count{flex:0 0 auto;align-self:center;margin:0;padding:0 0 0 .6rem;white-space:nowrap;font:var(--w-regular,400) var(--t-small,.82rem)/1 var(--serif);font-variant-caps:small-caps;letter-spacing:var(--track-sc,var(--track-caps,.06em));color:var(--ink-faint,var(--c-grey,#666666))}',
    '.ams-count:empty{display:none}',
    '.ams-clear{flex:0 0 auto;min-width:2.75rem;margin:0;padding:0 .85rem;border:0;border-radius:0;background:transparent;color:var(--ink-faint,var(--c-grey,#666666));font:var(--w-regular,400) var(--t-small,.82rem)/1 var(--serif);font-variant-caps:small-caps;letter-spacing:var(--track-sc,var(--track-caps,.06em));cursor:pointer}',
    '.ams-clear[hidden]{display:none}',
    '.ams-clear:hover,.ams-clear:focus-visible{color:var(--ink,var(--c-ink,#111111))}',
    '.ams-clear:focus-visible{outline:2px solid var(--ink,var(--c-ink,#111111));outline-offset:-4px}',
    /* the line about the results (a correction, a partial match, no match): always under the field, always the same
       height, the height of the longest such line at this width; it is the field's own bottom margin */
    '.ams-note{box-sizing:border-box;max-width:42rem;overflow-y:auto;overscroll-behavior:contain;margin:0;padding:.5rem 0 .55rem;font:var(--w-regular,400) var(--t-small,.82rem)/1.45 var(--serif);color:var(--ink,var(--c-ink,#111111))}',
    '.ams-results{margin:0 0 var(--s4,2.6rem)}',
    '.ams-results[hidden]{display:none}',
    '.ams-groups{max-width:60rem;container:amr/inline-size}',
    /* results under the field (the wrong-address page): the column's width, and always one column */
    '.ams-under .ams-form,.ams-under .ams-note,.ams-under .ams-groups{max-width:none}',
    '.ams-under .ams-groups{container:none}',
    '.ams-results a{color:inherit;text-decoration:none}',
    '.ams-results a:focus-visible{text-decoration:underline;text-decoration-color:var(--ams-hover,currentColor);text-decoration-thickness:1px;text-underline-offset:.2em}',
    '@media (hover:hover){.ams-results a:hover{color:var(--ams-hover,inherit);text-decoration:underline;text-decoration-color:var(--ams-hover,currentColor);text-decoration-thickness:1px;text-underline-offset:.2em}}',
    '.ams-hit{background:none;color:inherit;font-weight:var(--w-bold,600)}',
    '@media (forced-colors:active){.ams-hit{forced-color-adjust:none;background:Mark;color:MarkText}}',
    '.ams-line,.ams-gh,.ams-ch,.ams-gk,.ams-note{overflow-wrap:anywhere}',
    '.ams-gh{margin:0;font:var(--w-regular,400) var(--t-lead,1.12rem)/var(--lh-head,1.25) var(--serif);text-wrap:balance;text-box:trim-start cap alphabetic}',
    '.ams-gk{margin:.2rem 0 0;font:var(--w-regular,400) var(--t-small,.82rem)/1.35 var(--serif);font-variant-caps:small-caps;letter-spacing:var(--track-sc,var(--track-caps,.06em));color:var(--ink-faint,var(--c-grey,#666666))}',
    '.ams-group{border-top:1px solid var(--rule,var(--c-hairline,#d9d9d9))}',
    '.ams-group:first-child{border-top:0}',
    '.ams-list{list-style:none;margin:0;padding:0}',
    '.ams-ch{font:var(--w-regular,400) var(--t-small,.82rem)/1.35 var(--serif);font-variant-caps:small-caps;letter-spacing:var(--track-sc,var(--track-caps,.06em))}',
    '.ams-results a.ams-ch{color:var(--ink-faint,var(--c-grey,#666666))}',
    '.ams-results a.ams-ch-hit{color:var(--ink,var(--c-ink,#111111))}',
    '.ams-line{font:var(--w-regular,400) var(--t-small,.82rem)/1.5 var(--serif)}',
    '.ams-more{display:block;margin:.2rem 0 0;padding:.3rem 0;border:0;background:none;color:var(--ink-faint,var(--c-grey,#666666));font:var(--w-regular,400) var(--t-small,.82rem)/1.35 var(--serif);text-decoration:underline;text-decoration-color:var(--ink-ghost,var(--c-ink-ghost,#a8a8a8));text-decoration-thickness:1px;text-underline-offset:.2em;cursor:pointer}',
    '.ams-more:hover,.ams-more:focus-visible{color:var(--ink,var(--c-ink,#111111));text-decoration-color:currentColor}',
    '@media (pointer:coarse){.ams-more{min-height:2.75rem}}',
    '@media (max-width:640px){.ams-form,.ams-form.ams-has-x,.ams-note,.ams-groups{max-width:none}}',
    /* C, the concordance: the article with its project number, as the site map draws it; each matching line a row,
       its chapter in a narrow middle column where there is room */
    '.ams-group{padding:1rem 0 1.05rem}',
    /* the project's number: the title's own size, in grey, on the title's first line, in a narrow fixed column so
       every title starts at the same place (11 December 2026) */
    '.amc-head{display:grid;grid-template-columns:1.9rem minmax(0,1fr);column-gap:.55rem;align-items:start}',
    '.amc-pn{font:var(--w-regular,400) var(--t-lead,1.12rem)/var(--lh-head,1.25) var(--serif);color:var(--ink-faint,var(--c-grey,#666666));text-align:right;white-space:nowrap;text-box:trim-start cap alphabetic}',
    /* the second part of a title in two parts starts on its own line, as on the site map (23 December 2026) */
    '.ams-t2{display:block}',
    '.amc-rows{margin:.7rem 0 0 2.45rem}',
    '.amc-row{padding:.3rem 0}',
    '.amc-row + .amc-row{border-top:1px solid var(--hairline,var(--c-hairline,#ececec))}',
    '.amc-row > .ams-ch{display:block;padding:0 0 .1rem}',
    '.amc-row > .amc-nil{display:none}',
    '.amc-row > .ams-line{display:block}',
    '@media (pointer:coarse){.amc-row{padding:.45rem 0}}',
    '@container amr (min-width:38rem){.ams-group{display:grid;grid-template-columns:minmax(0,16rem) minmax(0,1fr);column-gap:1.5rem;align-items:start}.amc-rows{margin:0}.amc-row:first-child{padding-top:0}.amc-row:first-child > *{text-box:trim-start cap alphabetic}}',
    '@container amr (min-width:54rem){.amc-row{display:grid;grid-template-columns:minmax(0,9rem) minmax(0,1fr);column-gap:1.25rem;align-items:baseline}.amc-row > .ams-ch,.amc-row > .amc-nil{display:block;grid-column:1;padding:0}.amc-row > .ams-line{grid-column:2}.amc-only > .ams-ch{grid-column:1 / -1}.ams-more{margin-left:10.25rem}}'
  ].join('\n');
  (function () {
    Array.prototype.slice.call(document.querySelectorAll('style')).forEach(function (s) {
      if (s.id !== 'ams-style' && /\/\* search begin/.test(s.textContent)) s.parentNode.removeChild(s);
    });
    if (document.getElementById('ams-style')) return;
    var s = document.createElement('style');
    s.id = 'ams-style';
    s.textContent = '/* search: written by site-map/search.js, the one copy of these styles */\n' + STYLE;
    (document.head || document.documentElement).appendChild(s);
  })();

  var E = null, loading = null, failed = false, modes = box.hasAttribute('data-modes'), opener = null, closer = null, pushed = false;
  var form, input, clear, note, count, live, out, results, spacer, hideEls = [], announceT = 0, runT = 0, pauseT = 0;
  var lens, pupil, glance = null, lastTotal = null;
  var gen = 0, SLICE = 8, lastQ = null, lastPlan = { terms: [], phrases: [] }, restore = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* ---- the field, drawn at once */
  function build() {
    form = el('form', 'ams-form');
    form.setAttribute('role', 'search');
    form.setAttribute('action', '');
    var label = el('label', 'ams-label', WORDS.label);
    label.setAttribute('for', 'ams-q');
    var row = el('div', 'ams-row');
    input = el('input', 'ams-q');
    input.id = 'ams-q';
    input.type = 'text';   /* not 'search': WebKit would draw its own clear mark beside Clear */
    input.setAttribute('inputmode', 'search');
    input.name = 'q';
    input.placeholder = WORDS.placeholder;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('enterkeyhint', 'search');
    clear = el('button', 'ams-clear', WORDS.clear);
    clear.type = 'button';
    clear.hidden = true;
    count = el('span', 'ams-count');
    count.setAttribute('aria-hidden', 'true');   /* the live line says the same words */
    note = el('p', 'ams-note');
    note.setAttribute('aria-hidden', 'true');
    /* the magnifying glass in the site map's field (23 December 2026). look() moves its red pupil. */
    if (modes) {
      lens = el('span', 'ams-lens');
      lens.setAttribute('aria-hidden', 'true');
      /* its own address: Chrome gives one picture to all the glasses on a page from its store, and the band's glass turned lighter */
      lens.innerHTML = icon('am-search', 32).replace(/\.png/g, '.png?field');
      pupil = lens.appendChild(el('span', 'ams-pupil'));
      lens.addEventListener('mousedown', function (e) { e.preventDefault(); input.focus(); });
      row.appendChild(lens);
    }
    row.appendChild(input);
    row.appendChild(count);
    row.appendChild(clear);
    form.appendChild(label);
    form.appendChild(row);
    live = el('p', 'ams-label');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    box.appendChild(form);
    box.appendChild(note);
    box.appendChild(live);
    /* the results: the lines about them, then the groups; one region for screen readers */
    out = el('div', 'ams-results');
    out.hidden = true;
    out.setAttribute('role', 'region');
    out.setAttribute('aria-label', WORDS.results);
    results = el('div', 'ams-groups');
    out.appendChild(results);
    spacer = el('div', 'ams-hold');
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.display = 'none';
    box.appendChild(out);
    box.appendChild(spacer);
    box.removeAttribute('data-wait');
    box.hidden = false;

    /* map mode and search mode (a page whose box has data-modes: the site map) */
    if (!box.getAttribute('data-results')) box.classList.add('ams-under');
    if (modes) {
      box.classList.add('ams-map');
      opener = el('button', 'ams-open');
      opener.type = 'button';
      opener.innerHTML = icon('am-search', 15);
      opener.appendChild(el('span', '', WORDS.search.toLowerCase()));
      /* the X closes search: the map comes back, the query and the address's #search or #q= go */
      closer = el('button', 'ams-x');
      closer.type = 'button';
      closer.setAttribute('aria-label', WORDS.close);
      closer.innerHTML = icon('am-close', 17);
      inkClose(closer, closer.firstChild);
      form.appendChild(closer);
      form.classList.add('ams-has-x');
      closer.addEventListener('click', closeSearch);
      /* the item ends the line named by data-modes (the site map's count line), in its own type and grey */
      var line = box.getAttribute('data-modes') && document.querySelector(box.getAttribute('data-modes'));
      if (line) {
        var ct = el('span', 'ams-ct');
        while (line.firstChild) ct.appendChild(line.firstChild);
        line.appendChild(ct);
        line.classList.add('ams-cl');
        line.appendChild(opener);
      } else box.insertBefore(opener, box.firstChild);
      setMode(wantSearch());
      opener.addEventListener('click', openSearch);
      /* the magnifying glass in the band, on this page: the field comes into view and gets the focus, and words in it stay. As a plain
         link it did nothing a reader could see once the page was scrolled (23 December 2026) */
      document.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a.am-band-btn[href$="#search"]');
        if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        closeMenus();
        openSearch();
        var r = form.getBoundingClientRect(), band = document.querySelector('.am-band'), h = band ? band.offsetHeight : 0;
        if (r.top < h + 8 || r.bottom > innerHeight) jumpTo(Math.max(0, scrollY + r.top - h - 16));
      });
      /* a link to this page with no fragment (the menu's Site map): back to the map, with no load */
      document.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a[href]');
        if (!a || box.contains(a)) return;
        var u = new URL(a.href, location.href);
        /* the menu's link may carry #from-menu, for the small map beside the title (build_site_map.py); here it is a plain link */
        if (u.pathname !== location.pathname || u.search !== location.search || (u.hash && u.hash !== '#from-menu')) return;
        e.preventDefault();
        closeMenus();
        if (searching()) closeSearch();
      });
    }

    input.addEventListener('input', function () {
      need();
      clear.hidden = !input.value;
      clearTimeout(runT); clearTimeout(pauseT);
      runT = setTimeout(function () { update(false); }, 60);
      pauseT = setTimeout(function () { update(true); }, PAUSE);
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearTimeout(runT); clearTimeout(pauseT);
      update(true, true);
      /* Enter keeps the focus in the field. On a touch screen it closes the keyboard, as its Search key promises. */
      /* the blur can shrink the page (a page may make itself taller while the field has the focus): the hold keeps
         the reader's place */
      if (matchMedia('(pointer: coarse)').matches) { stick(); hold(function () { input.blur(); }); }
    });
    input.addEventListener('keydown', function (e) {
      need();
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (input.value) { e.preventDefault(); input.value = ''; update(true); }
        else if (modes) { e.preventDefault(); closeSearch(); }   /* Escape on an empty field: back to the map */
      } else if (e.key === 'ArrowDown') {
        var first = out.hidden ? null : results.querySelector('a[href]');
        if (first) { e.preventDefault(); first.focus(); }
      }
    });
    input.addEventListener('pointerdown', need);
    /* leaving the field (a tap elsewhere) must not move the page either */
    box.addEventListener('focusout', function () { if (!out.hidden || spacer.style.display !== 'none') { stick(); hold(function () {}); } });
    /* a page may give up height a moment after the field loses the focus (the wrong-address page keeps a taller
       block while the field has the focus, and lets it go one task later): for half a second the place is held
       against any scroll the reader did not make */
    addEventListener('scroll', function () {
      if (stickY == null) return;
      if (Date.now() > stickUntil) { stickY = null; return; }
      if (Math.abs(scrollY - stickY) > 0.5) { var y = stickY; hold(function () {}, y); jumpTo(y); }
    }, { passive: true });
    ['touchstart', 'wheel', 'keydown', 'pointerdown'].forEach(function (t) { addEventListener(t, function () { if (Date.now() - stuckAt > 50) stickY = null; }, { passive: true, capture: true }); });
    out.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); input.value = ''; update(true); input.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      var list = Array.prototype.slice.call(results.querySelectorAll('a[href], button'));
      var i = list.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      if (e.key === 'ArrowUp' && i === 0) { input.focus(); return; }
      list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
    });
    /* the reader's place in the results, kept for Back: the result at the top of the screen and how far down it sits */
    out.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a[href]')) { keepPlace(); keptAt = Date.now(); } }, true);
    clear.addEventListener('click', function () { input.value = ''; update(true); input.focus(); });
    /* On a phone held upright the keyboard covers the lower half of the screen, so the reader's own tap on the field
       brings it to the top. Nothing else scrolls the page: not a key, not Clear, not a focus the script gives back,
       and never where the page has two columns (720 px and wider), where the field already shows above the keyboard
       line and a scroll would cut the drawing beside the words. */
    var tapAt = 0;
    var had = false;   /* arriving at #search the field already has the focus, so no focus event follows the tap: the click does the work, and a swipe has no click */
    input.addEventListener('pointerdown', function (e) { if (e.pointerType !== 'mouse') { tapAt = Date.now(); had = document.activeElement === input; } });
    input.addEventListener('click', function () { if (had && phone()) { had = false; setTimeout(toTop, 350); } });
    input.addEventListener('focus', function () {
      need();
      if (Date.now() - tapAt > 1000 || !phone()) return;
      tapAt = 0;
      setTimeout(toTop, 350);
    });
    addEventListener('popstate', function () { fromAddress(); applyMode(); });
    /* the menu's Search row on this page only changes the fragment: search mode, the focus in the field */
    addEventListener('hashchange', function () { fromAddress(); applyMode(); if (modes && location.hash === '#search') { closeMenus(); input.focus({ preventScroll: true }); } });
    /* the place the reader saw when they chose a result wins over the place at the moment the page goes (a phone
       can still scroll a little between the two) */
    addEventListener('pagehide', function () { if (Date.now() - keptAt > 5000) keepPlace(); });
    addEventListener('scroll', function () { lastTop = null; }, { passive: true });
    /* a phone turned on its side, or a window resized: keep the field where the reader had it */
    var w0 = innerWidth;
    addEventListener('resize', function () {
      fitPlaceholder();
      if (!out.hidden) hold(reserve); else reserve();
      if (innerWidth === w0) return;
      w0 = innerWidth;
      var focused = document.activeElement === input, was = fieldWas;
      setTimeout(function () {
        if (focused && phone()) toTop(true);
        else if (was !== null && (focused || !out.hidden)) {
          var r = box.getBoundingClientRect();
          if (r.top < 0 || r.bottom > innerHeight) jumpTo(Math.max(0, scrollY + r.top - Math.min(was, 8)));
        }
        hold(function () {});
      }, 300);
    });
    addEventListener('scroll', noteField, { passive: true });
    fitPlaceholder();
    /* the text size can change without a resize (a reader's larger text, a late font): measure again then */
    if (window.ResizeObserver) new ResizeObserver(function () { fitPlaceholder(); }).observe(input);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fitPlaceholder(); reservedFor = -1; if (out.hidden) reserve(); else hold(reserve); });
    reserve();
    noteField();
  }
  /* ---- the two modes of the site map: the map with a Search button, or the field with the focus */
  function wantSearch() { return location.hash === '#search' || /^#q=/.test(location.hash); }
  function searching() { return !modes || !box.hasAttribute('data-map'); }
  function setMode(on) {
    if (!modes) return;
    if (on) box.removeAttribute('data-map'); else box.setAttribute('data-map', '');
    /* in search mode the item stays in the count line's own grey (site map round 10, 22 December 2026) */
    if (on) opener.setAttribute('data-on', ''); else opener.removeAttribute('data-on');
    opener.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (on) reserve();
  }
  function closeMenus() {
    try { Array.prototype.forEach.call(document.querySelectorAll('[popover]'), function (p) { if (p.matches(':popover-open')) p.hidePopover(); }); } catch (e) {}
  }
  /* the address decides the mode (a load, Back, Forward, the menu's Search) */
  function applyMode(load) {
    if (!modes) return;
    var on = wantSearch(), was = searching(), inBox = box.contains(document.activeElement);
    if (on && !was) pushed = !load;
    setMode(on);
    if (on && (load || !was)) { closeMenus(); need(); input.focus(load ? undefined : { preventScroll: true }); }
    if (!on && was && inBox) opener.focus({ preventScroll: true });
  }
  function openSearch() {
    if (searching()) { input.focus({ preventScroll: true }); return; }
    try { history.pushState(history.state, '', location.pathname + location.search + '#search'); pushed = true; } catch (e) {}
    setMode(true);
    input.focus({ preventScroll: true });
    need();
  }
  /* Escape on an empty field, or the menu's Site map: the field gives way to the Search button again */
  function closeSearch() {
    if (input.value) { input.value = ''; update(true); }
    if (pushed && wantSearch()) { pushed = false; history.back(); return; }
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) {}
    setMode(false);
    opener.focus({ preventScroll: true });
  }
  var lastTop = null, fieldWas = null, keptAt = 0, stickY = null, stickUntil = 0, stuckAt = 0;
  function stick() { stickY = scrollY; stickUntil = Date.now() + 500; stuckAt = Date.now(); }
  /* where the field sits on screen while it is in view (null when it is not) */
  function noteField() {
    var r = box.getBoundingClientRect();
    fieldWas = r.top >= -2 && r.bottom <= innerHeight + 2 ? r.top : null;
  }
  /* a phone held upright: a touch screen narrower than 720 px, where pages have one column */
  function phone() { return matchMedia('(pointer: coarse)').matches && innerWidth < 720; }
  /* room: a height kept free above the field, for the band at the top of the page (22 December 2026) */
  function toTop(force, room) {
    room = room || 0;
    var r = box.getBoundingClientRect(), vv = window.visualViewport, h = vv ? vv.height : innerHeight;
    if (force || r.top < 8 || r.top > h * 0.35) {
      var y = Math.max(0, scrollY + r.top - 8 - room);
      /* no picture is left cut by the top of the screen: a drawing above the field that the scroll would cut goes
         out of view whole (the scroll goes on to its foot), so only whole pictures, or none, stay in view */
      var fieldTop = scrollY + r.top;
      Array.prototype.forEach.call(document.querySelectorAll('img, svg, picture, canvas, video'), function (e) {
        if (box.contains(e)) return;
        var q = e.getBoundingClientRect();
        if (q.height < 40 || q.width < 40) return;
        var top = scrollY + q.top, bottom = scrollY + q.bottom;
        if (bottom <= fieldTop + 1 && top < y + room && bottom > y + room) y = Math.max(0, Math.ceil(bottom) - room);
      });
      if (Math.abs(y - scrollY) < 1) return;
      hold(function () {}, y);
      jumpTo(y);
    }
  }
  /* 22 December 2026: a reader who arrives from another page at #search or #q= finds the field at the top of the window,
     under the band. It happens on arrival alone. Back, Forward and a reload keep the reader's own place, and Search
     pressed on the map itself does not move the page. Fonts and pictures that come late can shift the field, so it is
     set again when they are in, unless the reader has touched the page or pressed a key by then. */
  function arrive() {
    if (!modes || !wantSearch() || restore) return;
    var nav = window.performance && performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
    /* results that come back with no place kept have no other place to go to, so they open at the field too */
    if (nav && nav.type !== 'navigate' && !fromHash()) return;
    var band = document.querySelector('.am-band'), over = false;
    var go = function () {
      if (over) return;
      toTop(true, band ? band.offsetHeight : 0);
      /* the band hides on a scroll down; its own focusin listener brings it back, once its scroll listener has run */
      if (band) requestAnimationFrame(function () { requestAnimationFrame(function () { band.dispatchEvent(new Event('focusin')); }); });
    };
    ['touchstart', 'wheel', 'keydown', 'pointerdown'].forEach(function (t) { addEventListener(t, function () { over = true; }, { passive: true, capture: true, once: true }); });
    go();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go);
    if (document.readyState !== 'complete') addEventListener('load', function () { requestAnimationFrame(function () { go(); over = true; }); });
  }
  /* a placeholder that does not fit (large text on a phone) gives way to a shorter one */
  function fitPlaceholder() {
    if (!input) return;
    var cs = getComputedStyle(input), c = fitPlaceholder.c || (fitPlaceholder.c = document.createElement('canvas').getContext('2d'));
    c.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    var room = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    /* small capitals are wider than small letters: the site map measures capitals and takes most of their width */
    var wide = modes ? c.measureText(WORDS.placeholder.toUpperCase()).width * 0.9 : c.measureText(WORDS.placeholder).width;
    var help = wide <= room ? WORDS.placeholder : WORDS.placeholderShort;
    input.placeholder = modes ? help.toLowerCase() : help;
  }

  /* Nothing moves because a letter is typed. Every change to the results runs inside hold(): the page keeps its
     scroll position, and when the page has become too short to keep it, a spacer under the results makes up the
     difference, exactly, and no more. y is the position to keep (the present one when not given). */
  function hold(fn, y) {
    var root = document.documentElement, y0 = y == null ? scrollY : y;
    /* first a spacer tall enough for any change, so the page never becomes too short, even for a moment */
    var h = y0 + root.clientHeight;
    setHold(h);
    fn();
    /* then cut it to what the position needs. A spacer of no height is taken out of the page (display none), so it
       never changes the map; when it shows, margins next to it stop collapsing, so the cut is checked and redone */
    for (var i = 0; i < 6; i++) {
      var max = root.scrollHeight - root.clientHeight, d = 0;
      if (max < y0 - 0.5) d = Math.ceil(y0 - max);
      else if (h > 0 && max - y0 >= 1) d = -Math.min(h, Math.floor(max - y0));
      if (!d) break;
      h += d;
      setHold(h);
    }
    if (y == null && Math.abs(scrollY - y0) > 0.5) jumpTo(y0);
  }
  function setHold(h) {
    spacer.style.display = h > 0 ? 'block' : 'none';
    spacer.style.height = Math.max(0, h) + 'px';
  }
  /* scroll at once, whatever scroll-behavior the page sets */
  function jumpTo(y) {
    try { scrollTo({ top: y, left: scrollX, behavior: 'instant' }); } catch (e) { scrollTo(scrollX, y); }
  }

  /* ---- the index: loaded when the reader comes to the field */
  function need() {
    if (E || loading) return loading;
    var opts = { credentials: 'same-origin' };
    loading = fetch(indexUrl.href, opts).then(function (r) {
      if (!r.ok) throw new Error('index ' + r.status);
      return r.json();
    }).then(function (data) {
      E = Engine(data);
      E.pages.forEach(function (p) { p.url = new URL(p.url, siteRoot).href; });
      /* one search and one group drawn off screen while the page is idle, so the first real keystroke is as quick
         as the rest */
      (window.requestIdleCallback || function (f) { setTimeout(f, 50); })(function () {
        if (input.value) return;
        ['th', 'toddler poem', 'the'].forEach(function (q) { var pl = E.plan(q, true), r = E.score(pl); lastPlan = pl; if (r.groups.length) group(r.groups[0]); });
        lastPlan = { terms: [], phrases: [] };
      });
      failed = false;
      lastQ = null;
      if (input.value) update(true, false, true);
    }).catch(function () {
      failed = true; loading = null;
      if (input.value.trim().length >= MIN_CHARS) showState(WORDS.failed);
    });
    return loading;
  }

  /* ---- the glass looks for a lost result (23 December 2026). When a finished search has nothing and the finished search before it had
     something, a red pupil looks left, then right, and is gone in 440ms. total is the number of results, or null when the field starts
     again: Clear, Close, too few letters, a failed load, or a query that the address brings back. */
  function look(total) {
    var lost = lastTotal > 0 && total === 0;
    lastTotal = total;
    if (total !== 0 && glance) { glance.cancel(); glance = null; }
    if (!lost || !pupil || !pupil.animate || matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) return;
    glance = pupil.animate([
      { opacity: 0, transform: 'none' }, { opacity: 1, transform: 'translateX(-4px)', offset: .23 }, { opacity: 1, transform: 'translateX(-4px)', offset: .39 },
      { opacity: 1, transform: 'translateX(4px)', offset: .64 }, { opacity: 1, transform: 'translateX(4px)', offset: .8 }, { opacity: 0, transform: 'none' }
    ], { duration: 440, easing: 'ease-in-out' });
  }
  /* One small move for an icon under the hand (23 December 2026, after Astra's Icons in Motion). It plays once when a mouse comes onto the
     control or the keyboard reaches it. It stops at a press, a key, a click, or when the pointer or the focus leaves. A finger gets no
     move, and a reader who asks for less motion gets none. The page's own icon is hidden while pieces of the same picture move in its place.
     part: [the piece as a clip-path, how it stands at t (0 to 1, a CSS transform), the point it turns about]. */
  function inkMoves(btn, img, ms, parts) {
    var layer = null, calm = matchMedia('(prefers-reduced-motion: reduce)'), forced = matchMedia('(forced-colors: active)');
    function stop() { if (!layer) return; layer.remove(); layer = null; img.style.visibility = ''; }
    function go() {
      if (layer || calm.matches || forced.matches || !img.animate || !img.complete || !img.naturalWidth) return;
      var css = getComputedStyle(img), dim = css.opacity;
      layer = document.createElement('span');
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:absolute;left:0;top:0;margin:0;pointer-events:none;width:' + css.width + ';height:' + css.height + ';opacity:' + dim + ';transition:' + css.transition;
      parts.forEach(function (q) {
        var piece = img.cloneNode();
        piece.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;margin:0;opacity:1;transition:none;clip-path:' + q[0] + ';transform-origin:' + (q[2] || '50% 50%');
        layer.appendChild(piece);
      });
      img.parentNode.appendChild(layer);
      var a = img.getBoundingClientRect(), b = layer.getBoundingClientRect(), mine = layer, by = '', d = window.devicePixelRatio || 1;
      /* Firefox puts a turned or scaled picture on whole CSS pixels and a still one on whole pixels of the screen: this is the way back */
      function n(v) { return Math.round(v * d) / d - Math.round(v); }
      if (CSS.supports('-moz-appearance', 'none') && (n(a.left) || n(a.top))) by = 'translate(' + n(a.left) + 'px,' + n(a.top) + 'px) rotate(.01deg) ';
      layer.style.left = a.left - b.left + 'px';
      layer.style.top = a.top - b.top + 'px';
      layer.style.opacity = '1';
      img.style.visibility = 'hidden';
      parts.forEach(function (q, i) {
        var frames = [];
        for (var k = 0; k <= 24; k++) frames.push({ transform: by + q[1](k / 24) });
        var run = mine.children[i].animate(frames, { duration: ms, fill: 'forwards' });
        if (!i) run.onfinish = function () { if (layer === mine) stop(); };
      });
    }
    btn.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse' && !e.buttons && matchMedia('(hover: hover)').matches) go(); });
    btn.addEventListener('focus', function () {
      /* a moment later: the page may move the focus itself before it notes that the reader is on the keyboard */
      requestAnimationFrame(function () { if (btn.matches(':focus-visible') && !document.documentElement.hasAttribute('data-ptr')) go(); });
    });
    ['pointerleave', 'pointerdown', 'keydown', 'click', 'blur'].forEach(function (t) {
      /* the pointer also leaves the pieces inside: that is no reason to stop */
      btn.addEventListener(t, function (e) { if (t !== 'pointerleave' || e.target === btn) stop(); }, true);
    });
    return stop;
  }
  /* up from a to b, down from b to c, softly */
  function inkBeat(t, a, b, c) {
    function rise(p, q) { return .5 - .5 * Math.cos(Math.PI * Math.min(1, Math.max(0, (t - p) / (q - p)))); }
    return rise(a, b) - rise(b, c);
  }
  /* Close: the two strokes fold into one line and open again. Folded, a stroke is drawn a little thicker: a thin slanted line of a picture
     turned level goes grey, and this keeps the weight of its ink */
  function inkClose(btn, img) {
    function stroke(j) { return function (t) { var h = inkBeat(t, 0, .46, 1); return 'rotate(' + j * 45 * (1 - h) + 'deg) scale(' + (1 - .226 * h) + ',' + (1 + .4 * h) + ') rotate(' + -j * 45 + 'deg)'; }; }
    return inkMoves(btn, img, 310, [
      ['polygon(0 93.5%,0 100%,6.5% 100%,100% 6.5%,100% 0,93.5% 0)', stroke(-1)],
      ['polygon(0 0,0 6.5%,93.5% 100%,100% 100%,100% 93.5%,6.5% 0)', stroke(1)]]);
  }

  /* ---- the address: the query lives in its fragment, #q=... */
  function fromHash() {
    var m = /^#q=([^&]*)/.exec(location.hash);   /* the query ends at "&", as in an address's query string */
    if (!m) return '';
    try { return decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { return ''; }
  }
  function update(final, enter, again) {
    var q = input.value;
    clear.hidden = !q;
    var want = fold(q).replace(/\s+/g, '').length >= MIN_CHARS ? q : '';
    /* after Enter the last word is finished: the address keeps a space after it, so a reload, Back or a shared link
       gives the same answer */
    if (want && enter && !/\s$/.test(want)) want += ' ';
    /* the address is written when typing pauses (and on Enter, Clear and Escape), not at every key */
    if (final && fromHash() !== want) {
      var keep = /^#q=/.test(location.hash) ? (modes ? '#search' : '') : location.hash;
      try { history.replaceState(history.state, '', location.pathname + location.search + (want ? '#q=' + encodeURIComponent(want) : keep)); } catch (e) {}
    }
    if (final) try { history.scrollRestoration = want ? 'manual' : 'auto'; } catch (e) {}
    run(q, final, enter, again);
  }
  function fromAddress() {
    var q = fromHash();
    if (q === input.value) return;
    look(null);
    input.value = q;
    clear.hidden = !q;
    if (q) need();
    run(q, true);
    /* a link to a place on the page ("#p3") while results showed: the map is back now, so go to the place */
    if (!q && location.hash.length > 1) {
      var t = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (t) t.scrollIntoView();
    }
  }

  /* ---- running a query: the typo search is cut into slices of about 8 ms, so a key never waits on it */
  function sliced(my, steps, done) {
    var i = 0;
    function go() {
      if (my !== gen) return;
      var t0 = performance.now();
      while (i < steps.length) { steps[i++](); if (performance.now() - t0 > SLICE) break; }
      setTimeout(i < steps.length ? go : function () { if (my === gen) done(); }, 0);
    }
    setTimeout(go, 0);
  }
  function run(q, final, enter, again) {
    var f = fold(q).trim() + (/\s$/.test(q) ? ' ' : '') + (final ? '|f' : '') + (enter ? '|e' : '');
    if (f === lastQ && !enter && !again) return;
    lastQ = f;
    var my = ++gen;
    if (fold(q).replace(/\s+/g, '').length < MIN_CHARS) { clearAll(); return; }
    if (!E) { if (failed) showState(WORDS.failed); else showState(WORDS.wait); return; }
    sliced(my, E.needs(q, final, !!enter), function () {
      var pl = E.plan(q, final, !!enter);
      /* While a word is being typed and it matches nothing yet, it is left out (the list shows the other words), or,
         when it is the only word, the list empties quietly, with no line: the pause then only adds (a correction, or
         a line), and never takes away what the reader was reading */
      if (!final && !pl.terms.length) { setTimeout(function () { quiet(my); }, 0); return; }
      var res = pl.terms.length ? E.score(pl) : { groups: [], T: 0 };
      if (!final && !res.groups.length) { setTimeout(function () { quiet(my); }, 0); return; }
      setTimeout(function () { draw(my, pl, res, enter, final); }, 0);   /* the drawing in a task of its own */
    });
  }
  function quiet(my) {
    if (my !== gen) return;
    hold(function () { results.textContent = ''; show(true); say('', '', false, false); });
    out.setAttribute('data-state', 'done');
  }
  function clearAll() {
    look(null);
    hold(function () {
      results.textContent = '';
      show(false);
      say('', '');
    });
    out.removeAttribute('data-state');
  }
  function showState(text) {
    look(null);
    hold(function () {
      results.textContent = '';
      show(true);
      say(text, '');
    });
  }

  /* draw the results: the first group now, the rest two at a time, so no step lays out the whole list (all at once
     when Back brings the reader to a place further down) */
  function draw(my, pl, res, enter, final) {
    if (my !== gen) return;
    lastPlan = pl;
    var groups = res.groups, total = 0;
    groups.forEach(function (g) { total += g.hits.length || 1; });
    if (final !== false) look(total);
    var steps = [];
    for (var i = 0; i < groups.length; i += i ? 2 : 1) (function (part) {
      steps.push(function () {
        var frag = document.createDocumentFragment();
        part.forEach(function (g) { frag.appendChild(group(g)); });
        results.appendChild(frag);
      });
    })(groups.slice(i, i + (i ? 2 : 1)));
    var first = total && pl.fixed ? WORDS.showing(pl.shown) : '';
    var loose = !total ? '' : pl.lost ? WORDS.closest : res.T < 2 ? '' : !res.all ? WORDS.closest : !res.whole ? WORDS.chapters : '';
    /* the lines about a loose match wait for the pause: nothing is said about a word that is still being typed */
    if (loose && final !== false) first = (first ? first + ' ' : '') + loose;
    var many = pl.words > 1 || pl.phrases.length > 0;
    out.setAttribute('data-state', 'drawing');
    hold(function () {
      results.textContent = '';
      if (steps.length) steps.shift()();
      if (restore) while (steps.length) steps.shift()();
      show(true);
      if (total === 0) say(many ? WORDS.noneMany : WORDS.none, '', enter, final);
      else say(first, total === 1 ? WORDS.one : WORDS.many(total), enter, final);
    });
    if (restore) backToPlace();
    drawRest(my, steps);
  }
  function drawRest(my, steps) {
    if (!steps.length) { out.setAttribute('data-state', 'done'); return; }
    setTimeout(function () { if (my !== gen) return; hold(function () { steps.shift()(); }); drawRest(my, steps); }, 16);
  }

  var gid = 0;
  /* C, the concordance. The article's name, with its project's number, stands in the left column; each matching line is a row on the right,
     its chapter (small capitals) in a narrow column before it, written once for a run of lines in one chapter. */
  function group(g) {
    var sec = el('div', 'ams-group');
    sec.setAttribute('data-page', g.p.id);
    /* the project's number, large, beside the title, as on the site map (none for a page outside the projects) */
    var art = el('div', 'amc-art'), head = el('div', 'amc-head'), tw = el('div', 'amc-tw'), h = el('h2', 'ams-gh');
    var pn = el('span', 'amc-pn'), nm = /^([0-9]+)(.*)$/.exec(g.p.num || '');
    pn.setAttribute('aria-hidden', 'true');
    if (nm) { pn.appendChild(document.createTextNode(nm[1])); if (nm[2]) pn.appendChild(el('span', 'amc-pl', nm[2])); }
    head.appendChild(pn);
    head.appendChild(tw);
    art.appendChild(head);
    h.id = 'ams-g' + (++gid);
    var a = el('a');
    a.href = g.p.url;
    /* 23 December 2026: tbreak is the place where a title's second part starts (tb in the index; 0 for a title in one part) */
    var ts = E.spans(g.p.ftitle, lastPlan), tb = g.p.tbreak;
    marked(a, tb ? g.p.title.slice(0, tb) : g.p.title, ts, false);
    if (tb) {
      var t2 = el('span', 'ams-t2');
      marked(t2, g.p.title.slice(tb), ts.map(function (s) { return [s[0] - tb, s[1] - tb]; }), false);
      a.appendChild(t2);
    }
    h.appendChild(a);
    tw.appendChild(h);
    if (g.p.context) {
      var k = el('p', 'ams-gk');
      marked(k, g.p.context, E.spans(fold(g.p.context), lastPlan), false);
      tw.appendChild(k);
    }
    sec.appendChild(art);
    if (!g.hits.length) return sec;
    var body = el('div', 'amc-rows'), list = el('ol', 'ams-list'), cap = g.hits.length <= SHOWN + 2 ? g.hits.length : SHOWN;
    body.appendChild(list);
    var st = { key: null };
    for (var i = 0; i < cap; i++) put(list, g.p, g.hits[i], st);
    sec.appendChild(body);
    var rest = g.hits.length - cap;
    if (rest > 0) {
      var more = el('button', 'ams-more', WORDS.more(rest));
      more.type = 'button';
      more.addEventListener('click', function () {
        var before = list.querySelectorAll('a').length;
        hold(function () { for (var i = cap; i < g.hits.length; i++) put(list, g.p, g.hits[i], st); more.remove(); });
        sec.setAttribute('data-open', '');
        var first = list.querySelectorAll('a')[before];
        if (first) first.focus();
      });
      body.appendChild(more);
    }
    return sec;
  }
  function chLink(p, ch, l, own) {
    var a = el('a', own ? 'ams-ch ams-ch-hit' : 'ams-ch');
    a.href = p.url + (ch.link ? '#' + ch.link : '');
    marked(a, ch.t, own ? E.spans(l.f, lastPlan) : [], false);
    return a;
  }
  function put(list, p, hit, st) {
    var l = hit.l, own = l.head && !l.ch, ch = own ? { t: l.t, link: l.frag, i: 'h' + l.at } : l.ch;
    var key = ch ? (own ? 'h' + l.at : 'h' + ch.i) : 'top', fresh = key !== st.key;
    st.key = key;
    var same = !own && ch && fold(l.t).trim() === fold(ch.t).trim();
    if ((own || same) && !fresh) return;
    var li = el('li', 'amc-row');
    if (own || same) { li.className = 'amc-row amc-only'; li.appendChild(chLink(p, ch, l, own)); list.appendChild(li); return; }
    li.appendChild(fresh && ch ? chLink(p, ch, l, false) : el('span', 'amc-nil'));
    var a2 = el('a', 'ams-line');
    a2.href = p.url + (l.frag ? '#' + l.frag : '');
    marked(a2, l.t, E.spans(l.f, lastPlan), true);
    li.appendChild(a2);
    list.appendChild(li);
  }
  /* text with the matched words marked, cut around the first match when it is long */
  function marked(parent, text, sp, cut) {
    var from = 0, to = text.length, pre = '', post = '';
    if (cut && text.length > SNIP && sp.length) {
      from = Math.max(0, sp[0][0] - 70);
      if (from > 0) { var sp1 = text.indexOf(' ', from); from = sp1 >= 0 && sp1 < sp[0][0] ? sp1 + 1 : from; pre = '\u2026'; }
      to = Math.min(text.length, from + SNIP);
      if (to < text.length) { var sp2 = text.lastIndexOf(' ', to); to = sp2 > sp[0][1] ? sp2 : to; post = '\u2026'; }
    }
    if (pre) parent.appendChild(document.createTextNode(pre));
    var at = from;
    sp.forEach(function (s) {
      var a = Math.max(s[0], from), b = Math.min(s[1], to);
      if (b <= a) return;
      if (a > at) parent.appendChild(document.createTextNode(text.slice(at, a)));
      parent.appendChild(el('mark', 'ams-hit', text.slice(a, b)));
      at = b;
    });
    if (at < to) parent.appendChild(document.createTextNode(text.slice(at, to)));
    if (post) parent.appendChild(document.createTextNode(post));
  }

  /* The line about the results sits under the field and keeps one height from the moment the field is drawn, the
     height of the longest usual line at this width (a correction of one long word with the partial-match sentence,
     the failure line, the no-match line), so nothing under it ever moves when a line comes or goes. The height is
     fixed, not a minimum: a longer line (a correction of several words) scrolls inside it and never pushes the list. The count is in
     the field itself. */
  var reservedFor = -1;
  function reserve() {
    var w = note.clientWidth;
    if (!w || w === reservedFor) return;
    reservedFor = w;
    var m = note.cloneNode(false), most = 0;
    m.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;min-height:0;width:' + w + 'px';
    box.appendChild(m);
    [WORDS.showing('consciousness') + ' ' + WORDS.closest, WORDS.showing('consciousness') + ' ' + WORDS.chapters, WORDS.closest,
     WORDS.failed, WORDS.noneMany, WORDS.wait].forEach(function (t) {
      m.textContent = t;
      most = Math.max(most, m.getBoundingClientRect().height);
    });
    box.removeChild(m);
    note.style.height = Math.ceil(most) + 'px';
  }
  function show(on) {
    out.hidden = !on;
    if (on) reserve();
    hideEls.forEach(function (e) {
      if (on) { if (!e.hasAttribute('data-ams-was')) { e.setAttribute('data-ams-was', e.hidden ? '1' : '0'); e.hidden = true; } }
      else if (e.hasAttribute('data-ams-was')) { e.hidden = e.getAttribute('data-ams-was') === '1'; e.removeAttribute('data-ams-was'); }
    });
  }
  /* The lines show at once. A screen reader hears them once typing pauses (at once after Enter). */
  function say(first, text, now, final) {
    note.textContent = first;
    note.scrollTop = 0;
    count.textContent = text;
    clearTimeout(announceT);
    var all = (first ? first + ' ' : '') + text;
    if (!all.trim()) { live.textContent = ''; return; }
    /* a screen reader hears the lines only once typing has paused (or on Enter), never a half-typed state */
    if (final === false) return;
    announceT = setTimeout(function () { live.textContent = ''; live.textContent = all; }, now ? 50 : 500);
  }

  /* ---- Back to the reader's place: which result sat at the top of the screen, how far down, and which groups
     were opened with "Show N more" */
  function keepPlace() {
    if (!input || out.hidden || !input.value) return;
    var links = results.querySelectorAll('a[href]'), at = -1, top = 0;
    for (var i = 0; i < links.length; i++) {
      var r = links[i].getBoundingClientRect();
      if (r.bottom > 0 && r.height) { at = i; top = r.top; break; }
    }
    var open = Array.prototype.map.call(results.querySelectorAll('.ams-group[data-open]'), function (g) { return g.getAttribute('data-page'); });
    try { history.replaceState(assign(history.state, { ams: { q: input.value, y: scrollY, at: at, top: top, open: open } }), ''); } catch (e) {}
  }
  function backToPlace() {
    var r = restore;
    restore = null;
    if (!r) return;
    (r.open || []).forEach(function (id) {
      var b = results.querySelector('.ams-group[data-page="' + id + '"] .ams-more');
      if (b) b.click();
    });
    var go = function () {
      var links = results.querySelectorAll('a[href]'), a = links[r.at];
      if (a) jumpTo(Math.max(0, scrollY + a.getBoundingClientRect().top - r.top));
      else jumpTo(r.y);
      hold(function () {});
    };
    go();
    /* again once the page has settled: fonts that arrive late change line breaks above the reader's place */
    requestAnimationFrame(function () { go(); setTimeout(go, 120); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { requestAnimationFrame(go); });
    addEventListener('load', function () { requestAnimationFrame(go); });
  }
  function assign(a, b) { var o = {}, k; a = a && typeof a === 'object' ? a : {}; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }

  /* ---- start: the field now, the index when it is wanted */
  build();
  var hide = box.getAttribute('data-hide');
  var findHides = function () { if (hide) hideEls = Array.prototype.slice.call(document.querySelectorAll(hide)); };
  /* data-results: the results move to the top of that element once the page has been read (the script may run
     before the element exists) */
  var placeResults = function () {
    var host = box.getAttribute('data-results') && document.querySelector(box.getAttribute('data-results'));
    if (host) { host.insertBefore(spacer, host.firstChild); host.insertBefore(out, spacer); }
  };
  var begin = function () {
    placeResults();
    findHides();
    fitPlaceholder();
    var q = fromHash();
    if (q) {
      var st = history.state && history.state.ams;
      if (st && st.q.trim() === q.trim()) restore = st;
      try { history.scrollRestoration = 'manual'; } catch (e) {}
      input.value = q;
      clear.hidden = false;
      need();
      run(q, true);
    }
    applyMode(true);
    arrive();
    var idle = function () { (window.requestIdleCallback || function (f) { setTimeout(f, 200); })(function () { need(); }); };
    if (document.readyState === 'complete') setTimeout(idle, 1500);
    else addEventListener('load', function () { setTimeout(idle, 1500); });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin); else begin();
})();
