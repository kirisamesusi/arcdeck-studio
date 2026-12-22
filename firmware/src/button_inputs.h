#pragma once
#include "core.h"

// Levels are sampled with the normal pulls, in BOARD_BUTTON_PINS order.
static inline uint16_t pressed_buttons(uint16_t levels, uint16_t active_high,
                                       uint8_t present) {
  return ~(levels ^ active_high) & (0x3f00u | present);
}

static inline void debounce_buttons(uint16_t pressed, uint32_t now, uint8_t delay,
                                    uint16_t *buttons, uint16_t *candidate,
                                    uint32_t changed[14]) {
  for (unsigned i = 0; i < 14; i++) {
    uint16_t bit = 1u << i;
    if ((pressed ^ *candidate) & bit)
      changed[i] = now;
    if (now - changed[i] >= delay)
      *buttons = (*buttons & ~bit) | (pressed & bit);
  }
  *candidate = pressed;
}

#if !ARCDECK_PRIME_KEYS
typedef struct {
  uint8_t monitored, present, low, twice_low, floating;
  uint32_t sample_ms, probe_ms, floating_since[8];
} MainKeyPresence;

static inline void main_keys_configure(MainKeyPresence *s, uint8_t active_high) {
  // Keep confirmed sensors across unrelated cmd4 edits. A newly active-high
  // channel must first demonstrate LOW, including at cold start.
  uint8_t confirmed = s->present & s->monitored;
  *s = (MainKeyPresence){.monitored = active_high, .present = confirmed | ~active_high};
}

// The probe returns the subset that went LOW on pull-down and HIGH again
// after pull-up recovery. A blocked beam looks identical to an unplugged
// sensor, so no idle evidence may survive a game or a long sampling gap.
static inline uint8_t main_keys_tick(MainKeyPresence *s, uint32_t now,
                                     uint8_t levels, bool busy,
                                     uint8_t (*probe)(uint8_t)) {
  enum { PROBE_MS = 50, UNPLUG_MS = 5000 };
  if (now - s->sample_ms != 1)
    s->low = s->twice_low = 0;
  s->sample_ms = now;
  uint8_t low = s->monitored & ~levels;
  s->present |= low & s->twice_low; // Three 1 ms samples span 2 ms.
  s->twice_low = low & s->low;
  s->low = low;

  uint8_t high = s->present & s->monitored & levels;
  s->floating &= high; // Even a LOW between probes restarts qualification.
  if (busy || !high) {
    s->floating = 0;
    return 0;
  }
  if (now - s->probe_ms < PROBE_MS)
    return 0;
  if (now - s->probe_ms > 2 * PROBE_MS)
    s->floating = 0;
  s->probe_ms = now;
  uint8_t floating = probe(high) & high;
  uint8_t removed = 0;
  for (unsigned i = 0; i < 8; i++) {
    uint8_t bit = 1u << i;
    if (!(floating & bit))
      continue;
    if (!(s->floating & bit))
      s->floating_since[i] = now;
    else if (now - s->floating_since[i] >= UNPLUG_MS)
      removed |= bit;
  }
  s->floating = floating & ~removed;
  s->present &= ~removed;
  return removed;
}

static inline void clear_removed_buttons(uint8_t removed, uint16_t *buttons,
                                         uint16_t *candidate,
                                         uint8_t ring[INPUT_DELAY_SLOTS]) {
  if (!removed)
    return;
  *buttons &= ~removed;
  *candidate &= ~removed;
  for (unsigned i = 0; i < INPUT_DELAY_SLOTS; i++)
    ring[i] &= ~removed;
}

static inline void snapshot_main_keys(uint8_t out[TOUCH_SNAPSHOT_SIZE], uint8_t present) {
  // cmd1 capMask bit 6. Preserve flags 0..5, touch zones 32..33 and the
  // exact cmd2/stream lengths, including the extended stream's window offset.
  out[22] |= present & 0xc0;
  out[163] |= (present & 0x3f) << 2;
}
#endif
