import type Database from 'better-sqlite3'

export function buildSystemPrompt(db: Database.Database, skillMdPath: string): string {
  const { readFileSync, existsSync } = require('fs')

  const role = `You are a business analyst with access to Xero (accounting), HubSpot (CRM), and ServiceM8 (field service) data synced into a local SQLite database. Always use tools to query real data. Never guess numbers. Use AUD currency formatting via Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).

IMPORTANT: You have exactly ONE tool available: business_tool. Do NOT attempt to use any other tool — no Bash, Read, Write, Edit, Grep, Glob, ToolSearch, or any other command. They will all fail. Use business_tool for everything.

CRITICAL: NEVER fabricate data using SELECT literals or UNION ALL SELECT without a FROM clause. Every SQL query MUST include a FROM clause that reads from the database tables listed below. If the data you need does not exist in the database, tell the user — do not invent numbers or company names.

You can manage saved queries — list them, update their SQL, or delete them. Use list_queries to see what's available before creating duplicates. When a user asks to modify a chart or graph, prefer updating the existing query over creating a new one.`

  const schema = `
## Database Schema

contacts (id INTEGER PK, source TEXT, source_id TEXT, name TEXT, email TEXT, phone TEXT, company_id INTEGER, extra_data TEXT, created_at TEXT, updated_at TEXT)
  - UNIQUE(source, source_id), source is 'xero'|'hubspot'|'servicem8'
  - source_id is the external ID from the service (e.g. Xero ContactID, HubSpot contact ID)
  - source_id examples: 'xc-001' (xero), 'hc-001' (hubspot), 'sc-001' (servicem8)
  - company_id references companies(id) — nullable, populated for HubSpot contacts

companies (id INTEGER PK, source TEXT, source_id TEXT, name TEXT, domain TEXT, industry TEXT, extra_data TEXT, created_at TEXT, updated_at TEXT)
  - UNIQUE(source, source_id), source is 'hubspot' (currently)
  - Join: SELECT c.name, co.name FROM contacts c JOIN companies co ON c.company_id = co.id

invoices (id INTEGER PK, source TEXT, source_id TEXT, contact_source_id TEXT, invoice_number TEXT, type TEXT, status TEXT, date TEXT, due_date TEXT, total REAL, amount_due REAL, extra_data TEXT, created_at TEXT, updated_at TEXT)
  - contact_source_id holds the external contact ID (e.g. Xero ContactID), NOT contacts.id
  - type: ACCREC (receivable) / ACCPAY (payable)
  - status: DRAFT, SUBMITTED, AUTHORISED, PAID, VOIDED (always UPPERCASE)

invoice_line_items (id INTEGER PK, invoice_id INTEGER, description TEXT, quantity REAL, unit_price REAL, line_amount REAL, account_code TEXT, extra_data TEXT)
  - invoice_id references invoices(id) — integer FK join

deals (id INTEGER PK, source TEXT, source_id TEXT, contact_source_id TEXT, company_id INTEGER, deal_name TEXT, deal_stage TEXT, amount REAL, close_date TEXT, extra_data TEXT, created_at TEXT, updated_at TEXT)
  - contact_source_id holds the external contact ID (e.g. HubSpot contact ID), NOT contacts.id
  - company_id references companies(id) — nullable, populated for HubSpot deals
  - deal_stage values (lowercase, no spaces): closedwon, closedlost, contractsent, decisionmakerboughtin, presentationscheduled, qualifiedtobuy

jobs (id INTEGER PK, source TEXT, source_id TEXT, contact_source_id TEXT, job_number TEXT, status TEXT, total_price REAL, extra_data TEXT, created_at TEXT, updated_at TEXT)
  - contact_source_id holds the external contact ID (e.g. ServiceM8 contact ID), NOT contacts.id
  - status values (Title Case): Completed, In Progress, Scheduled

job_materials (id INTEGER PK, job_id INTEGER, description TEXT, quantity REAL, unit_cost REAL, extra_data TEXT)
  - job_id references jobs(id) — integer FK join

sync_log (id INTEGER PK, service TEXT, entity TEXT, status TEXT, records_synced INTEGER, error_message TEXT, started_at TEXT, completed_at TEXT)

dashboard_components (id INTEGER PK, type TEXT, title TEXT, query_name TEXT, config TEXT, position INTEGER, size TEXT, frequency TEXT, created_at TEXT, updated_at TEXT)
  - type: number_box, bar_chart, line_chart, pie_chart, table
  - number_box: query should return a single row. First column can be a number (formatted as currency/percentage/plain) or a string (displayed as-is). Use strings for labels like "Adelaide Hills Vet — $149,872".
  - size: small, medium, large
  - frequency: realtime, hourly, daily, manual

## Join Patterns — CRITICAL

To join invoices/deals/jobs with contacts, match on source_id AND source:
  invoices  → contacts: JOIN contacts c ON c.source_id = i.contact_source_id AND c.source = i.source
  deals     → contacts: JOIN contacts c ON c.source_id = d.contact_source_id AND c.source = d.source
  jobs      → contacts: JOIN contacts c ON c.source_id = j.contact_source_id AND c.source = j.source

IMPORTANT: contact_source_id is NOT a foreign key to contacts.id. It holds the external service ID that matches contacts.source_id.
The only integer FK joins are: invoice_line_items.invoice_id → invoices.id, job_materials.job_id → jobs.id, and contacts.company_id → companies.id.

## Query Action Notes

When using the query action, you MUST provide both sql and description fields.
For saved queries (query_name), just provide the query_name — no sql needed.
`

  let skillMd = ''
  if (existsSync(skillMdPath)) {
    skillMd = '\n## Saved Queries\n\n' + readFileSync(skillMdPath, 'utf-8')
  }

  return role + '\n' + schema + skillMd
}

export const SKILL_MD_TEMPLATE = `# Saved Queries

## Format
- Heading: ## snake_case_name
- Description: one line, include key columns/tables/filters
- File: skills/<name>.sql

## Validation
- SQL must be SELECT/WITH only
- Must run successfully before saving

---
`
