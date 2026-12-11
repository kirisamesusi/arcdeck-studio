#include "online_update.hpp"

namespace arcdeck {

bool studio_backup_healthy(const Path &directory, std::string_view version) {
  try {
    const auto path = directory / L"healthy.json";
    if (!plain_update_path(directory, true) || !plain_update_path(path, false) ||
        !plain_update_path(directory / studio_executable, false)) return false;
    const auto marker = Json::parse(file_text(path, 4096));
    const auto &marked = marker.get("version").string();
    return valid_update_version(marked) && (version.empty() || marked == version) &&
           !marker.get("readyAt").string().empty();
  } catch (const std::exception &) { return false; }
}

namespace {
void remove_backup_tree(const Path &path) {
  const auto attributes = GetFileAttributesW(path.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES) {
    const auto error = GetLastError();
    if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) return;
    throw std::runtime_error("无法读取 Studio 备份目录");
  }
  if (!(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
    if (DeleteFileW(path.c_str())) return;
  } else {
    // Never traverse junctions or symlinks in a portable directory.
    if (!(attributes & FILE_ATTRIBUTE_REPARSE_POINT))
      for (const auto &entry : std::filesystem::directory_iterator(path)) remove_backup_tree(entry.path());
    if (RemoveDirectoryW(path.c_str())) return;
  }
  throw std::runtime_error("无法清理 Studio 备份目录");
}
}

void remove_studio_backup(const Path &directory) {
  if (plain_update_path(directory, true)) remove_backup_tree(directory);
}

void prune_retired_studio_backups(const Path &install) {
  const auto prefix = install.filename().wstring() + L".previous.";
  for (const auto &entry : std::filesystem::directory_iterator(install.parent_path())) {
    const auto filename = entry.path().filename().wstring();
    if (filename.size() != prefix.size() + 32 || _wcsnicmp(filename.c_str(), prefix.c_str(), prefix.size()))
      continue;
    if (valid_update_token(utf8(std::wstring_view(filename).substr(prefix.size()))))
      remove_studio_backup(entry.path());
  }
}

}
