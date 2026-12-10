#include "studio_platform.hpp"

#include <shobjidl.h>
#include <wrl/client.h>

namespace arcdeck {
namespace {
using Microsoft::WRL::ComPtr;

std::wstring quote_arg(std::wstring_view arg) {
  std::wstring result = L"\"";
  size_t slash = 0;
  for (auto c : arg) {
    if (c == L'\\') { ++slash; continue; }
    result.append(c == L'"' ? slash * 2 + 1 : slash, L'\\');
    slash = 0;
    result += c;
  }
  result.append(slash * 2, L'\\');
  return result + L'"';
}

struct JobFiles {
  Path input, output;
  ~JobFiles() {
    if (!input.empty()) DeleteFileW(input.c_str());
    if (!output.empty()) DeleteFileW(output.c_str());
  }
};

std::string run_helper(const Path &helper, const std::vector<std::wstring> &args,
                       const std::string &input, bool allow_elevation) {
  const auto dir = app_data() / L"helper-tmp";
  std::filesystem::create_directories(dir);
  const auto name = wide(token());
  JobFiles files{dir / (name + L".in"), dir / (name + L".out")};
  write_file(files.input, {reinterpret_cast<const uint8_t *>(input.data()), input.size()}, CREATE_NEW);
  SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
  Handle in(CreateFileW(files.input.c_str(), GENERIC_READ, FILE_SHARE_READ, &inherit, OPEN_EXISTING,
                        FILE_ATTRIBUTE_TEMPORARY, nullptr));
  Handle out(CreateFileW(files.output.c_str(), GENERIC_WRITE, FILE_SHARE_READ, &inherit, CREATE_NEW,
                         FILE_ATTRIBUTE_TEMPORARY, nullptr));
  if (!in.valid() || !out.valid()) throw std::runtime_error("无法开启 COM 助手通信");
  std::wstring command = quote_arg(helper.wstring());
  for (const auto &arg : args) command += L" " + quote_arg(arg);
  STARTUPINFOW startup{};
  startup.cb = sizeof startup;
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = in;
  startup.hStdOutput = startup.hStdError = out;
  PROCESS_INFORMATION child{};
  if (!CreateProcessW(helper.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW,
                      nullptr, nullptr, &startup, &child))
    throw std::runtime_error("无法启动 ArcDeckPortHelper.exe");
  Handle process(child.hProcess), thread(child.hThread);
  if (WaitForSingleObject(process, allow_elevation ? INFINITE : 30000) != WAIT_OBJECT_0) {
    TerminateProcess(process, 1);
    WaitForSingleObject(process, 1000);
    throw std::runtime_error("COM 助手应答超时");
  }
  out.reset();
  return file_text(files.output, 8 * 1024 * 1024);
}
}

Path FilePicker::show(HWND owner, const FileDialogSpec &spec) {
  const auto &[title, pattern, default_name, folder] = spec;
  ComPtr<IFileDialog> dialog;
  auto status = CoCreateInstance(default_name ? CLSID_FileSaveDialog : CLSID_FileOpenDialog,
                                 nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog));
  if (FAILED(status)) throw std::runtime_error("无法打开 Windows 文件对话框");
  DWORD options{};
  const COMDLG_FILTERSPEC filter{title, pattern};
  dialog->GetOptions(&options);
  options |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
  if (folder) options |= FOS_PICKFOLDERS;
  else if (!default_name) options |= FOS_FILEMUSTEXIST;
  if (FAILED(dialog->SetOptions(options)) || FAILED(dialog->SetTitle(title)) ||
      (!folder && FAILED(dialog->SetFileTypes(1, &filter))))
    throw std::runtime_error("无法设置 Windows 文件对话框");
  if (default_name) {
    dialog->SetFileName(default_name);
    const auto extension = Path(default_name).extension().wstring();
    if (extension.size() > 1) dialog->SetDefaultExtension(extension.c_str() + 1);
  }
  active_ = dialog.Get();
  status = dialog->Show(owner);
  active_ = nullptr;
  if (status == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
  if (FAILED(status)) throw std::runtime_error("Windows 文件对话框失败");
  ComPtr<IShellItem> item;
  PWSTR path{};
  if (FAILED(dialog->GetResult(&item)) || FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)))
    throw std::runtime_error("无法读取所选路径");
  const Path result(path);
  CoTaskMemFree(path);
  return result;
}

void FilePicker::cancel() {
  if (active_) active_->Close(HRESULT_FROM_WIN32(ERROR_CANCELLED));
}

Json port_helper(const Path &helper, const std::vector<std::wstring> &args, const Json &input) {
  const auto result = Json::parse(run_helper(helper, args, input.null() ? "" : input.dump(), false));
  if (!result.get("error").null()) throw std::runtime_error(result.get("error").string());
  return result;
}

Json apply_port_plan(const Path &helper, const Json &request) {
  const auto job = app_data() / L"com-port-backups" / (L"job-" + wide(token()));
  std::filesystem::create_directories(job);
  const auto input = job / L"request.json", output = job / L"result.json";
  const auto text = request.dump();
  const auto bytes = std::span(reinterpret_cast<const uint8_t *>(text.data()), text.size());
  write_file(input, bytes, CREATE_NEW);
  const auto reply = run_helper(helper, {L"--elevate", input.wstring(), output.wstring(), wide(sha256(bytes))}, "", true);
  if (std::filesystem::exists(output)) return Json::parse(file_text(output, 1024 * 1024));
  if (!reply.empty()) return Json::parse(reply);
  throw std::runtime_error("未收到 COM 改号结果，请检查端口状态");
}

}
