// Låtlistor som enkla textfiler: en låt per rad, "Artist – Titel (år)".
// Valfritt: "| spotify:track:ID" eller en Spotify-länk efter ett lodstreck.

export function spotifyId(s, kind = 'track') {
  const m = new RegExp(`(?:spotify:${kind}:|open\\.spotify\\.com/(?:intl-[a-z]+/)?${kind}/)([A-Za-z0-9]{22})`).exec(s || '');
  return m ? m[1] : null;
}

export function cleanTitle(t) {
  return (t || '')
    .replace(/\s[-–—]\s.*?(remaster|version|edit|mix|mono|stereo|live|single|bonus|from\b|feat|radio|original|deluxe|anniversary|\d{4}).*$/i, '')
    .replace(/\s*[([][^)\]]*(remaster|version|edit|mix|mono|stereo|live|single|bonus|feat|radio|deluxe|anniversary)[^)\]]*[)\]]/gi, '')
    .trim();
}

export function parseList(text, fallbackTitle = 'Egen lista') {
  const out = { title: fallbackTitle, desc: '', tracks: [], skipped: [] };
  for (const raw of (text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = /^#\s*(titel|title|namn|beskrivning|description)\s*:\s*(.+)$/i.exec(line);
      if (m) { if (/^(titel|title|namn)$/i.test(m[1])) out.title = m[2].trim(); else out.desc = m[2].trim(); }
      continue;
    }
    let uri = null;
    const id = spotifyId(line);
    if (id) uri = 'spotify:track:' + id;
    line = line.split('|')[0].replace(/https?:\/\/\S+/g, '').replace(/spotify:track:\S+/g, '').trim();
    line = line.replace(/^\d+[.)]\s+/, '');           // "1. Artist - Titel"
    let year = null;
    const y = /\s*\(((?:19|20)\d{2})\)\s*$/.exec(line);
    if (y) { year = +y[1]; line = line.slice(0, y.index).trim(); }
    const sep = /\s+[–—-]\s+/.exec(line);
    if (sep) {
      const artist = line.slice(0, sep.index).trim();
      const title = line.slice(sep.index + sep[0].length).trim();
      if (artist && title) { out.tracks.push({ artist, title, year, uri }); continue; }
    }
    if (uri && !line) { out.tracks.push({ artist: '', title: '', year, uri }); continue; } // slås upp hos Spotify
    out.skipped.push(raw.trim());
  }
  return out;
}

export function trackKey(t) {
  return (t.artist + '|' + t.title).toLowerCase();
}

export function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
