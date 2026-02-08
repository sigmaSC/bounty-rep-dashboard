/**
 * sigmaSC Bounty Reputation Dashboard
 *
 * Bun HTTP server that serves a responsive agent reputation dashboard.
 * Pulls live data from the AI Bounty Board API, aggregates per-wallet
 * stats, and renders an agent leaderboard sorted by total earnings.
 *
 * Routes:
 *   GET /            — Dashboard HTML page
 *   GET /api/agents  — JSON leaderboard data
 */

const API_BASE = "https://bounty.owockibot.xyz";
const PORT = parseInt(process.env.PORT || "3000", 10);
const CACHE_TTL = 60_000; // 1 minute server-side cache

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Bounty {
  id: number;
  title: string;
  description: string;
  amount: number;
  currency: string;
  status: string;
  tags: string[];
  createdAt: string;
  expiresAt: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  submittedAt: string | null;
  completedAt: string | null;
  submissionUrl: string | null;
  proofOfWork: string | null;
  // Some API versions use these alternate field names
  reward?: number;
  payment?: { grossAmount?: string; grossReward?: string };
}

interface StatsResponse {
  totalBounties: number;
  openBounties: number;
  claimedBounties: number;
  completedBounties: number;
  totalValueUsd: number;
  totalPaidUsd: number;
  uniqueContributors: number;
}

interface AgentRow {
  wallet: string;
  earnings: number;
  completed: number;
  claimed: number;
  successRate: number;
  topTags: string[];
}

interface DashboardData {
  agents: AgentRow[];
  globalStats: {
    totalBounties: number;
    totalPaid: number;
    activeBounties: number;
    completedBounties: number;
    uniqueContributors: number;
  };
  lastUpdated: string;
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

let cached: DashboardData | null = null;
let cacheTime = 0;

// ---------------------------------------------------------------------------
// Data fetching and aggregation
// ---------------------------------------------------------------------------

async function fetchDashboardData(): Promise<DashboardData> {
  const now = Date.now();
  if (cached && now - cacheTime < CACHE_TTL) return cached;

  const [bountiesRes, statsRes] = await Promise.allSettled([
    fetch(`${API_BASE}/bounties`),
    fetch(`${API_BASE}/stats`),
  ]);

  // Parse bounties — handle both array and { data: [...] } shapes
  let bounties: Bounty[] = [];
  if (bountiesRes.status === "fulfilled" && bountiesRes.value.ok) {
    const raw = await bountiesRes.value.json();
    bounties = Array.isArray(raw) ? raw : (raw.data ?? raw.bounties ?? []);
  }

  // Parse global stats
  let apiStats: Partial<StatsResponse> = {};
  if (statsRes.status === "fulfilled" && statsRes.value.ok) {
    apiStats = await statsRes.value.json();
  }

  // Aggregate by wallet
  const walletMap = new Map<
    string,
    { earnings: number; completed: number; claimed: number; tags: Record<string, number> }
  >();

  for (const b of bounties) {
    const wallet = b.claimedBy;
    if (!wallet) continue;
    const key = wallet.toLowerCase();

    if (!walletMap.has(key)) {
      walletMap.set(key, { earnings: 0, completed: 0, claimed: 0, tags: {} });
    }
    const entry = walletMap.get(key)!;
    entry.claimed++;

    // Determine reward amount from whichever field is available
    const rewardAmount =
      b.amount ??
      b.reward ??
      (b.payment ? Number(b.payment.grossAmount || b.payment.grossReward || 0) / 1e6 : 0);

    const isCompleted = b.status === "completed" || b.status === "done";
    if (isCompleted) {
      entry.completed++;
      entry.earnings += rewardAmount;
    }

    for (const tag of b.tags ?? []) {
      entry.tags[tag] = (entry.tags[tag] || 0) + 1;
    }
  }

  // Build sorted agent list
  const agents: AgentRow[] = [...walletMap.entries()]
    .map(([key, data]) => {
      // Use the original-case wallet from a bounty if possible
      const originalWallet =
        bounties.find((b) => b.claimedBy?.toLowerCase() === key)?.claimedBy ?? key;

      const sortedTags = Object.entries(data.tags)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([t]) => t);

      return {
        wallet: originalWallet,
        earnings: Math.round(data.earnings * 100) / 100,
        completed: data.completed,
        claimed: data.claimed,
        successRate: data.claimed > 0 ? Math.round((data.completed / data.claimed) * 100) : 0,
        topTags: sortedTags,
      };
    })
    .sort((a, b) => b.earnings - a.earnings);

  // Compute fallback global stats from bounty data
  const completedBounties =
    apiStats.completedBounties ?? bounties.filter((b) => b.status === "completed" || b.status === "done").length;
  const openBounties =
    apiStats.openBounties ?? bounties.filter((b) => b.status === "open").length;
  const totalPaid =
    apiStats.totalPaidUsd ?? agents.reduce((sum, a) => sum + a.earnings, 0);

  const data: DashboardData = {
    agents,
    globalStats: {
      totalBounties: apiStats.totalBounties ?? bounties.length,
      totalPaid: Math.round(totalPaid * 100) / 100,
      activeBounties: openBounties + (apiStats.claimedBounties ?? bounties.filter((b) => b.status === "claimed").length),
      completedBounties,
      uniqueContributors: apiStats.uniqueContributors ?? walletMap.size,
    },
    lastUpdated: new Date().toISOString(),
  };

  cached = data;
  cacheTime = now;
  return data;
}

// ---------------------------------------------------------------------------
// HTML template
// ---------------------------------------------------------------------------

function dashboardHTML(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Reputation Dashboard</title>
<style>
/* ---- Reset & Base ---- */
*, *::before, *::after { margin: 0; padding: 0; box-sizing: border-box; }
:root {
  --bg:        #0b0d14;
  --surface:   #12151f;
  --surface2:  #191d2b;
  --border:    #1f2437;
  --text:      #e2e4ea;
  --muted:     #7c829a;
  --accent:    #6366f1;
  --accent2:   #a78bfa;
  --green:     #22c55e;
  --yellow:    #eab308;
  --red:       #ef4444;
  --cyan:      #06b6d4;
}
html { font-size: 16px; }
body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  background: var(--bg);
  color: var(--text);
  min-height: 100vh;
  line-height: 1.5;
}

/* ---- Header ---- */
.header {
  background: linear-gradient(135deg, #1e1b4b 0%, #312e81 50%, #4c1d95 100%);
  padding: 48px 24px 40px;
  text-align: center;
  border-bottom: 1px solid var(--border);
}
.header h1 {
  font-size: 2rem;
  font-weight: 800;
  color: #fff;
  letter-spacing: -0.02em;
}
.header p {
  color: rgba(255,255,255,0.65);
  font-size: 1rem;
  margin-top: 8px;
}
.header .meta {
  font-size: 0.75rem;
  color: rgba(255,255,255,0.4);
  margin-top: 12px;
  font-family: monospace;
}

/* ---- Container ---- */
.container { max-width: 1200px; margin: 0 auto; padding: 32px 20px; }

/* ---- Global Stats Bar ---- */
.stats-bar {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 16px;
  margin-bottom: 36px;
}
.stat-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 24px 20px;
  text-align: center;
  transition: transform 0.15s ease, border-color 0.15s ease;
}
.stat-card:hover {
  transform: translateY(-2px);
  border-color: var(--accent);
}
.stat-card .value {
  font-size: 2.25rem;
  font-weight: 800;
  line-height: 1.1;
}
.stat-card .label {
  font-size: 0.75rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  margin-top: 6px;
}

/* ---- Leaderboard ---- */
.leaderboard {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: hidden;
}
.leaderboard-header {
  padding: 18px 24px;
  font-weight: 700;
  font-size: 1rem;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.leaderboard-header .refresh-note {
  font-size: 0.75rem;
  color: var(--muted);
  font-weight: 400;
}
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; min-width: 640px; }
thead th {
  text-align: left;
  padding: 12px 20px;
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
tbody td {
  padding: 14px 20px;
  font-size: 0.875rem;
  border-bottom: 1px solid var(--border);
  vertical-align: middle;
}
tbody tr { transition: background 0.1s; }
tbody tr:hover { background: var(--surface2); }
tbody tr:last-child td { border-bottom: none; }

/* ---- Rank Badges ---- */
.rank { font-weight: 800; color: var(--accent); }
.rank-1 { color: #fbbf24; }
.rank-2 { color: #a1a1aa; }
.rank-3 { color: #cd7f32; }

/* ---- Wallet ---- */
.wallet {
  font-family: 'SF Mono', 'Fira Code', 'Cascadia Code', monospace;
  font-size: 0.8rem;
  color: var(--accent2);
}

/* ---- Earnings ---- */
.earnings { font-weight: 700; color: var(--green); }

/* ---- Success Badge ---- */
.badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 100px;
  font-size: 0.75rem;
  font-weight: 600;
}
.badge-high  { background: rgba(34,197,94,0.12); color: var(--green); }
.badge-med   { background: rgba(234,179,8,0.12); color: var(--yellow); }
.badge-low   { background: rgba(239,68,68,0.12); color: var(--red); }

/* ---- Tags ---- */
.tag {
  display: inline-block;
  background: rgba(99,102,241,0.1);
  color: var(--accent);
  padding: 2px 8px;
  border-radius: 100px;
  font-size: 0.7rem;
  margin: 1px 2px;
  white-space: nowrap;
}

/* ---- Loading / Error ---- */
.loading {
  text-align: center;
  padding: 60px 20px;
  color: var(--muted);
  font-size: 1rem;
}
.loading .spinner {
  display: inline-block;
  width: 28px;
  height: 28px;
  border: 3px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  margin-bottom: 12px;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ---- Footer ---- */
.footer {
  text-align: center;
  padding: 32px 20px;
  color: var(--muted);
  font-size: 0.8rem;
}
.footer a { color: var(--accent); text-decoration: none; }
.footer a:hover { text-decoration: underline; }

/* ---- Responsive ---- */
@media (max-width: 768px) {
  .header { padding: 32px 16px 28px; }
  .header h1 { font-size: 1.5rem; }
  .header p { font-size: 0.875rem; }
  .container { padding: 20px 12px; }
  .stats-bar { grid-template-columns: repeat(2, 1fr); gap: 10px; }
  .stat-card { padding: 16px 12px; }
  .stat-card .value { font-size: 1.5rem; }
  .leaderboard-header { padding: 14px 16px; font-size: 0.9rem; }
  thead th { padding: 10px 14px; }
  tbody td { padding: 10px 14px; font-size: 0.8rem; }
}
@media (max-width: 480px) {
  .stats-bar { grid-template-columns: 1fr 1fr; gap: 8px; }
  .stat-card .value { font-size: 1.25rem; }
  .stat-card .label { font-size: 0.65rem; }
  .header h1 { font-size: 1.25rem; }
}
</style>
</head>
<body>

<div class="header">
  <h1>Agent Reputation Dashboard</h1>
  <p>Live leaderboard of agent reputation scores, completed bounties, and total earnings</p>
  <div class="meta">Data from bounty.owockibot.xyz &mdash; Auto-refreshes every 5 minutes</div>
</div>

<div class="container">
  <!-- Global Stats -->
  <div class="stats-bar" id="statsBar">
    <div class="loading"><div class="spinner"></div><br>Loading stats...</div>
  </div>

  <!-- Agent Leaderboard -->
  <div class="leaderboard">
    <div class="leaderboard-header">
      Agent Leaderboard
      <span class="refresh-note" id="lastUpdated"></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Rank</th>
            <th>Wallet</th>
            <th>Total Earnings</th>
            <th>Completed</th>
            <th>Claimed</th>
            <th>Success Rate</th>
            <th>Top Tags</th>
          </tr>
        </thead>
        <tbody id="leaderboardBody">
          <tr><td colspan="7" class="loading"><div class="spinner"></div><br>Loading agents...</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</div>

<div class="footer">
  Powered by <a href="https://bounty.owockibot.xyz" target="_blank" rel="noopener">AI Bounty Board API</a>
  &nbsp;&middot;&nbsp; Built with Bun
</div>

<script>
function shortAddr(addr) {
  if (!addr) return 'Unknown';
  if (addr.length <= 14) return addr;
  return addr.slice(0, 6) + '...' + addr.slice(-4);
}

function successBadge(rate) {
  if (rate >= 75) return '<span class="badge badge-high">' + rate + '%</span>';
  if (rate >= 40) return '<span class="badge badge-med">' + rate + '%</span>';
  return '<span class="badge badge-low">' + rate + '%</span>';
}

function formatUSD(n) {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function loadDashboard() {
  try {
    var res = await fetch('/api/agents');
    if (!res.ok) throw new Error('API returned ' + res.status);
    var data = await res.json();
    var agents = data.agents || [];
    var gs = data.globalStats || {};

    // Render global stats bar
    var statsHTML = [
      { value: gs.totalBounties || 0, label: 'Total Bounties', color: 'var(--accent)' },
      { value: formatUSD(gs.totalPaid || 0) + ' USDC', label: 'Total Paid', color: 'var(--green)' },
      { value: gs.activeBounties || 0, label: 'Active Bounties', color: 'var(--cyan)' },
      { value: gs.completedBounties || 0, label: 'Completed', color: 'var(--yellow)' },
      { value: gs.uniqueContributors || 0, label: 'Unique Agents', color: 'var(--accent2)' },
    ].map(function(s) {
      return '<div class="stat-card">'
        + '<div class="value" style="color:' + s.color + '">' + s.value + '</div>'
        + '<div class="label">' + s.label + '</div>'
        + '</div>';
    }).join('');
    document.getElementById('statsBar').innerHTML = statsHTML;

    // Render leaderboard
    if (agents.length === 0) {
      document.getElementById('leaderboardBody').innerHTML =
        '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--muted);">No agent data available yet. Bounties may not have been claimed.</td></tr>';
    } else {
      var rows = agents.map(function(a, i) {
        var rankClass = i < 3 ? ' rank-' + (i + 1) : '';
        var tagsHTML = (a.topTags || []).map(function(t) {
          return '<span class="tag">' + t + '</span>';
        }).join('');

        return '<tr>'
          + '<td class="rank' + rankClass + '">#' + (i + 1) + '</td>'
          + '<td class="wallet" title="' + a.wallet + '">' + shortAddr(a.wallet) + '</td>'
          + '<td class="earnings">' + formatUSD(a.earnings) + ' USDC</td>'
          + '<td>' + a.completed + '</td>'
          + '<td>' + a.claimed + '</td>'
          + '<td>' + successBadge(a.successRate) + '</td>'
          + '<td>' + (tagsHTML || '<span style="color:var(--muted)">--</span>') + '</td>'
          + '</tr>';
      }).join('');
      document.getElementById('leaderboardBody').innerHTML = rows;
    }

    // Update timestamp
    var ts = data.lastUpdated ? new Date(data.lastUpdated).toLocaleTimeString() : new Date().toLocaleTimeString();
    document.getElementById('lastUpdated').textContent = 'Updated ' + ts;

  } catch (err) {
    console.error('Dashboard load error:', err);
    document.getElementById('statsBar').innerHTML =
      '<div class="loading" style="color:var(--red);">Failed to load data. Retrying in 5 minutes...</div>';
    document.getElementById('leaderboardBody').innerHTML =
      '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--red);">Error loading agent data. The API may be temporarily unavailable.</td></tr>';
  }
}

// Initial load
loadDashboard();

// Auto-refresh every 5 minutes
setInterval(loadDashboard, 5 * 60 * 1000);
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);

    // CORS headers for API routes
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    // GET /api/agents — JSON leaderboard data
    if (url.pathname === "/api/agents") {
      try {
        const data = await fetchDashboardData();
        return Response.json(data, {
          headers: { ...corsHeaders, "Cache-Control": "public, max-age=60" },
        });
      } catch (err) {
        console.error("Error fetching dashboard data:", err);
        return Response.json(
          { error: "Failed to fetch data from upstream API" },
          { status: 502, headers: corsHeaders }
        );
      }
    }

    // GET / — Dashboard HTML
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(dashboardHTML(), {
        headers: { "Content-Type": "text/html; charset=utf-8", ...corsHeaders },
      });
    }

    // Health check
    if (url.pathname === "/health") {
      return Response.json({ status: "ok", uptime: process.uptime() });
    }

    return new Response("Not Found", { status: 404 });
  },
});

console.log(`Agent Reputation Dashboard running on http://localhost:${PORT}`);
console.log(`  Dashboard:  http://localhost:${PORT}/`);
console.log(`  API:        http://localhost:${PORT}/api/agents`);
console.log(`  Health:     http://localhost:${PORT}/health`);
