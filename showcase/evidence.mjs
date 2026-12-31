// The public replay is a projection of the built-in shop only. Never copy a
// workspace report, browser payload, free-form label, or environment value.
import assert from 'node:assert/strict';

export function shopEvidence(report, { apiOnly = false } = {}) {
  const ids = ['pricing', 'checkout', 'reject', 'control'];
  if (!apiOnly) ids.push('cart');
  assert.deepEqual(report.impact.changed, ['api/pricing.mjs']);
  assert.equal(report.selection.fallback, false);
  assert.deepEqual(report.selection.ids, ids);
  assert.equal(report.rounds.length, 2);

  const rounds = report.rounds.map((round, i) => {
    assert.deepEqual(
      round.cases.map((c) => c.id),
      ids,
    );
    const groups = Object.fromEntries(round.cases.map((c) => [c.id, c]));
    const passed = Object.fromEntries(
      ids.map((id) => {
        const expected = i === 0 && ['pricing', 'checkout', 'cart'].includes(id) ? 'FAIL' : 'PASS';
        assert.equal(groups[id].status, expected, 'Unexpected shop result for ' + id);
        return [id, groups[id].status === 'PASS'];
      }),
    );
    function check(id, step, name) {
      const c = groups[id].steps[step].checks.find((item) => item.label === name);
      assert.equal(typeof c?.ok, 'boolean', 'Missing demo assertion ' + name);
      return c;
    }
    function num(id, step, name, field = 'actual') {
      const n = Number(check(id, step, name)[field]);
      assert(Number.isSafeInteger(n) && n >= 0 && n < 10000);
      return n;
    }
    const result = {
      passed,
      exit: num('pricing', 0, 'exit code'),
      status: num('checkout', 1, 'HTTP'),
      expected: num('checkout', 1, 'amount', 'expected'),
      amount: num('checkout', 1, 'amount'),
      saved: num('checkout', 2, 'amount'),
      quantity: num('checkout', 2, 'quantity'),
      rows: num('checkout', 2, 'count'),
      readBack: num('checkout', 3, 'amount'),
      rejected: num('reject', 0, 'HTTP'),
      rejectedRows: num('reject', 1, 'count'),
      below: num('control', 0, 'amount'),
    };
    // Keep the narrative and the underlying checks in sync as the example evolves.
    assert.equal(result.status, 201);
    assert.equal(result.expected, 80);
    assert.equal(result.amount, i === 0 ? 100 : 80);
    assert.equal(result.saved, result.amount);
    assert.equal(result.quantity, 2);
    assert.equal(result.rows, 1);
    assert.equal(result.exit, i === 0 ? 1 : 0);
    assert.equal(result.rejected, 422);
    assert.equal(result.rejectedRows, 0);
    assert.equal(check('checkout', 2, 'amount').expected, '80');
    assert.equal(result.readBack, result.saved);
    assert.equal(result.below, 50);
    if (!apiOnly) {
      const step = groups.cart.steps[0];
      assert.equal(step.driver, 'headless');
      assert.equal(step.observed, true);
      result.cartTextMatched = check('cart', 0, '#amount · text').ok;
      result.quoteMatched = check('cart', 0, 'POST /api/quote').ok;
      assert.equal(result.cartTextMatched, i === 1);
      assert.equal(result.quoteMatched, i === 1);
    }
    assert.equal(round.counts.PASS, Object.values(passed).filter(Boolean).length);
    return result;
  });
  return { file: 'api/pricing.mjs', cases: ids, rounds };
}
