"""Kahin sağlık kontrolü — yayındaki uygulamayı, veri kaynaklarını ve FotMob toplayıcısını denetler.
Çalıştır:  python3 -I tools/saglik.py --repo <kahin deposunun yolu>
Çıktı: her kontrol için OK / UYARI / HATA satırları ve en sonda JSON özet. Çıkış kodu: 0 = sorun yok, 1 = HATA var.
"""
import json, re, subprocess, sys, time, datetime, urllib.request, urllib.error, gzip

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
ORIGIN = 'https://tuqitk-lgtm.github.io'
SITE = 'https://tuqitk-lgtm.github.io/kahin/'
RAW = 'https://raw.githubusercontent.com/tuqitk-lgtm/kahin-proxy/data'
results = []
FOTMOB_KAPALI = False


def get(url, as_json=True, headers=None):
    h = {'User-Agent': UA, 'Origin': ORIGIN, 'Accept-Encoding': 'gzip'}
    h.update(headers or {})
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=30) as r:
        raw = r.read()
        body = gzip.decompress(raw) if r.headers.get('Content-Encoding') == 'gzip' else raw
        return (json.loads(body) if as_json else body), r.headers


def check(name, fn):
    try:
        level, msg = fn()
    except Exception as e:
        level, msg = 'HATA', f'{type(e).__name__}: {str(e)[:160]}'
    results.append({'kontrol': name, 'durum': level, 'detay': msg})
    print(f'[{level:5s}] {name}: {msg}')


def today_ist():
    return (datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) + datetime.timedelta(hours=3)).date()


# ---------- yayındaki site ----------
def site():
    files = ['', 'sw.js', 'js/app.js', 'js/api.js', 'js/world.js', 'js/fmdetail.js', 'js/views/livepane.js', 'js/views/wmatch.js', 'js/views/kupon.js', 'js/kayit.js', 'js/kupon.js', 'js/takim.js', 'js/views/team.js', 'js/views/search.js', 'css/app.css']
    bad = []
    ver = None
    for f in files:
        b, _ = get(SITE + f + '?k=' + str(int(time.time())), as_json=False)
        if f == 'sw.js':
            m = re.search(rb"kahin-v([\d.]+)", b); ver = m.group(1).decode() if m else None
        if len(b) < 200: bad.append(f or 'index.html')
    import os
    repo = sys.argv[sys.argv.index('--repo') + 1] if '--repo' in sys.argv else '.'
    p = os.path.join(repo, 'sw.js')
    local = open(p, encoding='utf-8').read() if os.path.exists(p) else ''
    lm = re.search(r"kahin-v([\d.]+)", local)
    if bad: return 'HATA', f'eksik/boş dosya: {bad}'
    if lm and ver != lm.group(1): return 'UYARI', f'yayındaki sürüm {ver}, yereldeki {lm.group(1)} (yayın eşitlenmemiş olabilir)'
    return 'OK', f'sürüm {ver}, {len(files)} dosya erişilebilir'


# ---------- ESPN ----------
def espn():
    sb, h = get('https://site.web.api.espn.com/apis/site/v2/sports/soccer/tur.1/scoreboard')
    if h.get('Access-Control-Allow-Origin') != '*': return 'HATA', 'ESPN CORS izni yok'
    ev = sb.get('events') or []
    st, _ = get('https://site.web.api.espn.com/apis/v2/sports/soccer/tur.1/standings')
    teams = sum(len(c['standings']['entries']) for c in st.get('children', []))
    if teams < 10: return 'HATA', f'puan durumu boş ({teams} takım)'
    tid = st['children'][0]['standings']['entries'][0]['team']['id']
    sch, _ = get(f'https://site.web.api.espn.com/apis/site/v2/sports/soccer/tur.1/teams/{tid}/schedule')
    if not sch.get('events'): return 'HATA', 'takım fikstürü boş'
    return 'OK', f'skor tablosu {len(ev)} maç, puan durumu {teams} takım, fikstür OK'


def espn_plays():
    sb, _ = get('https://site.web.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard')
    done = [e for e in sb.get('events', []) if e['status']['type']['state'] in ('in', 'post')]
    if not done:
        return 'OK', 'Premier Lig\'de bugün oynanmış maç yok (olay akışı test edilemedi)'
    eid = done[0]['id']
    p, h = get(f'https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1/events/{eid}/competitions/{eid}/plays?limit=1000')
    xy = sum(1 for x in p.get('items', []) if 'fieldPositionX' in x)
    if h.get('Access-Control-Allow-Origin') != '*': return 'HATA', 'olay akışı CORS izni yok'
    if not xy: return 'UYARI', f'olay akışında koordinat yok ({p.get("count")} olay)'
    wall = sum(1 for x in p.get('items', []) if x.get('wallclock'))
    if not wall: return 'HATA', 'olaylarda wallclock alanı yok (canlı zamanlama bozulur)'
    return 'OK', f'{p.get("count")} olay, {xy} koordinatlı'


# ---------- Maçkolik ----------
def mackolik():
    d = today_ist()
    j, h = get(f'https://vd.mackolik.com/livedata?date={d.day:02d}/{d.month:02d}/{d.year}')
    if h.get('Access-Control-Allow-Origin') != '*': return 'HATA', 'Maçkolik CORS izni yok'
    rows = j.get('m') or []
    if not rows: return 'HATA', 'Maçkolik listesi boş'
    lens = {len(r) for r in rows}
    fb = [r for r in rows if isinstance(r[36], list) and r[36] and r[36][-1] == 1]
    bad_date = [r for r in fb if not re.match(r'^\d{2}/\d{2}/\d{4}$', str(r[35]))]
    bad_time = [r for r in fb if not re.match(r'^\d{1,2}:\d{2}$', str(r[16]))]
    if lens != {38}: return 'UYARI', f'satır uzunluğu değişmiş: {lens} (world.js mkRow alan sırasını kontrol et)'
    if not fb: return 'HATA', 'futbol satırı bulunamadı (r[36][-1]==1 kuralı bozulmuş olabilir)'
    if len(bad_date) > len(fb) * 0.1: return 'HATA', f'tarih alanı (r[35]) beklenen biçimde değil: {bad_date[0][35]!r}'
    return 'OK', f'{len(fb)} futbol maçı, alan yapısı aynı (saatsiz {len(bad_time)})'


# ---------- FotMob ----------
def fotmob():
    global FOTMOB_KAPALI
    d = today_ist().strftime('%Y%m%d')
    try:
        j, h = get(f'https://www.fotmob.com/api/data/matches?date={d}&timezone=Europe%2FIstanbul&ccode3=TUR')
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            FOTMOB_KAPALI = True
            return 'OK', f'FotMob API erişimi kapalı ({e.code}) — Aralık 2026 itibarıyla kimlik doğrulama istiyor; uygulamada kasıtlı devre dışı, Maçkolik + ESPN çalışıyor. Atlatmaya çalışma.'
        raise
    if h.get('Access-Control-Allow-Origin') != '*': return 'HATA', 'FotMob liste CORS izni yok'
    L = j.get('leagues') or []
    n = sum(len(l.get('matches', [])) for l in L)
    if not n: return 'HATA', 'FotMob listesi boş'
    m = L[0]['matches'][0]
    for k in ('id', 'home', 'away', 'status'):
        if k not in m: return 'HATA', f'FotMob maç alanı eksik: {k}'
    return 'OK', f'{len(L)} lig, {n} maç'


# ---------- FotMob toplayıcısı ----------
def collector():
    if FOTMOB_KAPALI: return 'OK', 'toplayıcı devre dışı (FotMob API kapalı)'
    idx, _ = get(f'{RAW}/index.json?t={int(time.time())}')
    age = time.time() - idx['updatedAt'] / 1000
    info = ''
    running = False
    try:
        api, _ = get('https://api.github.com/repos/tuqitk-lgtm/kahin-proxy/actions/workflows/collector.yml/runs?per_page=5', headers={'Accept': 'application/vnd.github+json'})
        rs = [{'status': r['status'], 'conclusion': r['conclusion'], 'event': r['event'], 'createdAt': r['created_at']} for r in api.get('workflow_runs', [])]
    except Exception:
        rs = None
    if rs is not None:
        running = any(r['status'] in ('in_progress', 'queued') for r in rs)
        fails = [r for r in rs if r.get('conclusion') == 'failure']
        sched = [r for r in rs if r['event'] == 'schedule']
        info = f', son {len(rs)} çalışma: {len(fails)} başarısız, {len(sched)} zamanlanmış, çalışıyor={running}'
        if len(fails) >= 2: return 'HATA', f'toplayıcı art arda başarısız{info}'
    if age > 30 * 60 and not running:
        return 'HATA', f'veri {int(age / 60)} dk eski ve toplayıcı çalışmıyor{info}'
    if age > 10 * 60:
        return 'UYARI', f'veri {int(age / 60)} dk eski{info}'
    return 'OK', f'{idx["count"]} maç dosyası, veri {int(age)} sn taze{info}'


def collector_sample():
    if FOTMOB_KAPALI: return 'OK', 'atlandı (FotMob API kapalı)'
    idx, _ = get(f'{RAW}/index.json?t={int(time.time())}')
    if not idx['ids']: return 'UYARI', 'toplayıcıda dosya yok (canlı maç olmayabilir)'
    d, _ = get(f'{RAW}/m/{idx["ids"][-1]}.json?t={int(time.time())}')
    for k in ('teams', 'momentum', 'shots', 'stats', 'status'):
        if k not in d: return 'HATA', f'dosya alanı eksik: {k}'
    return 'OK', f'örnek dosya OK (momentum {len(d["momentum"])}, şut {len(d["shots"])}, istatistik {len(d["stats"])})'


# ---------- Kahin servisi (Canlı Karne + bildirimler) ----------
def servis():
    j, _ = get('https://api.github.com/repos/tuqitk-lgtm/kahin-proxy/contents/karne.json?ref=karne', headers={'Accept': 'application/vnd.github.raw+json'})
    yas = (time.time() - datetime.datetime.fromisoformat(j['guncel'].replace('Z', '+00:00')).timestamp()) / 60
    n = len(j.get('kayitlar') or [])
    z = j.get('gun30') or {}
    ana = z.get('ana') or [0, 0]
    info = f'{n} kayıt, 30 günde {z.get("n", 0)} sonuçlanan maç, ana tahmin {ana[0]}/{ana[1]}'
    if yas > 120: return 'HATA', f'karne {int(yas)} dk eski (kahin-servis iş akışı durmuş olabilir); {info}'
    if yas > 45: return 'UYARI', f'karne {int(yas)} dk eski; {info}'
    return 'OK', f'karne {int(yas)} dk önce güncellendi; {info}'


if __name__ == '__main__':
    check('Yayındaki site', site)
    check('ESPN (skor, puan, fikstür)', espn)
    check('ESPN olay akışı', espn_plays)
    check('Maçkolik canlı liste', mackolik)
    check('FotMob canlı liste', fotmob)
    check('FotMob toplayıcısı', collector)
    check('Toplayıcı dosya yapısı', collector_sample)
    check('Kahin servisi (karne + bildirim)', servis)
    hata = [r for r in results if r['durum'] == 'HATA']
    uyari = [r for r in results if r['durum'] == 'UYARI']
    print(json.dumps({'zaman': datetime.datetime.now().isoformat(timespec='seconds'), 'hata': len(hata), 'uyari': len(uyari), 'sonuclar': results}, ensure_ascii=False))
    sys.exit(1 if hata else 0)
