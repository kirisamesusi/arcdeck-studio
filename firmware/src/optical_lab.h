#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

// Lab-only evidence for GP7..14. Never generates a button or changes polarity.
// Each mask bit is one optical main key, not a HID usage or function switch.
enum { OPTICAL_CMD = 31, OPTICAL_TOKEN = 0xc1, OPTICAL_VIEW = 8,
       OPTICAL_MIN_MS = 40, OPTICAL_GAP_MS = 250 };
typedef struct {
  uint8_t selected, ready, down, verified, present, floating;
  uint8_t votes[8], last[8];
  uint32_t sampled_ms;
  bool sampled;
} OpticalLab;

static inline bool optical_valid_mask(uint8_t mask) {
  return mask == 0xff || !(mask & (mask - 1));
}
static inline void optical_break(OpticalLab *s) {
  memset(s->votes, 0, sizeof s->votes);
  // Do not stitch an interrupted qualification gesture across a game.
  s->ready = s->down = s->verified;
  s->present = s->floating = 0; // No stale presence after suspension.
}
static inline void optical_view(const OpticalLab *s, bool paused, uint8_t *out) {
  const uint8_t state[OPTICAL_VIEW] = {
      1, s->selected, s->ready, s->down, s->verified, s->present, s->floating, paused};
  memcpy(out, state, sizeof state);
}
// Three samples are normalized to the user's active_high: normal pull,
// opposing pull, then normal pull restored. A transition during the probe
// is inconclusive. An open contact at rest cannot qualify on a press alone.
static inline uint8_t optical_observe(OpticalLab *s, uint32_t now,
                                      uint8_t before, uint8_t opposite, uint8_t after,
                                      uint8_t candidate, uint8_t buttons,
                                      const uint32_t changed[8], uint16_t delay_ms) {
  enum { REST, PRESSED, FLOATING };
  if (s->sampled && now - s->sampled_ms > OPTICAL_GAP_MS)
    optical_break(s);
  s->sampled = true;
  s->sampled_ms = now;
  uint8_t removed = 0;
  for (unsigned i = 0; i < 8; i++) {
    uint8_t bit = 1u << i;
    if (!(s->selected & bit))
      continue;
    if ((((before ^ after) | (before ^ buttons) | (before ^ candidate)) & bit) ||
        ((before & bit) && !(opposite & bit))) {
      s->votes[i] = 0;
      continue;
    }
    uint8_t vote = before & bit ? PRESSED : opposite & bit ? FLOATING : REST;
    if (s->last[i] != vote)
      s->votes[i] = 0;
    s->last[i] = vote;
    if (s->votes[i] < 3)
      s->votes[i]++;
    if (vote == FLOATING) {
      // Even a single floating observation breaks an unverified gesture.
      if (!(s->verified & bit)) {
        s->ready &= ~bit;
        s->down &= ~bit;
      }
      // Finish genuinely queued hits before declaring a removal. The
      // presence mask is never an input filter, even while reconnecting.
      if (s->votes[i] < 3 || now - changed[i] <= delay_ms)
        continue;
      s->floating |= bit;
      if (s->present & bit) {
        s->present &= ~bit;
        removed |= bit;
      }
    } else if (s->votes[i] >= 2) {
      s->floating &= ~bit;
      if (vote == REST) {
        s->ready |= bit;
        if (s->down & bit) {
          s->verified |= bit;
          s->present |= bit;
        }
      } else if (s->ready & bit) {
        s->down |= bit;
      }
    }
  }
  return removed;
}
