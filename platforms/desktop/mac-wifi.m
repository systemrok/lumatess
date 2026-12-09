// Lumatess macOS main-process addon. Raw station records are for setup-mac.js,
// which validates identifiers and keeps manual entry available when hints are absent.
#import <Foundation/Foundation.h>
#import <CoreWLAN/CoreWLAN.h>
#import <CoreLocation/CoreLocation.h>

#include <node_api.h>
#include <stdbool.h>

#if !__has_feature(objc_arc)
#error mac-wifi.m requires Objective-C ARC
#endif

// All native state belongs to the process main thread. No JS handle or environment
// is captured by a delegate or a timer, and no authorization is requested on load.
@interface LumatessWiFiConsent : NSObject <CLLocationManagerDelegate>
@property(nonatomic, strong) CLLocationManager *manager;
@end
static LumatessWiFiConsent *pendingConsent;

static NSString *AuthorizationState(CLLocationManager *manager) {
    @try {
        if (![CLLocationManager locationServicesEnabled]) return @"disabled";
        if (@available(macOS 11.0, *)) {
            if (!manager) manager = [[CLLocationManager alloc] init];
            if (!manager) return @"unavailable";
            // Some macOS SDKs mark the WhenInUse enum spelling unavailable on
            // Mac. Preserve the JS adapter's mapping of the two allowed raw values.
            switch ((NSInteger)manager.authorizationStatus) {
                case kCLAuthorizationStatusNotDetermined: return @"undecided";
                case kCLAuthorizationStatusRestricted: return @"restricted";
                case kCLAuthorizationStatusDenied: return @"denied";
                case kCLAuthorizationStatusAuthorizedAlways:
                case 4: return @"allowed";
                default: return @"unavailable";
            }
        }
    } @catch (NSException *ignored) { /* no OS exception details cross into JS */ }
    return @"unavailable";
}

static NSString *CurrentAuthorization(void) {
    NSString *state = AuthorizationState(pendingConsent.manager);
    if ([state isEqualToString:@"allowed"] || [state isEqualToString:@"denied"] ||
        [state isEqualToString:@"restricted"] || [state isEqualToString:@"disabled"]) pendingConsent = nil;
    return state;
}

@implementation LumatessWiFiConsent
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    // Core Location delivers callbacks on its manager's creation thread.
    if ([NSThread isMainThread] && pendingConsent == self && self.manager == manager)
        (void)CurrentAuthorization();
}
@end

static NSString *BeginConsent(void) {
    @try {
        NSString *state = CurrentAuthorization();
        if (![state isEqualToString:@"undecided"] || pendingConsent) return state;
        // Without the bundle's purpose text, do not invoke the privacy API.
        id purpose = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSLocationUsageDescription"];
        if (![purpose isKindOfClass:[NSString class]] || ![(NSString *)purpose length])
            return @"unavailable";

        if (@available(macOS 11.0, *)) {
            LumatessWiFiConsent *owner = [[LumatessWiFiConsent alloc] init];
            CLLocationManager *manager = [[CLLocationManager alloc] init];
            if (!owner || !manager) return @"unavailable";
            state = AuthorizationState(manager);
            if (![state isEqualToString:@"undecided"]) return state;
            owner.manager = manager;
            pendingConsent = owner; // CLLocationManager's delegate is weak.
            manager.delegate = owner;
            // The system sheet has no decision deadline. Hold this sole client until it settles.
            [manager requestWhenInUseAuthorization];
            return state; // immediate status, not evidence of a user decision
        }
    } @catch (NSException *ignored) { pendingConsent = nil; }
    return @"unavailable";
}

static NSString *MissingBSSIDAccess(void) {
    NSString *state = CurrentAuthorization(); // passive: never calls BeginConsent
    return @{@"disabled": @"location-off", @"undecided": @"location-undecided",
             @"restricted": @"location-restricted", @"denied": @"location-denied",
             @"allowed": @"authorized-no-bssid"}[state];
}

static BOOL IsStation(CWInterface *device) {
    return [device powerOn] && [device interfaceMode] == kCWInterfaceModeStation;
}

static NSDictionary *ReadHints(CWInterface *device) {
    NSMutableDictionary *sample = [NSMutableDictionary dictionary];
    @try {
        NSString *encoded = [[device ssidData] base64EncodedStringWithOptions:0];
        if (encoded) sample[@"ssid64"] = encoded;
    } @catch (NSException *ignored) { /* SSID failure does not erase the BSSID */ }
    @try {
        NSString *bssid = [[device bssid] copy];
        if (bssid) sample[@"bssid"] = bssid;
    } @catch (NSException *ignored) { sample[@"bssidReadFailed"] = @YES; }
    return sample;
}

static NSData *StationJSON(bool hints, bool diagnostics) {
    NSMutableArray *rows = [NSMutableArray array];
    for (CWInterface *device in [[CWWiFiClient sharedWiFiClient] interfaces]) {
        if (!IsStation(device)) continue;
        // Keep an unnamed station visible to JS's complete-inventory validator.
        NSMutableDictionary *row = [NSMutableDictionary dictionary];
        row[@"interface"] = [device interfaceName] ?: (id)[NSNull null];
        if (!hints) {
            [rows addObject:row];
            continue;
        }
        NSDictionary *first = ReadHints(device);
        NSDictionary *last = ReadHints(device);
        if (!IsStation(device)) continue;
        if (![first isEqualToDictionary:last]) {
            row[@"changed"] = @YES;
        } else {
            [row addEntriesFromDictionary:last];
            if (diagnostics && ![last[@"bssid"] length] && !last[@"bssidReadFailed"]) {
                NSString *access = MissingBSSIDAccess();
                if (access) row[@"access"] = access;
            }
        }
        [rows addObject:row];
    }
    return [NSJSONSerialization dataWithJSONObject:rows options:0 error:NULL];
}

// Strict arity, including extra arguments. Do not coerce truthy inputs into a
// request to read identifiers. Reject Worker calls before touching either framework.
static bool CheckCall(napi_env env, napi_callback_info info, size_t expected, bool *flags) {
    if (![NSThread isMainThread]) {
        napi_throw_error(env, NULL, "Wi-Fi addon requires the main thread");
        return false;
    }
    napi_value args[3];
    size_t count = sizeof(args) / sizeof(args[0]);
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != expected) {
        napi_throw_type_error(env, NULL, "Unexpected Wi-Fi addon argument count");
        return false;
    }
    for (size_t i = 0; i < expected; i++) {
        if (napi_get_value_bool(env, args[i], &flags[i]) != napi_ok) {
            napi_throw_type_error(env, NULL, "Wi-Fi snapshot flags must be booleans");
            return false;
        }
    }
    return true;
}

static napi_value JSString(napi_env env, const char *bytes, size_t length) {
    napi_value result;
    if (napi_create_string_utf8(env, bytes, length, &result) == napi_ok) return result;
    napi_throw_error(env, NULL, "Wi-Fi addon result unavailable");
    return NULL;
}

static napi_value Snapshot(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        bool flags[2];
        if (!CheckCall(env, info, 2, flags)) return NULL;
        @try {
            NSData *json = StationJSON(flags[0], flags[1]);
            if (json.length && json.length <= 16384) return JSString(env, json.bytes, json.length);
        } @catch (NSException *ignored) { /* discard partial inventories */ }
        return JSString(env, "[]", 2);
    }
}

static napi_value Authorization(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        if (!CheckCall(env, info, 0, NULL)) return NULL;
        return JSString(env, CurrentAuthorization().UTF8String, NAPI_AUTO_LENGTH);
    }
}

static napi_value RequestAuthorization(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        if (!CheckCall(env, info, 0, NULL)) return NULL;
        return JSString(env, BeginConsent().UTF8String, NAPI_AUTO_LENGTH);
    }
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "snapshot", .method = Snapshot, .attributes = napi_default},
        {.utf8name = "authorization", .method = Authorization, .attributes = napi_default},
        {.utf8name = "requestAuthorization", .method = RequestAuthorization, .attributes = napi_default}
    };
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) {
        napi_throw_error(env, NULL, "Wi-Fi addon initialization failed");
        return NULL;
    }
    return exports;
}
