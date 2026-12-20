#pragma once

#include "firmware_image.hpp"

namespace arcdeck {

inline constexpr char studio_version[] = "0.1.0-alpha.18";
inline constexpr size_t manifest_limit = 1024 * 1024;
inline constexpr size_t studio_zip_limit = 128 * 1024 * 1024;
inline constexpr size_t firmware_limit = 4 * 1024 * 1024;

enum class UpdateSource { primary, github };
const char *source_name(UpdateSource source);

struct VerifiedManifest {
  uint64_t seq{};
  uint64_t expires{};
  std::string hash;
  Json payload;
};

Bytes update_unhex(std::string_view text, size_t size);
bool verify_update_signature(std::span<const uint8_t, 32> key,
                             std::span<const uint8_t, 64> sig, std::string_view message);
std::string canonical_update_json(const Json &json);
bool valid_update_path(std::string_view path);
enum class StudioArtifact { installer, portable_zip, unsupported };
StudioArtifact studio_artifact(std::string_view path);
bool valid_update_version(std::string_view version);
int compare_update_versions(std::string_view a, std::string_view b);
uint64_t update_sequence(const Json &value);
void require_update_sequence(uint64_t incoming, uint64_t seen);
std::string update_timestamp();
VerifiedManifest parse_update_manifest(std::string_view text);
VerifiedManifest parse_update_manifest(std::string_view text, std::span<const uint8_t, 32> key);

}
