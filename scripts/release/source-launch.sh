# Bash 3.2, also used before a private Node runtime is installed.
ore_say() {
  if [ "$ORE_LAUNCH_LANGUAGE" = ru ]; then echo "$2"; else echo "$1"; fi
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
      scripts/release/load-env.sh ':(glob)scripts/release/source-*.sh'; then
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
    if (verifyApplication(process.argv[1]).commit !== process.argv[2]) process.exit(1);
  ' "$payload" "$1" >/dev/null 2>&1
}

ore_source_finish() {
  local status="$1" lock="$source_root/ore-development/cache/checkout.lock" restart=0 note=''
  if [ "$ore_source_screen" = 1 ]; then
    printf '\033[?25h\033[?1049l'
    if [ "$status" = 130 ]; then ore_say 'ORE launcher stopped.' 'Лаунчер ORE остановлен.'; fi
  fi
  if [ -f "$lock/failure" ]; then rm -f -- "$lock/failure"; fi
  if [ -f "$lock/restart" ]; then
    restart=1
    IFS= read -r note < "$lock/restart" || :
    rm -f -- "$lock/restart"
  fi
  rmdir -- "$lock" || status=75
  if [ "$restart" = 1 ]; then
    if [ -n "$note" ]; then printf '%s\n' "$note"; fi
    ore_say 'Launcher updated. Open the launcher again to start ORE.' 'Лаунчер обновлён. Чтобы запустить ORE, откройте лаунчер снова.'
    if [ -t 0 ] && [ -t 1 ]; then
      if [ "$status" -lt 128 ]; then
        ore_say 'Press Enter to exit.' 'Нажмите Enter для выхода.'
        IFS= read -r || :
      fi
    elif [ "$status" = 0 ]; then status=75; fi
  fi
  exit "$status"
}

ore_source_launch() {
  local installed=0 status
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in ru*) export ORE_LAUNCH_LANGUAGE=ru;; *) export ORE_LAUNCH_LANGUAGE=en;; esac
  if [ "$#" -eq 1 ] && [ "$1" = --installed ]; then installed=1
  elif [ "$#" -ne 0 ]; then echo 'ORE-source-launcher.sh [--installed]' >&2; return 1; fi
  local ore_home="$source_root/ore-development"
  [ ! -L "$ore_home" ] && [ ! -L "$ore_home/cache" ] && [ ! -L "$ore_home/logs" ] || { echo 'Invalid ORE installation directory.' >&2; return 1; }
  . "$source_root/scripts/release/load-env.sh"
  ore_load_checkout_settings "$source_root"
  cd -- "$source_root"
  mkdir -p "$ore_home/cache" "$ore_home/logs"
  local lock="$ore_home/cache/checkout.lock"
  if ! mkdir "$lock" 2>/dev/null; then
    ore_say 'Another launcher owns cache/checkout.lock.' 'Другой лаунчер удерживает cache/checkout.lock.' >&2; return 75
  fi
  # EXIT may run after this function returns, so cleanup uses the entry point's root.
  ore_source_screen=0
  trap 'ore_source_finish "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  if [ -e "$ore_home/cache/build.lock" ]; then
    ore_say 'An ORE session owns cache/build.lock. Stop it before starting.' 'Другая сессия ORE удерживает cache/build.lock. Остановите её перед запуском.' >&2; return 75
  fi
  local ore_interactive=0 ore_vt=0 ore_accent='' ore_muted='' ore_success='' ore_danger=''
  local menu_log='' session_log='' ore_stage
  if [ -t 0 ] && [ -t 1 ]; then ore_interactive=1; fi
  . "$source_root/scripts/release/source-terminal.sh"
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
