#pragma once

#include "firmware_image.hpp"

namespace arcdeck {

Json decode_config(std::span<const uint8_t> data);
Bytes encode_config(const Json &config);
Json decode_snapshot(std::span<const uint8_t> bytes);
Json preferences(const Json &value = {});
Bytes encode_lighting(const Json &prefs);
Json decode_lighting(std::span<const uint8_t> data);
std::string serialize_config(const Json &config, const Json &metadata, const std::string &format,
                             const std::string &backend);
Json parse_config(std::string_view text, const Json &base, const std::string &backend);

}
