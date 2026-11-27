# Canonical Dataset

`businesses.json` is the single source of truth for HubSpot + Xero dummy data.
Schema: `src/main/projectors/types.ts` (`Business`). Spec:
`docs/specs/2026-05-18-canonical-dataset-redesign-design.md`.

## Cohorts (~70 businesses)

| # | Cohort | Count | inXero | lifecycleStage | deals | invoiceProfile |
|---|--------|-------|--------|----------------|-------|----------------|
| 1 | Clean customers | 19 | true | customer | 1+ closedwon, invoice paid/awaiting-payment | active-healthy |
| 2 | The leak | 8 | true | customer | closedwon with invoice none or draft | active-healthy |
| 3 | Dormant high-value | 7 | true | customer | old closedwon only | dormant |
| 4 | Declining | 6 | true | customer | closedwon | active-declining |
| 5 | Open pipeline prospects | 19 | false | lead..opportunity | open deals, future closeDate | prospect-none |
| 6 | Lost deals | 5 | mixed | varies | closedlost | mixed |
| 7 | Owes us, selling more | 6 | true | customer | Deal A closedwon awaiting-payment (overdue) + Deal B open | active-healthy / active-declining |

## Curation rules

- ANCHOR date is 2026-05-18. All `closeDate`/`createdDate` values are relative to it.
- `name` is the join key: cohorts 1-4 and 7 are linked, so each `name` must be
  distinct AND realistic; non-linked businesses must not accidentally share a name.
- Cohort 1: every business has either a closedwon deal closed within ~120 days of
  ANCHOR, or an open renewal deal — so they never false-positive as dormant.
- Cohort 2: ~3 businesses with a closedwon deal closed 7/14/21 days before ANCHOR
  (recent), ~5 closed 45-120 days before. Deal amounts spread $4k-$60k.
- Cohort 3: high annualRevenue; most-recent deal closeDate 90-200 days before
  ANCHOR; invoiceProfile dormant.
- Cohort 7: Deal A is closedwon, invoice awaiting-payment; Deal B is open
  (appointmentscheduled/qualifiedtobuy/presentationscheduled), future closeDate.
- Geography: spread across NSW VIC QLD WA SA TAS ACT NT, weighted to population
  (NSW/VIC/QLD heaviest). Real city + valid 4-digit postcode per state.
- For any non-closedwon deal, `invoice` MUST be `none`.

## Allowed enum values

- DealStage: see `src/main/projectors/types.ts`.
- industry: HubSpot standard industry enum (e.g. AUTOMOTIVE, FARMING, RETAIL,
  CONSTRUCTION, LEGAL_SERVICES, RESTAURANTS, HEALTH_WELLNESS_AND_FITNESS,
  INFORMATION_TECHNOLOGY_AND_SERVICES, etc.).
- lifecycleStage: lead, marketingqualifiedlead, salesqualifiedlead, opportunity,
  customer.
