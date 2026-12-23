#include "../io/firmware_image.hpp"
#include "../io/online_update.hpp"
#include "../io/studio_config.hpp"
#include "../io/studio_close.hpp"
#include "../io/studio_prime.hpp"
#include "../io/update_manifest.hpp"
#include "../io/update_zip.hpp"

#ifdef NDEBUG
#undef NDEBUG
#endif
#include <algorithm>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <deque>

using namespace arcdeck;

namespace {
template<class Fn>
bool rejected(Fn operation, std::string_view reason = {}) {
  try { operation(); } catch (const std::runtime_error &e) { return std::string_view(e.what()).find(reason) != std::string_view::npos; }
  return false;
}

void write_le(Bytes &bytes, size_t offset, uint32_t value, size_t width) {
  for (size_t i = 0; i < width; ++i) bytes.at(offset + i) = uint8_t(value >> (8 * i));
}

void test_firmware_offer() {
  assert(compare_update_versions("0.2.2-test.10", "0.2.2-test.9") > 0);
  assert(compare_update_versions("0.2.2", "0.2.2-test.10") > 0);
  FirmwareUpdateTarget target{};
  target.kind = 1;
  target.info = Object{{"protocol", 1}, {"version", "0.2.2-test.9"}};
  UpdateOffer offer{};
  offer.target = "curva-zero";
  offer.release = Object{{"minStudioVersion", "0.1.0-alpha.15"}, {"minProtocol", 1},
                         {"minDowngradeVersion", "0.2.1"}, {"version", "0.2.2-test.9"}};
  for (const auto *version : {"0.2.2-test.9", "0.2.2-test.9+other"}) {
    offer.release["version"] = version;
    try {
      check_firmware_offer(target, offer, {});
      assert(false);
    } catch (const UpdateFailure &e) {
      assert(std::string_view(e.code) == "same-version");
    }
    check_firmware_offer(target, offer, {}, true);
  }
  offer.release["version"] = "0.2.2-test.10";
  check_firmware_offer(target, offer, {});
  offer.release["version"] = "0.2.0";
  assert(rejected([&] { check_firmware_offer(target, offer, {}, true); }));

  target.info["version"] = "0.2.7";
  auto running = offer;
  running.release["recommended"] = false;
  running.release["version"] = "0.2.7";
  running.release["minDowngradeVersion"] = "0.2.5";
  auto latest = running;
  latest.release["recommended"] = true;
  latest.release["version"] = "0.2.8";
  latest.release["minDowngradeVersion"] = "0.2.6";
  const std::map<std::string, UpdateOffer> offers{{"a", latest}, {"b", running}};
  offer.release["version"] = "0.2.5";
  check_firmware_offer(target, offer, offers);
  offer.release["version"] = "0.2.4";
  assert(rejected([&] { check_firmware_offer(target, offer, offers, true); }));
}

void test_close_guard() {
  CloseGuard guard;
  assert(!guard.enabled && !guard.expired(10000));
  guard.enabled = true;
  const auto first = guard.request(100);
  assert(first && !guard.request(200) && !guard.expired(5099) && guard.expired(5100));
  guard.reset();
  const auto next = guard.request(5200);
  assert(next != first && !guard.reply(first, false));
  assert(guard.reply(next, true) && guard.held() && !guard.expired(60000));
  assert(guard.reply(next, false) && !guard.held() && !guard.reply(next, false));
  assert(guard.reply(guard.request(61000), false));
}

void test_cabinet_layout() {
  assert(std::abs(portrait_zoom(1920, 1080) - 1.0) < 1e-9);
  assert(std::abs(portrait_zoom(1080, 1920) - 0.75) < 1e-9);
  assert(std::abs(portrait_zoom(1440, 2560) - 1.0) < 1e-9);
  assert(std::abs(portrait_zoom(720, 1280) - 0.5) < 1e-9);

  const RectDip screen{0, 0, 1080, 1920};
  const auto geom = cabinet_geometry(screen, screen, 0.75, true);
  assert(!geom.null());
  assert(std::abs(geom.get("diameter").number() - 1440.0) < 1e-6);
  assert(std::abs(geom.get("x").number() - 720.0) < 1e-6);
  assert(std::abs(geom.get("bottom").number() - 0.0) < 1e-6);
  assert(geom.get("topVisibleH").integer() == 625);
  assert(geom.get("beamTop").integer() == 625);
  assert(geom.get("beamBottom").integer() == 1126);
  assert(cabinet_geometry({0, 0, 1920, 1080}, {0, 0, 1920, 1080}, 1.0, true).null());
  assert(cabinet_geometry(screen, screen, 0.75, false).null());

  CabinetModePref pref{true, DisplaySignature{"\\\\.\\DISPLAY2", "MONITOR\\TCL43", 1080, 1920, true}};
  const auto roundtrip = parse_cabinet_mode(Object{{"cabinetMode", serialize_cabinet_mode(pref)}});
  assert(roundtrip.enabled && roundtrip.display && roundtrip.display->device == "\\\\.\\DISPLAY2");
  assert(roundtrip.display->label == "MONITOR\\TCL43" && roundtrip.display->width == 1080);

  const std::vector<DisplayMetrics> displays{
    {{"\\\\.\\DISPLAY1", "MONITOR\\DELL27", 1920, 1080, false}, {0, 0, 1920, 1080}, {0, 0, 1920, 1040}},
    {{"\\\\.\\DISPLAY2", "MONITOR\\TCL43", 1080, 1920, true}, {1920, 0, 1080, 1920}, {1920, 0, 1080, 1880}},
  };
  const auto *hit = match_cabinet_display(displays, roundtrip);
  assert(hit && hit->sig.device == "\\\\.\\DISPLAY2");

  // Same device name reassigned to a different portrait panel must not match blindly.
  const std::vector<DisplayMetrics> swapped{
    {{"\\\\.\\DISPLAY2", "MONITOR\\OTHER", 1080, 1920, true}, {0, 0, 1080, 1920}, {0, 0, 1080, 1880}},
  };
  assert(!match_cabinet_display(swapped, roundtrip));

  // Renamed device path still matches unique label + dimensions.
  const std::vector<DisplayMetrics> renamed{
    {{"\\\\.\\DISPLAY3", "MONITOR\\TCL43", 1080, 1920, true}, {0, 0, 1080, 1920}, {0, 0, 1080, 1880}},
  };
  const auto *by_label = match_cabinet_display(renamed, roundtrip);
  assert(by_label && by_label->sig.device == "\\\\.\\DISPLAY3");

  // Two identical portrait panels with the same label are ambiguous -> no hijack.
  const std::vector<DisplayMetrics> twins{
    {{"\\\\.\\DISPLAY3", "MONITOR\\TCL43", 1080, 1920, true}, {0, 0, 1080, 1920}, {0, 0, 1080, 1880}},
    {{"\\\\.\\DISPLAY4", "MONITOR\\TCL43", 1080, 1920, true}, {1080, 0, 1080, 1920}, {1080, 0, 1080, 1880}},
  };
  assert(!match_cabinet_display(twins, roundtrip));
}

void test_flash_settings() {
  assert(firmware_flash_options(Array{"offer", "serial"}).policy == FirmwareConfigPolicy::legacy);
  const auto discard = firmware_flash_options(Array{"offer", "serial", true, "discard"});
  assert(discard.force_reflash && discard.policy == FirmwareConfigPolicy::discard);
  const auto saved = firmware_flash_options(Array{"offer", "serial", false, "saved"});
  assert(!saved.force_reflash && saved.policy == FirmwareConfigPolicy::saved);
  assert(rejected([] { firmware_flash_options(Array{"offer", "serial", false, "unknown"}); }));
  assert(rejected([] { firmware_flash_options(Array{"offer", "serial", "discard"}); }));

  Bytes data(164);
  const auto legacy = decode_snapshot(data);
  for (const auto key : {"itoDirty", "lightingDirty", "delayDirty", "nfcLightDirty"})
    assert(legacy.get(key).null());
  data.push_back(0);
  assert(decode_snapshot(data).get("itoDirty").null()); // Prime Keys
  data[22] = 32;
  data[164] = 8;
  require_saved_sections(decode_snapshot(data));
  for (const auto &[key, flag] : std::map<std::string, unsigned>{
         {"lightingDirty", 1}, {"delayDirty", 2}, {"nfcLightDirty", 4}, {"itoDirty", 16}}) {
    data[164] = 8 | flag;
    auto state = decode_snapshot(data);
    assert(state.get(key).boolean() && !state.get("dirty").boolean());
    assert(rejected([&] { require_saved_sections(state); }));
    state[key] = false;
    require_saved_sections(state);
  }
  data[164] = 16;
  assert(rejected([&] { decode_snapshot(data); }));
  Bytes nfc(36);
  assert(decode_nfc_status(nfc).get("dirty").null());
  nfc[35] = 8;
  assert(!decode_nfc_status(nfc).get("dirty").boolean());
  nfc[35] = 12;
  assert(decode_nfc_status(nfc).get("dirty").boolean());
}

void test_download_sources() {
  const Bytes good{1, 2, 3};
  UpdateOffer offer{};
  offer.source = UpdateSource::primary;
  offer.release = Object{{"bytes", good.size()}, {"sha256", sha256(good)}};
  ULONGLONG tick = 100;
  const auto now = [&] { return tick; };
  const auto sleep = [&](DWORD ms) { tick += ms; };
  unsigned calls = 0;
  const auto stalled = [&](UpdateSource source, ULONGLONG deadline, Bytes &bytes, std::wstring &etag) {
    const ULONGLONG deadlines[] = {150100, 300100, 450100, 600100};
    assert(calls < 4 && deadline == deadlines[calls] && deadline - tick <= 150000);
    assert(source == (calls < 2 ? UpdateSource::primary : UpdateSource::github));
    if (calls % 2 == 0) assert(bytes.empty() && etag.empty());
    else assert(bytes.size() == 1 && !etag.empty());
    ++calls;
    tick = deadline;
    bytes.push_back(1);
    etag = L"\"strong\"";
  };
  assert(rejected([&] { download_from_sources(offer, {}, stalled, now, sleep); }, "github"));
  assert(calls == 4 && tick == 600100);

  for (const auto first : {UpdateSource::primary, UpdateSource::github}) {
    offer.source = first;
    calls = 0;
    const auto corrupt = [&](UpdateSource source, ULONGLONG, Bytes &bytes, std::wstring &etag) {
      assert(bytes.empty() && etag.empty());
      assert((calls++ == 0) == (source == first));
      etag = L"\"bad\"";
      bytes = source == first ? Bytes{3, 2, 1} : good;
    };
    assert(download_from_sources(offer, {}, corrupt, now, sleep) == good && calls == 2);
  }
  calls = 0;
  const auto both_bad = [&](UpdateSource, ULONGLONG, Bytes &bytes, std::wstring &) {
    ++calls;
    bytes = {0, 0, 0};
  };
  try {
    download_from_sources(offer, {}, both_bad, now, sleep);
    assert(false);
  } catch (const UpdateFailure &e) {
    assert(calls == 2 && std::string_view(e.code) == "hash-mismatch");
    assert(std::string_view(e.what()).find("primary") != std::string_view::npos && std::string_view(e.what()).find("github") != std::string_view::npos);
  }
  std::stop_source stop;
  stop.request_stop();
  try {
    download_from_sources(offer, stop.get_token(), both_bad, now, sleep);
    assert(false);
  } catch (const UpdateFailure &e) {
    assert(calls == 2 && std::string_view(e.code) == "cancelled");
  }
}

void test_update_manifest() {
  // Signed with scripts/sign-release.mjs and the pinned primary-2026 key.
  // The hashes describe a one-byte fixture and the version is reserved for this test.
  constexpr std::string_view signed_manifest = R"({
    "keyId": "primary-2026",
    "payload": {
      "seq": 7,
      "schema": 1,
      "expires": "2099-01-01T00:00:00Z",
      "studio": {
        "latest": "0.0.0-test",
        "releases": [{
          "version": "0.0.0-test",
          "path": "studio/0.0.0-test/fixture.zip",
          "bytes": 1,
          "sha256": "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881",
          "md5": "9dd4e461268c8034f5c8564e155c67a6",
          "forced": false,
          "changelog": ["\u6d4b\u8bd5 \ud83d\ude00"]
        }]
      },
      "firmware": {"prime-keys": [], "curva-zero": []}
    },
    "sig": "X/lhM7okGwwt7H9K1+1KCXgrmUM09uCJ7G+086Zump78gMA95n14tfZEk3Ce1PHo++vVQMHaKz/3EYCCUiBBDA=="
  })";
  const auto manifest = parse_update_manifest(signed_manifest);
  assert(manifest.seq == 7);
  const auto &release = manifest.payload.get("studio").get("releases").at(0);
  assert(release.get("path").string() == "studio/0.0.0-test/fixture.zip");

  constexpr auto bad_signature = "Ed25519 清单验签失败";
  const auto envelope = Json::parse(signed_manifest);
  auto tampered = envelope;
  auto altered_release = release;
  altered_release["bytes"] = 2;
  tampered["payload"]["studio"]["releases"] = Array{altered_release};
  assert(rejected([&] { parse_update_manifest(tampered.dump()); }, bad_signature));

  tampered = envelope;
  tampered["payload"]["seq"] = 8;
  assert(rejected([&] { parse_update_manifest(tampered.dump()); }, bad_signature));

  auto wrong_sig = envelope;
  auto signature = envelope.get("sig").string();
  signature.front() = 'Y'; // Change the signature bytes while preserving valid Base64.
  wrong_sig["sig"] = signature;
  assert(rejected([&] { parse_update_manifest(wrong_sig.dump()); }, bad_signature));

  require_update_sequence(manifest.seq, 6);
  require_update_sequence(manifest.seq, 7);
  assert(rejected([&] { require_update_sequence(manifest.seq, 8); }, "清单序号已回退"));

  assert(valid_update_path(release.get("path").string()));
  for (const auto *path : {"../fixture.zip", "studio/../fixture.zip", "/studio/fixture.zip",
                           "https://example.invalid/studio/fixture.zip"})
    assert(!valid_update_path(path));
}

Bytes stored_update_zip(std::string_view name) {
  constexpr uint32_t crc = 0x8cdc1683; // CRC-32 of the single byte 'x'.
  const auto name_size = uint32_t(name.size());
  Bytes zip(30); // Local file header for a stored entry.
  write_le(zip, 0, 0x04034b50, 4);
  write_le(zip, 4, 20, 2);
  write_le(zip, 14, crc, 4);
  write_le(zip, 18, 1, 4);
  write_le(zip, 22, 1, 4);
  write_le(zip, 26, name_size, 2);
  zip.insert(zip.end(), name.begin(), name.end());
  zip.push_back('x');

  const auto central_offset = uint32_t(zip.size());
  Bytes central(46);
  write_le(central, 0, 0x02014b50, 4);
  write_le(central, 4, 20, 2);
  write_le(central, 6, 20, 2);
  write_le(central, 16, crc, 4);
  write_le(central, 20, 1, 4);
  write_le(central, 24, 1, 4);
  write_le(central, 28, name_size, 2);
  zip.insert(zip.end(), central.begin(), central.end());
  zip.insert(zip.end(), name.begin(), name.end());

  Bytes end(22);
  write_le(end, 0, 0x06054b50, 4);
  write_le(end, 8, 1, 2);
  write_le(end, 10, 1, 2);
  write_le(end, 12, uint32_t(zip.size()) - central_offset, 4);
  write_le(end, 16, central_offset, 4);
  zip.insert(zip.end(), end.begin(), end.end());
  return zip;
}

void test_update_zip_paths() {
  namespace fs = std::filesystem;
  const auto root = fs::temp_directory_path() / ("arcdeck-update-zip-" + token());
  const auto staging = root / "staging";
  assert(fs::create_directory(root));
  assert(fs::create_directory(staging));

  for (const auto *name : {"../fixture.txt", "nested/../../fixture.txt", "..\\fixture.txt"}) {
    try {
      extract_update_zip(stored_update_zip(name), staging, {});
      assert(false && "ZIP path traversal was accepted");
    } catch (const UpdateFailure &failure) {
      assert(std::string_view(failure.code) == "invalid-zip");
    }
    assert(fs::is_empty(staging));
    assert(!fs::exists(root / "fixture.txt"));
  }

  extract_update_zip(stored_update_zip("nested/fixture.txt"), staging, {});
  assert(read_file(staging / "nested" / "fixture.txt", 1) == Bytes{'x'});
  fs::remove_all(root);
}

void test_studio_update() {
  namespace fs = std::filesystem;
  assert(studio_artifact("studio/0.1.0-alpha.16/ArcDeckStudio-Setup-0.1.0-alpha.16.exe") == StudioArtifact::installer);
  assert(studio_artifact("studio/setup.ExE") == StudioArtifact::installer);
  assert(studio_artifact("studio/portable.zip") == StudioArtifact::portable_zip);
  assert(studio_artifact("studio/setup.exe.ZIP") == StudioArtifact::portable_zip);
  assert(studio_artifact("studio/setup.exe.bak") == StudioArtifact::unsupported);
  assert(studio_installer_command(LR"(C:\Temp Files\ArcDeckUpdater\abc\ArcDeckStudio-Setup-1.2.3.exe)",
                                  LR"(C:\Users\测试 用户\Programs\ArcDeck Studio)") ==
         LR"("C:\Temp Files\ArcDeckUpdater\abc\ArcDeckStudio-Setup-1.2.3.exe" /SILENT /NORESTART )"
         LR"(/CLOSEAPPLICATIONS /RESTARTAPPLICATIONS /DIR="C:\Users\测试 用户\Programs\ArcDeck Studio")");

  // Exercise the real cache and staging paths without downloading or launching a process.
  const auto root = fs::temp_directory_path() / ("arcdeck studio update " + token());
  const auto install = root / L"ArcDeck Studio";
  const auto portable = root / studio_install_name;
  const auto updater = root / L"ArcDeckUpdater";
  const auto old_data = environment(L"LOCALAPPDATA"), old_temp = environment(L"TEMP");
  assert(fs::create_directory(root));
  assert(SetEnvironmentVariableW(L"LOCALAPPDATA", root.c_str()));
  assert(SetEnvironmentVariableW(L"TEMP", root.c_str()));
  fs::create_directories(app_data() / L"cache");
  write_update_atomic(app_data() / L"update-state.json", R"({"seq":1,"hash":"test"})");
  UpdateOffer offer{UpdateSource::primary, 1, UINT64_MAX, "test", "studio", {}};
  const auto cache = [&](const char *path, const Bytes &bytes) {
    offer.release = Object{{"version", "999.0.0"}, {"path", path}, {"bytes", bytes.size()}, {"sha256", sha256(bytes)}};
    write_file(update_artifact_cache(offer), bytes);
  };
  const auto expect_failure = [&](const Path &dir, std::string_view code) {
    std::stop_source stop;
    try {
      stage_studio_update(dir, offer, stop.get_token(), [&](std::string_view stage, size_t, size_t) {
        if (stage != "restart") return;
        const auto entry = fs::directory_iterator(updater);
        assert(entry != fs::directory_iterator());
        const auto directory = entry->path();
        assert(valid_update_token(directory.filename().string()));
        assert(file_text(directory / L"ArcDeckStudio-Setup-999.0.0.exe", 2) == "MZ");
        stop.request_stop();
      });
      assert(false && "Studio update launched unexpectedly");
    } catch (const UpdateFailure &failure) {
      assert(failure.code == code);
    }
  };
  fs::create_directory(install);
  cache("studio/setup.EXE", {'M', 'Z'});
  assert(update_artifact_cache(offer).extension() == L".exe");
  expect_failure(install, "install-location");
  write_file(install / studio_executable, Bytes{'M', 'Z'});
  const auto untouched = update_sibling(install, L".new");
  fs::create_directory(untouched);
  write_file(updater, Bytes{'x'});
  expect_failure(install, "updater-start");
  assert(file_text(updater, 1) == "x");
  fs::remove(updater);
  expect_failure(install, "cancelled");
  assert(fs::is_directory(untouched));
  assert(fs::is_empty(updater));
  cache("studio/setup.exe", {});
  expect_failure(install, "invalid-installer");
  cache("studio/setup.exe", {'M'});
  expect_failure(install, "invalid-installer");
  cache("studio/setup.exe", {'P', 'K'});
  expect_failure(install, "invalid-installer");
  cache("studio/setup.msi", {'M', 'Z'});
  expect_failure(install, "invalid-artifact");

  cache("studio/portable.zip", stored_update_zip("incomplete.txt"));
  assert(update_artifact_cache(offer).extension() == L".zip");
  expect_failure(install, "install-location");
  fs::create_directory(portable);
  expect_failure(portable, "invalid-zip");
  assert(!fs::exists(update_sibling(portable, L".new")));

  assert(SetEnvironmentVariableW(L"TEMP", old_temp.empty() ? nullptr : old_temp.c_str()));
  assert(SetEnvironmentVariableW(L"LOCALAPPDATA", old_data.empty() ? nullptr : old_data.c_str()));
  fs::remove_all(root);
}

Array curva_reverse_endpoints() {
  Array map;
  for (size_t i = 0; i < 34; ++i) map.emplace_back(i);
  std::swap(map[0], map[33]);
  return map;
}

Bytes management_packet(uint8_t cmd, uint8_t seq, const Bytes &payload, uint16_t fixture_crc) {
  Bytes packet{'C', 'V', 1, cmd, seq};
  append_le(packet, uint32_t(payload.size()), 2);
  packet.insert(packet.end(), payload.begin(), payload.end());
  append_le(packet, fixture_crc, 2); // Precomputed CRC-16/CCITT-FALSE after 'CV'.
  return packet;
}

void test_curva_telemetry() {
  constexpr size_t zones = 34;
  Bytes telemetry(20 + 13 * zones + 8);
  telemetry[0] = 2;
  telemetry[1] = 1;
  telemetry[3] = 9;
  write_le(telemetry, 4, 0x80000004, 4);
  write_le(telemetry, 8, 3, 4);
  write_le(telemetry, 12, 0xf0000001, 4);
  write_le(telemetry, 16, 65432, 4);
  write_le(telemetry, 20 + 4 * 33, 10000 * 256 + 16, 4);
  write_le(telemetry, 20 + 4 * (zones + 33), uint32_t(-129), 4);
  write_le(telemetry, 20 + 4 * (2 * zones + 33), 9900 * 256, 4);
  write_le(telemetry, 20, 1234 * 256, 4);

  Bytes frame{'C', 'V', 1, 0x9e, 9, 0xd7, 1, 0};
  frame.insert(frame.end(), telemetry.begin(), telemetry.end());
  append_le(frame, 0xb73c, 2); // CRC-16/CCITT-FALSE of the fixture after 'CV'.
  auto pending = frame;
  pending.back() ^= 1;
  pending.insert(pending.end(), {'X', 'C'});
  assert(!take_management_frame(pending) && pending == Bytes{'C'});
  pending.insert(pending.end(), frame.begin() + 1, frame.begin() + 300);
  assert(!take_management_frame(pending) && pending.size() == 300);
  pending.insert(pending.end(), frame.begin() + 300, frame.end());
  const auto reply = take_management_frame(pending);
  assert(reply && reply->cmd == 0x9e && reply->seq == 9 && pending.empty());
  assert(reply->payload.size() == telemetry.size() + 1 && reply->payload.front() == 0);
  assert(std::ranges::equal(std::span(reply->payload).subspan(1), telemetry));

  const auto map = curva_reverse_endpoints();
  const auto decoded = decode_curva_telemetry(std::span(reply->payload).subspan(1), map);
  const auto &status = decoded.status;
  assert(decoded.confirmed && status.object().size() == 13 && status.get("faultCodes").null());
  assert(status.get("mode").integer() == 2 && status.get("haveBase").boolean() &&
         !status.get("calibrating").boolean());
  assert(status.get("faultZones").dump() == "[2,31,32,33]");
  assert(status.get("gap8ms").integer() == 0xf0000001 && status.get("gap100ms").integer() == 65432);
  assert(status.get("base").array().size() == zones && status.get("d").array().size() == zones &&
         status.get("refBase").array().size() == zones);
  assert(status.get("base").at(0).number() == 10000.0625 &&
         status.get("base").at(33).number() == 1234 &&
         status.get("d").at(0).number() == -129 / 256.0 &&
         status.get("refBase").at(0).number() == 9900);
  constexpr std::array<uint8_t, 17> packed_codes{0x00, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x30, 0x41};
  auto extended = telemetry;
  extended.insert(extended.end(), packed_codes.begin(), packed_codes.end());
  Bytes ext_payload{0};
  ext_payload.insert(ext_payload.end(), extended.begin(), extended.end());
  auto ext_packet = management_packet(0x9e, 10, ext_payload, 0x6196);
  const auto ext_reply = take_management_frame(ext_packet);
  assert(ext_reply && ext_reply->cmd == 0x9e && ext_reply->seq == 10 && ext_packet.empty());
  assert(ext_reply->payload.size() == 488 && ext_reply->payload.front() == 0);
  const auto decoded_ext = decode_curva_telemetry(std::span(ext_reply->payload).subspan(1), map);
  auto expected = status;
  Array codes(zones, Json(0));
  codes[2] = 2;
  codes[31] = 3;
  codes[32] = 1;
  codes[33] = 4;
  expected["faultCodes"] = codes;
  assert(decoded_ext.confirmed && decoded_ext.status.dump() == expected.dump());

  assert(status.get("stage").null() && status.get("isolatedPhysMask").null() &&
         status.get("isolatedZones").null());
  auto boot = extended;
  boot.insert(boot.end(), {5, 1, 0, 0, 0, 3}); // CH0, CH32, CH33
  constexpr auto caps = curva_boot_cal | curva_extended_telemetry;
  assert(boot.size() == 493);
  const auto isolated = decode_curva_telemetry(boot, map, caps).status;
  assert(isolated.get("stage").integer() == 5 && isolated.get("isolatedPhysMask").string() == "12884901889");
  assert(isolated.get("isolatedZones").dump() == "[0,32,33]");
  boot.back() = 2;
  assert(decode_curva_telemetry(boot, map, caps).status.get("isolatedZones").dump() == "[0,33]");
  boot[488] = 0;
  assert(decode_curva_telemetry(boot, map, caps).status.get("isolatedZones").dump() == "[0]");
  assert(rejected([&] { decode_curva_telemetry(boot, map, 7); }));
  assert(rejected([&] { decode_curva_telemetry(extended, map, caps); }));
  assert(rejected([&] { decode_curva_telemetry(std::span(boot).first(492), map, caps); }));
  constexpr auto weak_caps = caps | curva_weak_boost;
  assert(curva_telemetry_view(0) == 0 && curva_telemetry_view(1) == 2 &&
         curva_telemetry_view(caps) == 6 && curva_telemetry_view(weak_caps) == 14);
  auto weak = boot;
  weak.insert(weak.end(), {1, 0, 0, 0, 1, 0, 0, 0, 0, 2});
  auto enhanced = decode_curva_telemetry(weak, map, weak_caps).status;
  assert(enhanced.get("weakMask").string() == "4294967297");
  assert(enhanced.get("weakZones").dump() == "[0,32]");
  assert(enhanced.get("weakBoostMask").string() == "8589934592");
  assert(enhanced.get("weakBoostZones").dump() == "[33]");
  assert(enhanced.get("isolatedZones").dump() == "[0]");
  assert(rejected([&] { decode_curva_telemetry(weak, map, caps); }));
  assert(rejected([&] { decode_curva_telemetry(boot, map, weak_caps); }));
  for (size_t pos : {492, 497, 502}) {
    auto bad = weak;
    bad[pos] = 4;
    assert(rejected([&] { decode_curva_telemetry(bad, map, weak_caps); }));
  }
  Json toggle = Object{{"zone", 32}, {"enabled", false}};
  assert(rejected([&] { curva_weak_request(caps, toggle); }));
  assert(curva_weak_request(weak_caps, toggle) == Bytes({32, 0}));
  toggle["enabled"] = true;
  assert(curva_weak_request(weak_caps, toggle) == Bytes({32, 1}));
  toggle["enabled"] = nullptr;
  assert(curva_weak_request(weak_caps, toggle) == Bytes({32, 2}));
  toggle["zone"] = 34;
  assert(rejected([&] { curva_weak_request(weak_caps, toggle); }));
  boot[487] = 7;
  assert(rejected([&] { decode_curva_telemetry(boot, map, caps); }));
  boot[487] = 6;
  boot.back() = 4;
  assert(rejected([&] { decode_curva_telemetry(boot, map, caps); }));

  // No legacy/reduced-capability command probes and no fallback to an
  // ordinary zero drift (which would mis-handle a latched touch).
  for (const auto caps : {0u, 1u, 2u, 3u, 4u, 6u}) {
    assert(curva_calibration_request(caps, false) == Bytes{1});
    assert(rejected([&] { curva_calibration_request(caps, true); }));
  }
  assert(curva_calibration_request(7, true) == (Bytes{1, 1}));
  assert(!decoded.rebuild && !decoded_ext.interrupted);
  assert(curva_calibration_confirmed(decoded, false));
  assert(rejected([&] { curva_calibration_confirmed(decoded_ext, true); }));
  auto rebuild = Bytes(extended.size());
  rebuild[0] = 2;
  rebuild[1] = 1;
  rebuild[3] = 16;
  const auto check = [&] {
    return curva_calibration_confirmed(decode_curva_telemetry(rebuild, map), true);
  };
  assert(!check());
  rebuild[3] = 16 | 8;
  assert(check());
  rebuild.back() = 1;
  assert(rejected(check));
  rebuild.back() = 0;
  rebuild[4] = 1;
  assert(rejected(check));
  rebuild[4] = 0;
  rebuild[3] = 16 | 32;
  assert(rejected(check));
  rebuild[3] = 16 | 8;
  rebuild[2] = 1;
  assert(rejected(check));
  rebuild[2] = 0;
  rebuild[0] = 0;
  assert(rejected(check));
  assert(rejected([&] { decode_curva_telemetry(std::span(extended).first(extended.size() - 1), map); }));
  extended.back() = 0x51;
  assert(rejected([&] { decode_curva_telemetry(extended, map); }));
  assert(rejected([&] { decode_curva_telemetry(std::span(telemetry).first(telemetry.size() - 1), map); }));
  telemetry[8] |= 4;
  assert(rejected([&] { decode_curva_telemetry(telemetry, map); }));
}

void test_curva_optical() {
  Json info = Object{{"product", "Curva RP2040-Zero"}, {"psocLink", 1}, {"inputPresenceMask", 16383}};
  assert(curva_optical_supported("curva", info, 15));
  assert(!curva_optical_supported("curva", info, 7));
  assert(!curva_optical_supported("curva", info, 8));
  assert(!curva_optical_supported("prime-combo", info, 15));
  assert(!curva_optical_supported("curva", Object{}, 15));
  info["inputPresenceMask"] = 1023;
  assert(!curva_optical_supported("curva", info, 15));
  assert(curva_optical_request(Object{{"mask", 0}}) == (Bytes{0xc1, 0}));
  for (unsigned mask : {1u, 2u, 4u, 8u, 16u, 32u, 64u, 128u, 255u}) {
    assert(curva_optical_request(Object{{"mask", mask}, {"rested", true}}) == (Bytes{0xc1, uint8_t(mask)}));
    assert(rejected([&] { curva_optical_request(Object{{"mask", mask}}); }));
    assert(rejected([&] { curva_optical_request(Object{{"mask", mask}, {"rested", false}}); }));
  }
  for (unsigned mask : {3u, 127u, 256u, 0x3fffu})
    assert(rejected([&] { curva_optical_request(Object{{"mask", mask}, {"rested", true}}); }));
  const auto good = decode_curva_optical(Bytes{1, 255, 7, 3, 3, 1, 2, 0}, 255);
  assert(good.get("present").integer() == 1 && good.get("verified").integer() == 3);
  assert(!good.get("paused").boolean() && good.get("floating").integer() == 2);
  for (const auto &bad : {Bytes{}, Bytes{2, 1, 0, 0, 0, 0, 0, 0}, Bytes{1, 2, 0, 0, 0, 0, 0, 0},
                          Bytes{1, 1, 1, 1, 1, 1, 1, 0}, Bytes{1, 1, 0, 0, 0, 1, 0, 0},
                          Bytes{1, 1, 0, 0, 0, 0, 0, 2}})
    assert(rejected([&] { decode_curva_optical(bad, 1); }));
}

void test_curva_stream() {
  constexpr size_t prefix = 164, peak = prefix + 7, range = peak + 68;
  // cmd2 and the 0x40 stream share a 164-byte prefix. The last two touch
  // zones and all six existing flags must survive every main-key mask.
  const auto caps = management_capabilities(Object{{"capMask", 119}});
  assert(curva_button_presence == 64 && (caps & curva_button_presence));
  Bytes wire(307);
  write_le(wire, 20, 0x3f24, 2);
  for (unsigned mask = 0; mask < 256; ++mask) {
    wire[22] = 0x3f | (mask & 0xc0);
    wire[163] = uint8_t((mask << 2) | (mask & 3));
    auto bytes = std::span(wire).first(prefix);
    const auto state = decode_snapshot(bytes, caps);
    assert(state.get("buttonPresenceMask").integer() == (0x3f00u | mask));
    assert(state.get("buttons").integer() == 0x3f24);
    assert(state.get("game").boolean() && state.get("dirty").boolean() &&
           state.get("calibrated").boolean() && state.get("maintenance").boolean() &&
           state.get("linkDirty").boolean());
    assert(state.get("active").at(32).boolean() == bool(mask & 1));
    assert(state.get("active").at(33).boolean() == bool(mask & 2));
    assert(decode_snapshot(bytes, 63).get("buttonPresenceMask").null());
  }
  assert(decode_snapshot(Bytes(prefix)).get("buttonPresenceMask").null());
  assert(decode_snapshot(Bytes(prefix), caps).get("buttonPresenceMask").integer() == 0x3f00);
  assert(rejected([&] { decode_snapshot(Bytes(prefix - 1), caps); }));
  Bytes snapshot(307);
  write_le(snapshot, 4, 1200, 4); // Lifetime frame count in the legacy prefix.
  write_le(snapshot, prefix, 1, 4);
  write_le(snapshot, prefix + 4, 6, 2);
  snapshot[prefix + 6] = 1;
  write_le(snapshot, peak, 234, 2);
  write_le(snapshot, peak + 2 * 33, 1234, 2);
  write_le(snapshot, range + 2 * 33, 456, 2);
  auto later = snapshot;
  write_le(later, prefix, 3, 4); // A missing window must surface as a gap.
  later[prefix + 6] = 0;
  const auto first_packet = management_packet(0x40, 0, snapshot, 0x1635);
  const auto reply_packet = management_packet(0x9e, 9, {0, 0x42}, 0x2a3a);
  const auto last_packet = management_packet(0x40, 0, later, 0x348d);

  Bytes pending(first_packet.begin(), first_packet.begin() + 250);
  assert(!take_management_frame(pending) && pending.size() == 250);
  pending.insert(pending.end(), first_packet.begin() + 250, first_packet.end());
  pending.insert(pending.end(), reply_packet.begin(), reply_packet.end());
  pending.insert(pending.end(), last_packet.begin(), last_packet.end());
  ManagementStream batch;
  auto first = take_management_frame(pending);
  assert(first && first->cmd == 0x40 && first->seq == 0 && first->payload == snapshot);
  batch.push(std::move(first->payload), 10);
  auto reply = take_management_frame(pending);
  assert((reply && reply->cmd == 0x9e && reply->seq == 9 && reply->payload == Bytes{0, 0x42}));
  auto last = take_management_frame(pending);
  assert(last && last->cmd == 0x40 && last->seq == 0 && last->payload == later && pending.empty());
  batch.push(std::move(last->payload), 11);
  assert(!batch.gap && batch.received_at == 11);

  assert(decode_snapshot(std::span(snapshot).first(prefix)).get("frames").integer() == 1200);
  Bytes flags(prefix);
  flags[22] = 16;
  assert(decode_snapshot(flags).get("linkDirty").null()); // No support bit.
  flags[22] = 32 | 4;
  assert(!decode_snapshot(flags).get("linkDirty").boolean() && decode_snapshot(flags).get("dirty").boolean());
  flags[22] = 32 | 16;
  assert(decode_snapshot(flags).get("linkDirty").boolean() && !decode_snapshot(flags).get("dirty").boolean());
  const auto map = curva_reverse_endpoints();
  CurvaStream stream;
  const auto decoded = stream.ingest(batch, map);
  const auto &frames = decoded.get("frames");
  assert(decoded.get("gap").boolean() && frames.array().size() == 2);
  assert(frames.at(0).get("seq").integer() == 1 && frames.at(0).get("samples").integer() == 6);
  assert(frames.at(0).get("valid").boolean() && !frames.at(1).get("valid").boolean());
  assert(frames.at(1).get("seq").integer() == 3);
  assert(frames.at(0).get("peak").at(0).integer() == 1234 && frames.at(0).get("peak").at(33).integer() == 234);
  assert(frames.at(0).get("range16").at(0).integer() == 456 && frames.at(0).get("range16").at(33).integer() == 0);

  ManagementStream followup;
  followup.push(later, 12); // Duplicate sequence.
  followup.push(Bytes(prefix), 13); // Legacy snapshot has no extended window.
  const auto skipped = stream.ingest(followup, map);
  assert(skipped.get("gap").boolean() && skipped.get("frames").array().empty());
  ManagementStream restarted;
  restarted.push(snapshot, 14);
  const auto reset = stream.ingest(restarted, map);
  assert(reset.get("generation").integer() == decoded.get("generation").integer() + 1);
  assert(reset.get("gap").boolean() && reset.get("frames").array().size() == 1);

  ManagementStream overflow;
  for (size_t i = 0; i <= ManagementStream::capacity; ++i) {
    write_le(snapshot, prefix, uint32_t(i + 1), 4);
    overflow.push(snapshot, i);
  }
  assert(overflow.gap && overflow.frames.size() == ManagementStream::capacity);
  assert(le(overflow.frames.front(), prefix, 4) == 2);
  assert(le(overflow.frames.back(), prefix, 4) == ManagementStream::capacity + 1);
  assert(overflow.received_at == ManagementStream::capacity);
}

void test_mai2_button_latch() {
  GameButtons buttons;
  buttons.set(0, 0x02, 0x15); // P1 key, select, test and coin.
  buttons.set(0, 0, 0);
  buttons.set(1, 0x80, 0x22); // P2 key, select and service.
  buttons.set(1, 0, 0);
  buttons.poll();
  assert(buttons.players[0] == 0x102 && buttons.players[1] == 0x180 && buttons.operators == 7);
  buttons.poll();
  assert(buttons.players[0] == 0 && buttons.players[1] == 0 && buttons.operators == 0);

  buttons.set(0, 1, 4);
  buttons.poll();
  assert(buttons.players[0] == 1 && buttons.operators == 4);
  buttons.set(1, 0, 4);
  buttons.poll(4);
  assert(buttons.players[0] == 1 && buttons.operators == 0);
  buttons.set(0, 0, 0);
  buttons.set(1, 0, 0);
  buttons.set(1, 0, 4); // The keyboard still holds the shared coin input.
  buttons.poll(4);
  assert(buttons.players[0] == 0 && buttons.operators == 0);
  buttons.set(1, 0, 0);
  buttons.poll();
  buttons.set(1, 8, 4);
  buttons.set(1, 0, 0);
  buttons.poll();
  assert(buttons.players[1] == 8 && buttons.operators == 4);

  buttons.set(1, 8, 4);
  buttons.clear(1); // Disconnect clears both pending edges and current levels.
  buttons.poll();
  assert(buttons.players[1] == 0 && buttons.operators == 0);
}

Bytes fake_uf2(unsigned kind) {
  Bytes image(1024), meta(64);
  const std::string_view magic("ARCDECKFWv1\0", 12);
  std::copy(magic.begin(), magic.end(), meta.begin());
  write_le(meta, 12, 64, 2);
  write_le(meta, 14, kind, 2);
  write_le(meta, 16, kind == 1 ? 15 : 14, 4);
  const std::string_view target = kind == 1 ? "arcdeck-curva-zero-v1" : "arcdeck-prime-keys-v1";
  std::copy(target.begin(), target.end(), meta.begin() + 20);
  meta[44] = '1';
  uint32_t crc = UINT32_MAX;
  for (size_t i = 0; i < 60; ++i) {
    crc ^= meta[i];
    for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  write_le(meta, 60, ~crc, 4);
  for (unsigned i = 0; i < 2; ++i) {
    const size_t base = i * 512;
    const std::array<uint32_t, 8> header{
      0x0a324655, 0x9e5d5157, 0x2000, 0x10000000 + 256 * i, 256, i, 2, 0xe48bff56};
    for (size_t j = 0; j < header.size(); ++j) write_le(image, base + j * 4, header[j], 4);
    write_le(image, base + 508, 0x0ab16f30, 4);
  }
  std::copy_n(meta.begin(), 16, image.begin() + 32 + 240);
  std::copy(meta.begin() + 16, meta.end(), image.begin() + 512 + 32);
  return image;
}

struct PrimeScript {
  struct Command { uint8_t opcode; Bytes payload, reply; };
  std::deque<Command> commands;

  void expect(uint8_t opcode, Bytes payload, Bytes reply) {
    commands.push_back({opcode, std::move(payload), std::move(reply)});
  }

  PrimeControls controls() {
    return PrimeControls([this](uint8_t opcode, std::span<const uint8_t> payload) {
      assert(!commands.empty());
      auto command = std::move(commands.front());
      commands.pop_front();
      assert(command.opcode == opcode && std::ranges::equal(command.payload, payload));
      return command.reply;
    }, std::chrono::milliseconds(0));
  }

  void zone_reads(bool mismatch = false) {
    Bytes thresholds(35, 40), gates(35, 5), gains(35, 20);
    thresholds[0] = gates[0] = gains[0] = 0x80;
    if (mismatch) {
      thresholds[2] = 41;
      gains[34] = 21;
    }
    expect(0x41, {}, std::move(thresholds));
    expect(0x49, {}, std::move(gates));
    expect(0x4a, {}, std::move(gains));
  }

  void zone_filter_read(bool mismatch = false) {
    Bytes filter(35, 3);
    filter[0] = 0x80;
    if (mismatch) filter[18] = 4;
    expect(0x54, {}, std::move(filter));
  }

  void acc_lut_reads(bool mismatch = false) {
    for (uint8_t half = 0; half < 2; ++half) {
      Bytes lut{0x80, half};
      for (int i = 0; i < 17; ++i) {
        lut.push_back(1);
        lut.push_back(mismatch && half == 1 && i == 16 ? 7 : 8);
      }
      expect(0x57, {half}, std::move(lut));
    }
  }

  void a_delay_read(uint16_t zone0 = 16, uint16_t zone3 = 16) {
    Bytes delays(17);
    delays[0] = 0x80;
    for (size_t i = 0; i < 8; ++i) delays[1 + 2 * i] = 16;
    write_le(delays, 1, zone0, 2);
    write_le(delays, 7, zone3, 2);
    expect(0x5b, {}, std::move(delays));
  }

  void advanced_reads(Bytes base_tune, Bytes acc_half0, uint16_t delay0 = 16) {
    expect(0x50, {}, {0x80, 0, 0, 0, 0});
    expect(0x51, {}, {0x80, 3});
    expect(0x55, {0xff}, {0x80, 0});
    expect(0x4d, {0xff}, {0x80, 1});
    Bytes recipe(20);
    recipe[0] = 0x80;
    recipe[2] = 19;
    expect(0x4f, {0}, std::move(recipe));
    expect(0x4b, {}, {0x80, 1, 1, 0, 0});
    expect(0x59, {}, std::move(base_tune));
    if (acc_half0.empty()) acc_lut_reads();
    else expect(0x57, {0}, std::move(acc_half0));
    a_delay_read(delay0);
    zone_filter_read();
  }

  void save_attempt() {
    expect(0x44, {}, {0x80});
    expect(0x45, {}, {0x80});
  }

  void snapshot(bool mismatch = false, uint16_t delay0 = 16) {
    zone_reads(mismatch);
    expect(0x4d, {0xff}, {0x80, uint8_t(!mismatch)});
    expect(0x4b, {}, {0x80, 1, uint8_t(mismatch ? 2 : 1), 0, 0});
    zone_filter_read(mismatch);
    acc_lut_reads(mismatch);
    a_delay_read(delay0, mismatch ? 17 : 16);
  }

  void repair() {
    expect(0x43, {1, 40}, {0x80, 1, 40});
    expect(0x5a, {3, 16, 0}, {0x80, 3, 16, 0, 0, 0});
    expect(0x53, {17, 3}, {0x80, 17, 3});
    expect(0x48, {33, 5, 20}, {0x80, 33, 5, 20});
    expect(0x56, {33, 1, 8}, {0x80, 33, 1, 8, 0, 0});
    expect(0x4d, {1}, {0x80, 1});
    expect(0x4b, {1, 1}, {0x80, 1, 1, 0, 0});
  }
};

void test_prime_controls() {
  for (const bool always_mismatch : {false, true}) {
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.snapshot();
    prime.save_attempt();
    prime.snapshot(true);
    prime.repair();
    prime.save_attempt();
    prime.snapshot(always_mismatch);
    if (always_mismatch) {
      prime.repair();
      prime.save_attempt();
      prime.snapshot(true);
    }
    prime.zone_reads(always_mismatch);

    auto controls = prime.controls();
    if (always_mismatch) {
      assert(rejected([&] { controls.handle("prime-save", {}); }, "已停止擦写 Flash"));
    } else assert(controls.handle("prime-save", {}).boolean());
    const auto after = controls.handle("prime-read", {});
    assert(after.get("dirty").boolean() == always_mismatch);
    assert(after.get("persistedState").string() == (always_mismatch ? "dirty" : "saved"));
    assert(prime.commands.empty());
  }
  {
    // P2-04: connect -> unknown, RAM apply -> dirty, RELOAD -> saved.
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.zone_reads();
    prime.expect(0x43, {0, 40}, {0x80, 0, 40});
    prime.zone_reads();
    prime.expect(0x45, {}, {0x80});
    prime.zone_reads();

    auto controls = prime.controls();
    const auto fresh = controls.handle("prime-read", {});
    assert(fresh.get("persistedState").string() == "unknown" && !fresh.get("dirty").boolean());
    const auto applied = controls.handle("prime-zone-apply",
      Object{{"zones", Array{Object{{"index", 0}, {"threshold", 40}}}}, {"save", false}});
    assert(applied.get("persistedState").string() == "dirty" && applied.get("dirty").boolean());
    const auto reloaded = controls.handle("prime-reload", {});
    assert(reloaded.get("persistedState").string() == "saved" && !reloaded.get("dirty").boolean());
    assert(prime.commands.empty());
  }
  {
    // P1-02: an A-zone delay applied to RAM that does not survive SAVE+RELOAD
    // must fail the save and keep the session dirty, never report success.
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.expect(0x5a, {0, 32, 0}, {0x80, 0, 32, 0, 0, 0});
    prime.advanced_reads({0x82}, {}, 32);
    prime.snapshot(false, 32); // prime-save: read_zones() + RAM snapshot.
    for (unsigned attempt = 1; attempt <= 3; ++attempt) {
      prime.save_attempt();
      prime.snapshot(false, 16); // Flash kept the old delay.
      if (attempt < 3) prime.expect(0x5a, {0, 32, 0}, {0x80, 0, 32, 0, 0, 0});
    }
    prime.zone_reads();

    auto controls = prime.controls();
    Array delays(8);
    delays[0] = 32;
    const auto applied = controls.handle("prime-advanced-apply", Object{{"key", "aDelay"}, {"value", delays}});
    assert(applied.get("aDelay").at(0).integer() == 32 && applied.get("persistedState").string() == "dirty");
    assert(rejected([&] { controls.handle("prime-save", {}); }, "已停止擦写 Flash"));
    const auto after = controls.handle("prime-read", {});
    assert(after.get("dirty").boolean() && after.get("persistedState").string() == "dirty");
    assert(prime.commands.empty());
  }
  {
    // P1-02: a delay 0x5B cannot report (16-byte reply) is re-read through 0x5A.
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.expect(0x5a, {7, 32, 0}, {0x80, 7, 32, 0, 0, 0});
    Bytes short_delays(16);
    short_delays[0] = 0x80;
    prime.expect(0x50, {}, {0x80, 0, 0, 0, 0});
    prime.expect(0x51, {}, {0x80, 3});
    prime.expect(0x55, {0xff}, {0x80, 0});
    prime.expect(0x4d, {0xff}, {0x80, 1});
    Bytes recipe(20);
    recipe[0] = 0x80;
    recipe[2] = 19;
    prime.expect(0x4f, {0}, std::move(recipe));
    prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});
    prime.expect(0x59, {}, {0x82});
    prime.acc_lut_reads();
    prime.expect(0x5b, {}, short_delays);
    prime.zone_filter_read();
    prime.expect(0x5a, {7}, {0x80, 7, 32, 0, 0, 0}); // set_advanced readback fallback.
    const auto delay_capture = [&](uint8_t zone7) {
      prime.expect(0x4d, {0xff}, {0x80, 1});
      prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});
      prime.zone_filter_read();
      prime.acc_lut_reads();
      prime.expect(0x5b, {}, short_delays);
      prime.expect(0x5a, {7}, {0x80, 7, zone7, 0, 0, 0});
    };
    prime.zone_reads();
    delay_capture(32);
    prime.save_attempt();
    prime.zone_reads();
    delay_capture(32);
    prime.zone_reads();

    auto controls = prime.controls();
    Array delays(8);
    delays[7] = 32;
    controls.handle("prime-advanced-apply", Object{{"key", "aDelay"}, {"value", delays}});
    assert(controls.handle("prime-save", {}).boolean());
    assert(controls.handle("prime-read", {}).get("persistedState").string() == "saved");
    assert(prime.commands.empty());
  }
  {
    // P2-05: firmware without the optional ACC LUT / base tune degrades those
    // fields to null and still reports the readable A-zone delays.
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.advanced_reads({0x81}, {0x82}, 120);
    const auto result = prime.controls().handle("prime-advanced-read", {});
    assert(result.get("accLut").null() && result.get("baseTune").null());
    assert(result.get("aDelay").array().size() == 8 && result.get("aDelay").at(0).integer() == 120);
    assert(result.get("aDelay").at(7).integer() == 16 && result.get("zoneFilter").at(0).integer() == 3);
    assert(result.get("persistedState").string() == "unknown");
    assert(prime.commands.empty());
  }
  {
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.snapshot();
    prime.save_attempt();
    prime.zone_reads();
    prime.expect(0x4d, {0xff}, {0x80, 1});
    prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});
    prime.zone_filter_read();
    prime.expect(0x57, {0}, {0x80});

    auto controls = prime.controls();
    assert(rejected([&] { controls.handle("prime-save", {}); }, "应答长度不匹配"));
    assert(prime.commands.empty());
  }
  {
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.expect(0x43, {0, 40}, {0x80, 0, 40});
    prime.zone_reads();
    prime.expect(0x4d, {0xff}, {0x80, 1});
    prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});
    prime.expect(0x54, {}, {0x82});
    prime.expect(0x57, {0}, {0x82});
    prime.expect(0x5b, {}, {0x82});
    prime.save_attempt();
    prime.zone_reads();
    prime.expect(0x4d, {0xff}, {0x80, 1});
    prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});

    auto controls = prime.controls();
    const auto result = controls.handle("prime-zone-apply",
      Object{{"zones", Array{Object{{"index", 0}, {"threshold", 40}}}}, {"save", true}});
    assert(!result.get("dirty").boolean() && result.get("thresholds").at(0).integer() == 40);
    assert(prime.commands.empty());
  }
  {
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 1});
    prime.zone_reads();
    prime.expect(0x4d, {0xff}, {0x80, 1});
    prime.save_attempt();
    prime.expect(0x41, {}, {0x81});
    prime.zone_reads();

    auto controls = prime.controls();
    assert(rejected([&] { controls.handle("prime-save", {}); }, "PRIME 拒绝了参数"));
    assert(controls.handle("prime-read", {}).get("dirty").boolean());
    assert(prime.commands.empty());
  }
  {
    PrimeScript prime;
    prime.expect(0x21, {}, {0x80, 4, 28});
    prime.expect(0x50, {}, {0x80, 0, 0, 0, 0});
    prime.expect(0x51, {}, {0x80, 3});
    prime.expect(0x55, {0xff}, {0x80, 0});
    prime.expect(0x4d, {0xff}, {0x80, 1});
    Bytes recipe(20);
    recipe[0] = 0x80;
    recipe[2] = 19;
    prime.expect(0x4f, {0}, std::move(recipe));
    prime.expect(0x4b, {}, {0x80, 1, 1, 0, 0});
    prime.expect(0x59, {}, {0x82});
    prime.acc_lut_reads();
    prime.expect(0x5b, {}, {0x82});
    prime.zone_filter_read();

    const auto result = prime.controls().handle("prime-advanced-read", {});
    assert(result.get("baseTune").null());
    assert(result.get("aDelay").array().size() == 8);
    for (const auto &delay : result.get("aDelay").array()) assert(delay.null());
    assert(result.get("accLut").array().size() == 34 && result.get("zoneFilter").at(0).integer() == 3);
    assert(result.get("filterShift").integer() == 3);
    assert(prime.commands.empty());
  }
}
}

int main() {
  test_update_manifest();
  test_firmware_offer();
  test_close_guard();
  test_cabinet_layout();
  test_flash_settings();
  test_download_sources();
  test_update_zip_paths();
  test_studio_update();
  test_curva_telemetry();
  test_curva_stream();
  test_curva_optical();
  test_mai2_button_latch();
  const auto unicode = Json::parse(R"({"a":"测试\u0020\uD83D\uDE00","b":[true,null,1.25]})");
  assert(Json::parse(unicode.dump()).dump() == unicode.dump());
  assert(rejected([] { Json::parse(R"({"x":1,"x":2})"); }));
  // Raw (unescaped) string bytes must be well-formed UTF-8.
  assert(Json::parse("\"\xe6\xb5\x8b\xf0\x9f\x98\x80\"").string() == "\xe6\xb5\x8b\xf0\x9f\x98\x80");
  for (const char *bad : {"\"\x80\"", "\"\xc0\xaf\"", "\"\xc1\xbf\"", "\"\xe0\x80\xaf\"", "\"\xed\xa0\x80\"",
                          "\"\xf0\x80\x80\xaf\"", "\"\xf4\x90\x80\x80\"", "\"\xf5\x80\x80\x80\"", "\"\xff\"",
                          "\"\xe6\xb5\"", "\"\xe6\x41\x8b\"", "{\"\xe6\":1}"})
    assert(rejected([&] { Json::parse(bad); }, "JSON"));
  assert(rejected([] { Json::parse(R"("\uDC00")"); }));

  for (const unsigned kind : {1, 2}) {
    auto image = fake_uf2(kind);
    assert(inspect_uf2(image).get("targetKind").integer() == kind);
    auto damaged = image;
    damaged[512 + 32 + 17] ^= 1;
    assert(rejected([&] { inspect_uf2(damaged); }));
    damaged = image;
    write_le(damaged, 512 + 12, 0x101fe000, 4);
    assert(rejected([&] { inspect_uf2(damaged); }));
  }
  // Standard RP2040 ROM RPI-RP2 volume: only INFO_UF2.TXT + INDEX.HTM (no CURRENT.UF2).
  const auto drive = std::filesystem::temp_directory_path() / ("arcdeck-bootsel-" + token());
  std::filesystem::create_directories(drive);
  const std::string rom_info = "UF2 Bootloader v3.0\r\nModel: Raspberry Pi RP2\r\nBoard-ID: RPI-RP2\r\n";
  write_file(drive / L"INFO_UF2.TXT", {reinterpret_cast<const uint8_t *>(rom_info.data()), rom_info.size()});
  const std::string rom_index = "<meta http-equiv=\"refresh\" content=\"0;URL='https://raspberrypi.com/'\"/>";
  write_file(drive / L"INDEX.HTM", {reinterpret_cast<const uint8_t *>(rom_index.data()), rom_index.size()});
  assert(installed_target_kind(drive) == 0);
  assert(bootsel_gate(1, 1, installed_target_kind(drive)) == FlashGate::write);
  assert(bootsel_gate(2, 1, installed_target_kind(drive)) == FlashGate::block);
  assert(bootsel_gate(1, 0, installed_target_kind(drive)) == FlashGate::ask);
  // Optional CURRENT.UF2 (when exposed by a bootloader) names the installed hardware.
  const auto current = drive / L"CURRENT.UF2";
  for (const unsigned kind : {1u, 2u}) {
    const auto installed = fake_uf2(kind);
    write_file(current, installed);
    assert(installed_target_kind(drive) == kind);
  }
  auto blank = fake_uf2(1);
  std::fill(blank.begin() + 32, blank.begin() + 32 + 256, uint8_t(0xff));  // erased boot2
  write_file(current, blank);
  assert(installed_target_kind(drive) == 0);
  auto foreign = fake_uf2(2);
  foreign[512 + 32 + 17] ^= 1;  // header CRC broken: no ArcDeck identity
  write_file(current, foreign);
  assert(installed_target_kind(drive) == 0);
  const Bytes truncated(100);
  write_file(current, truncated);
  assert(rejected([&] { installed_target_kind(drive); }));
  // One good block, then the read stops mid-block (before the meta): that is a
  // failed read, never "no ArcDeck header" (which would allow a first flash).
  auto partial = fake_uf2(2);
  partial.resize(512 + 100);
  write_file(current, partial);
  assert(rejected([&] { installed_target_kind(drive); }));
  // A 512-byte-aligned truncation (header declares numBlocks=2, only 1 block read)
  // must reject rather than passing for an unknown board; a genuine 1-block dump
  // (numBlocks=1) with no ArcDeck header returns 0.
  partial.resize(512);
  write_file(current, partial);
  assert(rejected([&] { installed_target_kind(drive); }));
  write_le(partial, 24, 1, 4);
  write_file(current, partial);
  assert(installed_target_kind(drive) == 0);
  // Trailing malformed block after a valid meta or erased boot2 must still reject (no early return).
  auto trailing_bad = fake_uf2(1);
  trailing_bad.resize(trailing_bad.size() + 512, 0xaa);
  write_file(current, trailing_bad);
  assert(rejected([&] { installed_target_kind(drive); }));
  auto blank_trailing_bad = blank;
  blank_trailing_bad.resize(blank_trailing_bad.size() + 512, 0xaa);
  write_file(current, blank_trailing_bad);
  assert(rejected([&] { installed_target_kind(drive); }));
  std::filesystem::remove_all(drive);
  assert(rejected([&] { installed_target_kind(drive); }));
  // Cross-flash gate: installed meta or the Studio BOOTSEL record must agree.
  assert(bootsel_gate(1, 0, 2) == FlashGate::block);
  assert(bootsel_gate(2, 0, 1) == FlashGate::block);
  assert(bootsel_gate(1, 2, 0) == FlashGate::block);
  assert(bootsel_gate(2, 2, 1) == FlashGate::block);
  assert(bootsel_gate(1, 0, 1) == FlashGate::write);
  assert(bootsel_gate(2, 2, 0) == FlashGate::write);
  assert(bootsel_gate(2, 2, 2) == FlashGate::write);
  assert(bootsel_gate(1, 0, 0) == FlashGate::ask);
  // The BOOTSEL record only covers one continuous re-enumeration of the board
  // Studio itself rebooted (FILETIME ticks, 1 s = 10'000'000).
  {
    constexpr uint64_t second = 10000000, entered = 133000000000000000ull;
    assert(bootsel_record_fresh(entered, entered + 59 * second));
    assert(!bootsel_record_fresh(entered, entered + 61 * second));
    assert(!bootsel_record_fresh(0, 5 * second));
    assert(!bootsel_record_fresh(entered, entered - second));
    assert(bootsel_record_valid(entered, entered + 5 * second, entered + 2 * second, false));
    // Original board still online: the drive behind this port is another board.
    assert(!bootsel_record_valid(entered, entered + 5 * second, entered + 2 * second, true));
    // ROM device that was already attached before BOOT, or of unknown arrival.
    assert(!bootsel_record_valid(entered, entered + 5 * second, entered - second, false));
    assert(!bootsel_record_valid(entered, entered + 5 * second, 0, false));
    // Record expired before the drive was chosen.
    assert(!bootsel_record_valid(entered, entered + 61 * second, entered + 2 * second, false));
    const auto now = filetime_now();
    assert(bootsel_record_valid(now, now, now, false));
  }
  // PRIME post-flash: the read-back application version must equal internalVer.
  {
    const Json release = prime_manifest().get("releases").at(0);
    assert(check_prime_internal_version(release, "4.28"));
    assert(rejected([&] { check_prime_internal_version(release, "4.27"); }, "4.27"));
    assert(rejected([&] { check_prime_internal_version(release, ""); }));
    assert(!check_prime_internal_version(Object{{"version", "9.99"}}, "1.0"));
    assert(!check_prime_internal_version(Object{{"internalVer", ""}}, "1.0"));
    assert(!check_prime_internal_version(Object{{"internalVer", 4.28}}, "1.0"));
    assert(!check_prime_internal_version({}, "1.0"));

    const Json v9 = prime_manifest().get("releases").at(1);
    assert(v9.get("version").string() == "2.55");
    assert(v9.get("filename").string() == "PrimeTouch2.55.bin");
    assert(v9.get("internalVer").string().empty() && !check_prime_internal_version(v9, "4.69"));
    assert(v9.get("size").integer() == 83428);
    assert(v9.get("md5").string() == "bcef69603ab6313e8b3ba6265f5cb828");
    assert(v9.get("sha256").string() == "14d7bb0bd25ca314493dbdb61ff436ca17c71da8a2818c1bd6c0a49a9394054e");

    // Exercise the built-in whitelist with the original image when supplied.
    if (const auto *fixture = std::getenv("ARCDECK_PRIME_255_TEST_IMAGE")) {
      const auto image = read_file(fixture, 83428);
      verify_prime_image(image, v9);
      assert(prime_release(image).get("version").string() == "2.55");
      assert(rejected([&] { verify_prime_image(image, release); }));
    }

    // Keep the same-size selection regression runnable without the original image.
    const Bytes image(83428, 0x55);
    const auto info = prime_image_info(image);
    auto older = release;
    auto newer = v9;
    for (const auto *hash : {"md5", "sha256"}) newer[hash] = info.get(hash);
    for (const auto *hash : {"md5", "sha256"}) {
      auto decoy = older;
      decoy[hash] = info.get(hash);
      const Json incomplete = Object{{"releases", Array{decoy}}};
      const Json both = Object{{"releases", Array{decoy, newer}}};
      assert(prime_release(image, incomplete).null());
      assert(rejected([&] { verify_prime_image(image, info, incomplete); }));
      assert(prime_release(image, both).get("version").string() == "2.55");
      verify_prime_image(image, info, both);
    }
  }
  const Bytes unauthorised{0, 1, 2, 3};
  assert(prime_release(unauthorised).null());
  assert(rejected([&] { verify_prime_image(unauthorised, prime_image_info(unauthorised)); }));
  bool confirmation = false;
  PrimeChannel no_device(Prime{});
  assert(rejected([&] {
    no_device.flash(unauthorised, prime_image_info(unauthorised), {}, [&] { confirmation = true; return true; });
  }));
  assert(!confirmation);
  // PRIME .bin: an online manifest only helps when size, MD5 and SHA-256 all
  // match the bytes; any mismatch stops before the confirmation and ISP steps.
  {
    const Bytes image{1, 2, 3, 4, 5, 6, 7, 8};
    const auto info = prime_image_info(image);
    const auto online = [&](std::string md5, std::string sha) {
      return Json(Object{{"schema", 1}, {"device", "prime-touch-stm32"},
        {"releases", Array{Object{{"version", "9.99"}, {"filename", "test.bin"}, {"size", image.size()},
                                  {"md5", std::move(md5)}, {"sha256", std::move(sha)}}}}});
    };
    const auto md5 = info.get("md5").string(), sha = info.get("sha256").string();
    verify_prime_image(image, info, online(md5, sha));
    assert(prime_release(image, online(md5, sha)).get("version").string() == "9.99");
    assert(prime_release(image, online(md5, std::string(64, '0'))).null());
    assert(rejected([&] { verify_prime_image(image, info); }));
    assert(rejected([&] { verify_prime_image(image, info, online(std::string(32, '0'), sha)); }));
    assert(rejected([&] { verify_prime_image(image, info, online(md5, std::string(64, '0'))); }));
    auto tampered = info;
    tampered["md5"] = std::string(32, '0');  // picker token no longer matches the bytes
    assert(rejected([&] { verify_prime_image(image, tampered, online(md5, sha)); }));
    Prime located{};
    located.location = L"PCIROOT(0)#USB(1)";
    PrimeChannel board(located);
    // Refused at the hash gate itself: confirm() precedes every HID write, so
    // neither the ISP switch nor the 0x8A erase command was ever sent.
    for (const auto &manifest : {online(std::string(32, '0'), sha), online(md5, std::string(64, '0'))})
      assert(rejected([&] { board.flash(image, info, manifest, [&] { confirmation = true; return true; }); },
                      "MD5 校验未通过"));
    assert(!confirmation);
  }
  {
    const Bytes gate_reply{0x80, 1, 5, 20, 0, 0};
    const auto data = std::span(gate_reply);
    assert(!prime_reply_complete(0, {}));
    assert(prime_reply_complete(0, data.first(1)));
    assert(prime_reply_complete(0, data.first(5)));
    assert(prime_reply_complete(0xfe, data.first(1)));
    assert(!prime_reply_complete(0x48, data.first(3)));
    assert(prime_reply_complete(0x48, data.first(4)));
    assert(rejected([&] { prime_reply_complete(0x48, data.first(5)); }, "应答长度不匹配"));
    assert(prime_reply_complete(0x48, data));
    assert(prime_reply_complete(0x48, Bytes{0x82}));
    assert(prime_memory_class(16384) == 1 && prime_memory_class(16385) == 2);
    assert(prime_memory_class(32768) == 2 && prime_memory_class(32769) == 3);
    assert(prime_memory_class(65536) == 3 && prime_memory_class(65537) == 4);
    assert(prime_memory_class(83428) == 4);
    assert(prime_memory_class(131072) == 4 && prime_memory_class(131073) == 5);
  }
  test_prime_controls();
  Bytes delays(16);
  delays[0] = 0x80;
  delays[1] = 0xe8;
  delays[2] = 3;
  assert(prime_reply_complete(0x5b, delays));
  assert(a_delays(delays)[0].integer() == 1000 && a_delays(delays)[7].null());
  delays.push_back(2);
  assert(prime_reply_complete(0x5b, delays));
  assert(a_delays(delays)[7].integer() == 512);

  Array mapping;
  for (size_t i = 0; i < 34; ++i) mapping.emplace_back(i);
  Json config = Object{{"threshold", Array(34, 2000)}, {"map", mapping}, {"key", Array(14, 58)},
                       {"role", 2}, {"debounceMs", 2}, {"activeHigh", 0}, {"psocFormat", 1}};
  const auto encoded = encode_config(config);
  assert(decode_config(encoded).dump() == config.dump());
  for (const auto *format : {"json", "ini"}) {
    const auto text = serialize_config(config, {}, format, "curva");
    assert(parse_config(text, config, "curva").get("config").dump() == config.dump());
    assert(rejected([&] { parse_config(text, config, "prime-keys-only"); }));
  }
  {
    // Imports return only the normalised known fields, never extra file text.
    auto padded = config;
    padded["comment"] = "\xe6\xb5\x8b";
    const auto text = Json(Object{{"schema", 1}, {"product", "arcdeck-curva-v1"}, {"config", padded},
                                  {"extra", "x"}}).dump();
    const auto imported = parse_config(text, config, "curva");
    assert(imported.get("config").dump() == config.dump());
    assert(imported.get("config").get("comment").null());
    assert(rejected([&] { parse_config("{\"schema\":1,\"product\":\"arcdeck-curva-v1\",\"x\":\"\xc0\xaf\"}", config, "curva"); }));
    auto keys_base = config;
    keys_base["stray"] = "s";
    const auto keys_text = Json(Object{{"schema", 1}, {"product", "arcdeck-prime-keys-v1"},
      {"keys", Object{{"key", Array(14, 59)}, {"role", 1}, {"activeHigh", 0}, {"debounceMs", 3}, {"junk", "j"}}}}).dump();
    const auto keys = parse_config(keys_text, keys_base, "prime-keys-only").get("config");
    assert(keys.get("stray").null() && keys.get("junk").null() && keys.get("debounceMs").integer() == 3);
  }

  assert(!unsupported_nfc_status().get("supported").boolean());
  assert(unsupported_nfc_status().get("card").null());
  {
    Bytes nfc(36);
    nfc[0] = 2; nfc[1] = 0; nfc[2] = 0; nfc[3] = 1;
    nfc[4] = 7; nfc[5] = 0;
    nfc[6] = 3; nfc[7] = 1; nfc[8] = 19;
    const std::string_view tunion_id = "3105000012345678901";
    std::copy(tunion_id.begin(), tunion_id.end(), nfc.begin() + 9);
    nfc[29] = 1;
    write_le(nfc, 30, uint32_t(-250), 4);
    nfc[34] = 1;
    nfc[35] = 1;
    const auto status = decode_nfc_status(nfc);
    assert(status.get("supported").boolean());
    assert(status.get("module").string() == "ready");
    assert(status.get("studioScan").boolean());
    assert(status.get("eventSeq").integer() == 7);
    assert(status.get("cardPresent").boolean());
    assert(!status.get("gameActive").boolean());
    assert(status.get("card").get("type").string() == "tunion");
    assert(status.get("card").get("id").string() == tunion_id);
    assert(status.get("card").get("balance").number() == -250);
    assert(status.get("card").get("currency").string() == "CNY");

    // BCD (idFormat = 2): a 2-byte Aime access code violates contract §2.3.
    Bytes short_bcd(36);
    short_bcd[0] = 2; short_bcd[6] = 2; short_bcd[7] = 2; short_bcd[8] = 2;
    short_bcd[9] = 0x12; short_bcd[10] = 0x34;
    assert(rejected([&] { decode_nfc_status(short_bcd); }));

    // Valid 10-byte BCD access code -> 20 decimal digits.
    Bytes bcd(36);
    bcd[0] = 2; bcd[6] = 2; bcd[7] = 2; bcd[8] = 10;
    const uint8_t digits[10] = {0x01, 0x23, 0x45, 0x67, 0x89, 0x01, 0x23, 0x45, 0x67, 0x89};
    std::copy(std::begin(digits), std::end(digits), bcd.begin() + 9);
    const auto bcd_status = decode_nfc_status(bcd);
    assert(bcd_status.get("card").get("type").string() == "aime_mifare");
    assert(bcd_status.get("card").get("id").string() == "01234567890123456789");
    bcd[9] = 0x1a;
    assert(rejected([&] { decode_nfc_status(bcd); }));

    // Cross-field violations: Suica with 1-byte ASCII id and CNY; T-Union with JPY;
    // AIC carrying a balance; unknown with an ASCII id.
    Bytes suica_bad(36);
    suica_bad[0] = 2; suica_bad[6] = 4; suica_bad[7] = 1; suica_bad[8] = 1; suica_bad[9] = 'X';
    suica_bad[29] = 1; suica_bad[34] = 1;
    assert(rejected([&] { decode_nfc_status(suica_bad); }));
    Bytes tunion_jpy = nfc;
    tunion_jpy[34] = 2;
    assert(rejected([&] { decode_nfc_status(tunion_jpy); }));
    Bytes aic(36);
    aic[0] = 2; aic[6] = 1; aic[7] = 0; aic[8] = 8;
    for (int i = 0; i < 8; ++i) aic[9 + i] = uint8_t(0x10 + i);
    assert(decode_nfc_status(aic).get("card").get("id").string() == "1011121314151617");
    aic[29] = 1; aic[34] = 2;
    assert(rejected([&] { decode_nfc_status(aic); }));
    Bytes unknown_ascii(36);
    unknown_ascii[0] = 2; unknown_ascii[6] = 5; unknown_ascii[7] = 1; unknown_ascii[8] = 2;
    unknown_ascii[9] = 'A'; unknown_ascii[10] = 'B';
    assert(rejected([&] { decode_nfc_status(unknown_ascii); }));

    Bytes bad_len(36);
    bad_len[6] = 1; bad_len[8] = 21;
    assert(rejected([&] { decode_nfc_status(bad_len); }));
  }
  {
    assert((encode_nfc_control("probe", {}) == Bytes{0, 0}));
    assert((encode_nfc_control("mode", Json("passthrough")) == Bytes{1, 1}));
    assert((encode_nfc_control("pollPref", Json("felica")) == Bytes{2, 1}));
    assert((encode_nfc_control("studioScan", Json(true)) == Bytes{3, 1}));
    assert(rejected([&] { encode_nfc_control("mode", Json("bad")); }));
    const Json light_req = Object{{"color", "#7CE3C6"}, {"brightness", 65}, {"flashOnTap", true},
                                  {"idleMode", "breathe"}, {"sleepMinutes", 5}};
    auto light_payload = encode_nfc_light(light_req);
    assert((light_payload == Bytes{1, 1, 2, 65, 5, 0x7c, 0xe3, 0xc6}));
    light_payload.push_back(2);
    light_payload.push_back(1);
    const auto light_dto = decode_nfc_light(light_payload);
    assert(light_dto.get("color").string() == "#7ce3c6");
    assert(light_dto.get("state").string() == "idle");
    assert(light_dto.get("dirty").boolean() && !light_dto.get("saved").boolean());
    assert(rejected([&] {
      encode_nfc_light(Object{{"color", "#7ce3c6"}, {"brightness", 65}, {"flashOnTap", true},
                              {"idleMode", "breathe"}, {"sleepMinutes", 7}});
    }));
  }
  std::puts("PASS: native JSON (UTF-8) and configuration, UF2 identity and protected sectors, BOOTSEL cross-flash "
            "gate and record window, PRIME whitelist, ISP class, 0x48/0x5B and verified save, "
            "Curva 0x40 stream and cmd30 fault codes, mai2 button edge latch, "
            "online update signature, rollback, Studio installer staging, silent restart and ZIP extraction");
}
