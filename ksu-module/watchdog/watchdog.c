// dsh-watchdog: tiny supervisor for the KSU phone bridge.
// It intentionally has no dependencies beyond bionic/libc. It blocks in waitpid
// while the daemon is healthy, so idle CPU usage is effectively zero.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile sig_atomic_t g_stop = 0;
static volatile sig_atomic_t g_restart = 0;

static void on_signal(int sig) {
    if (sig == SIGHUP) g_restart = 1;
    else g_stop = 1;
}

static void log_line(const char *message) {
    const char *path = getenv("DSH_KSU_WATCHDOG_LOG");
    if (path == NULL || *path == '\0') path = "/data/adb/dsh-phone/watchdog.log";
    int fd = open(path, O_CREAT | O_WRONLY | O_APPEND, 0600);
    if (fd < 0) return;
    time_t now = time(NULL);
    struct tm tm;
    localtime_r(&now, &tm);
    char stamp[32];
    strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", &tm);
    dprintf(fd, "%s %s\n", stamp, message);
    close(fd);
}

static void rotate_log(const char *path) {
    struct stat st;
    if (stat(path, &st) == 0 && st.st_size > (2 * 1024 * 1024)) {
        char old[512];
        snprintf(old, sizeof(old), "%s.1", path);
        rename(path, old);
    }
}

static void sleep_interruptible(unsigned seconds) {
    for (unsigned i = 0; i < seconds * 10 && !g_stop && !g_restart; i++) {
        struct timespec ts = {0, 100 * 1000 * 1000};
        nanosleep(&ts, NULL);
    }
}

static pid_t spawn(const char *daemon, const char *config, const char *log_path) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        setsid();
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) { dup2(devnull, STDIN_FILENO); close(devnull); }
        int logfd = open(log_path, O_CREAT | O_WRONLY | O_APPEND, 0600);
        if (logfd >= 0) { dup2(logfd, STDOUT_FILENO); dup2(logfd, STDERR_FILENO); close(logfd); }
        setenv("DSH_KSU_WATCHDOG", "1", 1);
        execl(daemon, daemon, "-config", config, (char *)NULL);
        _exit(127);
    }
    return pid;
}

static void terminate(pid_t pid) {
    if (pid <= 0) return;
    kill(pid, SIGTERM);
    for (int i = 0; i < 50; i++) {
        int status = 0;
        pid_t done = waitpid(pid, &status, WNOHANG);
        if (done == pid || (done < 0 && errno == ECHILD)) return;
        struct timespec ts = {0, 100 * 1000 * 1000};
        nanosleep(&ts, NULL);
    }
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
}

int main(void) {
    prctl(PR_SET_NAME, "dsh-watchdog", 0, 0, 0);
    setpriority(PRIO_PROCESS, 0, 10);
    umask(0);
    chdir("/");

    int oom = open("/proc/self/oom_score_adj", O_WRONLY);
    if (oom >= 0) {
        (void)write(oom, "-1000", 5);
        close(oom);
    }

    const char *module = getenv("DSH_KSU_DIR");
    if (module == NULL || *module == '\0') module = "/data/adb/modules/dsh_phone";
    char daemon[512], config[512], lock_path[512], log_path[512], wd_log[512];
    snprintf(daemon, sizeof(daemon), "%s/system/bin/dsh-bridge", module);
    const char *config_env = getenv("DSH_KSU_CONFIG");
    if (config_env != NULL && *config_env != '\0') snprintf(config, sizeof(config), "%s", config_env);
    else snprintf(config, sizeof(config), "/data/adb/dsh-phone/config.json");
    snprintf(lock_path, sizeof(lock_path), "%s/watchdog.lock", module);
    snprintf(log_path, sizeof(log_path), "%s/bridge-stderr.log", module);
    snprintf(wd_log, sizeof(wd_log), "%s/watchdog.log", module);
    setenv("DSH_KSU_DIR", module, 1);
    setenv("DSH_KSU_CONFIG", config, 1);
    setenv("DSH_KSU_WATCHDOG_LOG", wd_log, 1);

    mkdir(module, 0700);
    int lockfd = open(lock_path, O_CREAT | O_RDWR, 0600);
    if (lockfd >= 0) {
        if (flock(lockfd, LOCK_EX | LOCK_NB) != 0) {
            log_line("another watchdog already holds the lock; exiting");
            return 0;
        }
        char pidbuf[32];
        int len = snprintf(pidbuf, sizeof(pidbuf), "%d\n", getpid());
        if (ftruncate(lockfd, 0) == 0) (void)write(lockfd, pidbuf, (size_t)len);
    }

    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);

    log_line("watchdog starting");
    rotate_log(wd_log);
    rotate_log(log_path);

    static const unsigned backoff[] = {1, 2, 5, 10, 30};
    size_t backoff_index = 0;
    pid_t child = -1;
    time_t started = 0;

    while (!g_stop) {
        if (g_restart) {
            g_restart = 0;
            log_line("SIGHUP received; restarting daemon");
            terminate(child);
            child = -1;
            backoff_index = 0;
        }
        if (child <= 0) {
            rotate_log(wd_log);
            child = spawn(daemon, config, log_path);
            started = time(NULL);
            if (child < 0) {
                log_line("fork failed; retrying");
                sleep_interruptible(5);
                continue;
            }
            log_line("daemon started");
        }

        int status = 0;
        pid_t done = waitpid(child, &status, 0);
        if (done < 0 && errno == EINTR) continue;
        if (done < 0 && errno == ECHILD) { child = -1; continue; }
        if (done == child) {
            time_t lived = time(NULL) - started;
            char message[160];
            if (WIFEXITED(status)) {
                snprintf(message, sizeof(message), "daemon exited (code %d, %lds)", WEXITSTATUS(status), (long)lived);
            } else if (WIFSIGNALED(status)) {
                snprintf(message, sizeof(message), "daemon killed (signal %d, %lds)", WTERMSIG(status), (long)lived);
            } else {
                snprintf(message, sizeof(message), "daemon ended (status %d, %lds)", status, (long)lived);
            }
            log_line(message);
            child = -1;
            if (lived > 60) backoff_index = 0;
            unsigned delay = backoff[backoff_index];
            if (backoff_index < sizeof(backoff) / sizeof(backoff[0]) - 1) backoff_index++;
            sleep_interruptible(delay);
        }
    }

    log_line("watchdog stopping");
    terminate(child);
    if (lockfd >= 0) close(lockfd);
    return 0;
}
