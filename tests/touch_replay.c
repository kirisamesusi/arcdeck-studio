/* Binary stdin: map[34], thresholds[34] LE16, initial[34] LE16, then raw frames.
   Binary stdout: full algorithm state after each accepted frame. */
#include "core.h"
#include <stdio.h>
#include <string.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
static void words(const uint16_t *p, unsigned n) {
  for (unsigned i = 0; i < n; i++) {
    putchar(p[i] & 255);
    putchar(p[i] >> 8);
  }
}
static int read_words(uint16_t *p, unsigned n) {
  for (unsigned i = 0; i < n; i++) {
    int low = getchar(), high = getchar();
    if (low < 0 || high < 0)
      return 0;
    p[i] = (uint16_t)low | (uint16_t)high << 8;
  }
  return 1;
}
// Optional mode replays start with a full explicit calibration. Prefix
// the frame stream with the actual extended cmd30 reply for the host oracle.
static int prepare(Touch *t, const Config *c, const TouchSettings *settings) {
  if (!touch_configure(t, c, settings, 0)) return 5;
  touch_start_calibration(t, 0);
  uint16_t idle[CHANNELS];
  memcpy(idle, t->raw, sizeof idle);
  uint32_t latched = 0;
  while (t->calibrating) {
    uint32_t now = t->last_frame_ms + 10;
    if (t->cal_idle_lights && !latched) {
      latched = t->last_frame_ms;
      touch_idle_lights_started(t, latched);
    }
    memcpy(t->raw, idle, sizeof idle);
    if (latched && now - latched < 200)
      memset(t->raw, 0, sizeof t->raw);
    else if (t->stage == CAL_VERIFY && t->cal_n == 21)
      t->raw[c->map[32]] = UINT16_MAX;
    t->last_frame_ms = now;
    ++t->frames;
    touch_tick(t, c, now);
  }
  TouchSettings save = *settings;
  if (!touch_reference_for_save(t, c, &save)) return 6;
  uint8_t telemetry[TOUCH_TELEMETRY_WEAK_SIZE], view = 14;
  size_t n = touch_telemetry_request(t, c, telemetry, 0, 0, 0, &view, 1);
  fwrite(telemetry, 1, n, stdout);
  return 0;
}
int main(int argc, char **argv) {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  Config c;
  Touch t = {0};
  config_defaults(&c);
  if (fread(c.map, 1, 34, stdin) != 34 ||
      !read_words(c.threshold, 34) || !read_words(t.raw, 34))
    return 2;
  uint64_t seen = 0;
  for (unsigned i = 0; i < 34; i++) {
    if (c.map[i] >= 34 || (seen & (1ull << c.map[i])))
      return 3;
    seen |= 1ull << c.map[i];
  }
  TouchSettings settings = {0};
  if (argc == 2) {
    if (!strcmp(argv[1], "--enhanced")) settings.mode = TOUCH_ENHANCED;
    else if (!strcmp(argv[1], "--ito")) settings.mode = TOUCH_ITO;
    else return 4;
    int error = prepare(&t, &c, &settings);
    if (error) return error;
  } else {
    t.frames = 1;
    t.last_frame_ms = 1;
    touch_calibrate(&t);
  }
  while (read_words(t.raw, 34)) {
    t.frames++;
    t.last_frame_ms += settings.mode ? 10 : 3;
    touch_tick(&t, &c, t.last_frame_ms);
    uint16_t baseline[CHANNELS];
    for (unsigned p = 0; p < CHANNELS; ++p)
      baseline[p] = touch_baseline_raw(&t, p);
    words(baseline, CHANNELS);
    words(t.original, 34);
    fwrite(t.active, 1, 34, stdout);
    fwrite(t.state, 1, 16, stdout);
    fwrite(t.cooldown, 1, 16, stdout);
    fwrite(t.release_count, 1, 16, stdout);
    words(t.held_frames, 16);
    fwrite(t.recovery, 1, 16, stdout);
    words(t.peak, 16);
    words(t.dynamic_threshold, 16);
  }
  return ferror(stdin) || ferror(stdout) ? 4 : 0;
}
