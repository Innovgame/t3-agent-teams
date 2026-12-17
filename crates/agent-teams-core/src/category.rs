use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Category {
    Frontend,
    #[serde(rename = "graphics-3d")]
    Graphics3d,
    WasmNative,
    Architecture,
    Concurrency,
    VisualReview,
    Quick,
}

impl std::str::FromStr for Category {
    type Err = serde_json::Error;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        serde_json::from_value(serde_json::Value::String(s.into()))
    }
}

#[derive(Serialize)]
pub struct Guidance {
    category: Category,
    skills: &'static [&'static str],
    mcp: &'static [&'static str],
    checks: &'static [&'static str],
}

impl Category {
    /// Advice only. The resolver and delivery contract retain their own policies.
    pub fn guide(self, role: &str) -> Result<Guidance> {
        ensure!(
            matches!(
                role,
                "orchestrator"
                    | "builder"
                    | "researcher"
                    | "designer"
                    | "logic_reviewer"
                    | "global_reviewer"
                    | "visual_reviewer"
            ),
            "unknown role"
        );
        let mut advice = Guidance {
            category: self,
            skills: &[],
            mcp: &[],
            checks: &[],
        };
        advice.checks = match self {
            Self::Frontend => {
                if role == "designer" {
                    advice.skills = &["design-taste-frontend", "ui-ux-pro-max"];
                }
                &[
                    "design tokens",
                    "desktop and mobile layouts",
                    "interaction states",
                ]
            }
            Self::Graphics3d => {
                advice.mcp = &["threejsresources"];
                &[
                    "library version",
                    "camera and lighting",
                    "fresh captures for each required view",
                ]
            }
            Self::WasmNative => &[
                "compiler flags",
                "ABI and memory ownership",
                "cancellation and cleanup",
            ],
            Self::Architecture => &[
                "public contracts",
                "downstream callers",
                "plan review criteria",
            ],
            Self::Concurrency => &["interleavings", "cancellation", "resource release"],
            Self::VisualReview => &[
                "current worktree",
                "capture provenance",
                "reject stale evidence",
            ],
            Self::Quick => &["confirm affected scope", "run focused regression"],
        };
        Ok(advice)
    }
}
