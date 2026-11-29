"""Veri kaynaklarından küçük örnekler alır (bakım rutini biçim değişikliklerini bunlardan teşhis eder).
Kullanım: python3 tools/ornek.py <çıktı klasörü>
"""
import json, os, sys, datetime, urllib.request, gzip

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
out = sys.argv[1]
os.makedirs(out, exist_ok=True)


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Encoding': 'gzip'}), timeout=30) as r:
        raw = r.read()
        return json.loads(gzip.decompress(raw) if r.headers.get('Content-Encoding') == 'gzip' else raw)


def save(name, obj):
    with open(os.path.join(out, name), 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


today = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=3)).date()
jobs = {
    'mackolik.json': lambda: (lambda j: {'anahtarlar': list(j.keys()), 'satir_sayisi': len(j.get('m', [])), 'ilk_5_satir': j.get('m', [])[:5]})(get(f'https://vd.mackolik.com/livedata?date={today.day:02d}/{today.month:02d}/{today.year}')),
    'fotmob.json': lambda: (lambda j: {'anahtarlar': list(j.keys()), 'lig_sayisi': len(j.get('leagues', [])), 'ilk_lig': j.get('leagues', [{}])[0]})(get(f'https://www.fotmob.com/api/data/matches?date={today:%Y%m%d}&timezone=Europe%2FIstanbul&ccode3=TUR')),
    'espn_skor.json': lambda: (lambda j: {'mac_sayisi': len(j.get('events', [])), 'ilk_mac': (j.get('events') or [None])[0]})(get('https://site.web.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard')),
}
for name, fn in jobs.items():
    try:
        save(name, fn())
    except Exception as e:
        save(name, {'hata': f'{type(e).__name__}: {e}'})
print('örnekler yazıldı:', os.listdir(out))
