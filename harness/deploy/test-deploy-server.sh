#!/usr/bin/env bash
# Офлайн-проверка порядка выкладки (deploy-server.sh) и сторожа DNS (corp-dns-watch.sh):
# «сервер» — временный каталог, ssh/rsync/flock/docker/curl — заглушки. Сеть и Docker не нужны.
#   bash harness/deploy/test-deploy-server.sh
# Проверяет: первая выкладка пишет .deployed-rev; не-потомок выложенного — стоп, --force —
# выкладка; health не 200 — exit 1 и .deployed-rev прежний; замок занят — стоп; сторож DNS
# при занятом замке молчит и Docker не трогает.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
FAILS=0
ok() { echo "✓ $1"; }
bad() { echo "✗ $1" >&2; FAILS=$((FAILS + 1)); }

# ── заглушки ──
mkdir -p "$W/bin" "$W/home"
cat > "$W/bin/flock" <<'PY'
#!/usr/bin/env python3
# Минимальный flock(1): `flock -n FD`, `flock [-n|-w N] FILE cmd...`.
import fcntl, os, sys, time
args = sys.argv[1:]; nb = False; wait = None
while args and args[0].startswith('-'):
    a = args.pop(0)
    if a == '-n': nb = True
    elif a == '-w': wait = float(args.pop(0))
def lock(fd):
    deadline = None if wait is None else time.time() + wait
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB); return True
        except BlockingIOError:
            if nb or (deadline is not None and time.time() >= deadline): return False
            time.sleep(0.1)
if args[0].isdigit():
    sys.exit(0 if lock(int(args[0])) else 1)
fd = os.open(args[0], os.O_RDWR | os.O_CREAT, 0o644); os.set_inheritable(fd, True)
if not lock(fd): sys.exit(1)
os.execvp(args[1], args[1:])
PY
cat > "$W/bin/ssh" <<'SH'
#!/usr/bin/env bash
shift   # хост
HOME="$FAKE_HOME" PATH="$FAKE_SERVER_PATH" exec bash -c "$*"
SH
cat > "$W/bin/rsync" <<'SH'
#!/usr/bin/env bash
args=()
for a in "$@"; do case "$a" in *:~/*) a="$FAKE_HOME/${a#*:~/}" ;; esac; args+=("$a"); done
exec /usr/bin/rsync "${args[@]}"
SH
cat > "$W/bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_HOME/docker.log"
SH
cat > "$W/bin/curl" <<'SH'
#!/usr/bin/env bash
printf '%s' "${FAKE_HTTP:-200}"
SH
printf '#!/usr/bin/env bash\necho "10.0.0.1 $2"\n' > "$W/bin/getent"
chmod +x "$W/bin"/*
export FAKE_HOME="$W/home"
export FAKE_SERVER_PATH="$W/bin:/usr/bin:/bin"
export PATH="$W/bin:$PATH"
export DEPLOY_LOCK_WAIT=1 DEPLOY_HEALTH_TRIES=2

# ── репозиторий: настоящий deploy-server.sh, остальное — заглушки ──
R="$W/repo"
mkdir -p "$R/harness/deploy" "$R/customer-form"
cp "$HERE/../deploy-server.sh" "$R/harness/"
cp "$HERE/corp-dns-watch.sh" "$R/harness/deploy/"
printf '#!/usr/bin/env bash\nexit 0\n' > "$R/harness/start.sh"
printf '#!/usr/bin/env bash\nexit 0\n' > "$R/harness/deploy/install-corp-dns-watch.sh"
chmod +x "$R/harness/start.sh"
printf 'harness/deploy/server.env\n' > "$R/.gitignore"
cat > "$R/harness/deploy/server.env" <<'ENV'
DEPLOY_HOST=fake
DEPLOY_DIR=srv
PORTAL_PUBLIC_URL=https://portal.example.org/bft
PORTAL_TRUSTED_HOSTS=portal.example.org
ENV
git -C "$R" init -q -b main
git -C "$R" -c user.email=t@example.org -c user.name=t add -A
git -C "$R" -c user.email=t@example.org -c user.name=t commit -qm A
commit() { mkdir -p "$R/customer-form"; echo "$1" > "$R/customer-form/$1"; git -C "$R" add customer-form; git -C "$R" -c user.email=t@example.org -c user.name=t commit -qm "$1"; }
deploy() { (cd "$R" && bash harness/deploy-server.sh "$@") > "$W/out" 2>&1; }
served() { cat "$FAKE_HOME/srv/harness/.deployed-rev" 2>/dev/null || true; }

# 1. Первая выкладка: .deployed-rev = полный SHA HEAD, последним шагом.
commit b1
deploy && [ "$(served)" = "$(git -C "$R" rev-parse HEAD)" ] && ok "первая выкладка пишет .deployed-rev" || { bad "первая выкладка"; cat "$W/out"; }
B1=$(git -C "$R" rev-parse HEAD)

# 2. Ветка, которая не содержит выложенное, — стоп, на сервере прежнее.
git -C "$R" checkout -q -b side HEAD~1
commit s1
if deploy; then bad "выкладка не-потомка должна остановиться"; else
  grep -q "не содержит выложенную ревизию" "$W/out" && [ "$(served)" = "$B1" ] && ok "не-потомок .deployed-rev — стоп" || { bad "не-потомок: сообщение/ревизия"; cat "$W/out"; }
fi
[ ! -f "$FAKE_HOME/srv/customer-form/s1" ] && ok "  код ветки на сервер не попал" || bad "код ветки попал на сервер"

# 3. --force — осознанный откат.
deploy --force && [ "$(served)" = "$(git -C "$R" rev-parse HEAD)" ] && ok "--force выкладывает не-потомка" || { bad "--force"; cat "$W/out"; }

# 4. Потомок выложенного — выкладка.
git -C "$R" checkout -q main
git -C "$R" -c user.email=t@example.org -c user.name=t merge -q --no-edit side
commit b2
deploy && [ "$(served)" = "$(git -C "$R" rev-parse HEAD)" ] && ok "потомок — выкладывается" || { bad "потомок"; cat "$W/out"; }
B2=$(served)

# 5. Портал не ответил 200 — exit 1, .deployed-rev прежний, без «✓ Выложено».
commit b3
if FAKE_HTTP=502 deploy; then bad "health 502 должен давать exit 1"; else
  ! grep -q "✓ Выложено" "$W/out" && [ "$(served)" = "$B2" ] && ok "health 502 — exit 1, .deployed-rev прежний" || { bad "health 502"; cat "$W/out"; }
fi
deploy && ok "  повтор после починки — выкладывается" || { bad "повтор после 502"; cat "$W/out"; }

# 6. Ревизия на сервере неизвестна локально — стоп.
echo 0123456789abcdef0123456789abcdef01234567 > "$FAKE_HOME/srv/harness/.deployed-rev"
if deploy; then bad "неизвестная ревизия должна остановить"; else grep -q "нет в локальном репозитории" "$W/out" && ok "неизвестная серверу ревизия — стоп" || { bad "неизвестная ревизия: сообщение"; cat "$W/out"; }; fi
git -C "$R" rev-parse HEAD > "$FAKE_HOME/srv/harness/.deployed-rev"

# 7. Замок занят (другая выкладка) — стоп; сторож DNS молчит и Docker не трогает.
commit b4
before=$(served)
flock "$FAKE_HOME/srv/.deploy.lock" sleep 6 &
HOLD=$!
sleep 0.5
if deploy; then bad "занятый замок должен остановить"; else grep -q "Замок выкладки" "$W/out" && [ "$(served)" = "$before" ] && ok "замок занят — вторая выкладка стоп" || { bad "замок: сообщение"; cat "$W/out"; }; fi
rm -f "$FAKE_HOME/docker.log"
printf 'CORP_DNS_PROBE_HOSTS=wiki.example.org\n' > "$FAKE_HOME/srv/harness/.env"
HOME="$FAKE_HOME" bash "$FAKE_HOME/srv/harness/deploy/corp-dns-watch.sh" && [ ! -s "$FAKE_HOME/docker.log" ] && ok "сторож DNS при занятом замке — exit 0 без docker" || bad "сторож DNS под замком"
kill "$HOLD" 2>/dev/null || true; wait "$HOLD" 2>/dev/null || true
HOME="$FAKE_HOME" bash "$FAKE_HOME/srv/harness/deploy/corp-dns-watch.sh" && grep -q "customer-web" "$FAKE_HOME/docker.log" && ok "сторож DNS без замка — проверяет (jiraBrowse из настроек через customer-web)" || bad "сторож DNS без замка"
deploy && ok "замок свободен — выкладка" || { bad "после освобождения замка"; cat "$W/out"; }

[ "$FAKE_HOME/srv/harness/.env" ] && [ "$(stat -c %a "$FAKE_HOME/srv/harness/.env" 2>/dev/null || stat -f %Lp "$FAKE_HOME/srv/harness/.env")" = 600 ] && ok "harness/.env на сервере — 600" || bad ".env не 600"

[ "$FAKE_HOME/srv/.deploy.lock" ] && [ -f "$FAKE_HOME/srv/.deploy.lock" ] && ok "rsync --delete не удаляет замок" || bad "замок удалён"

# ── DEPLOY_HOST=local и шаг автодеплоя deploy/apply.sh: «сервер» — эта же машина, ssh не нужен ──
L="$W/lrepo"
mkdir -p "$L/harness/deploy" "$L/harness/docs" "$L/deploy" "$L/customer-form"
cp "$HERE/../deploy-server.sh" "$L/harness/"
cp "$HERE/corp-dns-watch.sh" "$L/harness/deploy/"
cp "$HERE/../../deploy/apply.sh" "$L/deploy/"
printf '#!/usr/bin/env bash\nexit 0\n' > "$L/harness/start.sh"
printf '#!/usr/bin/env bash\nexit 0\n' > "$L/harness/deploy/install-corp-dns-watch.sh"
chmod +x "$L/harness/start.sh" "$L/deploy/apply.sh"
printf 'harness/deploy/server.env\n' > "$L/.gitignore"
echo a > "$L/customer-form/a"; echo a > "$L/harness/docs/a.md"
git -C "$L" init -q -b main
git -C "$L" -c user.email=t@example.org -c user.name=t add -A
git -C "$L" -c user.email=t@example.org -c user.name=t commit -qm A
lcommit() { echo "$2" > "$L/$1"; git -C "$L" add -A; git -C "$L" -c user.email=t@example.org -c user.name=t commit -qm "$2"; }
apply() { (cd "$L" && HOME="$FAKE_HOME" bash deploy/apply.sh) > "$W/out" 2>&1; }
lserved() { cat "$FAKE_HOME/lsrv/harness/.deployed-rev" 2>/dev/null || true; }
lhead() { git -C "$L" rev-parse HEAD; }

apply && grep -q "не включён" "$W/out" && [ -z "$(lserved)" ] && ok "apply.sh без server.env — пропуск с кодом 0, ничего не выложено" || { bad "apply без server.env"; cat "$W/out"; }

printf 'DEPLOY_HOST=fake\nDEPLOY_DIR=lsrv\nPORTAL_PUBLIC_URL=https://portal.example.org/bft\nPORTAL_TRUSTED_HOSTS=portal.example.org\n' > "$L/harness/deploy/server.env"
apply && grep -q "не local" "$W/out" && [ -z "$(lserved)" ] && ok "apply.sh при DEPLOY_HOST не local — пропуск (чужая копия server.env не пойдёт по ssh)" || { bad "apply при DEPLOY_HOST=fake"; cat "$W/out"; }

sed -i 's/^DEPLOY_HOST=.*/DEPLOY_HOST=local/' "$L/harness/deploy/server.env"
# в local-режиме ssh-заглушка из PATH не должна вызываться: подменяем её падающей
printf '#!/usr/bin/env bash\necho "ssh вызван: $*" >&2; exit 99\n' > "$W/bin/ssh"
apply && [ "$(lserved)" = "$(lhead)" ] && ok "DEPLOY_HOST=local: первая выкладка без ssh, .deployed-rev = HEAD" || { bad "local: первая выкладка"; cat "$W/out"; }
[ -f "$FAKE_HOME/lsrv/customer-form/a" ] && ok "  код на «сервере» (локальный rsync)" || bad "код не доехал"

lcommit harness/docs/a.md "только документация"
before=$(lserved)
apply && grep -q "выкладка не нужна" "$W/out" && [ "$(lserved)" = "$before" ] && ok "правка harness/docs не пересобирает портал" || { bad "docs-only"; cat "$W/out"; }

lcommit customer-form/a "код портала"
FAKE_HTTP=502 apply && bad "502 должен упасть" || { [ "$(lserved)" = "$before" ] && ok "502 после сборки — шаг падает (автодеплой откатит и пришлёт алерт), .deployed-rev прежний" || bad "502: .deployed-rev изменился"; }
apply && [ "$(lserved)" = "$(lhead)" ] && ok "изменился customer-form — выкладка поверх выложенного" || { bad "выкладка кода"; cat "$W/out"; }

[ "$FAILS" = 0 ] && echo "Все проверки выкладки прошли" || { echo "Провалено: $FAILS" >&2; exit 1; }
