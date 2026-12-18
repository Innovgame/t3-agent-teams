use anyhow::{Context, Result, bail, ensure};
use blake3::Hasher;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};
use wait_timeout::ChildExt;

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    pub id: String,
    pub head: String,
    pub branch: Option<String>,
}

/// Optional local evidence. Never used as a delivery verdict.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewSnapshot {
    version: u32,
    instance: String,
    snapshot: Snapshot,
    files: BTreeMap<String, String>,
    checksum: String,
}

impl ReviewSnapshot {
    fn checksum(&self) -> Result<String> {
        let data =
            serde_json::to_vec(&(self.version, &self.instance, &self.snapshot, &self.files))?;
        Ok(blake3::hash(&data).to_hex().to_string())
    }
}

#[derive(Serialize)]
pub struct ReviewChanges {
    pub before: String,
    pub after: String,
    pub changed_files: Vec<String>,
}

pub(crate) fn changed_paths(
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
) -> Vec<String> {
    let paths: BTreeSet<_> = before.keys().chain(after.keys()).collect();
    paths
        .into_iter()
        .filter(|p| before.get(*p) != after.get(*p))
        .cloned()
        .collect()
}

pub struct Repo {
    root: PathBuf,
    git_dir: PathBuf,
}

pub(crate) fn rooted_command(dir: &Path, program: &str) -> Command {
    let mut cmd = Command::new(program);
    for var in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_PREFIX",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        cmd.env_remove(var);
    }
    cmd.current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    cmd
}
fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let mut child = rooted_command(dir, "git")
        .arg("--no-optional-locks")
        .args(args)
        .stdout(Stdio::piped())
        .spawn()
        .context("cannot start git")?;
    let mut pipe = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        pipe.read_to_end(&mut data).map(|_| data)
    });
    let Some(status) = child.wait_timeout(Duration::from_secs(30))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("git {} timed out", args[0]);
    };
    ensure!(status.success(), "git {args:?} failed");
    reader
        .join()
        .map_err(|_| anyhow::anyhow!("git reader failed"))?
        .map_err(Into::into)
}

fn line(dir: &Path, args: &[&str]) -> Result<String> {
    let mut result = String::from_utf8(git(dir, args)?)?;
    if result.ends_with('\n') {
        result.pop();
    }
    Ok(result)
}

// Frame variable-length fields so adjacent file names and contents cannot collide.
fn field(hash: &mut Hasher, bytes: &[u8]) {
    hash.update(&(bytes.len() as u64).to_le_bytes());
    hash.update(bytes);
}

impl Repo {
    pub fn open(path: &Path) -> Result<Self> {
        let root = fs::canonicalize(line(path, &["rev-parse", "--show-toplevel"])?)?;
        let git_dir = fs::canonicalize(line(&root, &["rev-parse", "--absolute-git-dir"])?)?;
        Ok(Self { root, git_dir })
    }

    pub fn key(&self) -> String {
        let mut hash = Hasher::new();
        for p in [&self.root, &self.git_dir] {
            field(&mut hash, p.as_os_str().as_encoded_bytes());
        }
        hash.finalize().to_hex().to_string()
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn project_key(&self) -> Result<String> {
        let common = fs::canonicalize(line(
            &self.root,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?)?;
        Self::directory_key(&common)
    }

    fn directory_key(path: &Path) -> Result<String> {
        let metadata = fs::metadata(path)?;
        let mut hash = Hasher::new();
        field(&mut hash, path.as_os_str().as_encoded_bytes());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            hash.update(&metadata.dev().to_le_bytes());
            hash.update(&metadata.ino().to_le_bytes());
            if let Ok(created) = metadata.created()
                && let Ok(age) = created.duration_since(std::time::UNIX_EPOCH)
            {
                hash.update(&age.as_nanos().to_le_bytes());
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            hash.update(&metadata.creation_time().to_le_bytes());
        }
        Ok(hash.finalize().to_hex().to_string())
    }

    pub(crate) fn instance(&self) -> Result<String> {
        let mut hash = Hasher::new();
        hash.update(self.project_key()?.as_bytes());
        hash.update(Self::directory_key(&self.git_dir)?.as_bytes());
        hash.update(Self::directory_key(&self.root)?.as_bytes());
        Ok(hash.finalize().to_hex().to_string())
    }

    pub(crate) fn tracked_files(&self) -> Result<BTreeSet<String>> {
        let mut paths = BTreeSet::new();
        for entry in git(&self.root, &["ls-files", "--stage", "-z"])?.split(|b| *b == 0) {
            if let Some(tab) = entry.iter().position(|b| *b == b'\t')
                && entry.starts_with(b"100")
                && entry[..tab].ends_with(b" 0")
                && let Ok(name) = std::str::from_utf8(&entry[tab + 1..])
            {
                paths.insert(name.to_owned());
            }
        }
        Ok(paths)
    }

    pub(crate) fn evidence_hash(&self, path: &str) -> Result<String> {
        let mut record = Vec::new();
        self.file_record(&mut record, path.as_bytes(), false)?;
        ensure!(
            record.first() == Some(&b'F'),
            "expected regular evidence file"
        );
        Ok(blake3::hash(&record).to_hex().to_string())
    }

    fn manifest(&self, review: bool) -> Result<Manifest> {
        // The first HEAD yields the object ID, the second its full ref or
        // literal HEAD when detached. Keep both in each side of the drift check.
        let revision = line(
            &self.root,
            &[
                "rev-parse",
                "--revs-only",
                "HEAD",
                "--symbolic-full-name",
                "HEAD",
                "--",
            ],
        )?;
        let (head, branch) = revision.split_once('\n').context("missing HEAD ref")?;
        ensure!(
            matches!(head.len(), 40 | 64)
                && head.bytes().all(|b| b.is_ascii_hexdigit())
                && !branch.is_empty()
                && !branch.contains(['\r', '\n']),
            "invalid HEAD revision or ref"
        );
        let index = git(&self.root, &["ls-files", "--stage", "-v", "-z"])?;
        // An intent-to-add entry and a staged empty file share the same blob ID.
        let staged = git(
            &self.root,
            &[
                "diff",
                "--cached",
                "--ita-invisible-in-index",
                if review {
                    "--name-status"
                } else {
                    "--name-only"
                },
                "--no-ext-diff",
                "--no-renames",
                "-z",
                "HEAD",
                "--",
            ],
        )?;
        let others = git(
            &self.root,
            &["ls-files", "--others", "--exclude-standard", "-z"],
        )?;
        Ok(Manifest {
            head: head.to_owned(),
            branch: branch.to_owned(),
            index,
            staged,
            others,
        })
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        self.capture(None)
    }

    pub fn review_snapshot(&self) -> Result<ReviewSnapshot> {
        let instance = self.instance()?;
        let mut files = BTreeMap::new();
        let snapshot = self.capture_inner(Some(&mut files), true)?;
        ensure!(
            self.instance()? == instance,
            "worktree changed during capture"
        );
        let mut review = ReviewSnapshot {
            version: 2,
            instance,
            snapshot,
            files,
            checksum: String::new(),
        };
        review.checksum = review.checksum()?;
        Ok(review)
    }

    pub fn review_changes(
        &self,
        before: ReviewSnapshot,
        reviewed_id: &str,
    ) -> Result<ReviewChanges> {
        ensure!(before.version == 2, "unsupported review snapshot version");
        ensure!(
            before.checksum == before.checksum()?,
            "review snapshot checksum mismatch"
        );
        ensure!(before.snapshot.id == reviewed_id, "reviewed id mismatch");
        ensure!(
            before.instance == self.instance()?,
            "different worktree instance"
        );
        let mut files = BTreeMap::new();
        let after = self.capture_inner(Some(&mut files), true)?;
        ensure!(
            before.instance == self.instance()?,
            "worktree changed during comparison"
        );
        ensure!(
            before.snapshot.head == after.head,
            "HEAD changed since review"
        );
        ensure!(
            before.snapshot.branch == after.branch,
            "branch changed since review"
        );
        let changed_files = changed_paths(&before.files, &files);
        ensure!(
            changed_files.is_empty() == (before.snapshot.id == after.id),
            "inconsistent review fingerprints"
        );
        Ok(ReviewChanges {
            before: before.snapshot.id,
            after: after.id,
            changed_files,
        })
    }

    pub(crate) fn capture(&self, files: Option<&mut BTreeMap<String, String>>) -> Result<Snapshot> {
        self.capture_inner(files, false)
    }

    fn capture_inner(
        &self,
        mut files: Option<&mut BTreeMap<String, String>>,
        review: bool,
    ) -> Result<Snapshot> {
        let m = self.manifest(review)?;
        // Only review snapshots use status/path pairs. A tracked intent-to-add
        // can look like a staged deletion even though it has an index record.
        // Plain and contracted snapshots keep their original v1 byte stream.
        let mut staged = BTreeMap::new();
        let mut parts = m.staged.split(|b| *b == 0).filter(|p| !p.is_empty());
        while let Some(part) = parts.next() {
            if review {
                let name = parts.next().context("missing staged path")?;
                staged.insert(name, part);
            } else {
                staged.insert(part, &[1u8][..]);
            }
        }
        let mut hash = Hasher::new();
        hash.update(b"agent-teams/snapshot/v1");
        for bytes in [
            m.head.as_bytes(),
            m.branch.as_bytes(),
            &m.index,
            &m.staged,
            &m.others,
        ] {
            field(&mut hash, bytes);
        }
        // Include the same staging distinction in each path's fingerprint.
        let mut record = |name: &[u8], index: Option<&[u8]>| -> Result<()> {
            let mut bytes = Vec::new();
            self.file_record(&mut bytes, name, index.is_some())?;
            hash.update(&bytes);
            if let Some(out) = files.as_deref_mut() {
                let mut digest = Hasher::new();
                field(&mut digest, index.unwrap_or_default());
                digest.update(staged.get(name).copied().unwrap_or(&[0]));
                digest.update(&bytes);
                out.insert(
                    std::str::from_utf8(name)?.to_owned(),
                    digest.finalize().to_hex().to_string(),
                );
            }
            Ok(())
        };
        for entry in m.index.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            let tab = entry
                .iter()
                .position(|b| *b == b'\t')
                .context("invalid index entry")?;
            ensure!(entry[..tab].ends_with(b" 0"), "unmerged index");
            ensure!(
                entry.get(2..9) != Some(b"160000 "),
                "submodules are unsupported"
            );
            record(&entry[tab + 1..], Some(&entry[..tab]))?;
        }
        for name in m.others.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            record(name, None)?;
        }
        if let Some(out) = files {
            for name in staged.into_keys() {
                out.entry(std::str::from_utf8(name)?.to_owned())
                    .or_insert_with(|| "staged-deletion".into());
            }
        }
        ensure!(
            self.manifest(review)? == m,
            "Git state changed during snapshot"
        );
        Ok(Snapshot {
            id: hash.finalize().to_hex().to_string(),
            head: m.head,
            branch: (m.branch != "HEAD").then_some(m.branch),
        })
    }

    fn file_record(&self, bytes: &mut Vec<u8>, name: &[u8], tracked: bool) -> Result<()> {
        let rel = Path::new(std::str::from_utf8(name).context("non-UTF-8 Git path")?);
        ensure!(
            rel.components().all(|c| matches!(c, Component::Normal(_))),
            "invalid Git path"
        );
        let mut path = self.root.clone();
        let mut parts = rel.components().peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            let meta = match fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(e) if tracked && e.kind() == io::ErrorKind::NotFound => {
                    bytes.push(b'D');
                    return Ok(());
                }
                Err(e) => return Err(e).with_context(|| format!("stat {}", path.display())),
            };
            if parts.peek().is_some() {
                ensure!(
                    meta.is_dir() && !is_link(&meta),
                    "unsafe parent {}",
                    path.display()
                );
                continue;
            }
            if meta.is_symlink() {
                bytes.push(b'L');
                let target = fs::read_link(&path)?;
                let raw = target.as_os_str().as_encoded_bytes();
                bytes.extend_from_slice(&(raw.len() as u64).to_le_bytes());
                bytes.extend_from_slice(raw);
            } else {
                ensure!(
                    meta.is_file() && !is_link(&meta),
                    "unsupported entry {}",
                    path.display()
                );
                bytes.push(b'F');
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    bytes.extend_from_slice(&(meta.permissions().mode() & 0o111).to_le_bytes());
                }
                let mut content = Hasher::new();
                let mut file = fs::File::open(&path)?;
                let size = io::copy(&mut file, &mut content)?;
                let after = fs::symlink_metadata(&path)?;
                ensure!(
                    size == meta.len()
                        && size == after.len()
                        && meta.modified()? == after.modified()?,
                    "{} changed while hashing",
                    path.display()
                );
                bytes.extend_from_slice(content.finalize().as_bytes());
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
fn is_link(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & 0x400 != 0
}
#[cfg(not(windows))]
fn is_link(meta: &fs::Metadata) -> bool {
    meta.is_symlink()
}

#[derive(PartialEq)]
struct Manifest {
    head: String,
    branch: String,
    index: Vec<u8>,
    staged: Vec<u8>,
    others: Vec<u8>,
}
