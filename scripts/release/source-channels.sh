# Called under the checkout launcher's lease. Git diagnostics go to the menu log;
# stdout carries only the localized explanation to display on refusal.
ore_clean_channel_checkout() {
  local changes
  [ "$(git rev-parse --show-toplevel)" = "$source_root" ] || return 1
  if ore_git_busy; then return 1; fi
  changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none) && [ -z "$changes" ]
}

ore_switch_channel() (
  local target="$1" current before remote url tracking tip local_ref file
  case "$target" in main|develop) ;; *) return 1;; esac
  if [ "${ORE_SKIP_UPDATE:-0}" = 1 ]; then
    ore_say 'Turn off ORE_SKIP_UPDATE to select an update channel.' 'Отключите ORE_SKIP_UPDATE, чтобы выбрать канал обновлений.'
    return 1
  fi
  # Direct builders and installed recovery also take this lock. Keep them out
  # until both the branch ref and its working files have finished switching.
  local build_lock="$ore_home/cache/build.lock"
  if ! mkdir -- "$build_lock" 2>/dev/null; then
    ore_say 'Stop the active build or ORE session before switching channels.' 'Перед сменой канала остановите сборку или сеанс ORE.'
    return 1
  fi
  trap 'rmdir -- "$ore_home/cache/build.lock" || exit 75' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  current=$(git symbolic-ref --quiet --short HEAD) || current=''
  case "$current" in main|develop) ;; *) current='';; esac
  if [ -z "$current" ] || ! remote=$(ore_channel_remote "$current") ||
     ! url=$(git remote get-url -- "$remote") || ! ore_official_url "$url"; then
    ore_say 'Channels are available on main or develop tracking the official ORE repository.' 'Каналы доступны на ветках main и develop, отслеживающих официальный репозиторий ORE.'
    return 1
  fi
  # Resuming the current channel only releases a pin. Local edits remain in place.
  if [ "$current" = "$target" ] && [ "$(git rev-parse --show-toplevel)" = "$source_root" ] && ! ore_git_busy; then
    return 0
  fi
  if ! ore_clean_channel_checkout; then
    ore_say 'Switching requires a clean ORE checkout. Finish any Git or build operation and save local changes first.' 'Для смены канала нужна чистая рабочая копия ORE. Завершите операции Git или сборку и сохраните локальные изменения.'
    return 1
  fi
  before=$(git rev-parse --verify HEAD) || return 1
  if ! ore_fetch_channel "$remote" "$target"; then
    ore_say "Could not fetch $target. Check your connection and try again." "Не удалось получить $target. Проверьте соединение и повторите попытку."
    return 1
  fi
  tracking="refs/remotes/$remote/$target"
  tip=$(git rev-parse --verify "$tracking^{commit}") || return 1
  # Both public entry points and this menu must survive the checkout. During
  # rollout an older stable branch may still predate the source launcher.
  for file in ORE-source-launcher.sh ORE-source-launcher.command scripts/release/source-channels.sh; do
    if ! git cat-file -e "$tip:$file"; then
      ore_say "The $target channel does not yet include this source launcher." "Ветка $target пока не содержит этот лаунчер для запуска из исходников."
      return 1
    fi
  done
  if ! ore_clean_channel_checkout || [ "$(git symbolic-ref --quiet --short HEAD)" != "$current" ] ||
     [ "$(git rev-parse HEAD)" != "$before" ] || [ "$(ore_channel_remote "$current")" != "$remote" ] ||
     [ "$(git remote get-url -- "$remote")" != "$url" ]; then
    ore_say 'The checkout changed during the fetch. Check it and try again.' 'Рабочая копия изменилась во время загрузки. Проверьте её и повторите попытку.'
    return 1
  fi
  # Preflight the working-tree transition before advancing an inactive local
  # branch or extending a single-branch clone's tracking configuration.
  if ! git read-tree --dry-run -m -u HEAD "$tip"; then
    ore_say "Files in this checkout would block the switch to $target. See the launcher log." "Файлы в рабочей копии мешают переключению на $target. Подробности в журнале лаунчера."
    return 1
  fi
  local_ref="refs/heads/$target"
  if git show-ref --verify --quiet "$local_ref"; then
    if [ "$(ore_channel_remote "$target")" != "$remote" ] || ! git merge-base --is-ancestor "$local_ref" "$tip"; then
      ore_say "Local $target has its own commits or a different upstream. Resolve it before switching." "У локальной ветки $target есть свои коммиты или другая отслеживаемая ветка. Проверьте её перед переключением."
      return 1
    fi
    # Fast-forward the inactive branch using Git's own non-forced ref update.
    # Git also refuses updates to a branch checked out in another worktree.
    if [ "$(git rev-parse "$local_ref")" != "$tip" ]; then
      git fetch --quiet --no-tags --no-recurse-submodules --refmap= . "$tip:$local_ref" || return 1
    fi
    ore_change_checkout "$before" switch --quiet --no-guess --no-recurse-submodules --no-overwrite-ignore "$target"
  else
    # A single-branch clone needs a permanent fetch mapping for its second
    # official channel so normal Git tracking and future launches can follow it.
    if [ "$(git config --get-all "remote.$remote.fetch")" = "+refs/heads/$current:refs/remotes/$remote/$current" ]; then
      git remote set-branches --add -- "$remote" "$target" || return 1
    fi
    ore_change_checkout "$before" switch --quiet --no-recurse-submodules --no-overwrite-ignore --track -c "$target" "$tracking"
  fi
)
