#include "optical_lab.h"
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
int main(void) {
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
