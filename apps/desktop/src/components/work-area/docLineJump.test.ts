import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runDocLineJumpRetry } from './docLineJump';

// The helper's clock is rAF + Date.now + a hard setTimeout backstop — fake
// them all so retry counts and the give-up cap are exact.
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('runDocLineJumpRetry', () => {
  it('applies on the first synchronous attempt and calls onApplied once', () => {
    const tryApply = vi.fn(() => true);
    const onApplied = vi.fn();
    const onGiveUp = vi.fn();
    runDocLineJumpRetry({ tryApply, timeoutMs: 3000, onApplied, onGiveUp });
    expect(tryApply).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('retries on rAF until tryApply succeeds (target appears a frame later)', () => {
    let attempts = 0;
    const tryApply = vi.fn(() => {
      attempts += 1;
      return attempts >= 3;
    });
    const onApplied = vi.fn();
    runDocLineJumpRetry({ tryApply, timeoutMs: 3000, onApplied, onGiveUp: vi.fn() });

    // First tick is synchronous (editor already mounted case).
    expect(tryApply).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(16);
    expect(tryApply).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(16);
    expect(tryApply).toHaveBeenCalledTimes(3);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('gives up after the cap and calls onGiveUp exactly once (bounded staleness)', () => {
    const tryApply = vi.fn(() => false);
    const onApplied = vi.fn();
    const onGiveUp = vi.fn();
    runDocLineJumpRetry({ tryApply, timeoutMs: 3000, onApplied, onGiveUp });
    vi.advanceTimersByTime(5000);
    expect(tryApply.mock.calls.length).toBeGreaterThan(2);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
  });

  it('a success clears the cap timer — no late give-up fires', () => {
    let ok = false;
    const onApplied = vi.fn();
    const onGiveUp = vi.fn();
    runDocLineJumpRetry({ tryApply: () => ok, timeoutMs: 3000, onApplied, onGiveUp });
    ok = true;
    vi.advanceTimersByTime(16);
    expect(onApplied).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10000);
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('cancel stops the loop without firing either callback', () => {
    const tryApply = vi.fn(() => false);
    const onApplied = vi.fn();
    const onGiveUp = vi.fn();
    const cancel = runDocLineJumpRetry({ tryApply, timeoutMs: 3000, onApplied, onGiveUp });
    expect(tryApply).toHaveBeenCalledTimes(1);
    cancel();
    vi.advanceTimersByTime(10000);
    expect(tryApply).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it('cancel is idempotent and safe after give-up', () => {
    const onGiveUp = vi.fn();
    const cancel = runDocLineJumpRetry({ tryApply: () => false, timeoutMs: 3000, onApplied: vi.fn(), onGiveUp });
    vi.advanceTimersByTime(4000);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(() => {
      cancel();
      cancel();
    }).not.toThrow();
  });
});
