#include "windows.hpp"
#include "device_io.hpp"
#include "json.hpp"

#include <algorithm>
#include <cfgmgr32.h>
#include <hidsdi.h>
#include <hidpi.h>
#include <setupapi.h>
#include <winioctl.h>
#include <map>
#include <mutex>

namespace arcdeck {
namespace {

constexpr GUID ports_class{0x4d36e978, 0xe325, 0x11ce,
                           {0xbf, 0xc1, 0x08, 0x00, 0x2b, 0xe1, 0x03, 0x18}};
constexpr GUID ports_interface{0x86e0d1e0, 0x8089, 0x11d0,
                               {0x9c, 0xe4, 0x08, 0x00, 0x3e, 0x30, 0x1f, 0x73}};
constexpr DEVPROPKEY location_key{{0xa45c254e, 0xdf1c, 0x4efd,
                                  {0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0}}, 37};
constexpr DEVPROPKEY arrival_key{{0x83da6326, 0x97a6, 0x4088,
                                 {0x94, 0x53, 0xa1, 0x92, 0x3f, 0x57, 0x3b, 0x29}}, 102};
constexpr GUID disk_interface{0x53f56307, 0xb6bf, 0x11d0,
                              {0x94, 0xf2, 0x00, 0xa0, 0xc9, 0x1e, 0xfb, 0x8b}};

std::wstring upper(std::wstring value) {
  for (auto &letter : value)
    if (letter >= L'a' && letter <= L'z') letter -= L'a' - L'A';
  return value;
}

std::wstring instance(DEVINST node) {
  wchar_t buffer[MAX_DEVICE_ID_LEN]{};
  if (CM_Get_Device_IDW(node, buffer, std::size(buffer), 0) != CR_SUCCESS) return {};
  return upper(buffer);
}

std::wstring location(DEVINST node) {
  wchar_t buffer[4096]{};
  DEVPROPTYPE type{};
  ULONG size = sizeof buffer;
  if (CM_Get_DevNode_PropertyW(node, &location_key, &type,
                              reinterpret_cast<PBYTE>(buffer), &size, 0) != CR_SUCCESS ||
      type != DEVPROP_TYPE_STRING_LIST) return {};
  auto value = upper(buffer);
  return valid_location(value) ? value : std::wstring{};
}

uint64_t last_arrival(DEVINST node) {
  uint64_t value{};
  DEVPROPTYPE type{};
  ULONG size = sizeof value;
  if (CM_Get_DevNode_PropertyW(node, &arrival_key, &type, reinterpret_cast<PBYTE>(&value), &size, 0) !=
        CR_SUCCESS || type != DEVPROP_TYPE_FILETIME || size != sizeof value) return 0;
  return value;
}

std::wstring hub_location(DEVINST node) {
  DEVINST parent{};
  if (CM_Get_Parent(&parent, node, 0) != CR_SUCCESS ||
      !instance(parent).starts_with(L"USB\\VID_")) return {};
  wchar_t service[32]{};
  ULONG type{}, size = sizeof service;
  if (CM_Get_DevNode_Registry_PropertyW(parent, CM_DRP_SERVICE, &type, service, &size, 0) !=
      CR_SUCCESS) return {};
  auto name = upper(service);
  return name == L"USBHUB3" || name == L"USBHUB" ? location(parent) : std::wstring{};
}

struct Physical {
  DEVINST node{};
  std::wstring serial;
  int role{};
  bool prime{}, management{}, bootloader{};
};

Physical physical(DEVINST node) {
  bool management = false;
  for (int depth = 0; depth < 8; ++depth) {
    auto id = instance(node);
    const auto slash = id.find(L'\\', 4);
    if (id.starts_with(L"USB\\VID_") && slash != std::wstring::npos) {
      const auto hardware = id.substr(0, slash);
      if (hardware.ends_with(L"&MI_02") && hardware.starts_with(L"USB\\VID_AFF1&PID_52A"))
        management = true;
      const int role = hardware == L"USB\\VID_AFF1&PID_52A5" ? 1 :
                       hardware == L"USB\\VID_AFF1&PID_52A6" ? 2 : 0;
      const bool ap = hardware == L"USB\\VID_0416&PID_1100";
      const bool bl = hardware == L"USB\\VID_0416&PID_2101";
      if (role || ap || bl)
        return {node, role ? id.substr(slash + 1) : L"", role, ap || bl, management, bl};
    }
    DEVINST parent{};
    if (CM_Get_Parent(&parent, node, 0) != CR_SUCCESS) break;
    node = parent;
  }
  return {};
}

Board &board_at(Inventory &result, const Physical &physical, const std::wstring &place) {
  for (auto &board : result.boards)
    if (board.role == physical.role && board.serial == physical.serial && board.location == place)
      return board;
  auto &board = result.boards.emplace_back(Board{physical.role, false, physical.serial, place,
                                                 hub_location(physical.node), {}, {}, {}});
  board.arrival = last_arrival(physical.node);
  return board;
}

std::wstring port_name(HDEVINFO devices, SP_DEVINFO_DATA &device) {
  HKEY key = SetupDiOpenDevRegKey(devices, &device, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_QUERY_VALUE);
  if (key == INVALID_HANDLE_VALUE) return {};
  wchar_t buffer[32]{};
  DWORD size = sizeof buffer, type{};
  const auto status = RegQueryValueExW(key, L"PortName", nullptr, &type,
                                       reinterpret_cast<PBYTE>(buffer), &size);
  RegCloseKey(key);
  buffer[std::size(buffer)-1] = 0;
  if (status != ERROR_SUCCESS || type != REG_SZ) return {};
  auto port = upper(buffer);
  return port.starts_with(L"COM") && port.size() > 3 &&
         port.find_first_not_of(L"0123456789", 3) == std::wstring::npos ? port : L"";
}

void scan_ports(Inventory &result) {
  auto devices = SetupDiGetClassDevsW(&ports_class, nullptr, nullptr, DIGCF_PRESENT);
  if (devices == INVALID_HANDLE_VALUE) return;
  SP_DEVINFO_DATA device{};
  device.cbSize = sizeof device;
  for (DWORD index = 0; SetupDiEnumDeviceInfo(devices, index, &device); ++index) {
    auto parent = physical(device.DevInst);
    if (!parent.management || !valid_serial(parent.serial)) continue;
    auto port = port_name(devices, device);
    if (port.empty()) continue;
    board_at(result, parent, location(parent.node)).management = port;
  }
  SetupDiDestroyDeviceInfoList(devices);
}

template<typename Function>
void scan_interfaces(const GUID &guid, Function use) {
  auto devices = SetupDiGetClassDevsW(&guid, nullptr, nullptr, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
  if (devices == INVALID_HANDLE_VALUE) return;
  SP_DEVICE_INTERFACE_DATA iface{};
  iface.cbSize = sizeof iface;
  for (DWORD index = 0; SetupDiEnumDeviceInterfaces(devices, nullptr, &guid, index, &iface); ++index) {
    DWORD size{};
    SetupDiGetDeviceInterfaceDetailW(devices, &iface, nullptr, 0, &size, nullptr);
    if (!size || size > 65536) continue;
    std::vector<uint8_t> storage(size);
    auto detail = reinterpret_cast<SP_DEVICE_INTERFACE_DETAIL_DATA_W *>(storage.data());
    detail->cbSize = sizeof *detail;
    SP_DEVINFO_DATA device{};
    device.cbSize = sizeof device;
    if (!SetupDiGetDeviceInterfaceDetailW(devices, &iface, detail, size, nullptr, &device)) continue;
    use(devices, device, detail->DevicePath);
  }
  SetupDiDestroyDeviceInfoList(devices);
}

void scan_prime_ports(Inventory &result) {
  scan_interfaces(ports_interface, [&](HDEVINFO devices, SP_DEVINFO_DATA &device, const wchar_t *interface_path) {
    const auto parent = physical(device.DevInst);
    if (!parent.prime || parent.bootloader) return;
    auto place = location(parent.node);
    auto port = port_name(devices, device);
    if (place.empty() || port.empty()) return;
    const auto match = std::find_if(result.primes.begin(), result.primes.end(), [&](const auto &prime) {
      return !prime.bootloader && prime.location == place && prime.port.empty();
    });
    auto &prime = match == result.primes.end()
      ? result.primes.emplace_back(Prime{place, hub_location(parent.node)}) : *match;
    prime.port = std::move(port);
    prime.interface_path = interface_path;
    prime.port_instance = instance(device.DevInst);
  });
}

void scan_hid(Inventory &result) {
  GUID guid{};
  HidD_GetHidGuid(&guid);
  scan_interfaces(guid, [&](HDEVINFO, SP_DEVINFO_DATA &device, const wchar_t *interface_path) {
    auto parent = physical(device.DevInst);
    if (!parent.prime && (!parent.role || !valid_serial(parent.serial))) return;
    const auto child_id = instance(device.DevInst);
    if (!parent.prime && child_id.find(L"&MI_07") == std::wstring::npos &&
        child_id.find(L"&MI_08") == std::wstring::npos) return;
    HANDLE handle = CreateFileW(interface_path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                nullptr, OPEN_EXISTING, 0, nullptr);
    if (handle == INVALID_HANDLE_VALUE) return;
    PHIDP_PREPARSED_DATA data{};
    HIDP_CAPS caps{};
    if (HidD_GetPreparsedData(handle, &data)) {
      HidP_GetCaps(data, &caps);
      HidD_FreePreparsedData(data);
    }
    if (parent.prime && caps.UsagePage == 0xff && caps.Usage == 1 &&
        (caps.InputReportByteLength == 64 || caps.InputReportByteLength == 65) &&
        (caps.OutputReportByteLength == 64 || caps.OutputReportByteLength == 65)) {
      const auto place = location(parent.node);
      result.primes.push_back({place, hub_location(parent.node), {}, {}, interface_path,
                               parent.bootloader, caps.InputReportByteLength, caps.OutputReportByteLength});
    } else if (parent.role && caps.UsagePage == 0xffca && ((caps.Usage == 1 && caps.InputReportByteLength == 25) ||
                                   (caps.Usage == 2 && caps.OutputReportByteLength == 65))) {
      auto &board = board_at(result, parent, location(parent.node));
      wchar_t product[128]{};
      if (HidD_GetProductString(handle, product, sizeof product)) {
        const std::wstring_view name(product);
        if (name == L"ArcDeck Prime Zero Keys") board.declares_prime = true;
        if (name == L"Curva RP2040-Zero" || name == L"ArcDeck Curva Zero") board.psoc_link = 1;
      }
      (caps.Usage == 1 ? board.input : board.output) = interface_path;
    }
    CloseHandle(handle);
  });
}

void identify_keys(Inventory &result) {
  // Legacy Keys firmware used the same USB product while reporting psocLink:1.
  // Cache successful replies only while the same interfaces remain enumerated.
  static std::mutex mutex;
  static std::map<std::wstring, int> verified;
  std::lock_guard guard(mutex);
  std::map<std::wstring, int> next;
  for (auto &board : result.boards) {
    if (!board.declares_prime || board.management.empty() || board.input.empty()) continue;
    const auto key = board.input + L"|" + board.management + L"|" + std::to_wstring(board.arrival);
    const auto previous = verified.find(key);
    if (previous != verified.end()) board.psoc_link = previous->second;
    else try {
      Management channel;
      channel.open(board.management);
      const auto reply = channel.request(1, {}, 120);
      const auto info = Json::parse(std::string(reply.begin(), reply.end()));
      if (info.get("protocol").integer() == 1 && info.get("bootRole").integer() == unsigned(board.role) &&
          upper(wide(info.get("serial").string())) == board.serial &&
          info.get("product").string() == "ArcDeck Prime Zero Keys")
        board.psoc_link = int(info.get("psocLink").integer(0, 1));
    } catch (const std::runtime_error &) {
      // Studio or another client may already hold the management COM port.
    }
    if (board.psoc_link >= 0 && board.arrival) next.emplace(key, board.psoc_link);
    if (board.psoc_link < 0) {
      const auto name = keys_identity_name(board);
      if (!name.empty()) {
        Handle identity(OpenFileMappingW(FILE_MAP_READ, FALSE, name.c_str()));
        if (identity.valid()) board.psoc_link = 0;
      }
    }
  }
  verified.swap(next);
}

}

Inventory inventory() {
  Inventory result;
  scan_ports(result);
  scan_hid(result);
  scan_prime_ports(result);
  identify_keys(result);
  return result;
}

Binding load_binding(int role) {
  Binding binding;
  wchar_t directory[32768]{};
  const DWORD length = GetEnvironmentVariableW(L"LOCALAPPDATA", directory, std::size(directory));
  if (!length || length >= std::size(directory)) return binding;
  const std::wstring file = std::wstring(directory) + L"\\ArcDeck\\p" +
                            std::to_wstring(role) + L".ini";
  HANDLE handle = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
                              nullptr, OPEN_EXISTING, 0, nullptr);
  if (handle == INVALID_HANDLE_VALUE) {
    const auto error = GetLastError();
    if (error != ERROR_FILE_NOT_FOUND && error != ERROR_PATH_NOT_FOUND) return {true, false, {}, {}};
    return binding;
  }
  char bytes[1024]{};
  DWORD count{};
  const bool ok = ReadFile(handle, bytes, sizeof bytes, &count, nullptr);
  CloseHandle(handle);
  binding.present = true;
  binding.valid = false;
  if (!ok || count >= sizeof bytes) return binding;
  const std::string text(bytes, count);
  const auto split = text.find('\n');
  if (!text.starts_with("serial=") || split == std::string::npos ||
      !text.substr(split + 1).starts_with("prime=") || !text.ends_with('\n') ||
      text.find('\n', split + 1) != text.size() - 1) return binding;
  binding.serial.assign(text.begin() + 7, text.begin() + split);
  binding.prime_location.assign(text.begin() + split + 7, text.end() - 1);
  binding.valid = valid_serial(binding.serial) &&
                  (binding.prime_location.empty() || valid_location(binding.prime_location));
  return binding;
}

std::wstring live_name(const std::wstring &serial) { return L"Local\\ArcDeckIOv1_" + serial; }

std::wstring keys_identity_name(const Board &board) {
  if (!board.arrival || !valid_serial(board.serial) || !valid_location(board.location)) return {};
  return L"Local\\ArcDeckPrimeKeys_" + board.serial + L"_" + std::to_wstring(board.role) + L"_" +
         std::to_wstring(board.arrival) + L"_" + board.location;
}

std::wstring prime_game_name(const std::wstring &location) {
  return L"Local\\ArcDeckPrimeGame_" + location;
}

std::wstring prime_flash_name(const std::wstring &location) {
  return L"Local\\ArcDeckPrimeFlash_" + location;
}

bool prime_flash_active(const Prime &prime) {
  if (!valid_location(prime.location)) return false;
  Handle claim(OpenFileMappingW(FILE_MAP_READ, FALSE, prime_flash_name(prime.location).c_str()));
  return claim.valid();
}

std::wstring prime_monitor_name(const std::wstring &location) {
  return L"Local\\ArcDeckPrimeMonitor_" + location;
}

bool prime_monitor_active(const Prime &prime) {
  if (!valid_location(prime.location)) return false;
  Handle claim(OpenFileMappingW(FILE_MAP_READ, FALSE, prime_monitor_name(prime.location).c_str()));
  return claim.valid();
}

bool prime_game_active(const Prime &prime) {
  if (valid_location(prime.location)) {
    Handle claim(OpenFileMappingW(FILE_MAP_READ, FALSE, prime_game_name(prime.location).c_str()));
    if (claim.valid()) return true;
  }
  if (prime.interface_path.empty()) return false;
  Handle port(CreateFileW(prime.interface_path.c_str(), GENERIC_READ | GENERIC_WRITE, 0,
                          nullptr, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr));
  return !port.valid() && (GetLastError() == ERROR_ACCESS_DENIED || GetLastError() == ERROR_SHARING_VIOLATION);
}

std::wstring rp2040_boot_location(const std::wstring &drive_root) {
  return rp2040_boot_device(drive_root).location;
}

BootDevice rp2040_boot_device(const std::wstring &drive_root) {
  if (drive_root.size() != 3 || drive_root.substr(1) != L":\\" ||
      !((drive_root[0] >= L'A' && drive_root[0] <= L'Z') ||
        (drive_root[0] >= L'a' && drive_root[0] <= L'z'))) return {};
  const auto name = L"\\\\.\\" + drive_root.substr(0, 2);
  constexpr DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
  Handle volume(CreateFileW(name.c_str(), 0, share, nullptr, OPEN_EXISTING, 0, nullptr));
  STORAGE_DEVICE_NUMBER target{};
  DWORD bytes{};
  if (!volume.valid() || !DeviceIoControl(volume, IOCTL_STORAGE_GET_DEVICE_NUMBER, nullptr, 0,
                                          &target, sizeof target, &bytes, nullptr)) return {};
  BootDevice result;
  scan_interfaces(disk_interface, [&](HDEVINFO, SP_DEVINFO_DATA &device, const wchar_t *path) {
    Handle disk(CreateFileW(path, 0, share, nullptr, OPEN_EXISTING, 0, nullptr));
    STORAGE_DEVICE_NUMBER number{};
    DWORD length{};
    if (!disk.valid() || !DeviceIoControl(disk, IOCTL_STORAGE_GET_DEVICE_NUMBER, nullptr, 0,
                                         &number, sizeof number, &length, nullptr) ||
        number.DeviceType != target.DeviceType || number.DeviceNumber != target.DeviceNumber) return;
    DEVINST node = device.DevInst;
    for (int depth = 0; depth < 8; ++depth) {
      if (instance(node).starts_with(L"USB\\VID_2E8A&PID_0003\\")) {
        result = {location(node), last_arrival(node)};
        return;
      }
      DEVINST parent{};
      if (CM_Get_Parent(&parent, node, 0) != CR_SUCCESS) return;
      node = parent;
    }
  });
  return result;
}

int read_live_status(const std::wstring &serial) {
  auto mapping = OpenFileMappingW(FILE_MAP_READ, FALSE, live_name(serial).c_str());
  if (!mapping) return -1;
  auto view = static_cast<const volatile uint64_t *>(MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 8));
  const uint64_t packed = view ? *view : 0;
  if (view) UnmapViewOfFile(const_cast<const uint64_t *>(view));
  CloseHandle(mapping);
  return packed && GetTickCount64() - (packed >> 2) < 1000 ? static_cast<int>(packed & 3u) : -1;
}

}
