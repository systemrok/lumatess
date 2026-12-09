// Portable Windows entry point. Resolve the runtime beside this EXE, never via PATH.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string>

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR tail, int) {
    wchar_t self[32768];
    DWORD n = GetModuleFileNameW(nullptr, self, ARRAYSIZE(self));
    if (!n || n == ARRAYSIZE(self)) return 1;
    std::wstring dir(self, n);
    dir.resize(dir.find_last_of(L'\\') + 1);
    dir += L"runtime";
    const std::wstring exe = dir + L"\\Lumatess.exe";
    std::wstring args = L"\"" + exe + L"\"";
    if (*tail) { args += L' '; args += tail; }
    STARTUPINFOW startup{}; startup.cb = sizeof(startup);
    PROCESS_INFORMATION child{};
    if (!CreateProcessW(exe.c_str(), &args[0], nullptr, nullptr, FALSE, 0,
                        nullptr, dir.c_str(), &startup, &child)) {
        MessageBoxW(nullptr, L"Lumatess could not start. Extract the entire ZIP to a local folder and keep the runtime folder beside Lumatess.exe.",
                    L"Lumatess", MB_OK | MB_ICONERROR);
        return 1;
    }
    CloseHandle(child.hThread);
    WaitForSingleObject(child.hProcess, INFINITE);
    DWORD code = 1; GetExitCodeProcess(child.hProcess, &code);
    CloseHandle(child.hProcess);
    return static_cast<int>(code);
}
