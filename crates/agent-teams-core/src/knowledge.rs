use crate::{
    Category, Repo,
    run::check_text,
    store::{data_dir, lock_file, save},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Decision,
    Constraint,
    Discovery,
    OpenQuestion,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    id: String,
    category: Category,
    kind: Kind,
    text: String,
    sources: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    entry: Entry,
    hashes: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Book {
    version: u32,
    revision: u64,
    entries: BTreeMap<String, Record>,
}

#[derive(Serialize)]
pub struct Recall {
    revision: u64,
    current: Vec<Entry>,
    stale: Vec<String>,
}

pub struct Knowledge<'a> {
    repo: &'a Repo,
    path: PathBuf,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn validate_source(path: &str) -> Result<()> {
    check_text(path)?;
    ensure!(
        !path.contains(['\\', ':', '\0']) && path.split('/').all(|s| !matches!(s, "" | "." | "..")),
        "invalid source"
    );
    Ok(())
}

impl Entry {
    fn validate(&self) -> Result<()> {
        ensure!(valid_id(&self.id), "invalid knowledge ID");
        check_text(&self.text)?;
        ensure!(
            (1..=16).contains(&self.sources.len()),
            "expected 1-16 tracked sources"
        );
        let mut seen = BTreeSet::new();
        for path in &self.sources {
            validate_source(path)?;
            ensure!(seen.insert(path), "invalid or duplicate source");
        }
        Ok(())
    }
    fn proof(&self, repo: &Repo, tracked: &BTreeSet<String>) -> Result<BTreeMap<String, String>> {
        self.sources
            .iter()
            .map(|path| {
                ensure!(
                    tracked.contains(path),
                    "source must be a tracked regular file"
                );
                Ok((path.clone(), repo.evidence_hash(path)?))
            })
            .collect()
    }
}

// Cache observations for one pass only. Two notes can have captured different
// versions of the same file, so a match itself must never be cached by path.
fn check_pass(
    candidates: &mut Vec<Record>,
    stale: &mut Vec<String>,
    mut read: impl FnMut(&str) -> Option<String>,
) {
    let mut observed = BTreeMap::new();
    candidates.retain(|record| {
        let current = record.entry.sources.iter().all(|path| {
            observed
                .entry(path.clone())
                .or_insert_with(|| read(path))
                .as_ref()
                .is_some_and(|hash| record.hashes.get(path) == Some(hash))
        });
        if !current {
            stale.push(record.entry.id.clone());
        }
        current
    });
}

impl<'a> Knowledge<'a> {
    pub fn open(repo: &'a Repo, home: &Path) -> Result<Self> {
        let dir = data_dir(repo, home, &["knowledge"])?;
        let path = dir.join(format!("{}.json", repo.project_key()?));
        Ok(Self { repo, path })
    }
    fn load(&self) -> Result<Book> {
        if !self.path.try_exists()? {
            return Ok(Book {
                version: 1,
                revision: 0,
                entries: BTreeMap::new(),
            });
        }
        ensure!(
            self.path.symlink_metadata()?.is_file(),
            "invalid knowledge file"
        );
        let book: Book = serde_json::from_reader(File::open(&self.path)?)
            .map_err(|_| anyhow::anyhow!("invalid knowledge data"))?;
        ensure!(book.version == 1, "unsupported knowledge version");
        for (id, record) in &book.entries {
            record.entry.validate()?;
            ensure!(
                *id == record.entry.id && record.entry.sources.len() == record.hashes.len(),
                "inconsistent knowledge record"
            );
        }
        Ok(book)
    }

    pub fn recall(&self, role: &str, category: Option<Category>) -> Result<Recall> {
        self.recall_filtered(role, category, None, &[])
    }

    /// Select by ID prefix and any exact recorded source, then verify every
    /// source of each selected note against the current worktree.
    pub fn recall_filtered(
        &self,
        role: &str,
        category: Option<Category>,
        id_prefix: Option<&str>,
        sources: &[String],
    ) -> Result<Recall> {
        ensure!(
            matches!(role, "orchestrator" | "builder" | "researcher" | "designer"),
            "knowledge unavailable for this role"
        );
        if let Some(prefix) = id_prefix {
            ensure!(valid_id(prefix), "invalid knowledge ID prefix");
        }
        for path in sources {
            validate_source(path)?;
        }
        let book = self.load()?;
        let mut candidates: Vec<_> = book
            .entries
            .into_values()
            .filter(|record| {
                let entry = &record.entry;
                category.is_none_or(|c| c == entry.category)
                    && id_prefix.is_none_or(|prefix| entry.id.starts_with(prefix))
                    && (sources.is_empty()
                        || entry.sources.iter().any(|path| sources.contains(path)))
            })
            .collect();
        let mut stale = Vec::new();
        for _ in 0..2 {
            if candidates.is_empty() {
                break;
            }
            let tracked = self.repo.tracked_files()?;
            check_pass(&mut candidates, &mut stale, |path| {
                if !tracked.contains(path) {
                    return None;
                }
                self.repo.evidence_hash(path).ok()
            });
        }
        stale.sort();
        Ok(Recall {
            revision: book.revision,
            current: candidates.into_iter().map(|record| record.entry).collect(),
            stale,
        })
    }

    fn update(&self, revision: u64, change: impl FnOnce(&mut Book) -> Result<()>) -> Result<u64> {
        fs::create_dir_all(self.path.parent().unwrap())?;
        let _guard = lock_file(&self.path.with_extension("lock"))?;
        let mut book = self.load()?;
        ensure!(book.revision == revision, "knowledge revision conflict");
        change(&mut book)?;
        book.revision = revision
            .checked_add(1)
            .context("knowledge revision exhausted")?;
        save(&self.path, &book)?;
        Ok(book.revision)
    }

    pub fn put(&self, revision: u64, entry: Entry) -> Result<u64> {
        self.update(revision, |book| {
            entry.validate()?;
            let hashes = entry.proof(self.repo, &self.repo.tracked_files()?)?;
            ensure!(
                hashes == entry.proof(self.repo, &self.repo.tracked_files()?)?,
                "knowledge sources changed during capture"
            );
            book.entries
                .insert(entry.id.clone(), Record { entry, hashes });
            Ok(())
        })
    }
    pub fn remove(&self, revision: u64, id: &str) -> Result<u64> {
        self.update(revision, |book| {
            ensure!(book.entries.remove(id).is_some(), "unknown knowledge ID");
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_evidence_is_read_once_per_pass_but_rechecked_after_changes() {
        let mut records: Vec<_> = ["a", "b"]
            .into_iter()
            .map(|id| Record {
                entry: Entry {
                    id: id.into(),
                    category: Category::Quick,
                    kind: Kind::Discovery,
                    text: "local test command".into(),
                    sources: vec!["manifest".into()],
                },
                hashes: BTreeMap::from([("manifest".into(), "original".into())]),
            })
            .collect();
        let mut stale = Vec::new();
        let mut reads = 0;
        for hash in ["original", "changed"] {
            check_pass(&mut records, &mut stale, |path| {
                assert_eq!(path, "manifest");
                reads += 1;
                Some(hash.to_owned())
            });
        }
        assert_eq!(reads, 2);
        assert!(records.is_empty());
        assert_eq!(stale, ["a", "b"]);
    }
}
