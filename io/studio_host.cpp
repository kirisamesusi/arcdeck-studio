#include "studio_backend.hpp"
#include "studio_close.hpp"
#include "studio_config.hpp"

#include <commctrl.h>
#include <atomic>
#include <bit>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <shellapi.h>
#include <thread>
#include <vector>
#include <wrl/client.h>

#ifdef __MINGW32__
#undef MIDL_INTERFACE
#define MIDL_INTERFACE(iid) struct __declspec(uuid(iid))
#endif
#include <WebView2.h>
#ifdef __MINGW32__
#undef __uuidof
#endif

namespace {
using namespace arcdeck;
using Microsoft::WRL::ComPtr;

constexpr wchar_t page[] = L"https://app.arcdeck/index.html";
constexpr wchar_t window_class[] = L"ArcDeckStudioHost";
constexpr UINT outgoing_message = WM_APP + 1;
constexpr UINT file_message = WM_APP + 2;
constexpr UINT startup_timer = 1;
constexpr UINT health_timer = 2;
constexpr UINT close_timer = 3;
constexpr UINT layout_timer = 4;
constexpr UINT display_timer = 5;
constexpr size_t max_request = 4 * 1024 * 1024;

double window_dpi_scale(HWND hwnd) {
  using GetDpiForWindowFn = UINT(WINAPI *)(HWND);
  static const auto fn = [] {
    const auto mod = GetModuleHandleW(L"user32.dll");
    return mod ? reinterpret_cast<GetDpiForWindowFn>(
                   reinterpret_cast<void *>(GetProcAddress(mod, "GetDpiForWindow")))
               : nullptr;
  }();
  const UINT dpi = (fn && hwnd) ? fn(hwnd) : 96u;
  return dpi >= 48u ? double(dpi) / 96.0 : 1.0;
}

struct WinDisplay {
  DisplayMetrics metrics;
  RECT raw_monitor{};
  RECT raw_work{};
};

WinDisplay read_monitor(HMONITOR hmon, double dpi_scale) {
  WinDisplay out{};
  MONITORINFOEXW mi{};
  mi.cbSize = sizeof(mi);
  if (!hmon || !GetMonitorInfoW(hmon, &mi)) return out;
  out.raw_monitor = mi.rcMonitor;
  out.raw_work = mi.rcWork;
  out.metrics.sig.device = utf8(mi.szDevice);
  DISPLAY_DEVICEW dd{};
  dd.cb = sizeof(dd);
  if (EnumDisplayDevicesW(mi.szDevice, 0, &dd, 0)) {
    const std::wstring_view id(dd.DeviceID);
    const std::wstring_view str(dd.DeviceString);
    out.metrics.sig.label = utf8(!id.empty() ? id : str);
  }
  const double mon_w = double(mi.rcMonitor.right - mi.rcMonitor.left) / dpi_scale;
  const double mon_h = double(mi.rcMonitor.bottom - mi.rcMonitor.top) / dpi_scale;
  out.metrics.sig.width = int(std::lround(mon_w));
  out.metrics.sig.height = int(std::lround(mon_h));
  out.metrics.sig.portrait = out.metrics.sig.height > out.metrics.sig.width;
  out.metrics.bounds = {
    double(mi.rcMonitor.left) / dpi_scale,
    double(mi.rcMonitor.top) / dpi_scale,
    mon_w,
    mon_h,
  };
  out.metrics.work_area = {
    double(mi.rcWork.left) / dpi_scale,
    double(mi.rcWork.top) / dpi_scale,
    double(mi.rcWork.right - mi.rcWork.left) / dpi_scale,
    double(mi.rcWork.bottom - mi.rcWork.top) / dpi_scale,
  };
  return out;
}

std::vector<WinDisplay> enumerate_displays(double dpi_scale) {
  struct Context {
    double dpi_scale;
    std::vector<WinDisplay> list;
  } ctx{dpi_scale, {}};
  EnumDisplayMonitors(
    nullptr, nullptr,
    [](HMONITOR hmon, HDC, LPRECT, LPARAM lp) -> BOOL {
      auto *c = reinterpret_cast<Context *>(lp);
      auto item = read_monitor(hmon, c->dpi_scale);
      if (!item.metrics.sig.device.empty()) c->list.push_back(std::move(item));
      return TRUE;
    },
    reinterpret_cast<LPARAM>(&ctx));
  return ctx.list;
}

bool is_window_op(std::string_view op) {
  return op == "enter-cabinet-mode" || op == "exit-cabinet-mode" ||
         op == "toggle-cabinet-mode" || op == "minimize-window" ||
         op == "toggle-maximize";
}

template<class Interface, class Fn, class... Args>
class Callback final : public Interface {
  std::atomic<ULONG> refs_{1};
  Fn fn_;
public:
  explicit Callback(Fn fn) : fn_(std::move(fn)) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **value) override {
    if (!value) return E_POINTER;
    *value = nullptr;
    if (iid != IID_IUnknown && iid != __uuidof(Interface)) return E_NOINTERFACE;
    *value = static_cast<Interface *>(this);
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const auto remaining = --refs_;
    if (!remaining) delete this;
    return remaining;
  }
  HRESULT STDMETHODCALLTYPE Invoke(Args... args) override {
    try { return fn_(args...); } catch (...) { return E_FAIL; }
  }
};

template<class Interface, class... Args, class Fn>
ComPtr<Interface> callback(Fn fn) {
  ComPtr<Interface> result;
  result.Attach(new Callback<Interface, Fn, Args...>(std::move(fn)));
  return result;
}

struct ComString {
  LPWSTR value{};
  ~ComString() { CoTaskMemFree(value); }
  std::wstring_view text() const { return value ? value : L""; }
};

Path exe_path() {
  std::wstring path(32768, 0);
  const auto size = GetModuleFileNameW(nullptr, path.data(), DWORD(path.size()));
  if (!size || size >= path.size()) throw std::runtime_error("无法定位 ArcDeck Studio 程序目录");
  path.resize(size);
  return Path(path).parent_path();
}

bool runtime_ready(decltype(&GetAvailableCoreWebView2BrowserVersionString) probe) {
  for (;;) {
    ComString version;
    if (SUCCEEDED(probe(nullptr, &version.value)) && !version.text().empty()) return true;
    const TASKDIALOG_BUTTON buttons[] = {
      {100, L"前往微软官网下载"},
      {101, L"我已安装，重新检测"},
      {IDCANCEL, L"退出"},
    };
    TASKDIALOGCONFIG setup{};
    setup.cbSize = sizeof setup;
    setup.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION;
    setup.pszWindowTitle = L"ArcDeck Studio";
    setup.pszMainIcon = TD_INFORMATION_ICON;
    setup.pszMainInstruction = L"需要 Microsoft Edge WebView2 Runtime";
    setup.pszContent = L"请安装微软官方 WebView2 Runtime，安装完成后选择重新检测。";
    setup.cButtons = std::size(buttons);
    setup.pButtons = buttons;
    setup.nDefaultButton = 101;
    int choice{};
    if (FAILED(TaskDialogIndirect(&setup, &choice, nullptr, nullptr)) || choice == IDCANCEL) return false;
    if (choice == 100 && reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open",
        L"https://go.microsoft.com/fwlink/p/?LinkId=2124703", nullptr, nullptr, SW_SHOWNORMAL)) <= 32)
      MessageBoxW(nullptr, L"无法打开默认浏览器。请手动访问微软官网安装 WebView2 Runtime。",
                  L"ArcDeck Studio", MB_OK | MB_ICONINFORMATION);
  }
}

class StudioHost {
  HWND window_{};
  ComPtr<ICoreWebView2Controller> controller_;
  ComPtr<ICoreWebView2> view_;
  Path assets_, helper_;
  bool smoke_, navigated_{}, hello_{}, inventory_{}, healthy_{};
  std::string health_attempt_;
  int exit_code_{1};
  std::atomic<bool> busy_{}, updating_{};
  std::mutex mutex_;
  std::condition_variable_any ready_;
  std::deque<std::string> incoming_;
  struct Outgoing { Json message; std::string checked_op; };
  std::deque<Outgoing> outgoing_;
  struct FileResult { Path path; std::string error; };
  struct FileRequest {
    uint32_t request_id;
    uint64_t connection_generation;
    std::string op;
    FileOperation operation;
    std::optional<FileResult> result;
  };
  std::optional<FileRequest> file_;
  FilePicker picker_;
  bool showing_picker_{}, closing_{};
  CloseGuard close_guard_;
  bool fallback_visible_{};
  CabinetModePref cabinet_mode_{};
  bool fullscreen_{};
  std::string active_device_, last_target_device_;
  LONG_PTR saved_style_{}, saved_ex_style_{};
  WINDOWPLACEMENT saved_placement_{};
  bool has_saved_placement_{};
  double zoom_factor_{1.0};
  std::jthread worker_;

  void queue(Json message, std::string checked_op = {}) {
    {
      std::lock_guard guard(mutex_);
      outgoing_.push_back({std::move(message), std::move(checked_op)});
    }
    PostMessageW(window_, outgoing_message, 0, 0);
  }

  void event(const char *op, Json value) {
    if (std::string_view(op) == "update-result" && !value.get("jobId").null()) updating_.store(false);
    queue(Object{{"v", 1}, {"t", "evt"}, {"op", op}, {"data", std::move(value)}});
  }

  void error_response(uint32_t id, const char *message, const char *code = nullptr) {
    Object error{{"message", message}};
    if (code) error["code"] = code;
    queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", false}, {"error", std::move(error)}});
  }

  void post_file(FileRequest request) {
    const auto id = request.request_id;
    std::lock_guard guard(mutex_);
    if (closing_) throw std::runtime_error("窗口已关闭");
    file_ = std::move(request);
    if (!PostMessageW(window_, file_message, id, 0)) {
      file_.reset();
      throw std::runtime_error("无法投递文件选择请求");
    }
  }

  void show_file(uint32_t id) {
    FileDialogSpec spec{};
    {
      std::lock_guard guard(mutex_);
      if (showing_picker_ || closing_ || !file_ || file_->request_id != id || file_->result) return;
      spec = file_->operation.dialog;
    }
    showing_picker_ = true;
    FileResult result;
    try { result.path = picker_.show(window_, spec); }
    catch (const std::exception &e) { result.error = e.what(); }
    showing_picker_ = false;
    {
      std::lock_guard guard(mutex_);
      if (!file_ || file_->request_id != id) return;
      file_->result = closing_ ? FileResult{} : std::move(result);
    }
    ready_.notify_one();
  }

  bool close_window(HWND hwnd) {
    bool pending;
    {
      std::lock_guard guard(mutex_);
      pending = file_.has_value();
      if (updating_.load() || (!pending && busy_.load())) return false;
      closing_ = true;
      if (pending && !showing_picker_ && file_->operation.resume)
        file_->result = FileResult{};
    }
    if (showing_picker_) picker_.cancel();
    else if (pending) ready_.notify_one();
    else DestroyWindow(hwnd);
    return true;
  }

  void fallback_close() {
    KillTimer(window_, close_timer);
    // A second close while the front-end dialog is open may be cancelled.
    // Keep that dialog's token valid unless the user actually exits.
    if (!close_guard_.held()) close_guard_.reset();
    if (updating_.load() || fallback_visible_) return;
    fallback_visible_ = true;
    const int choice = MessageBoxW(window_, L"仍在等待界面确认关闭。直接退出可能丢失未保存的改动，确定退出吗？",
                                   L"ArcDeck Studio", MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2);
    fallback_visible_ = false;
    if (choice == IDYES && !close_window(window_))
      MessageBoxW(window_, L"设备操作尚未完成，请等待完成后再关闭。", L"ArcDeck Studio",
                  MB_OK | MB_ICONINFORMATION);
  }

  void request_close() {
    if (updating_.load() || fallback_visible_) return;
    // The file picker posts WM_CLOSE again after completing a confirmed close.
    if (closing_ || !close_guard_.enabled || !navigated_ || smoke_) {
      close_window(window_);
      return;
    }
    if (close_guard_.held()) { fallback_close(); return; }
    const auto id = close_guard_.request(GetTickCount64());
    if (!id) return;
    if (!SetTimer(window_, close_timer, CloseGuard::timeout_ms, nullptr)) { fallback_close(); return; }
    event("close-requested", Object{{"requestId", id}});
  }

  // Executed by flush on the window thread, never inside a WebView callback.
  void close_control(const Json &request) {
    const auto id = request.get("id").integer(1);
    const auto &op = request.get("op").string();
    const auto &args = request.get("args");
    try {
      if (op == "close-guard") {
        if (!args.array().empty()) throw std::runtime_error("关闭拦截无需参数");
        close_guard_.enabled = true;
      } else if (op == "close-window" && args.array().empty()) {
        // Renderer-initiated close (e.g. cabinet topbar × after dirty-confirm).
        close_guard_.reset();
        KillTimer(window_, close_timer);
        if (!close_window(window_)) error_response(id, "设备操作尚未完成，请稍后重试", "busy");
        return;
      } else {
        if (args.array().size() != 1 || !close_guard_.reply(args.at(0).integer(1), op == "hold-close")) {
          error_response(id, "关闭请求已失效", "stale-close");
          return;
        }
        KillTimer(window_, close_timer);
        if (op == "close-window") {
          if (!close_window(window_)) error_response(id, "设备操作尚未完成，请稍后重试", "busy");
          return; // Destruction ends the transport; no success response is needed.
        }
      }
      queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", true}, {"result", true}});
    } catch (const std::exception &e) { error_response(id, e.what()); }
  }

  WinDisplay current_display() const {
    return read_monitor(MonitorFromWindow(window_, MONITOR_DEFAULTTONEAREST), window_dpi_scale(window_));
  }

  RectDip content_dip(double dpi_scale) const {
    RECT client{};
    GetClientRect(window_, &client);
    POINT origin{0, 0};
    ClientToScreen(window_, &origin);
    return {
      double(origin.x) / dpi_scale,
      double(origin.y) / dpi_scale,
      double(client.right - client.left) / dpi_scale,
      double(client.bottom - client.top) / dpi_scale,
    };
  }

  void send_window_state() {
    if (!navigated_ || smoke_ || !IsWindow(window_)) return;
    const double dpi_scale = window_dpi_scale(window_);
    const auto disp = current_display();
    const bool maximized = !fullscreen_ && bool(IsZoomed(window_));
    const bool cabinet_shell = fullscreen_ && disp.metrics.sig.portrait &&
                               !active_device_.empty() && disp.metrics.sig.device == active_device_;
    const auto &area = fullscreen_ ? disp.metrics.bounds : disp.metrics.work_area;
    event("window-state", Object{
      {"maximized", maximized},
      {"fullScreen", fullscreen_},
      {"shell", cabinet_shell ? "cabinet" : "desktop"},
      {"portrait", disp.metrics.sig.portrait},
      {"cabinetEnabled", cabinet_mode_.enabled},
      {"cabinet", cabinet_geometry(area, content_dip(dpi_scale), zoom_factor_, fullscreen_ || maximized)},
    });
  }

  void enter_fullscreen(const WinDisplay &target) {
    if (!fullscreen_) {
      saved_style_ = GetWindowLongPtrW(window_, GWL_STYLE);
      saved_ex_style_ = GetWindowLongPtrW(window_, GWL_EXSTYLE);
      saved_placement_ = {};
      saved_placement_.length = sizeof(saved_placement_);
      has_saved_placement_ = bool(GetWindowPlacement(window_, &saved_placement_));
    }
    fullscreen_ = true;
    active_device_ = target.metrics.sig.device;
    const LONG_PTR style = (saved_style_ & ~(WS_CAPTION | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU | WS_MAXIMIZE)) | WS_POPUP;
    const LONG_PTR ex_style = saved_ex_style_ & ~(WS_EX_DLGMODALFRAME | WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE);
    SetWindowLongPtrW(window_, GWL_STYLE, style);
    SetWindowLongPtrW(window_, GWL_EXSTYLE, ex_style);
    const auto &rc = target.raw_monitor;
    SetWindowPos(window_, HWND_TOP, rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top,
                 SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    fitted();
  }

  void leave_fullscreen() {
    if (!fullscreen_) return;
    fullscreen_ = false;
    active_device_.clear();
    SetWindowLongPtrW(window_, GWL_STYLE, saved_style_);
    SetWindowLongPtrW(window_, GWL_EXSTYLE, saved_ex_style_);
    if (has_saved_placement_) SetWindowPlacement(window_, &saved_placement_);
    SetWindowPos(window_, nullptr, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    fitted();
  }

  void update_layout() {
    if (!IsWindow(window_) || smoke_) return;
    auto disp = current_display();
    if (fullscreen_ && (!disp.metrics.sig.portrait || disp.metrics.sig.device != active_device_)) {
      leave_fullscreen();
      disp = current_display();
    }
    const double zoom = portrait_zoom(disp.metrics.bounds.width, disp.metrics.bounds.height);
    if (controller_ && std::abs(zoom_factor_ - zoom) > 0.001) {
      if (SUCCEEDED(controller_->put_ZoomFactor(zoom))) zoom_factor_ = zoom;
    }
    send_window_state();
  }

  void sync_cabinet(bool requested) {
    if (!IsWindow(window_) || smoke_) return;
    const double dpi_scale = window_dpi_scale(window_);
    const auto list = enumerate_displays(dpi_scale);
    std::vector<DisplayMetrics> metrics;
    metrics.reserve(list.size());
    for (const auto &d : list) metrics.push_back(d.metrics);
    const auto *matched = match_cabinet_display(metrics, cabinet_mode_);
    const WinDisplay *target = nullptr;
    if (matched) target = &list[size_t(matched - metrics.data())];
    const std::string target_dev = target ? target->metrics.sig.device : std::string();
    const bool restore = target && target_dev != active_device_ &&
                         (requested || target_dev != last_target_device_);
    last_target_device_ = target_dev;
    if (!active_device_.empty() && active_device_ != last_target_device_) leave_fullscreen();
    if (restore) enter_fullscreen(*target);
    update_layout();
  }

  Json set_cabinet_mode(bool enabled) {
    const auto disp = current_display();
    if (enabled && !disp.metrics.sig.portrait)
      return Object{{"ok", false}, {"reason", "landscape"}};
    CabinetModePref next{enabled, enabled ? std::optional<DisplaySignature>(disp.metrics.sig) : std::nullopt};
    save_cabinet_mode_file(next);
    cabinet_mode_ = next;
    sync_cabinet(enabled);
    return Object{{"ok", true}};
  }

  void window_control(const Json &request) {
    const auto id = request.get("id").integer(1);
    const auto &op = request.get("op").string();
    try {
      Json result = true;
      if (op == "enter-cabinet-mode") result = set_cabinet_mode(true);
      else if (op == "exit-cabinet-mode") result = set_cabinet_mode(false);
      else if (op == "toggle-cabinet-mode") result = set_cabinet_mode(!fullscreen_);
      else if (op == "minimize-window") ShowWindow(window_, SW_MINIMIZE);
      else if (op == "toggle-maximize") {
        if (fullscreen_) {
          result = false;
        } else {
          const bool maximize = !IsZoomed(window_);
          PostMessageW(window_, WM_SYSCOMMAND, maximize ? SC_MAXIMIZE : SC_RESTORE, 0);
          result = maximize;
        }
      }
      queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", true}, {"result", std::move(result)}});
    } catch (const std::exception &e) { error_response(id, e.what()); }
  }

  void run(std::stop_token stop) {
    const auto com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    if (FAILED(com)) { event("fault", "无法初始化 Windows 原生服务"); return; }
    {
      StudioBackend backend(window_, helper_, assets_.parent_path(),
                            [&](const char *op, Json data) { event(op, std::move(data)); });
      while (!stop.stop_requested()) {
        std::string message;
        std::optional<FileRequest> completed;
        {
          std::unique_lock guard(mutex_);
          ready_.wait_for(guard, stop, std::chrono::milliseconds(5), [&] {
            return (file_ && file_->result) || (!closing_ && !incoming_.empty());
          });
          if (stop.stop_requested()) break;
          if (file_ && file_->result) {
            completed.emplace(FileRequest{file_->request_id, file_->connection_generation, file_->op,
                                          std::move(file_->operation), std::move(file_->result)});
            file_->operation.resume = {};
            file_->result.reset();
            busy_.store(true);
          } else if (!closing_ && !incoming_.empty()) {
            message = std::move(incoming_.front());
            incoming_.pop_front();
            busy_.store(true);
          }
        }
        if (completed) {
          const auto id = completed->request_id;
          try {
            auto &result = *completed->result;
            if (!result.error.empty()) throw std::runtime_error(result.error);
            if (!result.path.empty() && completed->connection_generation != backend.connection_generation())
              throw std::runtime_error("连接已变化，请重新发起文件操作");
            queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", true},
                         {"result", completed->operation.resume(result.path)}}, smoke_ ? completed->op : "");
          } catch (const std::exception &e) { error_response(id, e.what()); }
          {
            std::lock_guard guard(mutex_);
            file_.reset();
            busy_.store(false);
            if (closing_) PostMessageW(window_, WM_CLOSE, 0, 0);
          }
        } else if (!message.empty()) {
          uint32_t id{};
          bool responded = false, starting_update = false;
          try {
            const auto request = Json::parse(message);
            if (request.get("v").integer() == 1 && request.get("t").string() == "req") {
              id = request.get("id").integer(1);
              const auto op = request.get("op").string();
              if (op == "close-guard" || op == "hold-close" || op == "cancel-close" || op == "close-window") {
                busy_.store(false);
                queue(request, "close");
                continue;
              }
              if (is_window_op(op)) {
                busy_.store(false);
                queue(request, "window");
                continue;
              }
              if (op == "studio-update-start" || op == "firmware-online-flash") {
                std::lock_guard guard(mutex_);
                if (file_ || updating_.exchange(true))
                  throw UpdateFailure("busy", "另一个文件操作或更新任务正在运行");
                starting_update = true;
              }
              const auto respond = [&](Json result) {
                if (responded) return;
                responded = true;
                queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", true}, {"result", std::move(result)}},
                      op == "hello" || op == "inventory" ? op : "");
              };
              if (backend.picks_file(op)) {
                bool pending;
                {
                  std::lock_guard guard(mutex_);
                  pending = file_.has_value();
                }
                if (pending) error_response(id, "busy", "busy");
                else post_file({id, backend.connection_generation(), op,
                                backend.prepare_file(op, request.get("args")), {}});
              } else if (op == "update-check") {
                // Answered from the check thread; this device loop goes straight back to ticking.
                backend.check_updates(request.get("args"), [this, id](Json result, std::exception_ptr failure) {
                  if (!failure) {
                    queue(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", true}, {"result", std::move(result)}});
                    return;
                  }
                  try { std::rethrow_exception(failure); }
                  catch (const UpdateFailure &e) { error_response(id, e.what(), e.code); }
                  catch (const std::exception &e) { error_response(id, e.what()); }
                  catch (...) { error_response(id, "检查更新失败"); }
                });
                responded = true;
              } else {
                respond(backend.dispatch(op, request.get("args"), respond));
              }
            }
          } catch (const UpdateFailure &e) {
            if (starting_update && !responded) updating_.store(false);
            if (id && !responded) error_response(id, e.what(), e.code);
          } catch (const std::exception &e) {
            if (starting_update && !responded) updating_.store(false);
            if (id && !responded) error_response(id, e.what());
          }
          busy_.store(false);
        }
        backend.tick();
      }
    }
    CoUninitialize();
  }

  void flush() {
    std::deque<Outgoing> messages;
    {
      std::lock_guard guard(mutex_);
      messages.swap(outgoing_);
    }
    if (!view_) return;
    for (auto &msg : messages) {
      if (msg.checked_op == "close") {
        close_control(msg.message);
        if (closing_) return;
        continue;
      }
      if (msg.checked_op == "window") {
        window_control(msg.message);
        continue;
      }
      // flush() runs on the UI thread: a conversion failure (e.g. invalid UTF-8
      // that slipped into a result) must become an ordinary error response for
      // that request, never an exception escaping the window procedure.
      std::wstring text;
      try {
        text = wide(msg.message.dump());
      } catch (const std::exception &) {
        try {
          const auto &id = msg.message.get("id");
          if (msg.message.get("t").null() || msg.message.get("t").string() != "res" || id.null()) continue;
          text = wide(Json(Object{{"v", 1}, {"t", "res"}, {"id", id}, {"ok", false},
                                  {"error", Object{{"message", "返回数据包含无效文本，已拒绝"}}}}).dump());
        } catch (const std::exception &) { continue; }
      }
      if (FAILED(view_->PostWebMessageAsJson(text.c_str()))) continue;
      if (msg.checked_op == "hello") hello_ = true;
      if (msg.checked_op == "inventory") inventory_ = true;
    }
    acknowledge_ready();
  }

  void acknowledge_ready() {
    if (!navigated_ || !hello_ || !inventory_) return;
    if (smoke_) {
      exit_code_ = 0;
      DestroyWindow(window_);
    } else if (!healthy_) {
      try {
        write_studio_health(health_attempt_);
        healthy_ = true;
        KillTimer(window_, health_timer);
      } catch (const std::exception &) { SetTimer(window_, health_timer, 500, nullptr); }
    }
  }

  void fitted() {
    if (!controller_) return;
    RECT size{};
    GetClientRect(window_, &size);
    controller_->put_Bounds(size);
  }

  void error(const wchar_t *message) {
    if (!smoke_) MessageBoxW(window_, message, L"ArcDeck Studio", MB_OK | MB_ICONERROR);
    exit_code_ = 1;
    DestroyWindow(window_);
  }

  HRESULT wire() {
    ComPtr<ICoreWebView2_3> virtual_host;
    ComPtr<ICoreWebView2Settings> settings;
    if (FAILED(view_->QueryInterface(__uuidof(ICoreWebView2_3), reinterpret_cast<void **>(virtual_host.GetAddressOf()))) ||
        FAILED(view_->get_Settings(&settings)) ||
        FAILED(virtual_host->SetVirtualHostNameToFolderMapping(L"app.arcdeck", assets_.c_str(),
                                                               COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY)))
      return E_FAIL;
    settings->put_AreHostObjectsAllowed(FALSE);
    settings->put_AreDevToolsEnabled(FALSE);
    settings->put_AreDefaultContextMenusEnabled(FALSE);
    settings->put_IsStatusBarEnabled(FALSE);
    settings->put_IsZoomControlEnabled(FALSE);
    EventRegistrationToken token{};
    auto navigate = callback<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2 *,
      ICoreWebView2NavigationStartingEventArgs *>([](auto *, auto *args) {
        ComString uri;
        if (FAILED(args->get_Uri(&uri.value)) || uri.text() != page) args->put_Cancel(TRUE);
        return S_OK;
      });
    auto block_frame = callback<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2 *,
      ICoreWebView2NavigationStartingEventArgs *>([](auto *, auto *args) { return args->put_Cancel(TRUE); });
    auto popup = callback<ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2 *,
      ICoreWebView2NewWindowRequestedEventArgs *>([](auto *, auto *args) { return args->put_Handled(TRUE); });
    auto permission = callback<ICoreWebView2PermissionRequestedEventHandler, ICoreWebView2 *,
      ICoreWebView2PermissionRequestedEventArgs *>([](auto *, auto *args) {
        return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
      });
    auto messages = callback<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2 *,
      ICoreWebView2WebMessageReceivedEventArgs *>([this](auto *, auto *args) {
        ComString source, json;
        if (FAILED(args->get_Source(&source.value)) || source.text() != page ||
            FAILED(args->get_WebMessageAsJson(&json.value)) || json.text().size() > max_request) return S_OK;
        auto request = utf8(json.text());
        if (request.size() > max_request) return S_OK;
        // Dispatch window-close handshake ops directly to the UI queue so a long
        // worker call (e.g. 11s zero-drift or PRIME flash) never stalls close-guard.
        try {
          const auto parsed = Json::parse(request);
          if (parsed.get("v").integer() == 1 && parsed.get("t").string() == "req") {
            const auto &op = parsed.get("op").string();
            if (op == "close-guard" || op == "hold-close" || op == "cancel-close" || op == "close-window") {
              queue(parsed, "close");
              return S_OK;
            }
            if (is_window_op(op)) {
              queue(parsed, "window");
              return S_OK;
            }
          }
        } catch (const std::exception &) {}
        {
          std::lock_guard guard(mutex_);
          if (incoming_.size() >= 64) return E_FAIL;
          incoming_.push_back(std::move(request));
        }
        ready_.notify_one();
        return S_OK;
      });
    auto loaded = callback<ICoreWebView2NavigationCompletedEventHandler, ICoreWebView2 *,
      ICoreWebView2NavigationCompletedEventArgs *>([this](auto *, auto *args) {
        BOOL success{};
        if (FAILED(args->get_IsSuccess(&success)) || !success) {
          error(L"无法加载 ArcDeck Studio 界面，请检查 web 资源目录。");
          return S_OK;
        }
        navigated_ = true;
        if (!smoke_) {
          KillTimer(window_, startup_timer);
          exit_code_ = 0;
          cabinet_mode_ = load_cabinet_mode_file();
          ShowWindow(window_, SW_SHOWNORMAL);
          sync_cabinet(false);
          UpdateWindow(window_);
        }
        acknowledge_ready();
        return S_OK;
      });
    if (FAILED(view_->add_NavigationStarting(navigate.Get(), &token)) ||
        FAILED(view_->add_FrameNavigationStarting(block_frame.Get(), &token)) ||
        FAILED(view_->add_NewWindowRequested(popup.Get(), &token)) ||
        FAILED(view_->add_PermissionRequested(permission.Get(), &token)) ||
        FAILED(view_->add_WebMessageReceived(messages.Get(), &token)) ||
        FAILED(view_->add_NavigationCompleted(loaded.Get(), &token))) return E_FAIL;
    return view_->Navigate(page);
  }

  static LRESULT CALLBACK window_proc(HWND hwnd, UINT message, WPARAM wp, LPARAM lp) {
    if (message == WM_NCCREATE) {
      const auto params = reinterpret_cast<const CREATESTRUCTW *>(lp);
      SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(params->lpCreateParams));
    }
    auto *host = reinterpret_cast<StudioHost *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (!host) return DefWindowProcW(hwnd, message, wp, lp);
    switch (message) {
      case WM_SIZE:
        if (host->controller_) host->controller_->put_IsVisible(wp != SIZE_MINIMIZED);
        host->fitted();
        if (host->navigated_ && !host->smoke_ && wp != SIZE_MINIMIZED)
          host->update_layout();
        return 0;
      case WM_MOVE:
      case WM_EXITSIZEMOVE:
        if (host->navigated_ && !host->smoke_)
          SetTimer(hwnd, layout_timer, 150, nullptr);
        return 0;
      case WM_DISPLAYCHANGE:
      case WM_DPICHANGED:
        if (host->navigated_ && !host->smoke_)
          SetTimer(hwnd, display_timer, 600, nullptr);
        break;
      case WM_GETMINMAXINFO: {
        if (host->fullscreen_) return 0;
        const auto limits = reinterpret_cast<MINMAXINFO *>(lp);
        const bool portrait = host->current_display().metrics.sig.portrait;
        limits->ptMinTrackSize = {portrait ? 480 : 720, 640};
        return 0;
      }
      case WM_TIMER:
        if (wp == close_timer) {
          if (host->close_guard_.expired(GetTickCount64())) host->fallback_close();
          return 0;
        }
        if (wp == layout_timer) {
          KillTimer(hwnd, layout_timer);
          host->update_layout();
          return 0;
        }
        if (wp == display_timer) {
          KillTimer(hwnd, display_timer);
          host->sync_cabinet(false);
          return 0;
        }
        if (wp == startup_timer) { host->error(L"ArcDeck Studio 初始化超时，请重新启动。"); return 0; }
        if (wp == health_timer) { host->acknowledge_ready(); return 0; }
        break;
      case outgoing_message:
        host->flush();
        return 0;
      case file_message:
        host->show_file(uint32_t(wp));
        return 0;
      case studio_update_exit_message:
        host->flush();
        DestroyWindow(hwnd);
        return 0;
      case WM_CLOSE:
        host->request_close();
        return 0;
      case WM_DESTROY:
        {
          std::lock_guard guard(host->mutex_);
          host->closing_ = true;
          host->file_.reset();
        }
        host->picker_.cancel();
        KillTimer(hwnd, startup_timer);
        KillTimer(hwnd, health_timer);
        KillTimer(hwnd, close_timer);
        KillTimer(hwnd, layout_timer);
        KillTimer(hwnd, display_timer);
        PostQuitMessage(host->exit_code_);
        return 0;
      default: break;
    }
    return DefWindowProcW(hwnd, message, wp, lp);
  }

public:
  StudioHost(Path assets, Path helper, bool smoke, std::string health_attempt)
    : assets_(std::move(assets)), helper_(std::move(helper)), smoke_(smoke),
      health_attempt_(std::move(health_attempt)) {}

  int open(HINSTANCE instance, decltype(&CreateCoreWebView2EnvironmentWithOptions) create, const Path &profile) {
    WNDCLASSEXW type{};
    type.cbSize = sizeof(type);
    type.lpfnWndProc = window_proc;
    type.hInstance = instance;
    type.lpszClassName = window_class;
    type.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    type.hIcon = static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(1), IMAGE_ICON, 0, 0, LR_DEFAULTSIZE));
    type.hIconSm = static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(1), IMAGE_ICON, 16, 16, 0));
    type.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    if (!RegisterClassExW(&type)) throw std::runtime_error("无法注册 ArcDeck Studio 窗口");
    window_ = CreateWindowExW(0, window_class, L"ArcDeck Studio", WS_OVERLAPPEDWINDOW,
                              CW_USEDEFAULT, CW_USEDEFAULT, 1200, 840, nullptr, nullptr, instance, this);
    if (!window_) throw std::runtime_error("无法创建 ArcDeck Studio 窗口");
    worker_ = std::jthread([this](std::stop_token stop) { run(stop); });
    auto environment_callback = callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,
      HRESULT, ICoreWebView2Environment *>([this](HRESULT status, auto *environment) {
        if (!IsWindow(window_)) return E_ABORT;
        if (FAILED(status) || !environment) { error(L"无法初始化 WebView2 环境。"); return S_OK; }
        auto controller_callback = callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,
          HRESULT, ICoreWebView2Controller *>([this](HRESULT result, auto *controller) {
            if (!IsWindow(window_)) return E_ABORT;
            if (FAILED(result) || !controller) { error(L"无法创建 WebView2 控件。"); return S_OK; }
            controller_ = controller;
            if (FAILED(controller_->get_CoreWebView2(&view_)) || !view_ || FAILED(wire()))
              error(L"无法初始化 ArcDeck Studio 页面。");
            else fitted();
            return S_OK;
          });
        if (FAILED(environment->CreateCoreWebView2Controller(window_, controller_callback.Get())))
          error(L"无法启动 WebView2 控件。");
        return S_OK;
      });
    SetTimer(window_, startup_timer, 20000, nullptr);
    if (FAILED(create(nullptr, profile.c_str(), nullptr, environment_callback.Get())))
      error(L"无法启动 WebView2 Runtime。");
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
    worker_.request_stop();
    worker_.join();
    if (controller_) controller_->Close();
    view_.Reset();
    controller_.Reset();
    return int(msg.wParam);
  }
};
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
  int argc{};
  auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  const bool smoke = argv && argc == 2 && std::wstring_view(argv[1]) == L"--smoke-test";
  struct Args { LPWSTR *value; ~Args() { if (value) LocalFree(value); } } args{argv};
  try {
    std::string health_attempt;
    if (argv && argc == 3 && std::wstring_view(argv[1]) == L"--update-health") {
      health_attempt = utf8(argv[2]);
      if (!valid_update_token(health_attempt)) throw std::runtime_error("更新启动令牌无效");
    }
    const auto directory = exe_path();
    const auto loader_path = directory / L"WebView2Loader.dll";
    const auto loader = LoadLibraryExW(loader_path.c_str(), nullptr,
      LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!loader) throw std::runtime_error("WebView2Loader.dll 缺失或无法加载，请重新安装 ArcDeck Studio");
    const auto probe = std::bit_cast<decltype(&GetAvailableCoreWebView2BrowserVersionString)>(
      GetProcAddress(loader, "GetAvailableCoreWebView2BrowserVersionString"));
    const auto create = std::bit_cast<decltype(&CreateCoreWebView2EnvironmentWithOptions)>(
      GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions"));
    if (!probe || !create) throw std::runtime_error("WebView2Loader.dll 与 ArcDeck Studio 不兼容");
    if (!runtime_ready(probe)) return 0;
    const auto assets = directory / L"app";
    if (!std::filesystem::is_regular_file(assets / L"index.html")) throw std::runtime_error("ArcDeck Studio 的 web 资源缺失");
    const auto profile = app_data() / L"WebView2";
    std::filesystem::create_directories(profile);
    StudioHost host(assets, directory / L"ArcDeckPortHelper.exe", smoke, std::move(health_attempt));
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)))
      throw std::runtime_error("无法初始化 Windows 窗口服务");
    struct ComScope { ~ComScope() { CoUninitialize(); } } com;
    return host.open(instance, create, profile);
  } catch (const std::exception &e) {
    if (!smoke) MessageBoxW(nullptr, wide(e.what()).c_str(), L"ArcDeck Studio", MB_OK | MB_ICONERROR);
    return 1;
  }
}
