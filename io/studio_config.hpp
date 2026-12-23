#pragma once

#include "firmware_image.hpp"
#include "studio_layout.hpp"

namespace arcdeck {

Json decode_config(std::span<const uint8_t> data);
Bytes encode_config(const Json &config);
Json decode_snapshot(std::span<const uint8_t> bytes, uint32_t capabilities = 0);
enum ManagementCapability : uint32_t {
  curva_extended_telemetry = 1u << 0, curva_zone_disable = 1u << 1,
  curva_touch_rebuild = 1u << 2, curva_optical_lab = 1u << 3,
  curva_boot_cal = 1u << 4, curva_weak_boost = 1u << 5,
  curva_button_presence = 1u << 6,
};
uint32_t management_capabilities(const Json &info);
bool curva_optical_supported(std::string_view backend, const Json &info, uint32_t capabilities);
Bytes curva_optical_request(const Json &arg);
Json decode_curva_optical(std::span<const uint8_t> data, uint8_t selected);
class CurvaStream {
  unsigned generation_{};
  std::optional<uint32_t> last_seq_;
public:
  void reset();
  Json ingest(const ManagementStream &batch, const Array &map);
};
struct CurvaTouchTelemetry {
  Json status;
  bool confirmed{}, rebuild{}, interrupted{};
};
bool curva_weak_supported(uint32_t capabilities);
uint8_t curva_telemetry_view(uint32_t capabilities);
Bytes curva_weak_request(uint32_t capabilities, const Json &arg);
bool curva_rebuild_supported(uint32_t capabilities);
Bytes curva_calibration_request(uint32_t capabilities, bool rebuild);
bool curva_calibration_confirmed(const CurvaTouchTelemetry &result, bool rebuild);
Array decode_curva_samples(std::span<const uint8_t> bytes, const Array &map);
CurvaTouchTelemetry decode_curva_telemetry(std::span<const uint8_t> bytes, const Array &map,
                                           uint32_t capabilities = 0);
Json preferences(const Json &value = {});
Json load_preferences_file();
void save_preferences_file(const Json &prefs);
CabinetModePref load_cabinet_mode_file();
void save_cabinet_mode_file(const CabinetModePref &pref);
Bytes encode_lighting(const Json &prefs);
Json decode_lighting(std::span<const uint8_t> data);
Json unsupported_nfc_status();
Json decode_nfc_status(std::span<const uint8_t> data);
Bytes encode_nfc_control(std::string_view op, const Json &arg);
Bytes encode_nfc_light(const Json &req);
Json decode_nfc_light(std::span<const uint8_t> data);
std::string serialize_config(const Json &config, const Json &metadata, const std::string &format,
                             const std::string &backend);
Json parse_config(std::string_view text, const Json &base, const std::string &backend);

}
