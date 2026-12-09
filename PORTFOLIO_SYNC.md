# Personal portfolio synchronization

## Audit result

Audited public repository [alvissome/portfolio](https://github.com/alvissome/portfolio) at main commit `173f61d`. The portfolio dashboard and Investment Command Centre are parts of the same web app. Firebase Auth and Firestore project `alvissome-portfolio` appear in the client, and existing workers explicitly check that project. Current positions and planning cash live in `users/{uid}/portfolio/data`. The `performance` document contains historical snapshots, confirmed movement coverage and Command Centre plans/orders/fills. Repository visibility is verified, and the public GitHub Pages app returned HTTP 200. The anonymous Firestore access check timed out. Deployed rules, owner/cross-user access and current account data remain unverified. Keep raw statements, exports, account mappings, IDs and exception reports off GitHub, public Pages, Actions artifacts and Actions logs.

The current dashboard batch accepts up to three TSVs from StocksCafe's current-portfolio export, mapped to Investment (`cash`), CPF-SRS (`srs`) and CPF-IS (`cpf`). Use SGD reporting, complete account selections, and exclude Trading, Options, Bond and Test. Subsequent imports scope changes to the selected account. The performance panel also accepts separate historical evidence, including the cash ledger, which has its own date, type, currency, amount, details and portfolio schema. See [PERFORMANCE.md](PERFORMANCE.md) for the manual paths and recovery. Some early sections describe earlier releases. As of the inspected code, TWR's KPI annualizes periods longer than a calendar year, XIRR is annualized, and actual broker/account cash is in the performance boundary. Bank cash set aside is for allocation planning.

| Workflow | Repository schedule and data source | Dependency for synchronization |
| --- | --- | --- |
| Performance snapshots | 08:30 Singapore. Firebase holdings and confirmed cash, Yahoo closes, open.er-api.com SGD FX. | Already rejects revised inventory or cash signatures, and preserves manually verified same-day valuations. Keep this protection. |
| Command Centre alerts | Queued 02:17 Singapore, waits until 05:12, Resend delivery targeted for 08:00. Yahoo for quotes, SPX and ticker headlines. | Reads the shared holdings and private plans. Resend configuration is documented in [AUTOMATION.md](AUTOMATION.md). Actual enablement, provider access and deliveries are unverified. |
| Portfolio research | Four times per hour and qualifying main pushes. Uses Yahoo, Twelve Data for configured lookups, SEC and AK-published Google Sheets. | Separate from trade ingestion. Preserve workflows and precedence rules in [RESEARCH.md](RESEARCH.md). |
| Keep Alive | First day of the month. | No financial data dependency. |

## Provider coverage

[StocksCafe's published MCP guide](https://blog.stocks.cafe/2369/let-your-ai-access-stockscafe-data/) lists portfolios, current holdings/summary, transaction history, custom assets/prices/dividends and access info. Stock transactions can be read, and add/edit/delete are bundled as a grant. Write access for custom-asset data is separate. Transaction notes are documented on reads. A live unauthenticated initialization returned HTTP 401 with Bearer authentication. Authenticated tool schemas are pending. That includes exact response fields, filters, pagination limits, response coverage across portfolio labels, rate limits, support for external IDs or deterministic notes on create, reporting currency, historical valuation and return definitions. Cash transactions and closed-position views are explicitly excluded from documented MCP access. The former general StocksCafe API is deprecated. Current cash coverage, dividend detail for ordinary assets, and whether holdings/summary reflect all corporate actions need actual tests. Custom-asset dividends and cumulative dividends cannot by themselves establish cash receipt, withholding or a CPF OA transfer.

[IBKR Flex Web Service](https://www.interactivebrokers.com/docs/web-api/flex-web-service/introduction) can retrieve the configured reporting template without using a trading session. The broker's [MCP integration](https://www.interactivebrokers.com/en/trading/ai-integrations.php) targets portfolio research, monitoring and order-related workflows. Use Flex for completed executions and reporting, subject to validating the existing template and linked-account coverage. Inspect execution detail, account, trade ID, original trade ID, settlement and trade dates, ticker/venue, instrument ID, currency, shares, amount, commission and commission currency. Validate report dates and sections for cash, dividends, withholding, FX, transfers, interest and corporate actions before using them for reconciliation. Where the current CSV lacks fields or includes summary rows, create a dedicated reporting template for execution detail after inspecting the existing query. IBKR positions and cash are authoritative for Investment. StocksCafe supplies the CPF-IS and CPF-SRS records and a recording comparison for Investment.

[OCBC](https://www.ocbc.com/personal-banking/digital-banking/documents.page) offers SRS and CPF Investment Account PDF statements through authenticated banking. The [published SGFinDex scope](https://www.ocbc.com/iwov-resources/sg/ocbc/personal/pdf/help-and-support/ocbc-oneview/sgfindex-customer-data.pdf) includes holdings and balances for those accounts, with no itemized trade feed listed. Retain statement review and enter retirement changes into StocksCafe before downstream refresh. Automatic retirement holdings refresh depends on verified portfolio scope and fields. Maintain manual cash/coverage when unverified, for all three accounts.

## TSV field compatibility

The rows below are every field consumed by the account importer, for all three TSVs. Provider column names are pending the authenticated tool catalog and data response. A published capability indicates concepts supported, and live evidence must establish equivalent units, timing, amount, FX and account scope.

| Existing field | Dashboard use | Documented MCP candidate | Status and validation |
| --- | --- | --- | --- |
| `Symbol` | Listing identity | `get_holdings` / `get_holding` | Expected. Compare exact listing and fund/custom-asset identifiers. |
| `Exchange` | Adds suffix from SGX, USX, HKEX or LSE | `get_holdings` / `get_holding` | Candidate. Verify returned venue codes and same-symbol listings. Existing importer stops on unsupported exchanges. |
| `Name` | Holding and quote label | `get_holdings` / `get_holding` | Candidate. Compare names. Existing importer falls back to ticker. |
| `Currency` | Native price/cost currency, distinguishes SGD cash | `get_holdings` / `get_holding` | Candidate. Verify monetary unit and currency per amount. |
| `Shares` | Position quantity and, on CASH row, SGD balance | `get_holdings` | Position quantity documented. Compare fractions and lot units. CASH mapping pending verified per-account balances. |
| `AveragePrice` | Native average cost and legacy CASH fallback | `get_holdings` | Cost documented. Verify lots, commissions, split adjustments and cash fallback separately. |
| `Close` | Last source close and quote-cache seed | `get_holdings` | Documented. Compare exchange date, timing and price precision. |
| `CostInBaseCurrency` | SGD cost for BDiv calculation | `get_holdings` / `get_portfolio_summary` | Position-level SGD cost unverified. Compare historical cost FX. |
| `ValueInBaseCurrency` | SGD value for BDiv calculation | `get_holdings` / `get_portfolio_summary` | Market value documented. Verify per-position SGD amount and valuation date. |
| `ProfitAndLossPlusDividendInBaseCurrency` | SGD P&L including dividend for BDiv | `get_holdings` / `get_portfolio_summary` | Combined SGD field unverified. Validate directly or derive only from equivalent SGD valuation, cost and dividend data. Compare existing BDiv calculation to cents. |
| `DividendPercent` | Optional holding field | `get_holdings` | Exact definition unverified. Preserve current value pending validation if absent. |
| `CASH` row (SGD) | Broker/SRS/CPF cash and performance inputs | No cash-transactions tool. Verify whether summary supplies actual per-account cash. | Keep explicit confirmation or checked source. Unknown cash blocks cash equivalence. A real zero is retained. |

Account selection currently comes from the import dialog, outside the TSV. Map authenticated StocksCafe labels/IDs explicitly first. For multi-label Investment, compare quantity and value totals and cost/dividend semantics with the grouped StocksCafe export. A holding snapshot is distinct from transactions, dated cash, realized gains and past performance. Keep historical snapshots and the calculation code in place. Historical returns need verified valuations and external movements. Cash contributions/withdrawals are distinct from retention, purchases, sales, transfers, fees and FX. Existing combined/SRS/CPF/Investment scope and historical exceptions carry forward. Review source adjustments before removing a manual path.

## What this branch implements

- Read-only Flex report transport with explicit optional date range, bounded requests, polling, provider error codes and redacted command output.
- Read-only StocksCafe MCP transport with Bearer auth, initialization, session headers, tool catalog pagination, and a read-tool allowlist. A manual cloud workflow retrieves a catalog and checks documented zero-argument account access calls when available. It prints only summaries/errors and saves no provider outputs. The local command can save a private schema file.
- Offline comparison of three compatible TSVs through the current account parser. It reports changed fields by listing and account, and distinguishes missing cash from zero. The comparison concerns TSV equivalence only. It does not certify trade history, valuation timing or returns.
- Offline execution reconciliation using explicit source account/execution to destination-ID links. Same-looking fills never establish identity. Corrections, missing coverage and unresolved legacy records require review. Cash and other unsupported rows can be carried into the report as exceptions.
- Offline US equity trade replay from the IBKR Trades CSV and StocksCafe transaction CSV. The audit can check a separate Trades query for execution IDs. Live StocksCafe transaction normalization, ledger persistence, financial writes and downstream refresh still need authenticated validation.

## Read-only activation

1. Publish reviewed code through a pull request with the owner's approval. Run the standard test suite. This workflow dispatches only from `main`; accepting the reviewed workflow into `main` is needed before it can be used.
2. In the [personal GitHub repository's environment settings](https://github.com/alvissome/portfolio/settings/environments), create `portfolio-source-audit`. Restrict deployment to the selected **branch** `main`. The workflow cannot run on pull requests and does not need Firebase or email secrets.
3. In StocksCafe desktop **Account Settings → AI Assistant Access** (mobile **Settings → AI Assistants**), allow an assistant named `portfolio-source-audit`. Select only relevant Investment, CPF-SRS and CPF-IS labels. Leave both transaction and custom-asset write permissions unchecked. Save the one-time token directly as environment secret `STOCKSCAFE_MCP_READ_TOKEN`. Set a renewable expiry, such as the documented default of 90 days. This requires an active Friends of StocksCafe subscription.
4. In IBKR **Performance & Reports → Flex Queries → Flex Web Service Configuration**, enable the reporting service if needed. Use the current reporting token if already configured. Check existing consumers before regenerating it. The token may cover linked accounts depending on the query. Save the token as `IBKR_FLEX_TOKEN` and the Open Positions and Cash Report query ID as `IBKR_FLEX_QUERY_ID` in that GitHub environment. Save the original Trades query ID separately as `IBKR_FLEX_TRADES_QUERY_ID`. Run the audit with `ibkr-trades` to verify the Trades query over a rolling 45-day lookback without changing the holdings and cash audit. Neither credential grants brokerage trading through Flex. Leave any existing IBKR security/IP restrictions in place and verify runner compatibility separately.
5. Dispatch **Personal portfolio source audit** for `stockscafe` and `ibkr` separately to isolate connection errors, or `both`. Check the public run only for coarse success/error summaries. The coverage check attempts the documented StocksCafe holdings and summary calls when no required inputs are declared. It examines structured MCP data in memory and looks for open positions and ending cash evidence in Flex CSVs. It reports only observed or unverified per source and data type. An observed field is evidence of at least one response row, without certifying all selected accounts, currency mapping, valuation time or the meaning of the balance. An unverified field can reflect a missing section, unrecognized payload shape or an empty account. No personal payload is logged or retained. The audit checks for Open Positions and Cash Report section evidence separately from populated rows. Missing evidence does not prove the selection in Client Portal. StocksCafe scoped checks run only when five or six permitted labels can be read and the catalog supplies a usable portfolio filter. Actions reports aggregate coverage counts only.
6. Dispatch `stockscafe-trades` to check the `get_transactions` tool using the existing read token. The audit tries the Investment Main filter when the schema supports it and otherwise can use the token scope. Logs show recognized field names and whether an ID or dedicated reference matched on two reads, without reporting transaction values. A returned notes field is evidence of visibility only. Use a private controlled write to validate marker persistence independently if needed.
7. Dispatch `trade-reconcile` to check both live providers over the same date window, from 45 days ago through yesterday in UTC by default. This pilot checks USD US equities against Investment Main and verifies the returned StocksCafe label ID, pagination and unique destination IDs. It compares dates, listings, share quantities, side, price and the USD cent cash effect of fees. The run logs summary flags only. Candidate ID pairs are held in memory for comparison and do not establish a reviewed link or enable writes.
8. For field inspection using an authorized private runtime, inject the same variables from secure storage and run:

   ```sh
   node .github/scripts/portfolio-sync/audit.mjs --source stockscafe --catalog-file /private/path/stockscafe-tools.json
   node .github/scripts/portfolio-sync/audit.mjs --source stockscafe-trades
   node .github/scripts/portfolio-sync/audit.mjs --source ibkr --from YYYY-MM-DD --to YYYY-MM-DD
   node .github/scripts/portfolio-sync/compare-local.mjs --baseline /private/manual --candidate /private/generated --output /private/tsv-diff.json
   node .github/scripts/portfolio-sync/compare-local.mjs --executions /private/normalized.json --output /private/trade-diff.json
   ```

   Directory inputs contain `cash.tsv`, `srs.tsv` and `cpf.tsv`. Use the same valuation date on both sides and keep the inputs and reports outside the checkout. A TSV difference exits with code 2 after saving the private report. The normalized execution input has `broker`, `destination`, optional reviewed `links`, optional `unsupported`, and explicit `complete` coverage. See the synthetic tests for the exact representation. Private output files are created once with owner-only permissions. Never paste credentials into chat, CLI arguments, issue text or workflow inputs.

## Offline US equity trade replay

Use the original IBKR Trades CSV and the StocksCafe **Export as Above** transaction CSV. Export a StocksCafe history that covers the full review window. The account and label below must be checked against the exports before replay.

```sh
node .github/scripts/portfolio-sync/compare-local.mjs \
  --flex-trades /private/flex-trades.csv --stockscafe-trades /private/stockscafe-trades.csv \
  --from YYYY-MM-DD --to YYYY-MM-DD --account "$BROKER_ACCOUNT" \
  --portfolio "$STOCKSCAFE_LABEL" --output /private/trade-replay.json
```

The pilot compares NYSE and Nasdaq USD stock executions with StocksCafe USX in the selected label. It compares side, date, symbol, quantity, price and gross and net amounts at USD cent precision. The private report retains original broker decimals and each execution ID. Matching rows are evidence for review because the CSV has no stable StocksCafe transaction ID. Missing, duplicate, corrected and unsupported trades are held for review. Cash and other report sections are outside this replay.

## Preview the first MCP test

Use verified mappings and read-only credentials in a private runtime. The output contains trade details and is created with owner-only permissions. The public audit workflow cannot use this mode. For a new candidate, the private preview includes the exact proposed StocksCafe request, with `addtocash: true`, the combined IBKR commission and tax, and an execution marker in notes.

```sh
node .github/scripts/portfolio-sync/audit.mjs --source trade-reconcile \
  --mappings-file /private/verified-ibkr-stockscafe-mappings.json \
  --preview-file /private/stockscafe-pilot-preview.json
```

The preview holds candidates for review if historical mappings differ, evidence is ambiguous or an unmatched fill is outside the verified broker account or cutoff. When multiple eligible fills share the earliest date, the preview requires selection. It shows the broker cash impact. Verify StocksCafe cash behaviour and obtain approval of the exact candidate before any create call.

## Separate verification for the next phases

- Dispatch `dashboard-holdings` to check which importer fields are populated in scoped StocksCafe holdings. GitHub reports portfolio coverage totals and no holding values. This checks whether values are returned. Before using them in the dashboard, verify currencies, valuation timestamps, base-currency cost and dividend semantics against private, same-date exports.
- The single-create pilot has an approval digest and a durable journal interface that claims the execution before a create attempt. The tests use a simulated connector and journal. A provider adapter and private durable journal still need verification. The separate write grant stays scoped to Investment Main, and the exact first write awaits approval. The audit client exposes only read methods. In a private runtime, set `STOCKSCAFE_MCP_PILOT_TOKEN` securely and run `audit.mjs --source stockscafe-create-schema --catalog-file /private/stockscafe-pilot-schema.json` to inspect a separately approved Investment Main grant. This mode negotiates the MCP session and lists tools with no transaction call.

## Private same-date holdings comparison

Pass the combined holdings preview CSV from the scoped StocksCafe TSV exports to `audit.mjs --source dashboard-holdings --holdings-baseline /private/holdings-preview.csv --holdings-diff /private/holdings-diff.json` in a private runtime with the read token. The preview has the account label, export capture date in Singapore, and TSV column names. The command checks that the export was downloaded on the current Singapore date and reports missing or different fields row by row. The capture date is not a quote timestamp. The readiness view checks complete dashboard account scope. The three active Investment labels are a partial baseline while Investment (TOS) is outside token coverage. An Investment account replacement must retain or verify those legacy holdings. Optionally pass `--holdings-cash /private/stockscafe-account-cash-check.json` to compare each portfolio’s SGD CASH export row to the same-day StocksCafe Cash Transactions summary. Both sources must exist and match per label. Keep Investment grouped across Main, HK, SG and TOS. Do not replace a dashboard account using conflicting or missing cash. Optionally pass `--holdings-broker-cash /private/ibkr-stockscafe-native-cash-bridge.json` to corroborate Investment balances per native currency from a reviewed IBKR statement cash bridge. If every native currency matches, the Investment cash preview selects the current scoped StocksCafe Cash Transactions SGD total and keeps the export discrepancy visible. The preview records the capture date and the broker report cutoff. IBKR corroborates the native balances. StocksCafe supplies the SGD conversion. Retirement cash candidates require agreement within each StocksCafe scope. These candidates are balances and must not become historical cash movements. Compare pricing and cost semantics before enabling the dashboard refresh.

The separate **Personal StocksCafe create schema audit** is manual. Its `stockscafe-create-schema` GitHub environment must be restricted to main. Provide a temporary Investment Main-only grant as `STOCKSCAFE_MCP_PILOT_TOKEN` in that environment. The audit confirms scope, lists tool schemas and prints allowlisted names, resolved union types, required flags and boolean cash defaults where advertised. It never calls a transaction tool. Revoke the temporary token after schema inspection if it is not needed for the first separately approved live write.

For the one-fill pilot, use the owner-only journal on persistent storage. Exclusive claims are synced before a create attempt. Pending or verified claims both block another attempt for the same execution. The pilot verification compares current and previous position quantities and the same-currency cash movement against the approved IBKR fill. The dashboard holdings comparison includes a preview with verified inventory fields and separately labelled export evidence. It makes no dashboard writes and never substitutes export-only SGD fields into MCP data.

The create-only MCP connection is separate from the read client and is unavailable to GitHub Actions. It checks the advertised schema and single-portfolio grant on each invocation. All tests use a simulated provider. A private live runner must supply readback for the existing transaction marker, native-currency cash and holdings before the first approved write. The exact request is bound to approval. Cash and holdings still require live verification before committing anything to the dashboard.

## Authoritative dashboard replay

The Investment positions and native cash come from IBKR. StocksCafe remains the recording and reconciliation source for Investment and supplies CPF-IS and CPF-SRS data. TOS, Main, HK and SG shares are summed by listing only for comparison. They are not added to the broker holdings. Use the read-only local command with private inputs:

```sh
node .github/scripts/portfolio-sync/compare-local.mjs --broker-snapshot /private/open-positions-and-cash.csv \
  --flex-trades /private/ibkr-trades.csv --through YYYY-MM-DD \
  --holdings-preview /private/stocks-cafe-six-portfolio-preview.csv --output /private/dashboard-replay.json
```

The replay applies later complete executions within the selected cutoff and includes their net cash to model the known trade movement. Use a fresh broker statement for scheduled sync. The replay does not infer cash movements, transfers or corporate actions from a trade-only file. A position disagreement is a reconciliation item. Add `--dashboard-backup /private/current-dashboard.json`, optionally with `--account-cash` and `--broker-cash-evidence`, to rehearse against an exported dashboard. The report lists quantity and cash differences and checks that history, holding classifications, other settings and separate planning reserves are preserved. Changes in share count still require verified cost basis before applying a refresh. No private output is written to a dashboard account or to StocksCafe.

The manual `dashboard-continuity` audit compares a fresh IBKR snapshot with six scoped StocksCafe holdings feeds. It reports coverage and quantity agreement only. This prepares the recurring read checks. Native broker cash is checked for availability. SGD conversion, current dashboard comparison, scheduling and writes are outside this workflow.

## Integration gates and recovery

- Obtain authenticated schemas, private, comparable holdings and an overlapping Flex and StocksCafe trade period. Build normalization after verifying fields and compare identical-looking fills, corrections, commissions, currencies, settlement dates and account mappings. Establish a reviewed latest-reconciled period, verified retrieval coverage and a funded/manual cash path before considering writes.
- Keep the StocksCafe write grant separate and limited to relevant IBKR portfolios. Get first-write approval. Persist verified mappings and any pending create evidence in an owner-private store before calling the add operation. Resolve unknown outcomes using stable provider IDs or a verified retrievable marker and never blindly retry an indeterminate create. Keep unsupported/corrected/ambiguous events visible for review. No historical edit or deletion operation is needed.
- Use the account-TSV contract for parallel validation. Verify calculations on the matching confirmed periods for Investment, Retirement and Combined with no reclassification of historical movements. Once equivalent, update the shared cloud portfolio with a version check so concurrent browser changes cannot be lost. Preserve quote timestamps, investment tags, manual recommendations and cash provenance. Test owner, anonymous and cross-user Firestore rules before persistence.
- The Command Centre uses the shared Cash holdings, market quotes, FX and committed cash, so a verified holdings refresh supplies quantities, valuation and allocations through the current code. Stage fills and pending orders are separate. `addDecision` records plan/stage IDs, a unit estimate, currency and limit but no brokerage order ID. `settleOrder` records a final fill and can make a cash-allowance deduction. Attach broker fills only to a verified order or explicit reviewed allocation. Track partial fills independently, and only complete a stage or set Done under existing execution criteria. If cash already reflects a broker fill, reconcile any CC allowance so it isn't deducted twice.
- Keep morning scheduling disabled until parallel checks and cloud privacy verification pass. The existing 08:30 snapshot has a confirmation gate. Select actual sync timing after observing Flex report freshness and prevent snapshot capture against mismatched cash and inventory. Resume from verified mappings on downstream failure. A successful import must not implicitly extend performance movement coverage.
- Monitor private last-success states and nonroutine exceptions before connecting the verified personal Resend sender. Keep financial details in the private dashboard or approved private report. Monthly review should reconcile brokerage exceptions, retirement statement updates, unsupported cash, snapshot coverage and unmatched plans. Existing manual imports and workflows remain the recovery path throughout validation.

## Expiry reminders

In Portfolio Settings, open Integrations and enter the exact expiry dates shown by the providers. The signed-in portfolio displays an on-screen warning from 14 Singapore calendar days before expiry, with a link to update the environment secrets in GitHub. This stores dates only and requires opening the portfolio to see the warning.
