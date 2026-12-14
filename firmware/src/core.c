#include "core.h"
#include "board_pins.h"
#include <math.h>
#include <string.h>
enum {
  TOUCH_Q8 = 256,
  FAST_GAP_MS = 8,
  SLOW_GAP_MS = 14, // 12 ms PSoC + jitter, well below a missed 12 ms frame.
  SLOW_LOCK_INTERVALS = 4,
  CAL_TIMEOUT_MS = 200,
  // Allow for cadence acquisition plus 16 fresh frames, not an open-ended wait.
  SLOW_CAL_TIMEOUT_MS = 300,
  CAL_RETRY_MS = 1000,
  CAL_BOOT_LIMIT_MS = 10000,
  VALLEY_LOCK = 0x80,
};
#define ALL_ZONES ((UINT64_C(1) << CHANNELS) - 1)

static uint16_t rd16(const uint8_t *p) {
  return (uint16_t)p[0] | (uint16_t)p[1] << 8;
}
static void wr16(uint8_t *p, uint16_t v) {
  p[0] = v;
  p[1] = v >> 8;
}
static uint32_t rd32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 |
         (uint32_t)p[3] << 24;
}
static void wr32(uint8_t *p, uint32_t v) {
  for (unsigned i = 0; i < 4; i++)
    p[i] = v >> (8 * i);
}
static bool map_valid(const uint8_t map[CHANNELS]) {
  uint64_t seen = 0;
  for (unsigned i = 0; i < CHANNELS; i++) {
    if (map[i] >= CHANNELS || (seen & (UINT64_C(1) << map[i])))
      return false;
    seen |= UINT64_C(1) << map[i];
  }
  return true;
}
bool touch_config_valid(const Config *c) {
  if (!map_valid(c->map))
    return false;
  for (unsigned i = 0; i < CHANNELS; i++)
    if (!c->threshold[i])
      return false;
  return true;
}
bool touch_config_migrate_ito(Config *c) {
  bool changed = false;
  for (unsigned i = 0; i < CHANNELS; i++)
    if (!c->threshold[i]) {
      c->threshold[i] = 1;
      changed = true;
    }
  return changed;
}
void config_defaults(Config *c) {
  memset(c, 0, sizeof(*c));
  for (int i = 0; i < 34; i++) {
    c->threshold[i] = 2000;
    c->map[i] = i;
  }
  const uint8_t keys[14] = {0x1a, 0x08, 0x07, 0x06, 0x1b, 0x1d, 0x04,
                            0x14, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f};
  memcpy(c->key, keys, 14);
  c->role = 1;
  c->active_high = BOARD_BUTTON_DEFAULT_ACTIVE_HIGH_MASK;
  c->debounce_ms = 2;
}
#if !ARCDECK_PRIME_KEYS
// Only unprovisioned Curva Zero boards get this logical-zone → physical-CH
// table. A valid saved identity is as authoritative as a custom permutation.
void config_boot_wiring(Config *c, const char *target, bool saved) {
  if (saved || !target || strcmp(target, "arcdeck-curva-zero-v1"))
    return;
  // Current Curva Zero harness: inverse of the historical [TouchSheet]
  // except C2 -> CH10 and E7 -> CH9. UART frame order stays physical.
  static const uint8_t curva_zero_map[CHANNELS] = {
      32, 28, 23, 19, 15, 11, 6, 2, 33, 29, 24, 20, 16, 12, 7, 3, 27, 10,
      0, 30, 25, 21, 17, 13, 8, 4, 1, 31, 26, 22, 18, 14, 9, 5};
  memcpy(c->map, curva_zero_map, sizeof c->map);
}
#endif
void config_encode(const Config *c, uint8_t p[CONFIG_SIZE]) {
  for (int i = 0; i < 34; i++)
    wr16(p + 2 * i, c->threshold[i]);
  memcpy(p + 68, c->map, 34);
  memcpy(p + 102, c->key, 14);
  p[116] = c->role;
  wr16(p + 117, c->active_high);
  p[119] = c->debounce_ms;
  p[120] = c->psoc_format;
}
bool config_decode(Config *c, const uint8_t *p, size_t n) {
  if (n != CONFIG_SIZE || p[116] < 1 || p[116] > 2 || rd16(p + 117) > 0x3fff ||
      p[119] > 20 || p[120] > 1)
    return false;
  if (!map_valid(p + 68))
    return false;
  for (int i = 0; i < 14; i++)
    if (p[102 + i] > 0xdd)
      return false;
  Config next = {0};
  for (int i = 0; i < 34; i++)
    next.threshold[i] = rd16(p + 2 * i);
  memcpy(next.map, p + 68, 34);
  memcpy(next.key, p + 102, 14);
  next.role = p[116];
  next.active_high = rd16(p + 117);
  next.debounce_ms = p[119];
  next.psoc_format = p[120];
  *c = next;
  return true;
}
uint16_t crc16(const uint8_t *p, size_t n) {
  uint16_t c = 0xffff;
  while (n--) {
    c ^= (uint16_t)*p++ << 8;
    for (int i = 0; i < 8; i++)
      c = (c & 0x8000) ? (c << 1) ^ 0x1021 : c << 1;
  }
  return c;
}
uint32_t crc32(const uint8_t *p, size_t n) {
  uint32_t c = 0xffffffff;
  while (n--) {
    c ^= *p++;
    for (int i = 0; i < 8; i++)
      c = (c >> 1) ^ ((0u - (c & 1)) & 0xedb88320);
  }
  return ~c;
}
bool touch_record_decode(TouchSettings *s, const uint8_t in[TOUCH_RECORD_SIZE]) {
  if (memcmp(in, "CVT1", 4) || in[4] > TOUCH_ITO || in[5] > 1 ||
      in[6] || in[7] || rd32(in + TOUCH_RECORD_SIZE - 4) !=
                            crc32(in, TOUCH_RECORD_SIZE - 4))
    return false;
  TouchSettings next = {.mode = in[4], .have_ref = in[5]};
  if (next.have_ref) {
    for (unsigned p = 0; p < CHANNELS; p++) {
      uint32_t value = rd32(in + 8 + 4 * p);
      next.ref_base[p] = value <= INT32_MAX ? (int32_t)value
                           : -1 - (int32_t)(UINT32_MAX - value);
    }
  }
  *s = next;
  return true;
}
void touch_record_encode(const TouchSettings *s, uint8_t out[TOUCH_RECORD_SIZE]) {
  memset(out, 0, TOUCH_RECORD_SIZE);
  memcpy(out, "CVT1", 4);
  out[4] = s->mode;
  out[5] = s->have_ref;
  if (s->have_ref)
    for (unsigned p = 0; p < CHANNELS; p++)
      wr32(out + 8 + 4 * p, s->ref_base[p]);
  wr32(out + TOUCH_RECORD_SIZE - 4, crc32(out, TOUCH_RECORD_SIZE - 4));
}
void touch_release(Touch *t) {
  memset(t->active, 0, 34);
  memset(t->held_frames, 0, sizeof t->held_frames);
  memset(t->peak, 0, sizeof t->peak);
  memset(t->dynamic_threshold, 0, sizeof t->dynamic_threshold);
  memset(t->state, 0, sizeof t->state);
  memset(t->cooldown, 0, sizeof t->cooldown);
  memset(t->release_count, 0, sizeof t->release_count);
  memset(t->recovery, 0, sizeof t->recovery);
  memset(t->valley, 0, sizeof t->valley);
  memset(t->below, 0, sizeof t->below);
  t->processed_frames = t->frames;
}
void touch_calibrate(Touch *t) {
  memcpy(t->baseline, t->raw, sizeof t->raw);
  memcpy(t->original, t->raw, sizeof t->raw);
  touch_release(t);
  t->calibrated = true;
}
static bool have_ref(const Touch *t) {
  return t->settings && t->settings->have_ref;
}
static bool reference_valid(int32_t value) {
  return value >= TOUCH_Q8 && value <= (UINT16_MAX - 1) * TOUCH_Q8;
}
static bool raw_valid(uint16_t raw) {
  return raw && raw < UINT16_MAX;
}
static uint64_t zone_bit(unsigned zone) {
  return UINT64_C(1) << zone;
}
static bool zone_disabled(const Touch *t, const Config *c, unsigned i) {
  return t->mode == TOUCH_ITO && c->threshold[i] == UINT16_MAX;
}
static void history_push(TouchHistory *h, const uint16_t raw[CHANNELS]) {
  memcpy(h->raw[h->pos], raw, sizeof h->raw[0]);
  h->pos = (h->pos + 1) % TOUCH_CAL_FRAMES;
  if (h->count < TOUCH_CAL_FRAMES)
    h->count++;
}
static void restore_reference(Touch *t) {
  for (unsigned p = 0; p < CHANNELS; p++) {
    int32_t base = t->settings->ref_base[p];
    if (!reference_valid(base))
      continue;
    if (t->mode == TOUCH_ITO) {
      t->base_q8[p] = base;
      t->base_sources |= zone_bit(p);
    } else {
      t->baseline[p] = t->original[p] = (uint16_t)(base / TOUCH_Q8);
    }
  }
  t->have_base = (t->base_sources & ~t->disabled_sources) != 0;
  t->calibrated = t->mode != TOUCH_ITO;
}
static void start_cal_round(Touch *t, uint32_t now) {
  t->cal_start_ms = now;
  t->cal_n = 0;
  t->calibrating = true;
}
static void clear_cal_faults(Touch *t) {
  t->cal_fault_mask = 0;
  memset(t->cal_fault_code, 0, sizeof t->cal_fault_code);
}
void touch_apply_config(Touch *t, const Config *c, uint32_t now) {
  touch_release(t);
  t->disabled_mask = t->disabled_sources = 0;
  for (unsigned i = 0; i < CHANNELS; i++)
    if (zone_disabled(t, c, i)) {
      t->disabled_mask |= zone_bit(i);
      t->disabled_sources |= zone_bit(c->map[i]);
    }
  /* A zone disabled during the first calibration never got a baseline. Once a
     baseline session exists, every enabled source without one joins the
     recovery queue: it stays untriggerable (and reports not-ready via
     touch_fault_code) until 16 fresh, stable idle frames build its base. */
  if (t->mode == TOUCH_ITO && t->base_sources)
    t->pending_sources |= ALL_ZONES & ~t->disabled_sources & ~t->base_sources;
  t->have_base = (t->base_sources & ~t->disabled_sources) != 0;
  t->recovery_history.count = 0;
  clear_cal_faults(t);
  if (t->disabled_mask == ALL_ZONES)
    t->calibrating = t->cal_retry = false;
  else if (t->calibrating)
    start_cal_round(t, now);
}
bool touch_configure(Touch *t, const Config *c, const TouchSettings *s,
                     uint32_t now) {
  return touch_configure_mode(t, c, s, s->mode, now);
}
bool touch_configure_mode(Touch *t, const Config *c, const TouchSettings *s,
                          uint8_t mode, uint32_t now) {
  if (mode > TOUCH_ITO ||
      (mode == TOUCH_ITO ? !touch_config_valid(c) : !map_valid(c->map)))
    return false;
  t->settings = s;
  t->mode = mode;
  t->calibrated = t->have_base = t->have_confirmed = false;
  t->cal_succeeded = t->cal_blocked = false;
  t->cal_rebuild = t->cal_interrupted = false;
  t->calibrating = t->cal_retry = false;
  t->base_sources = t->pending_sources = t->confirmed_sources = 0;
  t->stream_seen = t->stream_lost = false;
  t->slow_intervals = 0;
  t->stream_frames = t->frames;
  memset(t->base_q8, 0, sizeof t->base_q8);
  memset(t->baseline, 0, sizeof t->baseline);
  touch_apply_config(t, c, now);
  if (t->mode == TOUCH_ITO && s->have_ref) {
    restore_reference(t);
    t->pending_sources = ALL_ZONES & ~t->base_sources;
    for (unsigned i = 0; i < CHANNELS; i++)
      if (!(t->disabled_mask & zone_bit(i)) &&
          (t->base_sources & zone_bit(c->map[i]))) {
        t->cal_retry = true;
        t->cal_boot_ms = now;
        start_cal_round(t, now);
        break;
      }
  }
  return true;
}
void touch_start_calibration(Touch *t, uint32_t now) {
  touch_release(t);
  t->have_confirmed = t->cal_succeeded = t->cal_retry = false;
  t->cal_rebuild = t->cal_interrupted = false;
  t->confirmed_sources = 0;
  clear_cal_faults(t);
  if (t->disabled_mask != ALL_ZONES)
    start_cal_round(t, now);
}
static void cal_failed(Touch *t) {
  t->calibrating = false;
  // A replacement panel must not replace a working RAM baseline with an
  // older Flash reference on failure. No source is changed until frame 16.
  if (t->cal_retry || t->cal_rebuild)
    return;
  if (have_ref(t)) {
    restore_reference(t);
    t->cal_blocked = false;
  } else {
    t->calibrated = t->have_base = false;
    t->base_sources = t->pending_sources = 0; // A full calibration is required.
    t->cal_blocked = true;
  }
}
static void cal_timeout(Touch *t) {
  t->cal_fault_mask = ALL_ZONES & ~t->disabled_mask;
  for (unsigned i = 0; i < CHANNELS; i++)
    t->cal_fault_code[i] = t->disabled_mask & zone_bit(i)
                               ? TOUCH_FAULT_OK : TOUCH_FAULT_TIMEOUT;
  cal_failed(t);
}
bool touch_reference_for_save(const Touch *t, const Config *c,
                              TouchSettings *next) {
  if (!t->have_confirmed ||
      (t->cal_rebuild && (!t->stream_seen || t->stream_lost ||
                          t->gap_broken || !touch_idle(t))))
    return false;
  TouchSettings candidate = *next;
  bool updated = false;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (zone_disabled(t, c, i))
      continue;
    if (!(t->confirmed_sources & zone_bit(p))) {
      if (t->cal_rebuild)
        return false;
      continue;
    }
    if (!reference_valid(t->confirmed_base[p]))
      return false;
    if (t->cal_rebuild) {
      // Entering maintenance clears active bits; check the live signal too.
      int32_t d = (int32_t)t->raw[p] * TOUCH_Q8 - t->confirmed_base[p];
      int32_t half = (int32_t)(c->threshold[i] / 2u) * TOUCH_Q8;
      if (!raw_valid(t->raw[p]) || d < -half || d > half)
        return false;
    }
    candidate.ref_base[p] = t->confirmed_base[p];
    updated = true;
  }
  if (!updated)
    return false;
  candidate.have_ref = true;
  *next = candidate;
  return true;
}
// Learn only from consecutive decoded ITO frames, never idle-loop polls.
// A single long interval on a 300 Hz board is still a discontinuity.
static uint8_t next_slow_intervals(const Touch *t, uint32_t now) {
  uint32_t gap = now - t->stream_ms;
  if (t->mode != TOUCH_ITO || !t->stream_seen ||
      gap <= FAST_GAP_MS || gap > SLOW_GAP_MS)
    return 0;
  return t->slow_intervals < SLOW_LOCK_INTERVALS ? t->slow_intervals + 1
                                                 : SLOW_LOCK_INTERVALS;
}
static uint32_t gap_limit(bool slow) {
  return slow ? SLOW_GAP_MS : FAST_GAP_MS;
}
bool touch_idle(const Touch *t) {
  for (unsigned i = 0; i < CHANNELS; i++)
    if (t->active[i])
      return false;
  return true;
}
uint8_t touch_calibration_request(Touch *t, uint32_t now, bool busy,
                                  const uint8_t *request, size_t len, uint8_t *out) {
  // cmd29: keep empty and {1} protected. Only the exact {1,1} ITO
  // request may disregard active bits computed against the previous panel.
  bool rebuild = len == 2 && request[0] == 1 && request[1] == MGMT_CAL_REBUILD;
  if (rebuild ? t->mode != TOUCH_ITO : len && (len != 1 || request[0] != 1))
    return 2;
  if (busy || (!rebuild && !touch_idle(t)) || (t->calibrating && !t->cal_retry))
    return 3;
  if (rebuild && (t->disabled_mask == ALL_ZONES || !t->stream_seen ||
                  t->stream_lost || t->gap_broken ||
                  now - t->stream_ms > gap_limit(t->slow_intervals == SLOW_LOCK_INTERVALS)))
    return 4;
  if (len)
    touch_encode_base(t, out);
  touch_start_calibration(t, now);
  t->cal_rebuild = rebuild;
  if (rebuild)
    t->recovery_history.count = 0;
  return 0;
}
void touch_interrupt_rebuild(Touch *t) {
  if (t->calibrating && t->cal_rebuild) {
    t->cal_interrupted = true;
    t->processed_frames = t->frames; // Discard an already decoded final frame.
    cal_failed(t);
  }
}
void touch_poll(Touch *t, uint32_t now) {
  bool slow = t->slow_intervals == SLOW_LOCK_INTERVALS;
  if (t->stream_seen) {
    uint32_t gap = now - t->stream_ms;
    // Telemetry reports literal >8 ms intervals even on a slow sender.
    if (gap > FAST_GAP_MS && !t->gap_8ms_seen) {
      t->gap_8ms_seen = true;
      t->gap_8ms_count++;
    }
    if (gap > gap_limit(slow) && !t->gap_broken) {
      t->gap_broken = true;
      if (t->calibrating && t->cal_rebuild)
        cal_timeout(t);
      t->recovery_history.count = 0;
      t->cal_n = 0;
      memset(t->below, 0, sizeof t->below);
    }
    if (gap > 100 && !t->gap_100ms_seen) {
      t->gap_100ms_seen = true;
      t->gap_100ms_count++;
      t->stream_lost = true;
      memset(t->active, 0, sizeof t->active);
      if (t->calibrating)
        cal_timeout(t);
    }
  }
  // A queued sample may have arrived just before an explicit calibration.
  int32_t timeout = slow ? SLOW_CAL_TIMEOUT_MS : CAL_TIMEOUT_MS;
  if (t->calibrating && (int32_t)(now - t->cal_start_ms) > timeout)
    cal_timeout(t);
  if (t->cal_retry) {
    if ((int32_t)(now - t->cal_boot_ms) >= CAL_BOOT_LIMIT_MS) {
      if (t->calibrating && !t->cal_fault_mask)
        cal_timeout(t);
      t->calibrating = t->cal_retry = false; // Use the untouched Flash seed.
    } else if (!t->calibrating && now - t->cal_start_ms >= CAL_RETRY_MS) {
      start_cal_round(t, now);
    }
  }
}
void touch_stream_reset(Touch *t, uint32_t now) {
  touch_poll(t, now);
  touch_release(t);
  if (t->calibrating)
    cal_timeout(t);
  t->stream_seen = false;
  t->stream_lost = true;
  t->slow_intervals = 0;
  t->stream_frames = t->frames;
  t->recovery_history.count = 0;
  if (t->mode != TOUCH_ITO)
    t->calibrated = false;
  t->last_frame_ms = now - 101;
}
static void calibrate_frame(Touch *t, const Config *c, uint32_t now) {
  if ((int32_t)(now - t->cal_start_ms) < 0)
    return;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (zone_disabled(t, c, i) ||
        (t->cal_retry && !reference_valid(t->settings->ref_base[p])))
      continue;
    uint16_t raw = t->raw[p];
    if (!t->cal_n) {
      t->cal_sum[p] = t->cal_lo[p] = t->cal_hi[p] = raw;
    } else {
      t->cal_sum[p] += raw;
      if (raw < t->cal_lo[p])
        t->cal_lo[p] = raw;
      if (raw > t->cal_hi[p])
        t->cal_hi[p] = raw;
    }
  }
  if (++t->cal_n < TOUCH_CAL_FRAMES)
    return;
  clear_cal_faults(t);
  int32_t mean[CHANNELS] = {0};
  uint64_t sources = 0;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (zone_disabled(t, c, i) ||
        (t->cal_retry && !reference_valid(t->settings->ref_base[p])))
      continue;
    sources |= zone_bit(p);
    unsigned half = c->threshold[i] / 2u;
    mean[p] = (int32_t)(t->cal_sum[p] * (TOUCH_Q8 / TOUCH_CAL_FRAMES));
    int32_t tolerance = (int32_t)half * TOUCH_Q8;
    int32_t delta = t->cal_retry ? mean[p] - t->settings->ref_base[p] : 0;
    if (!raw_valid(t->cal_lo[p]) || !raw_valid(t->cal_hi[p]))
      t->cal_fault_code[i] = TOUCH_FAULT_BAD_VALUE;
    else if ((unsigned)(t->cal_hi[p] - t->cal_lo[p]) > half)
      t->cal_fault_code[i] = TOUCH_FAULT_RANGE;
    else if (delta < -tolerance || delta > tolerance)
      t->cal_fault_code[i] = TOUCH_FAULT_DRIFT;
    if (t->cal_fault_code[i])
      t->cal_fault_mask |= zone_bit(i);
  }
  if (t->cal_fault_mask) {
    cal_failed(t);
    return;
  }
  for (unsigned p = 0; p < CHANNELS; p++)
    if (sources & zone_bit(p)) {
      if (t->mode == TOUCH_ITO)
        t->base_q8[p] = mean[p];
      else
        t->baseline[p] = t->original[p] = (uint16_t)(mean[p] / TOUCH_Q8);
    }
  t->base_sources |= sources;
  t->pending_sources &= ~sources;
  t->have_base = (t->base_sources & ~t->disabled_sources) != 0;
  t->calibrated = t->mode != TOUCH_ITO;
  if (!t->cal_retry) {
    memcpy(t->confirmed_base, mean, sizeof mean);
    t->confirmed_sources = sources;
    t->have_confirmed = sources != 0;
  }
  t->calibrating = t->cal_retry = t->cal_blocked = false;
  t->cal_success_ms = now;
  t->cal_succeeded = true;
}
static void recover_references(Touch *t, const Config *c) {
  TouchHistory *h = &t->recovery_history;
  history_push(h, t->raw);
  if (h->count < TOUCH_CAL_FRAMES)
    return;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    uint64_t bit = zone_bit(p);
    if (!(t->pending_sources & bit) || zone_disabled(t, c, i))
      continue;
    uint16_t lo = UINT16_MAX, hi = 0;
    uint32_t sum = 0;
    for (unsigned j = 0; j < TOUCH_CAL_FRAMES; j++) {
      uint16_t raw = h->raw[j][p];
      if (raw < lo)
        lo = raw;
      if (raw > hi)
        hi = raw;
      sum += raw;
    }
    if (!raw_valid(lo) || !raw_valid(hi) ||
        (unsigned)(hi - lo) > c->threshold[i] / 2u)
      continue;
    t->base_q8[p] = (int32_t)(sum * (TOUCH_Q8 / TOUCH_CAL_FRAMES));
    t->base_sources |= bit;
    t->pending_sources &= ~bit;
    t->have_base = true;
  }
}
static void ito_touch(Touch *t, const Config *c) {
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (zone_disabled(t, c, i) || !(t->base_sources & zone_bit(p)) ||
        !raw_valid(t->raw[p])) {
      t->active[i] = t->below[i] = 0;
      continue;
    }
    int32_t d = (int32_t)t->raw[p] * TOUCH_Q8 - t->base_q8[p];
    int32_t on = (int32_t)c->threshold[i] * TOUCH_Q8;
    if (t->active[i]) {
      if (20 * d >= 13 * on)
        t->below[i] = 0;
      else if (++t->below[i] == 2) {
        t->active[i] = 0;
        t->below[i] = 0;
      }
      continue; // The release frame also freezes the baseline.
    }
    if (d > on) {
      t->active[i] = 1;
      continue;
    }
    uint32_t mag = (uint32_t)(d < 0 ? -d : d);
    uint32_t step_q8 = (mag + 255u) >> 8;
    int32_t step = step_q8 > 16u ? 16 : (int32_t)step_q8;
    t->base_q8[p] += d < 0 ? -step : step;
  }
}
bool touch_has_base(const Touch *t) {
  return t->mode == TOUCH_ITO ? t->have_base : t->calibrated;
}
uint16_t touch_baseline_raw(const Touch *t, unsigned p) {
  return t->mode == TOUCH_ITO ? (uint16_t)(t->base_q8[p] / TOUCH_Q8)
                              : t->baseline[p];
}
static int32_t baseline_q8(const Touch *t, unsigned p) {
  return t->mode == TOUCH_ITO ? t->base_q8[p]
                              : (int32_t)t->baseline[p] * TOUCH_Q8;
}
void touch_encode_base(const Touch *t, uint8_t out[4 * CHANNELS]) {
  for (unsigned p = 0; p < CHANNELS; p++)
    wr32(out + 4 * p, baseline_q8(t, p));
}
void touch_telemetry(const Touch *t, uint8_t out[TOUCH_TELEMETRY_SIZE],
                     uint32_t edge_ms, uint16_t edge_mask, uint16_t buttons) {
  touch_telemetry_view(t, out, edge_ms, edge_mask, buttons, false);
}
void touch_telemetry_view(const Touch *t, uint8_t out[TOUCH_TELEMETRY_SIZE],
                         uint32_t edge_ms, uint16_t edge_mask, uint16_t buttons,
                         bool confirmed) {
  out[0] = t->mode;
  out[1] = touch_has_base(t);
  out[2] = t->calibrating;
  out[3] = (have_ref(t) ? 1 : 0) | (t->cal_retry ? 2 : 0) |
           (t->cal_blocked ? 4 : 0) | (t->have_confirmed ? 8 : 0) |
           (t->cal_rebuild ? MGMT_CAL_WAS_REBUILD : 0) |
           (t->cal_interrupted ? MGMT_CAL_INTERRUPTED : 0);
  wr32(out + 4, (uint32_t)t->cal_fault_mask);
  wr32(out + 8, (uint32_t)(t->cal_fault_mask >> 32));
  wr32(out + 12, t->gap_8ms_count);
  wr32(out + 16, t->gap_100ms_count);
  for (unsigned p = 0; p < CHANNELS; p++) {
    int32_t base = confirmed && t->have_confirmed ? t->confirmed_base[p]
                                                   : baseline_q8(t, p);
    int32_t delta = (int32_t)t->raw[p] * TOUCH_Q8 - base;
    wr32(out + 20 + 4 * p, base);
    wr32(out + 20 + 4 * (CHANNELS + p), delta);
    wr32(out + 20 + 4 * (2 * CHANNELS + p),
         have_ref(t) ? t->settings->ref_base[p] : 0);
  }
  uint8_t *edges = out + 20 + 13 * CHANNELS;
  memcpy(edges - CHANNELS, t->below, CHANNELS);
  wr32(edges, edge_ms);
  wr16(edges + 4, edge_mask);
  wr16(edges + 6, buttons);
}
static uint8_t touch_fault_code(const Touch *t, const Config *c, unsigned zone) {
  if (zone_disabled(t, c, zone))
    return TOUCH_FAULT_OK;
  uint8_t code = t->cal_fault_code[zone];
  if (t->stream_lost || code == TOUCH_FAULT_TIMEOUT)
    return TOUCH_FAULT_TIMEOUT;
  if (t->cal_rebuild && code)
    return code;
  unsigned p = c->map[zone];
  if ((t->pending_sources & zone_bit(p)) ||
      (t->mode == TOUCH_ITO && t->stream_seen && !raw_valid(t->raw[p])))
    return TOUCH_FAULT_BAD_VALUE;
  return code;
}
size_t touch_telemetry_request(const Touch *t, const Config *c, uint8_t *out,
                               uint32_t edge_ms, uint16_t edge_mask,
                               uint16_t buttons, const uint8_t *request,
                               size_t len) {
  const uint8_t flags = len == 1 ? request[0] : 0;
  if (len && (len != 1 || !flags ||
              flags & ~(MGMT_TOUCH_VIEW_CONFIRMED | MGMT_TOUCH_VIEW_FAULTS)))
    return 0;
  touch_telemetry_view(t, out, edge_ms, edge_mask, buttons,
                       flags & MGMT_TOUCH_VIEW_CONFIRMED);
  bool extended = flags & MGMT_TOUCH_VIEW_FAULTS;
  uint8_t *codes = out + TOUCH_TELEMETRY_SIZE;
  if (extended)
    memset(codes, 0, TOUCH_FAULT_SIZE);
  uint64_t mask = 0;
  for (unsigned i = 0; i < CHANNELS; i++) {
    uint8_t code = touch_fault_code(t, c, i);
    if (code)
      mask |= zone_bit(i);
    if (extended)
      codes[i / 2] |= code << (4 * (i % 2));
  }
  wr32(out + 4, (uint32_t)mask);
  wr32(out + 8, (uint32_t)(mask >> 32));
  return extended ? TOUCH_TELEMETRY_EXT_SIZE : TOUCH_TELEMETRY_SIZE;
}
void touch_window_break(TouchWindow *w) {
  w->seen = false;
  w->history.count = 0;
  w->broken = true;
}
void touch_window_sample(TouchWindow *w, const Touch *t, const Config *c,
                         uint32_t now) {
  // main.c samples the window before touch_tick commits this frame.
  if (w->seen && now - w->last_ms > gap_limit(w->slow_cadence))
    touch_window_break(w);
  w->slow_cadence = next_slow_intervals(t, now) == SLOW_LOCK_INTERVALS;
  w->seen = true;
  w->last_ms = now;
  if (!w->samples) {
    w->sources = ALL_ZONES;
    for (unsigned i = 0; i < CHANNELS; i++)
      if (zone_disabled(t, c, i))
        w->sources &= ~zone_bit(c->map[i]);
    w->peak_sources = t->mode == TOUCH_ITO ? t->base_sources :
                      t->calibrated ? ALL_ZONES : 0;
    for (unsigned p = 0; p < CHANNELS; p++)
      w->base_q8[p] = baseline_q8(t, p);
  }
  if (w->samples < UINT16_MAX)
    w->samples++;
  history_push(&w->history, t->raw);
  if (w->broken)
    return;
  for (unsigned p = 0; p < CHANNELS; p++) {
    uint64_t bit = zone_bit(p);
    if (!(w->sources & bit))
      continue;
    if ((w->peak_sources & bit) &&
        (t->mode != TOUCH_ITO || raw_valid(t->raw[p]))) {
      int32_t delta_q8 = (int32_t)t->raw[p] * TOUCH_Q8 - w->base_q8[p];
      if (delta_q8 > (int32_t)w->peak[p] * TOUCH_Q8)
        w->peak[p] = (uint16_t)(delta_q8 / TOUCH_Q8);
    }
    if (w->history.count == TOUCH_CAL_FRAMES) {
      uint16_t lo = UINT16_MAX, hi = 0;
      for (unsigned j = 0; j < TOUCH_CAL_FRAMES; j++) {
        uint16_t raw = w->history.raw[j][p];
        if (raw < lo)
          lo = raw;
        if (raw > hi)
          hi = raw;
      }
      if ((t->mode != TOUCH_ITO || (raw_valid(lo) && raw_valid(hi))) &&
          hi - lo > w->range16[p])
        w->range16[p] = hi - lo;
    }
  }
}
void touch_window_encode(TouchWindow *w, uint8_t out[TOUCH_WINDOW_SIZE],
                         uint32_t seq, uint32_t now) {
  if (w->seen && now - w->last_ms > gap_limit(w->slow_cadence))
    touch_window_break(w);
  bool valid = w->samples && !w->broken && w->sources;
  wr32(out, seq);
  wr16(out + 4, w->samples);
  out[6] = valid;
  for (unsigned p = 0; p < CHANNELS; p++) {
    wr16(out + 7 + 2 * p, valid ? w->peak[p] : 0);
    wr16(out + 7 + 2 * (CHANNELS + p), valid ? w->range16[p] : 0);
  }
  w->samples = 0;
  w->broken = false;
  memset(w->peak, 0, sizeof w->peak);
  memset(w->range16, 0, sizeof w->range16);
}
static uint16_t peak_follow(uint16_t previous, uint16_t target) {
  if (previous < target)
    return previous + ((uint32_t)target - previous + 1) / 2;
  return previous - ((uint32_t)previous - target + 3) / 4;
}
static bool dynamic_baseline(Touch *t, unsigned d, unsigned source,
                             uint16_t value, unsigned slow_limit) {
  uint32_t baseline = t->baseline[source];
  bool slow_follow = baseline + 128 < value && value < baseline + slow_limit;
  if (baseline >= value) {
    baseline = (4 * baseline + value) / 5;
  } else if (t->recovery[d]) {
    t->recovery[d]--;
    return slow_follow;
  } else if (value <= baseline + 128) {
    baseline = (49 * baseline + value) / 50;
  } else {
    return slow_follow;
  }
  t->baseline[source] = baseline > 60000 ? 60000 : baseline;
  return false;
}
static bool dynamic_touch(Touch *t, const Config *c, unsigned logical,
                          unsigned d) {
  unsigned source = c->map[logical];
  uint16_t value = t->raw[source], threshold = c->threshold[logical];
  uint16_t half = threshold > 1 ? threshold / 2 : 1;
  if (!t->baseline[source])
    t->baseline[source] = value;
  uint16_t baseline = t->baseline[source];
  t->dynamic_threshold[d] = half;
  if (!t->state[d]) {
    t->original[source] = baseline;
    if (t->peak[d])
      t->peak[d] = peak_follow(t->peak[d], half);
    int32_t offset = (int32_t)value - baseline;
    bool press = offset > threshold;
    if (t->mode == TOUCH_ENHANCED && t->cooldown[d] == VALLEY_LOCK) {
      if (!press) {
        t->cooldown[d] = 0;
      } else {
        if (offset < t->valley[d])
          t->valley[d] = (uint16_t)offset;
        press = offset - t->valley[d] > threshold / 4;
      }
    } else if (t->cooldown[d]) {
      press = false;
      if (!--t->cooldown[d] && t->mode == TOUCH_ENHANCED) {
        t->cooldown[d] = VALLEY_LOCK;
        t->valley[d] = UINT16_MAX;
      }
    }
    if (press) {
      uint16_t level = (uint32_t)offset * 7 / 8;
      t->peak[d] = level > half ? level : half;
      t->dynamic_threshold[d] = t->peak[d];
      t->held_frames[d] = 1;
      t->release_count[d] = t->cooldown[d] = 0;
      t->state[d] = t->active[logical] = 1;
      t->recovery[d] = 8;
      return false;
    }
    t->release_count[d] = 0;
    t->held_frames[d] = 0;
    t->active[logical] = 0;
    t->dynamic_threshold[d] = t->peak[d] > half ? t->peak[d] : half;
    bool slow_follow = dynamic_baseline(
        t, d, source, value, t->mode == TOUCH_ENHANCED ? threshold / 2u : 0);
    t->original[source] = t->baseline[source];
    return slow_follow;
  }
  uint16_t offset = value > t->original[source]
                        ? value - t->original[source] : 0;
  uint16_t target = (uint32_t)offset * 7 / 8;
  if (target < half)
    target = half;
  t->peak[d] = peak_follow(t->peak[d], target);
  uint16_t limit = t->peak[d] > half ? t->peak[d] : half;
  t->dynamic_threshold[d] = limit;
  if (offset < limit) {
    if (t->release_count[d] < 255)
      t->release_count[d]++;
    t->state[d] = 2;
    if (t->release_count[d] >= (t->held_frames[d] > 39 ? 7 : 2)) {
      t->release_count[d] = 0;
      t->held_frames[d] = 0;
      t->cooldown[d] = 2;
      t->state[d] = t->active[logical] = 0;
      t->recovery[d] = 8;
      t->original[source] = baseline;
      return false;
    }
  } else {
    t->release_count[d] = t->cooldown[d] = 0;
    t->state[d] = 1;
  }
  t->active[logical] = 1;
  if (t->held_frames[d] < 10000)
    t->held_frames[d]++;
  return false;
}
static void classic_tick(Touch *t, const Config *c, uint32_t now) {
  if (!t->frames || now - t->last_frame_ms > 100) {
    touch_release(t);
    t->calibrated = false;
    return;
  }
  if (!t->calibrated) {
    touch_calibrate(t);
    return;
  }
  if (t->processed_frames == t->frames)
    return;
  t->processed_frames = t->frames;
  uint64_t slow_follow = 0;
  for (int i = 0; i < 34; i++) {
    if (i < 8 || (i >= 18 && i < 26)) {
      if (dynamic_touch(t, c, i, i < 8 ? i : i - 10))
        slow_follow |= UINT64_C(1) << i;
      continue;
    }
    unsigned source = c->map[i];
    uint16_t value = t->raw[source];
    uint16_t baseline = t->baseline[source];
    if (!baseline)
      baseline = value;
    unsigned window = i >= 16 && i < 18 ? 500 : 600;
    /* Match the reference's binary32 multiply followed by fused add. */
    if ((uint32_t)baseline + window > value)
      baseline = (uint16_t)fmaf((float)baseline, 0.8f, (float)value * 0.2f);
    t->baseline[source] = baseline;
    t->active[i] = (int32_t)value - baseline > c->threshold[i];
  }
  if (slow_follow) {
    for (unsigned i = 0; i < CHANNELS; i++)
      if (t->active[i])
        return;
    // Defer this step until every zone's decision for the frame is known.
    for (unsigned i = 0; i < CHANNELS; i++)
      if (slow_follow & (UINT64_C(1) << i)) {
        unsigned p = c->map[i];
        t->original[p] = ++t->baseline[p];
      }
  }
}
void touch_tick(Touch *t, const Config *c, uint32_t now) {
  bool collecting = t->calibrating;
  touch_poll(t, now);
  if (t->stream_frames != t->frames) {
    t->stream_frames = t->frames;
    t->slow_intervals = next_slow_intervals(t, now);
    t->gap_broken = false;
    t->stream_ms = now;
    t->stream_seen = true;
    t->stream_lost = t->gap_8ms_seen = t->gap_100ms_seen = false;
  }
  if (t->mode != TOUCH_ITO && !collecting && !t->cal_blocked) {
    classic_tick(t, c, now);
    return;
  }
  if (t->processed_frames == t->frames)
    return;
  t->processed_frames = t->frames;
  // Freeze recovery and baseline tracking for the whole rebuild, including
  // a frame which caused touch_poll to abort it. Commit all sources or none.
  if (collecting && t->cal_rebuild) {
    if (t->calibrating)
      calibrate_frame(t, c, now);
    return;
  }
  if (t->pending_sources & ~t->disabled_sources)
    recover_references(t, c);
  if (t->calibrating)
    calibrate_frame(t, c, now);
  else if (t->mode == TOUCH_ITO && t->have_base && !t->cal_retry)
    ito_touch(t, c);
}
bool psoc_feed(PsocParser *p, Touch *t, uint8_t b, uint32_t us,
               uint8_t format) {
  /* Legacy packets have no checksum. Require a real idle boundary after any
     framing loss; never hunt 00 00 inside arbitrary sensor data. */
  if (us - p->last_us > PSOC_IDLE_US) {
    if (p->used)
      t->errors++;
    p->used = 0;
    p->discard = false;
  }
  p->last_us = us;
  if (p->discard)
    return false;
  p->data[p->used++] = b;
  if (p->used < 70)
    return false;
  p->used = 0;
  bool good = p->data[0] == 0;
  if (format == 0)
    good = good && p->data[1] == 0;
  else {
    uint8_t sum = 0;
    for (int i = 0; i < 69; i++)
      sum += p->data[i];
    good = good && sum == p->data[69];
  }
  if (!good) {
    t->errors++;
    p->discard = true;
    return false;
  }
  int offset = format == 0 ? 2 : 1;
  for (int i = 0; i < 34; i++)
    t->raw[i] = rd16(p->data + offset + 2 * i);
  t->frames++;
  t->last_frame_ms = us / 1000;
  return true;
}
size_t mgmt_encode(uint8_t *out, uint8_t cmd, uint8_t seq, const uint8_t *data,
                   uint16_t n) {
  if (n > MGMT_ENCODE_MAX)
    return 0;
  if (n > MGMT_MAX && cmd != 0x40 && cmd != (MGMT_TOUCH_TELEMETRY | 0x80))
    return 0;
  out[0] = 'C';
  out[1] = 'V';
  out[2] = 1;
  out[3] = cmd;
  out[4] = seq;
  wr16(out + 5, n);
  if (n)
    memcpy(out + 7, data, n);
  wr16(out + 7 + n, crc16(out + 2, n + 5));
  return n + 9;
}
void mgmt_feed(MgmtParser *p, uint8_t b, uint32_t now, PacketHandler handler,
               void *ctx) {
  if (now - p->last_ms > 200)
    p->used = 0;
  p->last_ms = now;
  if (!p->used && b != 'C')
    return;
  if (p->used == 1 && b != 'V') {
    p->used = b == 'C' ? 1 : 0;
    return;
  }
  p->data[p->used++] = b;
  if (p->used < 7)
    return;
  uint16_t n = rd16(p->data + 5);
  if (p->data[2] != 1 || n > MGMT_MAX) {
    p->used = 0;
    return;
  }
  if (p->used < n + 9u)
    return;
  if (rd16(p->data + 7 + n) == crc16(p->data + 2, n + 5))
    handler(p->data[3], p->data[4], p->data + 7, n, ctx);
  p->used = 0;
}
void touch_pack5(const Touch *t, uint8_t out[7]) {
  memset(out, 0, 7);
  for (int i = 0; i < 34; i++)
    if (t->active[i])
      out[i / 5] |= 1u << (i % 5);
}
void touch_pack5_with_a(const Touch *t, uint8_t a_mask, uint8_t out[7]) {
  touch_pack5(t, out);
  out[0] = a_mask & 0x1f;
  out[1] = (out[1] & ~0x07u) | (a_mask >> 5);
}
uint8_t touch_a_mask(const Touch *t) {
  uint8_t mask = 0;
  for (unsigned i = 0; i < 8; i++)
    if (t->active[i])
      mask |= 1u << i;
  return mask & (uint8_t)~t->disabled_mask;
}
void touch_delay_reset(TouchDelay *d) {
  memset(d, 0, sizeof *d);
}
void touch_delay_tick(TouchDelay *d, uint8_t mask, uint32_t elapsed) {
  if (!elapsed)
    return;
  if (elapsed > INPUT_DELAY_SLOTS)
    elapsed = INPUT_DELAY_SLOTS;
  uint8_t previous = d->samples[d->pos];
  // Hold the last sample across a stall, then record the new state.
  for (uint32_t s = 1; s < elapsed; s++) {
    d->pos = (d->pos + 1) & (INPUT_DELAY_SLOTS - 1);
    d->samples[d->pos] = previous;
  }
  d->pos = (d->pos + 1) & (INPUT_DELAY_SLOTS - 1);
  d->samples[d->pos] = mask;
}
uint8_t touch_delay_output(const TouchDelay *d, const Touch *t,
                            uint16_t delay_ms) {
  if (!delay_ms)
    return touch_a_mask(t);
  return d->samples[(d->pos - delay_ms) & (INPUT_DELAY_SLOTS - 1)] &
         (uint8_t)~t->disabled_mask;
}
