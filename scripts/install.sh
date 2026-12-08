#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<'USAGE'
Usage: bash scripts/install.sh [--source PATH] [--targets TARGETS] [--dest PATH]...
                               [--mode link|copy] [--force] [--dry-run]
TARGETS is a comma-separated list of gemini, claude, codex, agents, and t3-antigravity.
Without --targets or --dest, the default targets are gemini, claude, codex, and agents.
USAGE
}

fail() {
    printf 'install.sh: %s\n' "$*" >&2
    exit 1
}

path_exists() {
    [[ -e $1 || -L $1 ]]
}

physical_directory() {
    (CDPATH= cd -P -- "$1" && pwd -P)
}

resolve_parent() {
    local path=$1 parent
    if [[ ! -d $path ]] && ! path_exists "$path"; then
        parent=${path%/*}
        parent=$(resolve_parent "${parent:-/}") || return 1
        case ${path##*/} in
            ''|.) path=$parent ;;
            ..) path=${parent%/*}; path=${path:-/} ;;
            *) path="${parent%/}/${path##*/}" ;;
        esac
    fi
    if [[ -d $path ]]; then
        physical_directory "$path"
    elif path_exists "$path"; then
        fail "Expected an accessible directory at '$path'."
    else
        printf '%s\n' "$path"
    fi
}

same_path() {
    # A final symlink is an entry we can replace independently of its referent.
    [[ $1 == "$2" ]] ||
        { [[ ! -L $1 && ! -L $2 && -d $1 && -d $2 ]] && [ "$1" -ef "$2" ]; }
}

contains_path() {
    local ancestor=$1 path=$2
    while ! same_path "$ancestor" "$path"; do
        [[ $path != / ]] || return 1
        path=${path%/*}
        path=${path:-/}
    done
}

get_action() {
    local path=$1
    if ! path_exists "$path"; then
        printf 'install\n'
    elif [[ $mode == link && -L $path && -d $path ]] &&
        [ "$path" -ef "$source_path" ]; then
        printf 'linked\n'
    elif [[ ! -L $path && ! -d $path ]]; then
        printf 'file-conflict\n'
    elif (( force )); then
        printf 'replace\n'
    else
        printf 'conflict\n'
    fi
}

conflict_message() {
    if [[ $1 == file-conflict ]]; then
        printf "A file already exists at '%s'. Move it before installing.\n" "$2"
    else
        printf "'%s' already exists. Use --force to back it up before replacing it.\n" "$2"
    fi
}

get_backup_path() {
    local path=$1 timestamp base backup suffix=1
    timestamp=$(date -u +%Y%m%dT%H%M%SZ)
    base="$path.bak.$timestamp"
    backup=$base
    while path_exists "$backup"; do
        backup="$base.$suffix"
        suffix=$((suffix + 1))
    done
    printf '%s\n' "$backup"
}

move_entry() {
    local from=$1 to=$2
    if (( mv_supports_no_target )); then
        mv -T -n -- "$from" "$to" || return 1
        # GNU mv -n can return success when it skips an existing destination.
        if path_exists "$from"; then
            printf "install.sh: Rename destination '%s' already exists.\n" "$to" >&2
            return 1
        fi
    else
        # An exact rename on BSD cannot nest inside a late-arriving directory.
        perl -e '
            my ($from, $to) = @ARGV;
            die "install.sh: Rename destination already exists: $to\n" if -e $to || -l $to;
            rename($from, $to) or die "install.sh: Cannot rename $from to $to: $!\n";
        ' -- "$from" "$to"
    fi
}

install_target() (
    local destination=$1 parent=${1%/*} stage staged action backup_path backup=
    parent=${parent:-/}
    mkdir -p "$parent"

    # An atomic directory creation serializes installs to this target.
    stage="${parent%/}/.agent-teams.install"
    mkdir "$stage" || fail "Cannot stage '$destination' in '$stage'. Check for another install or a leftover staging directory."
    staged="$stage/agent-teams"

    cleanup() {
        local status=$?
        if [[ -n $backup ]] && path_exists "$backup" && ! path_exists "$destination"; then
            if ! move_entry "$backup" "$destination"; then
                printf 'Restore the original target from %s\n' "$backup" >&2
            fi
        fi
        rm -rf "$stage"
        return "$status"
    }
    trap cleanup EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM

    action=$(get_action "$destination")
    case $action in
        linked)
            printf "Already linked '%s' -> '%s'.\n" "$destination" "$source_path"
            return
            ;;
        conflict|file-conflict)
            fail "$(conflict_message "$action" "$destination")"
            ;;
    esac

    if [[ $mode == link ]]; then
        ln -s "$source_path" "$staged"
    else
        cp -RP "$source_path" "$staged"
        [[ -f $staged/SKILL.md ]] || fail "Staged copy of '$source_path' must contain a usable SKILL.md."
    fi

    if [[ $action == replace ]]; then
        backup_path=$(get_backup_path "$destination")
        move_entry "$destination" "$backup_path"
        backup=$backup_path
        printf "Moved '%s' to '%s'.\n" "$destination" "$backup"
    fi
    move_entry "$staged" "$destination"
    if [[ $mode == link ]]; then
        printf "Linked '%s' -> '%s'.\n" "$destination" "$source_path"
    else
        printf "Copied '%s' to '%s'.\n" "$source_path" "$destination"
    fi
)

script_directory=$(physical_directory "$(dirname -- "${BASH_SOURCE[0]}")")
source_path="$script_directory/../skills/agent-teams"
target_list=
requested_paths=()
mode=link
force=0
dry_run=0

while (( $# > 0 )); do
    case $1 in
        --source|--targets|--dest|--mode)
            (( $# >= 2 )) && [[ -n $2 && $2 != --* ]] || fail "Missing value for $1."
            case $1 in
                --source) source_path=$2 ;;
                --targets) target_list=$2 ;;
                --dest) requested_paths+=("$2") ;;
                --mode) mode=$2 ;;
            esac
            shift 2
            ;;
        --force) force=1; shift ;;
        --dry-run) dry_run=1; shift ;;
        --help|-h) usage; exit 0 ;;
        *) fail "Unknown argument '$1'. See --help." ;;
    esac
done

[[ $mode == link || $mode == copy ]] || fail "Unknown mode '$mode'. Choose link or copy."
if [[ -z $target_list && -z ${requested_paths[0]:-} ]]; then
    target_list=gemini,claude,codex,agents
fi
[[ $target_list != ,* && $target_list != *, && $target_list != *,,* ]] ||
    fail 'Provide a comma-separated list of targets.'

[[ -d $source_path && -f $source_path/SKILL.md ]] || fail "Source '$source_path' must be a directory containing SKILL.md."
source_path=$(physical_directory "$source_path")

if [[ -n $target_list ]]; then
    [[ ${HOME:-} == /* && -d $HOME ]] || fail 'HOME must be an accessible absolute directory.'
    install_home=$(physical_directory "$HOME")
    IFS=, read -r -a targets <<< "$target_list"
    for target in "${targets[@]}"; do
        case $target in
            gemini) root=.gemini/config/skills ;;
            claude) root=.claude/skills ;;
            codex) root=.codex/skills ;;
            agents) root=.agents/skills ;;
            t3-antigravity)
                provider_root="${install_home%/}/.t3/userdata/providers/antigravity"
                found_config=0
                for config in "$provider_root"/*/config; do
                    [[ -d $config ]] || continue
                    requested_paths+=("$config/skills/agent-teams")
                    found_config=1
                done
                (( found_config )) || fail "No T3 Code Antigravity configs found under '$provider_root'."
                continue
                ;;
            *) fail "Unknown target '$target'. Choose gemini, claude, codex, agents, or t3-antigravity." ;;
        esac
        requested_paths+=("${install_home%/}/$root/agent-teams")
    done
fi

destinations=()
actions=()
for requested_path in "${requested_paths[@]}"; do
    if [[ $requested_path != /* ]]; then
        requested_path="$(pwd -P)/$requested_path"
    fi
    while [[ $requested_path == */ && $requested_path != / ]]; do
        requested_path=${requested_path%/}
    done
    case ${requested_path##*/} in
        .|..) requested_path=$(resolve_parent "$requested_path") ;;
    esac
    [[ $requested_path != / ]] || fail 'Cannot use a filesystem root as an install target.'
    parent=${requested_path%/*}
    parent=$(resolve_parent "${parent:-/}")
    destination="${parent%/}/${requested_path##*/}"
    for other_destination in "${destinations[@]:-}"; do
        [[ -n $other_destination ]] || continue
        if same_path "$destination" "$other_destination"; then
            continue 2
        fi
        if contains_path "$destination" "$other_destination" || contains_path "$other_destination" "$destination"; then
            fail "Install targets '$other_destination' and '$destination' overlap. Select them separately."
        fi
    done
    if contains_path "$source_path" "$destination" || contains_path "$destination" "$source_path"; then
        fail "Source '$source_path' overlaps install target '$destination'. Use a separate source directory."
    fi
    destinations+=("$destination")
    actions+=("$(get_action "$destination")")
done

has_conflict=0
for index in "${!destinations[@]}"; do
    destination=${destinations[index]}
    action=${actions[index]}
    case $action in
        conflict|file-conflict)
            message=$(conflict_message "$action" "$destination")
            if (( dry_run )); then
                printf 'DRY RUN  Blocked. %s\n' "$message"
            else
                printf 'install.sh: %s\n' "$message" >&2
            fi
            has_conflict=1
            ;;
    esac
done
(( ! has_conflict )) || fail 'Resolve the install target conflicts or select a different set of targets.'

if (( ! dry_run )); then
    mv_supports_no_target=0
    if mv -T --help >/dev/null 2>&1; then
        mv_supports_no_target=1
    elif ! command -v perl >/dev/null 2>&1; then
        fail 'Perl or mv with -T support is required for exact-path renames.'
    fi
fi

for index in "${!destinations[@]}"; do
    destination=${destinations[index]}
    action=${actions[index]}
    if [[ $action == linked ]]; then
        printf "Already linked '%s' -> '%s'.\n" "$destination" "$source_path"
    elif (( dry_run )); then
        parent=${destination%/*}
        parent=${parent:-/}
        if [[ ! -d $parent ]]; then
            printf "DRY RUN  Create parent '%s'.\n" "$parent"
        fi
        if [[ $action == replace ]]; then
            printf "DRY RUN  Move '%s' to '%s'.\n" "$destination" "$(get_backup_path "$destination")"
        fi
        if [[ $mode == link ]]; then
            printf "DRY RUN  Create symlink '%s' -> '%s'.\n" "$destination" "$source_path"
        else
            printf "DRY RUN  Copy '%s' to '%s'.\n" "$source_path" "$destination"
        fi
    else
        install_target "$destination"
    fi
done
