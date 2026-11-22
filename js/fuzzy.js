// Stavningstolerant rättning av artist- och titelsvar.

const NUM = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };

export function norm(s, { keepParens = false } = {}) {
  let t = (s || '').toLowerCase();
  t = t.replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/đ/g, 'd').replace(/ł/g, 'l');
  t = t.normalize('NFD').replace(/[̀-ͯ]/g, '');
  t = keepParens ? t.replace(/[()[\]]/g, ' ') : t.replace(/\(.*?\)|\[.*?\]/g, ' ');
  t = t.replace(/\s[-–—]\s.*$/, ' ');            // " - Remastered 2011"
  t = t.replace(/\b(feat|ft|featuring)\b.*$/, ' ');
  t = t.replace(/&|\+/g, ' and ').replace(/\b(och|n)\b/g, ' and ');
  t = t.replace(/['’`´]/g, '');                   // don't -> dont
  t = t.replace(/[^a-z0-9 ]/g, ' ');
  t = t.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (m) => NUM[m]);
  t = t.replace(/\b(doktor|doctor)\b/g, 'dr').replace(/\bmister\b/g, 'mr');
  t = t.replace(/^\s*the\s+/, ' ');
  return t.replace(/\s+/g, ' ').trim();
}

// Damerau–Levenshtein (omkastade bokstäver räknas som ett fel)
export function distance(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev2 = null, prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
    }
    prev2 = prev; prev = cur;
  }
  return prev[n];
}

function allowed(len) {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 8) return 2;
  return Math.min(4, Math.floor(len * 0.25));
}

function closeEnough(ans, target) {
  const a = ans.replace(/ /g, ''), t = target.replace(/ /g, '');
  if (!a || !t) return false;
  if (a === t) return true;
  // Rena siffersvar ("1999", "99") måste vara exakta
  if (/^\d+$/.test(t)) return false;
  if (distance(a, t) <= allowed(t.length)) return true;
  // Svaret innehåller hela målet ("madonna like a prayer" i ett fält)
  if (t.length >= 4 && a.includes(t)) return true;
  // Svaret är en tydlig början av målet ("smells like teen")
  if (a.length >= 5 && a.length / t.length >= 0.6 && distance(a, t.slice(0, a.length)) <= allowed(a.length) - 1) return true;
  return false;
}

export function matchTitle(answer, title) {
  const a = norm(answer, { keepParens: true });
  if (!a) return false;
  const targets = new Set([norm(title), norm(title, { keepParens: true })]);
  // Titel där huvuddelen står i parentes: "(I Can't Get No) Satisfaction"
  const inner = /\((.*?)\)/.exec(title || '');
  if (inner && norm(inner[1]).replace(/ /g, '').length >= 5) targets.add(norm(inner[1]));
  for (const t of targets) if (closeEnough(a, t)) return true;
  return false;
}

export function artistParts(artist) {
  const whole = norm(artist, { keepParens: true });
  const parts = (artist || '')
    .split(/\s*(?:,|&|\+|\/|\bfeat\.?|\bft\.?|\bfeaturing\b|\bx\b|\bmed\b|\boch\b|\band\b|\bvs\.?)\s*/i)
    .map((p) => norm(p, { keepParens: true }))
    .filter((p) => p.replace(/ /g, '').length >= 2);
  return [...new Set([whole, ...parts])].filter(Boolean);
}

export function matchArtist(answer, artist) {
  const a = norm(answer, { keepParens: true });
  if (!a) return false;
  return artistParts(artist).some((t) => closeEnough(a, t));
}

export function judge(answer, track) {
  return {
    okA: matchArtist(answer?.artist, track.artist),
    okT: matchTitle(answer?.title, track.title),
  };
}
