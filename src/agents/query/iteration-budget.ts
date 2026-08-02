/** Hermes `agent/iteration_budget.py` port — per-turn iteration budget with
 *  spend/refund. The loop's hard guard is 100 iterations; a compaction that
 *  `continue`s refunds the slot it occupied (Hermes refunds after a
 *  compress-continue). Honest ceiling: with ≤3 compactions per turn the
 *  refund is worth at most 3 extra iterations in pathological turns — kept
 *  for parity and loop clarity; the real Hermes budget also gates tool calls
 *  / subagent spawns, which this doesn't. */
export class IterationBudget {
  readonly limit: number;
  private _remaining: number;
  constructor(limit = 100) {
    this.limit = limit;
    this._remaining = limit;
  }
  get remaining(): number {
    return this._remaining;
  }
  get exhausted(): boolean {
    return this._remaining <= 0;
  }
  spend(): void {
    this._remaining--;
  }
  refund(): void {
    this._remaining++;
  }
}
