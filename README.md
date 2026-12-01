# Musikquiz – prototyp

Musikquiz för mobilen: en telefon är värd och styr Spotify, övriga går med via QR-kod
eller en kod på fyra bokstäver. Ingen egen server, ingen installation, inga kostnader per anrop.

## Vad som finns

- **Lobby** med QR-kod och spelkod. Gästerna behöver inget Spotify-konto.
- **Buzzer**: först att trycka stoppar musiken och får 20 s på sig att skriva artist och titel.
  Fel svar = utlåst resten av låten, musiken fortsätter för de andra.
- **Alla svarar**: alla skriver samtidigt (snabbast helt rätt får bonus), eller flerval med fyra alternativ.
- **Poäng**: 100 p för artist, 100 p för titel (flerval: 100 p för rätt). Bonus till de snabbaste som får poäng:
  alla svarar +100/+50/+25, buzzer +50/+25/+10. Ändras i `allBonus` och `orderBonus` överst i `js/engine.js`.
- **Klipplängd**: 3 s, 10 s, 30 s eller hela låten. Start från början eller mitt i låten.
- **Stavningsrättning**: "Madona", "Beatles", "aha", "Guns and Roses", "kram" för "Kräm" godkänns.
  Värden kan alltid rätta om för hand på svarsskärmen.
- **Listor som textfiler** i mappen `lists/`, plus egna listor som klistras in eller laddas upp i appen,
  eller hämtas från en Spotify-spellista du äger.
- **Demoläge utan Spotify** (pip i stället för musik) för att prova flödet.

## Lägga upp den (GitHub Pages)

Sidan måste ligga på en https-adress för att Spotify-inloggningen ska fungera.

1. Skapa ett publikt repo, t.ex. `musikquiz`, och lägg hela den här mappen i det.
2. Settings → Pages → Deploy from branch → `main` / root.
3. Adressen blir `https://<användare>.github.io/musikquiz/`.

## Koppla Spotify (en gång)

1. Öppna sidan, välj **Jag är värd** → **Spotify**. Där står vilken *Redirect URI* du ska använda.
2. På <https://developer.spotify.com/dashboard>: **Create app**, klistra in Redirect URI, kryssa i **Web API**.
3. Kopiera appens **Client ID** till sidan och logga in. Kräver Spotify Premium.
4. Öppna Spotify-appen på telefonen och spela något en sekund så att den syns under **Spela på**.
   Tryck **Testa ljudet**.

Bara värden loggar in, så Spotifys gräns på fem användare per app spelar ingen roll.

## Listformat

```
# Titel: Sommarhits
# Beskrivning: Valfri rad
ABBA – Dancing Queen (1976)
Kent - Kräm
Roxette – Joyride | spotify:track:…   (valfritt: peka ut exakt inspelning)
```

En låt per rad, `Artist – Titel`, årtal i parentes är valfritt. För att lägga till en inbyggd lista:
lägg filen i `lists/` och lägg till en rad i `lists/index.json`.

## Bra att veta

- Versionsnumret står längst ner på startsidan. Vid varje ny version byts numret i `version.json`, `index.html`
  och js-filerna, så ladda alltid upp alla filer tillsammans. Telefonerna hämtar då den nya versionen nästa gång sidan öppnas.

- Telefonerna pratar med varandra via en publik MQTT-server (EMQX, med HiveMQ och Mosquitto som reserv).
  Inget konto behövs. Vill du använda en egen: lägg till `?broker=wss://…` i adressen.
- Om Spotify-appen somnat visas en röd rad hos värden. Öppna Spotify, tryck play, gå tillbaka och tryck **Spela igen**.
- Laddas värdens sida om finns knappen **Fortsätt spelet** på startsidan. Poängen ligger kvar.
- Inte med i prototypen ännu: röstsvar, "röda tråden", AI-genererade teman.
