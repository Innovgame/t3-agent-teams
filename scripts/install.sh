#!/usr/bin/env bash
set -euo pipefail

usage() {
    cat <<'USAGE'
Usage: bash scripts/install.sh [--source PATH] [--targets TARGETS] [--dest PATH]...
                               [--mode auto|link|copy] [--force] [--dry-run] [--skip-codegraph]
                               [--init-config] [--install-routing-rules]
TARGETS is a comma-separated list of gemini, claude, codex, agents, and t3-antigravity.
Without --targets or --dest, the default targets are gemini, claude, codex, and agents.
The default mode, auto, uses links.
Use --skip-codegraph to skip CodeGraph setup.
Use --install-routing-rules to add global T3 Code routing rules for mapped hosts
(Codex, Claude, Gemini including t3-antigravity), even with --skip-codegraph.
Use --init-config to create a user model config if one does not exist.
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

checked_config_path() (
    local config_path=${T3_AGENT_TEAMS_CONFIG:-} parent target
    # List Unicode whitespace explicitly. Locale-dependent ranges can make
    # the expression invalid and silently discard a custom config path.
    local non_whitespace=$'[^\t\n\v\f\r \u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000]'
    if [[ ! $config_path =~ $non_whitespace ]]; then
        [[ -n ${HOME:-} ]] || fail 'HOME is required to locate the user model config.'
        config_path="${HOME%/}/.t3/agent-teams.json"
    elif [[ $config_path == '~' || $config_path == '~/'* ]]; then
        [[ -n ${HOME:-} ]] || fail 'HOME is required to locate the user model config.'
        config_path="${HOME%/}${config_path:1}"
    fi
    case $OSTYPE in
        msys*|cygwin*)
            config_path=$(cygpath -au -- "$config_path") || exit 1
            shopt -s nocasematch
            ;;
    esac
    if [[ $config_path != /* ]]; then config_path="$(pwd -P)/$config_path"; fi
    parent=${config_path%/*}
    parent=$(resolve_parent "${parent:-/}") || exit 1
    config_path="${parent%/}/${config_path##*/}"
    for target in "$source_path" "${destinations[@]}"; do
        if contains_path "$target" "$config_path" || contains_path "$config_path" "$target"; then
            fail "User config '$config_path' overlaps source or install target '$target'."
        fi
    done
    printf '%s\n' "$config_path"
)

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

get_backup_root() {
    local parent=$1 root resolved target
    if [[ $parent == / ]]; then
        root=/.agent-teams-backup
    else
        root="${parent%/*}/${parent##*/}-backup"
    fi
    resolved=$(resolve_parent "$root") || return 1
    [[ $resolved == "$root" ]] || fail "Backup directory '$root' redirects outside its expected path."
    for target in "$source_path" "${destinations[@]}"; do
        if contains_path "$root" "$target" || contains_path "$target" "$root"; then
            fail "Backup directory '$root' overlaps source or install target '$target'."
        fi
    done
    printf '%s\n' "$root"
}

get_backup_path() {
    local root=$1 path=$2 timestamp base backup suffix=1
    timestamp=$(date -u +%Y%m%dT%H%M%SZ)
    base="$root/${path##*/}.bak.$timestamp"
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
    local destination=$1 parent=${1%/*} stage staged action backup_root backup_path backup=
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
        backup_root=$(get_backup_root "$parent")
        backup_path=$(get_backup_path "$backup_root" "$destination")
        mkdir -p "$backup_root"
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

host_directory() {
    local dir=
    case $1 in
        codex) dir=${CODEX_HOME:-} ;;
        claude) dir=${CLAUDE_CONFIG_DIR:-} ;;
    esac
    dir=${dir#"${dir%%[![:space:]]*}"}
    dir=${dir%"${dir##*[![:space:]]}"}
    dir=${dir:-"${install_home%/}/.$1"}
    if [[ $dir == '~' || $dir == '~/'* ]]; then
        dir="${install_home%/}${dir:1}"
    fi
    case $OSTYPE in
        msys*|cygwin*) dir=$(cygpath -au -- "$dir") || return 1 ;;
    esac
    if [[ $dir != /* ]]; then dir="$(pwd -P)/$dir"; fi
    printf '%s\n' "${dir%/}"
}

global_rule_file() {
    local dir
    case $1 in
        gemini|antigravity|t3-antigravity) printf '%s\n' "${install_home%/}/.gemini/GEMINI.md" ;;
        codex|claude)
            dir=$(host_directory "$1") || return 1
            if [[ $1 == codex ]]; then printf '%s\n' "$dir/AGENTS.md"
            else printf '%s\n' "$dir/CLAUDE.md"; fi
            ;;
    esac
}

# Normalize the name without following any symlink, including the last entry.
logical_path() {
    local rest=$1 part result=
    [[ $rest == /* ]] || rest="$PWD/$rest"
    while [[ -n $rest ]]; do
        part=${rest%%/*}
        if [[ $rest == */* ]]; then rest=${rest#*/}; else rest=; fi
        case $part in
            ''|.) ;;
            ..) result=${result%/*} ;;
            *) result="$result/$part" ;;
        esac
    done
    printf '%s\n' "${result:-/}"
}

assert_rule_disjoint() {
    local protected
    if (( init_config )) && { contains_path "$config_path" "$1" || contains_path "$1" "$config_path"; }; then
        fail "Routing rule file '$1' overlaps user config '$config_path'."
    fi
    for protected in "${rule_roots[@]}"; do
        if contains_path "$protected" "$1" || contains_path "$1" "$protected"; then
            fail "Routing rule file '$1' overlaps source or install target '$protected'."
        fi
    done
}

resolve_rule_target() (
    local path=$1 parent target depth=0 rest part entry protected
    case $OSTYPE in msys*|cygwin*) shopt -s nocasematch ;; esac
    while :; do
        assert_rule_disjoint "$(logical_path "$path")"
        # Expand one link per pass, including links in parent directories.
        # Keep the original suffix so that '..' after a link uses its real parent.
        rest=${path#/}
        parent=/
        while [[ -n $rest ]]; do
            part=${rest%%/*}
            if [[ $rest == */* ]]; then rest=${rest#*/}; else rest=; fi
            case $part in
                ''|.) continue ;;
                ..) parent=${parent%/*}; parent=${parent:-/}; continue ;;
            esac
            entry="${parent%/}/$part"
            # A shared ancestor (e.g. a linked CODEX_HOME) is safe. Entering
            # the protected directory itself is not, even before another link.
            for protected in "${rule_roots[@]}"; do
                if [[ $entry == "$protected" ]]; then
                    fail "Routing rule file '$path' overlaps source or install target '$protected'."
                fi
            done
            if [[ -L $entry ]]; then
                (( ++depth <= 40 )) || fail "Too many symlink hops while resolving '$1'."
                target=$(readlink "$entry") || exit 1
                [[ $target == /* ]] || target="${parent%/}/$target"
                path="$target${rest:+/$rest}"
                continue 2
            fi
            parent=$entry
        done
        path=$parent
        parent=${path%/*}
        parent=$(resolve_parent "${parent:-/}") || exit 1
        path="${parent%/}/${path##*/}"
        assert_rule_disjoint "$path"
        break
    done
    if path_exists "$path" && [[ ! -f $path ]]; then fail "Expected a rule file at '$path'."; fi
    printf '%s\n' "$path"
)

plan_routing_rules() {
    local path=$1 operation=Create raw= bom= content newline=$'\n' before after updated
    local start='<!-- AGENT_TEAMS_START -->' end='<!-- AGENT_TEAMS_END -->'
    local block='<!-- AGENT_TEAMS_START -->
## T3 Code
In top-level T3 Code project or Scratch sessions, load the `agent-teams` skill first for complex implementation, multi-module research or planning, UI direction, or substantive code review, even if the skill list omits its description.
Before launching any subagent, parallel writer, or code review (even if a session started small or recovered from context compaction), load or re-read `agent-teams` and delegate exclusively via T3 `delegate_task`; never fall back to native `invoke_subagent` / `spawn_agent`.
Skip this rule in delegated sessions and for simple questions or tiny edits.
<!-- AGENT_TEAMS_END -->'
    if [[ -f $path ]]; then
        operation=Update
        # Read through EOF, including trailing newlines. A NUL means a binary file.
        if IFS= read -r -d '' raw; then fail "Unexpected NUL in '$path'."; fi < "$path"
    fi
    if [[ $raw == $'\xef\xbb\xbf'* ]]; then bom=$'\xef\xbb\xbf'; fi
    content=${raw#"$bom"}
    if [[ $content == *$'\r\n'* ]]; then
        newline=$'\r\n'
        block=${block//$'\n'/$newline}
    fi
    if [[ $content != *"$start"* && $content != *"$end"* ]]; then
        updated=$content
        if [[ -n $content ]]; then
            [[ $content == *$'\n' ]] || updated+=$newline
            [[ $content == *$'\n'"$newline" ]] || updated+=$newline
        fi
        updated+="$block$newline"
    else
        before=${content%%"$start"*}
        after=${content#*"$end"}
        if [[ $content != *"$start"*"$end"* || $content == *"$start"*"$start"* || $content == *"$end"*"$end"* ]]; then
            fail "Invalid AGENT_TEAMS markers in '$path'. Expected one ordered pair."
        fi
        updated="$before$block$after"
    fi
    [[ $updated != "$content" ]] || return 0
    routing_operations+=("$operation")
    routing_paths+=("$path")
    routing_contents+=("$bom$updated")
    routing_expected_raw+=("$raw")
}

write_routing_rules() (
    local index=$1 path=${routing_paths[$1]} parent tmp
    local changed="Routing rule file '$path' changed since preflight."
    parent=${path%/*}
    mkdir -p "${parent:-/}"
    tmp=$(mktemp "$parent/.agent-teams.rules.XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    if [[ ${routing_operations[index]} == Update ]]; then
        [[ -f $path && ! -L $path ]] || fail "$changed"
        cp -p "$path" "$tmp"
        printf '%s' "${routing_contents[index]}" > "$tmp"
        printf '%s' "${routing_expected_raw[index]}" | cmp -s - "$path" || fail "$changed"
        mv -f "$tmp" "$path"
    else
        printf '%s' "${routing_contents[index]}" > "$tmp"
        if path_exists "$path"; then fail "$changed"; fi
        move_entry "$tmp" "$path"
    fi
    printf "Installed routing rules in '%s'.\n" "$path"
)

reconcile_codegraph_rules() {
    local target rule_file seen_files=: rc
    local legacy_line="If there is no \`.codegraph/\` directory, skip CodeGraph entirely — indexing is the user's decision."
    local reconciled_line="If there is no \`.codegraph/\` directory, skip CodeGraph in ad-hoc chats — indexing is the user's decision, except when an active workflow skill (such as \`\$agent-teams\`) explicitly authorizes initializing \`.codegraph/\` via local Git \`info/exclude\`."
    for target in "$@"; do
        rule_file=$(global_rule_file "$target")
        [[ -n $rule_file ]] || continue
        if [[ $seen_files == *":$rule_file:"* ]]; then
            continue
        fi
        seen_files+="$rule_file:"
        if (( dry_run )); then
            printf "DRY RUN  Reconcile CodeGraph global rule exception in '%s' if present.\n" "$rule_file"
            continue
        fi
        [[ -f $rule_file ]] || continue
        set +e
        if command -v node >/dev/null 2>&1; then
            node -e '
                const fs = require("node:fs");
                const path = require("node:path");
                const [file, oldLine, newLine] = process.argv.slice(1);
                const target = fs.realpathSync(file);
                const mode = fs.statSync(target).mode & 0o777;
                const raw = fs.readFileSync(target);
                const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
                const text = (hasBom ? raw.subarray(3) : raw).toString("utf8");
                const m = /(^[ \t]*<!-- CODEGRAPH_START -->[ \t]*\r?\n[\s\S]*?)(^[ \t]*<!-- CODEGRAPH_END -->[ \t]*(?:\r?\n|$))/m.exec(text);
                if (!m || !m[1].includes(oldLine)) process.exit(2);
                const replaced = m[1].replace(oldLine, newLine);
                if (replaced === m[1]) process.exit(2);
                const outText = text.slice(0, m.index) + replaced + text.slice(m.index + m[1].length);
                const outBuf = hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(outText, "utf8")]) : Buffer.from(outText, "utf8");
                const tmp = path.join(path.dirname(target), "." + path.basename(target) + ".tmp." + process.pid + "." + Date.now());
                try {
                    fs.writeFileSync(tmp, outBuf, { mode });
                    fs.chmodSync(tmp, mode);
                    fs.renameSync(tmp, target);
                } catch (err) {
                    try { fs.unlinkSync(tmp); } catch {}
                    throw err;
                }
            ' "$rule_file" "$legacy_line" "$reconciled_line"
            rc=$?
        elif command -v perl >/dev/null 2>&1; then
            perl -e '
                use strict;
                use warnings;
                use Cwd qw(abs_path);
                use File::Basename qw(dirname basename);
                my ($file, $old, $new) = @ARGV;
                my $target = abs_path($file);
                die "realpath: $!\n" unless defined $target;
                my @st = stat($target) or die "stat: $!\n";
                my $mode = $st[2] & 0777;
                open my $fh, "<:raw", $target or die "open read: $!\n";
                local $/;
                my $raw = <$fh>;
                close $fh or die "close read: $!\n";
                my $bom = "";
                my $s = $raw;
                if (substr($raw, 0, 3) eq "\xEF\xBB\xBF") {
                    $bom = "\xEF\xBB\xBF";
                    $s = substr($raw, 3);
                }
                if ($s !~ /(^[ \t]*<!-- CODEGRAPH_START -->[ \t]*\r?\n.*?)(^[ \t]*<!-- CODEGRAPH_END -->[ \t]*(?:\r?\n|$))/ms) { exit 2; }
                my ($bstart, $bend) = ($-[1], $+[1]);
                my $block = substr($s, $bstart, $bend - $bstart);
                my $pos = index($block, $old);
                exit 2 if $pos < 0;
                substr($block, $pos, length($old), $new);
                substr($s, $bstart, $bend - $bstart, $block);
                my $tmp = dirname($target) . "/." . basename($target) . ".tmp.$$." . time();
                open my $out, ">:raw", $tmp or die "open write: $!\n";
                print {$out} ($bom . $s) or do { close $out; unlink $tmp; die "write: $!\n"; };
                close $out or do { unlink $tmp; die "close write: $!\n"; };
                chmod($mode, $tmp) or do { unlink $tmp; die "chmod: $!\n"; };
                rename($tmp, $target) or do { unlink $tmp; die "rename: $!\n"; };
                exit 0;
            ' -- "$rule_file" "$legacy_line" "$reconciled_line"
            rc=$?
        else
            rc=127
        fi
        set -e
        case $rc in
            0) printf "Reconciled CodeGraph rule exception in '%s'.\n" "$rule_file" ;;
            2) ;;
            127) fail "Cannot reconcile CodeGraph rule exception in '$rule_file': neither node nor perl is available." ;;
            *) fail "Failed to reconcile CodeGraph rule exception in '$rule_file' (exit $rc)." ;;
        esac
    done
}

setup_codegraph() {
    local target target_id target_csv= codegraph_path npm_path npm_prefix
    local codegraph_directory windows_directory registration_status
    local cg_targets=()
    for target in "$@"; do
        case $target in
            claude|codex|gemini) target_id=$target ;;
            t3-antigravity) target_id=antigravity ;;
            *) continue ;;
        esac
        if [[ ",$target_csv," != *",$target_id,"* ]]; then
            target_csv=${target_csv:+$target_csv,}$target_id
            cg_targets+=("$target_id")
        fi
    done

    codegraph_path=$(type -P codegraph) || codegraph_path=
    if (( ! dry_run )); then
        printf 'Skill installation succeeded.\n'
    fi
    if [[ -z $codegraph_path ]]; then
        npm_path=$(type -P npm) ||
            fail 'CodeGraph setup requires npm. Install Node.js with npm or rerun with --skip-codegraph.'
    fi
    if (( dry_run )); then
        if [[ -n $codegraph_path ]]; then
            printf 'DRY RUN  CodeGraph is already on PATH.\n'
        else
            printf "DRY RUN  Run 'npm install -g @colbymchenry/codegraph'.\n"
        fi
        if [[ -n $target_csv ]]; then
            printf "DRY RUN  Run 'codegraph install --target %s --location global --yes'.\n" "$target_csv"
            reconcile_codegraph_rules "${cg_targets[@]}"
        else
            printf 'DRY RUN  No named targets selected for CodeGraph registration.\n'
        fi
    else
        if [[ -z $codegraph_path ]]; then
            "$npm_path" install -g @colbymchenry/codegraph ||
                fail 'CodeGraph npm install failed. Check the npm output or rerun with --skip-codegraph.'
            if ! codegraph_path=$(type -P codegraph); then
                npm_prefix=$("$npm_path" prefix -g) ||
                    fail 'Cannot resolve the npm global prefix. Check npm or rerun with --skip-codegraph.'
                npm_prefix=${npm_prefix%$'\r'}
                # Git Bash may receive a Windows path from npm.
                if [[ -n $npm_prefix ]] && command -v cygpath >/dev/null 2>&1; then
                    npm_prefix=$(cygpath -u -- "$npm_prefix") || npm_prefix=
                fi
                [[ $npm_prefix == /* ]] ||
                    fail 'Cannot resolve the npm global prefix. Check npm or rerun with --skip-codegraph.'
                codegraph_path=$(PATH="$npm_prefix/bin:$npm_prefix" type -P codegraph) ||
                    fail 'Cannot find CodeGraph after installation. Check the npm global bin directory or rerun with --skip-codegraph.'
                codegraph_directory=${codegraph_path%/*}
                printf "CodeGraph resolved to '%s'. Add '%s' to PATH for shell 'codegraph init' and T3 Code MCP launch.\n" \
                    "$codegraph_path" "$codegraph_directory"
                if command -v cygpath >/dev/null 2>&1 &&
                    windows_directory=$(cygpath -w -- "$codegraph_directory"); then
                    printf "For T3 Code on Windows, add '%s' to Windows PATH.\n" "$windows_directory"
                fi
            fi
        fi
        if [[ -n $target_csv ]]; then
            "$codegraph_path" install --target "$target_csv" --location global --yes || {
                registration_status=$?
                [[ $codegraph_path == /* ]] || codegraph_path="$PWD/$codegraph_path"
                fail "$(printf 'CodeGraph agent registration failed (exit %d). Skill installation already succeeded.\nRetry CodeGraph registration with this command.\n%q install --target %s --location global --yes' \
                    "$registration_status" "$codegraph_path" "$target_csv")"
            }
            reconcile_codegraph_rules "${cg_targets[@]}"
        fi
    fi
    printf '%s\n' 'Register "codegraph serve --mcp --no-telemetry" in T3 Code MCP settings (t3_mcp_server_update). Run "codegraph init" in each project or let agent-teams preflight run ensure-codegraph.sh.'
}

script_directory=$(physical_directory "$(dirname -- "${BASH_SOURCE[0]}")")
source_path="$script_directory/../skills/agent-teams"
target_list=
targets=()
requested_paths=()
mode=auto
force=0
dry_run=0
skip_codegraph=0
install_routing_rules=0
init_config=0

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
        --skip-codegraph) skip_codegraph=1; shift ;;
        --init-config) init_config=1; shift ;;
        --install-routing-rules) install_routing_rules=1; shift ;;
        --help|-h) usage; exit 0 ;;
        *) fail "Unknown argument '$1'. See --help." ;;
    esac
done

case $mode in
    auto) mode=link ;;
    link|copy) ;;
    *) fail "Unknown mode '$mode'. Choose auto, link, or copy." ;;
esac
if [[ -z $target_list && -z ${requested_paths[0]:-} ]]; then
    target_list=gemini,claude,codex,agents
fi
[[ $target_list != ,* && $target_list != *, && $target_list != *,,* ]] ||
    fail 'Provide a comma-separated list of targets.'

[[ -d $source_path && -f $source_path/SKILL.md ]] || fail "Source '$source_path' must be a directory containing SKILL.md."
source_requested=$source_path
source_path=$(physical_directory "$source_path")

if [[ -n $target_list ]]; then
    [[ ${HOME:-} == /* && -d $HOME ]] || fail 'HOME must be an accessible absolute directory.'
    install_home=$(physical_directory "$HOME")
    IFS=, read -r -a targets <<< "$target_list"
    for target in "${targets[@]}"; do
        case $target in
            gemini) root="${install_home%/}/.gemini/config/skills" ;;
            claude|codex) root="$(host_directory "$target")/skills" ;;
            agents) root="${install_home%/}/.agents/skills" ;;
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
        requested_paths+=("$root/agent-teams")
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

if (( init_config )); then config_path=$(checked_config_path); fi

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
    for index in "${!destinations[@]}"; do
        if [[ ${actions[index]} == replace ]]; then
            parent=${destinations[index]%/*}
            get_backup_root "${parent:-/}" >/dev/null
        fi
    done
    mv_supports_no_target=0
    if mv -T --help >/dev/null 2>&1; then
        mv_supports_no_target=1
    elif ! command -v perl >/dev/null 2>&1; then
        fail 'Perl or mv with -T support is required for exact-path renames.'
    fi
fi

# Validate every selected rule file before making any changes.
routing_operations=()
routing_paths=()
routing_contents=()
routing_expected_raw=()
if (( install_routing_rules )); then
    # Keep the original names, the planned entries and their current referents.
    rule_roots=("$source_path" "$(logical_path "$source_requested")" "${destinations[@]}")
    for requested_path in "${requested_paths[@]}"; do
        rule_roots+=("$(logical_path "$requested_path")")
    done
    for destination in "${destinations[@]}"; do
        if [[ -L $destination && -d $destination ]]; then
            rule_roots+=("$(physical_directory "$destination")")
        fi
    done
    seen_rules=()
    for target in "${targets[@]:-}"; do
        rule_file=$(global_rule_file "$target")
        [[ -n $rule_file ]] || continue
        rule_path=$(resolve_rule_target "$rule_file")
        for seen in "${seen_rules[@]:-}"; do
            [[ $seen != "$rule_path" ]] || continue 2
        done
        seen_rules+=("$rule_path")
        plan_routing_rules "$rule_path"
    done
    if [[ -z ${seen_rules[0]:-} ]]; then
        printf 'Skipping routing rules. No mapped host targets selected.\n'
    fi
fi

if (( init_config )); then
    init_args=(--init --scope user)
    if (( dry_run )); then init_args+=(--dry-run); fi
    existing_config='^MODELS=invalid file=(.*) detail=config_already_exists$'
    init_status=0
    result=$("$BASH" "$source_path/scripts/resolve-models.sh" "${init_args[@]}") || init_status=$?
    result=${result%$'\r'}
    if (( init_status == 0 )); then
        printf '%s\n' "$result"
    elif [[ $result =~ $existing_config ]]; then
        printf "Preserving existing user config '%s'.\n" "${BASH_REMATCH[1]}"
    else
        fail "${result:-Model config initialization failed.}"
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
            backup_root=$(get_backup_root "$parent")
            backup_path=$(get_backup_path "$backup_root" "$destination")
            printf "DRY RUN  Move '%s' to '%s'.\n" "$destination" "$backup_path"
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

if [[ -n ${routing_paths[0]:-} ]]; then
    for index in "${!routing_paths[@]}"; do
        if (( dry_run )); then
            printf "DRY RUN  %s routing rules in '%s'.\n" "${routing_operations[index]}" "${routing_paths[index]}"
        else
            write_routing_rules "$index"
        fi
    done
fi

if (( ! skip_codegraph )); then
    setup_codegraph "${targets[@]:-}"
fi
