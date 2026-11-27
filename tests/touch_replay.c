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
int main(void) {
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
  t.frames = 1;
  t.last_frame_ms = 1;
  touch_calibrate(&t);
  while (read_words(t.raw, 34)) {
    t.frames++;
    t.last_frame_ms += 3;
    touch_tick(&t, &c, t.last_frame_ms);
    words(t.baseline, 34);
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
