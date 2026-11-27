#include "core.h"
#include "board_pins.h"
#include <math.h>
#include <string.h>
static uint16_t rd16(const uint8_t *p) {
  return (uint16_t)p[0] | (uint16_t)p[1] << 8;
}
static void wr16(uint8_t *p, uint16_t v) {
  p[0] = v;
  p[1] = v >> 8;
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
  uint64_t seen = 0;
  for (int i = 0; i < 34; i++) {
    if (p[68 + i] >= 34 || (seen & (1ull << p[68 + i])))
      return false;
    seen |= 1ull << p[68 + i];
  }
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
void touch_release(Touch *t) {
  memset(t->active, 0, 34);
  memset(t->held_frames, 0, sizeof t->held_frames);
  memset(t->peak, 0, sizeof t->peak);
  memset(t->dynamic_threshold, 0, sizeof t->dynamic_threshold);
  memset(t->state, 0, sizeof t->state);
  memset(t->cooldown, 0, sizeof t->cooldown);
  memset(t->release_count, 0, sizeof t->release_count);
  memset(t->recovery, 0, sizeof t->recovery);
  t->processed_frames = t->frames;
}
void touch_calibrate(Touch *t) {
  memcpy(t->baseline, t->raw, sizeof t->raw);
  memcpy(t->original, t->raw, sizeof t->raw);
  touch_release(t);
  t->calibrated = true;
}
static uint16_t peak_follow(uint16_t previous, uint16_t target) {
  if (previous < target)
    return previous + ((uint32_t)target - previous + 1) / 2;
  return previous - ((uint32_t)previous - target + 3) / 4;
}
static void dynamic_baseline(Touch *t, unsigned d, unsigned source,
                             uint16_t value) {
  uint32_t baseline = t->baseline[source];
  if (baseline >= value) {
    baseline = (4 * baseline + value) / 5;
  } else if (t->recovery[d]) {
    t->recovery[d]--;
    return;
  } else if (value <= baseline + 128) {
    baseline = (49 * baseline + value) / 50;
  } else {
    return;
  }
  t->baseline[source] = baseline > 60000 ? 60000 : baseline;
}
static void dynamic_touch(Touch *t, const Config *c, unsigned logical,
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
    if (t->cooldown[d]) {
      t->cooldown[d]--;
    } else if ((int32_t)value - baseline > threshold) {
      uint16_t level = (uint32_t)(value - baseline) * 7 / 8;
      t->peak[d] = level > half ? level : half;
      t->dynamic_threshold[d] = t->peak[d];
      t->held_frames[d] = 1;
      t->release_count[d] = t->cooldown[d] = 0;
      t->state[d] = t->active[logical] = 1;
      t->recovery[d] = 8;
      return;
    }
    t->release_count[d] = 0;
    t->held_frames[d] = 0;
    t->active[logical] = 0;
    t->dynamic_threshold[d] = t->peak[d] > half ? t->peak[d] : half;
    dynamic_baseline(t, d, source, value);
    t->original[source] = t->baseline[source];
    return;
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
      return;
    }
  } else {
    t->release_count[d] = t->cooldown[d] = 0;
    t->state[d] = 1;
  }
  t->active[logical] = 1;
  if (t->held_frames[d] < 10000)
    t->held_frames[d]++;
}
void touch_tick(Touch *t, const Config *c, uint32_t now) {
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
  for (int i = 0; i < 34; i++) {
    if (i < 8 || (i >= 18 && i < 26)) {
      dynamic_touch(t, c, i, i < 8 ? i : i - 10);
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
  if (n > MGMT_MAX)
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
