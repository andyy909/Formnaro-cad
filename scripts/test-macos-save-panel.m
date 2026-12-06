#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>

static __weak NSSavePanel *lastPanel;
static NSSavePanel *(*originalSavePanel)(id, SEL);
static NSSavePanel *observeSavePanel(id receiver, SEL selector) {
  NSSavePanel *panel = originalSavePanel(receiver, selector);
  lastPanel = panel;
  return panel;
}

static NSButton *findButton(NSView *view, NSString *label, NSString *key) {
  if ([view isKindOfClass:NSButton.class] && !view.hiddenOrHasHiddenAncestor) {
    NSButton *button = (NSButton *)view;
    if (button.enabled && ([button.title isEqualToString:label] ||
                           (key && [button.keyEquivalent isEqualToString:key]))) return button;
  }
  for (NSView *child in view.subviews) {
    NSButton *button = findButton(child, label, key);
    if (button) return button;
  }
  return nil;
}

static void enterKey(NSWindow *window, NSString *characters, unsigned short keyCode) {
  for (NSNumber *type in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)]) {
    NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue
        location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:window.windowNumber context:nil characters:characters
        charactersIgnoringModifiers:characters isARepeat:NO keyCode:keyCode];
    [NSApp postEvent:event atStart:NO];
  }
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
    NSWindow *confirmation = panel.attachedSheet;
    NSMutableDictionary *status = [@{
      @"class": NSStringFromClass(panel.class), @"name": panel.nameFieldStringValue ?: @"",
      @"directory": panel.directoryURL.path ?: @"", @"title": panel.title ?: @"",
      @"prompt": panel.prompt ?: @"", @"visible": @(panel.visible || panel.sheetParent != nil),
      @"allowsOtherTypes": @(panel.allowsOtherFileTypes),
      @"extensions": panel.allowedFileTypes ?: @[], @"confirmation": @(confirmation != nil)
    } mutableCopy];
    if ([operation isEqualToString:@"set"] && argc == 3) {
      panel.directoryURL = [NSURL fileURLWithPath:stringArgument(env, args[1]) isDirectory:YES];
      panel.nameFieldStringValue = stringArgument(env, args[2]);
    } else if ([operation isEqualToString:@"save"]) {
      NSButton *button = findButton(panel.contentView, panel.prompt ?: @"Save", @"\r");
      if (button) [button performClick:nil];
      else enterKey(panel, @"\r", 36);
      status[@"method"] = button ? @"AppKit Save button" : @"AppKit Return key";
    } else if ([operation isEqualToString:@"cancel"]) {
      [panel cancel:nil];
    } else if ([operation isEqualToString:@"replace"] || [operation isEqualToString:@"keep"]) {
      NSString *label = [operation isEqualToString:@"replace"] ? @"Replace" : @"Cancel";
      NSButton *button = findButton(confirmation.contentView, label, nil);
      status[@"pressed"] = @(button != nil);
      if (button) [button performClick:nil];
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
