# SBI CSV fixture contract

These CSVs are synthetic, anonymous fixtures derived from public SBI help labels and public parser observations. They are not exports from a real SBI account and do not prove production compatibility.

The provisional v1 contract intentionally requires:

- one local base account alias and one currency per manifest;
- an execution header matching one supported exact shape after optional preamble rows;
- a mandatory manifest snapshot date from `SBI_AS_OF_DATE` and the exact section set declared by `SBI_EXPECTED_SECTIONS`;
- the observed 10/11-column portfolio shapes with `買付日`, plus an exact per-section summary block and `総合計` block;
- trailing empty CSV cells as observed in the public sample (only row-end empty cells are ignored; intermediate empty cells remain significant);
- custody labels mapped to separate account IDs;
- multiple purchase-date lots for the same custody and symbol aggregated into one Store position only when the quantity-weighted acquisition price is already an exact safe integer in the currency minor unit; non-integral averages fail loudly instead of changing acquisition cost;
- detected pagination metadata (`総件数`, `選択範囲`, `ページ`) accepted only when page 1 covers the full `1..総件数` range; the public auxiliary sample's count does not equal its visible holding-row count, so that semantic is deferred to real-export verification;
- stock prices per share and investment-fund prices per 10,000 units;
- every normalized position valuation to equal the CSV `評価額`;
- unsupported headers, sections, transaction types, placeholders, mixed currencies, or ambiguous rows to fail loudly.

The execution fixture deliberately contains two canonically identical rows. The connector assigns a stable within-file ordinal so a repeated import remains idempotent without silently collapsing a genuine duplicate execution. The USD fixture used by tests is synthetic and provisional; it proves exact decimal-to-cents handling, not compatibility with a real SBI USD export.

The portfolio column and summary-row observations are also compared with the public auxiliary sample in [`Chronona/sbipf-reporter`](https://github.com/Chronona/sbipf-reporter/blob/main/tests/fixtures/sbi_sample.csv). That sample is not an SBI specification. Fund `数量 / 10000` normalization therefore remains a provisional fixture contract.

Wrapper section markers such as `【...】` or `[...]` are not accepted by this v1 parser. Their exact presence and semantics must be confirmed with an anonymized real export before support is added.

An anonymized real execution CSV and portfolio CSV are still required to verify the actual encoding, headers, sections, units, and placeholder values before closing the real-device acceptance criterion.
