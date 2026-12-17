// 假的 ChatGPT（只用于测试）：像 Chromium 一样在数据目录里写 Local State 和 SingletonLock（"主机名-pid"），
// 收到 SIGTERM 时删掉锁退出；锁的主人还活着时（第二次启动）像 Chromium 一样交给它、自己退出。
// 数据目录：--user-data-dir=... 或 $XDG_CONFIG_HOME/Codex
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>
#include <sys/types.h>
static char dir[4096], lock[4200];
static void bye(int s) { (void)s; unlink(lock); _exit(0); }
int main(int argc, char **argv) {
  dir[0] = 0;
  for (int i = 1; i < argc; i++) if (!strncmp(argv[i], "--user-data-dir=", 16)) snprintf(dir, sizeof dir, "%s", argv[i] + 16);
  if (!dir[0]) { const char *x = getenv("XDG_CONFIG_HOME"); snprintf(dir, sizeof dir, "%s/Codex", x ? x : "/tmp"); }
  char cmd[4400]; snprintf(cmd, sizeof cmd, "mkdir -p '%s'", dir); if (system(cmd)) return 2;
  char ls[4200]; snprintf(ls, sizeof ls, "%s/Local State", dir);
  FILE *f = fopen(ls, "a"); if (f) { fputs("x", f); fclose(f); }
  char host[256]; gethostname(host, sizeof host);
  char target[400]; snprintf(target, sizeof target, "%s-%d", host, (int)getpid());
  snprintf(lock, sizeof lock, "%s/SingletonLock", dir);
  char cur[400]; ssize_t n = readlink(lock, cur, sizeof cur - 1);
  if (n > 0) { cur[n] = 0; char *d = strrchr(cur, '-'); if (d && kill(atoi(d + 1), 0) == 0) return 0; }
  unlink(lock); if (symlink(target, lock)) return 3;
  signal(SIGTERM, bye);
  for (;;) pause();
}
