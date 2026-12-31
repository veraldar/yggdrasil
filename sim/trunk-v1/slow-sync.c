/* A disk that takes its time to sync trunk-state.json, for real binaries (12-31: 1.5 s, and a removed phone kept
 * its voice that long). fsync of a file named trunk-state* waits SLOW_SYNC_MS first; every other file is untouched.
 *   gcc -shared -fPIC -o slow-sync.so sim/trunk-v1/slow-sync.c -ldl
 *   LD_PRELOAD=$PWD/slow-sync.so SLOW_SYNC_MS=2000 bash sim/trunk-rtc-v1-e2e.sh     (R6: voice cut ≤ 1 s)
 * SLOW_SYNC_LOG=<file> notes each wait: a run whose log is empty proved nothing. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

int fsync(int fd) {
    static int (*real)(int);
    if (!real) real = (int (*)(int))dlsym(RTLD_NEXT, "fsync");
    const char *ms = getenv("SLOW_SYNC_MS"), *log = getenv("SLOW_SYNC_LOG");
    char link[64], name[4096];
    snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    ssize_t n = ms ? readlink(link, name, sizeof name - 1) : -1;
    if (n > 0) {
        name[n] = 0;
        const char *base = strrchr(name, '/');
        if (base && !strncmp(base + 1, "trunk-state", 11)) {
            long w = atol(ms);
            struct timespec t = {w / 1000, (w % 1000) * 1000000L};
            nanosleep(&t, NULL);
            int f = log ? open(log, O_CREAT | O_WRONLY | O_APPEND, 0600) : -1;
            if (f >= 0) {
                dprintf(f, "%ld %s\n", (long)time(NULL), name);
                close(f);
            }
        }
    }
    return real(fd);
}
