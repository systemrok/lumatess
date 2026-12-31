// Lumatess macOS main-process addon. Raw station records are for setup-mac.js,
// which validates identifiers and keeps manual entry available when hints are absent.
#import <Foundation/Foundation.h>
#import <CoreWLAN/CoreWLAN.h>
#import <CoreLocation/CoreLocation.h>

#import <SystemConfiguration/SystemConfiguration.h>
#import <IOKit/IOKitLib.h>
#include <net/if.h>
#include <net/if_media.h>
#include <sys/ioctl.h>
#include <sys/sockio.h>
#include <sys/socket.h>
#include <unistd.h>
#include <node_api.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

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
    sample[@"band"] = @"unknown";
    @try {
        CWChannel *channel = [device wlanChannel];
        if (channel) {
            switch ([channel channelBand]) {
                case kCWChannelBand2GHz: sample[@"band"] = @"2.4"; break;
                case kCWChannelBand5GHz: sample[@"band"] = @"5"; break;
                case kCWChannelBand6GHz: sample[@"band"] = @"6"; break;
                default: break;
            }
        }
    } @catch (NSException *ignored) { /* Do not infer a band from the SSID. */ }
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

// CoreWLAN scans can block. Use one worker-owned response buffer, no JS access
// on the worker thread. The name picker gets only names, never neighboring BSSIDs.
typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    char interfaceName[16];
    bool wired;
    char filter[45];
    bool refresh;
    bool namesOnly;
    char bytes[16384];
    size_t length;
} RadioWork;

static void ReadRadios(napi_env env, void *context) {
    RadioWork *task = context;
    @autoreleasepool {
        @try {
            CWInterface *device = nil;
            NSDictionary *before = nil;
            NSData *ssid = nil;
            if (task->wired) {
                for (CWInterface *candidate in [[CWWiFiClient sharedWiFiClient] interfaces]) {
                    if (![candidate powerOn]) continue;
                    if (device) return; // Do not choose arbitrarily between radios.
                    device=candidate;
                }
                if (!device) return;
                if (!task->namesOnly) {
                    NSString *filter=[NSString stringWithUTF8String:task->filter];
                    ssid=[[NSData alloc] initWithBase64EncodedString:filter options:0];
                    if (!ssid.length || ssid.length>32) return;
                }
            } else {
                NSString *name = [NSString stringWithUTF8String:task->interfaceName];
                device = [[CWWiFiClient sharedWiFiClient] interfaceWithName:name];
                if (!IsStation(device) || ![[device interfaceName] isEqualToString:name]) return;
                before = ReadHints(device);
                ssid = [[NSData alloc] initWithBase64EncodedString:before[@"ssid64"] options:0];
                if (!ssid.length || ssid.length > 32 || ![before[@"bssid"] length] ||
                    (!task->namesOnly && ![@[@"5", @"6"] containsObject:before[@"band"]])) return;
            }
            NSError *error = nil;
            NSSet<CWNetwork *> *networks = task->refresh ? [device scanForNetworksWithSSID:ssid error:&error] : [device cachedScanResults];
            if (error || !networks || ![device powerOn]) return;
            if (!task->wired && (!IsStation(device) || ![before isEqualToDictionary:ReadHints(device)])) return;
            NSMutableArray *matches = [NSMutableArray array];
            for (CWNetwork *network in networks) {
                if ([network ibss] || [[network wlanChannel] channelBand] != kCWChannelBand2GHz) continue;
                if (task->namesOnly) {
                    NSData *bytes = [network ssidData];
                    if (!bytes.length || bytes.length > 32) continue;
                    NSString *value = [bytes base64EncodedStringWithOptions:0];
                    if (![matches containsObject:value]) [matches addObject:value];
                    if (matches.count == 128) break;
                    continue;
                }
                if (![[network ssidData] isEqualToData:ssid]) continue;
                NSString *radio = [network bssid];
                if (radio.length != 17) continue;
                if (matches.count >= 128) return;
                [matches addObject:@{@"bssid":radio, @"dbm":@([network rssiValue])}];
            }
            NSDictionary *result = task->wired ? @{(task->namesOnly ? @"names" : @"matches"):matches} :
                                     @{@"ssid64":before[@"ssid64"], @"radio":before[@"bssid"],
                                     @"band":before[@"band"], (task->namesOnly ? @"names" : @"matches"):matches};
            NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
            if (json.length && json.length <= sizeof(task->bytes)) {
                [json getBytes:task->bytes length:json.length];
                task->length = json.length;
            }
        } @catch (NSException *ignored) { task->length = 0; }
    }
}

static void FinishRadios(napi_env env, napi_status status, void *context) {
    RadioWork *task = context;
    if (env) {
        napi_value value = status == napi_ok && task->length ? JSString(env,task->bytes,task->length) : JSString(env,"{}",2);
        if (value) napi_resolve_deferred(env,task->deferred,value);
        napi_delete_async_work(env,task->work);
    }
    free(task);
}

static napi_value QueueRadios(napi_env env, RadioWork *task) {
    napi_value promise,label;
    if (napi_create_string_utf8(env,"LumatessRadioHints",NAPI_AUTO_LENGTH,&label) != napi_ok ||
        napi_create_promise(env,&task->deferred,&promise) != napi_ok) {
        free(task);return JSString(env,"{}",2);
    }
    if (napi_create_async_work(env,NULL,label,ReadRadios,FinishRadios,task,&task->work) != napi_ok ||
        napi_queue_async_work(env,task->work) != napi_ok) {
        if (task->work) napi_delete_async_work(env,task->work);
        napi_resolve_deferred(env,task->deferred,JSString(env,"{}",2));free(task);
    }
    return promise;
}

static napi_value EthernetHints(napi_env env,napi_callback_info info) {
    napi_value args[2]; size_t argc=2,size=0;
    if (![NSThread isMainThread] || napi_get_cb_info(env,info,&argc,args,NULL,NULL)!=napi_ok || argc!=1 ||
        napi_get_value_string_utf8(env,args[0],NULL,0,&size)!=napi_ok || size>44 ||
        ![CurrentAuthorization() isEqualToString:@"allowed"]) return JSString(env,"{}",2);
    RadioWork *task=calloc(1,sizeof(RadioWork));
    if (!task) return JSString(env,"{}",2);
    if (napi_get_value_string_utf8(env,args[0],task->filter,sizeof(task->filter),NULL)!=napi_ok ||
        strlen(task->filter)!=size) { free(task);return JSString(env,"{}",2); }
    task->wired=true;task->refresh=true;task->namesOnly=size==0;
    return QueueRadios(env,task);
}

static napi_value RadioHints(napi_env env, napi_callback_info info) {
    napi_value args[4];
    size_t argc = 4, size = 0;
    if (![NSThread isMainThread] || napi_get_cb_info(env,info,&argc,args,NULL,NULL) != napi_ok || (argc != 2 && argc != 3) ||
        napi_get_value_string_utf8(env,args[0],NULL,0,&size) != napi_ok || size < 1 || size > 15 ||
        ![CurrentAuthorization() isEqualToString:@"allowed"]) return JSString(env,"{}",2);
    RadioWork *task = calloc(1,sizeof(RadioWork));
    if (!task) return JSString(env,"{}",2);
    if (napi_get_value_string_utf8(env,args[0],task->interfaceName,sizeof(task->interfaceName),NULL) != napi_ok ||
        strlen(task->interfaceName) != size || napi_get_value_bool(env,args[1],&task->refresh) != napi_ok ||
        (argc == 3 && (napi_get_value_bool(env,args[2],&task->namesOnly) != napi_ok || !task->namesOnly || task->refresh))) {
        free(task);return JSString(env,"{}",2);
    }
    return QueueRadios(env,task);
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

// Passive power check for Smart setup. Read neither network identifiers nor
// stored networks here. An empty inventory is not proof that Wi-Fi is off.
static napi_value LinkState(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        if (!CheckCall(env, info, 0, NULL)) return NULL;
        @try {
            BOOL found = NO, powered = NO;
            for (CWInterface *device in [[CWWiFiClient sharedWiFiClient] interfaces]) {
                found = YES;
                if (![device powerOn]) continue;
                if ([device interfaceMode] == kCWInterfaceModeStation && [device wlanChannel])
                    return JSString(env,"connected",NAPI_AUTO_LENGTH);
                powered = YES;
            }
            if (found) return JSString(env,powered ? "disconnected" : "radio-off",NAPI_AUTO_LENGTH);
        } @catch (NSException *ignored) { /* inconclusive */ }
        return JSString(env,"unknown",NAPI_AUTO_LENGTH);
    }
}

// Match SystemConfiguration's Ethernet ports to live hardware in the IOService
// plane. Do not infer transport from an en prefix, service label or IP alone.
static NSDictionary *PhysicalPort(NSString *name, int fd) {
    const char *bsd = name.UTF8String;
    if (!bsd || ![name hasPrefix:@"en"] || strlen(bsd) >= IFNAMSIZ) return nil;
    struct ifreq flags = {0}; struct ifmediareq media = {0};
    strlcpy(flags.ifr_name,bsd,IFNAMSIZ); strlcpy(media.ifm_name,bsd,IFNAMSIZ);
    int needed = IFF_UP | IFF_RUNNING | IFF_MULTICAST | IFF_BROADCAST;
    if (ioctl(fd,SIOCGIFFLAGS,&flags) || (flags.ifr_flags & needed) != needed ||
        (flags.ifr_flags & (IFF_LOOPBACK | IFF_POINTOPOINT)) || ioctl(fd,SIOCGIFMEDIA,&media) ||
        (media.ifm_status & (IFM_AVALID | IFM_ACTIVE)) != (IFM_AVALID | IFM_ACTIVE) ||
        IFM_TYPE(media.ifm_active) != IFM_ETHER) return nil;
    unsigned index = if_nametoindex(bsd);
    CFMutableDictionaryRef match = IOBSDNameMatching(kIOMainPortDefault,0,bsd);
    if (!match) return nil;
    io_service_t child = IOServiceGetMatchingService(kIOMainPortDefault,match);
    if (!child) return nil;
    uint64_t registry = 0;
    BOOL physical = IOObjectConformsTo(child,"IOEthernetInterface") &&
        IORegistryEntryGetRegistryEntryID(child,&registry)==KERN_SUCCESS;
    NSString *bus = nil;
    for (int i=0; physical && i<24; ++i) {
        if (IOObjectConformsTo(child,"IO80211Interface") || IOObjectConformsTo(child,"IO80211Controller") ||
            IOObjectConformsTo(child,"IOThunderboltIPService")) { physical=NO;break; }
        if (IOObjectConformsTo(child,"IOUSBHostDevice")) { bus=@"usb";break; }
        if (IOObjectConformsTo(child,"IOPCIDevice")) { bus=@"pci";break; }
        if (IOObjectConformsTo(child,"AppleARMIODevice")) { bus=@"builtin";break; }
        io_registry_entry_t parent=IO_OBJECT_NULL;
        if (IORegistryEntryGetParentEntry(child,kIOServicePlane,&parent)!=KERN_SUCCESS) break;
        IOObjectRelease(child); child=parent;
    }
    IOObjectRelease(child);
    if (!physical || !index || !registry || !bus) return nil;
    return @{@"interface":name,@"registry":[@(registry) stringValue],@"index":@(index),@"bus":bus};
}
static napi_value Ethernet(napi_env env,napi_callback_info info) {
    @autoreleasepool {
        if (!CheckCall(env,info,0,NULL)) return NULL;
        int fd=socket(AF_INET,SOCK_DGRAM,0);
        if (fd<0) return JSString(env,"[]",2);
        @try {
            NSArray *all=CFBridgingRelease(SCNetworkInterfaceCopyAll());
            NSMutableArray *ports=[NSMutableArray array];
            for (id item in all) {
                SCNetworkInterfaceRef port=(__bridge SCNetworkInterfaceRef)item;
                if (![(__bridge NSString *)SCNetworkInterfaceGetInterfaceType(port)
                       isEqualToString:(__bridge NSString *)kSCNetworkInterfaceTypeEthernet]) continue;
                NSString *name=(__bridge NSString *)SCNetworkInterfaceGetBSDName(port);
                NSString *address=(__bridge NSString *)SCNetworkInterfaceGetHardwareAddressString(port);
                if (!name || !address) continue;
                NSMutableDictionary *row=[PhysicalPort(name,fd) mutableCopy];
                if (!row) continue;
                row[@"mac"]=address;[ports addObject:row];
            }
            NSData *data=[NSJSONSerialization dataWithJSONObject:ports options:0 error:NULL];
            if (data.length && data.length<=16384) return JSString(env,data.bytes,data.length);
        } @catch (NSException *ignored) { /* No unverified fallback. */ }
        @finally { close(fd); }
        return JSString(env,"[]",2);
    }
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "ethernetHints", .method = EthernetHints, .attributes = napi_default},
        {.utf8name = "ethernet", .method = Ethernet, .attributes = napi_default},
        {.utf8name = "linkState", .method = LinkState, .attributes = napi_default},
        {.utf8name = "radioHints", .method = RadioHints, .attributes = napi_default},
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