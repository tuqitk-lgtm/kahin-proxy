// Kahin servisi (GitHub Actions'ta çalışır, bilgisayar kapalıyken de):
//  1) Tahmin kaydı / Canlı Karne: 46 ligdeki maçları başlamadan önce uygulamanın KENDİ modeliyle (aynı kod, 5000 simülasyon)
//     tahmin eder, kaydeder; maç bitince gerçek sonucu işler. Kayıt maç başladığında dondurulur (sonradan değiştirilemez).
//  2) Günün öne çıkanları: bugünkü en yüksek olasılıklı 5 tahmin.
//  3) Kişiye özel bildirimler (ntfy.sh): her telefon kendi konusunu ve favori takım/maç/liglerini kayıt konusuna yollar.
//     İlk 11'ler, başlama, gol, kırmızı kart, devre (güncel Kahin olasılığı), maç sonu (+ tahmin tuttu mu), sabah özeti. Uydurma veri yok: her şey ESPN + Maçkolik'ten.
// Çalıştır: node tools/servis.mjs <kahin-site klasörü> <çıktı klasörü>
//   Ortam: SURE_DK (varsayılan 330), TEK_TUR=1 (tek tur çalış ve çık), BILDIRIM=0 (bildirim gönderme), PUSH_KOMUT (çıktıyı yayınlayan komut)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SITE = path.resolve(process.argv[2] || 'kahin-site');
const OUT = path.resolve(process.argv[3] || 'out');
const SURE_DK = +(process.env.SURE_DK || 330);
const TEK_TUR = process.env.TEK_TUR === '1';
const BILDIRIM = process.env.BILDIRIM !== '0';
const CFG = JSON.parse(fs.readFileSync(new URL('../bildirim.json', import.meta.url), 'utf8'));
const APP = 'https://tuqitk-lgtm.github.io/kahin/';
const ESPN = 'https://site.web.api.espn.com/apis/site/v2/sports/soccer';
fs.mkdirSync(OUT, { recursive: true });

// ---------- tarayıcı ortamı taklidi (uygulama modülleri değiştirilmeden çalışsın) ----------
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; },
};
globalThis.window = globalThis;
globalThis.Worker = class {
  constructor(url) { this.src = fs.readFileSync(fileURLToPath(url), 'utf8'); }
  postMessage(data) {
    const self = { postMessage: (m) => this.onmessage && this.onmessage({ data: m }) };
    new Function('self', this.src)(self);
    setImmediate(() => { try { self.onmessage({ data }); } catch (e) { this.onerror && this.onerror(e); } });
  }
  terminate() {}
};
const imp = (p) => import(pathToFileURL(path.join(SITE, p)).href);
const api = await imp('js/api.js');
const engine = await imp('js/engine.js');
const analysis = await imp('js/analysis.js');
const config = await imp('js/config.js');
const kayit = await imp('js/kayit.js');
const world = await imp('js/world.js');
const model = await imp('js/model.js');
const live = await imp('js/live.js');

// ---------- yardımcılar ----------
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const istYmd = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(d);
const istHour = () => +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', hour: '2-digit', hour12: false }).format(new Date());
const saat = (iso) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const yuzde = (p) => '%' + Math.round(p * 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = (f, def) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch { return def; } };
const writeJSON = (f, v) => fs.writeFileSync(path.join(OUT, f), JSON.stringify(v));
async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 Kahin' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

// ---------- kalıcı durum ----------
let kayitlar = readJSON('tum.json', { kayitlar: [] }).kayitlar || [];
const durum = readJSON('durum.json', { olaylar: {}, gonderilen: [] });
durum.olaylar = durum.olaylar || {}; durum.gonderilen = durum.gonderilen || [];
const gonderildi = new Set(durum.gonderilen);
const byId = new Map(kayitlar.map((k) => [k.id, k]));
let degisti = false;

// ---------- bildirim (her abonenin kendi konusuna) ----------
async function bildir(konular, anahtar, { baslik, mesaj, etiket = [], tik, oncelik = 3 }) {
  for (const konu of konular) {
    const k = `${konu}|${anahtar}`;
    if (gonderildi.has(k)) continue;
    gonderildi.add(k); durum.gonderilen.push(k); degisti = true;
    log('BİLDİRİM', konu.slice(0, 11) + '…', baslik, '|', mesaj.replace(/\n/g, ' / ').slice(0, 120));
    if (!BILDIRIM) continue;
    try {
      const r = await fetch('https://ntfy.sh/', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: konu, title: baslik, message: mesaj, tags: etiket, click: tik || APP, priority: oncelik }),
      });
      if (!r.ok) log('ntfy hata', r.status, (await r.text()).slice(0, 200));
    } catch (e) { log('ntfy hata', e.message); }
  }
}
const macLink = (slug, id) => `${APP}#/m/${encodeURIComponent(slug)}/${id}`;

// ---------- tahmin ----------
async function tahminEt(slug, ev) {
  const ctx = await engine.loadMatchContext(slug, ev.id, {});
  const { pred, sim } = await engine.predictAndSimulate(ctx, {});
  const s = ctx.sum;
  const v = analysis.verdict({ sim, pred, home: s.home, away: s.away, odds: s.odds });
  const resmi = !!(ctx.lineupH && ctx.lineupH.official && ctx.lineupA && ctx.lineupA.official);
  const conf = analysis.confidenceScore({ pred, sim, lineupKnown: resmi });
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const goalsCode = kayit.kodla(v.goals);
  return {
    id: ev.id, l: slug, h: s.home.name, d: s.away.name, hi: s.home.id, di: s.away.id, t: s.date || ev.date,
    k: new Date().toISOString(), r: resmi ? 1 : 0, o: s.odds ? s.odds.provider : '',
    p: [r3(sim.home.p), r3(sim.draw.p), r3(sim.away.p)], u: r3(sim.over[2.5].p), b: r3(sim.bttsYes.p), x: [r3(sim.xh), r3(sim.xa)],
    a: [kayit.kodla(v.main), r3(v.main.p)], g: [goalsCode, r3(v.goals.p)], e: [kayit.kodla(v.safest), r3(v.safest.p)],
    sk: `${v.score.h}-${v.score.a}`, c: conf.score, st: 'pre', s: null,
  };
}

function kaydet(rec) {
  const eski = byId.get(rec.id);
  if (eski) Object.assign(eski, rec); else { kayitlar.push(rec); byId.set(rec.id, rec); }
  degisti = true;
}

const sonTahminTuru = { t: 0 };
let bugunMaclari = [];
async function tahminTuru() {
  const t0 = Date.now();
  const gunler = [istYmd(), addDays(istYmd(), 1)];
  const adaylar = [];
  for (const L of config.LEAGUES) {
    for (const g of gunler) {
      let list = [];
      try { list = await api.getMatchesForDay(L.slug, g); } catch { continue; }
      for (const m of list) adaylar.push({ slug: L.slug, m });
    }
  }
  bugunMaclari = adaylar.map(({ slug, m }) => ({ slug, id: m.id, hi: m.home.id, di: m.away.id, date: m.date }));
  // sonuçları işle / durumları güncelle
  for (const { m } of adaylar) {
    const k = byId.get(m.id);
    if (!k) continue;
    const st = m.status.state, nm = m.status.name || '';
    if (/POSTPONED|CANCELED|ABANDONED|SUSPENDED/.test(nm)) { if (k.st !== 'ert') { k.st = 'ert'; degisti = true; } continue; }
    if (st === 'in' && k.st === 'pre') { k.st = 'in'; degisti = true; }
    if (st === 'post' && m.status.completed && m.home.score != null && m.away.score != null) {
      if (!k.s || k.s[0] !== m.home.score || k.s[1] !== m.away.score || k.st !== 'post') { k.s = [m.home.score, m.away.score]; k.st = 'post'; degisti = true; }
    }
  }
  // dünden kalan, sonucu işlenmemiş kayıtlar (skor tablosu artık listelemiyorsa)
  const eskiler = kayitlar.filter((k) => k.st !== 'post' && k.st !== 'ert' && Date.parse(k.t) < Date.now() - 3 * 3600e3).slice(0, 25);
  for (const k of eskiler) {
    try {
      const s = await api.getSummary(k.l, k.id, { force: true });
      if (s.status.state === 'post' && s.status.completed) { k.s = [s.home.score, s.away.score]; k.st = 'post'; degisti = true; }
      else if (/POSTPONED|CANCELED|ABANDONED/.test(s.status.name) || Date.parse(k.t) < Date.now() - 3 * 864e5) { k.st = 'ert'; degisti = true; }
    } catch { /* sonra tekrar */ }
  }
  // tahmin edilecekler: başlamamış, 36 saat içinde
  const now = Date.now();
  const yapilacak = adaylar.filter(({ m }) => {
    if (m.status.state !== 'pre') return false;
    const ko = Date.parse(m.date);
    if (!(ko > now && ko - now < 36 * 3600e3)) return false;
    const k = byId.get(m.id);
    if (!k) return true;
    const yas = now - Date.parse(k.k);
    if (ko - now < 80 * 60e3 && !k.r && yas > 20 * 60e3) return true; // başlamadan önce ilk 11'lerle tazele
    return yas > 4 * 3600e3;
  }).sort((a, b) => Date.parse(a.m.date) - Date.parse(b.m.date)).slice(0, 80);
  let ok = 0, hata = 0;
  for (const { slug, m } of yapilacak) {
    try { kaydet(await tahminEt(slug, m)); ok++; } catch (e) { hata++; log('tahmin hatası', slug, m.id, e.message); }
  }
  // 45 günden eski kayıtları at
  const sinir = Date.now() - 45 * 864e5;
  const once = kayitlar.length;
  kayitlar = kayitlar.filter((k) => Date.parse(k.t) > sinir);
  if (kayitlar.length !== once) { byId.clear(); kayitlar.forEach((k) => byId.set(k.id, k)); degisti = true; }
  sonTahminTuru.t = Date.now();
  log(`tahmin turu: ${adaylar.length} maç tarandı, ${ok} tahmin, ${hata} hata, ${Math.round((Date.now() - t0) / 1000)} sn`);
}

// ---------- öne çıkanlar ----------
function oneCikanlar(gun) {
  const L = kayitlar.filter((k) => istYmd(new Date(k.t)) === gun && k.st !== 'ert' && k.a && k.a[0]);
  // ana tahmini en yüksek olasılıklı 5 maç (güven puanı 50 altı olanlar hariç)
  return L.filter((k) => (k.c || 0) >= 50).sort((x, y) => y.a[1] - x.a[1]).slice(0, 5).map((k) => k.id);
}

// ---------- dosyalar ----------
function yaz() {
  const sinir7 = Date.now() - 7 * 864e5, sinir30 = Date.now() - 30 * 864e5;
  const bitti = kayitlar.filter((k) => k.st === 'post');
  const ligOzet = {};
  for (const k of bitti.filter((k) => Date.parse(k.t) > sinir30)) (ligOzet[k.l] = ligOzet[k.l] || []).push(k);
  const bugun = istYmd();
  const ozet = {
    guncel: new Date().toISOString(),
    gun7: kayit.ozetle(bitti.filter((k) => Date.parse(k.t) > sinir7)),
    gun30: kayit.ozetle(bitti.filter((k) => Date.parse(k.t) > sinir30)),
    tum: kayit.ozetle(bitti),
    ligler: Object.fromEntries(Object.entries(ligOzet).map(([l, a]) => [l, kayit.ozetle(a)])),
    ilk: kayitlar.length ? kayitlar.reduce((m, k) => (k.t < m ? k.t : m), kayitlar[0].t) : null,
    one: oneCikanlar(bugun), oneGun: bugun,
  };
  // uygulamanın indirdiği dosya: özet + son 4 günün ve önümüzdeki 2 günün kayıtları (küçük kalsın)
  const son = kayitlar.filter((k) => Date.parse(k.t) > Date.now() - 4 * 864e5).sort((a, b) => a.t.localeCompare(b.t));
  writeJSON('karne.json', { ...ozet, kayitlar: son });
  writeJSON('tum.json', { guncel: ozet.guncel, kayitlar });
  durum.gonderilen = durum.gonderilen.slice(-20000);
  if (Object.keys(durum.izlenen || {}).length > 20000) durum.izlenen = {};
  if (Object.keys(durum.olaylar).length > 3000) durum.olaylar = {};
  writeJSON('durum.json', durum);
  writeJSON('aboneler.json', Object.fromEntries(aboneler));
  fs.writeFileSync(path.join(OUT, 'zaman.txt'), ozet.guncel + '\n');
}
let sonYayin = 0;
function yayinla(zorla = false) {
  if (!degisti && !zorla) return;
  yaz(); degisti = false;
  if (process.env.PUSH_KOMUT) {
    try { execSync(process.env.PUSH_KOMUT, { cwd: OUT, stdio: 'inherit', shell: '/bin/bash' }); sonYayin = Date.now(); } catch (e) { log('yayın hatası', e.message); }
  }
}

// ---------- abonelikler (her telefonun kendi ntfy konusu ve favorileri) ----------
// Uygulama tercihleri kayıt konusuna yollar: { v:1, konu, sabah, ligler:[slug], takimlar:[id], maclar:[[kaynak, lig, id]] }
const aboneler = new Map(Object.entries(readJSON('aboneler.json', {})));
const KONU_RE = /^kahin-u-[a-z0-9]{12}$/;
async function kayitlariOku() {
  if (!CFG.kayit_konusu) return;
  const since = durum.kayitSince || '24h';
  let txt;
  try {
    const r = await fetch(`https://ntfy.sh/${CFG.kayit_konusu}/json?poll=1&since=${encodeURIComponent(since)}`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    txt = await r.text();
  } catch (e) { log('kayıt okunamadı', e.message); return; }
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue;
    let m, b;
    try { m = JSON.parse(line); if (m.event !== 'message') continue; b = JSON.parse(m.message); } catch { continue; }
    durum.kayitSince = m.id; degisti = true;
    if (!b || b.v !== 1 || !KONU_RE.test(b.konu || '')) continue;
    const str = (x, re) => (typeof x === 'string' && re.test(x) ? x : null);
    const ab = {
      sabah: !!b.sabah,
      ligler: (b.ligler || []).map((x) => str(x, /^[a-z0-9._]{2,30}$/)).filter(Boolean).slice(0, 20),
      takimlar: (b.takimlar || []).map((x) => str(String(x), /^\d{1,9}$/)).filter(Boolean).slice(0, 60),
      maclar: (b.maclar || []).filter((x) => Array.isArray(x) && (x[0] === 'e' || x[0] === 'mk') && /^\d{1,12}$/.test(String(x[2]))).map((x) => [x[0], String(x[1] || '').slice(0, 30), String(x[2])]).slice(0, 80),
      t: m.time,
    };
    const bos = !ab.sabah && !ab.ligler.length && !ab.takimlar.length && !ab.maclar.length;
    if (bos) aboneler.delete(b.konu); else aboneler.set(b.konu, ab);
    log('abonelik güncellendi', b.konu.slice(0, 11) + '…', `lig ${ab.ligler.length}, takım ${ab.takimlar.length}, maç ${ab.maclar.length}`);
  }
  // 60 gündür uygulamayı açmayan aboneliği bırak (uygulama açılınca günde bir yenilenir)
  for (const [k, a] of aboneler) if (Date.now() / 1000 - (a.t || 0) > 60 * 86400) aboneler.delete(k);
}
function alicilar(slug, ev) {
  const ids = ev.competitions[0].competitors.map((c) => String(c.team.id));
  const out = [];
  for (const [konu, a] of aboneler) {
    if (a.ligler.includes(slug) || ids.some((i) => a.takimlar.includes(i)) || a.maclar.some((x) => x[0] === 'e' && x[2] === String(ev.id))) out.push(konu);
  }
  return out;
}
const mkAlicilar = (id) => [...aboneler].filter(([, a]) => a.maclar.some((x) => x[0] === 'mk' && x[2] === String(id))).map(([k]) => k);

// ---------- canlı izleme ve bildirimler ----------
const isim = (c) => config.trName(c.team.displayName) || c.team.displayName;
function kahinSatiri(id) {
  const k = byId.get(id);
  if (!k || !k.a) return '';
  return `Kahin: ${kayit.KOD_AD[k.a[0]] || k.a[0]} ${yuzde(k.a[1])} · skor ${k.sk}`;
}
// Devre arası: maç öncesi gol beklentisi + mevcut skorla kalan 50 dakikanın simülasyonu
function devreSatiri(lh, la, h, a, redH = 0, redA = 0) {
  if (!(lh > 0 && la > 0)) return '';
  const p = live.inPlay({ lh, la, minute: 47, score: { h, a }, redH, redA, n: 5000, seed: 11 });
  return `Kahin (devre, 5000 sim.): 1 ${yuzde(p.home)} · X ${yuzde(p.draw)} · 2 ${yuzde(p.away)} · en olası skor ${p.top[0].score}`;
}

async function ilk11Kontrol(slug, ev, konular) {
  const kalan = Date.parse(ev.date) - Date.now();
  if (kalan > 110 * 60e3 || kalan < -10 * 60e3) return;
  const anahtar = `11:${ev.id}`;
  if (konular.every((k) => gonderildi.has(`${k}|${anahtar}`))) return;
  const o = (durum.olaylar[ev.id] = durum.olaylar[ev.id] || {});
  if (o.k11 && Date.now() - o.k11 < 3 * 60e3) return;
  o.k11 = Date.now();
  const s = await api.getSummary(slug, ev.id, { force: true });
  if (!s.lineups || !s.lineups[s.home.id] || !s.lineups[s.away.id]) return;
  const H = s.lineups[s.home.id], A = s.lineups[s.away.id];
  if (H.starters.length < 11 || A.starters.length < 11) return;
  if (!o.t11) { // ilk 11'lerle tahmini bir kez tazele
    o.t11 = 1;
    try { kaydet(await tahminEt(slug, { id: ev.id, date: ev.date })); } catch (e) { log('11 sonrası tahmin hatası', e.message); }
  }
  const sirala = (L) => [...L.starters].sort((a, b) => (a.place || 99) - (b.place || 99)).map((p) => p.name).join(', ');
  await bildir(konular, anahtar, {
    baslik: `📋 İlk 11'ler: ${s.home.name} - ${s.away.name}`,
    mesaj: `${s.home.name}${H.formation ? ` (${H.formation})` : ''}: ${sirala(H)}\n\n${s.away.name}${A.formation ? ` (${A.formation})` : ''}: ${sirala(A)}\n\nBaşlama ${saat(ev.date)}. ${kahinSatiri(ev.id)}`,
    etiket: ['clipboard'], tik: macLink(slug, ev.id), oncelik: 4,
  });
}

async function canliTur(slug, ev, konular) {
  const c = ev.competitions[0];
  const h = c.competitors.find((x) => x.homeAway === 'home'), a = c.competitors.find((x) => x.homeAway === 'away');
  const st = c.status.type, id = ev.id;
  const H = isim(h), A = isim(a);
  const hs = +h.score || 0, as = +a.score || 0;
  const o = (durum.olaylar[id] = durum.olaylar[id] || {});
  const link = macLink(slug, id);
  if (st.state === 'pre') { await ilk11Kontrol(slug, ev, konular); return; }
  const kirmizilar = (c.details || []).filter((d) => d.redCard);
  // Bu aboneye bu maç için hiç bildirim gitmediyse ve maç zaten ilerlemişse: geçmişi tekrar bildirme
  const yeni = konular.filter((k) => !(durum.izlenen || {})[`${k}|${id}`]);
  if (yeni.length) {
    durum.izlenen = durum.izlenen || {};
    for (const k of yeni) {
      durum.izlenen[`${k}|${id}`] = 1;
      const sessiz = (x) => { gonderildi.add(`${k}|${x}`); durum.gonderilen.push(`${k}|${x}`); };
      if (hs + as > 0 || st.state === 'post' || st.name === 'STATUS_HALFTIME' || (c.status.period || 1) > 1 || (c.status.clock || 0) > 300) {
        sessiz(`bas:${id}`);
        for (let i = 0; i <= hs; i++) for (let j = 0; j <= as; j++) sessiz(`gol:${id}:${i}-${j}`);
        for (let i = 1; i <= kirmizilar.length; i++) sessiz(`kk:${id}:${i}`);
        if (st.name === 'STATUS_HALFTIME' || (c.status.period || 1) > 1) sessiz(`iy:${id}`);
        if (st.state === 'post') sessiz(`ms:${id}`);
      }
    }
    degisti = true;
  }
  await bildir(konular, `bas:${id}`, { baslik: `▶️ Başladı: ${H} - ${A}`, mesaj: kahinSatiri(id) || 'Maç başladı.', etiket: ['soccer'], tik: link });
  const [ph, pa] = o.skor || [hs, as];
  if (hs + as > 0 && hs + as >= ph + pa) {
    const goller = (c.details || []).filter((d) => d.scoringPlay);
    const son = goller[goller.length - 1];
    const kim = son ? (son.athletesInvolved || []).map((x) => x.displayName).join(', ') : '';
    const dk = son && son.clock ? son.clock.displayValue : (c.status.displayClock || '');
    const takim = son && String(son.team && son.team.id) === String(a.team.id) ? A : H;
    const tur = son ? (son.ownGoal ? ' (kendi kalesine)' : son.penaltyKick ? ' (penaltı)' : '') : '';
    await bildir(konular, `gol:${id}:${hs}-${as}`, { baslik: `⚽ GOL! ${H} ${hs}-${as} ${A}`, mesaj: `${dk} ${takim}${kim ? ' · ' + kim : ''}${tur}`.trim(), etiket: ['soccer'], tik: link, oncelik: 4 });
  } else if (hs + as < ph + pa) {
    await bildir(konular, `iptal:${id}:${hs}-${as}:${ph}-${pa}`, { baslik: `❌ Gol iptal: ${H} ${hs}-${as} ${A}`, mesaj: 'Skor düzeltildi (VAR).', etiket: ['no_entry'], tik: link });
  }
  o.skor = [hs, as];
  if (kirmizilar.length) {
    const d = kirmizilar[kirmizilar.length - 1];
    const takim = String(d.team && d.team.id) === String(a.team.id) ? A : H;
    await bildir(konular, `kk:${id}:${kirmizilar.length}`, { baslik: `🟥 Kırmızı kart: ${takim}`, mesaj: `${d.clock ? d.clock.displayValue : ''} ${(d.athletesInvolved || []).map((x) => x.displayName).join(', ')} · ${H} ${hs}-${as} ${A}`.trim(), etiket: ['red_square'], tik: link });
  }
  if (st.name === 'STATUS_HALFTIME') {
    const k = byId.get(id);
    const redH = kirmizilar.filter((d) => String(d.team && d.team.id) === String(h.team.id)).length;
    const satir = k && k.x ? devreSatiri(k.x[0], k.x[1], hs, as, redH, kirmizilar.length - redH) : '';
    await bildir(konular, `iy:${id}`, { baslik: `⏸ Devre: ${H} ${hs}-${as} ${A}`, mesaj: satir || kahinSatiri(id) || 'İlk yarı bitti.', etiket: ['pause_button'], tik: link, oncelik: 3 });
  }
  if (st.state === 'post' && st.completed) {
    const k = byId.get(id);
    let sonuc = '';
    if (k && k.a) {
      k.s = [hs, as]; k.st = 'post'; degisti = true;
      const ok = kayit.tuttu(k.a[0], hs, as);
      const gol = k.g && k.g[0] ? kayit.tuttu(k.g[0], hs, as) : null;
      sonuc = `Kahin: ${kayit.KOD_AD[k.a[0]]} ${ok ? '✅ tuttu' : '❌ tutmadı'}${gol != null ? ` · ${kayit.KOD_AD[k.g[0]]} ${gol ? '✅' : '❌'}` : ''} · tahmini skor ${k.sk}`;
    }
    await bildir(konular, `ms:${id}`, { baslik: `🏁 MS: ${H} ${hs}-${as} ${A}`, mesaj: sonuc || 'Maç bitti.', etiket: ['checkered_flag'], tik: link });
  }
}

// Maçkolik maçları (ESPN'de olmayan, "Tüm Dünya" listesinden takip edilenler): başlama, gol, devre, maç sonu
async function mkTur() {
  const istenen = new Set([...aboneler.values()].flatMap((a) => a.maclar.filter((x) => x[0] === 'mk').map((x) => x[2])));
  if (!istenen.size) return;
  const gunler = [istYmd(), addDays(istYmd(), -1)];
  let rows = [];
  for (const g of gunler) { try { rows.push(...(await world.fetchMackolik(g, { force: true }))); } catch (e) { log('Maçkolik', e.message); } }
  for (const r of rows) {
    if (!istenen.has(r.id)) continue;
    const konular = mkAlicilar(r.id);
    const id = 'mk' + r.id, link = `${APP}#/w/${encodeURIComponent('mk-' + r.id)}`;
    const o = (durum.olaylar[id] = durum.olaylar[id] || {});
    if (r.state === 'pre' || r.state === 'postponed') continue;
    const hs = r.score ? r.score.h : 0, as = r.score ? r.score.a : 0;
    const yeni = konular.filter((k) => !(durum.izlenen || {})[`${k}|${id}`]);
    if (yeni.length) {
      durum.izlenen = durum.izlenen || {};
      for (const k of yeni) {
        durum.izlenen[`${k}|${id}`] = 1;
        if (hs + as > 0 || r.state === 'post' || r.detail === 'Devre' || parseInt(r.detail) > 5) {
          const sessiz = (x) => { gonderildi.add(`${k}|${x}`); durum.gonderilen.push(`${k}|${x}`); };
          sessiz(`bas:${id}`);
          for (let i = 0; i <= hs; i++) for (let j = 0; j <= as; j++) sessiz(`gol:${id}:${i}-${j}`);
          if (r.detail === 'Devre' || r.state === 'post' || parseInt(r.detail) > 45) sessiz(`iy:${id}`);
          if (r.state === 'post') sessiz(`ms:${id}`);
        }
      }
      degisti = true;
    }
    let lam = null;
    if (r.odds) { try { lam = model.fitLambdasToMarket(model.impliedProbs(r.odds)); } catch { lam = null; } }
    await bildir(konular, `bas:${id}`, { baslik: `▶️ Başladı: ${r.home} - ${r.away}`, mesaj: r.league || 'Maç başladı.', etiket: ['soccer'], tik: link });
    if (hs + as > 0) await bildir(konular, `gol:${id}:${hs}-${as}`, { baslik: `⚽ GOL! ${r.home} ${hs}-${as} ${r.away}`, mesaj: `${r.detail || ''} · ${r.league || ''}`.trim(), etiket: ['soccer'], tik: link, oncelik: 4 });
    if (r.detail === 'Devre') await bildir(konular, `iy:${id}`, { baslik: `⏸ Devre: ${r.home} ${hs}-${as} ${r.away}`, mesaj: (lam && devreSatiri(lam.lh, lam.la, hs, as)) || 'İlk yarı bitti.', etiket: ['pause_button'], tik: link });
    if (r.state === 'post') await bildir(konular, `ms:${id}`, { baslik: `🏁 MS: ${r.home} ${hs}-${as} ${r.away}`, mesaj: r.league || 'Maç bitti.', etiket: ['checkered_flag'], tik: link });
    o.skor = [hs, as];
  }
}

async function izlemeTuru() {
  await kayitlariOku();
  if (!aboneler.size) return;
  // Hangi liglerin skor tablosu izlenecek: abonelerin ligleri + takip edilen maçların ligleri + favori takımların bugünkü maçlarının ligleri
  const ligler = new Set();
  const takimlar = new Set();
  for (const a of aboneler.values()) {
    a.ligler.forEach((l) => ligler.add(l));
    a.maclar.filter((x) => x[0] === 'e' && x[1]).forEach((x) => ligler.add(x[1]));
    a.takimlar.forEach((t) => takimlar.add(t));
  }
  for (const m of bugunMaclari) if (takimlar.has(m.hi) || takimlar.has(m.di)) ligler.add(m.slug);
  const gun = istYmd().replace(/-/g, '');
  const dun = addDays(istYmd(), -1).replace(/-/g, '');
  for (const slug of ligler) {
    let events = [];
    try {
      const [j1, j2] = await Promise.all([getJSON(`${ESPN}/${slug}/scoreboard?dates=${dun}`), getJSON(`${ESPN}/${slug}/scoreboard?dates=${gun}`)]);
      const seen = new Set();
      events = [...(j1.events || []), ...(j2.events || [])].filter((e) => !seen.has(e.id) && seen.add(e.id));
    } catch (e) { log('skor tablosu', slug, e.message); continue; }
    for (const ev of events) {
      const ko = Date.parse(ev.date);
      if (ko - Date.now() > 3 * 3600e3 || Date.now() - ko > 5 * 3600e3) continue; // yalnızca yakın / süren maçlar
      const konular = alicilar(slug, ev);
      if (!konular.length) continue;
      try { await canliTur(slug, ev, konular); } catch (e) { log('canlı', slug, ev.id, e.message); }
    }
  }
  try { await mkTur(); } catch (e) { log('Maçkolik tur', e.message); }
  // öne çıkanların sonuçları (sabah özetini açanlara)
  const sabahcilar = [...aboneler].filter(([, a]) => a.sabah).map(([k]) => k);
  if (sabahcilar.length) {
    const one = new Set(oneCikanlar(istYmd()));
    for (const k of kayitlar) {
      if (!one.has(k.id) || k.st !== 'post' || !k.s) continue;
      const ok = kayit.tuttu(k.a[0], k.s[0], k.s[1]);
      await bildir(sabahcilar, `one:${k.id}`, { baslik: `${ok ? '✅' : '❌'} Öne çıkan: ${k.h} ${k.s[0]}-${k.s[1]} ${k.d}`, mesaj: `Kahin: ${kayit.KOD_AD[k.a[0]]} ${yuzde(k.a[1])} ${ok ? 'tuttu' : 'tutmadı'}.`, etiket: ['star'], tik: macLink(k.l, k.id), oncelik: 2 });
    }
  }
}

async function sabahOzeti() {
  const gun = istYmd();
  if (istHour() < (CFG.sabah_ozeti_saat ?? 10)) return;
  const sabahcilar = [...aboneler].filter(([, a]) => a.sabah).map(([k]) => k);
  if (!sabahcilar.length) return;
  const one = oneCikanlar(gun).map((id) => byId.get(id)).filter(Boolean);
  if (!one.length) return;
  const dunL = kayitlar.filter((k) => k.st === 'post' && istYmd(new Date(k.t)) === addDays(gun, -1));
  const z = kayit.ozetle(dunL);
  const satirlar = one.map((k, i) => `${i + 1}) ${saat(k.t)} ${k.h} - ${k.d}: ${kayit.KOD_AD[k.a[0]]} ${yuzde(k.a[1])}`);
  const dunSatir = z.ana[1] ? `\n\nDün: ana tahmin ${z.ana[0]}/${z.ana[1]} tuttu, en güvenli seçim ${z.guv[0]}/${z.guv[1]}.` : '';
  await bildir(sabahcilar, `sabah:${gun}`, { baslik: '🌟 Kahin · Günün öne çıkanları', mesaj: satirlar.join('\n') + dunSatir + '\n\nOlasılıktır, kesinlik değildir.', etiket: ['star'], oncelik: 3 });
}

// ---------- ana döngü ----------
const bitis = Date.now() + SURE_DK * 60e3;
log(`servis başladı: ${kayitlar.length} kayıt, ${aboneler.size} abone, bildirim ${BILDIRIM ? 'açık' : 'kapalı'}`);
let tur = 0;
while (true) {
  const t0 = Date.now();
  try { await izlemeTuru(); } catch (e) { log('izleme hatası', e.message); }
  if (Date.now() - sonTahminTuru.t > 20 * 60e3) {
    try { await tahminTuru(); } catch (e) { log('tahmin turu hatası', e.message); }
    yayinla(true);
  }
  try { await sabahOzeti(); } catch (e) { log('sabah özeti hatası', e.message); }
  if (degisti && Date.now() - sonYayin > 5 * 60e3) yayinla();
  if (TEK_TUR || Date.now() > bitis) break;
  tur++;
  await sleep(Math.max(5e3, 60e3 - (Date.now() - t0)));
}
yayinla(true);
log('servis bitti');
