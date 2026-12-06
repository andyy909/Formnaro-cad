#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>

// Test-only AppKit observation for "Projekt öffnen". The native open panel is
// created by Electron inside dialog.showOpenDialog; NSOpenPanel.openPanel is
// the single creation point. No product code is changed by this driver.
static __weak NSOpenPanel *lastOpenPanel;
static NSUInteger openSerial;
static NSOpenPanel *(*originalOpenPanel)(id, SEL);
static NSOpenPanel *observeOpenPanel(id receiver, SEL selector) {
  NSOpenPanel *panel = originalOpenPanel(receiver, selector);
  lastOpenPanel = panel;
  openSerial++;
  return panel;
}

static NSString *stringArgument(napi_env env, napi_value arg) {
  char buffer[4096];
  if (napi_get_value_string_utf8(env, arg, buffer, sizeof(buffer), NULL) != napi_ok) return nil;
  return [NSString stringWithUTF8String:buffer];
}

static napi_value control(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    if (!NSThread.isMainThread) {
      napi_throw_error(env, NULL, "AppKit must run on the main thread");
      return NULL;
    }
    size_t argc = 3;
    napi_value args[3], output;
    napi_get_cb_info(env, info, &argc, args, NULL, NULL);
    NSString *operation = argc ? stringArgument(env, args[0]) : @"inspect";
    NSOpenPanel *panel = lastOpenPanel;
    if (!panel) {
      napi_get_null(env, &output);
      return output;
    }
    NSDictionary *status = @{
      @"class": NSStringFromClass(panel.class), @"title": panel.title ?: @"",
      @"prompt": panel.prompt ?: @"", @"url": panel.URL.path ?: @"",
      @"visible": @(panel.visible || panel.sheetParent != nil),
      @"extensions": panel.allowedFileTypes ?: @[], @"serial": @(openSerial)
    };
    if ([operation isEqualToString:@"set"] && argc == 3) {
      panel.directoryURL = [NSURL fileURLWithPath:stringArgument(env, args[1]) isDirectory:YES];
    } else if ([operation isEqualToString:@"cancel"]) {
      [panel cancel:nil];
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:status options:0 error:NULL];
    napi_create_string_utf8(env, json.bytes, json.length, &output);
    return output;
  }
}

static napi_value init(napi_env env, napi_value exports) {
  Method method = class_getClassMethod(NSOpenPanel.class, @selector(openPanel));
  originalOpenPanel = (void *)method_setImplementation(method, (IMP)observeOpenPanel);
  napi_value function;
  napi_create_function(env, "panel", NAPI_AUTO_LENGTH, control, NULL, &function);
  return function;
}

NAPI_MODULE(formnaro_open_panel, init)
