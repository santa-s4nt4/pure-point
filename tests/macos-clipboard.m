#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdbool.h>

int pp_render_pdf(const char *, const char *, double, double, size_t, bool, char *, size_t);
bool pp_promise_canvas_image(const char *, void (*)(const char *, bool));
bool pp_canvas_image_pending(const char *);
char *pp_read_canvas_clipboard(const char *);
bool pp_copy_rendered_pdf(const char *, const char *, size_t, size_t);
void pp_cancel_canvas_image(const char *);

// Exercise the system pasteboard server without changing the user's clipboard.
static NSPasteboard *testBoard;
static void (^renderImage)(void);
static int requests;
static void requestImage(const char *token, bool requested) {
    if (!requested) return;
    if (!renderImage || ++requests > 1) exit(6);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), renderImage);
}
@implementation NSPasteboard (TestClipboard)
+ (NSPasteboard *)pp_testPasteboard { return testBoard; }
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 4 && !strcmp(argv[1], "--paste")) {
            NSPasteboard *board = [NSPasteboard pasteboardWithName:@(argv[2])];
            NSData *png = [board dataForType:NSPasteboardTypePNG];
            return png.length && [png writeToFile:@(argv[3]) atomically:YES] ? 0 : 1;
        }
        if (argc != 4) return 2;
        [NSApplication sharedApplication];
        NSData *json = [NSData dataWithContentsOfFile:@(argv[1])];
        NSDictionary *frame = [NSJSONSerialization JSONObjectWithData:json options:0 error:NULL];
        NSString *pdf = @(argv[2]);
        NSString *token = NSUUID.UUID.UUIDString;
        testBoard = [NSPasteboard pasteboardWithUniqueName];
        method_exchangeImplementations(
            class_getClassMethod(NSPasteboard.class, @selector(generalPasteboard)),
            class_getClassMethod(NSPasteboard.class, @selector(pp_testPasteboard)));
        [testBoard clearContents];
        [testBoard setString:[NSString stringWithFormat:@"<span data-pure-point-clipboard=\"%@\"></span>", token]
                     forType:NSPasteboardTypeHTML];
        if (!pp_promise_canvas_image(token.UTF8String, requestImage)) return 3;
        char *selection = pp_read_canvas_clipboard(token.UTF8String);
        if (!selection || !strstr(selection, token.UTF8String)) return 5;
        free(selection);
        if (requests || !pp_canvas_image_pending(token.UTF8String)) return 7;

        NSTask *reader = [NSTask new];
        reader.executableURL = [NSURL fileURLWithPath:@(argv[0])];
        reader.arguments = @[@"--paste", testBoard.name, @(argv[3])];
        reader.terminationHandler = ^(NSTask *task) {
            dispatch_async(dispatch_get_main_queue(), ^{
                [testBoard releaseGlobally];
                exit(requests == 1 && !pp_canvas_image_pending(token.UTF8String) ? task.terminationStatus : 8);
            });
        };
        renderImage = ^{
            char error[1024] = {0};
            if (!pp_render_pdf([frame[@"html"] UTF8String], pdf.fileSystemRepresentation,
                    [frame[@"width"] doubleValue], [frame[@"height"] doubleValue],
                    [frame[@"count"] unsignedIntegerValue], true, error, sizeof(error)) ||
                !pp_copy_rendered_pdf(token.UTF8String, pdf.fileSystemRepresentation,
                    [frame[@"pixelWidth"] unsignedIntegerValue], [frame[@"pixelHeight"] unsignedIntegerValue])) {
                fprintf(stderr, "Clipboard rendering failed. %s\n", error);
                pp_cancel_canvas_image(token.UTF8String);
            }
        };
        if (![reader launchAndReturnError:NULL]) return 4;
        [NSApp run];
    }
    return 0;
}
