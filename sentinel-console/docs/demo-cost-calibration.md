# MetaQuotes-Demo execution-cost calibration

Status: awaiting explicit owner approval and broker evidence. No calibration order is authorized by this protocol.

## First eligible attempt

Approve one EURUSD round trip using the minimum volume returned by the exact contract at execution time. Use the existing isolated and pinned MetaQuotes-Demo account. Use a market entry only inside a verified dated broker session, away from closing, rollover and known high-impact announcements. Freeze the entry side and the permitted execution window before starting. Cancel the attempt if an eligible window, quote or minimum volume is unavailable. The attempt consumes one of the shared two daily entries. A new approved attempt is required to retry a rejection or calibrate another symbol or direction.

Admission requires the authenticated hedging demo account, a flat broker book, a direct verified UTC-start equity snapshot and the verified peak, valid account authorization, verified legacy retirement, an armed emergency stop control, and working broker reconciliation. Use `OrderCalcMargin` and `OrderCheck` from the exact broker account and contract for the minimum volume at the fresh executable bid or ask. Confirm free margin covers the required margin plus total stress loss. Recompute the stop risk, fees and slippage ceiling before sending and after any material quote or contract change. If the broker cannot enforce the price deviation or bracket, cancel the attempt. Never use a web quote or a previous margin result for admission.

Cap projected total calibration loss at the lesser of 0.10% of equity and the remaining room inside both the 1% daily-loss and 8% drawdown limits. Include the approved adverse price bound, any broker-certified upper fee bound, and the risk at the native stop. Use the observed bid/ask and the broker's minimum stop/freeze distance. The separate calibration policy requires a documented upper fee bound from the broker or contract. It does not require an already measured fill on this account. If the minimum lot exceeds the risk allowance or a finite bound cannot be documented, the session remains observational. The order body includes a native protective stop and target. The stated risk is a sizing cap. Price gaps can cause realized slippage beyond the stop.

## Broker confirmation and measurement

Use a unique calibration identifier and a one-shot admission record. Confirm the native acknowledgment, position ticket, side, volume and attached protection before considering any exit. Close only the matching position with a pre-agreed maximum hold of 60 seconds when it remains open. Preserve broker-hosted protection if the close cannot be confirmed. Timeout, an unknown ticket, a rejection, a partial fill or a protection mismatch stops further requests. Inspect the broker ledger before a manual recovery. Keep the existing strategy scheduler disabled during calibration.

Record the bid, ask and timestamp immediately before each request, request/acknowledgment/filled timestamps, fill prices, order, deal and position tickets, fee and commission rows, swap and account currency. Match the closed deals and calculate signed adverse slippage against the executable ask/bid, effective spread relative to the midpoint, and separately booked commission, fee and swap. Effective spread and slippage overlap. Use executable-side slippage plus the quoted spread when aggregating costs, and retain improvements as negative slippage. A single round trip gives one measured record for that specific symbol, size, side and time. Defer a general cost policy until multiple reviewed observations cover intended sessions and directions. A sub-minute test cannot estimate rollover costs.

Store the calibration record separately from strategy admissions, results and promotion metrics. Tag it `CALIBRATION_ONLY`. It counts in account exposure and risk, and cannot qualify or disqualify a strategy based on its PnL. The current Deployment #7 stays in dry-run mode.

## Read-only evidence before approval

Run `research/phase-a/ExportMetaQuotesDemoEvidence.mq5` against the pinned demo terminal with `CaptureMinimumVolumeMargin=true` for a native, read-only snapshot. Keep the broker's dated calendar and holiday overrides with the weekly terminal rows. The export can support a manual review. Its timestamp and exact inputs must still satisfy the live Gateway admission contract. No native terminal bridge is configured for TickerAll's hosted sessions today.
