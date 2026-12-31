// Loaded only by the packaged Electron main process. Windows attributes consent
// to the calling app; System32 helpers are not eligible for the Wi-Fi prompt.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Devices.WiFi.h>
#include <node_api.h>
#include <cstring>

namespace {
using namespace winrt::Windows::Devices::WiFi;
using namespace winrt::Windows::Foundation;
// Electron is renamed at packaging time. Resolve the stable Node-API exports
// on the loaded executable, without loading a node.dll from the search path.
template<class T> T host(const char* name) {
    auto symbol = GetProcAddress(GetModuleHandleW(nullptr), name);
    T fn = nullptr;
    static_assert(sizeof(fn) == sizeof(symbol));
    std::memcpy(&fn, &symbol, sizeof(fn));
    return fn;
}
const char* accessState(bool begin) noexcept {
    // All calls are serialized on the main thread. Poll the same operation;
    // never wait synchronously for user input or schedule a second request.
    static IAsyncOperation<WiFiAccessStatus> pending{nullptr};
    try {
        if (!pending && begin) pending = WiFiAdapter::RequestAccessAsync();
        if (!pending) return "unavailable";
        if (pending.Status() == AsyncStatus::Started) return "pending";
        auto done = std::move(pending);
        switch (done.GetResults()) {
            case WiFiAccessStatus::Allowed: return "allowed";
            case WiFiAccessStatus::DeniedByUser: return "denied";
            // System policy / missing capability need not be location denial.
            case WiFiAccessStatus::DeniedBySystem: return "restricted";
            default: return "unavailable";
        }
    } catch (...) { pending = nullptr; return "unavailable"; }
}
napi_value check(napi_env env, napi_callback_info info) {
    auto args = host<decltype(&napi_get_cb_info)>("napi_get_cb_info");
    auto boolean = host<decltype(&napi_get_value_bool)>("napi_get_value_bool");
    auto string = host<decltype(&napi_create_string_utf8)>("napi_create_string_utf8");
    napi_value argv[2]{}, result{};
    size_t argc = 2;
    bool begin = false;
    if (!args || !boolean || !string || args(env,info,&argc,argv,nullptr,nullptr)!=napi_ok || argc!=1 ||
        boolean(env,argv[0],&begin)!=napi_ok) return nullptr;
    return string(env,accessState(begin),NAPI_AUTO_LENGTH,&result)==napi_ok ? result : nullptr;
}
}
NAPI_MODULE_INIT() {
    (void)exports;
    auto create = host<decltype(&napi_create_function)>("napi_create_function");
    napi_value fn{};
    return create && create(env,"wifiAccess",NAPI_AUTO_LENGTH,check,nullptr,&fn)==napi_ok ? fn : nullptr;
}
