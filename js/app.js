import { Engine, DEFAULT_SETTINGS } from './engine.js?v=4';
import { parseList, shuffle, trackKey } from './lists.js?v=4';
import * as sp from './spotify.js?v=4';
import { hostTransport, playerTransport, cleanCode, brokerOverride } from './net.js?v=4';

export const VERSION = '4';

// ---------------------------------------------------------------- små hjälpare
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fullt/privat läge */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* */ } },
};
const params = new URLSearchParams(location.search);
const PSUF = params.get('p') ? '.' + params.get('p') : ''; // ?p=2 ger en extra testspelare i samma webbläsare
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function mount(el, key, html) {
  if (!el || el.dataset.key === key) return false;
  el.dataset.key = key;
  el.innerHTML = html;
  return true;
}

let toastTimer;
function toast(msg, ms = 3500) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, ms);
}

let wake = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { /* stöds inte */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (Host.engine || Player.tr)) keepAwake(); });

// Nedräkningar: element med data-until (lokal klocktid i ms)
setInterval(() => {
  const now = Date.now();
  for (const el of $$('[data-until]')) {
    const until = +el.dataset.until;
    if (!until) continue;
    const left = Math.max(0, until - now);
    const num = $('.cd-num', el), bar = $('.cd-bar i', el);
    if (num) num.textContent = Math.ceil(left / 1000);
    if (bar) bar.style.width = Math.min(100, (left / (+el.dataset.total || 20000)) * 100) + '%';
    el.classList.toggle('hurry', left < 5000);
    if (left < 450 && el.dataset.autosubmit) { const f = $('form[data-answer]', el.closest('.panel') || document); if (f && !f.dataset.sent) f.requestSubmit(); }
  }
}, 200);

const cdHtml = (extra = '') => `<div class="cd" data-until="0" ${extra}><span class="cd-num"></span><span class="cd-bar"><i></i></span></div>`;
const modeLabel = (st) => (st.mode === 'buzzer' ? 'Buzzer' : st.answer === 'choice' ? 'Alla svarar · flerval' : 'Alla svarar · fritext');
const clipLabel = (c) => (c ? `${c} s` : 'hela låten');
const place = (n) => `${n}:${n === 1 || n === 2 ? 'a' : 'e'}`;

// ---------------------------------------------------------------- poängtavla
function scoresHtml(st, me) {
  const ps = st.players.slice().sort((a, b) => b.score - a.score);
  if (!ps.length) return '';
  const res = st.reveal?.results || {};
  const answered = new Set(st.r?.answered || []);
  return `<h3>Poäng</h3><ol class="scores">${ps.map((p, i) => `
    <li class="${p.id === me ? 'me' : ''} ${p.on ? '' : 'off'}">
      <span class="rank">${i + 1}</span>
      <span class="nm">${esc(p.name)}${p.on ? '' : ' <small>(borta)</small>'}${answered.has(p.id) && st.phase === 'playing' ? ' <small>✓</small>' : ''}</span>
      ${res[p.id]?.points ? `<span class="delta">+${res[p.id].points}</span>` : ''}
      <span class="sc">${p.score}</span>
    </li>`).join('')}</ol>`;
}

// ---------------------------------------------------------------- spelarpanel (används av både gäster och värden)
function createPlayerPanel({ el, me, send }) {
  let st = null, recvAt = 0, sentRound = -1, pendingBuzz = null;

  const formHtml = (head) => `
    ${head}
    ${cdHtml('data-autosubmit="1"')}
    <form data-answer autocomplete="off" novalidate>
      <label>Artist<input name="artist" type="text" autocapitalize="words" autocorrect="off" spellcheck="false" enterkeyhint="next" maxlength="80"></label>
      <label>Låttitel<input name="title" type="text" autocapitalize="sentences" autocorrect="off" spellcheck="false" enterkeyhint="send" maxlength="80"></label>
      <button class="btn primary big" type="submit">Svara</button>
      <p class="hint">Stavningen behöver inte vara perfekt. 100 p för artist, 100 p för titel, plus bonus till de snabbaste.</p>
    </form>`;

  function view() {
    if (!st) return ['conn', '<p class="status">Ansluter till spelet…</p>'];
    const meP = st.players.find((p) => p.id === me);
    if (!meP) return ['conn', '<p class="status">Ansluter till spelet…</p>'];
    const n = st.round, r = st.r || {};
    const name = (id) => esc(st.players.find((p) => p.id === id)?.name || 'Någon');
    const head = `<p class="roundno">Låt ${n} av ${st.total}</p>`;
    const now = Date.now();
    const myPending = pendingBuzz && pendingBuzz.round === n && now < pendingBuzz.until;

    switch (st.phase) {
      case 'lobby':
        return ['lobby|' + meP.name, `<div class="emoji">🎧</div><h2>Du är med, ${esc(meP.name)}!</h2><p class="status">Väntar på att värden startar spelet…</p>`];
      case 'loading':
        if (myPending) break;
        return ['load' + n, `${head}<div class="emoji pulse">🎵</div><p class="status">Gör dig redo…</p>`];
      case 'playing': {
        if (st.mode === 'buzzer') {
          if (myPending) break;
          const locked = r.locked.includes(me);
          const wrong = r.lastWrong ? `<p class="note">${name(r.lastWrong.id)} gissade fel${r.lastWrong.artist || r.lastWrong.title ? `: <em>${esc([r.lastWrong.artist, r.lastWrong.title].filter(Boolean).join(' – '))}</em>` : ''}</p>` : '';
          if (locked) return [`pbL${n}${r.lastWrong?.id}`, `${head}${wrong}<div class="emoji">🔒</div><p class="status">Du har gissat på den här låten. Vänta på nästa!</p>`];
          return [`pb${n}${r.clipOn}${r.lastWrong?.id}`, `${head}${wrong}
            <button class="buzz" data-buzz type="button" aria-label="Buzza">BUZZ</button>
            <p class="status">${r.clipOn ? 'Tryck när du vet vilken låt det är!' : 'Klippet är slut – buzza om du vet!'}</p>`];
        }
        const sent = sentRound === n || r.answered.includes(me);
        if (sent) return [`ps${n}-${r.answered.length}-${st.players.length}`, `${head}<div class="emoji">✅</div><h2>Svar inskickat</h2><p class="status">${r.answered.length} av ${st.players.filter((p) => p.on).length} har svarat</p>`];
        if (st.answer === 'choice') {
          return [`pc${n}`, `${head}<h2>Vilken låt är det?</h2>${cdHtml()}
            <div class="choices">${r.options.map((o, i) => `<button class="choice c${i}" type="button" data-choice="${i}">${esc(o)}</button>`).join('')}</div>`];
        }
        return [`pt${n}`, formHtml(`${head}<h2>Vilken låt är det?</h2>`)];
      }
      case 'buzzed':
        if (r.buzzer === me) break;
        pendingBuzz = null;
        return [`bz${n}${r.buzzer}`, `${head}<div class="emoji pulse">⚡</div><h2>${name(r.buzzer)} buzzade först!</h2>${cdHtml()}<p class="status">Väntar på svaret…</p>`];
      case 'reveal': {
        const rv = st.reveal, mine = rv.results[me];
        const winner = st.mode === 'buzzer' ? Object.entries(rv.results).find(([, x]) => x.points > 0) : null;
        let my;
        if (!mine) my = st.mode === 'buzzer' ? '' : '<p class="status">Du hann inte svara.</p>';
        else if (st.mode === 'all' && st.answer === 'choice') my = `<div class="myres ${mine.okT ? 'good' : 'bad'}">${mine.okT ? `Rätt! +${mine.points} p` : 'Fel svar'}</div>`;
        else my = `<div class="parts">
            <span class="part ${mine.okA ? 'good' : 'bad'}">${mine.okA ? '✓' : '✗'} Artist${mine.artist ? `: ${esc(mine.artist)}` : ''}</span>
            <span class="part ${mine.okT ? 'good' : 'bad'}">${mine.okT ? '✓' : '✗'} Titel${mine.title ? `: ${esc(mine.title)}` : ''}</span>
          </div><div class="myres ${mine.points ? 'good' : 'bad'}">${mine.points ? `+${mine.points} p` : '0 p'}</div>`;
        const who = st.mode === 'buzzer' ? `<p class="status">${winner ? (winner[0] === me ? 'Du tog den!' : `${name(winner[0])} tog den!`) : 'Ingen tog den.'}</p>` : '';
        return [`rv${n}${JSON.stringify(mine || 0)}${winner?.[0]}`, `${head}
          <div class="answer"><small>Rätt svar</small><strong>${esc(rv.title)}</strong><span>${esc(rv.artist)}${rv.year ? ` · ${rv.year}` : ''}</span></div>
          ${who}${my}`];
      }
      case 'final': {
        const ps = st.players.slice().sort((a, b) => b.score - a.score);
        const pos = ps.findIndex((p) => p.id === me) + 1;
        const tie = ps.filter((p) => p.score === meP.score).length > 1;
        return [`fin${pos}${meP.score}`, `<div class="emoji">${pos === 1 ? '🏆' : '🎉'}</div><h2>${pos === 1 && !tie ? 'Du vann!' : `Du kom ${tie ? 'delad ' : ''}${place(ps.findIndex((p) => p.score === meP.score) + 1)}`}</h2><p class="status">${meP.score} poäng</p>`];
      }
    }
    // Jag har buzzat (eller tror det – formuläret visas direkt så att tangentbordet hinner upp)
    return [`bz${n}me`, formHtml(`${head}<h2>⚡ Din tur – vad heter låten?</h2>`)];
  }

  function render() {
    const [key, html] = view();
    const fresh = mount(el, key, html);
    if (st?.r) {
      const until = recvAt + st.r.remainMs;
      for (const c of $$('[data-until]', el)) {
        if (key === `bz${st.round}me` && st.phase !== 'buzzed') { c.dataset.until = Date.now() + 20000; c.dataset.total = 20000; continue; }
        c.dataset.until = st.r.remainMs ? until : 0;
        if (fresh || !+c.dataset.total || st.r.remainMs > +c.dataset.total) c.dataset.total = st.r.remainMs || 20000;
      }
    }
    if (fresh) { const inp = $('form[data-answer] input', el); if (inp) inp.focus({ preventScroll: true }); }
  }

  el.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-buzz]');
    if (!b || !st) return;
    e.preventDefault();
    if (navigator.vibrate) navigator.vibrate(40);
    send({ t: 'buzz', n: st.round - 1 });
    pendingBuzz = { round: st.round, until: Date.now() + 1800 };
    render();
    setTimeout(render, 1900);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.name === 'artist') { e.preventDefault(); $('input[name=title]', el)?.focus(); }
    if ((e.key === ' ' || e.key === 'Enter') && e.target.matches?.('[data-buzz]')) e.target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  el.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-answer]');
    if (!f) return;
    e.preventDefault();
    if (f.dataset.sent || !st) return;
    f.dataset.sent = '1';
    const round = st.round;
    send({ t: 'answer', n: round - 1, artist: f.artist.value, title: f.title.value });
    pendingBuzz = null;
    if (st.mode === 'all') { sentRound = round; render(); }
    else { $('button', f).textContent = 'Rättar…'; $$('input,button', f).forEach((x) => { x.disabled = true; }); }
  });
  el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-choice]');
    if (!c || !st || sentRound === st.round) return;
    sentRound = st.round;
    send({ t: 'answer', n: st.round - 1, choice: +c.dataset.choice });
    render();
  });

  return { update(state) { st = state; recvAt = Date.now(); render(); } };
}

// ---------------------------------------------------------------- startsida
function showHome() {
  const saved = store.get('mq.host');
  const canResume = saved && Date.now() - saved.at < 6 * 3600e3 && saved.snap;
  app.dataset.screen = 'home';
  app.innerHTML = `
    <main class="home">
      <div class="logo"><span>♪</span><h1>Musikquiz</h1><p>Gissa låten. Snabbast vinner.</p></div>
      <form id="joinForm" class="card" autocomplete="off">
        <h2>Gå med i ett spel</h2>
        <label>Spelkod<input id="code" class="codein" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="4" placeholder="ABCD" value="${esc(cleanCode(params.get('room') || ''))}"></label>
        <button class="btn primary big" type="submit">Gå med</button>
      </form>
      <div class="card">
        <h2>Starta ett spel</h2>
        <p class="hint">Du blir värd. Din telefon spelar musiken via Spotify, och de andra går med via en kod.</p>
        ${canResume ? `<button class="btn primary big" id="resume" type="button">Fortsätt spelet ${esc(JSON.parse(saved.snap).s.room)}</button>` : ''}
        <button class="btn ${canResume ? '' : 'primary'} big" id="host" type="button">${canResume ? 'Nytt spel' : 'Jag är värd'}</button>
      </div>
      <p class="hint center" id="ver">Version ${VERSION}</p>
    </main>`;
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault();
    const c = cleanCode($('#code').value);
    if (c.length !== 4) return toast('Koden har fyra bokstäver');
    showJoin(c);
  };
  $('#host').onclick = () => { store.del('mq.host'); showSetup(); };
  if (canResume) $('#resume').onclick = () => resumeHost().catch((e) => { toast(e.message); });
}

// ---------------------------------------------------------------- gäst
const Player = { tr: null, panel: null, st: null, lastAt: 0, code: '', id: '' };

function showJoin(code) {
  app.dataset.screen = 'join';
  const name = store.get('mq.name' + PSUF, '');
  app.innerHTML = `
    <main class="home">
      <div class="logo small"><span>♪</span><h1>Musikquiz</h1></div>
      <form id="nameForm" class="card" autocomplete="off">
        <h2>Spel <span class="codechip">${esc(code)}</span></h2>
        <label>Vad heter du?<input id="name" type="text" maxlength="16" autocapitalize="words" autocorrect="off" spellcheck="false" enterkeyhint="go" value="${esc(name)}"></label>
        <button class="btn primary big" type="submit">Gå med</button>
        <button class="btn link" type="button" id="back">Byt kod</button>
      </form>
    </main>`;
  $('#back').onclick = () => { history.replaceState(null, '', sp.redirectUri()); showHome(); };
  $('#nameForm').onsubmit = (e) => {
    e.preventDefault();
    const nm = $('#name').value.replace(/\s+/g, ' ').trim();
    if (!nm) return toast('Skriv ditt namn');
    store.set('mq.name' + PSUF, nm);
    joinGame(code, nm);
  };
  if (!name) $('#name').focus();
}

async function joinGame(code, name) {
  keepAwake();
  let ids = store.get('mq.pids' + PSUF, {});
  if (!ids[code]) { ids = { [code]: uid() }; store.set('mq.pids' + PSUF, ids); }
  Player.id = ids[code]; Player.code = code;
  store.set('mq.joined' + PSUF, { code, name, at: Date.now() });
  const u = new URL(location.href); u.searchParams.set('room', code); history.replaceState(null, '', u);
  app.dataset.screen = 'player';
  app.innerHTML = `
    <header class="bar"><span class="codechip">${esc(code)}</span><span class="who">${esc(name)}</span><span class="net" id="net" title="Anslutning"></span></header>
    <div id="banner" class="banner" hidden></div>
    <main class="game"><section class="panel" id="panel"><p class="status">Ansluter…</p></section><section class="card scorescard" id="scores"></section>
    <button class="btn link" id="leave" type="button">Lämna spelet</button></main>`;
  $('#leave').onclick = () => {
    try { Player.tr?.send({ t: 'leave', id: Player.id }); } catch { /* */ }
    store.del('mq.joined' + PSUF);
    setTimeout(() => { Player.tr?.close(); location.href = sp.redirectUri(); }, 150);
  };
  try {
    Player.tr = await playerTransport({
      code,
      onState: (st) => { if (st.room !== code) return; Player.st = st; Player.lastAt = Date.now(); renderPlayer(); },
      onStatus: (s) => { const n = $('#net'); if (n) n.dataset.s = s; },
    });
  } catch (e) {
    $('#panel').innerHTML = `<p class="status">Kunde inte ansluta. Kontrollera internet och försök igen.</p><button class="btn primary" onclick="location.reload()">Försök igen</button>`;
    return;
  }
  Player.panel = createPlayerPanel({ el: $('#panel'), me: Player.id, send: (m) => Player.tr.send({ ...m, id: Player.id }) });
  Player.tr.hello({ t: 'hello', id: Player.id, name });
  clearInterval(Player.ping);
  Player.ping = setInterval(() => {
    Player.tr.send({ t: 'ping', id: Player.id });
    const b = $('#banner');
    if (!b) return;
    const silent = Date.now() - (Player.lastAt || Player.t0);
    b.hidden = silent < 12000;
    b.textContent = Player.st ? 'Tappade kontakten med värden – väntar…' : `Hittar inget spel med koden ${code}. Kolla koden med värden.`;
  }, 5000);
  Player.t0 = Date.now();
}

function renderPlayer() {
  const st = Player.st;
  Player.panel.update(st);
  const b = $('#banner'); if (b) b.hidden = true;
  const sc = $('#scores');
  const typing = document.activeElement && document.activeElement.tagName === 'INPUT';
  sc.hidden = typing && st.phase !== 'reveal';
  mount(sc, JSON.stringify([st.players, st.phase, st.r?.answered]), scoresHtml(st, Player.id));
  // Om värden tagit bort mig (eller startat om): anmäl mig igen
  if (!st.players.some((p) => p.id === Player.id) && Date.now() - (Player.reHello || 0) > 4000) {
    Player.reHello = Date.now();
    Player.tr.hello({ t: 'hello', id: Player.id, name: store.get('mq.name' + PSUF, 'Spelare') });
  }
}

// ---------------------------------------------------------------- värd: inställningar
const Host = { engine: null, music: null, tr: null, panel: null, lists: null, listCache: {}, pid: '', preparing: null, beat: null };

function hostPrefs() {
  return { musicKind: sp.isLoggedIn() ? 'spotify' : 'demo', listId: 'sverige-90-tal.txt', hostPlays: true, name: store.get('mq.name', ''), settings: { ...DEFAULT_SETTINGS }, ...store.get('mq.prefs', {}) };
}
function savePrefs(p) { store.set('mq.prefs', p); }

async function allLists() {
  if (!Host.lists) {
    let built = [];
    try { built = await (await fetch('lists/index.json', { cache: 'no-cache' })).json(); } catch { /* offline */ }
    Host.lists = built.map((b) => ({ id: b.file, title: b.title, desc: b.desc, count: b.count, builtin: true }));
  }
  const custom = store.get('mq.lists', []).map((c) => ({ id: c.id, title: c.title, desc: 'Egen lista', count: c.count, custom: true }));
  return [...Host.lists, ...custom];
}
async function loadList(id) {
  const c = store.get('mq.lists', []).find((x) => x.id === id);
  if (c) return { id, ...parseList(c.text, c.title) };
  if (!Host.listCache[id]) {
    const res = await fetch('lists/' + id, { cache: 'no-cache' });
    if (!res.ok) throw new Error('Kunde inte läsa listan');
    Host.listCache[id] = await res.text();
  }
  return { id, ...parseList(Host.listCache[id]) };
}
function addCustomList(title, text) {
  const p = parseList(text, title || 'Egen lista');
  if (p.tracks.length < 4) throw new Error(`Hittade bara ${p.tracks.length} låtar. Skriv en låt per rad: Artist – Titel`);
  const lists = store.get('mq.lists', []);
  const item = { id: 'c-' + uid(), title: (title || p.title).slice(0, 40), text, count: p.tracks.length };
  lists.push(item);
  store.set('mq.lists', lists);
  return { item, skipped: p.skipped };
}

const seg = (name, opts, cur) => `<div class="seg" role="group" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" data-val="${v}" aria-pressed="${String(v) === String(cur)}">${l}</button>`).join('')}</div>`;

async function showSetup() {
  const P = hostPrefs();
  const inRoom = !!Host.engine;
  app.dataset.screen = 'setup';
  app.innerHTML = `
    <header class="bar"><button class="btn link" id="back" type="button">‹ ${inRoom ? 'Lobbyn' : 'Tillbaka'}</button><span class="who">${inRoom ? 'Ändra spelet' : 'Nytt spel'}</span><span></span></header>
    <main class="setup">
      <section class="card" id="musicCard"></section>
      <section class="card" id="listCard"><h2>Låtlista</h2><p class="status">Laddar listor…</p></section>
      <section class="card" id="rulesCard">
        <h2>Spelregler</h2>
        <div class="field"><span>Spelläge</span>${seg('mode', [['buzzer', 'Buzzer'], ['all', 'Alla svarar']], P.settings.mode)}
          <p class="hint" id="modeHint"></p></div>
        <div class="field" id="answerField"><span>Svar</span>${seg('answer', [['text', 'Skriv själv'], ['choice', 'Flerval']], P.settings.answer)}</div>
        <div class="field"><span>Hur mycket spelas?</span>${seg('clip', [[3, '3 s'], [10, '10 s'], [30, '30 s'], [0, 'Hela']], P.settings.clip)}</div>
        <div class="field"><span>Var börjar låten?</span>${seg('start', [['begin', 'Från början'], ['mid', 'Mitt i låten']], P.settings.start)}</div>
        <div class="field"><span>Antal låtar</span>${seg('rounds', [[5, '5'], [10, '10'], [15, '15'], [20, '20']], P.settings.rounds)}</div>
        <label class="check"><input type="checkbox" id="hostPlays" ${P.hostPlays ? 'checked' : ''}> Jag spelar också själv</label>
        <label id="hostNameField">Mitt namn<input id="hostName" type="text" maxlength="16" autocapitalize="words" autocorrect="off" value="${esc(P.name)}"></label>
      </section>
      <button class="btn primary big" id="go" type="button">${inRoom ? 'Klar' : 'Skapa spel'}</button>
      <p class="hint center" id="goHint"></p>
    </main>`;

  const sync = () => {
    $('#answerField').hidden = P.settings.mode !== 'all';
    $('#hostNameField').hidden = !P.hostPlays;
    $('#modeHint').textContent = P.settings.mode === 'buzzer'
      ? 'Den som trycker först stoppar musiken och får skriva svaret (+50 i bonus om det är rätt). Fel svar = utlåst resten av låten.'
      : 'Alla svarar samtidigt på sin telefon. Snabbast rätt får +100, tvåan +50 och trean +25.';
    const needLogin = P.musicKind === 'spotify' && !sp.isLoggedIn();
    $('#go').disabled = needLogin;
    $('#goHint').textContent = needLogin ? 'Logga in på Spotify först, eller välj demoläget.' : '';
    savePrefs(P);
  };

  app.onclick = (e) => {
    const b = e.target.closest('[data-seg] button');
    if (!b) return;
    const name = b.parentElement.dataset.seg, raw = b.dataset.val;
    const val = ['clip', 'rounds'].includes(name) ? +raw : raw;
    if (name === 'music') { P.musicKind = val; renderMusic(); }
    else P.settings[name] = val;
    $$('button', b.parentElement).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    sync();
  };
  $('#hostPlays').onchange = (e) => { P.hostPlays = e.target.checked; sync(); };
  $('#hostName').oninput = (e) => { P.name = e.target.value; savePrefs(P); };
  $('#back').onclick = () => { app.onclick = null; if (inRoom) showHostGame(); else showHome(); };

  // --- musik
  function renderMusic() {
    const logged = sp.isLoggedIn();
    const card = $('#musicCard');
    card.innerHTML = `<h2>Musik</h2>${seg('music', [['spotify', 'Spotify'], ['demo', 'Demo utan musik']], P.musicKind)}
      <div id="musicBody"></div>`;
    const body = $('#musicBody');
    if (P.musicKind === 'demo') {
      body.innerHTML = '<p class="hint">Demoläget spelar bara pip i stället för låtar. Bra för att prova lobbyn, buzzern och rättningen innan Spotify är kopplat.</p>';
      return;
    }
    if (!logged) {
      const own = localStorage.getItem('mq.clientId') || '';
      const guide = `
        <ol class="steps">
          <li>Gå till <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a>, logga in och välj <b>Create app</b>.</li>
          <li>Namn och beskrivning: valfritt. Under <b>Redirect URIs</b> klistrar du in adressen här nedanför. Kryssa i <b>Web API</b>.</li>
          <li>Spara, öppna appens <b>Settings</b> och kopiera <b>Client ID</b> hit.</li>
        </ol>
        <label>Redirect URI att klistra in hos Spotify
          <span class="copyrow"><input id="redir" type="text" readonly value="${esc(sp.redirectUri())}"><button class="btn" id="copyRedir" type="button">Kopiera</button></span></label>
        <label>Client ID<input id="cid" type="text" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="32 tecken" value="${esc(own)}"></label>`;
      body.innerHTML = sp.BUILTIN_CLIENT_ID ? `
        <p class="hint">Kräver Spotify Premium. Första gången behöver den som äger quizets Spotify-app lägga till din Spotify-e-post under User Management.</p>
        <button class="btn spotify big" id="login" type="button">Logga in med Spotify</button>
        <details id="ownCid" ${own ? 'open' : ''}><summary>Använd en egen Spotify-app</summary>${guide}
          <p class="hint">Lämna Client ID tomt för att använda den inbyggda.</p></details>` : `
        <p class="hint">Engångsjobb, cirka fem minuter. Kräver Spotify Premium.</p>${guide}
        <button class="btn spotify big" id="login" type="button">Logga in med Spotify</button>`;
      $('#copyRedir').onclick = async () => { try { await navigator.clipboard.writeText(sp.redirectUri()); toast('Kopierad'); } catch { $('#redir').select(); } };
      $('#login').onclick = async () => {
        const typed = $('#cid').value.trim();
        if (typed && !/^[0-9a-f]{32}$/i.test(typed)) return toast('Client ID ska vara 32 tecken (siffror och a–f)');
        if (!typed && !sp.BUILTIN_CLIENT_ID) return toast('Klistra in ditt Client ID');
        sp.setClientId(typed);
        store.set('mq.afterLogin', 1);
        try { await sp.login(); } catch (e) { toast(e.message); }
      };
      return;
    }
    body.innerHTML = `
      <p class="okline" id="acct">✓ Spotify är kopplat</p>
      <label>Spela på<select id="dev"><option>Letar efter spelare…</option></select></label>
      <p class="hint" id="devHint"></p>
      <div class="row"><button class="btn" id="refresh" type="button">Uppdatera</button><button class="btn" id="testSound" type="button">Testa ljudet</button><button class="btn link" id="logout" type="button">Koppla från</button></div>`;
    sp.me().then((m) => { const a = $('#acct'); if (a && m) a.textContent = `✓ Spotify är kopplat (${m.display_name || m.id})`; }).catch(() => {});
    const loadDevs = async () => {
      const sel = $('#dev'), hint = $('#devHint');
      if (!sel) return;
      try {
        const ds = await sp.devices();
        if (!ds.length) {
          sel.innerHTML = '<option value="">Ingen spelare hittad</option>';
          hint.textContent = 'Öppna Spotify-appen på telefonen (eller högtalaren), spela valfri låt i en sekund och tryck sedan Uppdatera.';
          return;
        }
        let cur = sp.getDevice();
        if (!ds.some((d) => d.id === cur)) { cur = (ds.find((d) => d.is_active) || ds[0]).id; sp.setDevice(cur); }
        sel.innerHTML = ds.map((d) => `<option value="${esc(d.id)}" ${d.id === cur ? 'selected' : ''}>${esc(d.name)}${d.is_active ? ' (aktiv)' : ''}</option>`).join('');
        hint.textContent = 'Musiken spelas i Spotify-appen på den valda enheten. Koppla gärna telefonen till en högtalare.';
      } catch (e) { hint.textContent = e.message; if (!sp.isLoggedIn()) renderMusic(); }
    };
    loadDevs();
    $('#dev').onchange = (e) => sp.setDevice(e.target.value);
    $('#refresh').onclick = loadDevs;
    $('#logout').onclick = () => { sp.logout(); P.musicKind = 'demo'; renderMusic(); sync(); };
    $('#testSound').onclick = async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Spelar…';
      try {
        const t = await sp.resolve({ artist: 'ABBA', title: 'Dancing Queen' });
        if (!t) throw new Error('Sökningen hos Spotify gav inget resultat');
        const m = new sp.SpotifyMusic();
        await m.play(t, 20000);
        await new Promise((r) => setTimeout(r, 4000));
        await m.pause();
        toast('Hörde du ABBA? Då funkar allt.');
      } catch (err) { toast(err.message, 6000); }
      btn.disabled = false; btn.textContent = 'Testa ljudet';
    };
  }

  // --- listor
  async function renderLists() {
    const lists = await allLists();
    if (!lists.some((l) => l.id === P.listId)) P.listId = lists[0]?.id || '';
    const card = $('#listCard');
    if (!card) return;
    card.innerHTML = `<h2>Låtlista</h2>
      <div class="lists">${lists.map((l) => `
        <label class="listopt"><input type="radio" name="list" value="${esc(l.id)}" ${l.id === P.listId ? 'checked' : ''}>
          <span><b>${esc(l.title)}</b><small>${l.count} låtar${l.desc ? ' · ' + esc(l.desc) : ''}</small></span>
          ${l.custom ? `<button class="btn link del" type="button" data-del="${esc(l.id)}" aria-label="Ta bort ${esc(l.title)}">Ta bort</button>` : ''}</label>`).join('')}</div>
      <details id="addList"><summary>Lägg till egen lista</summary>
        <p class="hint">En låt per rad: <code>Artist – Titel</code>. Årtal i parentes är valfritt. Du kan klistra in text eller välja en .txt-fil.</p>
        <label>Listans namn<input id="lname" type="text" maxlength="40" placeholder="T.ex. Sommarhits"></label>
        <label>Låtar<textarea id="ltext" rows="6" placeholder="ABBA – Dancing Queen (1976)&#10;Kent – Kräm"></textarea></label>
        <div class="row"><label class="btn filebtn">Välj .txt-fil<input id="lfile" type="file" accept=".txt,text/plain" hidden></label><button class="btn primary" id="lsave" type="button">Spara listan</button></div>
        <hr>
        <label>…eller länk till en Spotify-spellista du äger<input id="plink" type="url" placeholder="https://open.spotify.com/playlist/…"></label>
        <button class="btn" id="pimport" type="button">Hämta spellistan</button>
      </details>`;
    card.onchange = (e) => { if (e.target.name === 'list') { P.listId = e.target.value; savePrefs(P); } };
    $$('[data-del]', card).forEach((b) => { b.onclick = (e) => { e.preventDefault(); store.set('mq.lists', store.get('mq.lists', []).filter((x) => x.id !== b.dataset.del)); renderLists(); }; });
    $('#lfile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $('#ltext').value = await f.text();
      if (!$('#lname').value) $('#lname').value = f.name.replace(/\.[^.]+$/, '');
    };
    const saved = ({ item, skipped }) => { P.listId = item.id; savePrefs(P); toast(`Sparade ${item.count} låtar${skipped.length ? ` (${skipped.length} ${skipped.length === 1 ? 'rad' : 'rader'} gick inte att tolka)` : ''}`); renderLists(); };
    $('#lsave').onclick = () => { try { saved(addCustomList($('#lname').value.trim(), $('#ltext').value)); } catch (err) { toast(err.message, 5000); } };
    $('#pimport').onclick = async (e) => {
      if (!sp.isLoggedIn()) return toast('Logga in på Spotify först');
      const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Hämtar…';
      try { const r = await sp.importPlaylist($('#plink').value); saved(addCustomList(r.title, r.text)); }
      catch (err) { toast(err.message, 7000); btn.disabled = false; btn.textContent = 'Hämta spellistan'; }
    };
  }

  renderMusic(); sync(); renderLists();

  $('#go').onclick = async () => {
    const btn = $('#go');
    if (P.hostPlays && !P.name.trim()) { $('#hostName').focus(); return toast('Skriv ditt namn'); }
    if (!P.listId) return toast('Välj en lista');
    if (P.musicKind === 'demo') sp.unlockAudio();
    btn.disabled = true; btn.textContent = 'Startar…';
    try {
      const list = await loadList(P.listId);
      if (inRoom) applyPrefs(P, list);
      else await createRoom(P, list);
      app.onclick = null;
      showHostGame();
    } catch (e) { toast(e.message, 6000); btn.disabled = false; btn.textContent = inRoom ? 'Klar' : 'Skapa spel'; }
  };
}

// ---------------------------------------------------------------- värd: spel
function makeMusic(kind) { return kind === 'spotify' ? new sp.SpotifyMusic() : new sp.DemoMusic(); }

function persistHost() {
  store.set('mq.host', { at: Date.now(), snap: Host.engine.serialize(), pid: Host.pid, musicKind: Host.music.kind, listId: Host.listId });
}

function onEngineChange() {
  persistHost();
  const pub = Host.engine.public();
  Host.tr?.publish(pub);
  renderHost(pub);
}

function newEngine() {
  Host.engine = new Engine({ music: { play: (...a) => Host.music.play(...a), pause: () => Host.music.pause(), resume: () => Host.music.resume() }, onChange: onEngineChange });
  return Host.engine;
}

async function openTransport(code) {
  Host.tr = await hostTransport({
    code,
    onMsg: (m) => Host.engine.handle({ ...m, local: false }),
    onStatus: (s) => { Host.net = s; const n = $('#net'); if (n) n.dataset.s = s; },
  });
  clearInterval(Host.beat);
  Host.beat = setInterval(() => { if (Host.engine) { const pub = Host.engine.public(); Host.tr.publish(pub); renderHost(pub); } }, 3000);
  return Host.tr.code;
}

function applyPrefs(P, list) {
  Host.music = makeMusic(P.musicKind);
  Host.listId = list.id;
  const hid = Host.pid;
  if (P.hostPlays) Host.engine.handle({ t: 'hello', id: hid, name: P.name.trim(), local: true });
  else if (Host.engine.s.players[hid]) Host.engine.kick(hid);
  Host.engine.configure({ settings: P.settings, listTitle: list.title });
}

async function createRoom(P, list) {
  keepAwake();
  Host.pid = 'h' + uid();
  Host.music = makeMusic(P.musicKind);
  Host.listId = list.id;
  newEngine();
  const code = await openTransport(null);
  Host.engine.configure({ room: code });
  applyPrefs(P, list);
}

async function resumeHost() {
  const saved = store.get('mq.host');
  if (!saved) throw new Error('Inget sparat spel');
  keepAwake();
  Host.pid = saved.pid; Host.listId = saved.listId;
  Host.music = makeMusic(saved.musicKind === 'spotify' && sp.isLoggedIn() ? 'spotify' : saved.musicKind === 'spotify' ? 'demo' : saved.musicKind);
  newEngine();
  const room = JSON.parse(saved.snap).s.room;
  await openTransport(room);
  Host.engine.restore(saved.snap);
  for (const id of Host.engine.s.order) Host.engine.s.players[id].lastSeen = Date.now();
  showHostGame();
}

function joinUrl(code) {
  const u = new URL(sp.redirectUri());
  u.searchParams.set('room', code);
  if (brokerOverride()) u.searchParams.set('broker', brokerOverride());
  return u.toString();
}
function qrSvg(text) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function showHostGame() {
  const E = Host.engine, hostPlays = !!E.s.players[Host.pid];
  app.dataset.screen = 'host';
  app.innerHTML = `
    <header class="bar"><span class="codechip">${esc(E.s.room)}</span><span class="who" id="hostTitle"></span><span class="net" id="net" data-s="${Host.net || 'on'}"></span></header>
    <div id="err" class="banner err" hidden></div>
    <main class="game">
      <section class="card hostpanel" id="hostPanel"></section>
      ${hostPlays ? '<section class="panel" id="panel"></section>' : ''}
      <section class="card scorescard" id="scores"></section>
      <button class="btn link" id="quit" type="button">Avsluta spelet</button>
    </main>`;
  Host.panel = hostPlays ? createPlayerPanel({ el: $('#panel'), me: Host.pid, send: (m) => E.handle({ ...m, id: Host.pid, local: true }) }) : null;
  $('#quit').onclick = () => {
    if (!$('#quit').dataset.sure) { $('#quit').dataset.sure = '1'; $('#quit').textContent = 'Tryck igen för att avsluta för alla'; setTimeout(() => { const q = $('#quit'); if (q) { delete q.dataset.sure; q.textContent = 'Avsluta spelet'; } }, 3000); return; }
    Host.music.pause().catch(() => {});
    store.del('mq.host'); clearInterval(Host.beat); Host.tr?.close(); Host.engine = null;
    location.href = sp.redirectUri();
  };
  const hp = $('#hostPanel');
  hp.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'start') return startGame();
    if (act === 'settings') return showSetup();
    if (act === 'kick') return E.kick(b.dataset.id);
    if (act === 'toggle') return E.toggle(b.dataset.id, b.dataset.part);
    if (act === 'copy') { try { await navigator.clipboard.writeText(joinUrl(E.s.room)); toast('Länken är kopierad'); } catch { toast(joinUrl(E.s.room), 8000); } return; }
    b.disabled = true;
    if (act === 'replay') await E.replay();
    if (act === 'finish') E.finish();
    if (act === 'next') await E.next();
    if (act === 'again') await E.again();
    if (b.isConnected) b.disabled = false;
  };
  renderHost(E.public());
}

function renderHost(st) {
  if (app.dataset.screen !== 'host') return;
  const E = Host.engine, hp = $('#hostPanel'), now = Date.now();
  $('#hostTitle').textContent = st.phase === 'lobby' ? 'Lobby' : st.phase === 'final' ? 'Slutresultat' : `Låt ${st.round} av ${st.total}`;
  const err = $('#err');
  err.hidden = !st.err; if (st.err) err.textContent = st.err;
  const name = (id) => esc(st.players.find((p) => p.id === id)?.name || 'Någon');
  const summary = `${esc(st.list)} · ${modeLabel(st)} · ${clipLabel(st.clip)} · ${E.s.settings.rounds} låtar`;
  let key, html;
  switch (st.phase) {
    case 'lobby': {
      const url = joinUrl(st.room);
      if (Host.preparing) { key = 'prep' + Host.preparing; html = `<div class="emoji pulse">🎵</div><h2>Förbereder låtar…</h2><p class="status">${esc(Host.preparing)}</p>`; break; }
      key = 'lobby' + JSON.stringify([st.players.map((p) => [p.id, p.name]), summary, Host.music.kind]);
      html = `
        <div class="qr">${qrSvg(url)}</div>
        <p class="joinhow">Skanna koden med kameran – eller gå in på sidan och skriv</p>
        <div class="bigcode">${esc(st.room)}</div>
        <button class="btn link" data-act="copy" type="button">Kopiera länk</button>
        <h3>${st.players.length ? `Med i spelet (${st.players.length})` : 'Väntar på spelare…'}</h3>
        <div class="chips">${st.players.map((p) => `<span class="chip">${esc(p.name)}${p.id === Host.pid ? ' (du)' : `<button type="button" data-act="kick" data-id="${esc(p.id)}" aria-label="Ta bort ${esc(p.name)}">✕</button>`}</span>`).join('')}</div>
        <p class="summary">${summary}${Host.music.kind === 'demo' ? ' · <b>demoläge utan musik</b>' : ''} <button class="btn link" data-act="settings" type="button">Ändra</button></p>
        <button class="btn primary big" data-act="start" type="button" ${st.players.length ? '' : 'disabled'}>Starta spelet</button>`;
      break;
    }
    case 'loading': key = 'load' + st.round; html = `<div class="emoji pulse">🎵</div><p class="status">Startar låten…</p>`; break;
    case 'playing': {
      const on = st.players.filter((p) => p.on).length;
      const info = st.mode === 'all' ? `${st.r.answered.length} av ${on} har svarat` : st.r.locked.length ? `${st.r.locked.length} har gissat fel` : 'Väntar på en buzz…';
      key = `play${st.round}${st.r.clipOn}${info}`;
      html = `<div class="nowplaying ${st.r.clipOn ? 'on' : ''}"><i></i><i></i><i></i><i></i><i></i></div>
        <p class="status">${st.r.clipOn ? 'Musiken spelar' : 'Klippet är slut'} · ${info}</p>${cdHtml()}
        <div class="row"><button class="btn" data-act="replay" type="button">↺ Spela igen</button><button class="btn" data-act="finish" type="button">Visa svaret</button></div>`;
      break;
    }
    case 'buzzed': key = `bz${st.round}${st.r.buzzer}`; html = `<div class="emoji pulse">⚡</div><h2>${name(st.r.buzzer)} svarar…</h2>${cdHtml()}<div class="row"><button class="btn" data-act="finish" type="button">Visa svaret</button></div>`; break;
    case 'reveal': {
      const rv = st.reveal, choice = st.mode === 'all' && st.answer === 'choice';
      key = `rv${st.round}${JSON.stringify(rv.results)}${st.players.length}`;
      html = `<div class="answer"><small>Rätt svar</small><strong>${esc(rv.title)}</strong><span>${esc(rv.artist)}${rv.year ? ` · ${rv.year}` : ''}</span></div>
        <h3>Rättning <small>tryck för att ändra</small></h3>
        <ul class="judge">${st.players.map((p) => {
          const r = rv.results[p.id];
          const tg = (part, ok, label, text) => `<button type="button" class="tg ${ok ? 'good' : 'bad'}" data-act="toggle" data-id="${esc(p.id)}" data-part="${part}" aria-pressed="${!!ok}">${ok ? '✓' : '✗'} ${label}${text ? `: <em>${esc(text)}</em>` : ''}</button>`;
          return `<li class="${r ? '' : 'none'}"><span class="nm">${esc(p.name)}${r?.points ? ` <b>+${r.points}</b>` : ''}</span><span class="tgs">${choice ? tg('T', r?.okT, 'Rätt', r ? '' : 'inget svar') : tg('A', r?.okA, 'Artist', r?.artist) + tg('T', r?.okT, 'Titel', r?.title)}</span></li>`;
        }).join('')}</ul>
        <button class="btn primary big" data-act="next" type="button">${st.round >= st.total ? 'Visa slutresultatet' : 'Nästa låt ›'}</button>`;
      break;
    }
    case 'final': {
      const ps = st.players.slice().sort((a, b) => b.score - a.score);
      key = 'final' + JSON.stringify(ps.map((p) => p.score));
      html = `<div class="emoji">🏆</div><h2>${ps.length && ps[0].score > 0 ? (ps.filter((p) => p.score === ps[0].score).length > 1 ? 'Oavgjort i toppen!' : `${esc(ps[0].name)} vann!`) : 'Slut!'}</h2>
        <div class="row"><button class="btn primary big" data-act="again" type="button">Spela igen</button></div>`;
      break;
    }
  }
  const fresh = mount(hp, key, html);
  const cd = $('[data-until]', hp);
  if (cd && st.r) { cd.dataset.until = st.r.remainMs ? now + st.r.remainMs : 0; if (fresh || st.r.remainMs > +cd.dataset.total) cd.dataset.total = st.r.remainMs || 20000; }
  Host.panel?.update(st);
  const pn = $('#panel'); if (pn) pn.hidden = ['lobby', 'final', 'reveal'].includes(st.phase); // värden ser svaret i sin egen ruta
  mount($('#scores'), JSON.stringify([st.players, st.phase, st.r?.answered, st.reveal?.results]), st.phase === 'lobby' ? '' : scoresHtml(st, Host.pid));
  $('#scores').hidden = st.phase === 'lobby';
}

async function prepareTracks(list, n, kind, progress) {
  const pkey = 'mq.played.' + list.id;
  let played = new Set(store.get(pkey, []));
  let fresh = list.tracks.filter((t) => !played.has(trackKey(t)));
  if (fresh.length < n) { played = new Set(); fresh = list.tracks; }
  const cand = [...shuffle(fresh), ...shuffle(list.tracks.filter((t) => !fresh.includes(t)))];
  const out = [];
  if (kind !== 'spotify') out.push(...cand.slice(0, n).filter((t) => t.artist && t.title));
  else {
    let misses = 0;
    for (const t of cand) {
      if (out.length >= n) break;
      progress(`${out.length} av ${Math.min(n, cand.length)} klara`);
      const r = await sp.resolve(t);
      if (r && r.uri && r.title) out.push(r); else misses++;
    }
    if (misses) console.info(`${misses} låtar hittades inte på Spotify`);
  }
  for (const t of out) played.add(trackKey(t));
  store.set(pkey, [...played]);
  return out;
}

async function startGame() {
  const E = Host.engine;
  if (Host.preparing) return;
  keepAwake();
  if (Host.music.kind === 'demo') sp.unlockAudio();
  Host.preparing = 'Läser listan';
  renderHost(E.public());
  try {
    const list = await loadList(Host.listId);
    const tracks = await prepareTracks(list, E.s.settings.rounds, Host.music.kind, (msg) => { Host.preparing = msg; renderHost(E.public()); });
    if (!tracks.length) throw new Error('Hittade inga av listans låtar på Spotify.');
    const pool = list.tracks.filter((t) => t.artist && t.title).map((t) => `${t.artist} – ${t.title}`);
    Host.preparing = null;
    await E.start(tracks, pool);
  } catch (e) {
    Host.preparing = null;
    toast(e.message, 7000);
    renderHost(E.public());
  }
}

// ---------------------------------------------------------------- uppstart
// Finns en nyare version uppladdad? Ladda om en gång så att telefonen hämtar den.
async function checkVersion() {
  if (params.has('code') || params.has('error')) return false; // mitt i Spotify-inloggningen
  try {
    const res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const { v } = await res.json();
    if (!v || v === VERSION) { sessionStorage.removeItem('mq.reloadFor'); return false; }
    if (sessionStorage.getItem('mq.reloadFor') === v) return false; // redan försökt – undvik loop
    sessionStorage.setItem('mq.reloadFor', v);
    location.reload();
    return true;
  } catch { return false; }
}

async function boot() {
  if (await checkVersion()) return;
  let redirect = 'none';
  try { redirect = await sp.handleRedirect(); }
  catch (e) { toast(e.message, 7000); redirect = 'fail'; }
  if (redirect !== 'none' || store.get('mq.afterLogin')) {
    store.del('mq.afterLogin');
    if (redirect === 'ok') { const P = hostPrefs(); P.musicKind = 'spotify'; savePrefs(P); toast('Spotify är kopplat'); }
    if (redirect !== 'none') {
      const saved = store.get('mq.host');
      if (saved && Date.now() - saved.at < 6 * 3600e3) await resumeHost().catch(() => {});
      return showSetup();
    }
  }
  const room = cleanCode(params.get('room') || '');
  if (room.length === 4) {
    const j = store.get('mq.joined' + PSUF);
    if (j && j.code === room && Date.now() - j.at < 6 * 3600e3) return joinGame(room, j.name);
    return showJoin(room);
  }
  showHome();
}
boot();
