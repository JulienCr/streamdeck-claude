use crate::model::{now_ms, Details, Session};

#[allow(clippy::too_many_arguments)]
fn s(
    slot: Option<u32>,
    state: &str,
    label: &str,
    accent: &str,
    group: &str,
    tool: Option<&str>,
    title: &str,
    recap: Option<&str>,
    mins_ago: i64,
    stale: bool,
    meta: Meta,
) -> Session {
    Session {
        session_id: format!("demo-{title}"),
        slot,
        state: state.into(),
        state_label: label.into(),
        accent: accent.into(),
        group: group.into(),
        tool: tool.map(Into::into),
        title: title.into(),
        recap: recap.map(Into::into),
        recap_at: recap.map(|_| now_ms() - mins_ago * 60_000),
        stale,
        started_at: Some(now_ms() - meta.started_h_ago * 3_600_000),
        last_activity_at: Some(now_ms() - meta.active_mins_ago * 60_000),
        model: Some(meta.model.into()),
        branch: Some(meta.branch.into()),
        context_tokens: meta.context_k.map(|k| k * 1000),
        killable: title != "Session sans touche",
    }
}

/// Plugin-side fields beyond the card text.
struct Meta {
    context_k: Option<u64>,
    model: &'static str,
    branch: &'static str,
    started_h_ago: i64,
    active_mins_ago: i64,
}

fn m(context_k: Option<u64>, model: &'static str, branch: &'static str, started_h_ago: i64, active_mins_ago: i64) -> Meta {
    Meta { context_k, model, branch, started_h_ago, active_mins_ago }
}

/// Fake `GET /details` answer, stable per session.
pub fn details(session_id: &str) -> Details {
    let h = session_id.bytes().fold(7u64, |a, b| a.wrapping_mul(31).wrapping_add(b as u64));
    Details { memory_bytes: Some(300_000_000 + (h % 2_700_000_000)), process_count: Some(4 + (h % 37) as u32) }
}

pub fn sessions() -> Vec<Session> {
    vec![
        s(Some(1), "awaiting_permission", "Permission ?", "#f59e0b", "attention", None,
          "Accès au dossier de build",
          Some("Souhaite accéder au dossier `dist/` pour lire les artefacts et vérifier la dernière build. Tu m'autorises ?"), 4, false, m(Some(268), "claude-opus-5-5", "feat/overview-window", 3, 4)),
        s(Some(2), "awaiting_plan", "Plan à valider", "#8b5cf6", "attention", None,
          "Plan de refactorisation du module sessions",
          Some("Propose un plan en 3 étapes pour simplifier le module (découpage, renommages, tests). Tu valides ce plan ?"), 12, false, m(Some(450), "claude-opus-5-5", "refactor/sessions-module", 5, 12)),
        s(Some(3), "awaiting_question", "Question", "#06b6d4", "attention", None,
          "Choix de l'approche pour les sous-agents",
          Some("Hésite entre créer un sous-agent dédié par tâche ou un agent unique avec des modes. Quelle approche privilégier ?"), 70, false, m(Some(680), "claude-sonnet-4-6", "main", 26, 70)),
        s(Some(4), "working", "En cours", "#eab308", "working", Some("Bash"),
          "Exécute et analyse les tests",
          Some("A lancé la suite de tests (`pnpm test`), 8/10 réussis. Corrige actuellement les 2 échecs restants."), 3, true, m(Some(830), "claude-opus-4-7", "fix/test-failures-in-the-streaming-pipeline-with-a-very-long-name", 2, 3)),
        s(None, "subagent", "Sous-agent", "#eab308", "working", None,
          "Génère la documentation du module", None, 0, false, m(None, "claude-haiku-4-5-20251001", "main", 1, 0)),
        s(Some(6), "idle", "Inactive", "#3b82f6", "idle", None,
          "Exploration de l'API de streaming",
          Some("A exploré les options de l'API de streaming et noté les contraintes principales. En attente d'une nouvelle tâche."), 0, false, m(Some(920), "claude-opus-5-5", "docs/streaming-api", 8, 25)),
        s(None, "idle", "Inactive", "#3b82f6", "idle", None,
          "Session sans touche", Some("Session ouverte hors du Stream Deck, reprise possible à tout moment."), 190, false, m(Some(960), "claude-sonnet-4-6", "feat/hooks", 30, 190)),
        s(Some(7), "idle", "Inactive", "#3b82f6", "idle", None,
          "Migration du schéma de configuration",
          Some("A migré le schéma de configuration vers la v2 et mis à jour les tests associés."), 300, false,
          m(Some(200), "claude-opus-5-5", "chore/config-v2", 12, 300)),
    ]
}
