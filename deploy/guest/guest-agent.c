// AngelAgent guest agent: the smallest possible in-guest exec endpoint.
// Listens on AF_VSOCK port 1025, reads one line (a shell command), runs it
// with /bin/sh -c, streams combined output back, closes. No auth of its own:
// the host reaches it only through the VM's vsock socket file, which is the
// trust boundary (same model as Cloud Hypervisor's host-side vsock proxy).
// Build (inside WSL): gcc -O2 -static -o guest-agent guest-agent.c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/socket.h>
#include <linux/vm_sockets.h>

#define AGENT_PORT 1025
#define MAX_CMD 4096

int main(void) {
    int server = socket(AF_VSOCK, SOCK_STREAM, 0);
    if (server < 0) { perror("socket"); return 1; }
    struct sockaddr_vm addr = {0};
    addr.svm_family = AF_VSOCK;
    addr.svm_cid = VMADDR_CID_ANY;
    addr.svm_port = AGENT_PORT;
    if (bind(server, (struct sockaddr *)&addr, sizeof(addr)) < 0) { perror("bind"); return 1; }
    if (listen(server, 4) < 0) { perror("listen"); return 1; }
    fprintf(stderr, "guest-agent listening on vsock %d\n", AGENT_PORT);
    for (;;) {
        int client = accept(server, NULL, NULL);
        if (client < 0) continue;
        char cmd[MAX_CMD + 1] = {0};
        size_t used = 0;
        while (used < MAX_CMD) {
            char ch;
            ssize_t n = read(client, &ch, 1);
            if (n <= 0 || ch == '\n') break;
            cmd[used++] = ch;
        }
        cmd[used] = '\0';
        if (used) {
            // CLEAN SHUTDOWN GUARD (2026-12-06): reboot/halt/poweroff go through
            // reboot(2), which kills postgres mid-write, and the next boot then
            // logs crash-recovery noise ("invalid record length"). Stop postgres
            // fast-mode BEFORE any shutdown command runs (leading token only, so
            // an unrelated command that merely mentions these words is untouched).
            const char *c = cmd;
            while (*c == ' ' || *c == '\t') c++;
            const char *e = c;
            while (*e && *e != ' ' && *e != '\t' && *e != ';' && *e != '&' &&
                   *e != '|' && *e != '\n') e++;
            const char *slash = NULL;
            for (const char *p = c; p < e; p++) if (*p == '/') slash = p;
            const char *tok = slash ? slash + 1 : c;
            size_t tlen = (size_t)(e - tok);
            if ((tlen == 6 && !strncmp(tok, "reboot", 6)) ||
                (tlen == 4 && !strncmp(tok, "halt", 4)) ||
                (tlen == 8 && !strncmp(tok, "poweroff", 8))) {
                /* pg_ctl refuses to run as root (the agent is root), so drop
                 * to the pg user exactly like the INIT script does. */
                (void)!system("su pg -c '/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/pgdata -m fast stop >/dev/null 2>&1'");
                sync();
            }
            // Append a marker so the host can tell completion from truncation.
            char full[MAX_CMD + 64];
            snprintf(full, sizeof(full), "%s; echo __AGENT_DONE__:$?", cmd);
            FILE *pipe = popen(full, "r");
            if (pipe) {
                char buf[1024];
                size_t n;
                while ((n = fread(buf, 1, sizeof(buf), pipe)) > 0) {
                    if (write(client, buf, n) < 0) break;
                }
                pclose(pipe);
            } else {
                const char *err = "agent: popen failed\n__AGENT_DONE__:127\n";
                (void)!write(client, err, strlen(err));
            }
        }
        close(client);
    }
}
