// Deterministic preview only. Never feed these events to the collector.
export const demoOptions = { since: '2026-10-01', end: '2026-12-12' };

export const demoReach = {
  current: { downloads: 42, homepage: 180, categorized: 54, bots: { ai: 19, other: 39, unclassified: 122 } },
  previous: { downloads: 35, homepage: 169, categorized: 42, bots: { ai: 16, other: 42, unclassified: 111 } },
  month: { downloads: 170, homepage: 690, categorized: 185, bots: { ai: 70, other: 100, unclassified: 520 } },
};

export function demoEvents() {
  const events = [];
  function add(date, kind, data) {
    const day = new Date(Date.UTC(2026, 11, date)).toISOString().slice(0, 10);
    events.push({ day, kind, ...data });
  }
  function call(day, i, outcome = 'success') {
    add(day, 'usage', { id: 'install-' + i, outcome,
      mode: ['mixed', 'interactive', 'interactive', 'automated'][i % 4],
      client: ['claude', 'cursor', 'codex', 'vscode', 'custom'][i % 5],
      tool: ['citewire.search', 'arxiv.search', 'openalex.search', 'gdelt.search', 'crossref.search'][Math.abs(i + day) % 5] });
  }
  for (let i = 0; i < 12; i++) {
    const date = 6 + i % 7;
    call(date - 30, i);
    if (i < 4) call(date, i);
    call(date - 7, i + 12);
    if (i < 7) call(date, i + 12);
  }
  for (let d = -1; d <= 12; d++) {
    const n = d + 2;
    // A scheduled monitor, a second one added this week, and a mixed client.
    for (const id of ['monitor-1', ...(d >= 6 ? ['monitor-2'] : []), 'install-24']) {
      add(d, 'usage', { id, outcome: 'success', tool: 'get_health',
        mode: id === 'install-24' ? 'mixed' : 'automated', client: 'custom' });
    }
    if (n % 3 === 0) {
      add(d, 'usage', { id: 'install-24', mode: 'mixed', outcome: 'unconfigured', tool: 'search_articles', client: 'custom' });
      add(d, 'usage', { id: 'install-24', mode: 'mixed', outcome: 'success', tool: 'citewire.export', client: 'custom' });
    }
    for (let i = 0; i < 9 + (n * 7) % 15; i++) {
      const id = 'browser-' + (7 * n + i);
      const source = ['github', 'search', 'direct', 'mcp', 'github', 'openly-useful'][i % 6];
      add(d, 'visit', { id, source });
      if (i % 4 === 0) add(d, 'install', { id, source, action: ['copy', 'guide', 'npm'][i % 3] });
      if (i % 3 === 0) add(d, 'search', { provider: i % 2 ? 'dblp' : 'europepmc',
        outcome: (n + i) % 13 === 0 ? 'error' : i === 6 ? 'empty' : 'success' });
    }
    if (n % 2) add(d, 'feedback', { role: n % 3 ? 'researcher' : 'analyst',
      workflow: n % 3 ? 'research' : 'monitoring', gap: n % 5 === 0 ? 'none' : 'coverage',
      industry: n % 3 ? 'education' : 'technology' });
    for (let i = 0; i < 8 + (n * 13) % 20; i++) call(d, 24 + (i + n) % n, i % 11 === 0 ? 'error' : i % 7 === 0 ? 'empty' : 'success');
  }
  return events;
}
