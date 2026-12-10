#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<'USAGE'
Usage: bash ensure-codegraph.sh [--repo PATH | PATH] [--sync] [--dry-run]
Idempotently prepares the CodeGraph index via local Git info/exclude without dirtying git status.
USAGE
}

repo_path=.
repo_set=0
do_sync=0
dry_run=0

while (( $# > 0 )); do
    case $1 in
        --repo)
            (( $# >= 2 )) && [[ -n $2 && $2 != --* ]] || { printf 'ensure-codegraph.sh: Missing value for --repo.\n' >&2; exit 2; }
            repo_path=$2
            repo_set=1
            shift 2
            ;;
        --sync) do_sync=1; shift ;;
        --dry-run) dry_run=1; shift ;;
        --help|-h) usage; exit 0 ;;
        --*) printf "ensure-codegraph.sh: Unknown argument '%s'.\n" "$1" >&2; exit 2 ;;
        *)
            if (( repo_set )); then
                printf "ensure-codegraph.sh: Unexpected extra argument '%s'.\n" "$1" >&2
                exit 2
            fi
            repo_path=$1
            repo_set=1
            shift
            ;;
    esac
done

sanitize_line() {
    printf '%s' "$1" | tr '\r\n' '  '
}

has_ancestor_git() {
    local dir=$1 parent
    while :; do
        if [[ -e "$dir/.git" || -L "$dir/.git" ]]; then
            return 0
        fi
        parent=${dir%/*}
        [[ -n $parent && $parent != "$dir" ]] || {
            [[ $dir != / && ( -e /.git || -L /.git ) ]] && return 0
            return 1
        }
        dir=$parent
    done
}

is_wsl() {
    [[ $(uname -s 2>/dev/null || true) == Linux ]] || return 1
    [[ -n ${WSL_DISTRO_NAME:-} || -n ${WSL_INTEROP:-} ]] && return 0
    [[ -r /proc/version ]] && grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null
}

is_wsl_windows_drive() {
    is_wsl || return 1
    [[ $1 =~ ^/[mM][nN][tT]/[a-zA-Z](/|$) ]]
}

resolve_codegraph_dir_name() {
    local project_root=$1 raw trimmed
    raw=${CODEGRAPH_DIR:-}
    trimmed=${raw#"${raw%%[![:space:]]*}"}
    trimmed=${trimmed%"${trimmed##*[![:space:]]}"}
    if [[ -n $trimmed ]]; then
        if [[ $trimmed != . && $trimmed != *..* && $trimmed != */* && $trimmed != *\\* ]]; then
            printf '%s\n' "$trimmed"
        else
            printf '.codegraph\n'
        fi
        return 0
    fi
    if is_wsl_windows_drive "$project_root"; then
        if [[ -d "$project_root/.codegraph-wsl" ]]; then
            printf '.codegraph-wsl\n'
            return 0
        fi
        if [[ -e "$project_root/.codegraph/codegraph.db" ]]; then
            printf '.codegraph\n'
            return 0
        fi
        printf '.codegraph-wsl\n'
        return 0
    fi
    printf '.codegraph\n'
}

format_gitignore_root_pattern() {
    local name=$1 escaped
    escaped=$(printf '%s' "$name" | sed 's/[\\*?\[\]#!]/\\&/g')
    printf '/%s/' "$escaped"
}

is_index_initialized() {
    [[ -f "$1/$2/codegraph.db" && -s "$1/$2/codegraph.db" ]]
}

is_git_ignored() {
    git -C "$1" check-ignore -q --no-index -- "$2/probe" 2>/dev/null &&
        git -C "$1" check-ignore -q --no-index -- "$2/.gitignore" 2>/dev/null
}

is_index_tracked_in_git() {
    local tracked
    tracked=$(git -C "$1" -c core.quotepath=false ls-files -- "$2" 2>/dev/null || true)
    [[ -n $tracked ]]
}

ensure_exclude() {
    local target=$1 project_root=$2 data_dir=$3 parent pattern
    if [[ -L $target ]]; then
        return 1
    fi
    if is_git_ignored "$project_root" "$data_dir"; then
        printf 'existing\n'
        return 0
    fi
    parent=${target%/*}
    if [[ -n $parent && ! -d $parent ]]; then
        mkdir -p "$parent" || return 1
    fi
    if [[ -f $target && -s $target ]]; then
        if [[ $(tail -c 1 "$target" | wc -l) -eq 0 ]]; then
            printf '\n' >> "$target" || return 1
        fi
    fi
    pattern=$(format_gitignore_root_pattern "$data_dir")
    printf '%s\n' "$pattern" >> "$target" || return 1
    if ! is_git_ignored "$project_root" "$data_dir"; then
        return 1
    fi
    printf 'added\n'
}

[[ -d $repo_path ]] || { printf "ensure-codegraph.sh: RepoPath '%s' must be an existing directory.\n" "$repo_path" >&2; exit 2; }
root=$(CDPATH= cd -P -- "$repo_path" && pwd -P)
safe_root=$(sanitize_line "$root")
exclude_path=
ancestor_git=0
if has_ancestor_git "$root"; then
    ancestor_git=1
fi

if command -v git >/dev/null 2>&1; then
    inside=$(git -C "$root" -c core.quotepath=false rev-parse --is-inside-work-tree 2>/dev/null || true)
    inside=${inside%$'\r'}
    if [[ $inside == true ]]; then
        git_top=$(git -C "$root" -c core.quotepath=false rev-parse --show-toplevel 2>/dev/null || true)
        git_top=${git_top%$'\r'}
        if [[ -n $git_top ]] && command -v cygpath >/dev/null 2>&1 && [[ $git_top =~ ^[A-Za-z]:[/\\] ]]; then
            git_top=$(cygpath -u -- "$git_top" 2>/dev/null || printf '%s' "$git_top")
        fi
        if [[ -n $git_top && -d $git_top ]]; then
            root=$(CDPATH= cd -P -- "$git_top" && pwd -P)
            safe_root=$(sanitize_line "$root")
        fi
        raw_exclude=$(git -C "$root" -c core.quotepath=false rev-parse --git-path info/exclude 2>/dev/null || true)
        raw_exclude=${raw_exclude%$'\r'}
        if [[ -z $raw_exclude ]]; then
            printf 'CODEGRAPH=unavailable reason=git_exclude_unresolved root=%s\n' "$safe_root"
            exit 0
        fi
        if command -v cygpath >/dev/null 2>&1 && [[ $raw_exclude =~ ^[A-Za-z]:[/\\] ]]; then
            raw_exclude=$(cygpath -u -- "$raw_exclude" 2>/dev/null || printf '%s' "$raw_exclude")
        fi
        if [[ $raw_exclude == /* || $raw_exclude =~ ^[A-Za-z]:[/\\] ]]; then
            exclude_path=$raw_exclude
        else
            exclude_path="$root/$raw_exclude"
        fi
    elif (( ancestor_git )); then
        printf 'CODEGRAPH=unavailable reason=git_exclude_unresolved root=%s\n' "$safe_root"
        exit 0
    fi
elif (( ancestor_git )); then
    printf 'CODEGRAPH=unavailable reason=git_not_found root=%s\n' "$safe_root"
    exit 0
fi

codegraph_path=$(type -P codegraph 2>/dev/null || true)
if [[ -z $codegraph_path ]]; then
    printf 'CODEGRAPH=unavailable reason=cli_not_found root=%s\n' "$safe_root"
    exit 0
fi

data_dir=$(resolve_codegraph_dir_name "$root")
has_index=0
if is_index_initialized "$root" "$data_dir"; then
    has_index=1
fi

if [[ -n $exclude_path ]] && is_index_tracked_in_git "$root" "$data_dir"; then
    printf 'CODEGRAPH=unavailable reason=index_tracked_in_git dir=%s root=%s\n' "$data_dir" "$safe_root"
    exit 0
fi

if (( dry_run )); then
    planned_exclude=skipped
    [[ -n $exclude_path ]] && planned_exclude="ensure:$(sanitize_line "$exclude_path")"
    if (( ! has_index )); then
        planned_action=init
    elif (( do_sync )); then
        planned_action=sync
    else
        planned_action=existing
    fi
    printf 'CODEGRAPH=dry-run action=%s dir=%s root=%s exclude=%s\n' "$planned_action" "$data_dir" "$safe_root" "$planned_exclude"
    exit 0
fi

exclude_state=skipped
if [[ -n $exclude_path ]]; then
    set +e
    exclude_state=$(ensure_exclude "$exclude_path" "$root" "$data_dir")
    exclude_rc=$?
    set -e
    if (( exclude_rc != 0 )); then
        printf 'CODEGRAPH=unavailable reason=exclude_write_failed root=%s\n' "$safe_root"
        exit 0
    fi
fi

action=existing
if (( ! has_index )); then
    set +e
    out=$(cd "$root" && env -u CODEGRAPH_NO_WATCH CODEGRAPH_FORCE_WATCH=1 "$codegraph_path" init --yes --local-only 2>&1)
    rc=$?
    if (( rc != 0 )) && printf '%s\n' "$out" | grep -qE "unknown option[[:space:]]+'?--local-only'?([[:space:]]|$)"; then
        out=$(cd "$root" && env -u CODEGRAPH_NO_WATCH CODEGRAPH_FORCE_WATCH=1 "$codegraph_path" init --yes 2>&1)
        rc=$?
    fi
    set -e
    if (( rc != 0 )) || ! is_index_initialized "$root" "$data_dir"; then
        printf 'CODEGRAPH=unavailable reason=init_failed exit=%d dir=%s root=%s exclude=%s\n' "$rc" "$data_dir" "$safe_root" "$exclude_state"
        exit 0
    fi
    action=init
elif (( do_sync )); then
    set +e
    out=$(cd "$root" && "$codegraph_path" sync --quiet 2>&1)
    rc=$?
    if (( rc != 0 )) && printf '%s\n' "$out" | grep -qE "unknown option[[:space:]]+'?--quiet'?([[:space:]]|$)"; then
        out=$(cd "$root" && "$codegraph_path" sync 2>&1)
        rc=$?
    fi
    set -e
    if (( rc != 0 )); then
        printf 'CODEGRAPH=unavailable reason=sync_failed exit=%d dir=%s root=%s exclude=%s\n' "$rc" "$data_dir" "$safe_root" "$exclude_state"
        exit 0
    fi
    action=sync
fi

set +e
status_out=$(cd "$root" && "$codegraph_path" status 2>/dev/null)
status_rc=$?
set -e
if (( status_rc != 0 )); then
    printf 'CODEGRAPH=unavailable reason=status_failed exit=%d action=%s dir=%s root=%s exclude=%s\n' "$status_rc" "$action" "$data_dir" "$safe_root" "$exclude_state"
    exit 0
fi

esc=$(printf '\033')
nbsp=$(printf '\302\240')
nnbsp=$(printf '\342\200\257')
status_text=$(printf '%s\n' "$status_out" | tr -d '\r' | sed -E "s|${esc}\\[[0-9:;<=>?]*[ -/]*[@-~]||g")

status_project=$(printf '%s\n' "$status_text" | sed -nE 's/^[[:space:]]*Project:[[:space:]]*(.+)[[:space:]]*$/\1/p')
status_project=${status_project%%$'\n'*}
if [[ -n $status_project ]]; then
    if command -v cygpath >/dev/null 2>&1 && [[ $status_project =~ ^[A-Za-z]:[/\\] ]]; then
        status_project=$(cygpath -u -- "$status_project" 2>/dev/null || printf '%s' "$status_project")
    fi
    if [[ -d $status_project ]]; then
        status_project=$(CDPATH= cd -P -- "$status_project" && pwd -P)
    fi
    if [[ "${status_project%/}" != "${root%/}" ]]; then
        printf 'CODEGRAPH=unavailable reason=status_project_mismatch action=%s dir=%s root=%s exclude=%s\n' "$action" "$data_dir" "$safe_root" "$exclude_state"
        exit 0
    fi
fi

indexed_files=$(printf '%s\n' "$status_text" | sed -E "s|${nbsp}| |g; s|${nnbsp}| |g" | sed -nE 's/^[[:space:]]*Files:[[:space:]]+([0-9]{1,3}(,[0-9]{3})+|[0-9]{1,3}(\.[0-9]{3})+|[0-9]{1,3}( [0-9]{3})+|[0-9]{1,3}(_[0-9]{3})+|[0-9]+)[[:space:]]*$/\1/p')
indexed_files=${indexed_files%%$'\n'*}
if [[ -z $indexed_files ]]; then
    printf 'CODEGRAPH=unavailable reason=status_unverified action=%s dir=%s root=%s exclude=%s\n' "$action" "$data_dir" "$safe_root" "$exclude_state"
    exit 0
fi
indexed_files=$(printf '%s' "$indexed_files" | tr -cd '0-9')
if [[ $indexed_files =~ ^0+$ ]]; then
    printf 'CODEGRAPH=unavailable reason=no_indexed_files action=%s dir=%s root=%s exclude=%s\n' "$action" "$data_dir" "$safe_root" "$exclude_state"
    exit 0
fi

printf 'CODEGRAPH=ready action=%s dir=%s root=%s exclude=%s\n' "$action" "$data_dir" "$safe_root" "$exclude_state"
exit 0
