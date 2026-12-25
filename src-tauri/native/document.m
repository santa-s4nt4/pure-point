#import <Foundation/Foundation.h>
#include <stdbool.h>
#include <sys/stat.h>

static NSURL *fileURL(const char *path) {
    return [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
}

static bool failure(char *message, size_t capacity, NSError *error) {
    snprintf(message, capacity, "%s", error.localizedDescription.UTF8String ?: "Cannot access the presentation.");
    return false;
}

bool pp_coordinate_document(const char *path, bool writing, void *context,
                            void (*access)(void *), char *message, size_t capacity) {
    @autoreleasepool {
        NSURL *target = fileURL(path);
        NSFileCoordinator *coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];
        __block bool performed = false;
        void (^run)(NSURL *) = ^(NSURL *current) {
            if (![current.URLByResolvingSymlinksInPath.path isEqualToString:target.URLByResolvingSymlinksInPath.path])
                return;
            access(context);
            performed = true;
        };
        NSError *error = nil;
        if (writing) {
            // A save updates the same document. WritingForReplacing would
            // announce removal to presenters, including the sync provider.
            [coordinator coordinateWritingItemAtURL:target options:0 error:&error byAccessor:run];
        } else {
            [coordinator coordinateReadingItemAtURL:target options:0 error:&error byAccessor:run];
        }
        if (performed) return true;
        if (error) return failure(message, capacity, error);
        snprintf(message, capacity, "The presentation moved. Reopen it or use Save As.");
        return false;
    }
}

bool pp_publish_document(const char *staged, const char *destination, bool exists,
                         char *message, size_t capacity) {
    @autoreleasepool {
        NSFileManager *files = NSFileManager.defaultManager;
        NSURL *input = fileURL(staged);
        NSURL *target = fileURL(destination);
        NSURL *scratch = nil;
        NSError *error = nil;
        struct stat sourceInfo, folderInfo;
        if (stat(staged, &sourceInfo) || stat(target.URLByDeletingLastPathComponent.fileSystemRepresentation, &folderInfo))
            return failure(message, capacity, [NSError errorWithDomain:NSPOSIXErrorDomain code:errno userInfo:nil]);
        if (sourceInfo.st_dev != folderInfo.st_dev) {
            scratch = [files URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
                         appropriateForURL:target create:YES error:&error];
            if (!scratch) return failure(message, capacity, error);
            NSURL *local = [scratch URLByAppendingPathComponent:@"presentation.tmp"];
            if (![files copyItemAtURL:input toURL:local error:&error]) {
                [files removeItemAtURL:scratch error:nil];
                return failure(message, capacity, error);
            }
            input = local;
        }
        BOOL ok;
        if (exists) {
            // Use Foundation's safe save to retain document identity and
            // metadata. Never remove the old file or invent another filename.
            ok = [files replaceItemAtURL:target withItemAtURL:input backupItemName:nil
                                  options:0 resultingItemURL:nil error:&error];
        } else {
            ok = [files moveItemAtURL:input toURL:target error:&error];
        }
        if (scratch) [files removeItemAtURL:scratch error:nil];
        return ok || failure(message, capacity, error);
    }
}
