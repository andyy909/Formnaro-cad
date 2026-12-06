#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>

static __weak NSSavePanel *lastPanel;
static NSUInteger serial;
static NSSavePanel *(*originalSavePanel)(id, SEL);
static NSSavePanel *observeSavePanel(id receiver, SEL selector) {
  NSSavePanel *panel = originalSavePanel(receiver, selector);
  lastPanel = panel;
  serial++;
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
    NSSavePanel *panel = lastPanel;
    if (!panel) {
      napi_get_null(env, &output);
      return output;
    }
    NSDictionary *status = @{
      @"class": NSStringFromClass(panel.class), @"name": panel.nameFieldStringValue ?: @"",
      @"directory": panel.directoryURL.path ?: @"", @"title": panel.title ?: @"",
      @"prompt": panel.prompt ?: @"", @"url": panel.URL.path ?: @"", @"visible": @(panel.visible || panel.sheetParent != nil),
      @"allowsOtherTypes": @(panel.allowsOtherFileTypes),
      @"extensions": panel.allowedFileTypes ?: @[], @"serial": @(serial)
    };
    if ([operation isEqualToString:@"set"] && argc == 3) {
      panel.directoryURL = [NSURL fileURLWithPath:stringArgument(env, args[1]) isDirectory:YES];
      panel.nameFieldStringValue = stringArgument(env, args[2]);
    } else if ([operation isEqualToString:@"cancel"]) {
      [panel cancel:nil];
    }
    NSData *json = [NSJSONSerialization dataWithJSONObject:status options:0 error:NULL];
    napi_create_string_utf8(env, json.bytes, json.length, &output);
    return output;
  }
}

static napi_value init(napi_env env, napi_value exports) {
  Method method = class_getClassMethod(NSSavePanel.class, @selector(savePanel));
  originalSavePanel = (void *)method_setImplementation(method, (IMP)observeSavePanel);
  napi_value function;
  napi_create_function(env, "panel", NAPI_AUTO_LENGTH, control, NULL, &function);
  return function;
}

NAPI_MODULE(formnaro_save_panel, init)
