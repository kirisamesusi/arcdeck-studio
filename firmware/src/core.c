#include "core.h"
#include "board_pins.h"
#include <math.h>
#include <string.h>
enum {
  TOUCH_Q8 = 256,
  FAST_GAP_MS = 8,
  SLOW_GAP_MS = 14, // 12 ms PSoC + jitter, well below a missed 12 ms frame.
  SLOW_LOCK_INTERVALS = 4,
  CAL_WARMUP_MS = 1000,
  CAL_ESTIMATE_MS = 2000,
  CAL_VERIFY_MS = 1000,
  CAL_MIN_FRAMES = 140, // Even a 14 ms cadence supplies 142 frames in 2 s.
  CAL_BOOT_LIMIT_MS = 10000,
  VALLEY_LOCK = 0x80,
};
static BootCal boot;
_Static_assert(sizeof(BootCal) <= 44 * 1024, "Boot calibration RAM budget");
_Static_assert(1 + TOUCH_TELEMETRY_BOOT_SIZE <= MGMT_REPLY_MAX, "cmd30 reply");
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
  for (unsigned p = 0; p < CHANNELS; ++p)
    t->baseline[p] = t->original[p] =
        t->isolated_phys_mask & (UINT64_C(1) << p) ? 0 : t->raw[p];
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
static void clear_cal_faults(Touch *t) {
  t->cal_fault_mask = 0;
  memset(t->cal_fault_code, 0, sizeof t->cal_fault_code);
}
static void restart_window(Touch *t, uint32_t now) {
  // Never move cal_boot_ms on a gap, a link reset or a configuration change.
  t->cal_start_ms = now;
  t->stage = CAL_WARMUP;
  t->cal_idle_lights = t->cal_lights_ready = false;
  t->cal_n = 0;
  t->ref_deviation_mask = 0;
  boot.estimating = false;
  memset(boot.fault, 0, sizeof boot.fault);
}
static void cal_failed(Touch *t) {
  touch_release(t);
  t->stage = CAL_FAILED;
  t->cal_blocked = true;
  t->calibrating = t->cal_retry = t->cal_succeeded = false;
  t->cal_idle_lights = t->cal_lights_ready = false;
}
static void cal_timeout(Touch *t) {
  t->cal_fault_mask = ALL_ZONES & ~t->disabled_mask;
  for (unsigned i = 0; i < CHANNELS; i++)
    t->cal_fault_code[i] = t->disabled_mask & zone_bit(i)
                               ? TOUCH_FAULT_OK : TOUCH_FAULT_TIMEOUT;
  cal_failed(t);
}
static void refresh_sources(Touch *t, const Config *c) {
  t->base_sources &= ~t->isolated_phys_mask;
  t->confirmed_sources &= ~t->isolated_phys_mask;
  t->pending_sources = t->mode == TOUCH_ITO && t->base_sources
      ? ALL_ZONES & ~(t->base_sources | t->disabled_sources | t->isolated_phys_mask)
      : 0;
  t->have_base = (t->base_sources & ~t->disabled_sources) != 0;
  clear_cal_faults(t);
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (!(t->isolated_phys_mask & zone_bit(p)))
      continue;
    t->base_q8[p] = t->confirmed_base[p] = 0;
    t->baseline[p] = t->original[p] = 0;
    t->cal_fault_code[i] = t->isolated_fault[p];
    t->cal_fault_mask |= zone_bit(i);
  }
}
void touch_apply_config(Touch *t, const Config *c, uint32_t now) {
  touch_release(t);
  t->config = c;
  t->disabled_mask = t->disabled_sources = 0;
  for (unsigned i = 0; i < CHANNELS; i++)
    if (zone_disabled(t, c, i)) {
      t->disabled_mask |= zone_bit(i);
      t->disabled_sources |= zone_bit(c->map[i]);
    }
  refresh_sources(t, c);
  t->recovery_history.count = 0;
  if (t->calibrating)
    restart_window(t, now);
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
  t->calibrated = t->have_confirmed = t->cal_succeeded = false;
  t->cal_rebuild = t->cal_interrupted = false;
  t->confirmed_sources = 0;
  t->stream_seen = t->stream_lost = false;
  t->slow_intervals = 0;
  t->stream_frames = t->frames;
  memset(t->baseline, 0, sizeof t->baseline);
  touch_apply_config(t, c, now);
  // Reuse validated RAM across mode changes. Never reseed from Flash or
  // turn a mode change into an implicit retry of a failed calibration.
  if (t->calibrating) {
    t->cal_retry = true;
  } else if (!t->cal_blocked && mode == TOUCH_ITO && !t->base_sources) {
    touch_start_calibration(t, now);
    t->cal_retry = true;
  }
  return true;
}
void touch_start_calibration(Touch *t, uint32_t now) {
  touch_release(t);
  t->have_confirmed = t->cal_succeeded = t->cal_retry = false;
  t->cal_rebuild = t->cal_interrupted = false;
  t->confirmed_sources = 0;
  t->recovery_history.count = 0;
  t->cal_boot_ms = now;
  t->calibrating = true;
  clear_cal_faults(t);
  restart_window(t, now);
}
bool touch_reference_for_save(const Touch *t, const Config *c,
                              TouchSettings *next) {
  if (t->cal_blocked || t->calibrating || !t->have_confirmed ||
      (t->cal_rebuild && (!t->stream_seen || t->stream_lost ||
                          t->gap_broken || !touch_idle(t))))
    return false;
  TouchSettings candidate = *next;
  bool updated = false;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    if (zone_disabled(t, c, i) || (t->isolated_phys_mask & zone_bit(p)))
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
  if ((!t->calibrating && t->mode != TOUCH_ITO) || !t->stream_seen ||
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
static void estimate_channel(Touch *t, uint32_t now);
void touch_poll(Touch *t, uint32_t now) {
  if (t->calibrating && (int32_t)(now - t->cal_boot_ms) >= CAL_BOOT_LIMIT_MS)
    cal_timeout(t);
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
      if (t->calibrating)
        restart_window(t, now);
      t->recovery_history.count = 0;
      t->cal_n = 0;
      memset(t->below, 0, sizeof t->below);
    }
    if (gap > 100 && !t->gap_100ms_seen) {
      t->gap_100ms_seen = true;
      t->gap_100ms_count++;
      t->stream_lost = true;
      memset(t->active, 0, sizeof t->active);

    }
  }
  // Bound work per main-loop pass so USB, UART and key scanning stay live.
  if (t->calibrating && boot.estimating)
    estimate_channel(t, now);
}
void touch_stream_reset(Touch *t, uint32_t now) {
  touch_poll(t, now);
  touch_release(t);
  if (t->calibrating)
    restart_window(t, now);
  t->stream_seen = false;
  t->stream_lost = true;
  t->slow_intervals = 0;
  t->stream_frames = t->frames;
  t->recovery_history.count = 0;
  if (t->mode != TOUCH_ITO)
    t->calibrated = false;
  t->last_frame_ms = now - 101;
}
static uint16_t median3(uint16_t a, uint16_t b, uint16_t c) {
  if (a > b) {
    uint16_t tmp = b;
    b = a;
    a = tmp;
  }
  return c < a ? a : c < b ? c : b;
}
// In-place radix selection. At most 16 partitions even on adversarial data,
// with no recursion and no sample-sized stack copy.
static uint16_t median(uint16_t *v, unsigned n) {
  unsigned lo = 0, hi = n, k = n / 2;
  for (unsigned bit = 0x8000; bit && hi - lo > 1; bit >>= 1) {
    unsigned split = lo;
    for (unsigned j = lo; j < hi; ++j) {
      if (v[j] & bit)
        continue;
      uint16_t tmp = v[split];
      v[split++] = v[j];
      v[j] = tmp;
    }
    if (k < split)
      hi = split;
    else
      lo = split;
  }
  return v[k];
}
static void estimate_channel(Touch *t, uint32_t now) {
  const Config *c = t->config;
  unsigned i = boot.next_zone++, p = c->map[i];
  if (!zone_disabled(t, c, i)) {
    uint16_t *v = boot.raw[p];
    unsigned n = t->cal_n - 2;
    for (unsigned j = 0; j < n; ++j)
      v[j] = median3(v[j], v[j + 1], v[j + 2]);
    uint16_t base = boot.candidate[p] = median(v, n);
    for (unsigned j = 0; j < n; ++j)
      v[j] = v[j] > base ? v[j] - base : base - v[j];
    boot.mad[p] = median(v, n);
    uint32_t on = c->threshold[i];
    if (!raw_valid(base))
      boot.fault[p] = TOUCH_FAULT_BAD_VALUE;
    else if ((uint32_t)base + on >= UINT16_MAX || boot.mad[p] > on / 4)
      boot.fault[p] = TOUCH_FAULT_RANGE;
    if (have_ref(t) && reference_valid(t->settings->ref_base[p])) {
      int32_t d = (int32_t)base * TOUCH_Q8 - t->settings->ref_base[p];
      if ((uint32_t)(d < 0 ? -d : d) > on * TOUCH_Q8 / 2)
        t->ref_deviation_mask |= zone_bit(p);
    }
  }
  if (boot.next_zone == CHANNELS) {
    boot.estimating = false;
    t->stage = CAL_VERIFY;
    t->cal_n = 0;
    t->cal_window_ms = now;
  }
}
// The first active frame fails verification, so release hysteresis and
// baseline following must never run against a calibration candidate.
static bool ito_pressed(int32_t delta_q8, int32_t on_q8) {
  return delta_q8 > on_q8;
}
static void verify_sample(Touch *t, const Config *c, unsigned i, bool last) {
  CalWindow *w = &boot.verify;
  unsigned p = c->map[i], n = t->cal_n;
  uint16_t raw = t->raw[p];
  if (!n) {
    w->lo[p] = w->hi[p] = raw;
    w->first[p] = w->last[p] = 0;
  }
  if (raw < w->lo[p]) w->lo[p] = raw;
  if (raw > w->hi[p]) w->hi[p] = raw;
  unsigned slot = n % TOUCH_CAL_FRAMES;
  if (n < TOUCH_CAL_FRAMES)
    w->first[p] += raw;
  else
    w->last[p] -= w->tail[slot][p];
  w->last[p] += raw;
  w->tail[slot][p] = raw;

  uint32_t on = c->threshold[i];
  int32_t delta = (int32_t)raw - boot.candidate[p];
  if (!raw_valid(raw))
    boot.fault[p] = TOUCH_FAULT_BAD_VALUE;
  else if (boot.fault[p] != TOUCH_FAULT_BAD_VALUE) {
    if (ito_pressed(delta * TOUCH_Q8, (int32_t)on * TOUCH_Q8) ||
        (uint32_t)(w->hi[p] - w->lo[p]) > on / 2)
      boot.fault[p] = TOUCH_FAULT_RANGE;
    else if (!boot.fault[p] && last) {
      int32_t drift = (int32_t)w->last[p] - (int32_t)w->first[p];
      int32_t offset = (int32_t)w->last[p] -
                       (int32_t)boot.candidate[p] * TOUCH_CAL_FRAMES;
      if ((uint32_t)(drift < 0 ? -drift : drift) > on * TOUCH_CAL_FRAMES / 4 ||
          (uint32_t)(offset < 0 ? -offset : offset) > on * TOUCH_CAL_FRAMES / 2)
        boot.fault[p] = TOUCH_FAULT_DRIFT;
    }
  }
}
static void finish_calibration(Touch *t, const Config *c, uint32_t now) {
  uint64_t good = 0, bad = 0;
  unsigned enabled = 0, failed = 0;
  clear_cal_faults(t);
  for (unsigned i = 0; i < CHANNELS; ++i) {
    if (zone_disabled(t, c, i))
      continue;
    unsigned p = c->map[i];
    uint64_t bit = zone_bit(p);
    ++enabled;
    if (boot.fault[p] || (t->cal_retry && (t->isolated_phys_mask & bit))) {
      bad |= bit;
      ++failed;
      t->cal_fault_mask |= zone_bit(i);
      t->cal_fault_code[i] = boot.fault[p] ? boot.fault[p] : t->isolated_fault[p];
    } else {
      good |= bit;
    }
  }
  // A majority of suspect sources cannot establish independent local faults.
  if (!good || failed * 2 >= enabled) {
    cal_failed(t);
    return;
  }
  // Disabled sources have not been tested. Keep any previous latch on them.
  t->isolated_phys_mask = (t->isolated_phys_mask & ~good) | bad;
  for (unsigned p = 0; p < CHANNELS; ++p) {
    if (boot.fault[p])
      t->isolated_fault[p] = boot.fault[p];
    if (!(good & zone_bit(p)))
      continue;
    t->isolated_fault[p] = 0;
    int32_t base = (int32_t)boot.candidate[p] * TOUCH_Q8;
    t->base_q8[p] = base;
    t->baseline[p] = t->original[p] = boot.candidate[p];
    if (!t->cal_retry)
      t->confirmed_base[p] = base;
  }
  t->base_sources = good;
  // A partial result is playable, but cannot authorize a Flash save.
  t->have_confirmed = !t->cal_retry && !bad;
  t->confirmed_sources = t->have_confirmed ? good : 0;
  refresh_sources(t, c);
  touch_release(t);
  t->calibrated = t->mode != TOUCH_ITO;
  t->calibrating = t->cal_retry = t->cal_blocked = false;
  t->cal_idle_lights = t->cal_lights_ready = false;
  t->stage = t->isolated_phys_mask ? CAL_PARTIAL : CAL_PASS;
  t->cal_succeeded = t->stage == CAL_PASS;
  t->cal_success_ms = now;
}
void touch_idle_lights_started(Touch *t, uint32_t now) {
  if (t->cal_idle_lights && !t->cal_lights_ready) {
    t->cal_lights_ready = true;
    t->cal_window_ms = now;
  }
}
static void calibrate_frame(Touch *t, const Config *c, uint32_t now) {
  if ((int32_t)(now - t->cal_start_ms) < 0 || boot.estimating)
    return;
  if (t->stage == CAL_WARMUP) {
    if (!t->cal_n)
      t->cal_window_ms = now;
    ++t->cal_n;
    if (now - t->cal_window_ms < CAL_WARMUP_MS)
      return;
    t->stage = CAL_ESTIMATE;
    t->cal_window_ms = now;
    t->cal_n = 0;
  }
  if (t->stage == CAL_ESTIMATE) {
    if (t->cal_n < BOOT_CAL_CAPACITY) {
      for (unsigned p = 0; p < CHANNELS; ++p)
        boot.raw[p][t->cal_n] = t->raw[p];
      ++t->cal_n;
    }
    if (t->cal_n == BOOT_CAL_CAPACITY ||
        (now - t->cal_window_ms >= CAL_ESTIMATE_MS && t->cal_n >= CAL_MIN_FRAMES)) {
      boot.estimating = true;
      boot.next_zone = 0;
    }
    return;
  }
  if ((t->cal_idle_lights && !t->cal_lights_ready) ||
      (int32_t)(now - t->cal_window_ms) < 0)
    return;
  if (!t->cal_n)
    t->cal_window_ms = now;
  bool last = now - t->cal_window_ms >= CAL_VERIFY_MS && t->cal_n >= 2 * TOUCH_CAL_FRAMES;
  for (unsigned i = 0; i < CHANNELS; ++i)
    if (!zone_disabled(t, c, i))
      verify_sample(t, c, i, last);
  ++t->cal_n;
  if (!last)
    return;
  if (!t->cal_idle_lights) {
    t->cal_idle_lights = true;
    t->cal_n = 0;
  } else {
    finish_calibration(t, c, now);
  }
}
static void recover_references(Touch *t, const Config *c) {
  TouchHistory *h = &t->recovery_history;
  history_push(h, t->raw);
  if (h->count < TOUCH_CAL_FRAMES)
    return;
  for (unsigned i = 0; i < CHANNELS; i++) {
    unsigned p = c->map[i];
    uint64_t bit = zone_bit(p);
    if (!(t->pending_sources & bit) || (t->isolated_phys_mask & bit) || zone_disabled(t, c, i))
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
    if (sum + (uint32_t)c->threshold[i] * TOUCH_CAL_FRAMES >= UINT16_MAX * TOUCH_CAL_FRAMES)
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
    if (zone_disabled(t, c, i) || (t->isolated_phys_mask & zone_bit(p)) ||
        !(t->base_sources & zone_bit(p)) ||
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
    if (ito_pressed(d, on)) {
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
  return !t->cal_blocked && !t->calibrating &&
         (t->mode == TOUCH_ITO ? t->have_base : t->calibrated);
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
              flags & ~(MGMT_TOUCH_VIEW_CONFIRMED | MGMT_TOUCH_VIEW_FAULTS | MGMT_TOUCH_VIEW_BOOT)))
    return 0;
  touch_telemetry_view(t, out, edge_ms, edge_mask, buttons,
                       flags & MGMT_TOUCH_VIEW_CONFIRMED);
  bool extended = flags & (MGMT_TOUCH_VIEW_FAULTS | MGMT_TOUCH_VIEW_BOOT);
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
  if (flags & MGMT_TOUCH_VIEW_BOOT) {
    uint8_t *extra = out + TOUCH_TELEMETRY_EXT_SIZE;
    extra[0] = t->stream_lost && !t->calibrating ? CAL_FAILED : t->stage;
    for (unsigned j = 0; j < 5; ++j)
      extra[1 + j] = (uint8_t)((t->isolated_phys_mask & ALL_ZONES) >> (8 * j));
    return TOUCH_TELEMETRY_BOOT_SIZE;
  }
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
    if (t->isolated_phys_mask & zone_bit(c->map[i])) {
      t->active[i] = 0;
      continue;
    }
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
  t->config = c;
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
  if (collecting) {
    if (t->calibrating)
      calibrate_frame(t, c, now);
    return;
  }
  if (t->cal_blocked)
    return;
  if (t->pending_sources & ~(t->disabled_sources | t->isolated_phys_mask))
    recover_references(t, c);
  if (t->mode == TOUCH_ITO && t->have_base)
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
    if (t->active[i] && touch_output_allowed(t, i))
      out[i / 5] |= 1u << (i % 5);
}
static uint8_t allowed_a(const Touch *t, uint8_t mask) {
  for (unsigned i = 0; i < 8; ++i)
    if (!touch_output_allowed(t, i))
      mask &= ~(1u << i);
  return mask;
}
void touch_pack5_with_a(const Touch *t, uint8_t a_mask, uint8_t out[7]) {
  touch_pack5(t, out);
  a_mask = allowed_a(t, a_mask);
  out[0] = a_mask & 0x1f;
  out[1] = (out[1] & ~0x07u) | (a_mask >> 5);
}
uint8_t touch_a_mask(const Touch *t) {
  uint8_t mask = 0;
  for (unsigned i = 0; i < 8; i++)
    if (t->active[i] && touch_output_allowed(t, i))
      mask |= 1u << i;
  return mask;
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
  return allowed_a(t, d->samples[(d->pos - delay_ms) & (INPUT_DELAY_SLOTS - 1)]);
}
