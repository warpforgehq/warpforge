/** What the tester's screenshots show: the demo project's invoices page, drawn. */

const ROWS = [
  ["INV-0419", "Jan 28", "Acme, Inc.", "$1,240.00"],
  ["INV-0418", "Jan 21", "Northwind", "$318.50"],
  ["INV-0417", "Jan 14", "Globex", "$2,905.00"],
  ["INV-0416", "Jan 07", "Initech", "$640.00"],
];

interface Page {
  from: string;
  to: string;
  error?: string;
  toast: string;
  bad?: boolean;
}

const PAGES: Record<string, Page> = {
  "shot-1.png": { from: "2026-01-01", toast: "invoices.csv — 38 rows", to: "2026-01-31" },
  "shot-2.png": {
    bad: true,
    error: "Start date is after end date",
    from: "2026-01-31",
    toast: "invoices.csv — 1,204 rows",
    to: "2026-01-01",
  },
  "shot-3.png": {
    error: "Start date is after end date",
    from: "2026-01-31",
    toast: "400 — invalid date range",
    to: "2026-01-01",
  },
};

const text = (x: number, y: number, value: string, size = 20, fill = "#1c1917", weight = 400) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}">${value}</text>`;

const field = (x: number, value: string, wrong: boolean) =>
  `<rect x="${x}" y="120" width="190" height="46" rx="6" fill="#fff" stroke="${wrong ? "#dc2626" : "#d6d3d1"}" stroke-width="2"/>${text(x + 16, 150, value)}`;

function draw({ from, to, error, toast, bad }: Page): string {
  const body = error
    ? text(60, 232, error, 22, "#dc2626", 500)
    : ROWS.map((row, index) => {
        const y = 240 + index * 62;
        const cells = row.map((cell, column) => text([60, 260, 440, 820][column], y, cell)).join("");
        return `<line x1="60" x2="1000" y1="${y + 24}" y2="${y + 24}" stroke="#e7e5e4"/>${cells}`;
      }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1060 596" width="1060" height="596" font-family="Inter, Helvetica, sans-serif"><rect width="1060" height="596" fill="#fafaf9"/>${text(60, 80, "Invoices", 34, "#1c1917", 600)}${field(60, from, Boolean(error))}${field(266, to, Boolean(error))}<rect x="850" y="120" width="150" height="46" rx="6" fill="#1c1917"/>${text(872, 150, "Export CSV", 20, "#fff", 500)}${body}<rect x="640" y="510" width="380" height="58" rx="8" fill="${bad ? "#dc2626" : "#1c1917"}"/>${text(664, 546, toast, 20, "#fff", 500)}</svg>`;
}

/**
 * @param name A screenshot a verification lists.
 * @returns What `workflow.evidence` answers for it.
 */
export function evidence(name: string): { contentType: string; dataBase64: string } | undefined {
  const page = PAGES[name];
  if (!page) return undefined;
  const bytes = new TextEncoder().encode(draw(page));
  return { contentType: "image/svg+xml", dataBase64: btoa(String.fromCharCode(...bytes)) };
}
