"""Kahin veri toplayıcı (GitHub Actions'ta çalışır).
FotMob'daki canlı maçların baskı grafiği, şut haritası ve istatistiklerini ~90 sn'de bir çeker,
sadeleştirip `data` dalına yazar. Kahin bu dosyaları raw.githubusercontent.com üzerinden okur.
Yalnızca okuma yapar; FotMob'u yormamak için istek sayısı sınırlıdır.
"""
import json, os, subprocess, time, urllib.request, datetime

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
OUT = 'out'
RUN_SECONDS = int(os.environ.get('RUN_SECONDS', str(50 * 60)))
CYCLE = 90            # saniye
MAX_PER_CYCLE = 30    # döngü başına en fazla maç detayı
KEEP_HOURS = 36       # bu kadar saatten eski dosyalar silinir


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def slim_stats(stats):
    try:
        groups = stats['Periods']['All']['stats']
    except Exception:
        return []
    out, seen = [], set()
    for g in groups:
        for s in g.get('stats', []):
            v = s.get('stats')
            if not isinstance(v, list) or len(v) != 2 or s.get('type') == 'title' or s.get('key') in seen:
                continue
            seen.add(s.get('key'))
            out.append({'key': s.get('key'), 'title': s.get('title'), 'home': v[0], 'away': v[1]})
    return out[:40]


def slim(j, mid):
    c = j.get('content') or {}
    h = j.get('header') or {}
    st = h.get('status') or {}
    teams = [{'id': t.get('id'), 'name': t.get('name'), 'score': t.get('score')} for t in (h.get('teams') or [])]
    mom = (((c.get('momentum') or {}).get('main') or {}).get('data')) or []
    shots = []
    for s in ((c.get('shotmap') or {}).get('shots') or []):
        shots.append({k: s.get(v) for k, v in [('teamId', 'teamId'), ('player', 'playerName'), ('min', 'min'), ('add', 'minAdded'), ('type', 'eventType'),
                                                 ('x', 'x'), ('y', 'y'), ('onTarget', 'isOnTarget'), ('blocked', 'isBlocked'), ('xg', 'expectedGoals'),
                                                 ('situation', 'situation'), ('shotType', 'shotType'), ('gy', 'goalCrossedY'), ('gz', 'goalCrossedZ'), ('own', 'isOwnGoal')]})
    events = []
    for e in (((c.get('matchFacts') or {}).get('events') or {}).get('events') or []):
        events.append({'type': e.get('type'), 'time': e.get('time'), 'add': e.get('overloadTime'), 'isHome': e.get('isHome'),
                       'player': (e.get('player') or {}).get('name'), 'card': e.get('card'), 'hs': e.get('homeScore'), 'as': e.get('awayScore'),
                       'swap': [p.get('name') for p in (e.get('swap') or [])]})
    return {
        'matchId': str(mid),
        'status': {'started': st.get('started'), 'finished': st.get('finished'), 'liveTime': (st.get('liveTime') or {}).get('short'),
                   'reason': (st.get('reason') or {}).get('short'), 'utcTime': st.get('utcTime')},
        'teams': teams,
        'momentum': [[d.get('minute'), d.get('value')] for d in mom],
        'shots': shots,
        'stats': slim_stats(c.get('stats')),
        'events': events,
        'updatedAt': int(time.time() * 1000),
    }


def git(*args):
    subprocess.run(['git', '-C', OUT, *args], check=True)


def setup_repo():
    remote = f"https://x-access-token:{os.environ['GITHUB_TOKEN']}@github.com/{os.environ['GITHUB_REPOSITORY']}.git"
    r = subprocess.run(['git', 'clone', '--depth', '1', '--branch', 'data', remote, OUT])
    if r.returncode != 0:
        os.makedirs(OUT, exist_ok=True)
        subprocess.run(['git', 'init', '-b', 'data', OUT], check=True)
        git('remote', 'add', 'origin', remote)
    git('config', 'user.name', 'kahin-toplayici')
    git('config', 'user.email', 'kahin-toplayici@users.noreply.github.com')
    os.makedirs(os.path.join(OUT, 'm'), exist_ok=True)


def publish():
    # tek commit'lik dal: geçmiş birikmez, depo şişmez
    git('add', '-A')
    git('checkout', '--orphan', 'yeni')
    git('commit', '-q', '-m', f'veri {datetime.datetime.utcnow().isoformat()}Z')
    subprocess.run(['git', '-C', OUT, 'branch', '-D', 'data'], capture_output=True)
    git('branch', '-m', 'data')
    git('push', '-q', '--force', 'origin', 'data')


def prune():
    limit = time.time() - KEEP_HOURS * 3600
    d = os.path.join(OUT, 'm')
    for f in os.listdir(d):
        p = os.path.join(d, f)
        try:
            j = json.load(open(p, encoding='utf-8'))
            if j.get('updatedAt', 0) / 1000 < limit:
                os.remove(p)
        except Exception:
            os.remove(p)


def candidates():
    now = datetime.datetime.utcnow() + datetime.timedelta(hours=3)  # İstanbul
    days = {now.strftime('%Y%m%d')}
    if now.hour < 4:
        days.add((now - datetime.timedelta(days=1)).strftime('%Y%m%d'))
    cand = []
    for day in days:
        j = get(f'https://www.fotmob.com/api/data/matches?date={day}&timezone=Europe%2FIstanbul&ccode3=TUR')
        for lg in j.get('leagues', []):
            for m in lg.get('matches', []):
                st = m.get('status') or {}
                if not st.get('started') or st.get('cancelled'):
                    continue
                mid = str(m['id'])
                path = os.path.join(OUT, 'm', mid + '.json')
                if st.get('finished'):
                    # bitmiş maç: son hali bir kez kaydedilir
                    try:
                        if json.load(open(path, encoding='utf-8'))['status']['finished']:
                            continue
                    except Exception:
                        pass
                prio = 0 if lg.get('ccode') == 'TUR' else 1
                cand.append((prio, 0 if not st.get('finished') else 1, lg.get('localRank') or lg.get('internalRank') or 999, mid))
    cand.sort()
    return [c[3] for c in cand]


def main():
    setup_repo()
    end = time.time() + RUN_SECONDS
    while time.time() < end:
        t0 = time.time()
        try:
            ids = candidates()[:MAX_PER_CYCLE]
            ok = 0
            for mid in ids:
                try:
                    d = slim(get(f'https://www.fotmob.com/api/data/matchDetails?matchId={mid}'), mid)
                    with open(os.path.join(OUT, 'm', mid + '.json'), 'w', encoding='utf-8') as f:
                        json.dump(d, f, ensure_ascii=False, separators=(',', ':'))
                    ok += 1
                except Exception as e:
                    print('detay hatası', mid, e)
                time.sleep(0.4)
            prune()
            index = sorted(f[:-5] for f in os.listdir(os.path.join(OUT, 'm')))
            with open(os.path.join(OUT, 'index.json'), 'w') as f:
                json.dump({'updatedAt': int(time.time() * 1000), 'count': len(index), 'ids': index}, f, separators=(',', ':'))
            publish()
            print(f'{datetime.datetime.utcnow():%H:%M:%S} {ok}/{len(ids)} maç güncellendi, toplam {len(index)} dosya')
        except Exception as e:
            print('döngü hatası', e)
        time.sleep(max(5, CYCLE - (time.time() - t0)))


if __name__ == '__main__':
    main()
