/*
 * Reads a Mac's graphics chip for the app (src/core/placed/macGraphics.ts).
 *
 * Apple documents none of the driver's values, and a CoreFoundation call
 * handed a value of another type ends the process that made it. So these
 * reads have a process of their own, and every value's type is checked before
 * it is read: a fault here costs the app one reading (docs/helper/graphics-use.md).
 *
 * It answers each line of its input with one line of JSON:
 *
 *   {"busy":0.21,"times":[[199,803802.990375],[228,0]]}
 *
 * the share of the chip in use, 0 to 1, by the driver's own "Device
 * Utilization %", and the milliseconds the chip has spent on each program's
 * open connections, by process number. A part the chip did not answer is left
 * out, which is never the same as 0.
 *
 * It ends when its input does, even while the driver holds a read, so it
 * never outlives the app.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <ctype.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/* Apple chips' own graphics driver; an Intel Mac has no such entry, so it answers nothing. */
#define CHIP "AGXAccelerator"
/* One per connection a program opens to the chip, under the chip's entry. */
#define CONNECTION "AGXDeviceUserClient"

enum {
  CREATOR_BYTES = 256,
  /* A list that changed while it was walked is walked again, at most this many times. */
  WALKS = 3,
};

typedef struct {
  long pid;
  double ms;
} Program;

/* The programs of the reading under way, in the order the driver lists them. */
static Program *programs;
static size_t program_count, program_room;

static bool is(CFTypeRef value, CFTypeID type) { return value && CFGetTypeID(value) == type; }

/* An entry's property when it is of this type, for the caller to release; else NULL. */
static CFTypeRef copy_property(io_registry_entry_t entry, CFStringRef key, CFTypeID type) {
  CFTypeRef value = IORegistryEntryCreateCFProperty(entry, key, kCFAllocatorDefault, 0);
  if (!value || is(value, type)) return value;
  CFRelease(value);
  return NULL;
}

static bool number_in(CFDictionaryRef dictionary, CFStringRef key, int64_t *number) {
  CFTypeRef value = CFDictionaryGetValue(dictionary, key);
  return is(value, CFNumberGetTypeID()) && CFNumberGetValue(value, kCFNumberSInt64Type, number);
}

static bool read_busy(io_registry_entry_t chip, double *busy) {
  CFDictionaryRef statistics =
      copy_property(chip, CFSTR("PerformanceStatistics"), CFDictionaryGetTypeID());
  if (!statistics) return false;
  int64_t percent;
  bool read = number_in(statistics, CFSTR("Device Utilization %"), &percent);
  CFRelease(statistics);
  if (!read || percent < 0 || percent > 100) return false;
  *busy = (double)percent / 100;
  return true;
}

/* The program that opened a connection: the driver writes it as "pid 662, name". */
static bool creator_of(io_registry_entry_t connection, long *pid) {
  CFStringRef creator =
      copy_property(connection, CFSTR("IOUserClientCreator"), CFStringGetTypeID());
  if (!creator) return false;
  char text[CREATOR_BYTES];
  bool read = CFStringGetCString(creator, text, sizeof text, kCFStringEncodingUTF8);
  CFRelease(creator);
  if (!read || strncmp(text, "pid ", 4) != 0 || !isdigit((unsigned char)text[4])) return false;
  errno = 0;
  *pid = strtol(text + 4, NULL, 10);
  return errno == 0;
}

/*
 * A connection's time over every interface it used, such as Metal; the driver
 * counts nanoseconds. One that has drawn nothing yet has an empty list, which is 0.
 */
static bool spent_on(io_registry_entry_t connection, double *ms) {
  CFArrayRef usage = copy_property(connection, CFSTR("AppUsage"), CFArrayGetTypeID());
  if (!usage) return false;
  double sum = 0;
  bool read = true;
  CFIndex count = CFArrayGetCount(usage);
  for (CFIndex i = 0; read && i < count; i++) {
    CFTypeRef used = CFArrayGetValueAtIndex(usage, i);
    int64_t time;
    read = is(used, CFDictionaryGetTypeID()) && number_in(used, CFSTR("accumulatedGPUTime"), &time);
    if (read) sum += (double)time;
  }
  CFRelease(usage);
  *ms = sum / 1e6;
  return read;
}

static bool add(long pid, double ms) {
  for (size_t i = 0; i < program_count; i++)
    if (programs[i].pid == pid) {
      programs[i].ms += ms;
      return true;
    }
  if (program_count == program_room) {
    size_t room = program_room ? program_room * 2 : 64;
    Program *grown = realloc(programs, room * sizeof *grown);
    if (!grown) return false;
    programs = grown;
    program_room = room;
  }
  programs[program_count++] = (Program){pid, ms};
  return true;
}

static bool walk(io_iterator_t connections) {
  program_count = 0;
  bool read = true;
  for (io_registry_entry_t entry; read && (entry = IOIteratorNext(connections));) {
    if (IOObjectConformsTo(entry, CONNECTION)) {
      long pid;
      double ms;
      read = creator_of(entry, &pid) && spent_on(entry, &ms) && add(pid, ms);
    }
    IOObjectRelease(entry);
  }
  return read;
}

/*
 * False where a connection does not tell its program or its time, or while
 * connections come and go too fast to list them all: a program left out would
 * read as having used none.
 */
static bool read_times(io_registry_entry_t chip) {
  io_iterator_t connections;
  if (IORegistryEntryGetChildIterator(chip, kIOServicePlane, &connections) != KERN_SUCCESS)
    return false;
  bool read = false;
  for (int walked = 0; walked < WALKS; walked++) {
    read = walk(connections);
    if (IOIteratorIsValid(connections)) break;
    read = false;
    IOIteratorReset(connections);
  }
  IOObjectRelease(connections);
  return read;
}

static void answer(void *unused) {
  (void)unused;
  double busy = 0;
  bool has_busy = false, has_times = false;
  /* The lookup releases the matching dictionary itself. */
  io_service_t chip = IOServiceGetMatchingService(MACH_PORT_NULL, IOServiceMatching(CHIP));
  if (chip) {
    has_busy = read_busy(chip, &busy);
    has_times = read_times(chip);
    IOObjectRelease(chip);
  }
  /* 17 digits give the app back the same number. */
  putchar('{');
  if (has_busy) printf("\"busy\":%.17g", busy);
  if (has_times) {
    printf("%s\"times\":[", has_busy ? "," : "");
    for (size_t i = 0; i < program_count; i++)
      printf("%s[%ld,%.17g]", i ? "," : "", programs[i].pid, programs[i].ms);
    putchar(']');
  }
  fputs("}\n", stdout);
  if (fflush(stdout) != 0) _exit(0);
}

int main(void) {
  /* The reads have a queue of their own, so this thread hears the input end while one is held. */
  dispatch_queue_t reads = dispatch_queue_create("reads", DISPATCH_QUEUE_SERIAL);
  char asked[64];
  for (;;) {
    ssize_t count = read(STDIN_FILENO, asked, sizeof asked);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) _exit(0);
    for (ssize_t i = 0; i < count; i++)
      if (asked[i] == '\n') dispatch_async_f(reads, NULL, answer);
  }
}
