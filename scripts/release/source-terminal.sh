# Terminal presenter for the checkout launcher. Runs on the system Bash (including 3.2).
ore_terminal_init() {
  ore_label_source=$(ore_say 'Source launcher' 'Запуск из исходников')
  ore_label_stable=$(ore_say 'Stable (main)' 'Стабильный канал (main)')
  ore_label_early=$(ore_say 'Early access (develop)' 'Ранний доступ (develop)')
  ore_vt=0
  ore_mac_terminal=0
  case "$OSTYPE" in darwin*) ore_mac_terminal=1 ;; esac
  ore_accent='' ore_muted='' ore_success='' ore_danger='' ore_reset=''
  if [ "$ore_interactive" = 1 ] && [ "${TERM:-}" != dumb ]; then
    ore_vt=1
    ore_source_screen=1
    printf '\033[?1049h'
    if [ -z "${NO_COLOR+x}" ]; then
      local background=${COLORFGBG:-}
      # Mirror the Windows launcher roles against the terminal’s own background.
      case "${background##*;}" in
        7|10|11|13|14|15) ore_accent='38;2;127;96;71' ore_muted='38;2;89;97;110' ore_success='38;2;57;70;71' ore_danger='38;2;173;53;51' ;;
        0|1|2|3|4|5|6|8|9|12) ore_accent='38;2;228;170;127' ore_muted='38;2;159;168;182' ore_success='38;2;142;182;152' ore_danger='38;2;212;124;122' ;;
        # Some terminals do not announce a background. Use their themed ANSI colors.
        *) ore_accent=33 ore_muted=39 ore_success=32 ore_danger=31
           # Apple Terminal commonly reports 256 colors without a background hint.
           # Its basic yellow is bright yellow, so use an indexed copper accent.
           if [[ "${TERM_PROGRAM:-}" = Apple_Terminal && "${TERM:-}" = *256color* ]]; then ore_accent='38;5;137'; fi ;;
      esac
      printf -v ore_accent '\033[%sm' "$ore_accent"
      printf -v ore_muted '\033[%sm' "$ore_muted"
      printf -v ore_success '\033[%sm' "$ore_success"
      printf -v ore_danger '\033[%sm' "$ore_danger"
      ore_reset=$'\033[39m'
    fi
  fi
}

ore_mac_header() {
  # The two localized labels use single-column characters. Measure characters
  # even when the UI language and the terminal's character locale differ.
  local LC_ALL=en_US.UTF-8
  local title='Open Roleplay Engine' width margin='  ' bold='' normal=''
  width=${#title}
  if (( ${#ore_label_source} > width )); then width=${#ore_label_source}; fi
  if [ "$ore_vt" = 1 ]; then bold=$'\033[1m' normal=$'\033[22m'; fi
  if (( ore_width < width + 6 )); then margin=''; fi
  if [ "$ore_vt" = 0 ] || (( ore_width < width + 4 )); then
    ore_header_rows=2
    printf '%s%s%s%s%s%s\n' "$margin" "$ore_accent" "$bold" "$title" "$normal" "$ore_reset"
    printf '%s%s%s%s\n' "$margin" "$ore_muted" "$ore_label_source" "$ore_reset"
    return
  fi
  ore_header_rows=4
  local rule side=$'\033(0x\033(B'
  printf -v rule '%*s' "$((width + 2))" ''
  rule=${rule// /q}
  # Switch to VT100 graphics only for the strokes and back to text for labels.
  printf '%s%s\033(0l%sk\033(B\n' "$margin" "$ore_accent" "$rule"
  printf '%s%s %s%s%s%*s %s\n' "$margin" "$side" "$bold" "$title" "$normal" "$((width - ${#title}))" '' "$side"
  printf '%s%s %s%s%*s %s%s\n' "$margin" "$side" "$ore_muted" "$ore_label_source" "$((width - ${#ore_label_source}))" '' "$ore_accent" "$side"
  printf '%s\033(0m%sj\033(B%s\n' "$margin" "$rule" "$ore_reset"
}

ore_terminal_size() {
  local size
  if [ -t 0 ]; then size=$(stty size 2>/dev/null) || size='24 80'
  else size=$(stty size 2>/dev/null </dev/tty) || size='24 80'; fi
  ore_rows=${size% *}; ore_width=${size##* }
  if (( ore_width < 1 || ore_rows < 1 )); then ore_rows=24 ore_width=80; fi
}

ore_panel() {
  local title="$1" symbol="$2" color="$3" primary="$4"
  ore_terminal_size
  if [ "$ore_vt" = 1 ]; then printf '\033[H\033[J'; fi
  printf '\n'
  local rail='│'
  ore_header_rows=3
  if [ "$ore_mac_terminal" = 1 ]; then
    ore_mac_header
    if [ "$ore_vt" = 1 ]; then rail=$'\033(0x\033(B'; fi
  elif (( ore_width < 40 )); then
    ore_header_rows=5
    printf '  %s%s%s\n' "$ore_accent" '█▀▀█ █▀▀█ █▀▀' "$ore_reset" "$ore_accent" '█  █ █▄▄▀ █▀▀' "$ore_reset" "$ore_accent" '▀▀▀▀ ▀  ▀ ▀▀▀' "$ore_reset"
    printf '  Open Roleplay Engine\n  %s%s%s\n' "$ore_muted" "$ore_label_source" "$ore_reset"
  else
    printf '  %s█▀▀█ █▀▀█ █▀▀%s   Open Roleplay Engine\n' "$ore_accent" "$ore_reset"
    printf '  %s█  █ █▄▄▀ █▀▀%s   %s%s%s\n' "$ore_accent" "$ore_reset" "$ore_muted" "$ore_label_source" "$ore_reset"
    printf '  %s▀▀▀▀ ▀  ▀ ▀▀▀%s\n' "$ore_accent" "$ore_reset"
  fi
  printf '\n  %s%s  %s %s%s\n' "$color" "$rail" "$symbol" "$title" "$ore_reset"
  if [ -n "$primary" ]; then printf '  %s%s%s  %s\n' "$color" "$rail" "$ore_reset" "$primary"; fi
}

ore_footer() {
  local length=$((ore_width - 5)) rule
  (( length <= 58 )) || length=58
  (( length > 0 )) || length=1
  printf -v rule '%*s' "$length" ''
  if [ "$ore_mac_terminal" = 1 ] && [ "$ore_vt" = 1 ]; then rule=$'\033[4m'"$rule"$'\033[24m'; else rule=${rule// /─}; fi
  printf '\n  %s%s\n  %s%s\n' "$ore_muted" "$rule" "$1" "$ore_reset"
}

# Return the index through ore_choice. Escape and end-of-input both go back.
ore_menu() {
  if [ "$ore_vt" = 1 ]; then printf '\033[?25l'; fi
  ore_read_choice "$@"
  if [ "$ore_vt" = 1 ]; then printf '\033[?25h'; fi
}

# Bash dynamically scopes the current menu and the previous paint in
# ore_read_choice. Keep the saved cursor at the first line below the footer.
ore_paint_choices() {
  # Both built-in translations use single-cell characters. Count them even if
  # the launching shell uses the C locale (Bash otherwise counts UTF-8 bytes).
  local LC_ALL
  case "$OSTYPE" in darwin*) LC_ALL=en_US.UTF-8;; *) LC_ALL=C.UTF-8;; esac
  local labels heights first last i budget span footer_rows offset repaint
  ore_terminal_size
  if [ "$ore_vt" = 1 ] && [ "$old_size" = "$ore_rows $ore_width" ] && (( old_focus == focus && old_seconds == seconds )); then return 0; fi
  repaint=0
  if [ "$old_size" != "$ore_rows $ore_width" ] || [ "$ore_vt" = 0 ]; then
    ore_panel "$title" '◇' "$ore_accent" "$primary"
    if [ -n "$notice" ]; then printf '\n  %s\n' "$notice"; fi
    printf '\n'
    old_size="$ore_rows $ore_width"
    repaint=1
  fi
  labels=("${options[@]}")
  if (( seconds )); then labels[0]=${ore_msg_menuStartCountdown/\{seconds\}/$seconds}; fi
  footer_rows=$((2 + (2 + ${#ore_msg_menuKeys} + ore_width - 1) / ore_width))
  budget=$((ore_rows - footer_rows - ore_header_rows - 8)); (( budget > 0 )) || budget=1
  first=0; span=0
  for ((i=0; i<count; i++)); do
    heights[i]=$(((4 + ${#labels[i]} + ore_width - 1) / ore_width))
    if (( i <= focus )); then span=$((span + heights[i])); fi
  done
  while (( first < focus && span > budget )); do span=$((span - heights[first])); first=$((first+1)); done
  last=$((focus+1))
  while (( last < count && span + heights[last] <= budget )); do span=$((span + heights[last])); last=$((last+1)); done
  if (( !repaint && (first != old_first || last != old_last || span != old_span) )); then
    # The option window scrolled, or cancelling the countdown changed a
    # wrapped row's height. Keep everything above the options on screen.
    printf '\0338\033[%dA\r\033[J' "$((footer_rows + old_span))"
    repaint=1
  fi
  offset=$((footer_rows + span))
  for ((i=first; i<last; i++)); do
    if (( repaint || (old_focus != focus && (i == old_focus || i == focus)) || (i == 0 && seconds != old_seconds) )); then
      if (( !repaint )); then printf '\0338\033[%dA\r\033[2K' "$offset"; fi
      if (( i == focus )); then printf '  %s› %s%s' "$ore_accent" "${labels[i]}" "$ore_reset"
      else printf '    %s' "${labels[i]}"; fi
      if (( !repaint && (4 + ${#labels[i]}) % ore_width != 0 )); then printf '\033[K'; fi
      printf '\n'
    fi
    offset=$((offset - heights[i]))
  done
  if (( repaint )); then
    ore_footer "$ore_msg_menuKeys"
    # Save the cursor *after* possible terminal scrolling from a wrapped
    # heading, notice, or footer. Each option is a known distance above it.
    if [ "$ore_vt" = 1 ]; then printf '\0337'; fi
  elif (( focus != old_focus || seconds != old_seconds )); then printf '\0338'; fi
  old_first=$first; old_last=$last; old_span=$span; old_focus=$focus; old_seconds=$seconds
}

ore_read_choice() {
  local title="$1" primary="$2" notice="$3" focus="$4" seconds="$5"
  shift 5
  local options=("$@") key tail count=$#
  local old_size='' old_first=-1 old_last=-1 old_span=0 old_focus=-1 old_seconds=-1
  while :; do
    ore_paint_choices
    if (( seconds || ore_vt )); then
      if ! IFS= read -rsn1 -t 1 key; then
        [ -t 0 ] || { ore_choice=-1; return; }
        if (( seconds )); then
          seconds=$((seconds - 1))
          if (( seconds == 0 )); then ore_choice=0; return; fi
        fi
        continue
      fi
      seconds=0
    elif ! IFS= read -rsn1 key; then ore_choice=-1; return; fi
    case "$key" in
      ''|$'\r') ore_choice=$focus; return ;;
      $'\033')
        if ! IFS= read -rsn1 -t 1 tail; then ore_choice=-1; return; fi
        case "$tail" in '['|O) ;; *) continue;; esac
        IFS= read -rsn1 -t 1 tail || continue
        case "$tail" in A) focus=$(((focus+count-1)%count));; B) focus=$(((focus+1)%count));; esac ;;
    esac
  done
}

ore_build_label() {
  # Snapshots of different local edits can share a base commit.
  if [[ "$1" =~ ^(dev|release)-([a-f0-9]{12})-([a-f0-9]{8})- ]]; then
    printf '%s · %s' "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
  else printf '%s' "$1"; fi
}

ore_install_summary() {
  local branch id='' mode remote url
  ore_checked_channel=''
  branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null) || branch=$(git rev-parse --short HEAD 2>/dev/null) || branch=''
  if [ -f "$ore_home/current" ]; then IFS= read -r id < "$ore_home/current" || id=''; fi
  [[ "$id" =~ ^(dev|release)-[a-z0-9-]+$ ]] || id=''
  if [ -f "$ore_home/updates-paused" ]; then
    mode=$ore_msg_menuFixed
  else
    mode=$(ore_say 'Local checkout' 'Локальная версия')
    case "$branch" in
      main|develop)
        if remote=$(ore_channel_remote "$branch") && url=$(git remote get-url -- "$remote" 2>/dev/null) && ore_official_url "$url"; then
          ore_checked_channel=$branch
          if [ "$branch" = main ]; then mode=$ore_label_stable; else mode=$ore_label_early; fi
          branch=''
        fi ;;
    esac
  fi
  if [ -n "$id" ]; then id=$(ore_build_label "$id")
  elif [ ! -e "$ore_home/current" ]; then id=$(ore_say 'First installation' 'Первая установка'); fi
  printf -v ore_summary '%s%s%s' "$mode" "${branch:+  ·  $branch}" "${id:+  ·  $id}"
}

ore_read_browser() {
  ore_browser=default ore_shortcut=''
  local file="$ore_home/source-browser" mode
  [ -e "$file" ] || [ -L "$file" ] || return 0
  if [ -f "$file" ] && [ ! -L "$file" ]; then
    { IFS= read -r mode && { IFS= read -r ore_shortcut || :; }; } < "$file" || mode=''
    case "$mode" in
      default|none) ore_browser=$mode; return ;;
      shortcut) if ore_shortcut_type "$ore_shortcut"; then ore_browser=shortcut; return; fi ;;
    esac
  fi
  ore_browser=invalid
}

ore_shortcut_type() {
  [[ "$1" != *[[:cntrl:]]* ]] || return 1
  case "$OSTYPE:$1" in
    darwin*:/*.app|linux*:/*.desktop) return 0 ;;
    *) return 1 ;;
  esac
}

ore_valid_shortcut() {
  ore_shortcut_type "$1" || return 1
  case "$OSTYPE" in darwin*) [ -d "$1" ];; *) [ -f "$1" ];; esac
}

# Read into the caller's local path. Finder paths pasted into Terminal can
# arrive wrapped in quotes. Everything inside the wrapper is filename data.
ore_read_path() {
  IFS= read -er path || return 1
  case "$path" in
    \'*\'|\"*\") path=${path:1:${#path}-2} ;;
  esac
}

ore_settings() {
  local focus=0 note='' path temp mode i
  local modes=(default shortcut none)
  while :; do
    ore_read_browser
    local labels=("$ore_msg_menuBrowserDefault" "$ore_msg_menuBrowserShortcut" "$ore_msg_menuBrowserNone" "$ore_msg_menuBack")
    for i in 0 1 2; do
      if [ "$ore_browser" = "${modes[i]}" ]; then labels[i]="${labels[i]}  ✓"; fi
    done
    if [ -z "$note" ]; then
      if [ "$ore_browser" = invalid ]; then note=$ore_msg_menuSettingsInvalid
      elif [ "${ORE_OPEN_BROWSER:-}" = 0 ]; then note=$ore_msg_menuBrowserOverride
      elif [ "$ore_browser" = shortcut ]; then note=$ore_shortcut; fi
    fi
    ore_menu "$ore_msg_menuSettings" "$ore_msg_menuBrowserWhenReady" "$note" "$focus" 0 "${labels[@]}"
    (( ore_choice >= 0 && ore_choice < 3 )) || return 0
    focus=$ore_choice; mode=${modes[focus]}; note=''; path=''
    if [ "$mode" = shortcut ]; then
      local extension=.desktop
      case "$OSTYPE" in darwin*) extension=.app;; esac
      ore_say "Enter the full path to the web app ($extension). Leave blank to cancel." "Введите полный путь к веб-приложению ($extension). Для отмены оставьте строку пустой."
      ore_read_path || return 0
      [ -n "$path" ] || continue
      if ! ore_valid_shortcut "$path"; then note=$(ore_say 'Choose an existing web app.' 'Выберите существующее веб-приложение.'); continue; fi
    fi
    if ! temp=$(mktemp "$ore_home/cache/browser.XXXXXXXX") || ! printf '%s\n%s\n' "$mode" "$path" > "$temp" || [ -d "$ore_home/source-browser" ] || ! mv -f -- "$temp" "$ore_home/source-browser"; then
      if [ -n "$temp" ]; then rm -f -- "$temp"; fi
      note=$(ore_say 'Could not save the browser preference.' 'Не удалось сохранить настройку браузера.')
    fi
  done
}

ore_manage_versions() {
  local note='' id rest focus=0 recover="$source_root/scripts/release/installed-entries/recover.command.in" listing path action
  local labels ids args
  while [ ! -f "$lock/restart" ]; do
    ore_install_summary
    ids=(main develop)
    labels=("$ore_label_stable" "$ore_label_early")
    if [ -f "$ore_home/updates-paused" ]; then
      if [ -z "$note" ]; then note=$(ore_say 'Selecting a channel resumes updates.' 'Выбор канала возобновит обновления.'); fi
    else
      case "$ore_checked_channel" in main) labels[0]="${labels[0]}  ✓";; develop) labels[1]="${labels[1]}  ✓";; esac
    fi
    if [ -f "$ore_home/recover.command" ]; then
      local working=''
      if [ -f "$ore_home/working" ]; then IFS= read -r working < "$ore_home/working" || working=''; fi
      if listing=$(/bin/bash "$recover" --checkout "$source_root" --list 2>>"$menu_log"); then
        while IFS=' ' read -r id rest; do
          [[ "$id" =~ ^(dev|release)-[a-z0-9-]+$ && "$rest" == schema\ * ]] || continue
          local label
          label=$(ore_build_label "$id")
          if [ "$id" = "$working" ]; then label="$label  ·  $ore_msg_menuLastWorking"; fi
          case "$rest" in *'previous working'*) label="$label  ·  $ore_msg_menuPreviousWorking";; esac
          case "$rest" in *'  current'*) label="$label  ·  $ore_msg_menuSelected";; esac
          case "$rest" in *'  retained-file '*)
            path=${rest#*'  retained-file '}
            label="$label  ·  $(ore_say "Kept for file $path" "Сохранён файл $path")" ;;
          esac
          ids+=("$id"); labels+=("$label")
        done <<< "$listing"
      else note=$(ore_say "Could not list builds. Log: $menu_log" "Не удалось получить список сборок. Журнал: $menu_log"); fi
      ids+=(database); labels+=("$ore_msg_menuLocate")
    fi
    labels+=("$ore_msg_menuBack")
    ore_menu "$ore_msg_menuManage" "$ore_summary" "$note" "$focus" 0 "${labels[@]}"
    (( ore_choice >= 0 && ore_choice < ${#ids[@]} )) || return 0
    focus=$ore_choice; action=${ids[focus]}; note=''
    case "$action" in
      main|develop)
        ore_panel "$ore_msg_menuManage" '◐' "$ore_accent" "$(ore_say "Selecting $action…" "Выбираем ветку $action…")"
        if ! note=$(ore_switch_channel "$action" 2>>"$menu_log"); then
          if [ -z "$note" ]; then
            note=$(ore_say "Git reported an error switching to $action. Log: $menu_log" "Git сообщил об ошибке при переключении на $action. Журнал: $menu_log")
          fi
          continue
        fi
        [ -e "$ore_home/updates-paused" ] || return 0
        args=(--resume-updates) ;;
      database)
        if [ -n "${ROLEPLAY_DATABASE:-}" ]; then note=$ore_msg_menuDatabaseOverride; continue; fi
        printf '\n  %s\n' "$ore_msg_menuDatabaseHint"
        ore_say 'Enter the full path, or leave blank to cancel.' 'Введите полный путь или оставьте строку пустой для отмены.'
        ore_read_path || return 0
        [ -n "$path" ] || continue
        args=(--database external "$path") ;;
      *)
        ore_menu "$ore_msg_menuPin" "$(ore_build_label "$action")" "$(ore_say 'Automatic updates will pause.' 'Автообновление будет приостановлено.')" 1 0 "$ore_msg_menuPin" "$ore_msg_menuBack"
        [ "$ore_choice" = 0 ] || continue
        ore_panel "$ore_msg_menuManage" '◐' "$ore_accent" "$ore_msg_menuVerifying"
        args=(--select "$action") ;;
    esac
    if /bin/bash "$recover" --checkout "$source_root" "${args[@]}" >>"$menu_log" 2>&1; then return 0; fi
    if [[ "$action" = main || "$action" = develop ]]; then
      note=$(ore_say "On $action. Updates are still paused. Select this channel again to retry. Log: $menu_log" "Текущая ветка — $action. Обновления приостановлены. Выберите этот канал ещё раз. Журнал: $menu_log")
      continue
    fi
    note=$(ore_say "Could not apply the selection. Log: $menu_log" "Не удалось применить выбор. Журнал: $menu_log")
  done
  printf '%s\n' "$note" > "$lock/restart"
}

ore_progress() {
  local message
  message=$(ore_say "$@")
  if [ "$ore_interactive" = 1 ]; then
    ore_panel "$ore_stage" '◐' "$ore_accent" "$message"
    if [ -n "$ore_update_note" ] && [ "$message" != "$ore_update_note" ]; then
      printf '\n  %s   %s\n' "$ore_msg_updatesLabel" "$ore_update_note"
    fi
  else printf '%s\n' "$message"; fi
}

ore_update_status() {
  ore_update_note=$(ore_say "$@")
  ore_progress "$@"
}

ore_present_session() {
  local line address='' legacy_ready=0 message title symbol color opened=0
  local legacy_prefix=${ore_msg_openUrl%%\{url\}*}
  while IFS= read -r line; do
    case "$line" in
      openUrl\ *) address=${line#openUrl } ;;
      "$ore_msg_ready") legacy_ready=1; continue ;;
      "$legacy_prefix"*)
        [ "$legacy_ready" = 1 ] || continue
        address=${line#"$legacy_prefix"} ;;
      *) address='' ;;
    esac
    if [ -n "$address" ]; then
      [[ "$address" =~ ^https?://[^[:space:][:cntrl:]]+$ ]] || continue
      [ "$opened" = 0 ] || continue
      opened=1
      if [ "$ore_interactive" = 1 ]; then
        ore_panel "$ore_msg_running" '●' "$ore_success" "$address"
        if [ -n "$ore_update_note" ]; then printf '\n  %s   %s\n' "$ore_msg_updatesLabel" "$ore_update_note"; fi
        ore_footer "$ore_msg_sessionHint"
      else printf '%s\n%s\n%s\n' "$ore_msg_ready" "$address" "$ore_msg_sessionHint"; fi
      if [ "$ore_browser" = shortcut ] && [ "${ORE_OPEN_BROWSER:-}" != 0 ]; then
        local opener=(open "$ore_shortcut")
        case "$OSTYPE" in linux*) opener=(gio launch "$ore_shortcut");; esac
        if ! ore_valid_shortcut "$ore_shortcut" || ! "${opener[@]}" </dev/null >>"$session_log" 2>&1; then printf '\n  %s\n' "$ore_msg_browserFailed"; fi
      fi
      continue
    fi
    case "$line" in
      starting|"$ore_msg_starting") title=$ore_msg_launching; symbol='◐'; color=$ore_accent; message=$ore_msg_starting ;;
      stopped|"$ore_msg_stopped") title=$ore_msg_sessionEnded; symbol='○'; color=$ore_muted; message=$ore_msg_stopped ;;
      portConflict|alreadyRunning|startupFailed|logFailed)
        title=$ore_msg_launchStopped; symbol='×'; color=$ore_danger
        local key=ore_msg_$line; message=${!key}
        if [ "$ore_interactive" = 1 ]; then printf '%s\n' "$message" > "$lock/failure"; fi ;;
      browserFailed) printf '\n  %s\n' "$ore_msg_browserFailed"; continue ;;
      stopping|cancelled) continue ;;
      # Old installations use the translated line transcript. Preserve diagnostics
      # in the session log and keep their validated ready address visible above.
      *) printf '%s\n' "$line" >>"$session_log"; continue ;;
    esac
    if [ "$ore_interactive" = 1 ]; then ore_panel "$title" "$symbol" "$color" "$message"
    else printf '%s\n' "$message"; fi
  done
}

ore_run_installed() {
  ore_read_browser
  local start=(/bin/bash "$source_root/scripts/release/installed-entries/start.command.in" --checkout "$source_root")
  local open_browser=${ORE_OPEN_BROWSER:-1}
  if [ "$ore_browser" != default ]; then open_browser=0; fi
  if [ "$ore_interactive" = 0 ] && { [ "$ore_browser" != shortcut ] || [ "${ORE_OPEN_BROWSER:-}" = 0 ]; }; then
    ORE_OPEN_BROWSER=$open_browser "${start[@]}"
  else
    if [ -z "$session_log" ]; then
      session_log=$(mktemp "$ore_home/logs/source-session.XXXXXXXX")
      ore_say "Log: $session_log" "Журнал: $session_log"
    fi
    ORE_LAUNCH_REPORT=$session_log ORE_LAUNCH_EVENTS=1 ORE_OPEN_BROWSER=$open_browser \
      "${start[@]}" 2>>"$session_log" | ore_present_session
  fi
}
