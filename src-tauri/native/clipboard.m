#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <string.h>
#include <stdbool.h>

static NSPasteboardType const selectionType = @"studio.puretools.pure-point.selection";
typedef void (*PPImageRequest)(const char *token, bool requested);

// AppKit asks the provider for PNG when an external app pastes immediately.
// While WebKit lays out the document, the private type already serves internal paste.
@interface PPClipboardImage : NSObject <NSPasteboardItemDataProvider>
@property(nonatomic,copy) NSString *token;
@property(atomic,strong) NSData *png;
@property(atomic) BOOL complete;
@property(nonatomic,strong) dispatch_group_t readers;
@property(nonatomic) PPImageRequest request;
@property(nonatomic) BOOL requested;
- (void)notify:(BOOL)requested;
@end
static PPClipboardImage *currentImage;

@implementation PPClipboardImage
- (void)notify:(BOOL)requested {
    PPImageRequest callback;
    @synchronized (self) {
        if (requested && self.requested) return;
        self.requested = requested;
        callback = self.request;
        if (!requested) self.request = NULL;
    }
    if (callback) callback(self.token.UTF8String, requested);
}
- (void)pasteboard:(NSPasteboard *)board item:(NSPasteboardItem *)item provideDataForType:(NSPasteboardType)type {
    if (![type isEqual:NSPasteboardTypePNG]) return;
    dispatch_group_enter(self.readers);
    [self notify:YES];
    // A pasteboard callback may run on the UI thread. Keep its run loop
    // servicing the offscreen WebKit renderer until the image is available.
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:65];
    while (!self.complete && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    if (self.png) [item setData:self.png forType:type];
    dispatch_group_leave(self.readers);
}
- (void)pasteboardFinishedWithDataProvider:(NSPasteboard *)board {
    [self notify:NO];
    @synchronized (PPClipboardImage.class) {
        if (currentImage == self) currentImage = nil;
    }
    self.complete = YES;
}
@end

bool pp_promise_canvas_image(const char *token, PPImageRequest request) {
    @autoreleasepool {
        NSString *key = [NSString stringWithUTF8String:token];
        __block BOOL owned = NO;
        void (^begin)(void) = ^{
            NSPasteboard *board = NSPasteboard.generalPasteboard;
            NSInteger change = board.changeCount;
            NSString *marker = [NSString stringWithFormat:@"data-pure-point-clipboard=\"%@\"", key];
            if (![[board stringForType:NSPasteboardTypeHTML] containsString:marker]) return;
            PPClipboardImage *image = [PPClipboardImage new];
            image.token = key;
            image.readers = dispatch_group_create();
            image.request = request;
            NSPasteboardItem *item = [NSPasteboardItem new];
            if (![item setDataProvider:image forTypes:@[NSPasteboardTypePNG]] ||
                ![item setString:key forType:selectionType] || board.changeCount != change) return;
            [board clearContents];
            if (![board writeObjects:@[item]]) return;
            @synchronized (PPClipboardImage.class) {
                [currentImage notify:NO];
                currentImage.complete = YES;
                currentImage = image;
            }
            owned = YES;
        };
        if (NSThread.isMainThread) begin(); else dispatch_sync(dispatch_get_main_queue(), begin);
        return owned;
    }
}

bool pp_canvas_image_pending(const char *token) {
    @autoreleasepool {
        NSString *key = [NSString stringWithUTF8String:token];
        @synchronized (PPClipboardImage.class) {
            if (![currentImage.token isEqualToString:key] || currentImage.complete) return false;
        }
        return [[NSPasteboard.generalPasteboard stringForType:selectionType] isEqualToString:key];
    }
}

static void completeImage(NSString *key, NSData *png) {
    PPClipboardImage *image;
    @synchronized (PPClipboardImage.class) {
        image = currentImage;
        if (![image.token isEqualToString:key]) return;
        image.png = png;
        image.complete = YES;
    }
    [image notify:NO];
    if (!png) return;
    // Let an external paste finish consuming the promised item before the
    // closing window replaces that item with a persistent representation.
    if (!NSThread.isMainThread)
        dispatch_group_wait(image.readers, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC));
    // Finish the write before reporting success to a closing source window.
    void (^publish)(void) = ^{
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if ([[board stringForType:selectionType] isEqualToString:key])
            [board setData:png forType:NSPasteboardTypePNG];
    };
    if (NSThread.isMainThread) publish(); else dispatch_sync(dispatch_get_main_queue(), publish);
}

void pp_cancel_canvas_image(const char *token) {
    @autoreleasepool { completeImage([NSString stringWithUTF8String:token], nil); }
}

// Rasterize each WebKit PDF page into the selected slides' vertical strip.
// Core Graphics draws text and vectors at the final resolution.
bool pp_copy_rendered_pdf(const char *token, const char *path, size_t width, size_t height) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
        CGPDFDocumentRef doc = CGPDFDocumentCreateWithURL((__bridge CFURLRef)url);
        size_t count = doc ? CGPDFDocumentGetNumberOfPages(doc) : 0;
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = count ? CGBitmapContextCreate(NULL, width, height, 8, 0, space,
            kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big) : NULL;
        CGColorSpaceRelease(space);
        if (!ctx) { if (doc) CGPDFDocumentRelease(doc); return false; }
        CGFloat row = (CGFloat)height / count;
        for (size_t i = 0; i < count; i++) {
            CGPDFPageRef page = CGPDFDocumentGetPage(doc, i + 1);
            CGRect rect = CGRectMake(0, height - (i + 1) * row, width, row);
            CGContextSaveGState(ctx);
            CGContextClipToRect(ctx, rect);
            // CGPDFPageGetDrawingTransform only scales pages down. A clipboard
            // image also needs to enlarge points into the requested pixel size.
            CGRect box = CGPDFPageGetBoxRect(page, kCGPDFMediaBox);
            CGContextTranslateCTM(ctx, CGRectGetMinX(rect), CGRectGetMinY(rect));
            CGContextScaleCTM(ctx, rect.size.width / box.size.width, rect.size.height / box.size.height);
            CGContextTranslateCTM(ctx, -CGRectGetMinX(box), -CGRectGetMinY(box));
            CGContextDrawPDFPage(ctx, page);
            CGContextRestoreGState(ctx);
        }
        CGPDFDocumentRelease(doc);
        CGImageRef frame = CGBitmapContextCreateImage(ctx);
        CGContextRelease(ctx);
        if (!frame) return false;
        NSMutableData *png = [NSMutableData data];
        CGImageDestinationRef dst = CGImageDestinationCreateWithData(
            (__bridge CFMutableDataRef)png, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
        bool success = false;
        if (dst) {
            CGImageDestinationAddImage(dst, frame, NULL);
            success = CGImageDestinationFinalize(dst);
            CFRelease(dst);
        }
        CGImageRelease(frame);
        if (success) completeImage([NSString stringWithUTF8String:token], png);
        return success;
    }
}

static NSData *firstFramePNG(CGImageSourceRef source) {
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    NSInteger width = [properties[(__bridge NSString *)kCGImagePropertyPixelWidth] integerValue];
    NSInteger height = [properties[(__bridge NSString *)kCGImagePropertyPixelHeight] integerValue];
    if (width <= 0 || height <= 0) return nil;
    // Bake the original orientation into the PNG, including rotated HEIC photos.
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height)),
    };
    CGImageRef frame = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
    if (!frame) return nil;
    NSMutableData *png = [NSMutableData data];
    CGImageDestinationRef dst = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)png, (__bridge CFStringRef)UTTypePNG.identifier, 1, NULL);
    BOOL success = NO;
    if (dst) {
        CGImageDestinationAddImage(dst, frame, NULL);
        success = CGImageDestinationFinalize(dst);
        CFRelease(dst);
    }
    CGImageRelease(frame);
    return success ? png : nil;
}

static NSDictionary *imageAsset(NSData *data, NSString *name) {
    if (!data.length) return nil;
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!source) return nil;
    NSString *identifier = (__bridge NSString *)CGImageSourceGetType(source);
    UTType *type = identifier ? [UTType typeWithIdentifier:identifier] : nil;
    NSArray *originals = @[UTTypePNG, UTTypeJPEG, UTTypeGIF, UTTypeWebP];
    if (!type || ![originals containsObject:type]) {
        if ([type conformsToType:UTTypeTIFF] || [type conformsToType:UTTypeHEIF] ||
            [type conformsToType:UTTypeHEIC] || [type conformsToType:UTTypeBMP]) {
            data = firstFramePNG(source);
            type = UTTypePNG;
        } else {
            data = nil;
        }
    }
    CFRelease(source);
    if (!data.length) return nil;
    NSString *stem = name.stringByDeletingPathExtension ?: @"Pasted image";
    UTType *namedType = name ? [UTType typeWithFilenameExtension:name.pathExtension] : nil;
    if (![namedType isEqual:type]) name = [stem stringByAppendingPathExtension:type.preferredFilenameExtension];
    return @{@"name": name, @"mime": type.preferredMIMEType, @"data": [data base64EncodedStringWithOptions:0]};
}

static NSDictionary *fileImage(NSURL *url) {
    if (!url.isFileURL || (url.host.length && [url.host caseInsensitiveCompare:@"localhost"] != NSOrderedSame)) return nil;
    UTType *type = [UTType typeWithFilenameExtension:url.pathExtension];
    if (![type conformsToType:UTTypeImage]) return nil;
    NSNumber *regular;
    if (![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil] || !regular.boolValue) return nil;
    NSData *data = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:nil];
    return imageAsset(data, url.lastPathComponent);
}

static NSDictionary *readPasteboard(NSPasteboard *board, NSString *stored) {
    NSString *token = [board stringForType:selectionType];
    // The broker already has the editable data. After an app restart it has
    // no matching selection and the PNG remains available for ordinary paste.
    if (stored && [token isEqualToString:stored]) return @{@"token": token, @"images": @[]};
    NSMutableArray *images = [NSMutableArray array];
    // Finder also publishes display names and sometimes icon previews. Treat a
    // file selection as files even when none of them are supported images.
    if ([board.types containsObject:NSPasteboardTypeFileURL] || [board.types containsObject:NSFilenamesPboardType]) {
        NSArray *urls = [board readObjectsForClasses:@[NSURL.class] options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
        if (!urls.count) {
            NSMutableArray *legacy = [NSMutableArray array];
            id paths = [board propertyListForType:NSFilenamesPboardType];
            if ([paths isKindOfClass:NSArray.class]) {
                for (id path in paths)
                    if ([path isKindOfClass:NSString.class] && [path isAbsolutePath])
                        [legacy addObject:[NSURL fileURLWithPath:path]];
            }
            urls = legacy;
        }
        for (NSURL *url in urls) {
            NSDictionary *image = fileImage(url);
            if (image) [images addObject:image];
        }
        return @{@"images": images};
    }

    NSArray *types = @[UTTypeGIF.identifier, UTTypeWebP.identifier, UTTypeJPEG.identifier,
                       NSPasteboardTypePNG, UTTypeHEIC.identifier, UTTypeHEIF.identifier,
                       NSPasteboardTypeTIFF, UTTypeBMP.identifier];
    for (NSPasteboardItem *item in board.pasteboardItems) {
        for (NSString *type in types) {
            if (![item.types containsObject:type]) continue;
            NSDictionary *image = imageAsset([item dataForType:type], nil);
            if (image) {
                [images addObject:image];
                break;
            }
        }
    }
    NSMutableDictionary *result = [@{@"images": images} mutableCopy];
    result[@"token"] = token;
    result[@"html"] = [board stringForType:NSPasteboardTypeHTML];
    result[@"text"] = [board stringForType:NSPasteboardTypeString];
    return result;
}

char *pp_read_canvas_clipboard(const char *stored) {
    @autoreleasepool {
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        NSInteger change = board.changeCount;
        NSDictionary *payload = readPasteboard(board, stored ? [NSString stringWithUTF8String:stored] : nil);
        if (board.changeCount != change) return NULL;
        NSData *json = [NSJSONSerialization dataWithJSONObject:payload
                                                      options:NSJSONWritingWithoutEscapingSlashes error:nil];
        return json ? strndup(json.bytes, json.length) : NULL;
    }
}
