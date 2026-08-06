/** Per-agent iteration budget — Hermes `agent/iteration_budget.py` parity.
 *  A thread-safe consume/refund counter: the parent cap defaults to 500
 *  (`max_iterations`), each subagent to 50 (`delegation.max_iterations`).
 *
 *  One `budget_grace_call` lets the loop run ONE iteration past the cap so a
 *  turn that lands exactly on the limit still produces a reply; the second
 *  attempt past the cap exits with the `budget_exhausted` terminal reason
 *  (conversation_loop.py:1407,1436-1442). A compaction that `continue`s
 *  refunds the slot it occupied (Hermes refunds after a compress-continue).
 *
 *  Honest ceiling: the grace is worth at most one extra iteration — kept for
 *  parity and so a boundary turn replies instead of dying silent. */
export class IterationBudget {
  readonly limit: number;
  private _used = 0;
  private _graceUsed = false;
  constructor(limit = 500) {
    this.limit = limit;
  }
  /** Hermes `consume()` — try to spend one iteration. False when the cap is
   *  reached (the caller may then consult {@link useGrace}). */
  consume(): boolean {
    if (this._used >= this.limit) return false;
    this._used++;
    return true;
  }
  /** Hermes `budget_grace_call` — a one-shot extra iteration past the cap.
   *  Returns true the first time it is called after exhaustion, false after. */
  useGrace(): boolean {
    if (this._graceUsed) return false;
    this._graceUsed = true;
    return true;
  }
  /** Give back one iteration (compress-continue doesn't consume one). */
  refund(): void {
    if (this._used > 0) this._used--;
  }
  get used(): number {
    return this._used;
  }
  get remaining(): number {
    return Math.max(0, this.limit - this._used);
  }
  /** Back-compat with the old `while (!budget.exhausted)` callers — the new
   *  loop should use consume()/useGrace() directly, but a couple of call sites
   *  still read `.exhausted`. */
  get exhausted(): boolean {
    return this._used >= this.limit;
  }
  /** @deprecated use consume() — kept for the old spend()-based loop. */
  spend(): void {
    if (this._used < this.limit) this._used++;
  }
}

/** Default caps (Hermes `max_iterations` / `delegation.max_iterations`). */
export const PARENT_MAX_ITERATIONS = 500;
export const SUBAGENT_MAX_ITERATIONS = 50;
