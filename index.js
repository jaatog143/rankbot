const http = require('http');
const { Client, GatewayIntentBits, Partials } = require('discord.js');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const ALLOWED_USERS = (process.env.ALLOWED_USER_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const SB_URL = (process.env.SUPABASE_URL || 'https://vjncxunfjcpzljewahwb.supabase.co').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_KEY || 'sb_publishable_jp9k3cIGzIxvBkiaVPueSQ_pG9fkUOn';
const SB_EMAIL = process.env.SUPABASE_EMAIL;
const SB_PASSWORD = process.env.SUPABASE_PASSWORD;

const RANKS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND', 'ASCENDANT', 'IMMORTAL'];
const ALL_RANKS = ['UNRANKED', ...RANKS, 'RADIANT'];

let sbSession = null;
let lastSnapshot = null;

// Keep-alive HTTP server for Render / Koyeb free web service
const PORT = process.env.PORT || 8000;
http
  .createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('JaatOG DM Rank Bot Online');
  })
  .listen(PORT, () => console.log('Health server listening on', PORT));

function getISTDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function signIn() {
  const res = await fetch(`${SB_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: SB_EMAIL, password: SB_PASSWORD }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error('Supabase login failed: ' + JSON.stringify(data));
  }
  sbSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return sbSession.access_token;
}

async function getToken() {
  if (!sbSession) return signIn();
  if (Date.now() < sbSession.expires_at - 90000) return sbSession.access_token;

  const res = await fetch(`${SB_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: sbSession.refresh_token }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) return signIn();

  sbSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return sbSession.access_token;
}

async function fetchRow() {
  const res = await fetch(`${SB_URL}/rest/v1/rank_settings?id=eq.1&select=*`, {
    headers: { apikey: SB_KEY, Accept: 'application/json' },
  });
  const rows = await res.json();
  if (!res.ok || !rows.length) throw new Error('rank_settings id=1 not found');
  return rows[0];
}

async function patchRow(payload) {
  let token = await getToken();
  let res = await fetch(`${SB_URL}/rest/v1/rank_settings?id=eq.1`, {
    method: 'PATCH',
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(payload),
  });

  if (res.status === 401 || res.status === 403) {
    token = await signIn();
    res = await fetch(`${SB_URL}/rest/v1/rank_settings?id=eq.1`, {
      method: 'PATCH',
      headers: {
        apikey: SB_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(payload),
    });
  }

  const data = await res.json();
  if (!res.ok) throw new Error('Supabase update failed: ' + JSON.stringify(data));
  return data[0];
}

function applyRRChange(row, delta, matchType) {
  const today = getISTDate();
  let rank = String(row.rank || 'DIAMOND').toUpperCase();
  let tier = Number(row.tier || 1);
  let rr = Number(row.rr || 0);
  let wins = Number(row.wins || 0);
  let losses = Number(row.losses || 0);
  let todayRR = row.today_date === today ? Number(row.today_rr || 0) : 0;

  if (row.today_date !== today) {
    wins = 0;
    losses = 0;
  }

  if (matchType === 'win') wins += 1;
  if (matchType === 'loss') losses += 1;
  todayRR += delta;
  rr += delta;

  let fxType = null;

  if (rank === 'RADIANT') {
    tier = 0;
    if (rr < 0) {
      rank = 'IMMORTAL';
      tier = 4;
      rr = Math.max(0, 100 + rr);
      fxType = 'demo';
    }
  } else if (rank === 'UNRANKED') {
    tier = 0;
    rr = Math.max(0, rr);
  } else {
    let idx = RANKS.indexOf(rank);
    if (idx === -1) idx = 5;

    while (rr >= 100) {
      if (tier < 4) {
        tier += 1;
        rr -= 100;
        fxType = 'promo';
      } else if (idx < RANKS.length - 1) {
        idx += 1;
        rank = RANKS[idx];
        tier = 1;
        rr -= 100;
        fxType = 'promo';
      } else {
        rank = 'RADIANT';
        tier = 0;
        rr -= 100;
        fxType = 'promo';
        break;
      }
    }

    while (rr < 0 && rank !== 'RADIANT') {
      if (tier > 1) {
        tier -= 1;
        rr += 100;
        fxType = 'demo';
      } else if (idx > 0) {
        idx -= 1;
        rank = RANKS[idx];
        tier = 4;
        rr += 100;
        fxType = 'demo';
      } else {
        rr = 0;
        break;
      }
    }
  }

  const handles =
    row.social_handles && typeof row.social_handles === 'object'
      ? { ...row.social_handles }
      : {};
  if (fxType) {
    handles._fx = { type: fxType, ts: Date.now() };
  }

  return {
    rank,
    tier,
    rr,
    wins,
    losses,
    today_rr: todayRR,
    today_date: today,
    social_handles: handles,
    updated_at: new Date().toISOString(),
  };
}

function formatRank(r) {
  const rankLabel = r.rank === 'RADIANT' || r.rank === 'UNRANKED' ? r.rank : `${r.rank} ${r.tier}`;
  const sign = r.today_rr > 0 ? `+${r.today_rr}` : `${r.today_rr}`;
  return `**${rankLabel}** · **${r.rr} RR** | \`${r.wins}W - ${r.losses}L\` (Today: \`${sign} RR\`)`;
}

const client = new Client({
  intents: [GatewayIntentBits.DirectMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Channel],
});

client.once('ready', () => {
  console.log(`DM Bot ready as ${client.user.tag}`);
});

client.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;
  if (msg.guild) return; // Strict DM-only
  if (ALLOWED_USERS.length && !ALLOWED_USERS.includes(msg.author.id)) return;

  const text = msg.content.trim().toLowerCase();
  if (!text) return;

  try {
    const winMatch = text.match(/^(?:w\s*\+?|\+)(\d{1,3})$/);
    if (winMatch) {
      const pts = parseInt(winMatch[1], 10);
      const current = await fetchRow();
      lastSnapshot = current;
      const updated = await patchRow(applyRRChange(current, pts, 'win'));
      await msg.react('✅').catch(() => {});
      return msg.reply(`🟢 **+${pts} RR (WIN)** → ${formatRank(updated)}`);
    }

    const lossMatch = text.match(/^(?:l\s*-?|-)(\d{1,3})$/);
    if (lossMatch) {
      const pts = parseInt(lossMatch[1], 10);
      const current = await fetchRow();
      lastSnapshot = current;
      const updated = await patchRow(applyRRChange(current, -pts, 'loss'));
      await msg.react('✅').catch(() => {});
      return msg.reply(`🔴 **-${pts} RR (LOSS)** → ${formatRank(updated)}`);
    }

    const drawMatch = text.match(/^d(?:\s*\+?(\d{1,2}))?$/);
    if (drawMatch) {
      const pts = drawMatch[1] ? parseInt(drawMatch[1], 10) : 0;
      const current = await fetchRow();
      lastSnapshot = current;
      const updated = await patchRow(applyRRChange(current, pts, 'draw'));
      await msg.react('✅').catch(() => {});
      return msg.reply(`⚪ **+${pts} RR (DRAW)** → ${formatRank(updated)}`);
    }

    const setMatch = text.match(/^set\s+([a-z]+)(?:\s+(\d))?\s+(\d{1,4})$/);
    if (setMatch) {
      const targetRank = setMatch[1].toUpperCase();
      if (!ALL_RANKS.includes(targetRank)) {
        return msg.reply('❌ Rank: iron, bronze, silver, gold, platinum, diamond, ascendant, immortal, radiant');
      }
      const targetTier =
        targetRank === 'RADIANT' || targetRank === 'UNRANKED'
          ? 0
          : Math.min(4, Math.max(1, parseInt(setMatch[2] || '1', 10)));
      const targetRR = parseInt(setMatch[3], 10);
      const current = await fetchRow();
      lastSnapshot = current;
      const updated = await patchRow({
        rank: targetRank,
        tier: targetTier,
        rr: targetRR,
        updated_at: new Date().toISOString(),
      });
      await msg.react('✅').catch(() => {});
      return msg.reply(`🎯 **Set** → ${formatRank(updated)}`);
    }

    if (text === 'reset') {
      const current = await fetchRow();
      lastSnapshot = current;
      const updated = await patchRow({
        wins: 0,
        losses: 0,
        today_rr: 0,
        today_date: getISTDate(),
        updated_at: new Date().toISOString(),
      });
      await msg.react('✅').catch(() => {});
      return msg.reply(`🔄 **Reset** → ${formatRank(updated)}`);
    }

    if (text === 'undo') {
      if (!lastSnapshot) return msg.reply('⚠️ Undo karne ke liye kuch nahi hai.');
      const restore = {
        rank: lastSnapshot.rank,
        tier: lastSnapshot.tier,
        rr: lastSnapshot.rr,
        wins: lastSnapshot.wins,
        losses: lastSnapshot.losses,
        today_rr: lastSnapshot.today_rr,
        today_date: lastSnapshot.today_date,
        updated_at: new Date().toISOString(),
      };
      lastSnapshot = null;
      const updated = await patchRow(restore);
      await msg.react('↩️').catch(() => {});
      return msg.reply(`↩️ **Undone** → ${formatRank(updated)}`);
    }

    if (text === 'rank' || text === 'status') {
      const current = await fetchRow();
      return msg.reply(`📊 ${formatRank(current)}`);
    }
  } catch (err) {
    console.error(err);
    msg.reply(`❌ ${err.message}`);
  }
});

client.login(DISCORD_TOKEN);
