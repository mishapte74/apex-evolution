# Apex Evolution — browser game + multiplayer real

## Publicare gratuită: Render + Supabase (2026-12-27)

Jocul și serverul multiplayer rulează pe **Render** (Web Service gratuit,
512 MB RAM, WebSocket). Conturile cu parolă, skinurile, monedele, misiunile
și prietenii se salvează permanent în **Supabase Postgres**, într-un singur
rând JSONB (`public.apex_state`). Fără variabile Supabase, serverul cade
automat pe fișierul local `data/data.json` (bun local; pe Render discul e
efemer, deci conturile s-ar reseta la redeploy).

### Pași (o singură dată, conturile sunt ale proprietarului)

1. **Supabase**: creează un proiect gratuit pe supabase.com.
2. În Supabase → **SQL Editor** → New query, lipește tot conținutul din
   `supabase-schema.sql` și apasă **Run**. (Creează tabela `apex_state` cu
   RLS activat și fără acces public din browser.)
3. În Supabase → **Project Settings → API**, copiază:
   - **Project URL** → va fi `SUPABASE_URL`
   - cheia **`service_role`** (secretă!) → va fi `SUPABASE_SERVICE_ROLE_KEY`
   - NU folosi cheia `anon` și NU pune cheia `service_role` în GitHub,
     în `index.html` sau în chat — doar în Render, la pasul 6.
   - Alternativă: Supabase → Connect → connection string URI →
     `DATABASE_URL` (serverul folosește atunci Postgres direct, prin `pg`).
4. **GitHub**: creează un repo nou (ex. `apex-evolution`) și urcă fișierele
   din pachetul de deploy: `index.html`, `server.js`, `package.json`,
   `package-lock.json`, `render.yaml`, `README.md`, `supabase-schema.sql`,
   `.env.example`, `.gitignore`. Nu urca `node_modules/` sau `data/`.
5. **Render**: cont gratuit pe render.com (login cu GitHub) →
   **New + → Web Service** → alege repo-ul `apex-evolution`.
   Runtime **Node**, Build Command `npm install`, Start Command
   `npm start`, Instance Type **Free**. (Sau **New + → Blueprint** cu
   `render.yaml` din repo.)
6. În Render → serviciul tău → **Environment**, adaugă o singură variantă:
   - `SUPABASE_URL` = Project URL din pasul 3, și
     `SUPABASE_SERVICE_ROLE_KEY` = cheia `service_role`; **sau**
   - `DATABASE_URL` = connection string-ul Postgres din pasul 3.
7. **Create Web Service** și așteaptă deploy-ul. Linkul public va fi
   `https://apex-evolution.onrender.com` (dacă numele e liber; altfel
   Render îți dă un nume apropiat). Acel link îl dai prietenilor și îl
   poți căuta/distribui ca orice site.
8. Verifică: deschide `https://<linkul-tău>/healthz` — trebuie să scrie
   `"persistence":"supabase-rest"` (sau `"postgres"`). Dacă scrie
   `"local"`, variabilele din pasul 6 lipsesc sau sunt greșite.
9. Test final: fă-ți cont în joc (Register), cumpără/echipează ceva,
   apoi în Render apasă **Manual Deploy → Deploy latest commit** (sau
   Restart) și loghează-te din nou — skinurile/monedele trebuie să rămână.

Limite gratuite, sincer: Render free adoarme după ~15 minute fără
jucători și primul vizitator așteaptă ~1 minut trezirea; Supabase free
poate pauza proiectul după o perioadă lungă fără activitate (se
repornește din dashboard). Pentru jocul cu prietenii e suficient.

Actualizări viitoare: modifici fișierele în GitHub → Render face
redeploy automat; conturile din Supabase rămân.

Baza: `candidate-v2/index.html` (Fish_Evolution.html). Multiplayer: cod DeepSeek
(`server.js` + patch client), integrat cu adapter pe variabilele jocului
(`player`, `bots`, `cam`, `drawAnimal`, `SPECIES`).

## Cum joci multiplayer
```
npm install
node server.js
```
Apoi deschide http://localhost:8080 — serverul servește și jocul, și WebSocket-ul
pe același port. Prietenii de pe aceeași rețea intră pe http://IP-ul-tău:8080.
Pe internet: port-forwarding / server mic / tunnel, sau `?server=wss://...` în URL.

La intrare alegi **Play Online** (numele se sincronizează cu meniul jocului)
sau **Play Offline** (boți locali). Singur (online sau offline) ai 6 boți;
fiecare om în plus retrage un bot. Leaderboard-ul multiplayer e cu jucători
reali, te poți mânca cu alții (serverul decide),
respawn la tier 0.

Deschis direct ca fișier, jocul merge offline; online încearcă ws://localhost:8080.

## Testat headless (2026-12-27)
- HTTP 200, index servit de server.js
- 2 clienți WebSocket: join, snapshot reciproc (specie/radius), leaderboard real
- Eat server-side: Bob (r90) a mâncat Alice (r27) → death/kill cu gain, respawn
- Sintaxă JS verificată pe ambele scripturi + server.js

## Defecte / limite cunoscute
- Poziția e client-authoritative (serverul doar limitează viteza/teleportul);
  XP/radius vin de la client — un client modificat poate trișa. Fără anti-cheat serios.
- Mâncarea, prada și animalele terestre sunt locale per jucător (nu sincronizate);
  sincronizați sunt doar jucătorii, mâncatul între ei și leaderboard-ul.
- La moartea de la alt jucător, overlay-ul de respawn e cel de multiplayer;
  progresul local (misiuni/coins/skinuri) rămâne, dar XP/tier se resetează.
- Fără server public: pentru prieteni pe internet trebuie host/tunnel.
- Desenarea celorlalți folosește `drawAnimal` al jocului; nu a fost verificată
  vizual într-un browser real (doar headless, protocol + sintaxă).

## Fish render v2 (2026-12-27)
Peștii (clownfish, sardine, shark, anglerfish) sunt desenați cu
`fish-render-deepseek.js` (DeepSeek): solzi procedurali din noise,
shading tip normal-map, luciu umed după roughness, înotătoare
translucide (subsurface scattering), rim light, caustice animate.
Adapter în `drawAnimal`: paleta vine din culorile jocului/skinuri,
gura de mușcătură și momeala angler-ului sunt desenate peste profil.
Celelalte animale rămân cu desenul original. `drawVignette` din
DeepSeek nu e folosit (jocul are deja vignetă proprie).
Adaptări la integrare: offset caustice scalat la mărimea peștelui
(altfel dispăreau la pești mici) și respectarea globalAlpha
(hurt-flicker / stealth).
Testat headless cu canvas mock: sintaxă OK pe toate scripturile,
fără NaN, ~235 ops + ~12 gradiente/pește, ~1,5ms/frame JS pentru
40 de pești (fără rasterizare). Screenshot neverificat: Chromium
local e blocat de policy.

## Boți adaptivi online (2026-12-27)
Patch DeepSeek v2 (`multiplayer-patch-v2-deepseek.js`, sursa originală) integrat
cu adaptările locale v1 păstrate (server URL, nume, moarte/respawn, drawAnimal
cu cameră centru/zoom, leaderboard, fish render neatins). Populația țintă a
fost inițial 19 (1 om + 18 boți); din declutter (mai jos) e 7: singur ai
6 boți, fiecare om în plus retrage un bot (treptat, cei departe/off-screen
primii, cu hysteresis 1,2s), iar când oamenii pleacă boții revin din pool
(aceiași boți, cu XP-ul lor). Offline = tot 6 boți.
Adaptări necesare: jocul are doar `spawnBots()` care resetează tot, deci
spawn-ul individual e pool + `makeAnimal`; camera jocului e centru+zoom, nu
colț-stânga-sus cum presupunea patch-ul.
Testat headless (harness Node cu DOM/WebSocket stub, patch-ul real din index):
singur 18 boți → 2 oameni 17 (pool 1) → 5 oameni 14 (pool 4) → singur din
nou 18 (pool 0, nume unice). Server real + 2 clienți: snapshot reciproc cu
ambii jucători, index servit cu fish render + boți adaptivi.
Limite: boții sunt locali per client (fiecare jucător are boții lui, nu sunt
sincronizați între oameni); la ≥7 oameni boții ajung la 0.

## Responsive (PC + mobile)
DeepSeek responsive patch integrated adapted to the real HUD IDs
(`responsive-patch-deepseek.html` = source, `responsive-adapted.html` = adapted).
Phone portrait: leaderboard compact + collapsed by default (tap to expand,
top 5 + your row), XP/alive/kills columns trimmed to XP, bars above a
bottom dock (minimap | SPRINT | combat/MENU). Phone landscape, tablet and
desktop layouts included. The patch's DPR wrapper and duplicate joystick
were dropped: the game already handles DPR and touch steering.

## Declutter (2026-12-27)
DeepSeek mobile-fix patch (`declutter-deepseek.js` = sursa,
`declutter-adapted.html` = blocul adaptat injectat în index). Selectorii
generici au fost scoși (ar fi stricat minimap-ul/iconițele și butoanele de
meniu); CSS-ul țintește doar ID-urile reale ale HUD-ului.
- **Boți: 6 singur** (MP `TARGET_POPULATION=7`, `MAX_BOTS=6`); 2 oameni = 5
  boți, 7+ oameni = 0. Boții păstrați sunt un spread de XP (tier-uri variate),
  cei scoși merg în pool-ul MP și pot reveni.
- **Mult mai puține animale**: pradă ~121 → ~56, terestre 88 → ~42, păsări
  34 → ~19, tăiate per specie+zonă (cei mai departe de jucător primii, doar
  far/off-screen), deci nicio specie/biome nu dispare. Jocul respawnează
  animalele în loc, deci array-ul scurt rămâne scurt; la newRun se re-taie
  la aceleași ținte. Total animale ~261 → ~123.
- **Butoane mobile mici**: portret SPRINT 52px, MENU 38px înălțime, HOLD
  28px, minimap 86×34, bare HP/XP de 18px, leaderboard ≤168px, cardul de
  unlock și banner-ul de evoluție compacte, leaderboard-ul multiplayer
  duplicat ascuns pe telefon. Landscape și tabletă la fel, mai mici.
  Desktop neschimbat.
- Toast-uri pe rând, deduplicate (unul câte unul, prin toast-ul jocului).
Testat headless: sintaxă OK pe toate 5 scripturile + server.js; harness cu
populațiile reale (18/121/88/34 → 6/56/42/19, specii păstrate, newRun
re-tăiat la aceleași ținte, toast dedup); server real HTTP 200 cu noul
index + 2 clienți WebSocket cu snapshot reciproc; layout calculat fără
suprapuneri la 360/390/430 portret și landscape. Screenshot neverificat:
Chromium local e blocat de policy — verificarea vizuală rămâne pe telefon.

## Polish (2026-12-27)
DeepSeek polish patch (`polish-deepseek.js` = sursa, `polish-adapted.html`
= blocul adaptat). Patch-ul brut nu ar fi avut efect: selectorii de banner
nu există în joc, camera lui era suprascrisă de `update()`, iar animațiile
scriau proprietăți `_polish*` pe care `drawAnimal` nu le citește. Adaptat:
- **Textul de sus scos**: `#abilityHint` (pastila permanentă cu abilitatea,
  ex. „You are a bird!...") e ascuns complet.
- **Animale mari mai mici pe ecran**: zoom-ul camerei scade mai puternic cu
  tier-ul (exponent 0.34 → 0.55), lungimea desenată e plafonată la 24% din
  latura scurtă a ecranului, clamp-ul inferior coborât 0.42 → 0.16 (forța
  zoom mare pe portret). Tier maxim: ~179px → ~74px pe telefon portret,
  ~194 → ~94 landscape, ~253 → ~174 desktop. Tier mic neschimbat.
- **Animații mai bune**: faza de înot/zbor/pas vine din `tailPh` (avansează
  cu viteza) + idle lent, amplitudine după viteză, squash & stretch ușor,
  bob perpendicular, pas de picior după viteză. Înainte frecvența era fixă.
- **Plante -70%**: copaci (păstrați cei cu fructe), trestii, iarbă de mare,
  corali și alge de pădure tăiate uniform la 30%; tufele de iarbă de pe
  uscat mult mai rare, mai puține fire per smoc de iarbă de mare.
Declutter-ul (6 boți, butoane mici, toast-uri pe rând) neatins.
Testat headless: sintaxă OK pe toate 6 scripturile + server.js, tabel zoom
vechi→nou la portret/landscape/desktop, trim decor simulat (fructe păstrate),
server HTTP 200 cu noul index. Screenshot neverificat (Chromium blocat).


## Revert stil animale (2026-12-27)
Renderul realist pentru toate speciile a fost scos la cererea lui misha
(„Arătau mai bine înainte"). Animalele revin la stilul anterior: chunky
original pentru majoritatea speciilor, fish-render v2 păstrat pentru
pești/rechin/angler. Declutter, polish, responsive și multiplayer
neatinse. Sursele realistic rămân arhivate în folder, dar nu mai sunt
încărcate în joc și nu intră în zip.

## Species evolution choice (2026-12-27)
- Chunky original style restored for fish/shark/angler (realistic side-profile disabled — misha: "Arătau mai bine înainte").
- 41 species total (19 new: goldfish, puffer, jellyfish, catfish, stingray, fox, seal, owl, dolphin, wolf, bear, orca, whale, otter, octopus, bat, phoenix, kraken + existing). New species reuse chunky kinds with own colors, speed/armor modifiers.
- At each tier 1-11 the player chooses 1 of 3 animals (water/land/sky mix) via tap cards with icons; auto-picks first after 10s. Bots pick varied species by name hash, stable per bot.
- DeepSeek source: species-evolution-deepseek.js (adapted — its tier/ID scheme did not match the game, so registry/choices were mapped onto game SPECIES/TIER_XP).

## Mapă: cer mare + dive păsări (2026-12-27)
DeepSeek map patch (`map-deepseek.js` = sursa) presupunea altă lume
(200000×40000, biome noi, chunk-uri) — incompatibil cu harta aprobată,
deci intențiile au fost adaptate pe coordonatele reale, fără a mișca
biomele/tunelele/spawn-urile și fără a atinge speciile chunky (41):
- **Cer mult mai mare**: lumea se extinde în sus până la `SKY_TOP=-2800`
  (cer 520 → 3320px). Zburătorii urcă până sus, camera îi urmează,
  gradientul de cer/norii/stelele/soarele acoperă tot cerul, minimapa
  include cerul. Peștii/animalele de uscat au tavanul vechi.
- **Dive în apă**: duck/seagull/pelican/eagle/owl — împingi tare în jos
  peste apă și intră sub suprafață (splash), înoată mai încet până la
  680px adâncime, flotabilitate ușoară spre suprafață, ieși împingând
  în sus (sare afară). Oxigen ~14s sub apă pentru jucător (banner de
  aer refolosit), apoi HP scade. Dragon/phoenix/bat nu dau dive;
  pe uscat pasărea aterizează normal. Boții/păsările NPC vânează pradă
  până la adâncimea de dive (`canReach` extins), wander în tot cerul.
- **Server**: clamp-ul y acceptă `SKY_TOP` (înainte tăia la 0, deci un
  jucător sus în cer ar fi fost teleportat la suprafață pentru ceilalți).
Testat headless: sintaxă OK pe toate cele 6 scripturi + server.js;
harness cu `physics()` real extras din index — eagle urcă la y≈-2772,
duck dive până la limita 1200 (=520+680) și iese la suprafață,
dragon nu dă dive, duck pe uscat aterizează, peștele rămâne sub apă;
server real HTTP 200 + 2 clienți WebSocket, y negativ (-2074) păstrat
în snapshot. Screenshot neverificat (Chromium local blocat de policy).

## Animale: revenire la chunky original (2026-12-27)
Animalele ChatGPT top-down au fost scoase la cererea lui misha („Arată
oribile animalele, revino") — scriptul lor + adapterul din `drawAnimal`
eliminate din `index.html`, zero referințe rămase. Toate cele 41 de specii
sunt desenate din nou cu desenul chunky original al jocului (inclusiv
iconițele din meniu/enciclopedie/cardurile de evoluție); renderul realist
side-profile pentru pești rămâne dezactivat. Sursa `animals-chatgpt.js`
rămâne arhivată în folder, dar nu mai e încărcată și nu intră în zip.
Păstrate neatins: fix-ul cardurilor de evoluție apăsabile, mapa cu cer
mare + dive, declutter-ul (6 boți, animale puține, butoane mici), polish,
responsive și multiplayer.

## Bugfix iPhone: carduri evoluție apăsabile (2026-12-27)
Sursa DeepSeek `iphone-bugfix-deepseek.js`, adaptată (patch-ul brut căuta
`window.EVO`/`window.MAP`, inexistente în joc). **Cauza rădăcină:** `#evoChoice`
e în `#hud{pointer-events:none}` și nu avea override — tap-urile treceau prin
carduri pe canvas. Fix: `pointer-events:auto` + `touch-action:manipulation` pe
`#evoChoice`/`.evoCard`, copiii cardului `pointer-events:none` (tap-ul cade pe
buton), banner/toast/status nu blochează, handler `pointerup`+`touchend`+`click`
cu guard anti-dublu (iOS poate înghiți click-ul). Plus: bannerul de aer are
histerezis (nu mai pâlpâie la linia apei), toast-ul „Hidden in the kelp" are
cooldown 30s. Testat headless: sintaxă OK, tap iPhone simulat
(pointerup→touchend→click) alege exact o dată, server HTTP 200.

## Animale pixel art (2026-12-27)
Misha a ales stilul pixel art (rechinul #4 din cele 10 stiluri). PDF-urile
ChatGPT cu codul pixel au venit goale („Images are still loading"), deci
stilul e aplicat pe animalele chunky aprobate: `drawAnimalChunky` (desenul
original, redenumit) e randat pe o grilă logică 68x60 și mărit cu
`imageSmoothingEnabled=false`. Toate cele 41 de specii, inclusiv iconițele
din meniu/enciclopedie/cardurile de evoluție și ceilalți jucători
multiplayer, ies pixel art; animația (wag/flap/pas, squash, gură, hurt) și
skinurile rămân. Sursa wrapper-ului: `pixel-animals-adapted.js`, preview:
`pixel-animals-grid.png` (randat din codul real, headless).
Testat: sintaxă OK pe toate cele 6 scripturi + server.js; harness cu
`drawAnimal` real pentru toate cele 41 de specii (blit pixel, unghi
restaurat, fără NaN), unghiuri/flip, skin; server real HTTP 200 + 2 clienți
WebSocket cu snapshot reciproc. Screenshot în browser real neverificat aici.

## Decor pixel art: plante, roci, cristale (2026-12-27)
DeepSeek pixel-decor (`pixel-decor-deepseek.js` = sursa,
`pixel-decor-adapted.js` = adaptarea, preview `pixel-decor-grid.png`).
Patch-ul brut nu a fost lipit: presupunea lume 200000x40000, cameră colț,
biome `window.MAP` și desena decor extra peste cadrul finit prin RAF;
pictorii lui scalau coordonatele 2-3x în canvasuri de 1x, deci sprite-urile
erau tăiate. Adaptat: pictori corectați la 1 pixel logic, cache de
sprite-uri, blit cu `imageSmoothingEnabled=false` pe itemele existente
(rocksD/kelps/corals/crystals/reeds/trees/icebergs/kelpStalks), deci
plasarea, densitatea (declutter, plante -70%) și gameplay-ul rămân.
Cristalele păstrează culorile + glow pulsant, coralii culorile lor,
copacii fruct/pin/cactus, sway în trepte pixel. Testat headless:
sintaxă OK pe toate cele 6 scripturi + server.js, 19 sprite-uri randate
în preview din codul real, server HTTP 200 + 2 clienți WebSocket.
Limite: formele sunt blocuri rectangulare (stilul pictorilor DeepSeek —
coral/cristal ca bare cu vârf, iarbă ca coloane, copac straturi),
tunelele (stalactite/cristale/pietricele) și terenul rămân smooth;
screenshot în browser real neverificat aici.

## Alge, HUD, reguli (2026-12-27, patch-uri DeepSeek adaptate)
Surse: `algae-kelp-coral-fix-deepseek.js`, `no-fruit-marker-deepseek.js`,
`evo-layout-tutorial-remove-deepseek.js`, `leaderboard-bots-deepseek.js`
(nu lipite brut — căutau elemente inexistente; intențiile aplicate pe codul
real). Nu a existat un fișier separat de reguli; regulile de mai jos sunt
implementate direct după răspunsurile lui misha.
- Alge/kelp: 5 fire ondulate subțiate spre vârf, fără bare/platformă;
  coral ramificat cu vârfuri deschise, fără platformă. Sway lent pe
  segmente (`_pdBlitSway`, ciclu ~4.2s, baza fixă, vârful se mișcă cel
  mai mult, offset întreg pixel). Preview: `algae-coral-preview.png`.
- Markerul Fruit (săgeata de pe margine + punctele de pe minimapă) scos;
  fructele rămân în lume (spawn, mâncat, misiune, skin).
- Evolve: panou mai îngust și mai înalt (max 340px, 88dvh), carduri pe o
  coloană, iconiță stânga + nume/tag dreapta; tap-ul iPhone păstrat.
- Boxul de start scos: fără banner „Good luck" și fără toast „Hidden in
  the kelp" (eticheta mică hidden rămâne).
- Leaderboard: boții apar cu badge BOT atât în clasamentul principal
  (împreună cu jucătorul și oamenii reali online), cât și în panoul
  multiplayer online (oameni + boți, sortați după XP).
- Party fără friendly fire: câmp opțional „Party code" la join; prietenii
  cu același cod nu se pot mânca între ei (verificat pe server). Fără cod
  sau cod diferit = PvP normal.
- Moarte = pierzi tot progresul: respawn gratuit la Tier 1, XP/kills/tier
  resetate (și pe server la respawn multiplayer). Nu mai există revive
  care păstrează tierul.
- Tap = sprint/jump (click/tap scurt, butonul SPRINT, tap pe ecran pe
  telefon); hold = abilitatea specială încărcată (mușcătură dash), butonul
  HOLD sau ținere apăsat.
Testat headless: sintaxă OK scripturi + server.js; sway numeric
(vârf ±8px, mijloc ±2, bază 0); server real HTTP 200 + 2 clienți:
același party suprapuși după protecția de spawn = 0 morți, party scos =
mâncat, respawn OK, leaderboard server corect. Screenshot în browser
real neverificat aici (Chromium blocat de policy).

## Hard systems Claude (2026-12-27, mesaj staged retrimis după limita free)
Mesajul staged din chatul Claude e6a5051b a fost trimis neschimbat la
15:23 EET (limita free se resetase la 15:20; după răspuns, noua limită:
20:20). Claude nu văzuse jocul în acel chat, deci a livrat un joc de
înlocuire complet (package.json + public/shared.js + server.js +
public/index.html), netestat de el — NU a fost lipit peste jocul aprobat
(41 specii pixel, hartă, party, reguli). Sursa: `claude-hard-systems/`
(răspunsul extras + PDF-ul paginii + copiile dinainte de integrare).
Principiile lui au fost adaptate pe codul real, doar pentru ce lipsea
(cardurile apăsabile, cerul mare + dive existau deja via DeepSeek):
- **Animalul exact în centrul ecranului**: `cam.x/y = player.x/y`, fără
  lead pe viteză și fără clamp la marginile lumii; zoom-ul rămâne neted.
- **Fugă / contraatac la atac** (`provokedDesired`): atacatul își
  amintește atacatorul 6s; cel mai mic (sau rănit <30% HP) fuge cu
  viteză +12%, cel mai mare/similar contraatacă (urmărește + mușcă,
  inclusiv similar ca mărime, prin `npcCombat`). Renunță la >1600px.
- **Movement/server**: snapshot-ul trimite acum și `vx/vy`, clientul
  extrapolează ceilalți jucători max 150ms (fără lag în urma poziției);
  bug server reparat: `dt`-ul de validare anti-teleport se calcula după
  suprascrierea lui `lastSeen` (dt≈0 → rubber-band după lag), acum e
  timpul real între mesaje `state`.
Testat headless: sintaxă OK (6 scripturi inline + server.js); harness cu
`provokedDesired` real (mic fuge, mare contraatacă, rănit fuge, expirat
= null); server real HTTP 200 + 2 clienți WebSocket (vx în snapshot,
mișcare legitimă după 400ms lag acceptată, fără rubber-band).
Screenshot în browser real neverificat aici.

## Cristale + abisuri multiple + înec (2026-12-27)
- Cristale: clustere unice per seed (3-8 cioburi înclinate, ascuțite), înfipte în sol, aliniate la pantă, fără platformă; sursa DeepSeek `crystals-abyss-deepseek.js` adaptată la harta reală.
- 6 abisuri: Lake Abyss, Reef Trench, Ocean Abyss, Deep Trench, Abyss (mare), Arctic Abyss — tranșee adâncite în teren, cristale + angler/sardine în fiecare, marcate pe minimapă.
- Înec: animalele de pământ și aer au oxigen sub apă cu bară vizibilă (pământ ~9s, aer ~7s, păsări dive 14s, amfibii 20-45s); bule, HP scade la 0, moarte prin înec; boții/NPC fug spre suprafață/mal și se îneacă la fel. Sursa: `land-air-drowning-deepseek.js`.

## Decor aliniat la pantă (2026-12-27)
- Plante, copaci, cactuși, tufișuri, roci, corali, alge și cristale se rotesc după `groundAngle` în jurul bazei (copaci 60%, cactus/tufiș 75%, roci 90%, restul 100%), baza e exact pe teren și îngropată, cu umbră de contact pe pantă — nimic nu stă orizontal pe pantă. Icebergurile plutesc orizontal intenționat. Iarba/florile/pietricelele/scoicile din teren folosesc `groundY` real la bază. Sursa DeepSeek `terrain-decor-alignment-deepseek.js` adaptată, nu lipită brut.

## Alge verticale (2026-12-27)
- Kelp/seaweed/reeds: prinse de pământ de-a lungul pantei la rădăcină, apoi centrul se curbează și se îndreaptă vertical spre suprafață (curbura se termină la 35% din înălțime, vârful mereu vertical), cu sway lent pe segmente. Nu mai sunt rotite diagonal cu panta. Restul decorului păstrează alinierea la pantă. Sursa DeepSeek `kelp-upright-deepseek.js` adaptată în `_pdBlitSway`/`_pdKelpTheta`, nu lipită brut (presupunea `window.MAP`/`PIXEL_DECOR`). Preview schematic: `kelp-upright-preview.png`.

## Păduri de kelp (2026-12-27)
- Kelpul nu mai e împrăștiat fir cu fir: crește doar în 4 zone grupate (lac 17550-18700, recif 28150-30600, ocean 39750-42100 și 44200-45800), mai dens în interior (smocuri la ~46px, tulpini la ~105px).
- Mai mic: tulpinile pădurii 150-240px (înainte până la ~500px), smocurile ~55-105px (înainte 110-235px). Ascunderea în kelp funcționează doar în cei 250px de deasupra solului din zone.
- Patch-ul de polish nu mai subțiază kelpul la 30% (pădurile sunt intenționat dense). Sursa DeepSeek `kelp-forests-deepseek.js` adaptată la harta reală (zonele ei erau pentru lume 200000px), nu lipită brut. Preview schematic: `kelp-forests-preview.png`.

## Prieteni, zi/noapte, muzică, skinuri/misiuni (2026-12-27)
Sursa DeepSeek `friends-lobby-daynight-audio-shop-deepseek.js` (file 11) era un
patch generic de server (protocol hello/lobby inexistent aici); sistemele au
fost adaptate pe protocolul real join/state/respawn, nu lipite brut:
- **Prieteni după username** (buton ♥ Friends): cerere → accept/refuz, listă
  cu online/offline, buton Join. Prietenul trebuie să fi intrat online o dată
  (contul se creează la join). Aceeași lume = același lobby.
- **Spawn lângă prieteni**: la join și la respawn, dacă un prieten mutual e
  online, apari lângă el (+240px). **Prietenii nu se pot răni**: serverul nu
  îi mănâncă între ei (ca party-ul, dar permanent, după username).
- **Zi/noapte**: ciclu 10 minute reale = 24h în joc, autoritar pe server
  (broadcast la 5s), boot la 09:00; noaptea întunecă ecranul, pill ☀/🌙 cu
  ora. Offline: același ciclu local.
- **Muzică**: buclă sintetizată lentă (WebAudio, gamă diferită noaptea),
  pornește la prima atingere; sunetele existente rămân. Butonul Sound le
  oprește pe amândouă.
- **Skinuri cu monede din misiuni**: Ice 60, Pink 80, Gold 100, Lava 120,
  Neon 200 — cumpărare din meniu (sau deblocate prin realizări, ca înainte).
  Online, monedele/skinurile/misiunile sunt validate și salvate pe server
  (`data/data.json`, bonus zilnic +50); skinul echipat se vede la ceilalți
  jucători, prietenii au ♥ în nume.
- Limită de atunci, rezolvată ulterior: pe Render free discul e efemer,
  deci conturile se salvau doar local; acum persistența e în Supabase
  (vezi secțiunea de publicare de sus), cu fișierul local doar fallback.
Testat headless: sintaxă OK (7 scripturi + server.js); server real + 3
clienți: cerere/accept prietenie, Join teleport lângă prieten, suprapuși
mare+mic prieteni = 0 morți, rejoin spawn lângă prieten, monede 20→120→135
(misiune), cumpărare Gold 100 → 35 monede, day/night în welcome, HTTP 200.
Screenshot în browser real neverificat aici.

## Swamp/Arctic mari + login + animale detaliate (2026-12-27)
- Lumea 62000 -> 74000px: Swamp 8000 -> 14000 (canale/insulițe noi, trestii pe tot), Arctic 8000 -> 14000 (gheață nouă + lac de topire + iceberguri). Restul biomelor deplasate, nu micșorate.
- Login cu parolă: Register/Login în meniu, parolă hash scrypt pe server, token 30 zile în browser; contul ține skinuri/monede/misiuni/prieteni. Numele înregistrat nu poate fi folosit fără login. Pe Render, conturile se salvează permanent în Supabase (vezi sus); fără variabilele Supabase, fallback-ul local s-ar reseta la redeploy.
- Animale: grilă pixel 68x60 -> 136x120 (detaliu dublu, același stil), model per skin (gold sclipiri, pink inimioare, ice fulgi, lava crăpături, neon dungi luminoase) + punctare solzi/pene/blană.

## Mărime fixă, fără creștere din XP (2026-12-27)
- Mâncatul dă doar XP/scor. Animalul nu crește treptat: raza e fixă per
  tier (`TIER_R`) și se schimbă doar când evoluezi (evoluția rămâne
  opțională — XP peste prag nu te mărește înainte să alegi).
- Serverul ignoră raza trimisă de client și o fixează după tier; la eat
  crește doar scorul, nu raza/HP-ul maxim.
- Patch-urile DeepSeek 15-16 adaptate pe codul real (tabelul lor de specii
  nu corespundea id-urilor/mărimilor jocului); sursele:
  `fixed-size-server-deepseek.js`, `fixed-size-client-deepseek.js`.

## Toasturi mici + hartă mare + boxuri micșorate (2026-12-27)
- Notificările (misiuni, skinuri, monede etc.) sunt pill-uri mici sus,
  nu boxuri în centru; bannerul de evoluție și cardul de unlock sunt
  compacte. Oxigenul/aerul/sângerarea: pill îngust cu text scurt
  („🫧 Oxygen") + bară subțire, sub bara de evoluție când e vizibilă.
- Bara de evoluție e mult mai mică (302px, carduri 50px), tot sus,
  opțională, fără timer/auto-pick.
- Tap/click pe minimapă (sau tasta M) deschide harta mare: biome,
  teren, abisuri, tunele, boți mari, jucători (prietenii verzi cu ♥),
  tu cu inel galben. Se închide cu tap/Esc/M/✕.
- Patch-urile DeepSeek 17-19 presupuneau altă lume/ID-uri — adaptate pe
  elementele și coordonatele reale; surse: `small-toasts-deepseek.js`,
  `bigmap-overlay-deepseek.js`, `bigmap-overlay-part2-deepseek.js`.
  Fără schimbare de server.

## Smaller / zoom / slower (2026-12-27, DeepSeek 20-21 adaptat)
- Animale x0.75: TIER_R [20,26,31,39,48,59,69,81,92,104,117,134] client+server; pradă/animale de uscat/păsări x0.75 la spawn.
- Cameră zoom x1.38 (clamp 0.22–1.55): se vede mai puțin din hartă, animalul mai mare pe ecran.
- Viteză x0.85 în physics() pentru toate animalele (inclusiv sprint relativ).
- Surse: smaller-zoom-slower-server-deepseek.js, smaller-zoom-slower-client-deepseek.js (tabelele lor de specii nu corespundeau jocului; factorii aplicați pe codul real).

## Day/Night setting + zoom mai mult + grafici mai bune (2026-12-27, DeepSeek 22 adaptat)
- Setare Day / Night / Auto în meniu (lângă Sound), salvată în browser
  (`apex_daynight_mode`); tap pe pill-ul Day/Night din HUD ciclează
  Auto → Day → Night. Auto = ciclul de 10 minute (server/local);
  Day/Night = fază fixă (tint + muzică + pill urmează setarea).
- Cameră zoom x1.72 total (x1.38 anterior + extra x1.25 DeepSeek 22),
  clamp 0.27–1.95: peștele mai mare pe ecran, mai puțină hartă vizibilă.
- Grafici: grilă pixel mai fină (160x142), umbrire în 4 tonuri + arce
  solzi/pene/blană pe toate animalele, skinuri mai vizibile (sclipiri,
  inimioare, fulgi, crăpături, dungi neon mai mari), detalii per specie:
  stingray romb+coadă-bici, jellyfish cupolă+tentacule, fox coadă
  stufoasă, owl discuri faciale, bat aripi membranoase, phoenix creastă
  de flăcări, kraken coarne, puffer țepi, catfish mustăți, goldfish
  coadă voalată, dolphin cioc, orca pată la ochi, whale cute, seal
  mustăți, wolf urechi/bot, bear cocoașă/gheare, otter bot crem.
  Preview: `better-graphics-preview.png` (din codul real, toate 41 +
  skinurile rechinului). Sursa: `daynight-setting-zoom-deepseek.js`
  (patch-ul presupunea globale generice — adaptat pe codul real).
  Fără schimbare de server.

## Update 2026-12-28 (04:00-08:00, autonom)
- Alge/kelp + seaweed mai detaliate (lame stratificate, vezicule de aer, rădăcini holdfast, 4 palete), sway cu două frecvențe (curent lent + ripple), bază fixă.
- Animale: 6 noi (Armadillo, Mountain Goat, Heron, Sloth, Manta Ray, Lanternfish) = 47 specii, alegere a 4-a la tier-urile 2/4/5/7/9/10; detalii per specie (branhii rechin, carapace țestoasă, cap alb vultur, spini croc/dragon etc.).
- Noapte realistă: întuneric lin după oră, gradient albastru-teal, lună cu cratere + glow după oră, stele twinkle doar în cer, glow cald dawn/dusk + reflexie, sparkles bioluminescente în adânc, vignetă.
- Apă realistă: caustice 2 straturi care se sting cu adâncimea, god rays, ceață de adâncime/abis, suprafață cu spumă + shimmer, bule, streaks de distorsiune.
- Animații: pești cu stretch la burst/sprint + trail de bule + wag modulat de faza de înot; alge cu sway dublu.
- Meat drop XP: animalele moarte lasă 1-3 bucăți de carne (XP + heal mic, magnet, despawn 25s, boții o pot mânca).
- Top5 Claude (fezabil): versiune protocol (refresh la mismatch), protecție spawn existentă + după reconnect, săgeți de pericol off-screen, grație deconectare 15s (aceeași viață la reconnect), cap XP server (bucket 900/min, tier-ul nu sare fără XP acceptat).
- Surse: ChatGPT animale, DeepSeek alge/decor/noapte, Claude apă/sisteme — toate adaptate, nu lipite brut. Testat headless: sintaxă, 47 specii desenate fără erori/NaN, server 2 clienți + proto/resume/XP-cap. Preview din cod: preview-2026-12-28.png (nu screenshot).
