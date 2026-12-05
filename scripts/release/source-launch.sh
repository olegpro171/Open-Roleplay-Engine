# Bash 3.2, also used before a private Node runtime is installed.
ore_say() {
  if [ "$ORE_LAUNCH_LANGUAGE" = ru ]; then echo "$2"; else echo "$1"; fi
}

# Validate the files this launcher needs before taking a lease or moving HEAD.
# Inspect Git objects without checking them out. Older targets use shell-only locks.
ore_invalid_launcher_file() {
  ore_say "Restore $1 from this ORE revision." "Восстановите файл $1 из этой версии ORE."
}

ore_valid_candidate_file() {
  local file="$1" tree="$2" mode type object size path
  # Read metadata for the whole candidate once. Avoid a Git process per
  # mode/size lookup on systems where starting a shell tool is expensive.
  while read -r mode type object size path; do
    [ "$path" != "$file" ] || break
  done <<< "$tree"
  [ "$path" = "$file" ] && [ "$type" = blob ] && [ "$size" -gt 0 ] || return 1
  case "$mode" in
    100755) ;;
    100644) case "$file" in ORE-source-launcher.*|scripts/release/build-portable.sh) return 1;; esac ;;
    *) return 1 ;;
  esac
  local parser=(/bin/bash -n)
  case "$file" in
    *.pl) parser=(perl -c -) ;;
    *.txt|*.conf) return 0 ;; # The builder checks the runtime identity and checksum.
  esac
  # Use only the approved channel's source and system tools. In particular,
  # Perl compile-time imports must not inherit the checkout's .env settings.
  git cat-file blob "$object" | (cd / && env -i "PATH=$PATH" "${parser[@]}") >/dev/null 2>&1
}

ore_check_launcher_files() {
  local revision="${1:-}" file tree=''
  local files=(scripts/release/load-env.sh
    scripts/release/source-launch.sh scripts/release/source-terminal.sh scripts/release/source-channels.sh
    scripts/release/source-messages.sh)
  if [ -n "$revision" ]; then
    files+=(ORE-source-launcher.sh ORE-source-launcher.command scripts/release/build-portable.sh)
    if git grep -q -F 'scripts/release/private-runtime.sh' "$revision" -- scripts/release/build-portable.sh; then
      files+=(scripts/release/private-runtime.sh scripts/release/runtime.conf scripts/release/node-SHASUMS256.txt)
    fi
  fi
  if [ -z "$revision" ] || git grep -q -F 'source-lease.pl' "$revision" -- scripts/release/source-launch.sh; then
    files+=(scripts/release/source-lease.pl)
  fi
  if [ -z "$revision" ] || git grep -q -F 'installed-entries/start.command.in' "$revision" -- scripts/release/source-terminal.sh; then
    files+=(scripts/release/installed-entries/start.command.in scripts/release/installed-entries/recover.command.in)
  fi
  if [ -n "$revision" ]; then tree=$(git ls-tree -l "$revision" -- "${files[@]}") || return 1; fi
  for file in "${files[@]}"; do
    if [ -n "$revision" ]; then
      ore_valid_candidate_file "$file" "$tree" || { ore_invalid_launcher_file "$file"; return 1; }
    else
      if [ ! -f "$source_root/$file" ] || [ -L "$source_root/$file" ] || [ ! -r "$source_root/$file" ] || [ ! -s "$source_root/$file" ]; then
        ore_invalid_launcher_file "$file"
        return 1
      fi
      case "$file" in *.pl) continue ;; esac # Already compiled before the supervisor was started.
      /bin/bash -n "$source_root/$file" || { ore_invalid_launcher_file "$file"; return 1; }
    fi
  done
}

ore_git_busy() {
  local name path
  for name in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_START rebase-merge rebase-apply sequencer index.lock; do
    path=$(git rev-parse --git-path "$name") || return 0
    [ ! -e "$path" ] || return 0
  done
  return 1
}

ore_channel_remote() {
  local branch="$1" remote upstream
  remote=$(git config --get "branch.$branch.remote") || return 1
  upstream=$(git for-each-ref --format='%(upstream:remoteref)' "refs/heads/$branch") || return 1
  [ -n "$remote" ] && [ "$remote" != . ] && [ "$upstream" = "refs/heads/$branch" ] &&
    [ "$(git config --get-all "branch.$branch.merge")" = "$upstream" ] || return 1
  printf '%s\n' "$remote"
}

ore_official_url() {
  local fetch_url="$1" url repository
  # GitHub owner/repository names are case-insensitive. Compare the entire URL
  # so lookalike hosts, embedded credentials and forks stay local.
  url=$(printf '%s' "$fetch_url" | LC_ALL=C tr '[:upper:]' '[:lower:]')
  url=${url%/}
  case "$url" in
    https://github.com/*|https://github.com:443/*|ssh://git@github.com/*|ssh://git@github.com:22/*)
      repository=${url#*://}; repository=${repository#*/} ;;
    git@github.com:*) repository=${url#git@github.com:} ;;
    *) repository='' ;;
  esac
  [ "${repository%.git}" = olegpro171/open-roleplay-engine ]
}

ore_fetch_channel() {
  local remote="$1" branch="$2"
  GIT_TERMINAL_PROMPT=0 git -c http.lowSpeedLimit=1 -c http.lowSpeedTime=10 fetch --quiet --no-tags --no-recurse-submodules --refmap= -- "$remote" "+refs/heads/$branch:refs/remotes/$remote/$branch" </dev/null
}

ore_change_checkout() {
  local before="$1" status=0
  shift
  git "$@" || status=$?
  # A post-checkout hook can fail after Git moves HEAD. Check the actual tree
  # even on failure, and notify the owning process across the worker subshell.
  if ! git diff --quiet --no-ext-diff "$before" HEAD -- ORE-source-launcher.sh ORE-source-launcher.command \
      scripts/release/load-env.sh scripts/release/source-lease.pl ':(glob)scripts/release/source-*.sh' \
      scripts/release/installed-entries/start.command.in scripts/release/installed-entries/recover.command.in; then
    : > "$lock/restart" || return 1
  fi
  return "$status"
}

ore_update_checkout() {
  local branch="$1" remote target before fetch_url
  before=$(git rev-parse --verify HEAD)
  case "$branch" in
    main|develop) ;;
    *) ore_update_status 'Local checkout · automatic updates paused.' 'Локальная версия · автообновление приостановлено.'; return ;;
  esac
  if ore_git_busy; then
    ore_update_status 'Git operation in progress · using local source.' 'Выполняется операция Git · используются локальные исходники.'
    return
  fi
  if ! remote=$(ore_channel_remote "$branch"); then
    ore_update_status 'No matching upstream branch · using local source.' 'Нет соответствующей отслеживаемой ветки · используются локальные исходники.'
    return
  fi
  fetch_url=$(git remote get-url -- "$remote") || fetch_url=''
  if ! ore_official_url "$fetch_url"; then
    ore_update_status 'Upstream points to a different repository · automatic updates paused.' 'Отслеживается другой репозиторий · автообновление приостановлено.'
    return
  fi
  ore_progress 'Checking for updates…' 'Проверяем обновления…'
  if ! ore_fetch_channel "$remote" "$branch"; then
    ore_update_status 'Update check unavailable · using local source.' 'Проверка обновлений недоступна · используются локальные исходники.'
    return
  fi
  target=$(git rev-parse --verify "refs/remotes/$remote/$branch^{commit}")
  [ "$target" != "$before" ] || return 0
  if ! git merge-base --is-ancestor "$before" "$target"; then
    ore_update_status 'Local commits · automatic update skipped.' 'Есть локальные коммиты · обновление пропущено.'
    return
  fi
  if ! ore_check_launcher_files "$target" >&2; then
    ore_say 'Update contains an incomplete launcher. The checkout is unchanged. Use --installed to start the installed build.' 'В обновлении неполный лаунчер. Рабочая копия сохранена. Запустите установленную сборку с ключом --installed.' >&2
    return 1
  fi
  # Fetch can take time. Check the checkout again before touching any files.
  local current_branch current_head changes
  current_branch=$(git symbolic-ref --quiet --short HEAD) || current_branch=''
  current_head=$(git rev-parse HEAD)
  changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none)
  if [ "$current_branch" != "$branch" ] || [ "$current_head" != "$before" ] || [ -n "$changes" ] ||
     [ "$(git config --get "branch.$branch.remote")" != "$remote" ] ||
     [ "$(git config --get-all "branch.$branch.merge")" != "refs/heads/$branch" ] ||
     [ "$(git remote get-url -- "$remote")" != "$fetch_url" ] || ore_git_busy; then
    ore_update_status 'Checkout changed during update · restart the launcher.' 'Рабочая копия изменилась во время обновления · перезапустите лаунчер.'
    return 1
  fi
  ore_change_checkout "$before" -c merge.autoStash=false merge --quiet --ff-only --no-autostash --no-overwrite-ignore "$target"
}

ore_build_progress() {
  local line
  while IFS= read -r line; do
    case "$line" in
      '[Build 1/6]'*) ore_progress 'Preparing private Node…' 'Подготавливаем отдельную копию Node…' ;;
      '[Build 2/6]'*) ore_progress 'Installing build dependencies…' 'Устанавливаем зависимости для сборки…' ;;
      '[Build 3/6]'*) ore_progress 'Compiling ORE…' 'Компилируем ORE…' ;;
      '[Build 4/6]'*) ore_progress 'Collecting third-party notices…' 'Собираем сведения о лицензиях…' ;;
      '[Build 5/6]'*) ore_progress 'Preparing runtime dependencies…' 'Подготавливаем зависимости для запуска…' ;;
      '[Build 6/6]'*) ore_progress 'Verifying the new build…' 'Проверяем новую сборку…' ;;
    esac
  done
}

ore_build_matches() {
  local app runtime
  [ -f "$ore_home/current" ] && [ -f "$ore_home/start.command" ] || return 1
  app=$(sed -n '1p' "$ore_home/current")
  runtime=$(sed -n '2p' "$ore_home/current")
  [[ "$app" =~ ^dev-[a-z0-9-]+$ && "$runtime" =~ ^node-v[0-9.]+-(darwin|linux)-(arm64|x64)$ ]] || return 1
  local payload="$ore_home/app/$app"
  [ -f "$payload/source-commit" ] && [ "$(cat "$payload/source-commit")" = "$1" ] || return 1
  # Detect damaged assets and a runtime copied from another machine before reuse.
  "$ore_home/runtime/$runtime/bin/node" --input-type=module -e '
    import { verifyApplication } from "./scripts/release/application-assets.mjs";
    if (verifyApplication(process.argv[1], { verifyRuntimeFiles: true }).commit !== process.argv[2]) process.exit(1);
  ' "$payload" "$1" >/dev/null 2>&1
}

ore_source_finish() {
  local status="$1" lock="$source_root/ore-development/cache/checkout.lock"
  # Bash 3.2 can pass status zero to EXIT after a fatal expansion error.
  # Only the normal return from the owned session can acknowledge success.
  if [ "$status" = 0 ] && [ "$ore_session_returned" != 1 ]; then
    status=1
    ore_say 'The launcher stopped unexpectedly. Check the error above and restore any incomplete launcher files.' 'Лаунчер неожиданно остановился. Проверьте ошибку выше и восстановите повреждённые файлы лаунчера.' >&2
  fi
  if [ "$ore_source_screen" = 1 ]; then
    printf '\033[?25h\033[?1049l' || :
    if [ "$status" = 130 ]; then ore_say 'ORE launcher stopped.' 'Лаунчер ORE остановлен.' || :; fi
  fi
  if [ -f "$lock/restart" ]; then
    # The supervisor presents this only after releasing the checkout lease.
    { cat "$lock/restart"; ore_say 'Launcher updated. Open the launcher again to start ORE.' 'Лаунчер обновлён. Чтобы запустить ORE, откройте лаунчер снова.'; } > "$lock/reopen-message"
    if [ -t 0 ] && [ -t 1 ]; then
      if [ "$status" -lt 128 ]; then ore_say 'Press Enter to exit.' 'Нажмите Enter для выхода.' > "$lock/press-enter"; fi
    elif [ "$status" = 0 ]; then status=75; fi
  fi
  exit "$status"
}

ore_source_launch() {
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in ru*) export ORE_LAUNCH_LANGUAGE=ru;; *) export ORE_LAUNCH_LANGUAGE=en;; esac
  local ore_home="$source_root/ore-development" lease="$source_root/scripts/release/source-lease.pl" diagnostic
  [ ! -L "$ore_home" ] && [ ! -L "$ore_home/cache" ] && [ ! -L "$ore_home/logs" ] || { echo 'Invalid ORE installation directory.' >&2; return 1; }
  unset PERL5OPT PERL5LIB PERLLIB
  if ! command -v perl >/dev/null; then
    ore_say 'Install system Perl 5 with its core modules to run the ORE source launcher.' 'Для запуска ORE из исходников установите системный Perl 5 со стандартными модулями.' >&2
    return 1
  fi
  if [ ! -f "$lease" ] || [ -L "$lease" ] || [ ! -s "$lease" ]; then
    ore_invalid_launcher_file scripts/release/source-lease.pl >&2
    return 1
  fi
  if ! diagnostic=$(perl -c "$lease" 2>&1); then
    printf '%s\n' "$diagnostic" >&2
    ore_say 'Check that system Perl 5 and its core modules are installed. If the launcher file is damaged, restore scripts/release/source-lease.pl from this ORE revision.' 'Проверьте, что установлены системный Perl 5 и его стандартные модули. Если файл лаунчера повреждён, восстановите scripts/release/source-lease.pl из этой версии ORE.' >&2
    return 1
  fi
  mkdir -p "$ore_home/cache" "$ore_home/logs"
  exec perl "$lease" checkout "$ore_home" /bin/bash -c '
    set -euo pipefail
    source_root=$1; shift
    . "$source_root/scripts/release/source-launch.sh"
    ore_session_returned=0
    ore_source_session "$@"
    ore_session_returned=1
  ' ore-source "$source_root" "$@"
}

ore_source_session() {
  local installed=0 status
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in ru*) export ORE_LAUNCH_LANGUAGE=ru;; *) export ORE_LAUNCH_LANGUAGE=en;; esac
  if [ "$#" -eq 1 ] && [ "$1" = --installed ]; then installed=1
  elif [ "$#" -ne 0 ]; then echo 'ORE-source-launcher.sh [--installed]' >&2; return 1; fi
  ore_check_launcher_files >&2 || return 1
  local ore_home="$source_root/ore-development"
  [ ! -L "$ore_home" ] && [ ! -L "$ore_home/cache" ] && [ ! -L "$ore_home/logs" ] || { echo 'Invalid ORE installation directory.' >&2; return 1; }
  local helper
  for helper in load-env.sh source-channels.sh source-terminal.sh source-messages.sh; do
    . "$source_root/scripts/release/$helper" || { ore_invalid_launcher_file "scripts/release/$helper" >&2; return 1; }
  done
  if [ -z "${ore_msg_launching:-}" ] || [ -z "${ore_msg_menuHome:-}" ]; then
    ore_invalid_launcher_file scripts/release/source-messages.sh >&2
    return 1
  fi
  ore_load_checkout_settings "$source_root"
  cd -- "$source_root"
  local lock="$ore_home/cache/checkout.lock"
  # EXIT may run after this function returns, so cleanup uses the entry point's root.
  ore_source_screen=0
  trap 'ore_source_finish "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  local ore_interactive=0 ore_vt=0 ore_accent='' ore_muted='' ore_success='' ore_danger=''
  local menu_log='' session_log='' ore_stage
  if [ -t 0 ] && [ -t 1 ]; then ore_interactive=1; fi
  ore_terminal_init
  ore_stage=$ore_msg_launching
  if [ "$ore_interactive" = 0 ]; then ore_source_start "$installed"; return; fi

  menu_log=$(mktemp "$ore_home/logs/source-launch.XXXXXXXX")
  session_log=$menu_log
  local countdown=3 focus=0 notice='' ore_summary ore_checked_channel
  while [ ! -f "$lock/restart" ]; do
    if [ "$installed" = 0 ]; then
      ore_install_summary
      ore_menu "$ore_msg_menuHome" "$ore_summary" "$notice" "$focus" "$countdown" \
        "$ore_msg_menuStart" "$ore_msg_menuManage" "$ore_msg_menuSettings"
      countdown=0; notice=''; focus=0
      case "$ore_choice" in
        -1) return 0 ;;
        1) ore_manage_versions; continue ;;
        2) ore_settings; continue ;;
      esac
    fi
    # Run in its own errexit context. Putting a shell function directly in an
    # if-condition disables errexit throughout Git, verification and staging.
    set +e
    ( set -e; ore_source_start "$installed" ) 2>>"$menu_log"
    status=$?
    set -e
    if [ -f "$lock/restart" ]; then return "$status"; fi
    if [ "$status" = 0 ] || [ "$status" -ge 128 ] || [ "$installed" = 1 ]; then
      if [ "$ore_vt" = 1 ]; then printf '\033[?25h\033[?1049l'; ore_source_screen=0; fi
      if [ "$status" = 0 ]; then printf '  ○ %s\n' "$ore_msg_sessionEnded"
      else printf '  × %s  ·  %s\n' "$ore_msg_launchStopped" "$menu_log" >&2; fi
      return "$status"
    fi
    local failure="$ore_msg_launchStopped"
    if [ -s "$lock/failure" ]; then
      IFS= read -r failure < "$lock/failure"
      rm -f -- "$lock/failure"
    fi
    notice="$failure  ·  $ore_msg_menuRecoveryHint"$'\n'"  $menu_log"
    focus=1
  done
}

ore_source_start() {
  local installed="$1" branch changes commit mode status report ore_update_note=''
  if [ ! -f "$ore_home/current" ]; then ore_stage=$ore_msg_firstInstall; fi
  if [ "${ORE_SKIP_UPDATE:-0}" = 1 ]; then installed=1; fi
  if [ -f "$ore_home/updates-paused" ]; then
    ore_update_status 'Recovery paused updates · starting the selected build.' 'Обновления приостановлены при восстановлении · запускается выбранная сборка.'
    installed=1
  fi
  if [ "$installed" = 0 ]; then
    command -v git >/dev/null && [ "$(git rev-parse --show-toplevel)" = "$source_root" ] || {
      ore_say 'Start this launcher from an ORE Git clone with Git installed.' 'Для запуска нужна рабочая копия ORE и установленный Git.' >&2; return 1
    }
    branch=$(git symbolic-ref --quiet --short HEAD) || branch=$(git rev-parse --short HEAD)
    if [ "$ore_interactive" = 0 ]; then printf 'ORE · %s\n' "$branch"; fi
    changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none)
    if [ -n "$changes" ]; then
      ore_update_status 'Uncommitted changes. Updates are paused and ORE rebuilds on every launch.' 'Есть незакоммиченные изменения. Обновления приостановлены, ORE собирается при каждом запуске.'
    else
      ore_update_checkout "$branch"
      if [ -f "$lock/restart" ]; then return 0; fi
    fi
    changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none)
    commit=$(git rev-parse HEAD)
    if [ -n "$changes" ] || ! ore_build_matches "$commit"; then
      report=$session_log
      if [ -z "$report" ]; then report=$(mktemp "$ore_home/logs/source-build.XXXXXXXX"); fi
      mode=--source-clean
      [ -z "$changes" ] || mode=--source-local
      ore_progress "Building ORE · ${commit:0:12}…" "Собираем ORE · ${commit:0:12}…"
      status=0
      /bin/bash "$source_root/scripts/release/build-portable.sh" "$mode" "$ore_home" 2>&1 | tee -a "$report" | ore_build_progress || status=$?
      if [ "$status" != 0 ]; then
        ore_say "Build failed. Log: $report" "Сбой сборки. Журнал: $report" >&2
        if [ "$ore_interactive" = 1 ]; then ore_say 'Build failed.' 'Сбой сборки.' > "$lock/failure"; fi
        if [ "$status" -eq 75 ] || [ "$status" -ge 128 ] || [ ! -f "$ore_home/start.command" ]; then return "$status"; fi
        ore_say 'Use --installed to start the previous build.' 'Ключ --installed запустит предыдущую сборку.' >&2
        [ "$ore_interactive" = 1 ] || return "$status"
        ore_menu "$ore_msg_launchStopped" "$(ore_say 'Build failed.' 'Сбой сборки.')" "$report" 1 0 \
          "$(ore_say 'Start the previous build' 'Запустить предыдущую сборку')" "$ore_msg_menuBack"
        [ "$ore_choice" = 0 ] || return "$status"
      fi
    fi
  fi
  [ -f "$ore_home/start.command" ] || { ore_say 'No installed build.' 'Установленной сборки нет.' >&2; return 1; }
  ore_run_installed
}
