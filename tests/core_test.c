#include "core.h"
#ifdef NDEBUG
#undef NDEBUG
#endif
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { RAW_BASE = 10000, Q8 = 256 };
static void fill_raw(Touch *t) {
  for (unsigned p = 0; p < CHANNELS; p++)
    t->raw[p] = RAW_BASE;
}

static void next_frame(Touch *t, const Config *c, uint32_t now) {
  t->last_frame_ms = now;
  t->frames++;
  touch_tick(t, c, now);
}

static void test_enhanced(void) {
  Config c;
  Touch t = {0};
  const TouchSettings settings = {.mode = TOUCH_ENHANCED};
  config_defaults(&c);
  c.map[0] = 17;
  c.map[17] = 0;
  c.map[18] = 33;
  c.map[33] = 18;
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  next_frame(&t, &c, 1);
  t.raw[17] = 14000;
  next_frame(&t, &c, 2);
  assert(t.active[0]);
  t.raw[17] = RAW_BASE;
  next_frame(&t, &c, 3);
  next_frame(&t, &c, 4);
  assert(!t.active[0] && t.cooldown[0] == 2);
  t.raw[17] = 13000;
  next_frame(&t, &c, 5);
  assert(!t.active[0] && t.cooldown[0] == 1);
  next_frame(&t, &c, 6);
  assert(!t.active[0] && t.cooldown[0] == 0x80);
  next_frame(&t, &c, 7);
  assert(!t.active[0] && t.valley[0] == 3000);
  t.raw[17] = 12500;
  next_frame(&t, &c, 8);
  assert(!t.active[0] && t.valley[0] == 2500);
  t.raw[17] = 13000;
  next_frame(&t, &c, 9);
  assert(!t.active[0]); // Valley + T/4 is still locked.
  t.raw[17]++;
  next_frame(&t, &c, 10);
  assert(t.active[0] && !t.cooldown[0]);

  assert(touch_configure(&t, &c, &settings, 11));
  fill_raw(&t);
  next_frame(&t, &c, 12);
  t.raw[17] = 10300;
  t.raw[33] = 10400;
  t.raw[8] = 13000; // A later zone in the frame vetoes A/D slow follow.
  next_frame(&t, &c, 13);
  assert(t.active[8] && t.baseline[17] == RAW_BASE && t.baseline[33] == RAW_BASE);
  t.raw[8] = RAW_BASE;
  next_frame(&t, &c, 14);
  assert(!t.active[8] && t.baseline[17] == RAW_BASE + 1 &&
         t.baseline[33] == RAW_BASE + 1);
  touch_tick(&t, &c, 15);
  assert(t.baseline[17] == RAW_BASE + 1 && t.baseline[33] == RAW_BASE + 1);
  next_frame(&t, &c, 16);
  assert(t.baseline[17] == RAW_BASE + 2 && t.baseline[33] == RAW_BASE + 2);
}

static void test_ito_calibration_and_follow(void) {
  Config c;
  Touch t = {0};
  const TouchSettings settings = {.mode = TOUCH_ITO};
  config_defaults(&c);
  c.map[0] = 33;
  c.map[33] = 0;
  c.map[1] = 32;
  c.map[32] = 1;
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  t.raw[0] = 16000;
  next_frame(&t, &c, 1);
  assert(!touch_has_base(&t) && !t.active[33] && !t.calibrating);
  fill_raw(&t);
  touch_start_calibration(&t, 2);
  next_frame(&t, &c, 3);
  for (uint32_t now = 4; now <= 17; now++)
    next_frame(&t, &c, now);
  touch_tick(&t, &c, 18);
  assert(t.cal_n == 15 && t.calibrating && !touch_has_base(&t));
  t.raw[0] += 1001;
  t.raw[1] -= 1001;
  t.raw[33] += 1001;
  next_frame(&t, &c, 19);
  assert(!t.calibrating && !touch_has_base(&t) && !t.have_confirmed && t.cal_blocked);
  assert(t.cal_fault_mask == (UINT64_C(1) | (UINT64_C(3) << 32)));
  uint8_t telemetry[TOUCH_TELEMETRY_SIZE];
  touch_telemetry(&t, telemetry, 0, 0, 0);
  assert(telemetry[4] == 1 && telemetry[8] == 3 && telemetry[9] == 0);

  fill_raw(&t);
  touch_start_calibration(&t, 20);
  for (uint32_t now = 21; now <= 35; now++)
    next_frame(&t, &c, now);
  assert(!touch_has_base(&t));
  t.raw[0]++;
  t.raw[1]--;
  t.raw[33] += 1000; // Exactly T/2 is a valid 16-frame range.
  next_frame(&t, &c, 36);
  const int32_t base = RAW_BASE * Q8;
  assert(touch_has_base(&t) && t.have_confirmed && t.cal_succeeded && !t.calibrating);
  assert(!t.cal_fault_mask && !t.cal_blocked);
  assert(t.base_q8[0] == base + 16 && t.base_q8[1] == base - 16 &&
         t.base_q8[33] == base + 16000);
  assert(!memcmp(t.base_q8, t.confirmed_base, sizeof t.base_q8));

  fill_raw(&t);
  for (uint32_t now = 37; now <= 52; now++) {
    next_frame(&t, &c, now);
    assert(t.base_q8[0] == base + (int32_t)(52 - now));
    assert(t.base_q8[1] == base - (int32_t)(52 - now));
  }
  next_frame(&t, &c, 53);
  assert(t.base_q8[0] == base && t.base_q8[1] == base);
  t.raw[0] += 64;
  t.raw[1] -= 64;
  next_frame(&t, &c, 54);
  assert(t.base_q8[0] == base + 16 && t.base_q8[1] == base - 16);
  next_frame(&t, &c, 55);
  assert(t.base_q8[0] == base + 32 && t.base_q8[1] == base - 32);
  assert(!t.active[33] && !t.active[32]);
  touch_telemetry_view(&t, telemetry, 0, 0, 0, true);
  assert(telemetry[3] & 8);
  assert(telemetry[20] == 16); // Frozen result, even after idle tracking moves.
  touch_telemetry(&t, telemetry, 0, 0, 0);
  assert(telemetry[20] == 32);
}

static void test_ito_hold_and_gaps(void) {
  Config c;
  Touch t = {0};
  const TouchSettings settings = {.mode = TOUCH_ITO};
  config_defaults(&c);
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  touch_start_calibration(&t, 0);
  for (uint32_t now = 1; now <= 16; now++)
    next_frame(&t, &c, now);
  assert(touch_has_base(&t));
  t.raw[0] = 12000;
  next_frame(&t, &c, 17);
  assert(!t.active[0]); // Equal to T does not press.
  const int32_t base = t.base_q8[0];
  t.raw[0] = t.raw[2] = 12500;
  next_frame(&t, &c, 18);
  assert(t.active[0] && t.base_q8[0] == base); // Presses on the first frame.
  for (uint32_t frame = 1; frame <= 5000; frame++) {
    t.raw[0] = (uint16_t)(12500 - 1199 * frame / 5000);
    next_frame(&t, &c, 18 + frame * 3);
    assert(t.active[0] && !t.below[0] && t.base_q8[0] == base);
  }
  t.raw[0] = t.raw[2] = 11299;
  next_frame(&t, &c, 15021);
  assert(t.active[0] && t.below[0] == 1 && t.active[2] && t.below[2] == 1);
  t.raw[2] = 11300; // Exactly 0.65 T resets the release streak.
  next_frame(&t, &c, 15024);
  assert(!t.active[0] && t.base_q8[0] == base && t.active[2] && !t.below[2]);
  t.raw[0] = 12500;
  t.raw[2] = 11299;
  next_frame(&t, &c, 15027);
  assert(t.active[0] && t.active[2] && t.below[2] == 1); // Immediate re-press.

  touch_poll(&t, 15035);
  assert(t.active[2] && t.below[2] == 1 && !t.gap_8ms_count);
  touch_poll(&t, 15036);
  assert(t.active[2] && !t.below[2] && t.gap_8ms_count == 1);
  next_frame(&t, &c, 15037);
  assert(t.active[2] && t.below[2] == 1);
  t.raw[2] = 11300;
  next_frame(&t, &c, 15038);
  assert(t.active[2] && !t.below[2]);
  touch_poll(&t, 15138);
  assert(t.active[0] && t.active[2] && t.gap_8ms_count == 2 && !t.gap_100ms_count);
  touch_poll(&t, 15139);
  assert(!t.active[0] && !t.active[2] && t.gap_100ms_count == 1);
  touch_poll(&t, 15140);
  assert(t.gap_8ms_count == 2 && t.gap_100ms_count == 1 &&
         touch_has_base(&t) && t.base_q8[0] == base);

  fill_raw(&t);
  touch_start_calibration(&t, 15141);
  next_frame(&t, &c, 15142);
  touch_poll(&t, 15243);
  assert(!t.calibrating && !t.have_confirmed && !touch_has_base(&t));
  assert(t.gap_100ms_count == 2 && t.cal_fault_mask == ((UINT64_C(1) << CHANNELS) - 1));
}

static TouchSettings stored_reference(void) {
  TouchSettings settings = {.mode = TOUCH_ITO, .have_ref = true};
  for (unsigned p = 0; p < CHANNELS; p++)
    settings.ref_base[p] = RAW_BASE * Q8;
  return settings;
}

static void test_ito_reference_save(void) {
  Config c;
  const TouchSettings settings = stored_reference();
  uint8_t before[TOUCH_RECORD_SIZE], after[TOUCH_RECORD_SIZE];
  config_defaults(&c);
  touch_record_encode(&settings, before);
  const uint16_t bad_samples[] = {0, UINT16_MAX};
  for (size_t i = 0; i < sizeof bad_samples / sizeof *bad_samples; i++) {
    Touch t = {0};
    assert(touch_configure(&t, &c, &settings, 0));
    fill_raw(&t);
    t.raw[0] += 100;
    touch_start_calibration(&t, 0);
    for (uint32_t frame = 1; frame <= TOUCH_CAL_FRAMES; frame++) {
      t.raw[33] = frame == 8 ? bad_samples[i] : RAW_BASE;
      next_frame(&t, &c, frame * 3);
    }
    assert(!t.calibrating && !t.have_confirmed && touch_has_base(&t));
    assert(t.cal_fault_mask == (UINT64_C(1) << 33));
    assert(t.cal_fault_code[33] == TOUCH_FAULT_BAD_VALUE);
    TouchSettings candidate = settings;
    assert(!touch_reference_for_save(&t, &c, &candidate)); // Command 28's Flash write gate.
    touch_record_encode(&candidate, after);
    assert(!memcmp(before, after, sizeof before));

    touch_start_calibration(&t, 48);
    for (uint32_t frame = 17; frame <= 32; frame++)
      next_frame(&t, &c, frame * 3);
    assert(touch_reference_for_save(&t, &c, &candidate));
    assert(candidate.have_ref && candidate.ref_base[0] == (RAW_BASE + 100) * Q8);
  }
}

static void test_ito_boot_isolates_bad_references(void) {
  Config c;
  Touch t = {0};
  TouchSettings old = stored_reference(), loaded, candidate;
  uint8_t record[TOUCH_RECORD_SIZE];
  const uint64_t bad_sources = (UINT64_C(1) << 32) | (UINT64_C(1) << 33);
  config_defaults(&c);
  c.map[0] = 33;
  c.map[33] = 0;
  old.ref_base[33] = 0;
  old.ref_base[32] = UINT16_MAX * Q8;
  touch_record_encode(&old, record);
  assert(touch_record_decode(&loaded, record));
  assert(loaded.ref_base[33] == 0 && loaded.ref_base[32] == UINT16_MAX * Q8);
  assert(touch_configure(&t, &c, &loaded, 0));
  assert(touch_has_base(&t) && t.cal_retry && t.pending_sources == bad_sources);
  assert(!(t.base_sources & bad_sources) && t.base_q8[32] == 0 && t.base_q8[33] == 0);
  fill_raw(&t);
  t.raw[32] = UINT16_MAX;
  t.raw[33] = 0;
  for (uint32_t frame = 1; frame <= TOUCH_CAL_FRAMES; frame++)
    next_frame(&t, &c, frame * 3);
  assert(t.cal_succeeded && !t.cal_retry && !t.have_confirmed && !t.cal_fault_mask);
  assert(t.pending_sources == bad_sources && !t.active[0] && !t.active[32]);

  t.raw[2] = t.raw[33] = 13000;
  next_frame(&t, &c, 51);
  assert(t.active[2] && !t.active[0] && !t.active[32]);
  t.raw[33] = RAW_BASE;
  for (uint32_t frame = 18; frame <= 32; frame++)
    next_frame(&t, &c, frame * 3);
  assert(t.pending_sources == bad_sources && !t.active[0]);
  next_frame(&t, &c, 99); // Sixteen consecutive valid, stable frames for source 33.
  assert(t.pending_sources == (UINT64_C(1) << 32));
  assert(t.base_q8[33] == RAW_BASE * Q8 && !t.active[0] && !t.active[32]);
  t.raw[33] = 13000;
  next_frame(&t, &c, 102);
  assert(t.active[0] && t.active[2] && !t.active[32]);
  candidate = loaded;
  assert(!touch_reference_for_save(&t, &c, &candidate));
}

static void test_ito_disabled_zone(void) {
  Config c, decoded;
  Touch t = {0};
  TouchSettings settings = stored_reference();
  uint8_t config_bytes[CONFIG_SIZE];
  config_defaults(&c);
  c.map[6] = 33;
  c.map[33] = 6;
  c.threshold[6] = UINT16_MAX;
  settings.ref_base[33] = 9000 * Q8;
  assert(touch_config_valid(&c) && !touch_config_migrate_ito(&c));
  config_encode(&c, config_bytes);
  assert(config_decode(&decoded, config_bytes, sizeof config_bytes));
  assert(decoded.threshold[6] == UINT16_MAX && decoded.map[6] == 33);
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  for (uint32_t frame = 1; frame <= TOUCH_CAL_FRAMES; frame++) {
    t.raw[33] = frame & 1 ? 0 : UINT16_MAX;
    next_frame(&t, &c, frame * 3);
  }
  assert(t.cal_succeeded && !t.cal_fault_mask && !t.active[6]);
  assert(t.disabled_mask == (UINT64_C(1) << 6) && t.disabled_sources == (UINT64_C(1) << 33));

  touch_start_calibration(&t, 48);
  t.raw[0] += 100;
  for (uint32_t frame = 17; frame <= 32; frame++) {
    t.raw[33] = frame & 1 ? 0 : UINT16_MAX;
    next_frame(&t, &c, frame * 3);
  }
  assert(t.have_confirmed && !t.cal_fault_mask && !t.active[6]);
  assert(!(t.confirmed_sources & (UINT64_C(1) << 33)));
  TouchSettings candidate = settings;
  assert(touch_reference_for_save(&t, &c, &candidate));
  assert(candidate.ref_base[33] == 9000 * Q8 && candidate.ref_base[0] == (RAW_BASE + 100) * Q8);

  c.threshold[6] = 2000;
  touch_apply_config(&t, &c, 96);
  t.raw[33] = 13000;
  next_frame(&t, &c, 99);
  assert(t.active[6]);
  c.threshold[6] = UINT16_MAX;
  touch_apply_config(&t, &c, 99);
  assert(!t.active[6]);
  next_frame(&t, &c, 102);
  assert(!t.active[6]);
}

static uint8_t zone_fault(const Touch *t, const Config *c, unsigned zone) {
  uint8_t out[TOUCH_TELEMETRY_EXT_SIZE];
  const uint8_t faults = MGMT_TOUCH_VIEW_FAULTS;
  assert(touch_telemetry_request(t, c, out, 0, 0, 0, &faults, 1) ==
         TOUCH_TELEMETRY_EXT_SIZE);
  return (out[TOUCH_TELEMETRY_SIZE + zone / 2] >> (4 * (zone % 2))) & 0x0f;
}

/* P1-01: a zone disabled during the first calibration has no baseline. When it
   is re-enabled (live, or across a restart with/without a stored reference) it
   must stay untriggerable and report not-ready until 16 fresh, stable idle
   frames rebuild its baseline. */
static void test_ito_reenabled_zone_recovers_baseline(void) {
  enum { ZONE = 5 };
  const uint64_t bit = UINT64_C(1) << ZONE;
  Config c;
  Touch t = {0};
  const TouchSettings blank = {.mode = TOUCH_ITO};
  config_defaults(&c);
  c.threshold[ZONE] = UINT16_MAX;
  assert(touch_configure(&t, &c, &blank, 0));
  fill_raw(&t);
  touch_start_calibration(&t, 0);
  for (uint32_t frame = 1; frame <= TOUCH_CAL_FRAMES; frame++)
    next_frame(&t, &c, frame * 3);
  assert(t.have_confirmed && !(t.base_sources & bit) && !t.pending_sources);
  TouchSettings saved = blank;
  assert(touch_reference_for_save(&t, &c, &saved));
  assert(saved.have_ref && saved.ref_base[ZONE] == 0 && saved.ref_base[0] == RAW_BASE * Q8);

  // Path 1: live re-enable joins the recovery queue and never triggers early.
  c.threshold[ZONE] = 2000;
  touch_apply_config(&t, &c, 48);
  assert(t.pending_sources == bit && touch_has_base(&t));
  assert(zone_fault(&t, &c, ZONE) == TOUCH_FAULT_BAD_VALUE);
  t.raw[ZONE] = 13000; // A touch while pending is neither a press nor a sample.
  next_frame(&t, &c, 51);
  assert(!t.active[ZONE] && t.pending_sources == bit);
  t.raw[ZONE] = RAW_BASE;
  uint32_t now = 51;
  for (unsigned frame = 1; frame < TOUCH_CAL_FRAMES; frame++) {
    next_frame(&t, &c, now += 3);
    assert(t.pending_sources == bit && !t.active[ZONE]);
  }
  next_frame(&t, &c, now += 3); // 16th consecutive qualified idle frame.
  assert(!t.pending_sources && (t.base_sources & bit));
  assert(t.base_q8[ZONE] == RAW_BASE * Q8 && zone_fault(&t, &c, ZONE) == TOUCH_FAULT_OK);
  t.raw[ZONE] = 13000;
  next_frame(&t, &c, now += 3);
  assert(t.active[ZONE]);

  // Path 2: restart with the old reference, which has no entry for the zone.
  Touch r = {0};
  assert(touch_configure(&r, &c, &saved, 0));
  assert(r.cal_retry && r.pending_sources == bit && !(r.base_sources & bit));
  assert(zone_fault(&r, &c, ZONE) == TOUCH_FAULT_BAD_VALUE);
  fill_raw(&r);
  r.raw[ZONE] = 13000;
  next_frame(&r, &c, 3);
  assert(!r.active[ZONE]);
  r.raw[ZONE] = RAW_BASE;
  for (uint32_t frame = 2; frame <= TOUCH_CAL_FRAMES; frame++)
    next_frame(&r, &c, frame * 3);
  assert(r.cal_succeeded && !r.cal_retry && !r.cal_fault_mask);
  assert(r.pending_sources == bit && !r.active[ZONE]);
  next_frame(&r, &c, 51);
  assert(!r.pending_sources && r.base_q8[ZONE] == RAW_BASE * Q8);
  r.raw[ZONE] = 13000;
  next_frame(&r, &c, 54);
  assert(r.active[ZONE]);

  // Path 3: restart without any reference needs an explicit calibration; no
  // zone (re-enabled or not) silently self-calibrates or triggers.
  Touch n = {0};
  assert(touch_configure(&n, &c, &blank, 0));
  fill_raw(&n);
  for (uint32_t frame = 1; frame <= 2 * TOUCH_CAL_FRAMES; frame++)
    next_frame(&n, &c, frame * 3);
  assert(!touch_has_base(&n) && !n.pending_sources && !n.base_sources);
  n.raw[ZONE] = 13000;
  next_frame(&n, &c, 99);
  assert(!n.active[ZONE]);
  n.raw[ZONE] = RAW_BASE;
  touch_start_calibration(&n, 99);
  for (uint32_t frame = 1; frame <= TOUCH_CAL_FRAMES; frame++)
    next_frame(&n, &c, 99 + frame * 3);
  assert(touch_has_base(&n) && (n.base_sources & bit) && !n.pending_sources);
  n.raw[ZONE] = 13000;
  next_frame(&n, &c, 99 + 17 * 3);
  assert(n.active[ZONE]);
}

static void test_ito_fault_priorities(void) {
  Config c;
  Touch t = {0};
  const TouchSettings settings = stored_reference();
  uint8_t out[TOUCH_TELEMETRY_EXT_SIZE];
  const uint8_t faults = MGMT_TOUCH_VIEW_FAULTS;
  config_defaults(&c);
  c.threshold[33] = UINT16_MAX;
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  t.raw[0] = 15000;
  t.raw[1] = t.raw[2] = 12000;
  t.raw[32] = t.raw[33] = UINT16_MAX;
  for (uint32_t frame = 1; frame < TOUCH_CAL_FRAMES; frame++)
    next_frame(&t, &c, frame * 3);
  t.raw[0] = 0; // Bad value and both range and drift violations.
  t.raw[1] = 14000; // Range and drift violations.
  next_frame(&t, &c, 48);
  t.raw[0] = RAW_BASE;
  t.raw[3] = 0;
  next_frame(&t, &c, 51);
  assert(touch_telemetry_request(&t, &c, out, 0, 0, 0, &faults, 1) == TOUCH_TELEMETRY_SIZE + 17);
  const uint8_t expected_codes[17] = {0x32, 0x24, [16] = 0x02};
  assert(!memcmp(out + TOUCH_TELEMETRY_SIZE, expected_codes, sizeof expected_codes));
  assert(out[4] == 0x0f && out[8] == 0x01);
  memset(out + TOUCH_TELEMETRY_SIZE, 0xff, sizeof expected_codes);
  assert(touch_telemetry_request(&t, &c, out, 0, 0, 0, NULL, 0) == TOUCH_TELEMETRY_SIZE);
  assert(out[4] == 0x0f && out[8] == 0x01 && out[TOUCH_TELEMETRY_SIZE] == 0xff);

  touch_poll(&t, 152);
  assert(touch_telemetry_request(&t, &c, out, 0, 0, 0, &faults, 1) == TOUCH_TELEMETRY_EXT_SIZE);
  for (unsigned i = 0; i < 16; i++)
    assert(out[TOUCH_TELEMETRY_SIZE + i] == 0x11);
  assert(out[TOUCH_TELEMETRY_SIZE + 16] == 0x01); // Zone 33 remains OK even offline.
  const uint8_t unknown_flag = 4;
  assert(!touch_telemetry_request(&t, &c, out, 0, 0, 0, &unknown_flag, 1));
}

static void test_ito_a_delay(void) {
  Config c;
  Touch t = {0};
  TouchDelay delay = {0};
  uint8_t packed[7];
  const TouchSettings settings = {.mode = TOUCH_ITO};
  config_defaults(&c);
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  touch_start_calibration(&t, 0);
  for (uint32_t now = 1; now <= TOUCH_CAL_FRAMES; now++)
    next_frame(&t, &c, now);

  t.raw[0] = t.raw[6] = t.raw[8] = 13000;
  next_frame(&t, &c, 17);
  touch_delay_tick(&delay, touch_a_mask(&t), 1);
  assert(touch_delay_output(&delay, &t, 0) == 0x41);
  touch_pack5_with_a(&t, touch_delay_output(&delay, &t, 4), packed);
  assert(packed[0] == 0 && packed[1] == 8); // B1 is immediate.
  touch_delay_tick(&delay, touch_a_mask(&t), 3);
  assert(touch_delay_output(&delay, &t, 4) == 0);
  touch_delay_tick(&delay, touch_a_mask(&t), 1);
  touch_pack5_with_a(&t, touch_delay_output(&delay, &t, 4), packed);
  assert(packed[0] == 1 && packed[1] == 10);

  fill_raw(&t);
  next_frame(&t, &c, 22);
  touch_delay_tick(&delay, touch_a_mask(&t), 1);
  next_frame(&t, &c, 23);
  touch_delay_tick(&delay, touch_a_mask(&t), 1);
  touch_pack5_with_a(&t, touch_delay_output(&delay, &t, 4), packed);
  assert(touch_delay_output(&delay, &t, 0) == 0 && packed[0] == 1 && packed[1] == 2);
  touch_delay_tick(&delay, 0, 3);
  assert(touch_delay_output(&delay, &t, 4) == 0x41);
  touch_delay_tick(&delay, 0, 1);
  assert(touch_delay_output(&delay, &t, 4) == 0);

  t.raw[6] = 13000;
  next_frame(&t, &c, 28);
  touch_delay_tick(&delay, touch_a_mask(&t), 1);
  touch_delay_tick(&delay, touch_a_mask(&t), 4);
  assert(touch_delay_output(&delay, &t, 4) == 0x40);
  touch_delay_reset(&delay);
  assert(touch_delay_output(&delay, &t, 4) == 0 && touch_delay_output(&delay, &t, 0) == 0x40);
}

static uint16_t read_le16(const uint8_t *p) {
  return (uint16_t)p[0] | (uint16_t)p[1] << 8;
}

static void test_ito_300hz_window(void) {
  Config c;
  Touch t = {0};
  TouchWindow window = {0};
  const TouchSettings settings = stored_reference();
  uint8_t out[TOUCH_WINDOW_SIZE];
  const size_t driven_peak = 7 + 2 * 33, driven_range = driven_peak + 2 * CHANNELS;
  const size_t disabled_peak = 7 + 2 * 32, disabled_range = disabled_peak + 2 * CHANNELS;
  const uint16_t peaks[] = {0, 2500, 3300, 1300};
  const uint16_t ranges[] = {0, 0, 4500, 3300};
  config_defaults(&c);
  c.map[0] = 32;
  c.map[32] = 0;
  c.threshold[0] = UINT16_MAX;
  assert(touch_configure(&t, &c, &settings, 0));
  fill_raw(&t);
  for (unsigned frame = 0; frame < 24; frame++) {
    t.raw[32] = frame & 1 ? 60000 : RAW_BASE;
    t.raw[33] = frame == 1 ? 8800 : frame == 8 ? 12500 :
                frame == 13 ? 13300 : frame == 19 ? 11300 : RAW_BASE;
    touch_window_sample(&window, &t, &c, frame * 10 / 3);
    if (frame == 6)
      t.base_q8[33] += 100 * Q8; // The current window keeps its opening baseline.
    if (frame % 6 == 5) {
      unsigned i = frame / 6;
      touch_window_encode(&window, out, UINT32_C(0x01020304) + i, (i + 1) * 20);
      assert(out[0] == 4 + i && out[1] == 3 && out[2] == 2 && out[3] == 1);
      assert(read_le16(out + 4) == 6 && out[6] == 1);
      assert(read_le16(out + driven_peak) == peaks[i] && read_le16(out + driven_range) == ranges[i]);
      assert(!read_le16(out + disabled_peak) && !read_le16(out + disabled_range));
      t.base_q8[33] = RAW_BASE * Q8;
    }
  }

  touch_window_sample(&window, &t, &c, 80);
  t.raw[33] = 14000;
  touch_window_sample(&window, &t, &c, 89); // A gap breaks the window and the rolling range.
  touch_window_encode(&window, out, 5, 90);
  assert(read_le16(out + 4) == 2 && out[6] == 0);
  assert(!read_le16(out + driven_peak) && !read_le16(out + driven_range));
  for (unsigned frame = 0; frame < 6; frame++) {
    t.raw[33] = frame == 0 ? 12000 : RAW_BASE;
    touch_window_sample(&window, &t, &c, 93 + frame * 10 / 3);
  }
  touch_window_encode(&window, out, 6, 113);
  assert(read_le16(out + 4) == 6 && out[6] == 1);
  assert(read_le16(out + driven_peak) == 2000 && !read_le16(out + driven_range));
}

// Polling in the main loop must not advance cadence or samples.
static void polled_frame(Touch *t, const Config *c, uint32_t now) {
  for (uint32_t ms = t->last_frame_ms + 1; ms != now; ms++)
    touch_poll(t, ms);
  next_frame(t, c, now);
}

// Reproduce the replacement-panel loop: a valid old Flash reference
// makes an idle replacement read as held, so ordinary cmd29 refuses it.
static void test_ito_panel_rebuild(void) {
  const uint8_t rebuild[] = {1, MGMT_CAL_REBUILD}, wrong[] = {1, 2, 1};
  uint8_t old[4 * CHANNELS], before[4 * CHANNELS], reply[TOUCH_TELEMETRY_EXT_SIZE];
  const uint8_t view = MGMT_TOUCH_VIEW_CONFIRMED | MGMT_TOUCH_VIEW_FAULTS;
  for (unsigned period = 3; period <= 12; period += 9) {
    Config c;
    config_defaults(&c);
    c.map[0] = 18;
    c.map[18] = 0;
    c.threshold[33] = UINT16_MAX;
    TouchSettings flash = {.mode = TOUCH_ITO, .have_ref = true};
    Touch t = {0};
    uint32_t now = 0;
    for (unsigned p = 0; p < CHANNELS; p++) {
      flash.ref_base[p] = 41544 * Q8;
      t.raw[p] = 41544;
    }
    assert(touch_configure(&t, &c, &flash, now));
    assert(touch_calibration_request(&t, now, false, rebuild, 2, old) == 4);
    for (int i = 0; i < 28; i++)
      next_frame(&t, &c, now += period);
    assert(!t.calibrating && !t.cal_retry && touch_idle(&t));
    // Eleven stale touches, incl. D1 -> CH0; a different running baseline
    // on A1 and a missing source exercise the rollback and recovery paths.
    t.base_q8[c.map[0]] += 123 * Q8;
    for (int i = 0; i < 10; i++)
      t.raw[c.map[i]] = 46840;
    t.raw[0] = 46840;
    t.raw[33] = 0;
    next_frame(&t, &c, now += period);
    assert(t.active[18] && t.active[0] && !touch_idle(&t));
    assert(touch_calibration_request(&t, now, false, NULL, 0, old) == 3);
    assert(touch_calibration_request(&t, now, false, rebuild, 1, old) == 3);
    assert(touch_calibration_request(&t, now, false, wrong, 2, old) == 2);
    assert(touch_calibration_request(&t, now, false, wrong, 3, old) == 2);
    assert(touch_calibration_request(&t, now, true, rebuild, 2, old) == 3);
    assert(touch_calibration_request(&t, now + 15, false, rebuild, 2, old) == 4);
    assert(!t.calibrating && t.active[18]);
    t.base_sources &= ~(UINT64_C(1) << 11);
    t.base_q8[11] = 0;
    t.pending_sources |= UINT64_C(1) << 11;
    touch_encode_base(&t, before);
    for (unsigned failure = 0; failure < 5; failure++) {
      Touch test = t;
      TouchSettings candidate = flash;
      uint32_t at = now;
      if (failure == 1)
        test.settings = NULL; // A good RAM-only baseline stays usable too.
      assert(!touch_calibration_request(&test, at, false, rebuild, 2, old));
      assert(!memcmp(before, old, sizeof old) && touch_idle(&test));
      assert(touch_calibration_request(&test, at, false, rebuild, 2, old) == 3);
      for (unsigned k = 1; k < TOUCH_CAL_FRAMES; k++) {
        next_frame(&test, &c, at += period);
        assert(test.calibrating && touch_idle(&test));
      }
      if (failure <= 1) {
        test.raw[0] += 1001;
        test.raw[c.map[7]] = failure ? 0 : UINT16_MAX;
        next_frame(&test, &c, at += period);
        assert(test.cal_fault_mask == ((UINT64_C(1) << 18) | (UINT64_C(1) << 7)));
        assert(zone_fault(&test, &c, 18) == TOUCH_FAULT_RANGE);
        assert(zone_fault(&test, &c, 7) == TOUCH_FAULT_BAD_VALUE);
      } else if (failure == 2) {
        test.frames++; // The last frame was decoded but not committed yet.
        touch_interrupt_rebuild(&test);
        touch_tick(&test, &c, at += period);
        assert(test.cal_interrupted);
      } else if (failure == 3) {
        touch_stream_reset(&test, at + 1);
        assert(zone_fault(&test, &c, 18) == TOUCH_FAULT_TIMEOUT);
      } else {
        next_frame(&test, &c, at + 15);
        assert(zone_fault(&test, &c, 18) == TOUCH_FAULT_TIMEOUT);
      }
      assert(!test.calibrating && !test.have_confirmed && touch_has_base(&test));
      assert(!memcmp(test.base_q8, t.base_q8, sizeof t.base_q8));
      assert(test.pending_sources == t.pending_sources);
      assert(!touch_reference_for_save(&test, &c, &candidate));
      assert(!memcmp(candidate.ref_base, flash.ref_base, sizeof flash.ref_base));
      assert(touch_telemetry_request(&test, &c, reply, 0, 0, 0, &view, 1) == sizeof reply);
      assert((reply[3] & (8 | MGMT_CAL_WAS_REBUILD)) == MGMT_CAL_WAS_REBUILD);
      assert(!!(reply[3] & MGMT_CAL_INTERRUPTED) == (failure == 2));
    }

    assert(!touch_calibration_request(&t, now, false, rebuild, 2, old));
    for (unsigned k = 1; k <= TOUCH_CAL_FRAMES; k++) {
      next_frame(&t, &c, now += period);
      assert(touch_idle(&t) && t.calibrating == (k < TOUCH_CAL_FRAMES));
    }
    assert(t.have_confirmed && t.cal_succeeded && !t.cal_fault_mask);
    assert(t.base_q8[0] == 46840 * Q8 && !t.pending_sources);
    assert(flash.ref_base[0] == 41544 * Q8);
    TouchSettings candidate = flash;
    assert(touch_reference_for_save(&t, &c, &candidate));
    assert(candidate.ref_base[0] == 46840 * Q8 && candidate.ref_base[33] == 41544 * Q8);
    t.raw[0] = 65535;
    assert(!touch_reference_for_save(&t, &c, &candidate));
    t.raw[0] = 46840 + 2001;
    next_frame(&t, &c, now += period);
    assert(t.active[18]);
    touch_release(&t); // Maintenance entry cannot hide a physical press.
    assert(!touch_reference_for_save(&t, &c, &candidate));
    t.raw[0] = 46840;
    next_frame(&t, &c, now += period);
    assert(!touch_calibration_request(&t, now, false, rebuild, 1, old));
    assert(!t.cal_rebuild && !t.cal_interrupted && !t.have_confirmed);
    for (unsigned mode = 0; mode < TOUCH_ITO; mode++) {
      assert(touch_configure_mode(&t, &c, &flash, mode, now));
      assert(touch_calibration_request(&t, now, false, rebuild, 2, old) == 2);
    }
  }
}

static void test_ito_slow_calibration(void) {
  Config c;
  config_defaults(&c);
  const TouchSettings blank = {.mode = TOUCH_ITO};
  for (unsigned period = 9; period <= 14; period++) {
    for (unsigned phase = 0; phase < period; phase++) {
      Touch t = {0};
      assert(touch_configure(&t, &c, &blank, 0));
      fill_raw(&t);
      uint32_t now = 0;
      for (unsigned i = 0; i < 24; i++)
        polled_frame(&t, &c, now += period);
      // Blank boards must never learn an unconfirmed hand as idle.
      assert(!touch_has_base(&t) && !t.calibrating);
      touch_start_calibration(&t, now + phase); // cmd29
      for (unsigned i = 0; i < TOUCH_CAL_FRAMES; i++) {
        assert(!touch_has_base(&t) && t.calibrating);
        polled_frame(&t, &c, now += period);
      }
      assert(t.have_confirmed && t.cal_succeeded && !t.cal_fault_mask);
      assert(touch_has_base(&t) && !t.calibrating);
      assert(t.gap_8ms_count == t.frames - 1 && !t.gap_100ms_count);
      TouchSettings saved = blank;
      assert(touch_reference_for_save(&t, &c, &saved)); // cmd28
      assert(saved.have_ref && saved.ref_base[0] == RAW_BASE * Q8);
      t.raw[0] = RAW_BASE + 5000;
      polled_frame(&t, &c, now += period);
      assert(t.active[0] && touch_a_mask(&t) == 1);
      t.raw[0] = RAW_BASE + 1300; // Equality at 0.65 T holds.
      polled_frame(&t, &c, now += period);
      assert(t.active[0] && !t.below[0]);
      fill_raw(&t);
      polled_frame(&t, &c, now += period);
      assert(t.active[0] && t.below[0] == 1);
      polled_frame(&t, &c, now += period);
      assert(!t.active[0] && !t.below[0]);
    }
  }

  // Seeded cold boot must fit acquisition + 16 fresh frames under jitter.
  const TouchSettings stored = stored_reference();
  Touch t = {0};
  assert(touch_configure(&t, &c, &stored, 0));
  fill_raw(&t);
  uint32_t now = 0;
  for (unsigned i = 0; i < 20; i++)
    polled_frame(&t, &c, now += (i & 1) ? 11 : 13);
  assert(now == 240 && t.cal_succeeded && !t.cal_retry && !t.cal_fault_mask);
  assert(!t.have_confirmed); // Automatic calibration does not authorize Flash.

  // A real missed sample must break the run, even after learning 12 ms.
  touch_start_calibration(&t, now);
  for (unsigned i = 0; i < 5; i++)
    polled_frame(&t, &c, now += 12);
  assert(t.cal_n == 5);
  polled_frame(&t, &c, now += 24);
  assert(t.cal_n == 1);
  touch_poll(&t, now + 101);
  assert(!t.calibrating && !t.have_confirmed &&
         t.cal_fault_code[0] == TOUCH_FAULT_TIMEOUT);
}

static void test_ito_slow_gaps_and_window(void) {
  Config c;
  config_defaults(&c);
  const TouchSettings stored = stored_reference();
  Touch t = {0};
  TouchWindow w = {0};
  uint8_t out[TOUCH_WINDOW_SIZE];
  assert(touch_configure(&t, &c, &stored, 0));
  fill_raw(&t);
  uint32_t now = 0;
  for (unsigned i = 0; i < 20; i++)
    polled_frame(&t, &c, now += 12);
  assert(t.cal_succeeded);
  t.raw[0] += 5000;
  // Match main.c: sample before touch_tick, encode at the 20 ms boundary.
  touch_window_sample(&w, &t, &c, now + 12);
  polled_frame(&t, &c, now += 12);
  touch_window_sample(&w, &t, &c, now + 12);
  polled_frame(&t, &c, now += 12);
  touch_window_encode(&w, out, 1, now + 6);
  assert(t.active[0] && out[6] && read_le16(out + 7) == 5000);
  fill_raw(&t);
  touch_window_sample(&w, &t, &c, now + 12);
  polled_frame(&t, &c, now += 12);
  assert(t.active[0] && t.below[0] == 1);
  touch_poll(&t, now + 14);
  touch_window_encode(&w, out, 2, now + 14);
  assert(t.below[0] == 1 && out[6] && w.history.count == 3);
  touch_poll(&t, now + 15);
  touch_window_encode(&w, out, 3, now + 34);
  assert(!out[6] && !w.history.count && t.active[0] && !t.below[0]);
  next_frame(&t, &c, now += 24);
  assert(t.active[0] && t.below[0] == 1);
  next_frame(&t, &c, now += 3);
  assert(!t.active[0]);

  // Return to 300 Hz: a single 9 ms stall clears the release streak again.
  for (unsigned i = 0; i < 5; i++)
    polled_frame(&t, &c, now += 12);
  t.raw[0] += 5000;
  polled_frame(&t, &c, now += 12);
  fill_raw(&t);
  polled_frame(&t, &c, now += 3);
  assert(t.active[0] && t.below[0] == 1);
  touch_poll(&t, now + 9);
  assert(t.active[0] && !t.below[0]);

  t.raw[0] += 5000;
  for (unsigned i = 0; i < 5; i++)
    next_frame(&t, &c, now += 12);
  touch_poll(&t, now + 100);
  assert(t.active[0] && !t.stream_lost);
  touch_poll(&t, now + 101);
  assert(!t.active[0] && t.stream_lost && t.gap_100ms_count == 1);
  assert(touch_has_base(&t));
}

static int packets;
static void packet(uint8_t cmd, uint8_t seq, const uint8_t *p, uint16_t n,
                   void *ctx) {
  (void)ctx;
  assert(cmd == 4 && seq == 9 && n == 3 && p[2] == 3);
  packets++;
}
#if !ARCDECK_PRIME_KEYS
static void test_boot_wiring(void) {
  const char target[] = "arcdeck-curva-zero-v1";
  Config c, loaded;
  config_defaults(&c);
  uint8_t before[CONFIG_SIZE], after[CONFIG_SIZE];
  config_encode(&c, before);
  config_boot_wiring(&c, NULL, false);
  config_boot_wiring(&c, "arcdeck-prime-keys-v1", false);
  config_boot_wiring(&c, "arcdeck-curva-zero-v2", false);
  config_encode(&c, after);
  assert(!memcmp(before, after, sizeof before));
  config_boot_wiring(&c, target, false);
  assert(c.map[0] == 32 && c.map[7] == 2 && c.map[18] == 0);
  assert(c.map[17] == 10 && c.map[32] == 9);
  // Drive CH9 and CH10 through the real frame decoders, not a map-derived mock.
  for (unsigned fmt = 0; fmt < 2; fmt++) {
    PsocParser parser = {0};
    Touch t = {0};
    const TouchSettings settings = {.mode = TOUCH_ITO};
    uint32_t us = 0;
    assert(touch_configure(&t, &c, &settings, 0));
    touch_start_calibration(&t, 0);
    for (unsigned frame = 0; frame < 21; frame++) {
      uint8_t wire[70] = {0};
      for (unsigned ch = 0; ch < CHANNELS; ch++) {
        unsigned raw = 41000 + 3000 * ((frame == 16 && ch == 9) || (frame == 19 && ch == 10));
        unsigned offset = (fmt ? 1 : 2) + 2 * ch;
        wire[offset] = (uint8_t)raw;
        wire[offset + 1] = (uint8_t)(raw >> 8);
      }
      if (fmt)
        for (unsigned byte = 0; byte < 69; byte++)
          wire[69] += wire[byte];
      us += 800;
      for (unsigned byte = 0; byte < 70; byte++)
        assert(psoc_feed(&parser, &t, wire[byte], us += 44, fmt) == (byte == 69));
      touch_tick(&t, &c, us / 1000);
      if (frame == 16)
        assert(t.active[32] && !t.active[17]);
      if (frame == 19)
        assert(t.active[17] && !t.active[32]);
    }
  }
  config_encode(&c, after);
  assert(config_decode(&loaded, after, CONFIG_SIZE)); // 34 unique channels.
  assert(!memcmp(before, after, 68));
  assert(!memcmp(before + 102, after + 102, CONFIG_SIZE - 102));

  // Boot with a validated saved record: neither identity nor a custom table
  // may be migrated automatically, even if the threshold is non-default.
  for (unsigned rotation = 0; rotation <= 1; rotation++) {
    for (unsigned i = 0; i < CHANNELS; i++)
      c.map[i] = (i + rotation) % CHANNELS;
    c.threshold[0] = 1371;
    config_encode(&c, before);
    assert(config_decode(&loaded, before, CONFIG_SIZE));
    config_boot_wiring(&loaded, target, true);
    config_encode(&loaded, after);
    assert(!memcmp(before, after, CONFIG_SIZE));
  }
}
#endif
int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--vectors")) {
    Config c;
    uint8_t wire[CONFIG_SIZE], packet_bytes[32], payload[] = {1, 2, 3};
    config_defaults(&c);
    config_encode(&c, wire);
    printf("CONFIG ");
    for (size_t i = 0; i < sizeof wire; i++)
      printf("%02x", wire[i]);
    printf("\nPACKET ");
    size_t n = mgmt_encode(packet_bytes, 4, 9, payload, sizeof payload);
    for (size_t i = 0; i < n; i++)
      printf("%02x", packet_bytes[i]);
    puts("");
    return 0;
  }
  assert(crc16((const uint8_t *)"123456789", 9) == 0x29b1);
  assert(crc32((const uint8_t *)"123456789", 9) == 0xcbf43926);
  Config c, decoded;
  config_defaults(&c);
  uint8_t data[CONFIG_SIZE];
  config_encode(&c, data);
  assert(config_decode(&decoded, data, sizeof data));
  assert(decoded.threshold[33] == 2000 && decoded.map[33] == 33 &&
         decoded.key[11] == 0x3d);
  data[69] = 0;
  assert(!config_decode(&decoded, data, sizeof data));
  assert(decoded.map[1] == 1);
  config_encode(&c, data);
  data[120] = 2;
  assert(!config_decode(&decoded, data, sizeof data));
  uint8_t msg[32], payload[3] = {1, 2, 3};
  size_t size = mgmt_encode(msg, 4, 9, payload, 3);
  MgmtParser mp = {0};
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 1, packet, NULL);
  assert(packets == 1);
  msg[size - 1] ^= 1;
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 2, packet, NULL);
  assert(packets == 1);
  msg[size - 1] ^= 1;
  for (size_t i = 0; i < 5; i++)
    mgmt_feed(&mp, msg[i], 3, packet, NULL);
  for (size_t i = 5; i < size; i++)
    mgmt_feed(&mp, msg[i], 500, packet, NULL);
  assert(packets == 1);
  for (size_t i = 0; i < size; i++)
    mgmt_feed(&mp, msg[i], 1000, packet, NULL);
  assert(packets == 2);
  Touch t = {0};
  PsocParser parser = {0};
  uint8_t frame[70] = {0};
  for (int i = 0; i < 34; i++) {
    frame[2 + i * 2] = 0x10;
    frame[3 + i * 2] = 0x27;
  }
  uint32_t us = 10000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 1 && t.raw[33] == 10000);
  touch_tick(&t, &c, us / 1000);
  assert(t.calibrated && !t.active[0]);
  t.raw[8] = 13000;
  t.frames++;
  touch_tick(&t, &c, us / 1000 + 1);
  assert(t.active[8]);
  uint8_t packed[7];
  touch_pack5(&t, packed);
  assert(packed[1] == 8);
  touch_tick(&t, &c, us / 1000 + 101);
  assert(!t.active[8] && !t.calibrated);
  /* Zero-valued samples are valid payload, not a new frame header. */
  memset(frame, 0, sizeof frame);
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 3 && t.raw[0] == 0);
  /* A malformed frame locks out a continuous stream until the next gap. */
  frame[0] = 1;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  frame[0] = 0;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 3 && t.errors == 1);
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 0);
  }
  assert(t.frames == 4);
  /* New format requires a checksum; never auto-switch the selected format. */
  frame[1] = 0x34;
  frame[2] = 0x12;
  frame[69] = 0x46;
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 1);
  }
  assert(t.frames == 5 && t.raw[0] == 0x1234);
  frame[69] ^= 1;
  us += 2000;
  for (int i = 0; i < 70; i++) {
    us += 44;
    psoc_feed(&parser, &t, frame[i], us, 1);
  }
  assert(t.frames == 5 && t.errors == 2);
  /* A/D uses mapped samples and frame counts, not repeated millisecond ticks. */
  memset(&t, 0, sizeof t);
  t.frames = 1;
  t.last_frame_ms = 1000;
  for (int i = 0; i < 34; i++)
    t.raw[i] = 10000;
  touch_calibrate(&t);
  c.map[0] = 16;
  c.map[16] = 0;
  t.raw[16] = 14000;
  t.frames++;
  touch_tick(&t, &c, 1001);
  assert(t.baseline[16] == 10000 && t.active[0] && t.held_frames[0] == 1);
  touch_tick(&t, &c, 1002);
  assert(t.held_frames[0] == 1);
  t.raw[16] = 10000;
  t.frames++;
  touch_tick(&t, &c, 1003);
  assert(t.active[0]);
  t.frames++;
  touch_tick(&t, &c, 1004);
  assert(!t.active[0] && t.cooldown[0] == 2);
  /* A saturated absolute reading alone does not force an unrelated touch. */
  t.raw[8] = 65535;
  t.baseline[8] = 65535;
  t.frames++;
  touch_tick(&t, &c, 1005);
  assert(!t.active[8]);
  test_enhanced();
  test_ito_calibration_and_follow();
  test_ito_hold_and_gaps();
  test_ito_reference_save();
  test_ito_boot_isolates_bad_references();
  test_ito_disabled_zone();
  test_ito_reenabled_zone_recovers_baseline();
  test_ito_fault_priorities();
  test_ito_a_delay();
  test_ito_300hz_window();
#if !ARCDECK_PRIME_KEYS
  test_boot_wiring();
#endif
  test_ito_panel_rebuild();
  test_ito_slow_calibration();
  test_ito_slow_gaps_and_window();
  puts("CORE PASS: CRC, config validation, framed commands, both PSoC formats, "
       "resync, timeout, Classic, Enhanced valley lock and idle drift, ITO "
       "hold, release, bidirectional drift, calibration and stream gaps, "
       "Flash reference gate, cold boot isolation, disabled zones, re-enabled zone recovery, cmd30 faults, A delay, 300 Hz windows, panel rebuild, 9-14 ms ITO senders");
  return 0;
}
