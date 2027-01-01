/**
 * The files the scenes modify, as they were before. The editor shows these
 * with the scene's diff applied, so a hunk has to match its lines here.
 */
export const BASES: Record<string, string> = {
  ".github/workflows/ci.yml": `name: CI
on:
  pull_request:
  push:
    branches: [main]

jobs:
  test:
    name: test
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env:
          POSTGRES_HOST_AUTH_METHOD: trust
        ports: ["5432:5432"]
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun test
`,
  "api/src/billing/cycle.ts": `import type { Tenant } from "../tenancy";
import { periodOf } from "./period";

import { invoiceFor } from "./invoice";

export function nextInvoice(tenant: Tenant) {
  return invoiceFor(tenant, tenant.plan.flatCents);
}

export const isDue = (tenant: Tenant, now: Date) => periodOf(tenant).end <= now;
`,
  "api/src/router.ts": `import { Router } from "express";

import { auth } from "./middleware/auth";
import { invoices } from "./routes/invoices";
import { tenants } from "./routes/tenants";
import { usage } from "./routes/usage";

import { json } from "express";

export const router = Router();
router.use(json());
router.use(auth);

router.use("/invoices", invoices);
router.use("/tenants", tenants);
router.use("/usage", usage);
`,
  "api/src/routes/invoices.ts": `import { Router } from "express";
import { listInvoices } from "../billing/invoices";
import { range, tenantOf } from "../tenancy";

export const invoices = Router();

invoices.get("/", async (req, res) => {
  res.json(await listInvoices(tenantOf(req), range(req)));
});
`,
  "bun.lock": `{
  "lockfileVersion": 1,
  "workspaces": {
    "api": {
      "name": "@atlas/api",
      "dependencies": {
        "pg": "8.12.0",
        "express": "5.0.1",
      },
    },
  },
}
`,
  "docs/api/limits.md": `# Limits and errors

Every request needs an API key. See [Authentication](auth.md).

## Errors

Errors are JSON with an \`error\` code. Fix the request before you retry a \`4xx\`.

## Limits

The public API is unmetered.

## Payload size

Requests over 1 MB are rejected with \`413\`.
`,
  "docs/billing/pricing.md": `# Billing

## Pricing

Every plan is a flat monthly price.

## Invoices

Invoices are issued on the first day of each period.
`,
  "web/src/pages/Invoices.tsx": `import { DateRange, useRange } from "../components/DateRange";
import { InvoiceTable } from "../components/InvoiceTable";

export function Invoices() {
  const [range, setRange] = useRange();
  return (
    <main>
      <h1>Invoices</h1>
      <DateRange value={range} onChange={setRange} />
      <InvoiceTable range={range} />
    </main>
  );
}
`,
};
