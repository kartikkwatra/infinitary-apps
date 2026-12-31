/*
 * A stand-in for the system calls scripts/graphics-use.c makes to a Mac's
 * graphics driver, linked in their place, so the real program reads the
 * entries a test chose with the real CoreFoundation.
 *
 * It answers from <program>.plist, a list with one item for each reading:
 *
 *   chip         the chip's properties; absent, there is no chip
 *   connections  each connection's properties; one with `other` is of another class
 *   changes      how many walks of the connections find the list changed, with its first left out
 *   fault        "ends" or "hangs": what the reading does instead, telling a hang by <program>.hung
 *
 * Every property is a copy counted while it is held, and so is every entry.
 * A reading that begins while the one before still holds one ends the program.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <fcntl.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { CHIP = 1, LIST = 2, FIRST = 3 };

static CFArrayRef readings;
static CFIndex next_reading;
static CFDictionaryRef reading;
static CFIndex at;
static int64_t changes;
static long held;

/* By a signal macOS keeps no crash report of, so a failing test shows the person nothing. */
static void refuse(void) { kill(getpid(), SIGKILL); }

static char *beside(const char *ending) {
  static char path[4096];
  uint32_t size = sizeof path;
  if (_NSGetExecutablePath(path, &size) != 0) refuse();
  strlcat(path, ending, sizeof path);
  return path;
}

static void *counted(CFIndex size, CFOptionFlags hint, void *info) {
  held++;
  return malloc((size_t)size);
}
static void *recounted(void *old, CFIndex size, CFOptionFlags hint, void *info) {
  return realloc(old, (size_t)size);
}
static void uncounted(void *old, void *info) {
  held--;
  free(old);
}

static CFAllocatorRef counting(void) {
  static CFAllocatorRef allocator;
  CFAllocatorContext context = {
      .allocate = counted, .reallocate = recounted, .deallocate = uncounted};
  if (!allocator) allocator = CFAllocatorCreate(NULL, &context);
  return allocator;
}

static void load(void) {
  int file = open(beside(".plist"), O_RDONLY);
  off_t size = lseek(file, 0, SEEK_END);
  void *bytes = malloc((size_t)size);
  if (pread(file, bytes, (size_t)size, 0) != size) refuse();
  CFDataRef data = CFDataCreate(NULL, bytes, size);
  readings = CFPropertyListCreateWithData(NULL, data, kCFPropertyListImmutable, NULL, NULL);
  if (!readings) refuse();
}

static CFArrayRef connections(void) {
  return CFDictionaryGetValue(reading, CFSTR("connections"));
}

CFMutableDictionaryRef IOServiceMatching(const char *name) {
  if (strcmp(name, "AGXAccelerator") != 0) refuse();
  return CFDictionaryCreateMutable(NULL, 0, NULL, NULL);
}

io_service_t IOServiceGetMatchingService(mach_port_t port, CFDictionaryRef matching) {
  CFRelease(matching);
  if (!readings) load();
  if (held != 0) refuse();
  if (next_reading == CFArrayGetCount(readings)) return 0;
  reading = CFArrayGetValueAtIndex(readings, next_reading++);
  CFStringRef fault = CFDictionaryGetValue(reading, CFSTR("fault"));
  if (fault && CFEqual(fault, CFSTR("hangs"))) {
    close(open(beside(".hung"), O_CREAT | O_WRONLY, 0600));
    for (;;) pause();
  }
  if (fault) refuse();
  if (!CFDictionaryGetValue(reading, CFSTR("chip"))) return 0;
  at = 0;
  changes = 0;
  CFNumberRef changing = CFDictionaryGetValue(reading, CFSTR("changes"));
  if (changing) CFNumberGetValue(changing, kCFNumberSInt64Type, &changes);
  held++;
  return CHIP;
}

kern_return_t IORegistryEntryGetChildIterator(io_registry_entry_t entry, const io_name_t plane,
                                              io_iterator_t *iterator) {
  if (entry != CHIP || strcmp(plane, "IOService") != 0) refuse();
  held++;
  *iterator = LIST;
  return KERN_SUCCESS;
}

io_object_t IOIteratorNext(io_iterator_t iterator) {
  if (at == 0 && changes > 0) at = 1;
  if (at >= CFArrayGetCount(connections())) return 0;
  held++;
  return FIRST + (io_object_t)at++;
}

boolean_t IOIteratorIsValid(io_iterator_t iterator) { return changes == 0; }

void IOIteratorReset(io_iterator_t iterator) {
  at = 0;
  if (changes > 0) changes--;
}

kern_return_t IOObjectRelease(io_object_t object) {
  held--;
  return KERN_SUCCESS;
}

static CFDictionaryRef properties(io_registry_entry_t entry) {
  return entry == CHIP ? CFDictionaryGetValue(reading, CFSTR("chip"))
                       : CFArrayGetValueAtIndex(connections(), entry - FIRST);
}

boolean_t IOObjectConformsTo(io_object_t object, const io_name_t name) {
  return strcmp(name, "AGXDeviceUserClient") == 0 &&
         !CFDictionaryContainsKey(properties(object), CFSTR("other"));
}

CFTypeRef IORegistryEntryCreateCFProperty(io_registry_entry_t entry, CFStringRef key,
                                          CFAllocatorRef allocator, IOOptionBits options) {
  CFTypeRef value = CFDictionaryGetValue(properties(entry), key);
  return value ? CFPropertyListCreateDeepCopy(counting(), value, kCFPropertyListImmutable) : NULL;
}
