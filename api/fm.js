// Kahin aracı sunucusu (Vercel Edge): yalnızca FotMob maç detayını çeker, sadeleştirir ve Kahin'e iletir.
// Güvenlik: açık proxy DEĞİLDİR — tek bir FotMob adresine, yalnızca sayısal maç kimliğiyle ve yalnızca Kahin'in adreslerinden gelen isteklere yanıt verir.
export const config = { runtime: 'edge' };

const ALLOWED = ['https://tuqitk-lgtm.github.io', 'http://localhost:8765', 'http://127.0.0.1:8765'];

function cors(origin) {
  const o = ALLOWED.includes(origin) ? origin : ALLOWED[0];
  return { 'access-control-allow-origin': o, 'vary': 'Origin', 'access-control-allow-methods': 'GET' };
}

function slimStats(stats) {
  // yalnızca "Top stats" ve özet istatistikleri: [{key, title, home, away}]
  const all = stats && stats.Periods && stats.Periods.All && stats.Periods.All.stats;
  if (!Array.isArray(all)) return [];
  const out = [];
  for (const group of all) for (const s of group.stats || []) {
    if (!Array.isArray(s.stats) || s.stats.length !== 2 || s.type === 'title') continue;
    if (out.find((x) => x.key === s.key)) continue;
    out.push({ key: s.key, title: s.title, home: s.stats[0], away: s.stats[1] });
  }
  return out.slice(0, 40);
}

export default async function handler(req) {
  const origin = req.headers.get('origin') || '';
  const url = new URL(req.url);
  const id = url.searchParams.get('matchId') || '';
  if (!/^\d{4,10}$/.test(id)) return new Response(JSON.stringify({ error: 'matchId gerekli' }), { status: 400, headers: { 'content-type': 'application/json', ...cors(origin) } });
  let r;
  try {
    r = await fetch(`https://www.fotmob.com/api/data/matchDetails?matchId=${id}`, {
      headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', accept: 'application/json' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'kaynak erişilemedi' }), { status: 502, headers: { 'content-type': 'application/json', ...cors(origin) } });
  }
  if (!r.ok) return new Response(JSON.stringify({ error: 'kaynak ' + r.status }), { status: 502, headers: { 'content-type': 'application/json', ...cors(origin) } });
  const j = await r.json();
  const c = j.content || {};
  const h = j.header || {};
  const teams = (h.teams || []).map((t) => ({ id: t.id, name: t.name, score: t.score }));
  const out = {
    matchId: id,
    status: h.status ? { started: h.status.started, finished: h.status.finished, liveTime: h.status.liveTime && h.status.liveTime.short, reason: h.status.reason && h.status.reason.short, utcTime: h.status.utcTime } : null,
    teams,
    momentum: c.momentum && c.momentum.main && Array.isArray(c.momentum.main.data) ? c.momentum.main.data.map((d) => [d.minute, d.value]) : null,
    shots: ((c.shotmap && c.shotmap.shots) || []).map((s) => ({
      teamId: s.teamId, player: s.playerName, min: s.min, add: s.minAdded, type: s.eventType, x: s.x, y: s.y,
      onTarget: !!s.isOnTarget, blocked: !!s.isBlocked, xg: s.expectedGoals, situation: s.situation, shotType: s.shotType, gy: s.goalCrossedY, gz: s.goalCrossedZ,
    })),
    stats: slimStats(c.stats),
    events: (((c.matchFacts || {}).events || {}).events || []).map((e) => ({ type: e.type, time: e.time, add: e.overloadTime, isHome: e.isHome, player: e.player && e.player.name, card: e.card, homeScore: e.homeScore, awayScore: e.awayScore, swap: e.swap && e.swap.map((p) => p.name) })),
    fetchedAt: Date.now(),
  };
  return new Response(JSON.stringify(out), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, s-maxage=15, stale-while-revalidate=15', ...cors(origin) },
  });
}
