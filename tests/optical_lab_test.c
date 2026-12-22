#include "optical_lab.h"
#include "button_inputs.h"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <assert.h>
#include <stdio.h>

static uint32_t now, changed[8];
static OpticalLab state;
static uint8_t sample(uint8_t before, uint8_t opposite, uint8_t after, uint16_t delay) {
  now += 65;
  return optical_observe(&state, now, before, opposite, after, before, before, changed, delay);
}
static uint8_t stable(uint8_t driven, uint8_t pressed, unsigned n) {
  uint8_t removed = 0;
  for (unsigned j = 0; j < n; ++j)
    removed |= sample(pressed, pressed | (uint8_t)~driven, pressed, 0);
  return removed;
}
static void qualify(uint8_t target) {
  state = (OpticalLab){.selected = target};
  assert(!stable(target, 0, 2) && state.ready == target);
  assert(!stable(target, target, 2) && state.down == target && !state.verified);
  assert(!stable(target, 0, 2) && state.verified == target && state.present == target);
}
#if !ARCDECK_PRIME_KEYS
enum { A3 = 1u << 2, A6 = 1u << 5, FUNCTION = 1u << 13 };
static MainKeyPresence keys;
static uint16_t buttons, candidate;
static uint32_t edges[14];
static uint8_t delay_ring[INPUT_DELAY_SLOTS];
static unsigned probes;
static uint8_t follows_pull = 0xff;

static uint8_t probe(uint8_t mask) {
  assert(mask && !(mask & ~keys.present) && !(mask & ~keys.monitored));
  probes++;
  return mask & follows_pull;
}
static void tick(uint32_t ms, uint16_t low, bool busy) {
  unsigned prior = probes;
  uint16_t levels = ~low;
  uint8_t removed = main_keys_tick(&keys, ms, levels, busy, probe);
  if (busy)
    assert(!removed && probes == prior);
  clear_removed_buttons(removed, &buttons, &candidate, delay_ring);
  debounce_buttons(pressed_buttons(levels, keys.monitored, keys.present),
                   ms, 2, &buttons, &candidate, edges);
}
static void test_main_keys(void) {
  main_keys_configure(&keys, 0xff);
  assert(!keys.present);
  for (unsigned ms = 1; ms <= 100; ++ms) {
    tick(ms, A6, false);
    assert(keys.present == (ms >= 3 ? A6 : 0));
    assert(!candidate && !buttons && !probes);
  }
  tick(101, 0, false);
  assert(candidate == A6 && !buttons);
  tick(102, 0, false);
  tick(103, 0, false);
  assert(buttons == A6 && probes == 1);
  for (unsigned ms = 104; ms <= 106; ++ms)
    tick(ms, A6, false);
  assert(!buttons && !candidate && !keys.floating);
  tick(107, A3 | A6, false);
  tick(108, A6, false); // A single glitch cannot enroll A3.
  for (unsigned ms = 109; ms <= 111; ++ms) {
    tick(ms, A3 | A6, false);
    assert(keys.present == (ms == 111 ? A3 | A6 : A6));
  }
  // Start with partial unplug evidence, then spend 5 s holding through a game.
  for (unsigned ms = 112; ms < 1500; ++ms)
    tick(ms, A3, false);
  assert(keys.floating == A6);
  for (unsigned ms = 1500; ms < 6500; ++ms) {
    tick(ms, A3, true);
    assert(keys.present == (A3 | A6) && buttons == A6 && !keys.floating);
  }
  // Idle starts a fresh 5000 ms interval (including a 4.5 s hold). A concurrent function switch
  // and queued samples for another main key must survive removal.
  for (unsigned ms = 6500; ms < 11500; ++ms) {
    tick(ms, A3 | FUNCTION, false);
    assert(keys.present == (A3 | A6) && (buttons & A6));
  }
  memset(delay_ring, A3 | A6, sizeof delay_ring);
  tick(11500, A3 | FUNCTION, false);
  assert(keys.present == A3 && buttons == FUNCTION && candidate == FUNCTION);
  for (unsigned i = 0; i < INPUT_DELAY_SLOTS; ++i)
    assert(delay_ring[i] == A3);
  for (unsigned ms = 11501; ms <= 11600; ++ms) {
    tick(ms, A3, false);
    assert(keys.present == A3 && !(buttons & A6) && !(candidate & A6));
  }
  for (unsigned ms = 11601; ms <= 11603; ++ms)
    tick(ms, A3 | A6, true);
  assert(keys.present == (A3 | A6) && !buttons);

  // A high driven against the pull never counts. A missed probe or one
  // intervening LOW cancels prior evidence, even around millisecond wrap.
  follows_pull = 0;
  uint32_t start = UINT32_MAX - 3200;
  for (unsigned i = 0; i < 2000; ++i)
    tick(start + i, A3, false);
  assert(keys.present == (A3 | A6) && !keys.floating);
  follows_pull = A6;
  for (unsigned i = 2000; i < 3000; ++i)
    tick(start + i, A3, false);
  tick(start + 3700, A3, false);
  assert(keys.present == (A3 | A6) && keys.floating_since[5] == start + 3700);
  tick(start + 3701, A3 | A6, false);
  assert(!keys.floating);
  for (unsigned i = 3702; i < 8750; ++i) {
    tick(start + i, A3, false);
    assert(keys.present == (A3 | A6));
  }
  tick(start + 8750, A3, false);
  assert(keys.present == A3);
  main_keys_configure(&keys, 0xff ^ A6);
  assert(keys.present == (A3 | A6)); // Active-low channels always pass.
  tick(9000, A3 | A6, false);
  assert(candidate == A6);
  main_keys_configure(&keys, 0xff);
  assert(keys.present == A3);
  puts("PRESENCE PASS: A6 boot/press/release, A3 attach, 5 s Hold, unplug, delay, replug, wrap");
}
#endif

int main(void) {
#if !ARCDECK_PRIME_KEYS
  test_main_keys();
#endif
  for (unsigned m = 0; m <= 255; ++m)
    assert(optical_valid_mask(m) == (m == 0 || m == 255 || !(m & (m - 1))));
  for (unsigned k = 0; k < 8; k++) {
    uint8_t bit = 1u << k;
    // No attachment, normal switch and open drain: active only on press.
    state = (OpticalLab){.selected = bit};
    assert(!stable(0, 0, 4) && state.floating == bit);
    assert(!stable(bit, bit, 4) && !stable(0, 0, 4));
    assert(!state.verified && !state.present && !state.ready);
    // A held start, or changing level during the weak-pull window, is not a
    // complete rest→press→rest. The other seven pins cannot be enrolled.
    assert(!stable(255, 255, 3) && !stable(255, 0, 2));
    assert(!state.verified && state.ready == bit && !state.down);
    for (unsigned edge = 0; edge < 5; edge++) {
      assert(!sample(0, bit, bit, 0));
      assert(!sample(bit, bit, 0, 0));
    }
    assert(!state.verified && !state.down);
    assert(!stable(255, bit, 2) && state.down == bit);
    optical_break(&state);
    assert(!stable(255, 0, 2) && !state.verified);
    assert(!stable(255, bit, 2));
    now += 500;
    assert(!stable(255, 0, 2) && !state.verified);
    qualify(bit);
    uint8_t view[OPTICAL_VIEW] = {0};
    optical_view(&state, false, view);
    assert(!memcmp(view, (uint8_t[]){1, bit, bit, bit, bit, bit, 0, 0}, sizeof view));
    optical_break(&state);
    assert(state.verified == bit && !state.present && !state.floating);
    assert(!stable(bit, 0, 1) && !state.present);
    assert(!stable(bit, 0, 1) && state.present == bit);
    qualify(255);
    // No other main key changes when a single qualified input floats.
    assert(!stable(255 ^ bit, 0, 2) && state.present == 255);
    assert(stable(255 ^ bit, 0, 1) == bit && state.present == (255 ^ bit));
    assert(!stable(255 ^ bit, 0, 3) && state.floating == bit);
    assert(!stable(255, 0, 2) && state.present == 255 && state.floating == 0);
    // A delayed genuine hit must finish first. Check wrap-safe time arithmetic.
    now = UINT32_MAX - 10;
    state.sampled_ms = now;
    changed[k] = now;
    for (unsigned i = 0; i < 15; i++)
      assert(sample(0, bit, 0, 1020) == 0 && state.present == 255);
    assert(sample(0, bit, 0, 1020) == bit);
    changed[k] = 0;
    assert(!stable(255, 0, 2) && state.present == 255);
    // Same electrical level as a real key during an isolated transition:
    // do not drop a confirmed switch on one or two transient samples.
    assert(!sample(0, bit, 0, 0));
    assert(!sample(0, bit, 0, 0));
    assert(!sample(0, bit, bit, 0));
    assert(!sample(0, bit, 0, 0) && state.present == 255);
  }
  state = (OpticalLab){.selected = 255};
  for (unsigned k = 0; k < 8; k++) {
    assert(!stable(0, 0, 3));
    assert(!stable(1u << k, 1u << k, 3));
    assert(!stable(0, 0, 3));
    assert(!state.verified && !state.present);
  }
  // Synthetic digital crossing model, NOT a measured RC characteristic.
  // An open-drain line taking 81 us to switch follows the opposite pull
  // too late for an 80 us check and therefore looks like a driven candidate.
  // It never demonstrates an actual cable transition to the host.
  const uint8_t crossing[] = {5, 40, 79, 81};
  for (unsigned i = 0; i < sizeof crossing; ++i) {
    uint8_t weak = crossing[i] <= 80;
    state = (OpticalLab){.selected = 1};
    for (unsigned j = 0; j < 3; ++j)
      assert(!sample(0, weak, 0, 0));
    assert(!stable(1, 1, 3));
    for (unsigned j = 0; j < 6; ++j)
      assert(!sample(0, weak, 0, 0));
    assert(state.present == !weak && !(state.verified & state.floating));
  }
  puts("OPTICAL PASS: 8 keys, held start, open drain, 81 us counterexample, delays, unplug and return");
}
