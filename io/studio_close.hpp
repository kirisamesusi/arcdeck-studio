#pragma once

#include <cstdint>

namespace arcdeck {

// UI thread only. A delayed reply to an earlier dialog cannot close a newer one.
class CloseGuard {
  uint32_t sequence_{}, pending_{};
  uint64_t deadline_{};
public:
  static constexpr unsigned timeout_ms = 5000;
  bool enabled{};

  uint32_t request(uint64_t now) {
    if (pending_) return 0;
    if (!++sequence_) ++sequence_;
    deadline_ = now + timeout_ms;
    return pending_ = sequence_;
  }
  bool expired(uint64_t now) const { return pending_ && deadline_ && now >= deadline_; }
  bool held() const { return pending_ && !deadline_; }
  bool reply(uint32_t id, bool hold) {
    if (!id || pending_ != id) return false;
    deadline_ = 0;
    if (!hold) pending_ = 0;
    return true;
  }
  void reset() { pending_ = 0; deadline_ = 0; }
};

}
