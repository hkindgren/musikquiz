// Spelmotorn som körs på värdens telefon. Ingen DOM här – bara regler och tillstånd.
import { judge } from './fuzzy.js?v=3';
import { shuffle } from './lists.js?v=3';

export const DEFAULT_SETTINGS = { mode: 'buzzer', answer: 'text', clip: 0, rounds: 10, start: 'begin' };

export const DEFAULT_CFG = {
  buzzAnswerMs: 20000,   // tid att skriva efter buzz
  buzzWindowMs: 20000,   // tid att buzza efter att ett kort klipp tagit slut
  maxSongMs: 90000,      // max speltid per låt i buzzerläge med hel låt
  textMs: 30000,         // svarstid (utöver klippet) när alla skriver
  choiceMs: 12000,       // svarstid (utöver klippet) vid flerval
  fullClipMs: 15000,     // räknas som "klipplängd" när hela låten spelas i alla-svarar-läge
  staleMs: 25000,        // spelare utan livstecken så här länge räknas som frånkopplad
  midStartMs: 45000,
  point: 100,
  bonus: 50,              // maxbonus vid flerval (snabbhet)
  orderBonus: [50, 25, 10], // extra till 1:a, 2:a och 3:e som buzzar/svarar rätt
};

export class Engine {
  constructor({ music, onChange, cfg } = {}) {
    this.music = music;
    this.onChange = onChange || (() => {});
    this.cfg = { ...DEFAULT_CFG, ...(cfg || {}) };
    this._timers = {};
    this._tok = 0;
    this._paused = true;
    this.s = {
      phase: 'lobby', room: '', listTitle: '', settings: { ...DEFAULT_SETTINGS },
      players: {}, order: [], tracks: [], pool: [], round: -1, r: null, seq: 0, err: null,
    };
  }

  // ---------- hjälpare ----------
  _emit() { this.s.seq++; this.onChange(this); }
  _clear(name) {
    for (const k of name ? [name] : Object.keys(this._timers)) { clearTimeout(this._timers[k]); delete this._timers[k]; }
  }
  _timer(name, ms, fn) { this._clear(name); this._timers[name] = setTimeout(() => { delete this._timers[name]; fn(); }, ms); }
  _active() {
    const now = Date.now();
    return this.s.order.filter((id) => { const p = this.s.players[id]; return p && (p.local || now - p.lastSeen < this.cfg.staleMs); });
  }
  get track() { return this.s.tracks[this.s.round] || null; }
  _startPos() { return this.s.settings.start === 'mid' ? this.cfg.midStartMs : 0; }

  async _music(fn) {
    try { await fn(); this.s.err = null; return true; }
    catch (e) { this.s.err = (e && e.message) || String(e); return false; }
  }
  async _play() { const ok = await this._music(() => this.music.play(this.track, this._startPos())); if (ok) this._paused = false; return ok; }
  async _pause() { this._paused = true; return this._music(() => this.music.pause()); }
  async _resume() { const ok = await this._music(() => this.music.resume()); if (ok) this._paused = false; return ok; }

  // ---------- spelare ----------
  handle(msg) {
    if (!msg || typeof msg !== 'object' || !msg.id) return;
    const s = this.s, id = String(msg.id).slice(0, 40);
    const p = s.players[id];
    if (p) p.lastSeen = Date.now();
    switch (msg.t) {
      case 'hello': {
        const name = String(msg.name || '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Spelare';
        if (!p) { s.players[id] = { name, score: 0, lastSeen: Date.now(), local: !!msg.local }; s.order.push(id); }
        else p.name = name;
        this._emit();
        break;
      }
      case 'ping': break;
      case 'leave':
        if (p && s.phase === 'lobby') this.kick(id);
        else if (p) { p.lastSeen = 0; this._checkDone(); this._emit(); }
        break;
      case 'buzz': if (p && msg.n === s.round) this._buzz(id); break;
      case 'answer': if (p && msg.n === s.round) this._answer(id, msg); break;
    }
  }
  kick(id) {
    const s = this.s;
    if (!s.players[id]) return;
    delete s.players[id];
    s.order = s.order.filter((x) => x !== id);
    this._checkDone();
    this._emit();
  }

  // ---------- flöde ----------
  configure({ settings, listTitle, room }) {
    if (settings) this.s.settings = { ...DEFAULT_SETTINGS, ...settings };
    if (listTitle != null) this.s.listTitle = listTitle;
    if (room != null) this.s.room = room;
    this._emit();
  }

  async start(tracks, pool) {
    const s = this.s;
    if (!tracks || !tracks.length) throw new Error('Inga låtar att spela');
    s.tracks = tracks;
    s.pool = pool || tracks.map((t) => `${t.artist} – ${t.title}`);
    for (const id of s.order) s.players[id].score = 0;
    s.round = 0;
    await this._startRound();
  }

  async _startRound() {
    const s = this.s, tok = ++this._tok;
    this._clear();
    s.r = { answers: {}, attempts: {}, locked: [], buzzer: null, lastWrong: null, options: null, correct: -1, startedAt: 0, deadline: 0, clipOn: false, results: null };
    if (s.settings.mode === 'all' && s.settings.answer === 'choice') this._makeOptions();
    s.phase = 'loading';
    this._emit();
    await this._play();
    if (tok !== this._tok) return;
    s.r.startedAt = Date.now();
    s.phase = 'playing';
    this._arm();
    this._emit();
  }

  _makeOptions() {
    const s = this.s, t = this.track, right = `${t.artist} – ${t.title}`;
    const others = shuffle([...new Set(s.pool)].filter((x) => x.toLowerCase() !== right.toLowerCase())).slice(0, 3);
    const opts = shuffle([right, ...others]);
    s.r.options = opts;
    s.r.correct = opts.indexOf(right);
  }

  // Startar klipp- och tidsgränser för läget "playing"
  _arm() {
    const s = this.s, c = this.cfg, clip = s.settings.clip * 1000, tok = this._tok;
    s.r.clipOn = true;
    if (clip) this._timer('clip', clip, async () => { s.r.clipOn = false; this._emit(); await this._pause(); if (tok === this._tok) this._emit(); });
    let ms;
    if (s.settings.mode === 'all') ms = (clip || c.fullClipMs) + (s.settings.answer === 'choice' ? c.choiceMs : c.textMs);
    else ms = clip ? clip + c.buzzWindowMs : c.maxSongMs;
    s.r.deadline = Date.now() + ms;
    s.r.window = ms;
    this._timer('dead', ms, () => this.finish());
  }

  async replay() {
    const s = this.s;
    if (s.phase !== 'playing') return;
    const tok = this._tok;
    this._clear();
    await this._play();
    if (tok !== this._tok || s.phase !== 'playing') return;
    const started = s.r.startedAt;
    this._arm();
    s.r.startedAt = started;
    this._emit();
  }

  _buzz(id) {
    const s = this.s;
    if (s.phase !== 'playing' || s.settings.mode !== 'buzzer' || s.r.locked.includes(id)) return;
    this._clear();
    s.phase = 'buzzed';
    s.r.buzzer = id;
    s.r.deadline = Date.now() + this.cfg.buzzAnswerMs;
    this._timer('dead', this.cfg.buzzAnswerMs, () => this._buzzAnswer(id, { artist: '', title: '' }));
    this._emit();
    const tok = this._tok;
    this._pause().then(() => { if (tok === this._tok) this._emit(); });
  }

  _answer(id, msg) {
    const s = this.s;
    const a = { artist: String(msg.artist || '').slice(0, 80), title: String(msg.title || '').slice(0, 80), choice: Number.isInteger(msg.choice) ? msg.choice : -1 };
    if (s.phase === 'buzzed' && s.r.buzzer === id) return this._buzzAnswer(id, a);
    if (s.phase === 'playing' && s.settings.mode === 'all' && !s.r.answers[id]) {
      a.ms = Date.now() - s.r.startedAt;
      s.r.answers[id] = a;
      if (!this._checkDone()) this._emit();
    }
  }

  async _buzzAnswer(id, a) {
    const s = this.s;
    if (s.phase !== 'buzzed' || s.r.buzzer !== id) return;
    this._clear();
    const j = judge(a, this.track);
    s.r.attempts[id] = { ...a, ...j };
    if (j.okA || j.okT) return this.finish();
    s.r.locked.push(id);
    s.r.lastWrong = { id, artist: a.artist, title: a.title };
    s.r.buzzer = null;
    if (this._active().every((x) => s.r.locked.includes(x))) return this.finish();
    // Fel svar: musiken fortsätter för de andra
    const tok = this._tok;
    s.phase = 'loading';
    this._emit();
    if (s.settings.clip) await this._play(); else await this._resume();
    if (tok !== this._tok) return;
    s.phase = 'playing';
    this._arm();
    this._emit();
  }

  // Avslutar rundan i förtid om alla aktiva har svarat / är utlåsta
  _checkDone() {
    const s = this.s;
    if (!s.r) return false;
    const act = this._active();
    if (!act.length) return false;
    if (s.phase === 'playing' && s.settings.mode === 'all' && act.every((x) => s.r.answers[x])) { this.finish(); return true; }
    if (s.phase === 'playing' && s.settings.mode === 'buzzer' && act.every((x) => s.r.locked.includes(x))) { this.finish(); return true; }
    return false;
  }

  finish() {
    const s = this.s, c = this.cfg;
    if (!['loading', 'playing', 'buzzed'].includes(s.phase)) return;
    this._tok++;
    this._clear();
    const res = {};
    if (s.settings.mode === 'buzzer') {
      // Buzzordning: den som buzzade först får störst bonus om svaret ger poäng
      Object.entries(s.r.attempts).forEach(([id, a], i) => { res[id] = { artist: a.artist, title: a.title, okA: a.okA, okT: a.okT, bonus: c.orderBonus[i] || 0, order: i + 1 }; });
    } else if (s.settings.answer === 'choice') {
      for (const [id, a] of Object.entries(s.r.answers)) {
        const ok = a.choice === s.r.correct;
        const speed = Math.max(0, 1 - a.ms / (s.r.window || 1));
        res[id] = { choice: a.choice, title: s.r.options[a.choice] || '', okA: false, okT: ok, bonus: ok ? Math.round((c.bonus * speed) / 5) * 5 : 0 };
      }
    } else {
      for (const [id, a] of Object.entries(s.r.answers)) res[id] = { artist: a.artist, title: a.title, ...judge(a, this.track), bonus: 0, ms: a.ms };
      // Snabbast helt rätt får störst bonus, sedan 2:a och 3:e
      if (Object.keys(s.players).length > 1) {
        Object.values(res).filter((r) => r.okA && r.okT).sort((x, y) => x.ms - y.ms)
          .forEach((r, i) => { r.bonus = c.orderBonus[i] || 0; r.order = i + 1; });
      }
    }
    for (const [id, r] of Object.entries(res)) {
      r.points = this._points(r);
      if (s.players[id]) s.players[id].score += r.points;
    }
    s.r.results = res;
    s.r.buzzer = null;
    s.phase = 'reveal';
    this._emit();
    // Låt låten spela vidare medan svaret visas
    if (this._paused) { const tok = this._tok; this._resume().then(() => { if (tok === this._tok) this._emit(); }); }
  }

  _points(r) {
    const c = this.cfg;
    if (this.s.settings.mode === 'all' && this.s.settings.answer === 'choice') return r.okT ? c.point + (r.bonus || 0) : 0;
    const base = (r.okA ? c.point : 0) + (r.okT ? c.point : 0);
    if (this.s.settings.mode === 'buzzer') return base ? base + (r.bonus || 0) : 0;
    return base + (r.okA && r.okT ? r.bonus || 0 : 0);
  }

  // Värden kan rätta manuellt på svarsskärmen
  toggle(id, part) {
    const s = this.s;
    if (s.phase !== 'reveal' || !s.players[id]) return;
    const r = s.r.results[id] || (s.r.results[id] = { artist: '', title: '', okA: false, okT: false, bonus: 0, points: 0 });
    if (part === 'A') r.okA = !r.okA; else r.okT = !r.okT;
    const np = this._points(r);
    s.players[id].score += np - r.points;
    r.points = np;
    this._emit();
  }

  async next() {
    const s = this.s;
    if (s.phase !== 'reveal') return;
    if (s.round + 1 >= s.tracks.length) {
      this._tok++;
      s.phase = 'final';
      this._emit();
      await this._pause();
      this._emit();
      return;
    }
    s.round++;
    await this._startRound();
  }

  async again() {
    const s = this.s;
    this._tok++;
    this._clear();
    s.phase = 'lobby'; s.round = -1; s.r = null; s.tracks = [];
    for (const id of s.order) s.players[id].score = 0;
    this._emit();
    if (!this._paused) await this._pause();
  }

  // ---------- det spelarna får se ----------
  public() {
    const s = this.s, now = Date.now(), act = new Set(this._active());
    const out = {
      seq: s.seq, phase: s.phase, room: s.room, list: s.listTitle,
      mode: s.settings.mode, answer: s.settings.answer, clip: s.settings.clip,
      round: s.round + 1, total: s.tracks.length || s.settings.rounds,
      players: s.order.map((id) => ({ id, name: s.players[id].name, score: s.players[id].score, on: act.has(id) })),
      r: null, reveal: null, err: s.err,
    };
    if (s.r && s.phase !== 'lobby' && s.phase !== 'final') {
      out.r = {
        buzzer: s.r.buzzer, locked: s.r.locked, answered: Object.keys(s.r.answers), options: s.r.options,
        remainMs: ['playing', 'buzzed'].includes(s.phase) ? Math.max(0, s.r.deadline - now) : 0,
        clipOn: s.r.clipOn, lastWrong: s.r.lastWrong,
      };
    }
    if (s.phase === 'reveal') {
      const t = this.track;
      out.reveal = { artist: t.artist, title: t.title, year: t.year || null, results: s.r.results };
    }
    return out;
  }

  // ---------- spara/återställ (om värdens sida laddas om) ----------
  serialize() { return JSON.stringify({ s: this.s, at: Date.now() }); }
  restore(json) {
    const d = typeof json === 'string' ? JSON.parse(json) : json;
    if (!d || !d.s) return false;
    this.s = d.s;
    this._paused = true;
    const s = this.s;
    if (['loading', 'playing', 'buzzed'].includes(s.phase)) {
      // En pågående låt kan inte återupptas exakt – visa svaret i stället.
      s.phase = 'playing';
      this.finish();
    }
    return true;
  }
}
