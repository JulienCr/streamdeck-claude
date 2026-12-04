use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub session_id: String,
    pub slot: Option<u32>,
    pub state: String,
    pub state_label: String,
    pub accent: String,
    pub group: String,
    pub tool: Option<String>,
    #[serde(default)]
    pub title: String,
    pub recap: Option<String>,
    pub recap_at: Option<i64>,
    #[serde(default)]
    pub stale: bool,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub last_activity_at: Option<i64>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub context_tokens: Option<u64>,
    /// False for background-daemon sessions; absent from older plugins.
    #[serde(default = "default_true")]
    pub killable: bool,
}

fn default_true() -> bool {
    true
}

/// Answer of `GET /sessions/<id>/details`.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub memory_bytes: Option<u64>,
    pub process_count: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct Payload {
    pub sessions: Vec<Session>,
}

pub const GROUPS: [(&str, &str); 3] = [
    ("attention", "ATTEND TA RÉPONSE"),
    ("working", "TRAVAILLE"),
    ("idle", "INACTIVES"),
];

/// Sessions of one group: by slot (keyless last), except `idle` which is newest activity first.
pub fn in_group<'a>(sessions: &'a [Session], group: &str) -> Vec<&'a Session> {
    let mut v: Vec<&Session> = sessions.iter().filter(|s| s.group == group).collect();
    if group == "idle" {
        v.sort_by_key(|s| std::cmp::Reverse(s.last_activity_at.unwrap_or(i64::MIN)));
    } else {
        v.sort_by_key(|s| s.slot.unwrap_or(u32::MAX));
    }
    v
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn age_label(recap_at_ms: i64, now_ms: i64) -> String {
    let mins = ((now_ms - recap_at_ms).max(0)) / 60_000;
    match mins {
        0 => "à l'instant".to_string(),
        1..=59 => format!("il y a {mins} min"),
        _ => format!("il y a {} h", mins / 60),
    }
}

#[cfg(test)]
pub fn test_session(id: &str, group: &str, slot: Option<u32>, last_activity_at: Option<i64>) -> Session {
    Session {
        session_id: id.into(),
        slot,
        state: "idle".into(),
        state_label: String::new(),
        accent: String::new(),
        group: group.into(),
        tool: None,
        title: String::new(),
        recap: None,
        recap_at: None,
        stale: false,
        started_at: None,
        last_activity_at,
        model: None,
        branch: None,
        context_tokens: None,
        killable: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn age_buckets() {
        assert_eq!(age_label(0, 30_000), "à l'instant");
        assert_eq!(age_label(0, 4 * 60_000), "il y a 4 min");
        assert_eq!(age_label(0, 125 * 60_000), "il y a 2 h");
    }

    #[test]
    fn parses_plugin_payload() {
        let json = r##"{"sessions":[{"sessionId":"a","slot":null,"state":"idle","stateLabel":"Inactive",
            "accent":"#3b82f6","group":"idle","tool":null,"title":"t","recap":null,"recapAt":null,"stale":false}]}"##;
        let p: Payload = serde_json::from_str(json).unwrap();
        assert_eq!(p.sessions[0].slot, None);
    }

    #[test]
    fn idle_sorted_by_recent_activity() {
        let mk = test_session;
        let all = [
            mk("old", "idle", Some(1), Some(10)),
            mk("none", "idle", Some(2), None),
            mk("new", "idle", None, Some(99)),
            mk("w2", "working", Some(2), Some(1)),
            mk("w1", "working", Some(1), Some(5)),
        ];
        let ids = |g| in_group(&all, g).iter().map(|s| s.session_id.clone()).collect::<Vec<_>>();
        assert_eq!(ids("idle"), ["new", "old", "none"]);
        assert_eq!(ids("working"), ["w1", "w2"]);
    }
}
