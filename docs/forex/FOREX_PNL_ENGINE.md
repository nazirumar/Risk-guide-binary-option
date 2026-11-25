# Forex P&L Engine

**Phase 3 — RiskGuard multi-market platform · Module: `src/lib/forex/pnl.ts`**

---

## 1. Price-delta P&L — separate from Binary Options

Forex P&L is price-delta math (`pnlBasis: PRICE_DELTA` in the market registry) and lives in its own module. The binary payout engine (`src/lib/calc/payout.ts`) is untouched; a structural regression test asserts neither side imports the other.

```
priceMovement = LONG: exit − entry   |  SHORT: entry − exit      (signed)
pipMovement   = priceMovement ÷ pipSize                         (signed)
grossQuote    = priceMovement × contractSize × volume           (quote currency)
grossAccount  = grossQuote × quote→account rate                 (via FxRateProvider)
netAccount    = grossAccount − commission − otherFees + swap
```

**Fee conventions (MT5-style):** `commission` and `otherFees` are pure costs (always subtracted, ≥ 0). `swap` is a **signed adjustment** — negative = cost paid, positive = credit received — and enters the net figure as-is. The engine warns `SWAP_SIGNED` whenever a non-zero swap is present so journal entries are reviewed with the convention in mind.

## 2. Pip movement is not money

`pipMovement` and `netAccount` are distinct fields. A favorable pip count never implies a favorable net result — the engine emits `FEES_INVERT_PROFIT` when pips > 0 but net ≤ 0 (fees/swap flipped the outcome). Conversely, a losing position can net positive only via signed swap credit; the pip field keeps the truth of the price move.

## 3. Realized vs unrealized

`pnlType` is the **caller's declaration**: `REALIZED` for a closed trade (exit = fill price), `UNREALIZED` for floating P&L (exit = current price). The engine does not guess; `UNREALIZED` results carry a permanent `UNREALIZED_ESTIMATE` warning. This maps 1:1 onto the trade spine (`Trade.result OPEN` vs terminal) and the `ForexTradeDetail` columns (`exitPrice`, `commission`, `swap`).

## 4. Currency conversion

Quote→account conversion uses the explicit `FxRateProvider` (direct / inverse / cross-with-pivots, full provenance). If conversion is unavailable, `grossQuote` is still returned while `grossAccount` and `netAccount` are `null` with `conversionUnavailable` explaining why — pip geometry never depends on rate availability, money figures refuse to be faked.

## 5. Worked examples (all unit-tested)

| Scenario                                             | Math                          | Result                                   |
| ---------------------------------------------------- | ----------------------------- | ---------------------------------------- |
| Winning BUY: EURUSD 1.08500 → 1.08600, 1 lot, comm 7 | 0.00100 × 100 000             | gross +100 USD, **net 93.00**            |
| Losing BUY: exit 1.08300 (−20 pips), comm 7          | −0.00200 × 100 000            | gross −200, **net −207.00**              |
| Winning SELL: 1.08500 → 1.08300, comm 7              | (1.08500−1.08300) × 100 000   | gross +200, **net 193.00**               |
| Losing SELL: exit 1.08700, comm 7                    |                               | gross −200, **net −207.00**              |
| Swap −2 (cost), comm 7, gross +100                   | 100 − 7 + (−2)                | **net 91.00**                            |
| Swap +1.5 (credit), comm 7, gross +200               | 200 − 7 + 1.5                 | **net 194.50**                           |
| Other fees 1.25, comm 7, gross +100                  | 100 − 7 − 1.25                | **net 91.75**                            |
| EURJPY 0.5 lots, +50 pips, JPY acct, comm 700        | 0.5 × 0.5 × 100 000           | gross 25 000 JPY, **net 24 300 JPY**     |
| Same into an EUR account                             | 25 000 × (1/150) × (1/1.0850) | gross **153.6098 EUR** (cross via USD)   |
| +10 pips but commission 150                          | 100 − 150                     | net −50 + `FEES_INVERT_PROFIT`           |
| BRL account (no rate path)                           | —                             | gross 100 USD only; account figures null |

## 6. Result contract

`priceMovement`, `pipMovement`, `grossQuote`, `grossAccount` (+ conversion provenance: rate, path, sources, estimated, stale, isCross), `commission`, `swap`, `otherFees`, `netAccount`, `pnlType`, `quoteCurrency`, `accountCurrency`, `warnings`.

Validation errors: `INVALID_INPUT` (non-positive prices/volume, negative commission/fees, non-finite swap), `INVALID_SPEC` (degenerate pip/contract fields). Fees never make a result "unavailable" — only missing rate data can null the account-currency figures.

## 7. Limitations

- Commission is a flat account-currency figure per the journal schema; per-side vs round-turn booking is the journaler's responsibility.
- Swap applies per night held — the engine takes the supplied signed amount and does not model nights/rate tiers.
- No partial-close aggregation (registry marks partial close as a market capability; the position-linkage feature is a later phase).
- Unrealized figures assume the supplied current price; no bid/ask spread is modeled.
