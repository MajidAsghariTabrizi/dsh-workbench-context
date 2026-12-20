// scripts/bench-table.mjs - the README's measured-numbers block, rendered from the committed
// benchmark report (bench/results/offline.json). test/readme.test.mjs uses the same function for
// the drift check, so the README cannot disagree with the report it points at.
const fixed = (v, digits) => v.toFixed(digits);

export function renderBenchTable(report) {
  const s = report.legacyVsNew.summary;
  const row = (name, o) => [name, fixed(o.recall, 3), fixed(o.forbidden, 3), fixed(o.files, 2), fixed(o.bytes, 2)];
  const rows = [
    ['selector', 'recall', 'distractors', 'files', 'bytes'],
    row('simulated scan, everything', s.legacyScanAll),
    row('simulated scan, 8 files', s.legacyScan8),
    row('workbench_context (shipped)', s.newDefault),
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const table = rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] + 2))).join('').replace(/\s+$/, ''));
  const g = report.gates;
  const gates = 'gates  gold ' + g.gold.pass + '/' + g.gold.total + ' · broken ' + g.broken.pass + '/' + g.broken.total
    + ' · unseen ' + g.unseen.pass + '/' + g.unseen.total + ' · caps ' + g.caps.pass + '/' + g.caps.total;
  return [...table, '', gates].join('\n');
}
